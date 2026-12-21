// Pico rig - the REAL RSVP reader app on the rig pin map (OB-9 port).
// Core is fw/main firmware verbatim (rsvp_core/stream/file/render); glue
// mirrors the pico_st7789 board: Arduino_GFX + Arduino_ST7789, windowed SD
// books via rsvp_file, encoder menu (rotate = cursor / wpm trim, shaft
// short-press = select / play-pause). Hardware facts = pinmap.yaml:
// SPI0 GP18/19/16, TFT CS GP27 DC GP26 RST GP4 BL GP6, SD CS GP5,
// encoder A GP2 B GP3 SW GP13.
// Serial1 = UART0 (GP0/GP1): emulator-only log channel (rp2040js prints
// UART0; USB CDC is invisible to the sim).
#include <Arduino.h>
#include <SPI.h>
#include <SD.h>
#include <ctype.h>
#include <string.h>
#include <Arduino_GFX_Library.h>
#include "rsvp/rsvp_core.h"
#include "rsvp/rsvp_stream.h"
#include "rsvp/rsvp_file.h"
#include "rsvp/rsvp_render.h"

// ---- board constants (pinmap.yaml; memory budget from fw/main pico board.h) ----
#define TFT_SCK   18
#define TFT_MOSI  19
#define TFT_MISO  16
#define TFT_CS    27
#define TFT_DC    26
#define TFT_RST    4
#define TFT_BL     6
#define SD_CS      5
#define ENC_A      2
#define ENC_B      3
#define ENC_SW    13

/* Panel: 2.25" ST7789 8-pin bar module, native 76x284, mounted rotated
 * (user-confirmed photo) -> landscape 284 wide x 76 tall. */
#define BOARD_LCD_W         284
#define BOARD_LCD_H         76
#define BOARD_FONT          4
#define BOARD_CHAR_W        (6 * BOARD_FONT)
#define BOARD_PIVOT_X       (BOARD_LCD_W * 3 / 10)
#define BOARD_STATUS_RGB565 0x8C73
#define BOARD_MAX_SECTIONS  192 /* Emil = 122 S-rows; 64 refused real books */
#define BOARD_SD_WIN_SIZE   (16 * 1024)
#define BOARD_SD_FILE_MAX   50
#define BOARD_SD_NAME_MAX   56
#define BOARD_PANEL_IPS     true
#define WPM_MIN 60
#define WPM_MAX 1200

// ---- power (Pico onboard hardware; official values from pico-examples
// adc/read_vsys: VSYS -> 3x divider -> GP29/ADC3; VBUS presence = GP24) ----
#define PIN_VBUS            24
#define PIN_VSYS_ADC        29          // ADC3
#define BAT_REFUSE_MV       3100        // refuse new book writes below (README rule)
#define BAT_WARN_MV         3300        // warn below
#define BAT_MENU_MS         30000UL     // resample cadence in menu
#define BAT_PLAY_MS         60000UL     // resample cadence during playback
#define SAVE_PATH           "RSVP.SAV"  // fixed 12-byte state slot on the card

// OB-9 note: never touch hardware in global ctors - bus_factory() ran
// SPI.begin() before main() set up clocks and the sim derailed pre-setup.
static Arduino_DataBus *bus = nullptr;
static Arduino_GFX *gfx = nullptr;
static void gfx_init() {
  SPI.setRX(TFT_MISO);
  SPI.setSCK(TFT_SCK);
  SPI.setTX(TFT_MOSI);
  SPI.begin();
  // CS toggled as plain GPIO (GP27 is not a SPI0 CSn pin)
  bus = new Arduino_HWSPI(TFT_DC, TFT_CS);
  gfx = new Arduino_ST7789(bus, TFT_RST, 0 /* rotation 0: panel is mounted
                           rotated; offsets are 0-based and the module has
                           no row offset (76x284 native) */, BOARD_PANEL_IPS,
                           BOARD_LCD_W, BOARD_LCD_H, 0, 0, 0, 0);
}

static const rsvp_render_cfg RENDER_CFG = {
    BOARD_FONT, BOARD_CHAR_W, BOARD_PIVOT_X, BOARD_LCD_W, BOARD_LCD_H,
    BOARD_STATUS_RGB565};

// ---- encoder (KY-040 quadrature table, same ISR as the smoke sketch) ----
volatile int32_t encRaw = 0;
volatile uint8_t lastAB = 0;
const int8_t encTable[16] = {0, 1, -1, 0, -1, 0, 0, 1, 1, 0, 0, -1, 0, -1, 1, 0};
void encoderISR() {
  uint8_t ab = (digitalRead(ENC_A) << 1) | digitalRead(ENC_B);
  encRaw += encTable[(lastAB << 2) | ab];
  lastAB = ab;
}

// emulator-only log channel (UART0 GP0/GP1); compiled out on real hardware
#ifdef SIM_LOG_ENABLED
static bool simUartUp = false;
static void sim_uart() {
  if (!simUartUp) {
    Serial1.begin(115200);
    simUartUp = true;
  }
}
#define SIM_LOG(s) do { sim_uart(); Serial1.println(s); } while (0)
#define SIM_PRINTF(...) do { sim_uart(); Serial1.printf(__VA_ARGS__); } while (0)
#else
#define SIM_LOG(s) do {} while (0)
#define SIM_PRINTF(...) do {} while (0)
#endif

// ---- app state ----
enum Mode : uint8_t { MODE_MENU = 0, MODE_PLAY = 1 };
static Mode mode = MODE_MENU;
static bool playing = false;
static uint8_t theme_idx = 0;
static bool sd_ok = false;
static int sel = 0;

static char files[BOARD_SD_FILE_MAX][BOARD_SD_NAME_MAX];
static uint8_t n_files = 0;

static File book; /* held open across playback refills */
static char sd_win[BOARD_SD_WIN_SIZE];
static rsvp_section sd_sections[BOARD_MAX_SECTIONS];
static char sd_titles[BOARD_MAX_SECTIONS][RSVP_STREAM_TITLE_MAX];
static rf_reader rd;
static rsvp r;
static uint16_t bat_mv_cached = 0; /* for battery_label between ticks */

static bool sd_read_at(void *ud, uint32_t off, char *dst, uint32_t len,
                       uint32_t *got) {
  File *f = (File *)ud;
  if (!f->seek(off)) return false;
  int n = f->read((uint8_t *)dst, len);
  if (n < 0) return false;
  *got = (uint32_t)n;
  return true;
}

// ---- power: battery gauge (VSYS via onboard 3x divider, ADC3/GP29) ----
static bool vbus_present() { return digitalRead(PIN_VBUS) == HIGH; }

static uint16_t bat_mv() {
  // 12-bit, 3.3V ref, official x3 divider; first sample reads low
  // (pico-examples primes the ADC for the same reason) - discard it.
  analogReadResolution(12);
  (void)analogRead(PIN_VSYS_ADC); // prime, discarded
  uint32_t sum = 0;
  for (int i = 0; i < 4; i++) {
    sum += analogRead(PIN_VSYS_ADC); // earlephilhower maps GP29 -> ADC3
    delayMicroseconds(100);
  }
  const uint32_t avg = sum / 4;
  return (uint16_t)((avg * 3300UL * 3UL) / 4095UL);
}

static uint8_t bat_percent(uint16_t mv) {
  static const struct { uint16_t v; uint8_t p; } curve[] = {
      {3300, 0},  {3500, 5},  {3600, 10}, {3650, 20}, {3700, 30},
      {3750, 40}, {3790, 50}, {3850, 60}, {3920, 70}, {4000, 80},
      {4100, 90}, {4150, 100}};
  const int n = (int)(sizeof(curve) / sizeof(curve[0]));
  if (mv <= curve[0].v) return curve[0].p;
  if (mv >= curve[n - 1].v) return curve[n - 1].p;
  for (int i = 1; i < n; i++) {
    if (mv < curve[i].v) {
      const uint16_t span = curve[i].v - curve[i - 1].v;
      return (uint8_t)(curve[i - 1].p +
                       ((uint32_t)(curve[i].p - curve[i - 1].p) * (mv - curve[i - 1].v) + span / 2) / span);
    }
  }
  return 100;
}

// Brownout defense of record (README/GOALS): backlight OFF during SD write
// bursts; refuse state-save when the cell is near-empty.
static void state_save() {
  if (bat_mv() < BAT_REFUSE_MV) {
    SIM_LOG("[pwr] save-refused (low bat)");
    return;
  }
  digitalWrite(TFT_BL, LOW); /* shed the biggest transient load */
  rsvp_state_blob blob;
  rsvp_save(&r, theme_idx, &blob);
  blob.byte_off = rd.pos; /* rsvp_save gives window-relative; persist LOGICAL */
  SD.remove(SAVE_PATH);
  File f = SD.open(SAVE_PATH, FILE_WRITE);
  if (f) {
    f.write((uint8_t *)&blob, sizeof(blob));
    f.close();
    SIM_PRINTF("[pwr] saved pos=%lu wpm=%u\r\n", (unsigned long)blob.byte_off,
               (unsigned)blob.wpm);
  }
  digitalWrite(TFT_BL, HIGH);
}

static void state_load(rsvp_state_blob *blob) {
  File f = SD.open(SAVE_PATH, FILE_READ);
  if (!f) return;
  if (f.read((uint8_t *)blob, sizeof(*blob)) != (int)sizeof(*blob))
    blob->magic = 0;
  f.close();
}

// battery/USB corner label, menu only (C6 semantics: "USB 87%" / "87%"),
// plus one-shot LOW BAT warning below BAT_WARN_MV on battery.
static void battery_label() {
  if (!gfx || bat_mv_cached == 0) return; /* no sample yet: skip */
  const uint8_t pct = bat_percent(bat_mv_cached);
  const bool usb = vbus_present();
  gfx->setTextSize(1);
  gfx->setTextBound(BOARD_LCD_W - 66, 0, 66, 10);
  gfx->setCursor(BOARD_LCD_W - 64, 2);
  gfx->setTextColor(0xB5B6); /* equal-fraction gray: light on panel, mid-gray in gamma previews */
  char buf[12];
  snprintf(buf, sizeof(buf), usb ? "USB %u%%" : "%u%%", (unsigned)pct);
  gfx->print(buf);
  gfx->setTextBound(0, 0, BOARD_LCD_W, BOARD_LCD_H);
}

static void battery_tick(bool in_menu) {
  static uint32_t next_ms = 0;
  static uint16_t last_mv = 0;
  static bool warned = false;
  if (millis() < next_ms && last_mv != 0) return;
  next_ms = millis() + (in_menu ? BAT_MENU_MS : BAT_PLAY_MS);
  last_mv = bat_mv();
  bat_mv_cached = last_mv;
  const uint8_t pct = bat_percent(last_mv);
  const bool usb = vbus_present();
  SIM_PRINTF("[pwr] bat=%umv pct=%u usb=%d warn=%d\r\n", (unsigned)last_mv,
             (unsigned)pct, (int)usb, (int)(!usb && last_mv < BAT_WARN_MV));
  if (mode == MODE_MENU) battery_label(); /* refresh the corner indicator */
  if (!usb && last_mv < BAT_WARN_MV && !warned) {
    warned = true;
    if (gfx) {
      gfx->setTextSize(1);
      gfx->setCursor(BOARD_LCD_W - 60, 14);
      gfx->setTextColor(0xF800); /* red */
      gfx->print("LOW BAT");
    }
  }
}

static void log_state() {
  SIM_PRINTF("[rsvp] st=%u sel=%d files=%u wpm=%u playing=%u pos=%lu\r\n",
             (unsigned)mode, sel, (unsigned)n_files, (unsigned)rsvp_wpm(&r),
             (unsigned)(playing ? 1 : 0), (unsigned long)rd.pos);
}

static int menu_top = 0; /* first visible row: the 76px bar fits 4 size-1 rows */
static bool parked = false; /* end-of-stream reached: knob trims are dead */
static void draw_menu_rows(int a, int b) {
  const rsvp_theme &t = RSVP_THEMES[theme_idx];
  gfx->setTextSize(1);
  gfx->setTextBound(0, 0, BOARD_LCD_W, BOARD_LCD_H);
  for (int i = a; i <= b; i++) {
    if (i < 0 || i >= (int)n_files || i < menu_top || i >= menu_top + 4) continue;
    const int row = 14 + (i - menu_top) * 14;
    gfx->fillRect(0, row, BOARD_LCD_W, 14, t.bg.rgb565);
    gfx->setTextColor(i == sel ? t.accent.rgb565 : t.fg.rgb565); /* accent = THE interactive point */
    gfx->setCursor(8, row + 3);
    gfx->print(files[i]);
  }
}

/* full repaint (mode entry / boot); partial = only the cursor rows change,
 * so knob moves don't flash the panel black (GUI bench caught the blink). */
static void draw_menu(bool full) {
  static int drawn_sel = -1;
  const rsvp_theme &t = RSVP_THEMES[theme_idx];
  if (full) {
    /* window must contain the cursor (park returns with sel=5, hold-exit
     * with sel=0 - a blind reset showed 4 rows with no highlight) */
    if (sel < menu_top) menu_top = sel;
    if (sel >= menu_top + 4) menu_top = sel - 3;
    gfx->fillScreen(t.bg.rgb565);
    gfx->setTextBound(0, 0, BOARD_LCD_W, BOARD_LCD_H);
    gfx->setTextSize(1);
    gfx->setCursor(4, 2);
    gfx->setTextColor(t.guide.rgb565); /* title is chrome (guide color, every theme); accent = interactive only */
    if (parked) {
      gfx->print("END OF BOOK"); /* parked from a finished book */
    } else {
      gfx->print(sd_ok ? "BOOKS" : "NO SD");
    }
    draw_menu_rows(menu_top, menu_top + 3);
    battery_label(); /* corner indicator lives on the menu */
  } else {
    /* keep the cursor inside the 4-row window: scroll like a listbox */
    if (sel < menu_top) menu_top = sel;
    if (sel >= menu_top + 4) menu_top = sel - 3;
    draw_menu_rows(menu_top, menu_top + 3);
  }
  drawn_sel = sel;
}

static bool rsvp_suffix(const char *nm) {
  size_t l = strlen(nm);
  if (l < 5) return false;
  const char *s = ".rsvp";
  const char *e = nm + l - 5;
  for (int i = 0; i < 5; i++)
    if (tolower((unsigned char)e[i]) != s[i]) return false;
  return true;
}

static void list_books() {
  n_files = 0;
  File root = SD.open("/");
  SIM_PRINTF("[rsvp] root=%d lfn-exists=%d\r\n", (bool)root ? 1 : 0,
             (int)SD.exists("/STORY.RSVP"));
  if (!root) return;
  File f = root.openNextFile();
  while (f && n_files < BOARD_SD_FILE_MAX) {
    SIM_PRINTF("[rsvp] ent=%s dir=%d\r\n", f.name(), (int)f.isDirectory());
    if (!f.isDirectory()) {
      const char *nm = f.name();
      const char *slash = strrchr(nm, '/');
      if (slash) nm = slash + 1;
      if (rsvp_suffix(nm)) {
        snprintf(files[n_files], BOARD_SD_NAME_MAX, "%s", nm);
        n_files++;
      }
    }
    f.close();
    f = root.openNextFile();
  }
  root.close();
}

static bool sd_open_book(const char *name) {
  book.close();
  book = SD.open(name);
  if (!book) return false;
  rf_io io = {&book, sd_read_at};
  rf_init(&rd, &io, sd_win, sizeof(sd_win), sd_sections, BOARD_MAX_SECTIONS,
          sd_titles);
  if (!rf_scan(&rd)) {
    book.close();
    /* bench diagnostics: why did the scan refuse this book? */
    SIM_PRINTF("[rf] scan-fail: skips=%u/%u sects=%u/%u ovr=%d end=%d\r\n",
               (unsigned)rd.n_skips, (unsigned)RF_SKIP_MAX,
               (unsigned)rd.n_sections, (unsigned)BOARD_MAX_SECTIONS,
               (int)rd.overflow, (int)rd.end_seen);
    return false;
  }
  if (!rf_prime(&rd, 0)) {
    book.close();
    return false;
  }
  return true;
}

static void select_book() {
  if (n_files == 0) return;
  SIM_PRINTF("[rsvp] open=%s\r\n", files[sel]);
  if (!sd_open_book(files[sel])) {
    SIM_LOG("[rsvp] open-fail");
    return;
  }
  rsvp_init(&r, sd_win, rd.win_len, sd_sections, rd.n_sections);
  r.off = 0; /* fresh open: window starts at logical 0 */
  /* resume: single save slot per device (fw/main C6 semantics). Saved
   * byte_off is LOGICAL; translate through the window, apply wpm+theme
   * manually - rsvp_load would seek window-relative and corrupt r.off. */
  rsvp_state_blob blob;
  state_load(&blob);
  const bool blob_ok = blob.magic == RSVP_STATE_MAGIC && blob.version == 1 &&
                       blob.byte_off > 0 && blob.byte_off < rd.stream_len;
  if (blob_ok && rf_prime(&rd, blob.byte_off)) {
    rsvp_init(&r, sd_win, rd.win_len, sd_sections, rd.n_sections);
    r.off = rd.pos - rd.win_start;
    if (blob.wpm) rsvp_set_wpm(&r, blob.wpm);
    SIM_PRINTF("[rsvp] resume@%lu\r\n", (unsigned long)rd.pos);
  }
  /* theme priority: book request > saved choice > preset default */
  if (rd.theme_req >= 0 && rd.theme_req < RSVP_THEME_PRESETS)
    theme_idx = (uint8_t)rd.theme_req;
  else if (blob_ok && blob.theme_idx < RSVP_THEME_PRESETS)
    theme_idx = blob.theme_idx;
  mode = MODE_PLAY;
  playing = true;
  parked = false; /* fresh open: trim re-armed */
  gfx->fillScreen(RSVP_THEMES[theme_idx].bg.rgb565);
  log_state();
}

static void playback_tick() {
  if (!playing) return;
  static uint32_t next_at = 0;
  if ((int32_t)(millis() - next_at) >= 0) {
    rf_attach(&rd, &r);
    const rsvp_view v = rsvp_frame(&r);
    if (!v.text || v.len == 0) {
      /* end of stream: park by returning to the list. Empirical rule in
       * rp2040js: post-playback RAW gfx calls (fillRect/print) race the
       * last word's in-flight DMA - command bytes vanish nondeterministically
       * (stale 1x1 LCD window, pixels lost, core wedged on TX-full spin).
       * fillScreen-coordinated draws (draw_menu) serialize with DMA and are
       * proven safe: park -> menu, title reads END OF BOOK. */
      playing = false;
      parked = true;
      state_save();
      SIM_LOG("[rsvp] END"); /* bench-visible park marker */
      log_state();
      mode = MODE_MENU;
      menu_top = sel > 2 ? sel - 2 : 0; /* keep the finished row in view */
      draw_menu(true);
      return;
    }
    rsvp_render_frame(gfx, v, RSVP_THEMES[theme_idx], RENDER_CFG);
    rsvp_render_status(gfx, RENDER_CFG, RSVP_THEMES[theme_idx], rsvp_wpm(&r));
    battery_label(); /* keep the indicator live during playback too */
    next_at = millis() + v.ms;
    rsvp_next(&r);
    rf_sync(&rd, &r);
    char w[24];
    uint32_t n = v.len < sizeof(w) - 1 ? v.len : sizeof(w) - 1;
    memcpy(w, v.text, n);
    w[n] = 0;
    SIM_PRINTF("[rsvp] word1:%s\r\n", w);
  }
}

void setup() {
  Serial.begin(115200);
  SIM_LOG("[rig] boot");

  pinMode(TFT_CS, OUTPUT);
  digitalWrite(TFT_CS, HIGH);
  pinMode(SD_CS, OUTPUT);
  digitalWrite(SD_CS, HIGH);
  pinMode(TFT_BL, OUTPUT);
  digitalWrite(TFT_BL, HIGH);

  pinMode(ENC_A, INPUT_PULLUP);
  pinMode(ENC_B, INPUT_PULLUP);
  pinMode(ENC_SW, INPUT_PULLUP);
  lastAB = (digitalRead(ENC_A) << 1) | digitalRead(ENC_B);
  attachInterrupt(digitalPinToInterrupt(ENC_A), encoderISR, CHANGE);
  attachInterrupt(digitalPinToInterrupt(ENC_B), encoderISR, CHANGE);

  sd_ok = SD.begin(SD_CS);
  SIM_LOG(sd_ok ? "[rig] sd=ok" : "[rig] sd=fail");

  pinMode(PIN_VBUS, INPUT);
  gfx_init();
  gfx->begin();
  gfx->setRotation(0);

  if (sd_ok) {
    list_books();
    sel = 0;
    SIM_PRINTF("[rsvp] menu=%d files=%u\r\n", sel, (unsigned)n_files);
  }
  battery_tick(true); /* sample battery BEFORE menu draw so label has data */
  draw_menu(true); /* single paint: list first, then draw (previews caught the double-paint) */
  SIM_LOG("[rig] ready");
}

void loop() {
  /* encoder: menu cursor in MENU, wpm trim in PLAY. KY-040 = 4 quadrature
   * counts per detent; applying the raw count made one click jump 4 items
   * (GUI bench: "turn a little" slammed sel to the end in a burst of
   * menu=2 prints). Consume whole detents, keep the remainder queued. */
  static int32_t last = 0;
  int32_t now = encRaw;
  int32_t steps = (now - last) / 4; /* whole detents */
  if (steps != 0) {
    last += steps * 4;
    if (mode == MODE_MENU) {
      sel += (int)steps;
      if (sel < 0) sel = 0;
      if (sel >= (int)n_files) sel = (int)n_files - 1;
      SIM_PRINTF("[rsvp] menu=%d files=%u\r\n", sel, (unsigned)n_files);
      draw_menu(false); /* partial row repaint: no panel blink */
    } else if (!parked) { /* parked (END): knob is dead - nothing to trim */
      int w = (int)rsvp_wpm(&r) + (int)steps * 10; /* +10 wpm per detent */
      if (w < WPM_MIN) w = WPM_MIN;
      if (w > WPM_MAX) w = WPM_MAX;
      rsvp_set_wpm(&r, (uint16_t)w);
      SIM_PRINTF("[rsvp] wpm=%u\r\n", (unsigned)rsvp_wpm(&r));
    }
  }

  /* shaft press (30ms debounce): select in MENU, play/pause in PLAY */
  static bool swStable = false, swLast = false; /* false = released */
  static uint32_t swMs = 0;
  bool s = digitalRead(ENC_SW) == LOW;
  if (s != swLast) {
    swLast = s;
    swMs = millis();
    SIM_PRINTF("[sw] raw=%d ms=%lu\r\n", (int)s, (unsigned long)millis());
  }
  if (millis() - swMs > 30 && s != swStable) {
    swStable = s;
    SIM_PRINTF("[sw] edge stable=%d mode=%u\r\n", (int)swStable, (unsigned)mode);
    if (swStable) { /* press edge: menu = select; play = pause/resume toggle */
      if (mode == MODE_MENU) select_book();
      else {
        playing = !playing;
        log_state();
        if (!playing) { /* pause = save state (BLK gated, guarded) */
          state_save();
          battery_tick(false);
        }
      }
    } else if (mode == MODE_PLAY) {
      /* release edge: only the hold-exit decision. Resume lives on the
       * press edge - releasing a short pause-press must NOT auto-resume
       * (harness caught it: quick click paused then instantly resumed,
       * pause never stuck). */
      const uint32_t held = millis() - swMs - 30;
      if (held >= 1200) {
        SIM_PRINTF("[sw] hold-exit %lums\r\n", (unsigned long)held);
        state_save();
        mode = MODE_MENU;
        sel = 0;
        draw_menu(true);
        log_state();
      }
    }
  }
  /* live hold detector: while SW is held in PLAY, upgrade long holds to
   * save+exit (playback is already paused from the press edge). The raw
   * edge re-stamps swMs on every bounce, so before the 30ms debounce
   * elapses, millis()-swMs-30 UNDERFLOWS (bench: hold-exit 4294967266ms
   * = -30) and any press instantly exits. Gate on debounce age first. */
  static bool holdShown = false;
  if (mode == MODE_PLAY && swStable && s && millis() - swMs > 30) {
    const uint32_t held = millis() - swMs - 30;
    if (held >= 1200 && !holdShown) {
      holdShown = true;
      SIM_PRINTF("[sw] hold-exit %lums\r\n", (unsigned long)held);
      state_save();
      mode = MODE_MENU;
      sel = 0;
      draw_menu(true);
      log_state();
    }
  } else if (!s) {
    holdShown = false;
  }

  if (mode == MODE_PLAY) playback_tick();
}
