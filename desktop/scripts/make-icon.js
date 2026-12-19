// Writes build/icon.png (1024×1024): indigo rounded square with a white "L". No dependencies.
const fs = require('node:fs'); const zlib = require('node:zlib'); const path = require('node:path');
const N = 1024, inset = 100, rad = 190, ss = 4;
const inRoundRect = (x, y) => {
  const a = inset, b = N - inset;
  if (x < a || x > b || y < a || y > b) return false;
  const cx = Math.min(Math.max(x, a + rad), b - rad), cy = Math.min(Math.max(y, a + rad), b - rad);
  return (x - cx) ** 2 + (y - cy) ** 2 <= rad ** 2;
};
const inL = (x, y) => (x >= 350 && x <= 470 && y >= 290 && y <= 734) || (x >= 350 && x <= 690 && y >= 614 && y <= 734);
const raw = Buffer.alloc((N * 4 + 1) * N);
for (let y = 0; y < N; y++) {
  raw[y * (N * 4 + 1)] = 0;
  for (let x = 0; x < N; x++) {
    let bg = 0, fg = 0;
    for (let i = 0; i < ss; i++) for (let j = 0; j < ss; j++) {
      const px = x + (i + 0.5) / ss, py = y + (j + 0.5) / ss;
      if (inRoundRect(px, py)) { bg++; if (inL(px, py)) fg++; }
    }
    const A = bg / (ss * ss), f = bg ? fg / bg : 0;
    // gradient from #6d4fd8 (top-left) to #5b5bd6 (bottom-right)
    const t = (x + y) / (2 * N);
    const r = 0x6d + (0x4a - 0x6d) * t, g = 0x4f + (0x4f - 0x4f) * t, b = 0xd8 + (0xd0 - 0xd8) * t;
    const o = y * (N * 4 + 1) + 1 + x * 4;
    raw[o] = Math.round(r + (255 - r) * f); raw[o + 1] = Math.round(g + (255 - g) * f); raw[o + 2] = Math.round(b + (255 - b) * f); raw[o + 3] = Math.round(A * 255);
  }
}
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
fs.writeFileSync(path.join(__dirname, '..', 'build', 'icon.png'), png);
console.log('wrote build/icon.png', png.length, 'bytes');
