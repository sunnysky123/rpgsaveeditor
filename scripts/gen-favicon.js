// Generates public/favicon.ico (16/32/48 PNG-in-ICO) and public/favicon.svg
// with zero dependencies. Design: blue rounded square + pixel game pad.
// Run: npm run favicon

'use strict';

const zlib = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');

const OUT_ICO = path.join(__dirname, '..', 'public', 'favicon.ico');
const OUT_SVG = path.join(__dirname, '..', 'public', 'favicon.svg');

// ---------- minimal PNG encoder (RGBA8) ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeB = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeB, data])), 0);
  return Buffer.concat([len, typeB, data, crc]);
}

function encodePng(size, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const stride = size * 4 + 1;
    raw[y * stride] = 0; // filter: none
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

// ---------- icon drawing (design grid is 32x32, scaled per size) ----------
const C = {
  bg: [62, 99, 196],     // #3e63c4 accent2
  body: [238, 242, 250], // #eef2fa
  dpad: [42, 53, 80],    // #2a3550
  red: [255, 107, 107],  // #ff6b6b
  btn: [91, 140, 255],   // #5b8cff
};

function drawIcon(size) {
  const px = new Uint8Array(size * size * 4);
  const s = size / 32;

  const inRR = (X, Y, x, y, w, h, r) => {
    if (X < x || X > x + w || Y < y || Y > y + h) return false;
    const nx = Math.min(Math.max(X, x + r), x + w - r);
    const ny = Math.min(Math.max(Y, y + r), y + h - r);
    const dx = X - nx, dy = Y - ny;
    return dx * dx + dy * dy <= r * r;
  };
  const inRect = (X, Y, x, y, w, h) => X >= x && X <= x + w && Y >= y && Y <= y + h;
  const inCircle = (X, Y, cx, cy, r) => {
    const dx = X - cx, dy = Y - cy;
    return dx * dx + dy * dy <= r * r;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // pixel center in design-grid coordinates
      const X = (x + 0.5) / s, Y = (y + 0.5) / s;
      let c = null;
      if (inRR(X, Y, 1, 1, 30, 30, 6)) c = C.bg;
      if (inRR(X, Y, 5, 11, 22, 11, 3)) c = C.body;
      if (inRect(X, Y, 6.5, 14.5, 9, 4)) c = C.dpad;   // dpad horizontal arm
      if (inRect(X, Y, 9, 12, 4, 9)) c = C.dpad;       // dpad vertical arm
      if (inCircle(X, Y, 19.5, 16.5, 2.2)) c = C.red;  // A
      if (inCircle(X, Y, 24.5, 16.5, 2.2)) c = C.btn;  // B
      if (c) {
        const i = (y * size + x) * 4;
        px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
      }
    }
  }
  return Buffer.from(px);
}

// ---------- ICO container (PNG-in-ICO, one entry per size) ----------
function packIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);   // reserved
  header.writeUInt16LE(1, 2);   // type: icon
  header.writeUInt16LE(images.length, 4);
  const entries = Buffer.alloc(16 * images.length);
  let offset = 6 + 16 * images.length;
  const datas = [];
  images.forEach((img, i) => {
    const e = 16 * i;
    entries[e] = img.size === 256 ? 0 : img.size; // width
    entries[e + 1] = img.size === 256 ? 0 : img.size; // height
    entries[e + 2] = 0; // palette
    entries[e + 3] = 0; // reserved
    entries.writeUInt16LE(1, e + 4);       // color planes
    entries.writeUInt16LE(32, e + 6);      // bits per pixel
    entries.writeUInt32LE(img.png.length, e + 8);
    entries.writeUInt32LE(offset, e + 12);
    offset += img.png.length;
    datas.push(img.png);
  });
  return Buffer.concat([header, entries, ...datas]);
}

// ---------- SVG (vector, follows system color scheme) ----------
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <style>
    .bg { fill: #3e63c4; }
    .b2 { fill: #5b8cff; }
    @media (prefers-color-scheme: dark) {
      .bg { fill: #5b8cff; }
      .b2 { fill: #3e63c4; }
    }
  </style>
  <rect class="bg" x="2" y="2" width="60" height="60" rx="12" ry="12"/>
  <rect x="10" y="22" width="44" height="22" rx="6" fill="#eef2fa"/>
  <rect x="13" y="29" width="18" height="8" rx="1.5" fill="#2a3550"/>
  <rect x="18" y="24" width="8" height="18" rx="1.5" fill="#2a3550"/>
  <circle class="b2" cx="39" cy="33" r="4.4"/>
  <circle cx="49" cy="33" r="4.4" fill="#ff6b6b"/>
</svg>
`;

// ---------- generate + self-check ----------
const sizes = [16, 32, 48];
const images = sizes.map((size) => ({ size, png: encodePng(size, drawIcon(size)) }));
fs.mkdirSync(path.dirname(OUT_ICO), { recursive: true });
fs.writeFileSync(OUT_ICO, packIco(images));
fs.writeFileSync(OUT_SVG, SVG, 'utf8');
console.log(`wrote ${OUT_ICO} (${fs.statSync(OUT_ICO).size} bytes)`);
console.log(`wrote ${OUT_SVG} (${fs.statSync(OUT_SVG).size} bytes)`);

const ico = fs.readFileSync(OUT_ICO);
if (ico.readUInt16LE(2) !== 1 || ico.readUInt16LE(4) !== sizes.length) throw new Error('bad ICO header');
for (let i = 0; i < sizes.length; i++) {
  const e = 6 + 16 * i;
  const w = ico[e], h = ico[e + 1];
  const len = ico.readUInt32LE(e + 8);
  const off = ico.readUInt32LE(e + 12);
  const png = ico.subarray(off, off + len);
  if (png[0] !== 0x89 || png.toString('ascii', 1, 4) !== 'PNG') throw new Error(`entry ${i}: not PNG`);
  const iw = png.readUInt32BE(16), ih = png.readUInt32BE(20);
  if (iw !== w || ih !== h) throw new Error(`entry ${i}: size mismatch ${iw}x${ih} vs ${w}x${h}`);
  // parse IDAT chunk properly: [4-byte len]"IDAT"[data][4-byte CRC]
  const idx = png.indexOf(Buffer.from([0x49, 0x44, 0x41, 0x54])); // "IDAT"
  if (idx < 0) throw new Error(`entry ${i}: IDAT not found`);
  const chunkLen = png.readUInt32BE(idx - 4);
  zlib.inflateSync(png.subarray(idx + 4, idx + 4 + chunkLen));
  console.log(`  ok: ${w}x${h}, ${len} bytes PNG`);
}
console.log('ICO self-check passed');
