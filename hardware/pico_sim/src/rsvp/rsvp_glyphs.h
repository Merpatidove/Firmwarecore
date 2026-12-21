/* Latin-1 + German UTF-8 glyph overrides for the classic 5x7 GLCD font.
 *
 * The stock font's high glyphs (>=0x80) are mangled CP437 leftovers (bench:
 * "glyph 228" renders as a full-height 'A' box, useless for Latin text).
 * This table replaces the ones actual books use, PROPERLY drawn in the
 * 5x7 cell - no transliteration digraphs, every codepoint = one 6px cell
 * again, so cursor math stays 1 char = 1 cell.
 *
 * Encoding: 5 bytes/glyph, column-major; each byte's bit j = pixel row j
 * (0 = top), matching Arduino_GFX::drawChar's pgm_read_byte(&font[c*5+i]).
 *
 * Lowercase umlauts: base glyph shifted down 1 row (body rows 2-6 -> 3-7),
 * dots on row 1 (a real x-height diacritic slot). Capitals: glyph shifted
 * down 1 row (full height rows 1-7), dots on row 0. Eszett: drawn from
 * scratch (B-like top, s-spur bottom). Guillemets/quotes/dash/ellipsis:
 * purpose-drawn marks. Verified pixel-rendered in the rig before commit.
 */
#pragma once

struct rsvp_glyph5x7 {
    uint16_t cp;    /* Unicode codepoint (UTF-8 decoded) */
    uint8_t col[5]; /* column bytes, bit j = row j, 0 = top */
};

static const rsvp_glyph5x7 RSVP_LATIN_GLYPHS[] = {
    /* lowercase umlauts (body rows 3-7, dots row 1) */
    {0x00E4, {0x40, 0xAA, 0xA8, 0xF2, 0x80}}, /* ä */
    {0x00F6, {0x38, 0x46, 0x42, 0x46, 0x38}}, /* ö */
    {0x00FC, {0x38, 0x46, 0x42, 0x42, 0x3C}}, /* ü */
    /* capitals with umlaut (body rows 1-7, dots row 0) */
    {0x00C4, {0xF8, 0x25, 0x22, 0x25, 0xF8}}, /* Ä */
    {0x00D6, {0x38, 0x45, 0x42, 0x45, 0x38}}, /* Ö */
    {0x00DC, {0x38, 0x45, 0x42, 0x43, 0x3C}}, /* Ü */
    /* sharp s (Eszett): B-curve top, s-spur bottom */
    {0x00DF, {0x36, 0x49, 0x49, 0x41, 0x22}}, /* ß */
    /* French/European accents seen in real books */
    {0x00E9, {0x08, 0x08, 0x3E, 0x21, 0x1E}}, /* é */
    {0x00E8, {0x10, 0x08, 0x3E, 0x21, 0x1E}}, /* è */
    {0x00EA, {0x11, 0x0A, 0x3E, 0x21, 0x1E}}, /* ê */
    {0x00E7, {0x20, 0x12, 0x0C, 0x04, 0x0C}}, /* ç */
    {0x00E0, {0x01, 0x01, 0x3E, 0x21, 0x1F}}, /* à */
    {0x00E1, {0x08, 0x04, 0x3E, 0x21, 0x1F}}, /* á */
    {0x00EF, {0xAA, 0x00, 0x2A, 0x2A, 0x1E}}, /* ï */
    {0x00F4, {0x39, 0x45, 0x42, 0x45, 0x38}}, /* ô */
    {0x00EE, {0x0A, 0x11, 0x22, 0x22, 0x1D}}, /* î */
    /* typographic marks */
    {0x2018, {0x40, 0x00, 0x30, 0x00, 0x00}}, /* ' left single quote */
    {0x2019, {0x40, 0x00, 0x30, 0x00, 0x00}}, /* ' right single quote */
    {0x201C, {0x90, 0x00, 0xD8, 0x00, 0x00}}, /* " left double quote */
    {0x201D, {0x90, 0x00, 0xD8, 0x00, 0x00}}, /* " right double quote */
    {0x2013, {0x00, 0x00, 0x00, 0xF8, 0x00}}, /* - en dash */
    {0x2014, {0x00, 0x00, 0x00, 0xF8, 0x00}}, /* - em dash */
    {0x2026, {0x20, 0x00, 0x20, 0x00, 0x20}}, /* … ellipsis */
    {0x00AB, {0x44, 0x28, 0x10, 0x28, 0x44}}, /* « left guillemet */
    {0x00BB, {0x10, 0x28, 0x44, 0x28, 0x10}}, /* » right guillemet */
    {0x00A0, {0x00, 0x00, 0x00, 0x00, 0x00}}, /* nbsp */
};

static const rsvp_glyph5x7 *rsvp_find_glyph(uint32_t cp)
{
    for (uint32_t i = 0; i < sizeof(RSVP_LATIN_GLYPHS) / sizeof(RSVP_LATIN_GLYPHS[0]); i++)
        if (RSVP_LATIN_GLYPHS[i].cp == cp)
            return &RSVP_LATIN_GLYPHS[i];
    return nullptr;
}
