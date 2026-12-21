// OB-16 patch builder: splices the rf_init definition into both fw/main
// copies (checked out in a scratch worktree), then emits a git patch.
const fs = require('fs');
const path = require('path');
const wt = process.argv[2];
if (!wt) throw new Error('usage: node build-ob16-patch.js <worktree-dir>');

const anchor = '#include "rsvp_file.h"\n';
const ins = `
/* OB-16: rf_init is declared in rsvp_file.h and called by every board
 * main.cpp + test_rfile.c, but was never defined anywhere upstream
 * (fw/main tip and Firmwarecore dump both lack it) - SD platforms
 * cannot link. Defined here per the header contract; rf_scan
 * re-zeroes scan state. */
void rf_init(rf_reader *f, const rf_io *io, char *win, uint32_t win_cap,
             rsvp_section *sections, uint16_t max_sections,
             char (*titles)[RSVP_STREAM_TITLE_MAX])
{
    f->io = *io;
    f->win = win;
    f->win_cap = win_cap;
    f->sections = sections;
    f->max_sections = max_sections;
    f->titles = titles;
    f->n_sections = 0;
    f->n_skips = 0;
    f->file_len = 0;
    f->stream_len = 0;
    f->win_start = 0;
    f->win_len = 0;
    f->pos = 0;
    f->end_seen = false;
    f->theme_req = -1;
    f->overflow = false;
}
`;

const files = [
  'firmware/rsvp_file.c',
  'firmware/platforms/waveshare_c6_lcd_147/src/rsvp_file.c',
];
for (const p of files) {
  const full = path.join(wt, p);
  const s = fs.readFileSync(full, 'utf8');
  if (!s.includes(anchor)) throw new Error('anchor miss: ' + p);
  if (s.includes('void rf_init')) throw new Error('already defined: ' + p);
  fs.writeFileSync(full, s.replace(anchor, anchor + ins));
  console.log('spliced', p);
}
