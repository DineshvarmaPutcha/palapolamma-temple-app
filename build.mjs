import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DIST = path.resolve('dist');
const ICONS = path.join(DIST, 'icons');

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(ICONS, { recursive: true });

for (const file of ['index.html', 'code_artifact.html', 'manifest.webmanifest', 'sw.js']) {
  if (fs.existsSync(file)) {
    fs.copyFileSync(file, path.join(DIST, file));
  }
}

// CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function clamp(v, a = 0, b = 1) { return v < a ? a : v > b ? b : v; }
function smoothstep(e0, e1, x) { const t = clamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); }
function mix(a, b, t) { return a + (b - a) * t; }
function blend(dst, srcR, srcG, srcB, a) {
  const t = clamp(a);
  if (t <= 0) return;
  dst[0] = mix(dst[0], srcR, t);
  dst[1] = mix(dst[1], srcG, t);
  dst[2] = mix(dst[2], srcB, t);
}

// Point-in-petal SDF approximation in local coordinates (origin at base, pointing up toward -tipLen)
function petalEval(x, y, baseY, halfW, tipY) {
  const h = baseY - tipY;
  const u = (baseY - y) / h; // 0 at base, 1 at tip
  if (u < -0.05 || u > 1.05) return { fill: 0, edge: 0, u: 0 };
  const uc = clamp(u, 0, 1);
  // Smooth pointed lotus silhouette: widest near u=0.35, sharp tip at u=1
  const w = halfW * Math.pow(Math.sin(Math.PI * Math.pow(uc, 0.72)), 0.85);
  const d = Math.abs(x) - w;
  const fill = smoothstep(1.8, -1.8, d) * smoothstep(-0.02, 0.02, u) * smoothstep(1.02, 0.98, u);
  const edge = Math.exp(-Math.pow(d / 2.2, 2)) * (u >= 0 && u <= 1 ? 1 : 0);
  return { fill, edge, u: uc };
}

function renderIcon(size, contentScale) {
  const rgba = Buffer.alloc(size * size * 4);
  const beadAngles = Array.from({ length: 24 }, (_, i) => (i * 15 * Math.PI) / 180);
  const backAngles = [-108, -82, -56, -28, 0, 28, 56, 82, 108].map((d) => (d * Math.PI) / 180);
  const frontAngles = [-95, -66, -34, 34, 66, 95].map((d) => (d * Math.PI) / 180);
  const inv = 512 / (size * contentScale);
  const half = size / 2;

  const px = [0, 0, 0];

  for (let py = 0; py < size; py++) {
    for (let pxIdx = 0; pxIdx < size; pxIdx++) {
      // Normalized coords in [-256, 256] (scaled by contentScale)
      const ux = (pxIdx + 0.5 - half) / half;
      const uy = (py + 0.5 - half) / half;
      const bgR = Math.hypot(ux, uy);

      // Rich maroon radial background
      const bgT = clamp(bgR / 1.15);
      px[0] = mix(138, 68, bgT);
      px[1] = mix(10, 0, bgT);
      px[2] = mix(10, 0, bgT);

      const x = (pxIdx + 0.5 - half) * inv;
      const y = (py + 0.5 - half) * inv;
      const r = Math.hypot(x, y);

      // Soft warm golden inner halo
      const halo = Math.pow(clamp(1 - r / 182), 1.65) * 0.42;
      blend(px, 255, 212, 84, halo);

      // Outer & inner filigree gold rings
      const outerRing = smoothstep(6.2, 4.4, Math.abs(r - 201));
      blend(px, 232, 178, 42, outerRing);
      const innerRing = smoothstep(2.6, 1.0, Math.abs(r - 184));
      blend(px, 255, 228, 128, innerRing);

      // 24 decorative gold beads between rings
      for (let i = 0; i < beadAngles.length; i++) {
        const bx = Math.cos(beadAngles[i]) * 193;
        const by = Math.sin(beadAngles[i]) * 193;
        const d = Math.hypot(x - bx, y - by);
        if (d < 5.5) blend(px, 255, 228, 128, smoothstep(4.2, 2.8, d));
      }

      // Lotus mandala pivoted at (0, 62)
      const lx = x;
      const ly = y - 62;
      const drawPetalSet = (angles, baseY, halfW, tipY, topRGB, botRGB, edgeW) => {
        for (let i = 0; i < angles.length; i++) {
          const a = -angles[i];
          const ca = Math.cos(a), sa = Math.sin(a);
          const rx = lx * ca - ly * sa;
          const ry = lx * sa + ly * ca;
          const res = petalEval(rx, ry, baseY, halfW, tipY);
          if (res.fill > 0.001) {
            blend(
              px,
              mix(botRGB[0], topRGB[0], res.u),
              mix(botRGB[1], topRGB[1], res.u),
              mix(botRGB[2], topRGB[2], res.u),
              res.fill
            );
            blend(px, 92, 14, 6, res.edge * edgeW);
          }
        }
      };

      drawPetalSet(backAngles, 0, 27, -140, [255, 228, 128], [176, 122, 12], 0.85);
      drawPetalSet(frontAngles, 6, 22, -106, [255, 248, 214], [230, 174, 38], 0.78);

      // Pedestal foot ellipse centered at (0, 112)
      const pedD = Math.hypot(x / 62, (y - 112) / 12);
      const pedGradLen = Math.hypot(x / (62 * 62), (y - 112) / (12 * 12)) || 1;
      const pedDistPx = Math.abs(pedD - 1.0) / pedGradLen;
      const pedFill = smoothstep(1.2, -1.2, (pedD - 1.0) / pedGradLen);
      if (pedFill > 0) {
        const pt = clamp((y - 100) / 24);
        blend(px, mix(255, 176, pt), mix(228, 122, pt), mix(128, 12, pt), pedFill);
      }
      if (pedDistPx < 2.2) blend(px, 92, 14, 6, smoothstep(2.0, 0.5, pedDistPx) * 0.85);

      // Traditional brass diya bowl: curved lower arc from y=54 to y=106, half-width tapering smoothly
      if (y >= 40 && y <= 110) {
        const bt = clamp((y - 54) / 52);
        const bowlHalfW = 92 * Math.sqrt(clamp(1 - bt * bt));
        const topCurve = 54 + 14 * Math.pow(clamp(Math.abs(x) / 92), 1.6);
        const inTop = smoothstep(topCurve - 1.5, topCurve + 1.5, y);
        const inWidth = smoothstep(bowlHalfW + 1.8, bowlHalfW - 1.8, Math.abs(x));
        const bowlFill = y >= 50 ? inTop * inWidth : 0;
        if (bowlFill > 0) {
          const gt = clamp((x + 92) / 184) * 0.45 + bt * 0.55;
          blend(px, mix(255, 176, gt), mix(228, 122, gt), mix(128, 12, gt), bowlFill);
          const sideEdge = bowlHalfW > 4 ? smoothstep(3.2, 0.6, Math.abs(Math.abs(x) - bowlHalfW)) * inTop : 0;
          blend(px, 92, 14, 6, sideEdge * 0.8);
        }
      }

      // Oil ellipse top inside rim centered at (0, 54) with uniform pixel-width stroke
      const rimD = Math.hypot(x / 80, (y - 54) / 12);
      const rimGradLen = Math.hypot(x / (80 * 80), (y - 54) / (12 * 12)) || 1;
      const rimSignedPx = (rimD - 1.0) / rimGradLen;
      const oilFill = smoothstep(0.8, -0.8, rimSignedPx);
      if (oilFill > 0) blend(px, 118, 16, 4, oilFill);
      const rimStroke = smoothstep(2.6, 1.0, Math.abs(rimSignedPx));
      if (rimStroke > 0) blend(px, 255, 228, 128, rimStroke);

      // Flame radiant glow
      const fgR = Math.hypot(x / 80, (y + 36) / 96);
      const fg = Math.pow(clamp(1 - fgR), 2.1) * 0.55;
      blend(px, 255, 215, 92, fg);

      // Outer saffron-amber flame
      if (y >= -126 && y <= 54) {
        const fu = clamp((50 - y) / 172); // 0 bottom, 1 tip
        const fw = 42 * Math.sin(Math.PI * Math.pow(fu, 0.62)) * Math.pow(1 - fu * 0.35, 0.4);
        const fFill = smoothstep(fw + 1.8, fw - 1.8, Math.abs(x)) * smoothstep(0, 0.03, fu) * smoothstep(1.01, 0.98, fu);
        if (fFill > 0) {
          blend(px, mix(238, 255, fu), mix(86, 232, fu), mix(0, 86, fu), fFill);
        }
      }

      // Inner bright cream-yellow flame core
      if (y >= -72 && y <= 46) {
        const iu = clamp((42 - y) / 112);
        const iw = 21 * Math.sin(Math.PI * Math.pow(iu, 0.66));
        const iFill = smoothstep(iw + 1.6, iw - 1.6, Math.abs(x)) * smoothstep(0, 0.04, iu) * smoothstep(1.01, 0.98, iu);
        if (iFill > 0) {
          blend(px, 255, mix(214, 255, iu), mix(70, 240, iu), iFill);
        }
      }

      // Sacred kumkum bindu dot above flame at (0, -152)
      const kd = Math.hypot(x, y + 152);
      if (kd < 13) {
        blend(px, 255, 228, 128, smoothstep(11.2, 9.6, kd));
        blend(px, 210, 22, 22, smoothstep(7.4, 5.8, kd));
      }

      const idx = (py * size + pxIdx) * 4;
      rgba[idx] = Math.round(clamp(px[0], 0, 255));
      rgba[idx + 1] = Math.round(clamp(px[1], 0, 255));
      rgba[idx + 2] = Math.round(clamp(px[2], 0, 255));
      rgba[idx + 3] = 255;
    }
  }

  return encodePng(size, size, rgba);
}

const specs = [
  ['icon-512.png', 512, 0.96],
  ['icon-maskable-512.png', 512, 0.78],
  ['icon-192.png', 192, 0.96],
  ['apple-touch-icon.png', 180, 0.96]
];

for (const [name, size, scale] of specs) {
  const png = renderIcon(size, scale);
  fs.writeFileSync(path.join(ICONS, name), png);
  console.log(`Built dist/icons/${name} (${size}x${size}, ${png.length} bytes)`);
}
