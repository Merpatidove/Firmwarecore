/* waveshare_c6_lcd_147 — board constants for the Waveshare ESP32-C6-LCD-1.47
 * NON-TOUCH. Every hardware fact lives here; main.cpp has no magic numbers.
 * Pinmap verified on the physical board (photos + flash logs, Nov 2026). */
#ifndef BOARD_H
#define BOARD_H

/* ---- Panel: ST7789V, 1.47" IPS, native 172x320, GRAM 240x320 ---- */
#define BOARD_LCD_NATIVE_W  172
#define BOARD_LCD_NATIVE_H  320
#define BOARD_LCD_COL_OFF   34         /* (240-172)/2 on the short axis */
#define BOARD_LCD_ROW_OFF   0
#define BOARD_LCD_ROT       1          /* landscape: logical 320x172, constant */
#define BOARD_LCD_W         320        /* logical (post-rotation) */
#define BOARD_LCD_H         172
#define BOARD_PANEL_IPS     true

/* ---- Board wires (SPI + buttons), physical pin numbers ---- */
#define BOARD_PIN_SCK   7
#define BOARD_PIN_MOSI  6
#define BOARD_PIN_CS    14
#define BOARD_PIN_DC    15
#define BOARD_PIN_RST   21
#define BOARD_PIN_BL    22
#define BOARD_PIN_BTN   9   /* BOOT button */

/* ---- MCU memory budget: ESP32-C6 app DRAM ~320KB ---- */
#define BOARD_BUF_SIZE      (192 * 1024)
#define BOARD_MAX_SECTIONS  128

/* ---- Serial: native USB-CDC (NOT UART0). Requires
 * ARDUINO_USB_CDC_ON_BOOT=1 + ARDUINO_USB_MODE=1 in platformio.ini, else
 * host writes stall after the 64B HW FIFO fills. ---- */
#define BOARD_SERIAL_BAUD   115200

/* ---- Render tuning (shared renderer, rsvp_render.h) ----
 * u8g2 unifont: 16px fixed, full Unicode incl. umlauts (ä ö ü ß).
 * The _h_utf8 mega-array needs U8G2_USE_LARGE_FONTS; the _t_latin
 * variant has the same look at ~2KB flash — good for European books. */
#define BOARD_FONT      4                     /* 24px GLCD fallback */
#define BOARD_CHAR_W    (6 * BOARD_FONT)
#define BOARD_U8G2_FONT u8g2_font_unifont_t_latin
#define BOARD_U8G2      1                     /* 1 = UTF-8 unifont renderer */
#define BOARD_PIVOT_X   (BOARD_LCD_W * 3 / 10)
#define BOARD_STATUS_RGB565  0x8C73           /* medium grey #8a8f98 */

/* ---- SD card slot (shares SPI bus with LCD; own MISO + CS) ---- */
#define BOARD_PIN_SD_CS     4
#define BOARD_PIN_SD_MISO   5
#define BOARD_SD_FILE_MAX   50    /* max .rsvp entries in the menu */
#define BOARD_SD_NAME_MAX   56    /* max basename length (incl NUL) */
#define BOARD_SD_WIN_SIZE   (16 * 1024) /* streaming window (rsvp_file) */

/* ---- Single-button timing (BOOT btn; active LOW, INPUT_PULLUP) ---- */
#define BOARD_BTN_SHORT_MS   400   /* < this = short press */
#define BOARD_BTN_LONG_MS    800   /* >= this = long press */
#define BOARD_BTN_DEBOUNCE_MS 30

/* ---- Menu layout ---- */
#define BOARD_MENU_ROWS     16    /* visible rows in the file list */

/* ---- Battery gauge: BAT pad -> divider -> GPIO0 (ADC1_CH0). Constants and
 * LiPo curve ported from the fork's BoardPower/BatteryCurve (same board). */
#define BOARD_PIN_BAT_ADC   0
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

#endif /* BOARD_H */
