// accept-desktop-splash.mjs — the portable exe shows a splash the instant it starts.
//
// WHY THIS EXISTS. The Windows build is a portable exe: before Electron runs at all, it unpacks itself
// into %TEMP% — the whole Chromium runtime, every launch, longest on the first. electron-builder's
// unpacker (templates/nsis/portable.nsi) runs that step SILENTLY unless `portable.splashImage` is set,
// so users double-clicked, saw nothing for several seconds, and double-clicked again. With the image
// set, NSIS's BgImage plugin paints it at native size, centred, before unpacking starts, and takes it
// down just before launching the app — whose own loading overlay then appears ~0.2 s after the page
// starts loading (measured), so the splash covers the gap that was actually dead.
//
// WHAT CAN GO WRONG, SILENTLY. BgImage loads the file through Win32 LoadImage. A BMP it can't read
// does not error: there is simply no splash, exactly as before, and nothing in CI would notice. So
// this pins the FORMAT (40-byte BITMAPINFOHEADER, 24 bpp, BI_RGB, bottom-up — not the V4/V5 headers
// or 32-bit alpha most tools write today), the WIRING (package.json names a file that exists), and
// the SIZE (it is shown at native pixels, so a screen-sized image would cover the screen). And it
// round-trips the zero-dependency converter that produces it, desktop/build/png-to-bmp.mjs.

import { readFileSync, existsSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { decodePng, encodeBmp24 } from '../desktop/build/png-to-bmp.mjs';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };
const root = new URL('../desktop/', import.meta.url);

/** Why a buffer is not a BMP that BgImage/LoadImage reliably reads — or null. */
function whyNotSplashBmp(b) {
  if (b.length < 54 || b.toString('latin1', 0, 2) !== 'BM') return 'not a BMP';
  const hdr = b.readUInt32LE(14), w = b.readInt32LE(18), h = b.readInt32LE(22);
  if (hdr !== 40) return `header is ${hdr} bytes — needs the 40-byte BITMAPINFOHEADER`;
  if (b.readUInt16LE(28) !== 24) return `${b.readUInt16LE(28)} bits per pixel — needs 24`;
  if (b.readUInt32LE(30) !== 0) return 'compressed — needs BI_RGB';
  if (!(w > 0 && h > 0)) return `dimensions ${w}×${h} — needs positive (bottom-up)`;
  if (b.readUInt32LE(10) !== 54) return 'pixel data does not follow the header';
  if (b.length !== 54 + ((w * 3 + 3) & ~3) * h) return 'file length does not match its dimensions';
  return null;
}

console.log('desktop splash');

// 1. Wired: package.json's portable target names a splash that exists.
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
const rel = pkg.build?.portable?.splashImage;
ok(typeof rel === 'string' && rel.endsWith('.bmp'), `build.portable.splashImage names a .bmp (got ${rel})`);
const file = rel && new URL(rel, root);
ok(file && existsSync(file), `and ${rel} exists`);

// 2. The shipped file is the format LoadImage reads, at a splash's size.
if (file && existsSync(file)) {
  const b = readFileSync(file);
  const why = whyNotSplashBmp(b);
  ok(!why, `the splash is a plain 24-bit BMP: ${why}`);
  const w = b.readInt32LE(18), h = b.readInt32LE(22);
  ok(w >= 300 && w <= 640 && h >= 120 && h <= 400, `shown at native size, so it must be card-sized, not screen-sized (${w}×${h})`);
  // Not a blank: the art has a dark ground and light text. Count distinct pixel values.
  const seen = new Set();
  for (let i = 54; i < b.length; i += 3 * 97) seen.add(b.readUIntLE(i, 3));
  ok(seen.size > 20, `the image has content (${seen.size} distinct samples)`);
}

// 3. PROOF THE CHECK CAN FAIL: what a modern encoder writes — a V5 header, 32 bpp — is refused.
{
  const v5 = Buffer.alloc(138 + 4 * 4 * 2);
  v5.write('BM', 0, 'latin1'); v5.writeUInt32LE(138, 10); v5.writeUInt32LE(124, 14);
  v5.writeInt32LE(4, 18); v5.writeInt32LE(2, 22); v5.writeUInt16LE(1, 26); v5.writeUInt16LE(32, 28); v5.writeUInt32LE(3, 30);
  ok(/40-byte/.test(whyNotSplashBmp(v5) || ''), 'known-bad (BITMAPV5HEADER, 32 bpp) was NOT refused — this check cannot fail');
}

// 4. The converter round-trips: a PNG using every filter type comes out as the same pixels.
{
  const w = 5, h = 5, bpp = 3, px = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.push((x * 53 + y * 17) & 255, (x * 7 + y * 91) & 255, (x * y * 29) & 255);
  // Encode each row with filter = y % 5 (None, Sub, Up, Average, Paeth), as a real encoder may.
  const rows = [];
  for (let y = 0; y < h; y++) {
    const f = y % 5, out = [f];
    for (let i = 0; i < w * bpp; i++) {
      const cur = px[y * w * bpp + i], a = i >= bpp ? px[y * w * bpp + i - bpp] : 0, b = y ? px[(y - 1) * w * bpp + i] : 0, c = y && i >= bpp ? px[(y - 1) * w * bpp + i - bpp] : 0;
      const p = a + b - c, pr = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      out.push((cur - [0, a, b, (a + b) >> 1, pr][f] + 256) & 255);
    }
    rows.push(...out);
  }
  const chunk = (tag, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); return Buffer.concat([l, Buffer.from(tag, 'latin1'), data, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
  const bmp = encodeBmp24(decodePng(png));
  ok(!whyNotSplashBmp(bmp), `the converter writes the format it is checked for: ${whyNotSplashBmp(bmp)}`);
  let same = true;
  const rowBytes = (w * 3 + 3) & ~3;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = 54 + (h - 1 - y) * rowBytes + x * 3, s = (y * w + x) * 3;
    if (bmp[d] !== px[s + 2] || bmp[d + 1] !== px[s + 1] || bmp[d + 2] !== px[s]) same = false;
  }
  ok(same, 'every pixel survives PNG → BMP (BGR order, bottom-up rows, 4-byte padding, all five PNG filters)');
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — the portable exe has a splash LoadImage can read, wired and card-sized');
process.exit(fails ? 1 : 0);
