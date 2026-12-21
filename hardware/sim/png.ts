// Minimal PNG writer for RGB565 framebuffers - no dependencies (node zlib).
// Every preview pixel is the actual RGB565 the firmware pushed over SPI.
import * as fs from 'fs';
import { deflateSync } from 'zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** Convert a Uint16Array RGB565 framebuffer to a truecolor PNG file.
 * gamma: >1 brightens the preview for human viewing (dark themes read as
 * black in raw channel math); 1 = bit-exact. scale: integer zoom for
 * crops (nearest neighbor). crop: [x0,y0,x1,y1] region to encode. */
export function writePng(
  file: string,
  fb: Uint16Array,
  w: number,
  h: number,
  gamma = 1,
  scale = 1,
  crop?: [number, number, number, number],
): void {
  const [cx0, cy0, cx1, cy1] = crop ?? [0, 0, w - 1, h - 1]; // inclusive bounds
  const cw = (cx1 - cx0 + 1) * scale;
  const ch = (cy1 - cy0 + 1) * scale;
  const raw = Buffer.alloc(ch * (1 + cw * 3));
  const r5: number[] = [];
  const g6: number[] = [];
  const b5: number[] = [];
  for (let i = 0; i <= 31; i++) r5.push(Math.round(255 * Math.pow(i / 31, gamma)));
  for (let i = 0; i <= 63; i++) g6.push(Math.round(255 * Math.pow(i / 63, gamma)));
  let o = 0;
  for (let y = cy0; y <= cy1; y++) {
    for (let rep = 0; rep < scale; rep++) {
      raw[o++] = 0; // filter: none
      for (let x = cx0; x <= cx1; x++) {
        const v = fb[y * w + x]!;
        const px = [r5[(v >> 11) & 0x1f]!, g6[(v >> 5) & 0x3f]!, b5[v & 0x1f]!];
        for (let s = 0; s < scale; s++) {
          raw[o++] = px[0]!;
          raw[o++] = px[1]!;
          raw[o++] = px[2]!;
        }
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(cw, 0);
  ihdr.writeUInt32BE(ch, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]);
  fs.writeFileSync(file, png);
}
