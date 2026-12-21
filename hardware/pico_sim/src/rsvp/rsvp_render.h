/* firmware/rsvp_render.h — shared board-side frame renderer. Header-only,
 * C++ (Arduino_GFX types). One source for all boards: main.cpp passes the
 * view + theme + this board's render config; no per-board draw_frame copies.
 *
 * DEVIATIONS from core/webapp reference (explicit):
 * 1. ORP parking: the pivot glyph is parked at a fixed column (cfg.pivot_x).
 *    The core only reports pivot_byte/pivot_cp; parking the eye position is
 *    a board render choice (Spritz-style). The webapp does the same in JS.
 * 2. Chunk bytes are clamped to 63 codepoints — one-word chunks (companion,
 *    MAX_WORDS=1) always fit.
 * 3. Status bar convention: "wpm  theme" bottom-left, size 1, FIXED medium
 *    grey (cfg.status_rgb565).
 *
 * SCRIPT SUPPORT (rsvp_glyphs.h + generated rsvp_atlas.h):
 *   ASCII        stock 5x7 font via write()
 *   Latin-1+     hand-drawn override cells (umlauts, eszett, accents)
 *   Cyrillic     generated 5x7 cells (atlas CYR tables)
 *   CJK/kana     generated 16-row proportional glyphs (atlas WIDE tables),
 *                drawn at font/2 px per atlas pixel -> 8*font px tall,
 *                baseline-identical to the Latin 8*font row
 *   Arabic       presentation-form glyphs + context shaper (iso/ini/med/
 *                fin forms, lam-alef ligature) + RTL run reversal
 * Unknown codepoints degrade to '?'. Every codepoint = one cell; the pivot
 * maps logical cp index -> visual cell via the shaping log. */
#ifndef RSVP_RENDER_H
#define RSVP_RENDER_H

#include <Arduino_GFX_Library.h>
#include "rsvp_core.h"
#include "rsvp_glyphs.h"
#include "rsvp_atlas.h"

typedef struct {
    uint16_t font;   /* GLCD textsize multiplier; 1 char = 6x8 px * font */
    uint16_t char_w; /* = 6 * font */
    uint16_t pivot_x; /* ORP column (px) the pivot glyph is parked at */
    uint16_t w, h;   /* logical (post-rotation) screen dims */
    uint16_t status_rgb565; /* status-bar text color (see deviation 3) */
} rsvp_render_cfg;

/* ---- atlas lookups (binary search over sorted runs) ----
 * RANGE rows: {lo, hi, idx0} where idx0 = index of cp `lo` in IDX/DATA. */
struct rsvp_cyr_hit { uint8_t col[5]; };
static inline bool rsvp_cyr_lookup(uint16_t cp, uint8_t out[5])
{
    uint32_t lo = 0, hi = sizeof(RSVP_CYR_RANGE) / sizeof(RSVP_CYR_RANGE[0]);
    while (lo < hi) {
        const uint32_t mid = (lo + hi) / 2;
        const uint16_t *r = RSVP_CYR_RANGE[mid];
        if (cp < r[0]) hi = mid;
        else if (cp > r[1]) lo = mid + 1;
        else {
            const uint32_t k = r[2] + (cp - r[0]);
            for (uint8_t i = 0; i < 5; i++)
                out[i] = RSVP_CYR_DATA[k * 5 + i];
            return true;
        }
    }
    return false;
}

struct rsvp_wide_hit { const uint8_t *data; uint8_t w; };
static inline bool rsvp_wide_lookup(uint16_t cp, rsvp_wide_hit &out)
{
    uint32_t lo = 0, hi = sizeof(RSVP_WIDE_RANGE) / sizeof(RSVP_WIDE_RANGE[0]);
    while (lo < hi) {
        const uint32_t mid = (lo + hi) / 2;
        const uint16_t *r = RSVP_WIDE_RANGE[mid];
        if (cp < r[0]) hi = mid;
        else if (cp > r[1]) lo = mid + 1;
        else {
            const uint32_t k = r[2] + (cp - r[0]);
            out.w = (uint8_t)RSVP_WIDE_IDX[k][1];
            out.data = &RSVP_WIDE_DATA[RSVP_WIDE_IDX[k][0]];
            return true;
        }
    }
    return false;
}

/* ---- Arabic shaping ----
 * SHAPE rows: {base, iso, ini, med, fin, join}; join: 2=dual 1=right 0=none.
 * Prev/next joinability decides the form; lam+alef collapses to the
 * mandatory lam-alef ligature (FBFC/FBFD; hamza variants via plain forms). */
static const uint32_t *rsvp_arab_find(uint16_t base)
{
    uint32_t lo = 0, hi = RSVP_ARAB_SHAPE_N;
    while (lo < hi) {
        const uint32_t mid = (lo + hi) / 2;
        if (base < RSVP_ARAB_SHAPE[mid][0]) hi = mid;
        else if (base > RSVP_ARAB_SHAPE[mid][0]) lo = mid + 1;
        else return RSVP_ARAB_SHAPE[mid];
    }
    return nullptr;
}
static inline uint16_t rsvp_arab_form(const uint32_t *row, uint8_t form)
{
    return (uint16_t)row[1 + form]; /* 0=iso 1=ini 2=med 3=fin */
}

/* cell classes */
enum {
    CELL_ASCII = 0,   /* draw via write() */
    CELL_LATIN,       /* rsvp_glyphs.h override, 5x7 blit */
    CELL_CYR,         /* atlas 5x7 blit */
    CELL_WIDE,        /* atlas wide blit */
    CELL_UNKNOWN      /* '?' */
};

struct rsvp_cell {
    uint16_t cp;      /* display codepoint (post-shaping for Arabic) */
    uint8_t cls;
    uint8_t logical;  /* logical cp index this cell renders (for pivot) */
};

/* Shape + classify the decoded logical codepoints into draw cells.
 * Returns visual cell count. Arabic subsequence: contiguous joining run
 * gets context forms, then the whole Arabic run is reversed for RTL. */
static uint32_t rsvp_build_cells(const uint16_t *cps, uint32_t n,
                                 rsvp_cell *out, uint32_t cap)
{
    uint32_t n_out = 0;
    uint32_t i = 0;
    while (i < n && n_out < cap) {
        const uint16_t cp = cps[i];
        if (cp >= 0x0621 && cp <= 0x06FF && rsvp_arab_find(cp)) {
            /* collect the maximal Arabic-ish run [i, j) */
            uint32_t j = i;
            while (j < n && cps[j] >= 0x0621 && cps[j] <= 0x06FF)
                j++;
            /* shape the run: form per position */
            for (uint32_t p = i; p < j && n_out < cap; p++) {
                const uint32_t *row = rsvp_arab_find(cps[p]);
                if (!row) { /* unshapeable base: isolation '?' */
                    out[n_out].cp = '?';
                    out[n_out].cls = CELL_UNKNOWN;
                    out[n_out].logical = (uint8_t)p;
                    n_out++;
                    continue;
                }
                const uint8_t jc = (uint8_t)row[5];
                /* prev joins if previous base exists and is dual-joining */
                bool prev_join = p > i && rsvp_arab_find(cps[p - 1]) &&
                                 rsvp_arab_find(cps[p - 1])[5] == 2;
                bool next_join = p + 1 < j && jc == 2 &&
                                 rsvp_arab_find(cps[p + 1]) != nullptr;
                uint8_t form;
                if (prev_join && next_join) form = 2; /* medial */
                else if (prev_join) form = 3;         /* final */
                else if (next_join) form = 1;         /* initial */
                else form = 0;                        /* isolated */
                /* mandatory lam-alef ligature */
                if (cps[p] == 0x0644 && p + 1 < j &&
                    (cps[p + 1] == 0x0627 || cps[p + 1] == 0x0622 ||
                     cps[p + 1] == 0x0623 || cps[p + 1] == 0x0625)) {
                    const bool lig_fin = prev_join;
                    out[n_out].cp = lig_fin ? 0xFBFD : 0xFBFC;
                    out[n_out].cls = CELL_WIDE;
                    out[n_out].logical = (uint8_t)p;
                    n_out++;
                    p++; /* alef consumed */
                    if (n_out < cap) {
                        out[n_out] = out[n_out - 1];
                        out[n_out].logical = (uint8_t)p;
                        /* second logical cp shares the ligature cell; mark
                         * it zero-width by pointing cls at CELL_WIDE too —
                         * layout gives the cell its width once (see draw). */
                        n_out++;
                    }
                    continue;
                }
                const uint16_t pf = rsvp_arab_form(row, form);
                out[n_out].cp = pf ? pf : '?';
                out[n_out].cls = CELL_WIDE;
                out[n_out].logical = (uint8_t)p;
                n_out++;
            }
            /* reverse the [run) cells in the out array for RTL */
            /* find where this run starts in out */
            uint32_t rs = n_out - (j - i); /* 1:1 unless ligature shrank it */
            /* recompute safely: walk back while cells belong to this run */
            uint32_t cnt = 0;
            for (uint32_t q = n_out; q > 0; q--) {
                if (out[q - 1].logical >= i && out[q - 1].logical < j) cnt++;
                else break;
            }
            rs = n_out - cnt;
            for (uint32_t q = 0; q < cnt / 2; q++) {
                rsvp_cell tmp = out[rs + q];
                out[rs + q] = out[rs + cnt - 1 - q];
                out[rs + cnt - 1 - q] = tmp;
            }
            i = j;
            continue;
        }
        /* non-Arabic classification */
        if (cp < 0x80) {
            out[n_out].cp = cp;
            out[n_out].cls = CELL_ASCII;
        } else if (rsvp_find_glyph(cp)) {
            out[n_out].cp = cp;
            out[n_out].cls = CELL_LATIN;
        } else if (cp >= 0x0400 && cp <= 0x04FF) {
            out[n_out].cp = cp;
            out[n_out].cls = CELL_CYR;
        } else {
            rsvp_wide_hit wh;
            out[n_out].cp = cp;
            out[n_out].cls = rsvp_wide_lookup(cp, wh) ? CELL_WIDE : CELL_UNKNOWN;
        }
        out[n_out].logical = (uint8_t)i;
        n_out++;
        i++;
    }
    return n_out;
}

/* Blit one wide glyph at scale ws. Transparent bg (cells never overlap). */
static inline void rsvp_blit_wide(Arduino_GFX *gfx, const rsvp_wide_hit &g,
                                  int16_t x, int16_t y, uint8_t ws,
                                  uint16_t color)
{
    gfx->startWrite();
    for (uint8_t col = 0; col < g.w; col++) {
        const uint8_t lo = g.data[col * 2], hi = g.data[col * 2 + 1];
        for (uint8_t row = 0; row < 16; row++) {
            const bool on = ((row < 8 ? lo : hi) >> (row & 7)) & 1;
            if (!on)
                continue;
            const int16_t py = y + row * ws;
            if (ws == 1)
                gfx->writePixelPreclipped(x + col, py, color);
            else
                gfx->writeFillRectPreclipped(x + col * ws, py, ws, ws, color);
        }
    }
    gfx->endWrite();
}

/* Blit one 5x7 cell (col-major bytes, bit j = row j) at scale cfg.font. */
static inline void rsvp_blit_5x7(Arduino_GFX *gfx, const uint8_t col[5],
                                 int16_t x, int16_t y, uint8_t fs,
                                 uint16_t color, uint16_t bg)
{
    gfx->startWrite();
    for (uint8_t c = 0; c < 5; c++) {
        for (uint8_t row = 0; row < 8; row++) {
            const int16_t py = y + row * fs;
            if (col[c] & (1u << row)) {
                if (fs == 1)
                    gfx->writePixelPreclipped(x + c, py, color);
                else
                    gfx->writeFillRectPreclipped(x + c * fs, py, fs, fs, color);
            } else {
                gfx->writeFillRectPreclipped(x + c * fs, py, fs, fs, bg);
            }
        }
    }
    gfx->writeFillRectPreclipped(x + 5 * fs, y, fs, 8 * fs, bg);
    gfx->endWrite();
}

static inline void rsvp_render_frame(Arduino_GFX *gfx, const rsvp_view &v,
                                     const rsvp_theme &t,
                                     const rsvp_render_cfg &cfg)
{
    gfx->fillScreen(t.bg.rgb565);
    if (!v.text || v.len == 0)
        return;

    /* decode: logical codepoints */
    uint16_t cps[64];
    uint32_t n = 0;
    {
        uint32_t i = 0;
        while (i < v.len && n < sizeof(cps) / sizeof(cps[0])) {
            const uint8_t c = (uint8_t)v.text[i];
            if (c < 0x80) {
                cps[n++] = c;
                i++;
                continue;
            }
            uint32_t cpv = 0;
            uint8_t seq = 0;
            if ((c & 0xE0) == 0xC0) { cpv = c & 0x1F; seq = 1; }
            else if ((c & 0xF0) == 0xE0) { cpv = c & 0x0F; seq = 2; }
            else if ((c & 0xF8) == 0xF0) { cpv = c & 0x07; seq = 3; }
            else { i++; continue; }
            i++;
            while (seq-- && i < v.len && ((uint8_t)v.text[i] & 0xC0) == 0x80)
                cpv = (cpv << 6) | (uint8_t)(v.text[i++] & 0x3F);
            cps[n++] = (uint16_t)(cpv < 0x10000 ? cpv : '?');
        }
    }

    /* pivot: logical cp index (core provides it; trust but clamp) */
    uint32_t pivot_cp = v.pivot_cp;
    if (pivot_cp > n - 1)
        pivot_cp = n - 1;

    /* build visual cells (shaping + RTL) */
    rsvp_cell cells[80]; /* 64 cps + ligature slack */
    const uint32_t nc = rsvp_build_cells(cps, n, cells,
                                         sizeof(cells) / sizeof(cells[0]));

    /* find the visual cell that renders the pivot logical cp */
    int32_t pivot_vis = -1;
    for (uint32_t k = 0; k < nc; k++)
        if (cells[k].logical == pivot_cp) { pivot_vis = (int32_t)k; break; }
    if (pivot_vis < 0)
        pivot_vis = (int32_t)nc - 1;

    /* pass 1: measure advances up to the pivot */
    const uint8_t ws = cfg.font >= 2 ? (uint8_t)(cfg.font / 2) : 1; /* wide px scale */
    int16_t pivot_px = 0;
    for (uint32_t k = 0; k < (uint32_t)pivot_vis; k++) {
        if (cells[k].cls == CELL_WIDE) {
            rsvp_wide_hit wh;
            if (rsvp_wide_lookup(cells[k].cp, wh))
                pivot_px += (int16_t)((wh.w + 1) * ws);
            else
                pivot_px += (int16_t)cfg.char_w;
        } else {
            pivot_px += (int16_t)cfg.char_w;
        }
    }
    /* half of the pivot cell itself for a centered eye stop */
    if (cells[pivot_vis].cls == CELL_WIDE) {
        rsvp_wide_hit wh;
        if (rsvp_wide_lookup(cells[pivot_vis].cp, wh))
            pivot_px += (int16_t)(wh.w * ws / 2);
        else
            pivot_px += (int16_t)(cfg.char_w / 2);
    } else {
        pivot_px += (int16_t)(cfg.char_w / 2);
    }

    int16_t x = (int16_t)cfg.pivot_x - pivot_px;
    if (x < 0)
        x = 0;
    const int16_t y = ((int16_t)cfg.h - 8 * (int16_t)cfg.font) / 2;

    gfx->setTextBound(0, 0, cfg.w, cfg.h);
    gfx->setTextSize(cfg.font); /* write() path: glyph scale = font */

    /* pass 2: draw. Latin/ASCII share the write() path ONLY when the whole
     * run is narrow; mixed lines position every cell explicitly. */
    for (uint32_t k = 0; k < nc; k++) {
        if (x > (int16_t)cfg.w)
            break; /* rest of the line is further right */
        const uint16_t color = ((int32_t)k == pivot_vis) ? t.accent.rgb565
                                                         : t.fg.rgb565;
        const rsvp_cell &cl = cells[k];
        int16_t adv = cfg.char_w;
        if (cl.cls == CELL_WIDE) {
            rsvp_wide_hit wh;
            if (rsvp_wide_lookup(cl.cp, wh)) {
                rsvp_blit_wide(gfx, wh, x, y, ws, color);
                adv = (int16_t)((wh.w + 1) * ws);
            } else {
                gfx->setCursor(x, y);
                gfx->setTextColor(color);
                gfx->write('?');
            }
        } else if (cl.cls == CELL_ASCII) {
            gfx->setCursor(x, y);
            gfx->setTextColor(color);
            gfx->write((char)cl.cp);
        } else if (cl.cls == CELL_LATIN) {
            const rsvp_glyph5x7 *g = rsvp_find_glyph(cl.cp);
            rsvp_blit_5x7(gfx, g->col, x, y, (uint8_t)cfg.font, color,
                          t.bg.rgb565);
        } else if (cl.cls == CELL_CYR) {
            uint8_t colb[5];
            if (rsvp_cyr_lookup(cl.cp, colb))
                rsvp_blit_5x7(gfx, colb, x, y, (uint8_t)cfg.font, color,
                              t.bg.rgb565);
            else {
                gfx->setCursor(x, y);
                gfx->setTextColor(color);
                gfx->write('?');
            }
        } else {
            gfx->setCursor(x, y);
            gfx->setTextColor(color);
            gfx->write('?');
        }
        x += adv;
    }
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
