import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { chromium } from 'playwright';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const BRAND_DIR = path.join(ROOT, 'docs/assets/brand');
const STORE_DIR = path.join(ROOT, 'docs/assets/store');

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Converts an opaque 32-bit RGBA PNG into a strict 24-bit RGB PNG (colorType = 2,
 * zero alpha channel) required by the Chrome Web Store submission validator, and
 * verifies exact pixel dimensions.
 */
function ensureRgb24Png(pngBuffer, expectedWidth, expectedHeight) {
  if (!pngBuffer.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Invalid PNG signature');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts = [];

  while (offset < pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.toString('ascii', offset + 4, offset + 8);
    const data = pngBuffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (width !== expectedWidth || height !== expectedHeight) {
    throw new Error(
      `PNG dimension mismatch: expected ${expectedWidth}x${expectedHeight}, got ${width}x${height}`,
    );
  }
  if (bitDepth === 8 && colorType === 2) {
    return pngBuffer;
  }
  if (bitDepth !== 8 || colorType !== 6) {
    throw new Error(`Unsupported PNG format for RGB24 conversion: bitDepth=${bitDepth}, colorType=${colorType}`);
  }

  const inflated = zlib.inflateSync(Buffer.concat(idatParts));
  const bpp = 4;
  const srcStride = width * bpp;
  const dstStride = width * 3;
  const rgbOut = Buffer.alloc(height * (1 + dstStride));
  let prevRow = new Uint8Array(srcStride);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + srcStride);
    const filter = inflated[rowStart];
    const currRow = new Uint8Array(srcStride);

    for (let x = 0; x < srcStride; x++) {
      const raw = inflated[rowStart + 1 + x];
      const left = x >= bpp ? currRow[x - bpp] : 0;
      const up = prevRow[x];
      const upLeft = x >= bpp ? prevRow[x - bpp] : 0;
      let recon = raw;
      if (filter === 1) recon = (raw + left) & 0xff;
      else if (filter === 2) recon = (raw + up) & 0xff;
      else if (filter === 3) recon = (raw + ((left + up) >>> 1)) & 0xff;
      else if (filter === 4) recon = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      currRow[x] = recon;
    }

    const dstRowStart = y * (1 + dstStride);
    rgbOut[dstRowStart] = 0; // filter None
    for (let px = 0; px < width; px++) {
      const s = px * 4;
      const d = dstRowStart + 1 + px * 3;
      rgbOut[d] = currRow[s];
      rgbOut[d + 1] = currRow[s + 1];
      rgbOut[d + 2] = currRow[s + 2];
    }
    prevRow = currRow;
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = 2; // colorType = truecolor RGB (no alpha)
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const compressed = zlib.deflateSync(rgbOut, { level: 9 });
  return Buffer.concat([
    PNG_SIG,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>
    <linearGradient id="p1" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#60a5fa"/><stop offset="100%" stop-color="#2563eb"/>
    </linearGradient>
    <linearGradient id="p2" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#34d399"/><stop offset="100%" stop-color="#059669"/>
    </linearGradient>
    <linearGradient id="p3" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#fbbf24"/><stop offset="100%" stop-color="#d97706"/>
    </linearGradient>
    <linearGradient id="p4" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#fb7185"/><stop offset="100%" stop-color="#e11d48"/>
    </linearGradient>
  </defs>
  <rect x="6" y="6" width="116" height="116" rx="28" fill="url(#bg)" stroke="rgba(148,163,184,0.28)" stroke-width="2.5"/>
  <ellipse cx="64" cy="36" rx="18" ry="22" fill="url(#p1)" opacity="0.95"/>
  <ellipse cx="92" cy="64" rx="22" ry="18" fill="url(#p2)" opacity="0.95"/>
  <ellipse cx="64" cy="92" rx="18" ry="22" fill="url(#p3)" opacity="0.95"/>
  <ellipse cx="36" cy="64" rx="22" ry="18" fill="url(#p4)" opacity="0.95"/>
  <circle cx="64" cy="64" r="18" fill="#0b1120"/>
  <circle cx="64" cy="64" r="13.5" fill="none" stroke="#f8fafc" stroke-width="3.5"/>
  <circle cx="64" cy="64" r="4.5" fill="#4f8cff"/>
</svg>
`;

function makePillSvg(label, bg, border, textColor, width) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="34" viewBox="0 0 ${width} 34">
  <rect x="1" y="1" width="${width - 2}" height="32" rx="17" fill="${bg}" stroke="${border}" stroke-width="1.2"/>
  <text x="${width / 2}" y="21.5" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,sans-serif" font-size="13" font-weight="600" fill="${textColor}">${label}</text>
</svg>
`;
}

// 1. README Hero Banner (1280x420 @ 2x => 2560x840)
const BANNER_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1280px;
    height: 420px;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
    background:
      radial-gradient(ellipse 60% 90% at 15% 20%, rgba(79,140,255,0.28), transparent 65%),
      radial-gradient(ellipse 50% 80% at 85% 85%, rgba(52,211,153,0.22), transparent 60%),
      radial-gradient(ellipse 40% 60% at 75% 10%, rgba(251,191,36,0.12), transparent 60%),
      linear-gradient(135deg, #090c14 0%, #0f1626 55%, #0c1220 100%);
    color: #f8fafc;
    position: relative;
    display: flex;
    align-items: center;
    padding: 0 64px;
  }
  .grid {
    position: absolute; inset: 0;
    background-image:
      linear-gradient(rgba(148,163,184,0.06) 1px, transparent 1px),
      linear-gradient(90deg, rgba(148,163,184,0.06) 1px, transparent 1px);
    background-size: 40px 40px;
    mask-image: radial-gradient(ellipse 85% 85% at 50% 50%, black 40%, transparent 100%);
  }
  .wrap {
    position: relative; z-index: 2;
    display: flex; align-items: center; justify-content: space-between;
    width: 100%; gap: 44px;
  }
  .left { max-width: 760px; }
  .badge-row { display: flex; flex-wrap: nowrap; gap: 9px; margin-bottom: 16px; }
  .pill {
    font-size: 11.5px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase;
    padding: 5px 11px; border-radius: 999px; white-space: nowrap;
    background: rgba(79,140,255,0.18); border: 1px solid rgba(79,140,255,0.45); color: #93c5fd;
  }
  .pill.pro {
    background: rgba(167,139,250,0.18); border-color: rgba(167,139,250,0.48); color: #ddd6fe;
  }
  .pill.green {
    background: rgba(52,211,153,0.15); border-color: rgba(52,211,153,0.42); color: #6ee7b7;
  }
  .pill.amber {
    background: rgba(251,191,36,0.15); border-color: rgba(251,191,36,0.4); color: #fde68a;
  }
  h1 {
    font-size: 54px; font-weight: 800; letter-spacing: -0.035em; line-height: 1.06;
    margin-bottom: 12px;
    background: linear-gradient(90deg, #ffffff 0%, #dbeafe 55%, #6ee7b7 100%);
    -webkit-background-clip: text; color: transparent;
  }
  p {
    font-size: 17.5px; line-height: 1.48; color: #cbd5e1; margin-bottom: 20px; font-weight: 400;
  }
  .platforms {
    display: flex; flex-wrap: wrap; gap: 8px;
    font-size: 12.5px; color: #94a3b8; font-weight: 600;
  }
  .plat {
    padding: 6px 12px; border-radius: 10px; white-space: nowrap;
    background: rgba(15,23,42,0.8); border: 1px solid rgba(255,255,255,0.13); color: #e2e8f0;
  }
  .right {
    display: flex; flex-direction: column; align-items: center; gap: 14px;
    background: rgba(15,23,42,0.74);
    border: 1px solid rgba(255,255,255,0.14);
    border-radius: 24px;
    padding: 24px 26px;
    box-shadow: 0 24px 64px rgba(0,0,0,0.55);
    min-width: 332px;
  }
  .logo-box {
    width: 104px; height: 104px;
    filter: drop-shadow(0 12px 28px rgba(79,140,255,0.35));
  }
  .logo-box svg { width: 104px; height: 104px; display: block; }
  .metrics {
    display: grid; grid-template-columns: 1fr 1fr; gap: 10px; width: 100%;
  }
  .m {
    background: rgba(9,12,20,0.78); border: 1px solid rgba(255,255,255,0.09);
    border-radius: 12px; padding: 10px 10px; text-align: center;
  }
  .mv { font-size: 19px; font-weight: 800; color: #60a5fa; }
  .mv.g { color: #34d399; }
  .mv.a { color: #fbbf24; }
  .mv.p { color: #c4b5fd; }
  .ml { font-size: 10.5px; color: #94a3b8; margin-top: 2px; font-weight: 600; white-space: nowrap; }
</style>
</head>
<body>
  <div class="grid"></div>
  <div class="wrap">
    <div class="left">
      <div class="badge-row">
        <span class="pill pro">v2.0 Pro Toolbox</span>
        <span class="pill">Open Source · MIT</span>
        <span class="pill green">Zero Dependencies</span>
        <span class="pill amber">100% Client-Side</span>
      </div>
      <h1>Google Photos Toolbox</h1>
      <p>Immich &amp; PhotoPrism Migration Bridge, Takeout Reconciliation, Non-Lossy Duplicate Merge, 12&#8209;Month Quota Forecasting, Shared Audit &amp; 50k Local IndexedDB Organizer.</p>
      <div class="platforms">
        <span class="plat">Chrome Web Store MV3</span>
        <span class="plat">Firefox Desktop &amp; Android XPI</span>
        <span class="plat">Safari iOS / macOS</span>
        <span class="plat">1-Tap Mobile Bookmarklet</span>
      </div>
    </div>
    <div class="right">
      <div class="logo-box">${LOGO_SVG}</div>
      <div class="metrics">
        <div class="m"><div class="mv g">1,875×</div><div class="ml">50k Repeat Query</div></div>
        <div class="m"><div class="mv">500×</div><div class="ml">Fewer Order Calls</div></div>
        <div class="m"><div class="mv a">20×</div><div class="ml">RPC Multiplexing</div></div>
        <div class="m"><div class="mv p">5 Pro</div><div class="ml">v2.0 Local Engines</div></div>
      </div>
    </div>
  </div>
</body>
</html>`;

// 2. Architecture & Performance Poster (1280x680 @ 2x => 2560x1360)
const POSTER_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1280px;
    height: 680px;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
    background:
      radial-gradient(ellipse 65% 55% at 15% 15%, rgba(79,140,255,0.2), transparent 65%),
      radial-gradient(ellipse 60% 55% at 88% 85%, rgba(52,211,153,0.16), transparent 65%),
      #0a0e17;
    color: #f1f5f9;
    padding: 34px 48px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .top { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 16px; gap: 20px; }
  .kicker { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #60a5fa; margin-bottom: 5px; }
  .title { font-size: 29px; font-weight: 800; letter-spacing: -0.025em; line-height: 1.15; }
  .sub { font-size: 12.5px; color: #94a3b8; white-space: nowrap; }
  .pipeline {
    display: grid; grid-template-columns: repeat(5, 1fr); gap: 14px; margin: 18px 0;
  }
  .stage {
    background: rgba(17,24,39,0.88);
    border: 1px solid rgba(255,255,255,0.11);
    border-radius: 16px;
    padding: 16px;
    display: flex; flex-direction: column; gap: 8px;
    min-height: 222px;
  }
  .stage-num {
    font-size: 10.5px; font-weight: 800; letter-spacing: 0.07em; text-transform: uppercase;
    padding: 4px 9px; border-radius: 999px; width: fit-content; white-space: nowrap;
  }
  .s1 .stage-num { background: rgba(79,140,255,0.18); color: #93c5fd; }
  .s2 .stage-num { background: rgba(52,211,153,0.18); color: #6ee7b7; }
  .s3 .stage-num { background: rgba(251,191,36,0.18); color: #fde68a; }
  .s4 .stage-num { background: rgba(251,113,133,0.18); color: #fda4af; }
  .s5 .stage-num { background: rgba(167,139,250,0.2); color: #ddd6fe; }
  .stage h3 { font-size: 16px; font-weight: 700; color: #f8fafc; line-height: 1.25; }
  .stage p { font-size: 12.2px; color: #94a3b8; line-height: 1.45; }
  .stage code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px; color: #cbd5e1;
    background: rgba(9,12,20,0.82); padding: 6px 9px; border-radius: 8px;
    border: 1px solid rgba(255,255,255,0.08); margin-top: auto; white-space: nowrap;
  }
  .bottom {
    display: grid; grid-template-columns: 1.32fr 1fr; gap: 18px;
  }
  .card {
    background: rgba(17,24,39,0.8);
    border: 1px solid rgba(255,255,255,0.11);
    border-radius: 16px;
    padding: 18px 22px;
  }
  .card h4 { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #94a3b8; margin-bottom: 13px; }
  .bar-row { display: grid; grid-template-columns: 182px 1fr 82px; align-items: center; gap: 12px; margin-bottom: 11px; font-size: 13px; }
  .bar-row:last-child { margin-bottom: 0; }
  .track { height: 10px; border-radius: 999px; background: rgba(255,255,255,0.08); overflow: hidden; }
  .fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #4f8cff, #34d399); }
  .val { text-align: right; font-weight: 800; color: #34d399; font-family: ui-monospace, monospace; }
  .targets { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .tgt {
    background: rgba(9,12,20,0.76); border: 1px solid rgba(255,255,255,0.09);
    border-radius: 12px; padding: 12px 13px;
  }
  .tgt strong { display: block; font-size: 13px; color: #f8fafc; margin-bottom: 3px; }
  .tgt span { font-size: 11.5px; color: #94a3b8; line-height: 1.35; display: block; }
</style>
</head>
<body>
  <div class="top">
    <div>
      <div class="kicker">v2.0 Pro Toolbox · Architecture &amp; Verified Performance Evidence</div>
      <div class="title">Organize, Deduplicate, Forecast &amp; Migrate 100,000+ Photos — 100% Locally</div>
    </div>
    <div class="sub">CWS MV3 · Firefox Desktop &amp; Android · WebKit/Safari · Trusted Types Clean</div>
  </div>

  <div class="pipeline">
    <div class="stage s1">
      <span class="stage-num">01 · Forecast</span>
      <h3>Quota Forecasting</h3>
      <p>12-month burn-rate chart, projected fill date, recipe runway gains &amp; 100-pt Library Health Score.</p>
      <code>O(n) · 100k items</code>
    </div>
    <div class="stage s2">
      <span class="stage-num">02 · Migrate</span>
      <h3>Migration Bridge</h3>
      <p>Exports Immich manifests + album sync scripts, PhotoPrism ExifTool JSON sidecars &amp; portable CSV.</p>
      <code>Immich + ExifTool</code>
    </div>
    <div class="stage s3">
      <span class="stage-num">03 · Reconcile</span>
      <h3>Takeout Sync</h3>
      <p>Auto-parses 5 Takeout &amp; ExifTool formats, diffs cloud dates, and restores via 20× multiplexed RPCs.</p>
      <code>5 formats · Canary</code>
    </div>
    <div class="stage s4">
      <span class="stage-num">04 · Merge</span>
      <h3>Duplicate Merge</h3>
      <p>Non-lossy union of captions, favorites &amp; album links onto winner before trashing any duplicate.</p>
      <code>Metadata-first safe</code>
    </div>
    <div class="stage s5">
      <span class="stage-num">05 · Audit</span>
      <h3>Shared Audit</h3>
      <p>Exposes shared-album, non-owned &amp; partner quota hogs with strict zero double-counting &amp; CSV.</p>
      <code>Deduped hog audit</code>
    </div>
  </div>

  <div class="bottom">
    <div class="card">
      <h4>Measured Gains vs Legacy Architecture (Strictly Monotonic)</h4>
      <div class="bar-row"><span>50k Repeat Query</span><div class="track"><div class="fill" style="width:100%"></div></div><span class="val">1,875×</span></div>
      <div class="bar-row"><span>Album Ordering (1k)</span><div class="track"><div class="fill" style="width:82%"></div></div><span class="val">500×</span></div>
      <div class="bar-row"><span>10k UI Log Throughput</span><div class="track"><div class="fill" style="width:66%"></div></div><span class="val">198×</span></div>
      <div class="bar-row"><span>Metadata RPC Calls</span><div class="track"><div class="fill" style="width:46%"></div></div><span class="val">20×</span></div>
      <div class="bar-row"><span>10k MIH Clustering</span><div class="track"><div class="fill" style="width:34%"></div></div><span class="val">12.1×</span></div>
    </div>
    <div class="card">
      <h4>4 Shipped Cross-Platform Targets</h4>
      <div class="targets">
        <div class="tgt"><strong>Chrome Web Store MV3</strong><span>world: MAIN · Desktop + Kiwi/Quetta</span></div>
        <div class="tgt"><strong>Firefox XPI</strong><span>gecko + gecko_android ≥ 128</span></div>
        <div class="tgt"><strong>Universal .user.js</strong><span>Tampermonkey · Safari Userscripts</span></div>
        <div class="tgt"><strong>1-Tap Bookmarklet</strong><span>Stock Mobile Chrome &amp; Safari</span></div>
      </div>
    </div>
  </div>
</body>
</html>`;

// 3. CWS Small Promotional Tile (440x280 @ 1x => 440x280, 24-bit RGB)
const CWS_SMALL_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 440px;
    height: 280px;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
    background:
      radial-gradient(ellipse 80% 90% at 15% 15%, rgba(79,140,255,0.3), transparent 65%),
      radial-gradient(ellipse 70% 80% at 90% 90%, rgba(52,211,153,0.22), transparent 60%),
      linear-gradient(145deg, #090c14 0%, #10182b 58%, #0b1120 100%);
    color: #f8fafc;
    padding: 24px 26px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    position: relative;
  }
  .top { display: flex; align-items: center; justify-content: space-between; }
  .logo { width: 52px; height: 52px; filter: drop-shadow(0 8px 18px rgba(79,140,255,0.35)); }
  .logo svg { width: 52px; height: 52px; display: block; }
  .badge {
    font-size: 11px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase;
    padding: 5px 11px; border-radius: 999px;
    background: rgba(52,211,153,0.16); border: 1px solid rgba(52,211,153,0.45); color: #6ee7b7;
  }
  .center { margin: 6px 0; }
  h1 {
    font-size: 30px; font-weight: 800; letter-spacing: -0.03em; line-height: 1.08;
    margin-bottom: 8px;
    background: linear-gradient(90deg, #ffffff 0%, #dbeafe 65%, #6ee7b7 100%);
    -webkit-background-clip: text; color: transparent;
  }
  p { font-size: 14px; line-height: 1.4; color: #cbd5e1; font-weight: 500; }
  .chips { display: flex; gap: 7px; }
  .chip {
    flex: 1; text-align: center; white-space: nowrap;
    font-size: 11px; font-weight: 700; color: #e2e8f0;
    padding: 6px 6px; border-radius: 9px;
    background: rgba(15,23,42,0.85); border: 1px solid rgba(255,255,255,0.14);
  }
</style>
</head>
<body>
  <div class="top">
    <div class="logo">${LOGO_SVG}</div>
    <span class="badge">v2.0 Pro · 100% Local</span>
  </div>
  <div class="center">
    <h1>Google Photos Toolbox</h1>
    <p>Forecast Quota, Non-Lossy Merge Duplicates &amp; Migrate 100k+ Photos.</p>
  </div>
  <div class="chips">
    <span class="chip">Immich Bridge</span>
    <span class="chip">Takeout Sync</span>
    <span class="chip">Zero Telemetry</span>
  </div>
</body>
</html>`;

// 4. CWS Marquee Promotional Tile (1400x560 @ 1x => 1400x560, 24-bit RGB)
const CWS_MARQUEE_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1400px;
    height: 560px;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
    background:
      radial-gradient(ellipse 60% 85% at 14% 18%, rgba(79,140,255,0.3), transparent 62%),
      radial-gradient(ellipse 55% 80% at 88% 85%, rgba(52,211,153,0.22), transparent 62%),
      radial-gradient(ellipse 40% 55% at 62% 10%, rgba(167,139,250,0.14), transparent 60%),
      linear-gradient(135deg, #090c14 0%, #0f172a 55%, #0b1120 100%);
    color: #f8fafc;
    padding: 46px 68px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 48px;
    position: relative;
  }
  .grid {
    position: absolute; inset: 0;
    background-image:
      linear-gradient(rgba(148,163,184,0.055) 1px, transparent 1px),
      linear-gradient(90deg, rgba(148,163,184,0.055) 1px, transparent 1px);
    background-size: 44px 44px;
    mask-image: radial-gradient(ellipse 85% 85% at 50% 50%, black 40%, transparent 100%);
  }
  .left { position: relative; z-index: 2; max-width: 740px; }
  .pills { display: flex; gap: 10px; margin-bottom: 20px; }
  .pill {
    font-size: 12.5px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase;
    padding: 6px 13px; border-radius: 999px; white-space: nowrap;
    background: rgba(79,140,255,0.18); border: 1px solid rgba(79,140,255,0.45); color: #93c5fd;
  }
  .pill.pro { background: rgba(167,139,250,0.2); border-color: rgba(167,139,250,0.48); color: #ddd6fe; }
  .pill.green { background: rgba(52,211,153,0.16); border-color: rgba(52,211,153,0.45); color: #6ee7b7; }
  .pill.amber { background: rgba(251,191,36,0.16); border-color: rgba(251,191,36,0.42); color: #fde68a; }
  h1 {
    font-size: 62px; font-weight: 800; letter-spacing: -0.035em; line-height: 1.05;
    margin-bottom: 16px;
    background: linear-gradient(90deg, #ffffff 0%, #dbeafe 55%, #6ee7b7 100%);
    -webkit-background-clip: text; color: transparent;
  }
  .lead {
    font-size: 20px; line-height: 1.48; color: #cbd5e1; margin-bottom: 26px;
  }
  .features { display: flex; flex-wrap: wrap; gap: 10px; }
  .feat {
    padding: 8px 14px; border-radius: 11px; font-size: 13.5px; font-weight: 600;
    background: rgba(15,23,42,0.82); border: 1px solid rgba(255,255,255,0.14); color: #e2e8f0;
    white-space: nowrap;
  }
  .right {
    position: relative; z-index: 2; width: 472px; flex-shrink: 0;
    background: rgba(15,23,42,0.82);
    border: 1px solid rgba(255,255,255,0.15);
    border-radius: 24px;
    padding: 26px 28px;
    box-shadow: 0 28px 70px rgba(0,0,0,0.58);
    display: flex; flex-direction: column; gap: 18px;
  }
  .r-head { display: flex; align-items: center; gap: 14px; }
  .r-logo { width: 64px; height: 64px; flex-shrink: 0; }
  .r-logo svg { width: 64px; height: 64px; display: block; }
  .r-title { font-size: 18px; font-weight: 800; color: #f8fafc; }
  .r-sub { font-size: 13px; color: #94a3b8; margin-top: 2px; }
  .chart-card {
    background: rgba(9,12,20,0.8); border: 1px solid rgba(255,255,255,0.09);
    border-radius: 14px; padding: 14px 16px;
  }
  .chart-head {
    display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;
    font-size: 12px; font-weight: 700; color: #cbd5e1;
  }
  .accel {
    font-size: 11px; font-weight: 700; color: #fde68a;
    background: rgba(251,191,36,0.16); border: 1px solid rgba(251,191,36,0.36);
    padding: 2px 8px; border-radius: 999px;
  }
  .bars { display: flex; align-items: flex-end; gap: 7px; height: 84px; }
  .bar-col { flex: 1; display: flex; flex-direction: column; justify-content: flex-end; height: 100%; gap: 2px; }
  .b-vid { border-radius: 4px 4px 1px 1px; background: linear-gradient(180deg, #fbbf24, #f59e0b); }
  .b-img { border-radius: 1px 1px 3px 3px; background: linear-gradient(180deg, #60a5fa, #2563eb); }
  .stats { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; }
  .st {
    background: rgba(9,12,20,0.8); border: 1px solid rgba(255,255,255,0.09);
    border-radius: 12px; padding: 11px 12px; text-align: center;
  }
  .stv { font-size: 21px; font-weight: 800; color: #60a5fa; }
  .stv.g { color: #34d399; }
  .stv.a { color: #fbbf24; }
  .stv.p { color: #c4b5fd; }
  .stl { font-size: 11.5px; color: #94a3b8; font-weight: 600; margin-top: 2px; }
</style>
</head>
<body>
  <div class="grid"></div>
  <div class="left">
    <div class="pills">
      <span class="pill pro">v2.0 Pro Toolbox</span>
      <span class="pill green">100% Client-Side</span>
      <span class="pill">Zero Telemetry</span>
      <span class="pill amber">Chrome MV3</span>
    </div>
    <h1>Google Photos Toolbox</h1>
    <p class="lead">Organize 100,000+ photos in milliseconds inside Chrome — featuring 12-Month Quota Forecasting, Immich Migration Bridge, Takeout Reconciliation, Non-Lossy Duplicate Merge &amp; Shared Quota Audit.</p>
    <div class="features">
      <span class="feat">Quota Forecast</span>
      <span class="feat">Migration Bridge</span>
      <span class="feat">Takeout Sync</span>
      <span class="feat">Non-Lossy Merge</span>
      <span class="feat">Shared Audit</span>
    </div>
  </div>
  <div class="right">
    <div class="r-head">
      <div class="r-logo">${LOGO_SVG}</div>
      <div>
        <div class="r-title">50,000+ Local Delta Index</div>
        <div class="r-sub">Zero backend servers · Safe 1-Item Canary</div>
      </div>
    </div>
    <div class="chart-card">
      <div class="chart-head">
        <span>12-Month Storage Burn Forecast</span>
        <span class="accel">Accelerating · 4.1 mo runway</span>
      </div>
      <div class="bars">
        <div class="bar-col"><div class="b-vid" style="height:12%"></div><div class="b-img" style="height:24%"></div></div>
        <div class="bar-col"><div class="b-vid" style="height:14%"></div><div class="b-img" style="height:26%"></div></div>
        <div class="bar-col"><div class="b-vid" style="height:16%"></div><div class="b-img" style="height:28%"></div></div>
        <div class="bar-col"><div class="b-vid" style="height:17%"></div><div class="b-img" style="height:30%"></div></div>
        <div class="bar-col"><div class="b-vid" style="height:19%"></div><div class="b-img" style="height:31%"></div></div>
        <div class="bar-col"><div class="b-vid" style="height:21%"></div><div class="b-img" style="height:33%"></div></div>
        <div class="bar-col"><div class="b-vid" style="height:24%"></div><div class="b-img" style="height:34%"></div></div>
        <div class="bar-col"><div class="b-vid" style="height:26%"></div><div class="b-img" style="height:35%"></div></div>
        <div class="bar-col"><div class="b-vid" style="height:29%"></div><div class="b-img" style="height:37%"></div></div>
        <div class="bar-col"><div class="b-vid" style="height:36%"></div><div class="b-img" style="height:40%"></div></div>
        <div class="bar-col"><div class="b-vid" style="height:42%"></div><div class="b-img" style="height:42%"></div></div>
        <div class="bar-col"><div class="b-vid" style="height:48%"></div><div class="b-img" style="height:44%"></div></div>
      </div>
    </div>
    <div class="stats">
      <div class="st"><div class="stv g">1,875×</div><div class="stl">50k Repeat Query</div></div>
      <div class="st"><div class="stv">500×</div><div class="stl">Fewer Order Calls</div></div>
      <div class="st"><div class="stv a">20×</div><div class="stl">RPC Multiplexing</div></div>
      <div class="st"><div class="stv p">0</div><div class="stl">Remote Servers</div></div>
    </div>
  </div>
</body>
</html>`;

// 5. CWS Store Listing Feature Screenshot (1280x800 @ 1x => 1280x800, 24-bit RGB)
const CWS_SCREENSHOT_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1280px;
    height: 800px;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
    background:
      radial-gradient(ellipse 65% 55% at 15% 10%, rgba(79,140,255,0.22), transparent 62%),
      radial-gradient(ellipse 60% 55% at 88% 90%, rgba(52,211,153,0.16), transparent 62%),
      #090c14;
    color: #f3f5f9;
    padding: 26px 38px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .banner {
    display: flex; align-items: center; justify-content: space-between; gap: 20px;
  }
  .b-left { display: flex; align-items: center; gap: 14px; }
  .b-logo { width: 44px; height: 44px; }
  .b-logo svg { width: 44px; height: 44px; display: block; }
  .b-title { font-size: 22px; font-weight: 800; letter-spacing: -0.02em; }
  .b-sub { font-size: 13px; color: #94a3b8; margin-top: 2px; }
  .b-pills { display: flex; gap: 8px; }
  .bp {
    font-size: 12px; font-weight: 700; padding: 6px 12px; border-radius: 999px; white-space: nowrap;
    background: rgba(52,211,153,0.14); border: 1px solid rgba(52,211,153,0.4); color: #6ee7b7;
  }
  .bp.blue { background: rgba(79,140,255,0.15); border-color: rgba(79,140,255,0.42); color: #93c5fd; }

  .drawer {
    flex: 1;
    background: #111624;
    border: 1px solid rgba(255,255,255,0.13);
    border-radius: 18px;
    box-shadow: 0 24px 64px rgba(0,0,0,0.6);
    display: flex;
    overflow: hidden;
  }
  .sidebar {
    width: 222px;
    background: #0d1220;
    border-right: 1px solid rgba(255,255,255,0.09);
    padding: 18px 14px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .acct {
    padding: 10px 12px; border-radius: 12px; margin-bottom: 10px;
    background: rgba(79,140,255,0.1); border: 1px solid rgba(79,140,255,0.28);
  }
  .acct-k { font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: #93c5fd; font-weight: 700; }
  .acct-v { font-size: 12.5px; color: #f8fafc; font-weight: 600; margin-top: 2px; }
  .tab {
    padding: 10px 12px; border-radius: 10px; font-size: 13.5px; font-weight: 600; color: #94a3b8;
    display: flex; align-items: center; justify-content: space-between;
  }
  .tab.active {
    background: rgba(79,140,255,0.18); color: #f8fafc; border: 1px solid rgba(79,140,255,0.35);
  }
  .tag-new {
    font-size: 10px; font-weight: 800; padding: 2px 6px; border-radius: 6px;
    background: rgba(167,139,250,0.25); color: #ddd6fe;
  }
  .sb-foot {
    margin-top: auto; padding: 11px 12px; border-radius: 12px;
    background: rgba(52,211,153,0.1); border: 1px solid rgba(52,211,153,0.28);
    font-size: 11.5px; color: #6ee7b7; font-weight: 600; line-height: 1.4;
  }

  .main {
    flex: 1; padding: 20px 24px;
    display: flex; flex-direction: column; justify-content: space-between; gap: 14px;
  }
  .top-grid { display: grid; grid-template-columns: 1.5fr 1fr; gap: 14px; }
  .panel {
    background: #161d2f; border: 1px solid rgba(255,255,255,0.09);
    border-radius: 14px; padding: 16px 18px;
  }
  .p-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
  .p-title { font-size: 14px; font-weight: 700; color: #f8fafc; }
  .p-badge {
    font-size: 11px; font-weight: 700; padding: 3px 9px; border-radius: 999px;
    background: rgba(251,191,36,0.16); color: #fde68a; border: 1px solid rgba(251,191,36,0.38);
  }
  .p-badge.green { background: rgba(52,211,153,0.16); color: #6ee7b7; border-color: rgba(52,211,153,0.38); }
  .quota-meta { display: flex; justify-content: space-between; font-size: 12px; color: #94a3b8; margin-bottom: 6px; }
  .q-track { height: 9px; border-radius: 999px; background: rgba(255,255,255,0.08); overflow: hidden; margin-bottom: 14px; }
  .q-fill { width: 85%; height: 100%; border-radius: 999px; background: linear-gradient(90deg, #4f8cff 0%, #fbbf24 100%); }
  .m-bars { display: flex; align-items: flex-end; gap: 8px; height: 106px; margin-bottom: 10px; }
  .mc { flex: 1; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; gap: 2px; }
  .mv-bar { background: linear-gradient(180deg, #fbbf24, #d97706); border-radius: 4px 4px 1px 1px; }
  .mp-bar { background: linear-gradient(180deg, #60a5fa, #2563eb); border-radius: 1px 1px 3px 3px; }
  .f-meta { display: flex; gap: 6px; font-size: 10.5px; color: #cbd5e1; }
  .f-chip {
    background: rgba(9,12,20,0.75); border: 1px solid rgba(255,255,255,0.08);
    padding: 5px 7px; border-radius: 8px; white-space: nowrap;
  }

  .health-top { display: flex; align-items: baseline; gap: 10px; margin-bottom: 12px; }
  .h-score { font-size: 34px; font-weight: 800; color: #34d399; line-height: 1; }
  .h-grade {
    font-size: 13px; font-weight: 800; padding: 3px 10px; border-radius: 8px;
    background: rgba(251,191,36,0.16); color: #fde68a; border: 1px solid rgba(251,191,36,0.38);
  }
  .dim { display: grid; grid-template-columns: 118px 1fr 38px; align-items: center; gap: 8px; font-size: 11.5px; color: #cbd5e1; margin-bottom: 8px; }
  .dim:last-child { margin-bottom: 0; }
  .d-track { height: 7px; border-radius: 999px; background: rgba(255,255,255,0.08); overflow: hidden; }
  .d-fill { height: 100%; border-radius: 999px; background: #34d399; }
  .d-fill.warn { background: #fbbf24; }
  .d-val { text-align: right; font-family: ui-monospace, monospace; color: #94a3b8; font-weight: 700; }

  .sec-label { font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #94a3b8; margin-bottom: 8px; }
  .pro-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
  .pro-card {
    background: #161d2f; border: 1px solid rgba(255,255,255,0.1);
    border-radius: 13px; padding: 14px 14px;
    display: flex; flex-direction: column; gap: 6px;
  }
  .pro-tag {
    font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.06em;
    padding: 3px 8px; border-radius: 999px; width: fit-content;
    background: rgba(79,140,255,0.18); color: #93c5fd;
  }
  .pro-tag.g { background: rgba(52,211,153,0.18); color: #6ee7b7; }
  .pro-tag.a { background: rgba(251,191,36,0.18); color: #fde68a; }
  .pro-tag.p { background: rgba(167,139,250,0.2); color: #ddd6fe; }
  .pro-card h3 { font-size: 14.5px; font-weight: 700; color: #f8fafc; }
  .pro-card p { font-size: 12px; line-height: 1.42; color: #94a3b8; }
  .pro-stat {
    margin-top: auto; padding-top: 6px; border-top: 1px solid rgba(255,255,255,0.07);
    font-family: ui-monospace, monospace; font-size: 11px; color: #cbd5e1;
  }

  .safety {
    display: flex; justify-content: space-between; align-items: center;
    background: rgba(13,18,32,0.9); border: 1px solid rgba(255,255,255,0.09);
    border-radius: 12px; padding: 11px 16px; font-size: 12px; color: #cbd5e1;
  }
  .s-item strong { color: #6ee7b7; margin-right: 4px; }
</style>
</head>
<body>
  <div class="banner">
    <div class="b-left">
      <div class="b-logo">${LOGO_SVG}</div>
      <div>
        <div class="b-title">Google Photos Toolbox v2.0 Pro</div>
        <div class="b-sub">Local IndexedDB Delta Indexer · 5 Pro Engines · Safe Dry-Run &amp; 1-Item Canary</div>
      </div>
    </div>
    <div class="b-pills">
      <span class="bp blue">50,000-Photo Sandbox</span>
      <span class="bp">100% Client-Side · Zero Telemetry</span>
    </div>
  </div>

  <div class="drawer">
    <div class="sidebar">
      <div class="acct">
        <div class="acct-k">Active Account</div>
        <div class="acct-v">demo@photos.sandbox</div>
      </div>
      <div class="tab active"><span>Dashboard</span></div>
      <div class="tab"><span>Filter &amp; Preview</span></div>
      <div class="tab"><span>Bulk Actions</span></div>
      <div class="tab"><span>Pro Tools</span><span class="tag-new">v2.0</span></div>
      <div class="tab"><span>Date Restorer</span></div>
      <div class="tab"><span>Logs &amp; Settings</span></div>
      <div class="sb-foot">IndexedDB v1 Ready<br/>50,000 items · 20 albums</div>
    </div>

    <div class="main">
      <div class="top-grid">
        <div class="panel">
          <div class="p-head">
            <span class="p-title">Storage Quota &amp; 12-Month Burn Forecast</span>
            <span class="p-badge">Accelerating Trend</span>
          </div>
          <div class="quota-meta">
            <span>298.4 GB of 350.0 GB used (85.2%)</span>
            <span>Projected full: ~4.1 months</span>
          </div>
          <div class="q-track"><div class="q-fill"></div></div>
          <div class="m-bars">
            <div class="mc"><div class="mv-bar" style="height:12%"></div><div class="mp-bar" style="height:24%"></div></div>
            <div class="mc"><div class="mv-bar" style="height:14%"></div><div class="mp-bar" style="height:26%"></div></div>
            <div class="mc"><div class="mv-bar" style="height:15%"></div><div class="mp-bar" style="height:28%"></div></div>
            <div class="mc"><div class="mv-bar" style="height:17%"></div><div class="mp-bar" style="height:29%"></div></div>
            <div class="mc"><div class="mv-bar" style="height:19%"></div><div class="mp-bar" style="height:31%"></div></div>
            <div class="mc"><div class="mv-bar" style="height:21%"></div><div class="mp-bar" style="height:32%"></div></div>
            <div class="mc"><div class="mv-bar" style="height:24%"></div><div class="mp-bar" style="height:34%"></div></div>
            <div class="mc"><div class="mv-bar" style="height:26%"></div><div class="mp-bar" style="height:35%"></div></div>
            <div class="mc"><div class="mv-bar" style="height:29%"></div><div class="mp-bar" style="height:36%"></div></div>
            <div class="mc"><div class="mv-bar" style="height:37%"></div><div class="mp-bar" style="height:39%"></div></div>
            <div class="mc"><div class="mv-bar" style="height:43%"></div><div class="mp-bar" style="height:41%"></div></div>
            <div class="mc"><div class="mv-bar" style="height:50%"></div><div class="mp-bar" style="height:42%"></div></div>
          </div>
          <div class="f-meta">
            <span class="f-chip">Space Hogs: +8.2 mo runway</span>
            <span class="f-chip">Large Videos: +5.6 mo runway</span>
            <span class="f-chip">Exact Duplicates: +0.9 mo runway</span>
          </div>
        </div>

        <div class="panel">
          <div class="p-head">
            <span class="p-title">Library Health Score</span>
            <span class="p-badge green">5 Dimensions</span>
          </div>
          <div class="health-top">
            <span class="h-score">78</span>
            <span style="color:#94a3b8;font-size:15px;font-weight:700">/ 100</span>
            <span class="h-grade">Grade C</span>
          </div>
          <div class="dim"><span>Quota Runway</span><div class="d-track"><div class="d-fill warn" style="width:65%"></div></div><span class="d-val">13/20</span></div>
          <div class="dim"><span>Duplicate Hygiene</span><div class="d-track"><div class="d-fill" style="width:80%"></div></div><span class="d-val">16/20</span></div>
          <div class="dim"><span>GPS Coverage</span><div class="d-track"><div class="d-fill" style="width:75%"></div></div><span class="d-val">15/20</span></div>
          <div class="dim"><span>Shared Footprint</span><div class="d-track"><div class="d-fill warn" style="width:70%"></div></div><span class="d-val">14/20</span></div>
          <div class="dim"><span>Upload Integrity</span><div class="d-track"><div class="d-fill" style="width:100%"></div></div><span class="d-val">20/20</span></div>
        </div>
      </div>

      <div>
        <div class="sec-label">v2.0 Pro Tools Suite — Local Engines</div>
        <div class="pro-grid">
          <div class="pro-card">
            <span class="pro-tag">Export</span>
            <h3>Migration Bridge</h3>
            <p>Generate Immich manifests + album sync scripts and PhotoPrism ExifTool sidecars.</p>
            <div class="pro-stat">50,000 assets · 20 albums</div>
          </div>
          <div class="pro-card">
            <span class="pro-tag a">Reconcile</span>
            <h3>Takeout Sync</h3>
            <p>Auto-detect 5 Takeout &amp; ExifTool formats, diff cloud dates, and restore safely.</p>
            <div class="pro-stat">8 mismatches · 1 caption</div>
          </div>
          <div class="pro-card">
            <span class="pro-tag g">Non-Lossy</span>
            <h3>Duplicate Merge</h3>
            <p>Union captions, favorites &amp; album memberships onto winners before trashing losers.</p>
            <div class="pro-stat">400 clusters · Metadata-first</div>
          </div>
          <div class="pro-card">
            <span class="pro-tag p">Audit</span>
            <h3>Shared Quota Audit</h3>
            <p>Find shared-album &amp; non-owned quota hogs with zero cross-album double-counting.</p>
            <div class="pro-stat">5 shared albums · CSV ready</div>
          </div>
        </div>
      </div>

      <div class="safety">
        <span class="s-item"><strong>✓</strong> Dry-Run Preview First</span>
        <span class="s-item"><strong>✓</strong> 1-Item Canary Mode</span>
        <span class="s-item"><strong>✓</strong> Resumable Checkpoints</span>
        <span class="s-item"><strong>✓</strong> 20× Multiplexed Same-Origin RPCs</span>
        <span class="s-item"><strong>✓</strong> Trusted Types Clean</span>
      </div>
    </div>
  </div>
</body>
</html>`;

async function renderArtboard(browser, { html, width, height, scale, outPath, rgb24 = false }) {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: scale,
  });
  try {
    await page.setContent(html, { waitUntil: 'load' });
    const overflow = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      scrollH: document.documentElement.scrollHeight,
      clientH: document.documentElement.clientHeight,
    }));
    if (overflow.scrollW > overflow.clientW + 1 || overflow.scrollH > overflow.clientH + 1) {
      throw new Error(
        `Artboard overflow detected for ${path.basename(outPath)}: scroll=${overflow.scrollW}x${overflow.scrollH} > client=${overflow.clientW}x${overflow.clientH}`,
      );
    }
    const rawPng = await page.screenshot({ omitBackground: false });
    const finalPng = rgb24
      ? ensureRgb24Png(rawPng, width * scale, height * scale)
      : rawPng;
    fs.writeFileSync(outPath, finalPng);
  } finally {
    await page.close();
  }
}

async function main() {
  fs.mkdirSync(BRAND_DIR, { recursive: true });
  fs.mkdirSync(STORE_DIR, { recursive: true });

  fs.writeFileSync(path.join(BRAND_DIR, 'logo.svg'), LOGO_SVG, 'utf8');
  fs.writeFileSync(
    path.join(BRAND_DIR, 'btn-site.svg'),
    makePillSvg('Live 50k Sandbox', '#1d4ed8', '#60a5fa', '#ffffff', 148),
    'utf8',
  );
  fs.writeFileSync(
    path.join(BRAND_DIR, 'btn-install.svg'),
    makePillSvg('Desktop & Mobile Install', '#0f172a', '#334155', '#e2e8f0', 184),
    'utf8',
  );
  fs.writeFileSync(
    path.join(BRAND_DIR, 'btn-benchmarks.svg'),
    makePillSvg('Benchmarks', '#0f172a', '#334155', '#e2e8f0', 114),
    'utf8',
  );
  fs.writeFileSync(
    path.join(BRAND_DIR, 'btn-security.svg'),
    makePillSvg('Security', '#0f172a', '#334155', '#e2e8f0', 96),
    'utf8',
  );

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    // High-DPI README brand artboards (2x)
    await renderArtboard(browser, {
      html: BANNER_HTML,
      width: 1280,
      height: 420,
      scale: 2,
      outPath: path.join(BRAND_DIR, 'banner.png'),
    });
    await renderArtboard(browser, {
      html: POSTER_HTML,
      width: 1280,
      height: 680,
      scale: 2,
      outPath: path.join(BRAND_DIR, 'poster.png'),
    });

    // Official Chrome Web Store Promotional Assets (exact 1x 24-bit RGB PNG, no alpha)
    await renderArtboard(browser, {
      html: CWS_SMALL_HTML,
      width: 440,
      height: 280,
      scale: 1,
      outPath: path.join(STORE_DIR, 'cws-small-440x280.png'),
      rgb24: true,
    });
    await renderArtboard(browser, {
      html: CWS_MARQUEE_HTML,
      width: 1400,
      height: 560,
      scale: 1,
      outPath: path.join(STORE_DIR, 'cws-marquee-1400x560.png'),
      rgb24: true,
    });
    await renderArtboard(browser, {
      html: CWS_SCREENSHOT_HTML,
      width: 1280,
      height: 800,
      scale: 1,
      outPath: path.join(STORE_DIR, 'cws-screenshot-1280x800.png'),
      rgb24: true,
    });
  } finally {
    await browser.close();
  }

  console.log('Rendered v2.0 brand kit (docs/assets/brand/) and CWS 1x RGB24 promo assets (docs/assets/store/)');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
