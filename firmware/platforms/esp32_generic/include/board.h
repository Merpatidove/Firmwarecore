/* esp32_generic — board constants for a classic ESP32 DevKit + external
 * ST7789 SPI panel + shared-bus microSD + battery divider. Defaults are
 * the common VSPI hookup; override via build_flags (-DBOARD_PIN_SCK=25
 * etc.). TN panels: BOARD_PANEL_IPS=false. */
#ifndef BOARD_H
#define BOARD_H

/* ---- Panel: ST7789 240x320 (no offset on bare breakouts) ---- */
#define BOARD_LCD_NATIVE_W  240
#define BOARD_LCD_NATIVE_H  320
#define BOARD_LCD_COL_OFF   0
#define BOARD_LCD_ROW_OFF   0
#define BOARD_LCD_ROT       0          /* portrait; set 1 for landscape */
#define BOARD_LCD_W         240
#define BOARD_LCD_H         320
#define BOARD_PANEL_IPS     true       /* false for TN panels */

/* ---- Board wires (VSPI defaults) ---- */
#define BOARD_PIN_SCK   18
#define BOARD_PIN_MOSI  23
#define BOARD_PIN_CS    5
#define BOARD_PIN_DC    2
#define BOARD_PIN_RST   4
#define BOARD_PIN_BL    15
#define BOARD_PIN_BTN   0   /* BOOT button (strapping pin: stays pulled up) */

/* ---- microSD shares the VSPI bus; card MISO is the bus MISO (GPIO19).
 * The LCD is write-only, so bus MISO belongs to the card. */
#define BOARD_PIN_SD_CS     21
#define BOARD_PIN_SD_MISO   19 /* bus MISO, owned by the card */
#define BOARD_SD_FILE_MAX  50    /* max .rsvp entries in the menu */
#define BOARD_SD_NAME_MAX  56    /* max basename length (incl NUL) */
#define BOARD_SD_WIN_SIZE  (8 * 1024) /* streaming window (rsvp_file) */

/* ---- Battery gauge: cell -> external divider -> ADC1 pin. GPIO34 is
 * input-only ADC1_CH6 (ADC2 pins unusable with WiFi; GPIO0 is BOOT).
 * DIV_SCALE converts averaged pin millivolts to battery volts — SET THIS
 * to your divider ratio (e.g. 100k/100k to 3.3V rail => ~0.0066 for mV). */
#define BOARD_PIN_BAT_ADC   34
#define BOARD_BAT_DIV_SCALE 0.003f /* pin millivolts -> battery volts */
#define BOARD_BAT_OK_MIN_V  2.5f   /* outside this window = no battery */
#define BOARD_BAT_OK_MAX_V  4.6f
#define BOARD_BAT_MENU_MS   30000UL /* corner-label resample in menu */
#define BOARD_BAT_PLAY_MS   60000UL /* resample cadence during playback */
#define BOARD_BAT_LOW_PCT   15      /* playback LOW BAT warning */

static inline uint8_t board_bat_percent(float v)
{
    static const struct { float v; uint8_t p; } curve[] = {
        {3.30f, 0},  {3.50f, 5},  {3.60f, 10}, {3.65f, 20}, {3.70f, 30},
        {3.75f, 40}, {3.79f, 50}, {3.85f, 60}, {3.92f, 70}, {4.00f, 80},
        {4.10f, 90}, {4.15f, 100},
    };
    const int n = (int)(sizeof(curve) / sizeof(curve[0]));
    if (v <= curve[0].v) return curve[0].p;
    if (v >= curve[n - 1].v) return curve[n - 1].p;
    for (int i = 1; i < n; i++) {
        if (v < curve[i].v) {
            const float r = (v - curve[i - 1].v) / (curve[i].v - curve[i - 1].v);
            return (uint8_t)(curve[i - 1].p + (curve[i].p - curve[i - 1].p) * r + 0.5f);
        }
    }
    return 100;
}

/* ---- MCU memory budget: classic ESP32 DRAM is tight (~160KB free).
 * buf is only the SERIAL book cap — SD books stream from the card with
 * no limit, so buf can stay small. */
#define BOARD_BUF_SIZE      (72 * 1024)
#define BOARD_MAX_SECTIONS  64

/* ---- Serial: UART0 bridge on devkits — no CDC flags needed ---- */
#define BOARD_SERIAL_BAUD   115200

/* ---- Render tuning (shared renderer, rsvp_render.h) ---- */
#define BOARD_FONT      4
#define BOARD_CHAR_W    (6 * BOARD_FONT)
#define BOARD_PIVOT_X   (BOARD_LCD_W * 3 / 10)
#define BOARD_STATUS_RGB565  0x8C73           /* medium grey #8a8f98 */

/* ---- Single-button timing (BOOT btn; active LOW, INPUT_PULLUP) ---- */
#define BOARD_BTN_SHORT_MS   400   /* < this = short press */
#define BOARD_BTN_LONG_MS    800   /* >= this = long press */
#define BOARD_BTN_DEBOUNCE_MS 30

/* ---- Menu layout ---- */
#define BOARD_MENU_ROWS     16    /* visible rows in the file list */

#endif /* BOARD_H */
