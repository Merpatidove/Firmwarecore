// esp32_generic/src/main.cpp — board glue for rsvp_core on classic ESP32
// DevKit + external ST7789 + shared-bus microSD. Hardware facts live in
// include/board.h; stream parsing shared (firmware/rsvp_stream), windowed
// SD reading shared (firmware/rsvp_file), frame rendering shared
// (firmware/rsvp_render.h). This file is only glue.
//
// DEVIATIONS from core/webapp reference (explicit, see also board.h):
// 1. Serial = UART0 bridge (devkit) — no CDC flags; Waveshare differs.
// 2. Chunking (1 word/chunk) is the companion's job (send_book.py), per
//    core rules #4/#5 — the firmware never splits text itself.
// 3. SD shares the VSPI bus with the LCD; SPI.begin() runs with explicit
//    pins BEFORE gfx->begin() so both libraries agree; SD.begin owns its
//    CS only. Card MISO = bus MISO (LCD is write-only).
// 4. SD-write relay (0x01 W <name> / 0x01 E): board-side command the core
//    parser ignores; lets the host write books to the card over USB/UART —
//    no card reader needed. W refused during playback.
// 5. Battery gauge: divider on GPIO34 (ADC1), curve in board.h; menu
//    corner label "USB NN%"/"NN%"/"USB"; playback gets a one-shot LOW BAT
//    overlay at <15% only. UART bridge has no connection signal, so the
//    USB prefix is omitted here (no HWCDC on classic ESP32).
// 6. UI: menu (SD browser) / playback / error, one BOOT button,
//    short=next / long=open-return — same model as the C6 board glue.

#include <Arduino.h>
#include <SPI.h>
#include <SD.h>
#include <Arduino_GFX_Library.h>
#include "board.h"
#include "rsvp_core.h"
#include "rsvp_render.h"
#include "rsvp_stream.h"
#include "rsvp_file.h"

static Arduino_DataBus *bus = new Arduino_HWSPI(
    BOARD_PIN_DC, BOARD_PIN_CS, BOARD_PIN_SCK, BOARD_PIN_MOSI);
static Arduino_GFX *gfx = new Arduino_ST7789(
    bus, BOARD_PIN_RST, 0 /* portrait ctor */, BOARD_PANEL_IPS,
    BOARD_LCD_NATIVE_W, BOARD_LCD_NATIVE_H,
    BOARD_LCD_COL_OFF, BOARD_LCD_ROW_OFF, BOARD_LCD_COL_OFF, BOARD_LCD_ROW_OFF);

static const rsvp_render_cfg RENDER_CFG = {
    BOARD_FONT, BOARD_CHAR_W, BOARD_PIVOT_X, BOARD_LCD_W, BOARD_LCD_H,
    BOARD_STATUS_RGB565};

static char buf[BOARD_BUF_SIZE];
static rsvp_section sections[BOARD_MAX_SECTIONS];
static char titles[BOARD_MAX_SECTIONS][RSVP_STREAM_TITLE_MAX];
static rsvp_stream stream; /* serial ingest */

static char sd_win[BOARD_SD_WIN_SIZE];
static rsvp_section sd_sections[BOARD_MAX_SECTIONS];
static char sd_titles[BOARD_MAX_SECTIONS][RSVP_STREAM_TITLE_MAX];
static rf_reader rd;
static File book;            /* held open across playback refills */
static bool sd_book = false; /* current playback source: false = serial */

static rsvp r;
static rsvp_state_blob saved;
static uint8_t theme_idx = 0; /* night */
static bool playing = false;

/* SD book list */
static char files[BOARD_SD_FILE_MAX][BOARD_SD_NAME_MAX];
static uint16_t n_files = 0;
static bool sd_ok = false;

/* UI state machine (declared early: battery tick reads it) */
enum ui_state { UI_MENU, UI_PLAY, UI_ERR_NOSD, UI_ERR_NOFILES };
static ui_state ui = UI_MENU;
static int menu_sel = 0;

/* Battery (GPIO34 ADC, see board.h): percent <0 = no battery present.
 * Classic ESP32 UART bridge has no host-connection signal, so no USB
 * prefix — the label is just "NN%" or hidden. */
static int8_t bat_pct = -1;
static uint32_t bat_next_ms = 0;
static bool bat_low_shown = false;

static void battery_sample()
{
    analogReadResolution(12);
    analogSetPinAttenuation(BOARD_PIN_BAT_ADC, ADC_11db);
    uint32_t total = 0;
    uint8_t good = 0;
    for (uint8_t i = 0; i < 8; i++) {
        const uint32_t mv = analogReadMilliVolts(BOARD_PIN_BAT_ADC);
        if (mv > 0) {
            total += mv;
            good++;
        }
        delayMicroseconds(250);
    }
    bat_pct = -1;
    if (!good) return;
    const float volts = (total / (float)good) * BOARD_BAT_DIV_SCALE;
    if (volts >= BOARD_BAT_OK_MIN_V && volts <= BOARD_BAT_OK_MAX_V)
        bat_pct = (int8_t)board_bat_percent(volts);
    Serial.printf("[bat] %u mV -> %.2f V pct=%d\n",
                  (unsigned)(total / (good ? good : 1)), volts, bat_pct);
}

static void bat_corner_draw()
{
    if (bat_pct < 0)
        return; /* no battery: keep the corner empty */
    char b[8];
    snprintf(b, sizeof(b), "%d%%", bat_pct);
    const int16_t w = (int16_t)(strlen(b) * 6);
    gfx->fillRect(BOARD_LCD_W - w - 6, BOARD_LCD_H - 12, w + 6, 12,
                  RSVP_THEMES[theme_idx].bg.rgb565);
    gfx->setTextSize(1);
    gfx->setTextBound(0, 0, BOARD_LCD_W, BOARD_LCD_H);
    gfx->setCursor(BOARD_LCD_W - w - 4, BOARD_LCD_H - 10);
    gfx->setTextColor(BOARD_STATUS_RGB565);
    gfx->print(b);
}

static void battery_ui_tick()
{
    if ((int32_t)(millis() - bat_next_ms) < 0) return;
    battery_sample();
    bat_next_ms = millis() + (ui == UI_PLAY ? BOARD_BAT_PLAY_MS : BOARD_BAT_MENU_MS);
    if (ui == UI_MENU)
        bat_corner_draw();
}

/* ---- UI helpers (menu/error screens; playback rendering is shared) -- */

static void draw_centered(const char *msg, uint16_t color)
{
    gfx->fillScreen(RSVP_THEMES[theme_idx].bg.rgb565);
    gfx->setTextSize(2);
    gfx->setTextBound(0, 0, BOARD_LCD_W, BOARD_LCD_H);
    gfx->setTextColor(color);
    gfx->setCursor(8, (BOARD_LCD_H - 16) / 2);
    gfx->print(msg);
}

static void menu_error(const char *msg)
{
    draw_centered(msg, RSVP_THEMES[theme_idx].accent.rgb565);
}

static void menu_draw()
{
    const rsvp_theme &t = RSVP_THEMES[theme_idx];
    gfx->fillScreen(t.bg.rgb565);
    gfx->setTextBound(0, 0, BOARD_LCD_W, BOARD_LCD_H);

    /* scrolled window so menu_sel stays visible */
    int first = 0;
    if (n_files > BOARD_MENU_ROWS)
        first = menu_sel - BOARD_MENU_ROWS / 2;
    if (first < 0)
        first = 0;
    if (first + BOARD_MENU_ROWS > n_files)
        first = n_files - BOARD_MENU_ROWS < 0 ? 0 : n_files - BOARD_MENU_ROWS;

    gfx->setTextSize(1);
    int16_t y = 4;
    for (int i = first; i < n_files && y < BOARD_LCD_H - 14; i++, y += 10) {
        gfx->setTextColor(i == menu_sel ? t.accent.rgb565 : t.fg.rgb565);
        gfx->setCursor(i == menu_sel ? 2 : 6, y);
        gfx->print(files[i]);
    }

    gfx->setTextSize(1);
    gfx->setCursor(4, BOARD_LCD_H - 10);
    gfx->setTextColor(BOARD_STATUS_RGB565);
    gfx->printf("%d/%d  short=next  long=open", menu_sel + 1, n_files);

    bat_corner_draw();
}

/* ---- SD (shared bus, deviation 3) ----------------------------------- */

static bool sd_mount()
{
    /* Shared bus: SPI was begun with explicit pins pre-gfx (deviation 3).
     * SD.begin takes control of its CS only. */
    return SD.begin(BOARD_PIN_SD_CS, SPI, 25000000u);
}

static bool sd_scan()
{
    n_files = 0;
    File root = SD.open("/");
    if (!root)
        return false;
    File f = root.openNextFile();
    while (f && n_files < BOARD_SD_FILE_MAX) {
        if (!f.isDirectory()) {
            const char *name = f.name();
            size_t len = strlen(name);
            bool rsvp_ext = len > 5 && strncmp(name + len - 5, ".rsvp", 5) == 0;
            if (rsvp_ext) {
                const char *base = name;
                /* some cores return "/name" — strip the slash */
                if (base[0] == '/')
                    base++;
                snprintf(files[n_files], BOARD_SD_NAME_MAX, "%s", base);
                n_files++;
            }
        }
        f = root.openNextFile();
    }
    root.close();
    return n_files > 0;
}

/* Reset the shared parser state; also clears stale section rows so a
 * reload cannot leave titles pointing at previous book memory. */
static void stream_reset()
{
    rs_init(&stream, buf, sizeof(buf), sections, BOARD_MAX_SECTIONS, titles);
}

/* ---- SD streaming (rsvp_file, same as the C6 glue) ------------------- */

static bool sd_read_at(void *ud, uint32_t off, char *dst, uint32_t len,
                       uint32_t *got)
{
    File *fp = (File *)ud;
    if (!*fp)
        return false;
    /* one seek per request; read may return less only at EOF */
    if (!fp->seek(off))
        return false;
    int n = fp->read((uint8_t *)dst, len);
    if (n < 0)
        return false;
    *got = (uint32_t)n;
    return true;
}

/* rf_scan walks the whole file sequentially through the real parser —
 * takes seconds on big books; the caller shows "loading..." first. */
static bool sd_open_book(const char *name)
{
    book.close();
    book = SD.open(name);
    if (!book)
        return false;
    rf_io io = {&book, sd_read_at};
    rf_init(&rd, &io, sd_win, sizeof(sd_win), sd_sections,
            BOARD_MAX_SECTIONS, sd_titles);
    if (!rf_scan(&rd)) {
        book.close();
        return false;
    }
    if (!rf_prime(&rd, 0)) {
        book.close();
        return false;
    }
    return true;
}

static void begin_playback()
{
    if (sd_book) {
        /* resume: translate saved byte_off (logical) through the window */
        rsvp_init(&r, sd_win, rd.win_len, sd_sections, rd.n_sections);
        r.off = rd.pos - rd.win_start;
    } else {
        rsvp_init(&r, buf, stream.buf_len, sections, stream.n_sections);
        rsvp_load(&r, &saved, &theme_idx);
    }
    if (sd_book ? rd.theme_req >= 0 : stream.theme_req >= 0) {
        int t = sd_book ? rd.theme_req : stream.theme_req;
        if (t >= 0 && t < RSVP_THEME_PRESETS)
            theme_idx = (uint8_t)t;
    }
    if (!sd_book && stream.truncated)
        Serial.println("[rsvp] file truncated to buffer");
    Serial.printf("[rsvp] %s len=%u sections=%u wpm=%u\n",
                  sd_book ? "sd" : "serial",
                  sd_book ? (unsigned)rd.stream_len
                          : (unsigned)stream.buf_len,
                  sd_book ? rd.n_sections : stream.n_sections,
                  rsvp_wpm(&r));
    playing = true;
    ui = UI_PLAY;
    bat_low_shown = false; /* LOW BAT overlays once per playback session */
}

/* ---- button: falling edge + debounce, classify on release ------------ */

enum btn_evt { BTN_NONE, BTN_SHORT, BTN_LONG };

static btn_evt button_poll()
{
    static bool down = false;
    static uint32_t down_at = 0;
    bool now = digitalRead(BOARD_PIN_BTN) == LOW;
    if (now && !down) {
        down = true;
        down_at = millis();
    } else if (!now && down) {
        down = false;
        if (millis() - down_at < BOARD_BTN_DEBOUNCE_MS)
            return BTN_NONE; /* bounce noise */
        uint32_t held = millis() - down_at;
        if (held < BOARD_BTN_SHORT_MS)
            return BTN_SHORT;
        if (held >= BOARD_BTN_LONG_MS)
            return BTN_LONG;
        /* dead zone between thresholds: ignored */
    }
    return BTN_NONE;
}

/* ---- SD-write relay: host sends 0x01 W <name>\n over serial ---------- */
/* Every following serial byte is written to the SD file until a lone
 * "E" line closes it. The stored bytes ARE the .rsvp stream (S/T rows
 * relayed verbatim). Refused during playback (deviation 4). */
static File wr_file;
static char wr_name[BOARD_SD_NAME_MAX];
static uint32_t wr_len = 0;
static bool wr_active = false;
/* SD writes are block-expensive: buffer relay bytes, flush in chunks */
static char wr_buf[512];
static uint32_t wr_buf_len = 0;

static void wr_flush()
{
    if (wr_buf_len) {
        wr_file.write((uint8_t *)wr_buf, wr_buf_len);
        wr_buf_len = 0;
    }
}

static void wr_close()
{
    if (!wr_active)
        return;
    wr_flush();
    wr_file.close();
    wr_active = false;
    Serial.printf("[sd] wrote %s (%u bytes)\n", wr_name, (unsigned)wr_len);
    /* refresh the menu with the new file; stay in the current UI if SD
     * went missing mid-write */
    sd_ok = sd_mount() && sd_scan();
    if (sd_ok && ui != UI_PLAY) {
        menu_sel = 0;
        menu_draw();
        ui = UI_MENU;
    }
}

/* ---- serial ingest: same parser as SD files + W-relay snoop ---------- */

static void ingest_serial()
{
    while (Serial.available()) {
        char c = (char)Serial.read();

        if (wr_active) { /* relay mode: all bytes -> buffered file writes */
            wr_buf[wr_buf_len++] = c;
            wr_len++;
            if (wr_buf_len == sizeof(wr_buf))
                wr_flush();
            /* E-terminator detection WITHOUT the parser (parser is fed
             * nothing during relay). A real E line is "\x01E\n": SOH, E,
             * newline — two content bytes. Words like "Edukasi" start
             * with E but lack the SOH, so they never match. */
            static bool line_is_e = false;
            static uint8_t line_len = 0;
            if (c == '\n') {
                if (line_is_e && line_len == 2) {
                    wr_close();
                    return; /* done relaying; rest is normal ingest */
                }
                line_len = 0;
                line_is_e = false;
            } else {
                if (line_len == 0)
                    line_is_e = (c == '\x01'); /* SOH: provisional E line */
                else if (line_len == 1 && line_is_e)
                    line_is_e = (c == 'E');    /* must be E right after */
                else
                    line_is_e = false;
                line_len++;
            }
            continue;
        }

        rs_feed(&stream, c);

        if (stream.ctl_dispatched) {
            stream.ctl_dispatched = false;
            /* W <name>: start SD-write relay (menu/error states only) */
            if (stream.last_ctl[0] == 'W' && stream.last_ctl[1] == ' ') {
                if (ui == UI_PLAY) {
                    Serial.println("[sd] ERROR: busy (playback active)");
                    continue;
                }
                snprintf(wr_name, sizeof(wr_name), "%s%s",
                         stream.last_ctl[2] == '/' ? "" : "/",
                         stream.last_ctl + 2); /* SD vfs needs absolute */
                if (!SD.begin(BOARD_PIN_SD_CS, SPI, 25000000u)) {
                    Serial.println("[sd] ERROR: card not mounted");
                } else if (wr_file)
                    wr_file.close();
                if (SD.cardType() == CARD_NONE) {
                    Serial.println("[sd] ERROR: no card");
                } else {
                    wr_file = SD.open(wr_name, FILE_WRITE);
                    if (wr_file) {
                        wr_len = 0;
                        wr_buf_len = 0;
                        wr_active = true;
                        Serial.printf("[sd] writing %s\n", wr_name);
                    } else {
                        Serial.println("[sd] ERROR: cannot open for write");
                    }
                }
            }
        }
    }

    if (stream.end_seen && ui != UI_PLAY && !wr_active)
        begin_playback();
}

void setup()
{
    Serial.begin(BOARD_SERIAL_BAUD);
    /* Shared SPI: explicit pins FIRST (deviation 3) — SCK/MOSI/CS owned by
     * this begin; SD.begin re-uses the bus with its own CS later. */
    SPI.begin(BOARD_PIN_SCK, BOARD_PIN_SD_MISO, BOARD_PIN_MOSI, -1);
    pinMode(BOARD_PIN_BTN, INPUT_PULLUP);
    gfx->begin();
    gfx->setRotation(BOARD_LCD_ROT);
    pinMode(BOARD_PIN_BL, OUTPUT);
    digitalWrite(BOARD_PIN_BL, HIGH);
    stream_reset();

    /* boot straight into the menu; serial books still work any time */
    sd_ok = sd_mount() && sd_scan();
    battery_sample(); /* one shot at boot; periodic tick keeps it fresh */
    bat_next_ms = millis() + BOARD_BAT_MENU_MS;
    if (sd_ok) {
        menu_sel = 0;
        menu_draw();
    } else {
        ui = UI_ERR_NOSD;
        menu_error("no SD card");
    }
    Serial.println("[rsvp] ready (menu / SOH S/E protocol)");
}

void loop()
{
    ingest_serial();
    battery_ui_tick();

    btn_evt ev = button_poll();

    switch (ui) {
    case UI_PLAY: {
        if (ev == BTN_SHORT) {
            playing = !playing;
            break;
        }
        if (ev == BTN_LONG) { /* back to menu: rescan, keep list fresh */
            sd_book = false;
            book.close();
            sd_ok = sd_mount() && sd_scan();
            if (sd_ok) {
                menu_sel = 0;
                menu_draw();
                ui = UI_MENU;
            } else {
                ui = UI_ERR_NOSD;
                menu_error("no SD card");
            }
            break;
        }

        static uint32_t next_at = 0;
        if (playing && (int32_t)(millis() - next_at) >= 0) {
            if (sd_book)
                rf_attach(&rd, &r); /* refill window if near its edge */
            const rsvp_view v = rsvp_frame(&r);
            if (!v.text || v.len == 0) {
                playing = false; /* end of stream: park */
                break;
            }
            rsvp_render_frame(gfx, v, RSVP_THEMES[theme_idx], RENDER_CFG);
            rsvp_render_status(gfx, RENDER_CFG, RSVP_THEMES[theme_idx],
                               rsvp_wpm(&r));
            /* one-shot LOW BAT overlay (top-right, accent) */
            if (bat_pct >= 0 && bat_pct < BOARD_BAT_LOW_PCT && !bat_low_shown) {
                bat_low_shown = true;
                gfx->setTextSize(1);
                gfx->setTextBound(0, 0, BOARD_LCD_W, BOARD_LCD_H);
                gfx->setTextColor(RSVP_THEMES[theme_idx].accent.rgb565);
                gfx->setCursor(BOARD_LCD_W - 7 * 6 - 4, 4);
                gfx->print("LOW BAT");
                Serial.println("[bat] LOW BAT");
            }
            next_at = millis() + v.ms;
            rsvp_next(&r);
            if (sd_book) {
                rf_sync(&rd, &r);  /* window offset -> logical pos */
                saved.byte_off = rd.pos;
            } else {
                rsvp_save(&r, theme_idx, &saved);
            }
            // TODO(board): debounce-write `saved` into NVS every ~5s/pause
        }
        break;
    }

    case UI_MENU:
        if (ev == BTN_SHORT && n_files > 0) {
            menu_sel = (menu_sel + 1) % n_files;
            menu_draw();
        } else if (ev == BTN_LONG && n_files > 0) {
            draw_centered("loading...", BOARD_STATUS_RGB565);
            sd_book = true;
            if (sd_open_book(files[menu_sel]))
                begin_playback();
            else
                menu_error("cannot open");
        } else if (ev == BTN_LONG && n_files == 0) {
            /* rescan: lets the user hot-insert a card */
            sd_ok = sd_mount() && sd_scan();
            if (sd_ok) {
                menu_sel = 0;
                menu_draw();
                ui = UI_MENU;
            } else {
                menu_error("no SD card");
            }
        }
        break;

    case UI_ERR_NOSD:
    case UI_ERR_NOFILES:
        if (ev == BTN_LONG) { /* retry: mount + rescan */
            sd_ok = sd_mount() && sd_scan();
            if (sd_ok) {
                menu_sel = 0;
                menu_draw();
                ui = UI_MENU;
            } else {
                menu_error("no SD card");
            }
        }
        break;
    }
}
