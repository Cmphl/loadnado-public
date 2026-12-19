// desktop/build/png-to-bmp.mjs — PNG in, the BMP the portable exe's splash needs out.
//
//     node desktop/build/png-to-bmp.mjs splash.png splash.bmp
//
// Zero dependencies (node's zlib only), like the rest of the repo. It exists because the splash is
// loaded by NSIS's BgImage plugin through Win32 LoadImage(LR_LOADFROMFILE), and that is fussy in a
// way that fails SILENTLY — no splash, no error, the exe just starts as before. Most image tools now
// write a BITMAPV4/V5 header and often 32-bit pixels with alpha; this writes the oldest, most widely
// read form instead: a 40-byte BITMAPINFOHEADER, 24 bits per pixel, BI_RGB (uncompressed), rows
// bottom-up and padded to 4 bytes. Any alpha is composited onto black — render the art opaque.
//
// Reads 8-bit, non-interlaced PNGs of colour type 2 (RGB) or 6 (RGBA) — what a browser screenshot or
// any rasteriser exports by default — and refuses anything else rather than guess.

import { readFileSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let off = 8, w = 0, h = 0, type = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), tag = buf.toString('latin1', off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    if (tag === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); type = data[9];
      if (data[8] !== 8 || (type !== 2 && type !== 6) || data[12] !== 0) throw new Error('need an 8-bit, non-interlaced RGB or RGBA PNG');
    } else if (tag === 'IDAT') idat.push(data);
    else if (tag === 'IEND') break;
    off += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3, stride = w * bpp, raw = inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = px.subarray(y * stride, (y + 1) * stride), up = y ? px.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, b = up ? up[i] : 0, c = up && i >= bpp ? up[i - bpp] : 0;
      let v = src[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      row[i] = v & 255;
    }
  }
  return { w, h, bpp, px };
}

export function encodeBmp24({ w, h, bpp, px }) {
  const rowBytes = (w * 3 + 3) & ~3, size = 54 + rowBytes * h, out = Buffer.alloc(size);
  out.write('BM', 0, 'latin1'); out.writeUInt32LE(size, 2); out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14); out.writeInt32LE(w, 18); out.writeInt32LE(h, 22);   // positive h = bottom-up
  out.writeUInt16LE(1, 26); out.writeUInt16LE(24, 28); out.writeUInt32LE(0, 30);   // 1 plane, 24 bpp, BI_RGB
  out.writeUInt32LE(rowBytes * h, 34); out.writeInt32LE(2835, 38); out.writeInt32LE(2835, 42); // 72 dpi
  for (let y = 0; y < h; y++) {
    const dst = 54 + (h - 1 - y) * rowBytes;
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * bpp, k = bpp === 4 ? px[s + 3] / 255 : 1;
      out[dst + x * 3] = Math.round(px[s + 2] * k);     // B
      out[dst + x * 3 + 1] = Math.round(px[s + 1] * k); // G
      out[dst + x * 3 + 2] = Math.round(px[s] * k);     // R
    }
  }
  return out;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const [, , src, dst] = process.argv;
  if (!src || !dst) { console.error('usage: node png-to-bmp.mjs in.png out.bmp'); process.exit(2); }
  const img = decodePng(readFileSync(src));
  writeFileSync(dst, encodeBmp24(img));
  console.log(`${dst}: ${img.w}×${img.h}, 24-bit BI_RGB, ${(54 + ((img.w * 3 + 3) & ~3) * img.h).toLocaleString('en-US')} bytes`);
}
