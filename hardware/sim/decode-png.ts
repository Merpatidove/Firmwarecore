// Decode a filter-0 truecolor PNG (this folder's writePng output) and report
// the dominant non-background colors as RGB565 fractions. Debug tool for the
// battery-label color work.
import fs from 'node:fs';
import { inflateSync } from 'node:zlib';
const f = process.argv[2]!;
const b = fs.readFileSync(f);
const w = b.readUInt32BE(20), h = b.readUInt32BE(24);
const stride = 1 + w * 3;
// IDAT: concatenate all IDAT chunks, then inflate.
let idat: Buffer[] = [];
let off = 8;
while (off < b.length) {
  const len = b.readUInt32BE(off);
  const type = b.toString('ascii', off + 4, off + 8);
  if (type === 'IDAT') idat.push(b.subarray(off + 8, off + 8 + len));
  off += 12 + len;
}
const raw = inflateSync(Buffer.concat(idat));
const counts = new Map<string, number>();
for (let y = 0; y < h; y++) {
  const row = y * stride;
  for (let x = 0; x < w; x++) {
    const o = row + 1 + x * 3;
    const r = raw[o]!, g = raw[o + 1]!, bl = raw[o + 2]!;
    if (r + g + bl < 90) continue;
    const k = `${r},${g},${bl}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
}
const top = [...counts].sort((a, c) => c[1] - a[1]).slice(0, 5);
const inv = (v: number) => Math.pow(v / 255, 1 / 2.2);
for (const [k, n] of top) {
  const [r, g, bl] = k.split(',').map(Number);
  const c = [r, g, bl].map((v, i) => Math.round(inv(v) * (i === 1 ? 63 : 31)));
  const pack = (c[0]! << 11) | (c[1]! << 5) | c[2]!;
  console.log(`rgb(${k}) n=${n} -> 565 ${c.join('/')} -> 0x${pack.toString(16).toUpperCase().padStart(4, '0')}`);
}
if (!top.length) console.log(`no non-bg pixels (${w}x${h})`);
