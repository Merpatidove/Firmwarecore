// Verify what actually lands on the virtual card for emil.rsvp: seed it,
// read it back via readFileFromVolume, compare structure with the source.
import * as fs from 'fs';
import { buildFat16Volume, writeFileToVolume, readFileFromVolume, RESERVED } from './fat16.js';

const sectors = buildFat16Volume();
const real = fs.readFileSync('C:/Users/ThinkPad/Downloads/emil.rsvp', 'latin1');
writeFileToVolume(sectors, 'EMIL.RSVP', real);
// locate via LFN+alias manually: scan root for the short entry, then read
// the FAT chain straight out of the sector map (ground truth).
const rootStart = 1 + 2 * 20;
const dataStart = rootStart + 8;
let found = null;
for (let e = 0; e < 128 && !found; e++) {
  const s = sectors.get(rootStart + Math.floor(e / 16))!;
  const off = (e % 16) * 32;
  const nm = Buffer.from(s.subarray(off, off + 11)).toString('latin1');
  if (nm.startsWith('EMIL')) {
    const clus = s[off + 26]! | (s[off + 27]! << 8);
    const size = s[off + 28]! | (s[off + 29]! << 8) | (s[off + 30]! << 16) | (s[off + 31]! << 24);
    found = { nm, clus, size };
    console.log('root entry:', nm, 'cluster:', clus, 'size:', size);
  }
}
if (!found) { console.log('NO ROOT ENTRY'); process.exit(1); }
const chunks: Buffer[] = [];
let c = found.clus, remaining = found.size;
while (c >= 2 && c < 0xfff8 && remaining > 0) {
  const ds = sectors.get(dataStart + (c - 2));
  if (!ds) { console.log('CHAIN GAP at cluster', c); break; }
  const take = Math.min(512, remaining);
  chunks.push(Buffer.from(ds.subarray(0, take)));
  remaining -= take;
  const flba = RESERVED + Math.floor((c * 2) / 512);
  const fat = sectors.get(flba)!;
  c = fat[(c * 2) % 512]! | (fat[(c * 2) % 512 + 1]! << 8);
}
const back = Buffer.concat(chunks).toString('latin1');
console.log('read-back len:', back.length, '(source', real.length + ')');
console.log('identical:', back === real);
console.log('first 40:', JSON.stringify(back.slice(0, 40)));
console.log('SOH count:', (back.match(/\x01/g) ?? []).length);
// FAT forensics around the 255/256 boundary (FAT spans LBAs; index = c*2 % 512 in LBA RESERVED + floor(c*2/512))
for (const c of [254, 255, 256, 257, 311]) {
  const fat = sectors.get(RESERVED + Math.floor((c * 2) / 512))!;
  const v = fat[(c * 2) % 512]! | (fat[(c * 2) % 512 + 1]! << 8);
  console.log(`FAT[${c}] = 0x${v.toString(16)} (next=${v})`);
}
// how many FAT sectors exist vs what cluster 256 needs: fat byte 512-513 is
// in FAT sector 2 (LBA 2) — RESERVED+0 is sector 1; sector index = floor(c*2/512)+1
console.log('cluster 256 FAT bytes live in LBA', 1 + Math.floor((256 * 2) / 512));
console.log('that LBA present:', sectors.has(1 + Math.floor((256 * 2) / 512)));
console.log('fat0 lba1 len:', sectors.get(1)?.length);
console.log('identical:', back === real);
const sohSrc = (real.match(/\x01/g) ?? []).length;
const sohBack = (back.match(/\x01/g) ?? []).length;
console.log('SOH in source:', sohSrc, 'in read-back:', sohBack);
console.log('first 40:', JSON.stringify(back.slice(0, 40)));
console.log('last 20:', JSON.stringify(back.slice(-20)));
