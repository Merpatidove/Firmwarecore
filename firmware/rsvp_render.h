/* firmware/rsvp_render.h — shared board-side frame renderer. Header-only,
 * C++ (Arduino_GFX types). One source for all boards: main.cpp passes the
 * view + theme + this board's render config; no per-board draw_frame copies.
 *
 * DEVIATIONS from core/webapp reference (explicit):
 * 1. ORP parking: the pivot glyph is parked at a fixed column (cfg.pivot_x).
 *    The core only reports pivot_byte/pivot_cp; parking the eye position is
 *    a board render choice (Spritz-style). The webapp does the same in JS.
 * 2. Chunk bytes are copied to a stack line[] and clamped to 63 chars —
 *    one-word chunks (companion, MAX_WORDS=1) always fit.
 * 3. Status bar convention: "wpm  theme" bottom-left, size 1, FIXED medium
 *    grey (cfg.status_rgb565) — the night/ocean/forest theme guide colors
 *    are near-invisible on their own dark bg; core palettes stay untouched. */
#ifndef RSVP_RENDER_H
#define RSVP_RENDER_H

/* U8g2lib.h must come first when BOARD_U8G2 is set: including it before
 * Arduino_GFX arms U8G2_FONT_SUPPORT (setUTF8Print, u8g2 setFont). */
#include <U8g2lib.h>
#include <Arduino_GFX_Library.h>
#include "rsvp_core.h"

typedef struct {
    uint16_t font;   /* GLCD textsize multiplier; 1 char = 6x8 px * font */
    uint16_t char_w; /* = 6 * font */
    uint16_t pivot_x; /* ORP column (px) the pivot glyph is parked at */
    uint16_t w, h;   /* logical (post-rotation) screen dims */
    uint16_t status_rgb565; /* status-bar text color (see deviation 3) */
    bool u8g2;       /* UTF-8 u8g2 font mode (pivot/char_w = byte metrics,
                      * approximate for multi-byte glyphs) */
} rsvp_render_cfg;

/* Draw one chunk centered vertically, pivot parked at cfg.pivot_x.
 * cfg.u8g2: UTF-8 text via the built-in u8g2 unifont (all of Unicode);
 * the 3-pass accent split works because write() decodes byte-wise and
 * pivot_byte always lands inside a glyph's byte sequence — worst case a
 * combining mark gets the accent, never a wrong letter. */
static inline void rsvp_render_frame(Arduino_GFX *gfx, const rsvp_view &v,
                                     const rsvp_theme &t,
                                     const rsvp_render_cfg &cfg)
{
    gfx->fillScreen(t.bg.rgb565);
    if (!v.text || v.len == 0)
        return;

    char line[64]; /* stream bytes are not NUL-terminated */
    uint32_t n = v.len < sizeof(line) - 1 ? v.len : sizeof(line) - 1;
    memcpy(line, v.text, n);
    line[n] = 0;

    gfx->setTextBound(0, 0, cfg.w, cfg.h);
    if (cfg.u8g2) {
        gfx->setTextSize(1); /* u8g2 fonts ignore textsize */
        gfx->setUTF8Print(true);
    } else {
        gfx->setTextSize(cfg.font);
    }

    /* ORP parking (deviation 1): shift left so the pivot lands on pivot_x.
     * u8g2 glyph widths differ from char_w, so this is approximate — good
     * enough: the eye anchor stays within ±1 glyph of the mark. */
    int16_t x = (int16_t)cfg.pivot_x - (int16_t)(v.pivot_byte * cfg.char_w);
    if (x < 0)
        x = 0;
    int16_t glyph_h = cfg.u8g2 ? 16 : 8 * (int16_t)cfg.font;
    int16_t y = ((int16_t)cfg.h - glyph_h) / 2;
    gfx->setCursor(x, y);

    /* 3 passes: fg, accent pivot glyph, fg */
    uint32_t i = 0;
    uint32_t seg = v.pivot_byte < n ? v.pivot_byte : n;
    gfx->setTextColor(t.fg.rgb565);
    for (; i < seg; i++) gfx->write(line[i]);
    gfx->setTextColor(t.accent.rgb565);
    if (i < n) gfx->write(line[i++]);
    gfx->setTextColor(t.fg.rgb565);
    for (; i < n; i++) gfx->write(line[i]);
    if (cfg.u8g2)
        gfx->setUTF8Print(false);
}

/* Status line: "<wpm> wpm  <theme>" bottom-left, size 1, fixed grey. */
static inline void rsvp_render_status(Arduino_GFX *gfx,
                                      const rsvp_render_cfg &cfg,
                                      const rsvp_theme &t, uint16_t wpm)
{
    gfx->setTextSize(1);
    gfx->setCursor(4, cfg.h - 10);
    gfx->setTextColor(cfg.status_rgb565);
    gfx->printf("%u wpm  %s", (unsigned)wpm, t.name);
}

#endif /* RSVP_RENDER_H */
