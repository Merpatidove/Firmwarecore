// Minimal FAT16 volume for the virtual SD card (enough for SdFat mount + writes).
// Geometry: 512B/sector, 1 sector/cluster, 2 FATs x 20 sectors, 128 root entries,
// 5000 data sectors -> 4963 clusters >= 4085 => FAT16 (not FAT12).
export const SECTORS_PER_CLUSTER = 1;
export const RESERVED = 1;
export const FAT_SECTORS = 20;
export const ROOT_SECTORS = 8; // 128 entries x 32B = 4096B = 8 sectors
export const DATA_SECTORS = 5000;
export const TOTAL_SECTORS = RESERVED + 2 * FAT_SECTORS + ROOT_SECTORS + DATA_SECTORS;
export const CLUSTER_COUNT = DATA_SECTORS / SECTORS_PER_CLUSTER; // 5000 >= 4085 -> FAT16

export function buildFat16Volume(): Map<number, Uint8Array> {
  const sectors = new Map<number, Uint8Array>();
  const get = (lba: number) => {
    let s = sectors.get(lba);
    if (!s) {
      s = new Uint8Array(512);
      sectors.set(lba, s);
    }
    return s;
  };

  // --- boot sector (LBA 0) ---
  const bs = get(0);
  bs.set([0xeb, 0x3c, 0x90], 0); // jmp + nop
  bs.set([0x52, 0x53, 0x56, 0x4e, 0x41, 0x4e, 0x4f, 0x00], 3); // OEM "RSVNANO"
  bs[0x0b] = 0x00;
  bs[0x0c] = 0x02; // bytes/sector = 512
  bs[0x0d] = SECTORS_PER_CLUSTER;
  bs[0x0e] = RESERVED & 0xff;
  bs[0x0f] = RESERVED >> 8;
  bs[0x10] = 2; // number of FATs
  bs[0x11] = 0x80;
  bs[0x12] = 0x00; // root entries = 128
  bs[0x13] = TOTAL_SECTORS & 0xff;
  bs[0x14] = (TOTAL_SECTORS >> 8) & 0xff; // totsec16
  bs[0x15] = 0xf8; // media
  bs[0x16] = FAT_SECTORS & 0xff;
  bs[0x17] = (FAT_SECTORS >> 8) & 0xff; // secpfat
  bs[0x18] = 0x20;
  bs[0x19] = 0x00; // sectors/track placeholder
  bs[0x1a] = 0x10;
  bs[0x1b] = 0x00; // heads placeholder
  bs[0x1c] = 0;
  bs[0x1d] = 0;
  bs[0x1e] = 0;
  bs[0x1f] = 0; // hidden
  bs[0x20] = 0x00;
  bs[0x21] = 0x00;
  bs[0x22] = 0x00;
  bs[0x23] = 0x00; // totsec32 = 0 (use 16)
  bs[0x24] = 0x80; // drive number
  bs[0x25] = 0x00;
  bs[0x26] = 0x29; // extended boot signature
  bs[0x27] = 0x12;
  bs[0x28] = 0x34;
  bs[0x29] = 0x56;
  bs[0x2a] = 0x78; // volume id
  bs.set([0x52, 0x53, 0x56, 0x4e, 0x41, 0x4e, 0x4f, 0x32, 0x35, 0x36, 0x00], 0x2b); // label
  bs.set([0x46, 0x41, 0x54, 0x31, 0x36, 0x20, 0x20, 0x20], 0x36); // "FAT16   "
  bs[510] = 0x55;
  bs[511] = 0xaa;

  // --- FATs (LBA 1..40) ---
  for (const fatLba of [1, 1 + FAT_SECTORS]) {
    const f = get(fatLba);
    f[0] = 0xf8;
    f[1] = 0xff;
    f[2] = 0xff;
    f[3] = 0xff;
  }

  // root dir + data areas stay zero = empty volume
  return sectors;
}

/** Write a file into the volume (test seeding): LFN entries + 8.3 alias
 * entry + FAT chain. Real .rsvp names are 4-char-extension, so LFN is not
 * optional - the firmware's SD library lists books by long name. */
export function writeFileToVolume(
  sectors: Map<number, Uint8Array>,
  longName: string,
  content: string,
): void {
  const m = longName.toUpperCase().match(/^([A-Z0-9_~]{1,60})\.([A-Z0-9_~]{1,30})$/);
  if (!m) throw new Error(`bad name: ${longName}`);
  // shortcut: bases here are <=6 chars, alias = base+~1, ext truncated to 3
  const aliasBase = (m[1].slice(0, 6) + '~1').padEnd(8, ' ');
  const aliasExt = m[2].slice(0, 3).padEnd(3, ' ');
  const short11 = aliasBase + aliasExt;
  let chk = 0;
  for (const ch of short11) chk = (((chk & 1) << 7) + (chk >> 1) + ch.charCodeAt(0)) & 0xff;

  const rootStart = RESERVED + 2 * FAT_SECTORS;
  const dataStart = rootStart + ROOT_SECTORS;
  const get = (lba: number) => {
    let s = sectors.get(lba);
    if (!s) {
      s = new Uint8Array(512);
      sectors.set(lba, s);
    }
    return s;
  };
  const rootEntry = (idx: number) => get(rootStart + Math.floor(idx / 16)).subarray((idx % 16) * 32, (idx % 16) * 32 + 32);

  // first free root run (contiguous: LFN chain + short entry)
  let e = 0;
  const need = Math.ceil(longName.length / 13) + 1;
  for (; e + need <= 128; e++) {
    let free = true;
    for (let k = 0; k < need; k++)
      if (rootEntry(e + k)[0] !== 0x00) { free = false; break; }
    if (free) break;
  }
  if (e + need > 128) throw new Error('root directory full');

  // LFN entries physically REVERSED (FAT spec): last fragment (0x40) first,
  // seq 1 immediately before the short entry.
  const nameChars = longName.split('');
  for (let k = 0; k < need - 1; k++) {
    const ent = rootEntry(e + (need - 2 - k)); // reversed physical slot
    const seq = k + 1;
    ent[0] = seq === need - 1 ? 0x40 | seq : seq;
    ent[11] = 0x0f; // attr: volume-label|hidden|system = LFN
    ent[12] = 0;
    ent[13] = chk;
    ent[26] = 0;
    ent[27] = 0;
    for (let i = 0; i < 13; i++) {
      const ci = k * 13 + i;
      const cp = ci < nameChars.length ? nameChars[ci].charCodeAt(0) : ci === nameChars.length ? 0 : 0xffff;
      const o = i < 5 ? 1 + i * 2 : i < 11 ? 14 + (i - 5) * 2 : 28 + (i - 11) * 2;
      ent[o] = cp & 0xff;
      ent[o + 1] = (cp >> 8) & 0xff;
    }
  }

  const s = rootEntry(e + need - 1);
  s.set(short11.split('').map((c) => c.charCodeAt(0)));
  s[11] = 0x20; // archive
  // timestamps (fixed, valid)
  s[14] = 0x00; s[15] = 0x48; // create time
  s[16] = 0x21; s[17] = 0x59; // create date 2024-01-01
  s[18] = 0x21; s[19] = 0x59; // access date
  s[22] = 0x00; s[23] = 0x48; // write time
  s[24] = 0x21; s[25] = 0x59; // write date

  const bytes = Array.from(content, (c) => c.charCodeAt(0) & 0xff);
  const clusters = Math.ceil(bytes.length / (512 * SECTORS_PER_CLUSTER));
  const firstFreeCluster = (() => {
    // search across ALL FAT sectors (cluster >=256 lives in LBA 2+);
    // indexing sector 1 past 512 bytes yields undefined -> coerces to 0
    // and hands out USED clusters (demian+emil chains collided).
    for (let c = 2; c < 2 + CLUSTER_COUNT; c++) {
      const fsec = get(RESERVED + Math.floor((c * 2) / 512));
      const v = fsec[(c * 2) % 512] | (fsec[(c * 2) % 512 + 1] << 8);
      if (v === 0x0000) return c;
    }
    throw new Error('volume full');
  })();
  // allocate chain in FAT 0 — FAT spans multiple 512B sectors
  // (cluster c lives in FAT LBA RESERVED + floor(c*2/512), byte (c*2)%512)
  for (let i = 0; i < clusters; i++) {
    const c = firstFreeCluster + i;
    const val = i === clusters - 1 ? 0xffff : c + 1;
    const fsec = get(RESERVED + Math.floor((c * 2) / 512));
    fsec[(c * 2) % 512] = val & 0xff;
    fsec[(c * 2) % 512 + 1] = (val >> 8) & 0xff;
  }
  s[26] = firstFreeCluster & 0xff;
  s[27] = (firstFreeCluster >> 8) & 0xff;
  s[28] = bytes.length & 0xff;
  s[29] = (bytes.length >> 8) & 0xff;
  s[30] = (bytes.length >> 16) & 0xff;
  s[31] = (bytes.length >> 24) & 0xff;

  // data: 1 sector/cluster
  for (let i = 0; i < clusters; i++) {
    const slba = dataStart + (firstFreeCluster + i - 2) * SECTORS_PER_CLUSTER;
    get(slba).set(bytes.slice(i * 512, (i + 1) * 512));
  }
}

/** Read a file's content out of the volume after the firmware wrote to it. */
export function readFileFromVolume(
  sectors: Map<number, Uint8Array>,
  name8dot3: string,
): string | null {
  const rootStart = RESERVED + 2 * FAT_SECTORS;
  const dataStart = rootStart + ROOT_SECTORS;
  const m = name8dot3.toUpperCase().match(/^([A-Z0-9]{1,8})(?:\.([A-Z0-9]{1,3}))?$/);
  if (!m) return null;
  const base = m[1].padEnd(8, ' ');
  const ext = (m[2] ?? '').padEnd(3, ' ');

  for (let e = 0; e < 128; e++) {
    const lba = rootStart + Math.floor(e / 16);
    const s = sectors.get(lba);
    if (!s) continue;
    const off = (e % 16) * 32;
    const nm = String.fromCharCode(...Array.from(s.subarray(off, off + 11)));
    if (nm !== base + ext) continue;
    const clus = s[off + 26] | (s[off + 27] << 8);
    const size = s[off + 28] | (s[off + 29] << 8) | (s[off + 30] << 16) | (s[off + 31] << 24);
    const chunks: string[] = [];
    let c = clus;
    let remaining = size;
    let guard = 0;
    while (c >= 2 && c < 0xfff8 && remaining > 0 && guard++ < 10000) {
      const slba = dataStart + (c - 2) * SECTORS_PER_CLUSTER;
      const ds = sectors.get(slba);
      if (!ds) break;
      const take = Math.min(512, remaining);
      chunks.push(String.fromCharCode(...Array.from(ds.subarray(0, take))));
      remaining -= take;
      // follow FAT chain
      const fatLba = RESERVED + Math.floor((c * 2) / 512);
      const fs = sectors.get(fatLba);
      if (!fs) break;
      const foff = (c * 2) % 512;
      c = fs[foff] | (fs[foff + 1] << 8);
    }
    return chunks.join('');
  }
  return null;
}
