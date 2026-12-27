import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRAND_DIR = path.join(ROOT, 'docs/assets/brand');
const STORE_DIR = path.join(ROOT, 'docs/assets/store');
const SHOT_DIR = path.join(ROOT, 'docs/assets/screenshots');
const DOCS_DIR = path.join(ROOT, 'docs');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const MINOR_VER = (PKG.version || '3.0.0').split('.').slice(0, 2).join('.');
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function makePngChunk(type, data) {
  const t = Buffer.from(type, 'ascii'), len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
/** Converts an opaque 32-bit RGBA PNG into strict 24-bit RGB PNG (colorType=2) for CWS validation. */
function ensureRgb24Png(png, expW, expH) {
  if (!png.subarray(0, 8).equals(PNG_SIG)) throw new Error('Invalid PNG signature');
  let off = 8, w = 0, h = 0, depth = 0, color = 0;
  const idats = [];
  while (off < png.length) {
    const len = png.readUInt32BE(off), type = png.toString('ascii', off + 4, off + 8), data = png.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; color = data[9]; }
    else if (type === 'IDAT') idats.push(data);
    else if (type === 'IEND') break;
  }
  if (w !== expW || h !== expH) throw new Error(`PNG dimension mismatch: expected ${expW}x${expH}, got ${w}x${h}`);
  if (depth === 8 && color === 2) return png;
  if (depth !== 8 || color !== 6) throw new Error(`Unsupported PNG format: bitDepth=${depth}, colorType=${color}`);
  const inf = zlib.inflateSync(Buffer.concat(idats)), srcStride = w * 4, dstStride = w * 3;
  const rgbOut = Buffer.alloc(h * (1 + dstStride));
  let prev = new Uint8Array(srcStride);
  for (let y = 0; y < h; y++) {
    const rs = y * (1 + srcStride), flt = inf[rs], cur = new Uint8Array(srcStride);
    for (let x = 0; x < srcStride; x++) {
      const raw = inf[rs + 1 + x], l = x >= 4 ? cur[x - 4] : 0, u = prev[x], ul = x >= 4 ? prev[x - 4] : 0;
      cur[x] = flt === 1 ? (raw + l) & 0xff : flt === 2 ? (raw + u) & 0xff : flt === 3 ? (raw + ((l + u) >>> 1)) & 0xff : flt === 4 ? (raw + paeth(l, u, ul)) & 0xff : raw;
    }
    const ds = y * (1 + dstStride);
    for (let px = 0; px < w; px++) { rgbOut[ds + 1 + px * 3] = cur[px * 4]; rgbOut[ds + 2 + px * 3] = cur[px * 4 + 1]; rgbOut[ds + 3 + px * 3] = cur[px * 4 + 2]; }
    prev = cur;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([PNG_SIG, makePngChunk('IHDR', ihdr), makePngChunk('IDAT', zlib.deflateSync(rgbOut, { level: 9 })), makePngChunk('IEND', Buffer.alloc(0))]);
}

// ── Optical Obsidian tokens (identical to DESIGN.md) ─────────────────────────
const T = {
  bg: '#0c0e14', bgRecessed: '#080a0f', surface: '#111520', surface2: '#161c2b', surface3: '#1e2639',
  border: 'rgba(255,255,255,.09)', borderStrong: 'rgba(255,255,255,.16)',
  text: '#f5f7fb', body: '#c4ccdc', muted: '#9aa6bc',
  accent: '#2563eb', accentHover: '#1d4ed8', accentText: '#7cb3ff',
  success: '#34d399', warn: '#fbbf24', rose: '#fb7185',
};

/** Signature 4-petal chromatic aperture mark — flat fills in Optical Obsidian palette. */
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128" role="img" aria-label="Google Photos Toolbox">
  <rect x="6" y="6" width="116" height="116" rx="28" fill="#111520" stroke="rgba(255,255,255,0.16)" stroke-width="2.5"/>
  <ellipse cx="64" cy="37" rx="19" ry="22" fill="#60a5fa"/>
  <ellipse cx="91" cy="64" rx="22" ry="19" fill="#34d399"/>
  <ellipse cx="64" cy="91" rx="19" ry="22" fill="#fbbf24"/>
  <ellipse cx="37" cy="64" rx="22" ry="19" fill="#fb7185"/>
  <circle cx="64" cy="64" r="19" fill="#0c0e14"/>
  <circle cx="64" cy="64" r="14.5" fill="none" stroke="#f5f7fb" stroke-width="3"/>
  <circle cx="64" cy="64" r="4.5" fill="#2563eb"/>
</svg>
`;

const fontUrl = (name) => `data:font/woff2;base64,${fs.readFileSync(path.join(DOCS_DIR, 'assets/fonts', name)).toString('base64')}`;
const FONTS_CSS = `
@font-face{font-family:'PJS';font-style:normal;font-weight:400 800;src:url('${fontUrl('plus-jakarta-sans-latin.woff2')}') format('woff2')}
@font-face{font-family:'JBM';font-style:normal;font-weight:400 600;src:url('${fontUrl('jetbrains-mono-latin.woff2')}') format('woff2')}`;

const SHOT_DATA = (name) => `data:image/png;base64,${fs.readFileSync(path.join(SHOT_DIR, name)).toString('base64')}`;
const DASHBOARD = SHOT_DATA('desktop-dashboard.png');

const BASE_CSS = `${FONTS_CSS}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'PJS',system-ui,-apple-system,'Segoe UI',sans-serif;color:${T.text};background:${T.bg};overflow:hidden;position:relative;-webkit-font-smoothing:antialiased}
.mono{font-family:'JBM',ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums}
.dotgrid{position:absolute;inset:0 0 auto 0;height:180px;background-image:radial-gradient(rgba(255,255,255,.10) 1px,transparent 1.3px);background-size:22px 22px;-webkit-mask-image:linear-gradient(180deg,#000 0%,transparent 100%);mask-image:linear-gradient(180deg,#000 0%,transparent 100%)}
.spectrum{height:2px;background:linear-gradient(90deg,#60a5fa 0%,#34d399 34%,#fbbf24 67%,#fb7185 100%)}
.frame{background:${T.surface};border:1px solid ${T.borderStrong};border-radius:14px;overflow:hidden}
.frame img{display:block;width:100%;height:auto}
.mark{display:inline-block;flex-shrink:0}
.mark svg{display:block;width:100%;height:100%}
.lockup{display:inline-flex;align-items:center;gap:14px}
.lockup .name{font-weight:800;letter-spacing:-.025em;line-height:1.05}
.lockup .sub{font-family:'JBM',monospace;color:${T.muted};letter-spacing:.04em;text-transform:uppercase}
`;

const page = (w, h, css, body) => `<!doctype html><html><head><meta charset="utf-8"/><style>${BASE_CSS}body{width:${w}px;height:${h}px}${css}</style></head><body>${body}</body></html>`;

// ── Banner: 1280×420 (exported at 2× → 2560×840) ─────────────────────────────
const BANNER_HTML = page(1280, 420, `
  .bg{position:absolute;inset:0;background:${T.bg}}
  .wrap{position:absolute;inset:0;padding:44px 56px 34px;display:flex;flex-direction:column;justify-content:space-between}
  .top{display:flex;justify-content:space-between;align-items:flex-start;gap:36px;position:relative;z-index:2}
  .left{max-width:640px}
  .brandrow{display:flex;align-items:center;gap:12px;margin-bottom:22px}
  .brandrow .mark{width:44px;height:44px}
  .brandrow .name{font-size:20px;font-weight:800;letter-spacing:-.02em}
  .brandrow .ver{font-family:'JBM',monospace;font-size:10.5px;color:${T.accentText};border:1px solid ${T.borderStrong};padding:3px 7px;border-radius:6px;letter-spacing:.05em;text-transform:uppercase}
  h1{font-size:50px;font-weight:800;letter-spacing:-.035em;line-height:1.03;color:${T.text};text-wrap:balance}
  .sub{margin-top:16px;font-size:16.5px;line-height:1.5;color:${T.body};max-width:56ch}
  .sub b{color:${T.text};font-weight:700}
  .shot{position:relative;z-index:2;width:472px;flex-shrink:0}
  .shot .frame{border-radius:12px}
  .shot .frame img{width:472px;height:272px;object-fit:cover;object-position:top left}
  .shot .cap{display:flex;justify-content:space-between;margin-top:9px;font-family:'JBM',monospace;font-size:10px;letter-spacing:.06em;text-transform:uppercase;color:${T.muted}}
  .foot{position:relative;z-index:2;display:flex;justify-content:space-between;align-items:flex-end;padding-top:18px;border-top:1px solid ${T.border}}
  .chips{display:flex;gap:22px}
  .chip{font-family:'JBM',monospace;font-size:11px;letter-spacing:.06em;color:${T.body};text-transform:uppercase}
  .chip i{display:inline-block;width:6px;height:6px;border-radius:50%;background:${T.success};margin-right:7px;vertical-align:1px}
  .url{font-family:'JBM',monospace;font-size:11.5px;color:${T.muted}}
`, `<div class="bg"></div><div class="dotgrid"></div>
<div class="wrap">
  <div class="top">
    <div class="left">
      <div class="brandrow">
        <span class="mark">${LOGO_SVG}</span>
        <span class="name">Google Photos Toolbox</span>
        <span class="ver">v${MINOR_VER} Pro · MIT</span>
      </div>
      <h1>Organize 500,000 photos<br/>in milliseconds.</h1>
      <div class="sub">Bulk-filter, dedupe, forecast quota and migrate your library — <b>100% client-side</b>, inside the browser tab you already trust.</div>
    </div>
    <div class="shot">
      <div class="spectrum" style="border-radius:2px 2px 0 0"></div>
      <div class="frame"><img src="${DASHBOARD}" alt=""/></div>
      <div class="cap"><span>Live 50k workbench</span><span>Zero telemetry</span></div>
    </div>
  </div>
  <div class="foot">
    <div class="chips">
      <span class="chip"><i></i>Chrome · Edge · Brave</span>
      <span class="chip"><i></i>Firefox Desktop + Android</span>
      <span class="chip"><i></i>Safari iOS / macOS</span>
      <span class="chip"><i></i>Stock mobile bookmarklet</span>
    </div>
    <span class="url">muhib-karim.github.io/google-photos-toolbox</span>
  </div>
</div>`);

// ── Poster: 1280×680 (exported at 2× → 2560×1360) ────────────────────────────
const BAR_DATA = [['50k Repeat Query', 100, '4,387×'], ['Album Ordering (1k)', 84, '500×'], ['10k UI Log Throughput', 70, '190.7×'], ['50k Columnar CPU Filter', 52, '27.2×'], ['Metadata RPC Calls', 40, '20×'], ['10k Online MIH Clustering', 30, '13.1×']];
const POSTER_HTML = page(1280, 680, `
  .dotgrid{height:140px}
  .wrap{position:absolute;inset:0;padding:38px 48px 32px;display:flex;flex-direction:column;justify-content:space-between}
  .head{display:flex;justify-content:space-between;align-items:flex-end;gap:28px;padding-bottom:18px;border-bottom:1px solid ${T.border};position:relative;z-index:2}
  .title{font-size:29px;font-weight:800;letter-spacing:-.03em;line-height:1.12;max-width:760px}
  .title span{color:${T.accentText}}
  .headright{font-family:'JBM',monospace;font-size:10.5px;line-height:1.7;color:${T.muted};text-align:right;letter-spacing:.05em;text-transform:uppercase;white-space:nowrap}
  .pipeline{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin:16px 0;position:relative;z-index:2}
  .stage{background:${T.surface};border:1px solid ${T.border};border-radius:12px;padding:16px 15px 14px;display:flex;flex-direction:column;gap:8px;min-height:224px}
  .stage .num{font-family:'JBM',monospace;font-size:10.5px;font-weight:600;letter-spacing:.08em;text-transform:uppercase}
  .stage .num i{display:inline-block;width:7px;height:7px;border-radius:2px;margin-right:7px}
  .s1 .num{color:#7cb3ff}.s1 .num i{background:#60a5fa}
  .s2 .num{color:${T.success}}.s2 .num i{background:${T.success}}
  .s3 .num{color:${T.warn}}.s3 .num i{background:${T.warn}}
  .s4 .num{color:${T.rose}}.s4 .num i{background:${T.rose}}
  .s5 .num{color:#c4b5fd}.s5 .num i{background:#c4b5fd}
  .stage h3{font-size:15.5px;font-weight:700;letter-spacing:-.01em;line-height:1.2}
  .stage p{font-size:12px;line-height:1.5;color:${T.muted}}
  .stage code{margin-top:auto;font-family:'JBM',monospace;font-size:10.5px;color:${T.body};background:${T.bgRecessed};border:1px solid ${T.border};padding:6px 8px;border-radius:7px;white-space:nowrap}
  .bottom{display:grid;grid-template-columns:1.32fr 1fr;gap:14px;position:relative;z-index:2}
  .card{background:${T.surface};border:1px solid ${T.border};border-radius:12px;padding:16px 20px}
  .card h4{font-family:'JBM',monospace;font-size:10.5px;font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:${T.muted};margin-bottom:12px}
  .bar-row{display:grid;grid-template-columns:180px 1fr 70px;align-items:center;gap:12px;margin-bottom:7px;font-size:12px;color:${T.body}}
  .bar-row:last-child{margin-bottom:0}
  .track{height:8px;border-radius:2px;background:rgba(255,255,255,.07)}
  .fill{height:100%;border-radius:2px;background:${T.accent}}
  .val{text-align:right;font-family:'JBM',monospace;font-weight:600;color:${T.success}}
  .targets{display:grid;grid-template-columns:1fr 1fr;gap:0;border:1px solid ${T.border};border-radius:10px;overflow:hidden}
  .tgt{background:${T.bgRecessed};padding:11px 12px;border-right:1px solid ${T.border};border-bottom:1px solid ${T.border}}
  .tgt:nth-child(2n){border-right:0}.tgt:nth-child(n+3){border-bottom:0}
  .tgt strong{display:block;font-size:12.5px;color:${T.text};margin-bottom:3px}
  .tgt span{font-family:'JBM',monospace;font-size:10px;color:${T.muted};line-height:1.4;display:block;letter-spacing:.01em}
`, `<div class="dotgrid"></div>
<div class="wrap">
  <div class="head">
    <div class="title">The 500k-photo workbench<br/><span>that never leaves your browser.</span></div>
    <div class="headright">Columnar Bitsets · Online MIH<br/>Chunked IDB v2 · Worker Offload<br/>Trusted Types Clean · Zero Deps</div>
  </div>
  <div class="pipeline">
    <div class="stage s1"><span class="num"><i></i>01 · Columnar</span><h3>Columnar &amp; Worker</h3><p>SoA bitsets, 256-item zone maps, online 4×16 MIH, chunked IDB v2 and a safe Worker pool.</p><code>O(n/32) · 500k scale</code></div>
    <div class="stage s2"><span class="num"><i></i>02 · Migrate</span><h3>Migration &amp; Sync</h3><p>Immich manifests + album sync, ExifTool JSON, 5-format Takeout diff and 1-item Canary.</p><code>Immich + Takeout</code></div>
    <div class="stage s3"><span class="num"><i></i>03 · Multi-Acct</span><h3>Cross-Account Diff</h3><p>3-tier O(P+S) matching across accounts to find duplicate waste and caption/GPS gaps.</p><code>3-tier O(P+S)</code></div>
    <div class="stage s4"><span class="num"><i></i>04 · Triage</span><h3>Burst &amp; ROI Triage</h3><p>Detects rapid bursts (best kept), ranks 6 Storage ROI buckets and Top-100 Pareto share.</p><code>MB/item ROI sort</code></div>
    <div class="stage s5"><span class="num"><i></i>05 · Playbooks</span><h3>Automation Rules</h3><p>Multi-step dry-run simulation over the shared columnar index, with Canary and 2-step confirm.</p><code>4 built-in + JSON</code></div>
  </div>
  <div class="bottom">
    <div class="card"><h4>Measured gains vs legacy architecture · x86_64 Colab</h4>
      ${BAR_DATA.map(([label, pct, val]) => `<div class="bar-row"><span>${label}</span><div class="track"><div class="fill" style="width:${pct}%"></div></div><span class="val">${val}</span></div>`).join('\n      ')}
    </div>
    <div class="card"><h4>4 shipped cross-platform targets</h4><div class="targets">
      <div class="tgt"><strong>Chrome MV3</strong><span>world: MAIN · Desktop + Kiwi/Quetta</span></div>
      <div class="tgt"><strong>Firefox XPI</strong><span>native MAIN · gecko_android ≥ 128</span></div>
      <div class="tgt"><strong>Universal .user.js</strong><span>Tampermonkey · Safari Userscripts</span></div>
      <div class="tgt"><strong>1-Tap Bookmarklet</strong><span>CSP-nonce · stock Chrome &amp; Safari</span></div>
    </div></div>
  </div>
</div>`);

// ── Open Graph / Social preview: 1280×640 ────────────────────────────────────
const OG_HTML = page(1280, 640, `
  .wrap{position:absolute;inset:0;padding:54px 60px;display:flex;gap:44px;align-items:center;justify-content:space-between}
  .left{position:relative;z-index:2;max-width:600px}
  .lockup{margin-bottom:26px}
  .lockup .mark{width:72px;height:72px}
  .lockup .name{font-size:27px}
  h1{font-size:54px;font-weight:800;letter-spacing:-.038em;line-height:1.02;margin-bottom:18px;text-wrap:balance}
  .tag{font-size:19px;line-height:1.5;color:${T.body};margin-bottom:26px;max-width:46ch}
  .tag b{color:${T.text}}
  .url{font-family:'JBM',monospace;font-size:12.5px;color:${T.muted};letter-spacing:.02em}
  .right{position:relative;z-index:2;width:520px;flex-shrink:0}
  .right .frame{border-radius:14px}
  .right .frame img{width:520px;height:300px;object-fit:cover;object-position:top left}
  .stats{display:grid;grid-template-columns:repeat(3,1fr);margin-top:14px;border:1px solid ${T.border};border-radius:10px;overflow:hidden;background:${T.surface}}
  .st{padding:12px 14px;border-right:1px solid ${T.border}}
  .st:last-child{border-right:0}
  .stv{font-family:'JBM',monospace;font-size:22px;font-weight:600;color:${T.success}}
  .stv.blue{color:${T.accentText}}
  .stl{font-family:'JBM',monospace;font-size:10px;letter-spacing:.05em;text-transform:uppercase;color:${T.muted};margin-top:3px}
`, `<div class="dotgrid"></div>
<div class="wrap">
  <div class="left">
    <div class="lockup">
      <span class="mark">${LOGO_SVG}</span>
      <div><div class="name">Google Photos Toolbox</div><div class="sub">v${MINOR_VER} Pro · Open Source · MIT</div></div>
    </div>
    <h1>Organize 500,000 photos in milliseconds.</h1>
    <div class="tag">Bulk organize, dedupe, forecast quota and migrate your Google Photos library — <b>100% client-side in your browser.</b></div>
    <div class="url">muhib-karim.github.io/google-photos-toolbox</div>
  </div>
  <div class="right">
    <div class="spectrum" style="border-radius:2px 2px 0 0"></div>
    <div class="frame"><img src="${DASHBOARD}" alt=""/></div>
    <div class="stats">
      <div class="st"><div class="stv">1.91 ms</div><div class="stl">50k filter</div></div>
      <div class="st"><div class="stv blue">4,387×</div><div class="stl">repeat query</div></div>
      <div class="st"><div class="stv">7 Pro</div><div class="stl">local engines</div></div>
    </div>
  </div>
</div>`);

// ── Store promo tiles ────────────────────────────────────────────────────────
const CWS_SMALL_HTML = page(440, 280, `
  .wrap{position:absolute;inset:0;padding:26px 28px;display:flex;flex-direction:column;justify-content:space-between}
  .brandrow{display:flex;align-items:center;gap:12px}
  .brandrow .mark{width:52px;height:52px}
  .brandrow .name{font-size:22px;font-weight:800;letter-spacing:-.03em;line-height:1.1}
  .brandrow .sub{font-family:'JBM',monospace;font-size:9.5px;letter-spacing:.08em;text-transform:uppercase;color:${T.accentText};margin-top:3px}
  h1{font-size:25px;font-weight:800;letter-spacing:-.03em;line-height:1.15;margin-top:14px}
  h1 span{color:${T.accentText}}
  .foot{display:flex;justify-content:space-between;font-family:'JBM',monospace;font-size:9.5px;letter-spacing:.06em;text-transform:uppercase;color:${T.muted};padding-top:10px;border-top:1px solid ${T.border}}
`, `<div class="dotgrid"></div>
<div class="wrap">
  <div class="brandrow"><span class="mark">${LOGO_SVG}</span><div><div class="name">Google Photos Toolbox</div><div class="sub">v${MINOR_VER} Pro · 100% local</div></div></div>
  <h1>Organize 500,000 photos<br/><span>in milliseconds.</span></h1>
  <div class="foot"><span>Zero telemetry</span><span>Immich + Takeout</span><span>MIT</span></div>
</div>`);

const CWS_MARQUEE_HTML = page(1400, 560, `
  .wrap{position:absolute;inset:0;padding:46px 62px;display:flex;gap:44px;align-items:center;justify-content:space-between}
  .left{position:relative;z-index:2;max-width:660px}
  .brandrow{display:flex;align-items:center;gap:14px;margin-bottom:26px}
  .brandrow .mark{width:64px;height:64px}
  .brandrow .name{font-size:26px;font-weight:800;letter-spacing:-.025em}
  .brandrow .sub{font-family:'JBM',monospace;font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:${T.muted};margin-top:4px}
  h1{font-size:50px;font-weight:800;letter-spacing:-.038em;line-height:1.04;margin-bottom:18px}
  h1 span{color:${T.accentText}}
  .tag{font-size:18.5px;line-height:1.5;color:${T.body};max-width:44ch}
  .meta{display:flex;gap:22px;margin-top:26px;font-family:'JBM',monospace;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:${T.muted}}
  .meta span i{display:inline-block;width:6px;height:6px;border-radius:50%;background:${T.success};margin-right:7px;vertical-align:1px}
  .right{position:relative;z-index:2;width:560px;flex-shrink:0}
  .right .frame{border-radius:14px}
  .right .frame img{width:560px;height:322px;object-fit:cover;object-position:top left}
  .cap{display:flex;justify-content:space-between;margin-top:10px;font-family:'JBM',monospace;font-size:10px;letter-spacing:.06em;text-transform:uppercase;color:${T.muted}}
`, `<div class="dotgrid"></div>
<div class="wrap">
  <div class="left">
    <div class="brandrow"><span class="mark">${LOGO_SVG}</span><div><div class="name">Google Photos Toolbox</div><div class="sub">v${MINOR_VER} Pro · Open Source MIT</div></div></div>
    <h1>Organize, dedupe &amp;<br/><span>migrate 500k photos.</span></h1>
    <div class="tag">Columnar Bitset filtering, 7 Pro engines, quota forecasting and safe bulk actions — 100% client-side in your browser.</div>
    <div class="meta"><span><i></i>Zero telemetry</span><span>Chrome · Firefox · Safari</span><span>Zero runtime deps</span></div>
  </div>
  <div class="right">
    <div class="spectrum" style="border-radius:2px 2px 0 0"></div>
    <div class="frame"><img src="${DASHBOARD}" alt=""/></div>
    <div class="cap"><span>Live 50,000-photo workbench</span><span>1.91 ms columnar filter</span></div>
  </div>
</div>`);

const CWS_SCREENSHOT_HTML = page(1280, 800, `
  .wrap img{width:1280px;height:800px;display:block}
`, `<div class="wrap"><img src="${DASHBOARD}" alt=""/></div>`);

const CWS_MOBILE_HTML = page(1280, 800, `
  .wrap{position:absolute;inset:0;padding:56px 64px;display:flex;gap:48px;align-items:center;justify-content:space-between}
  .left{max-width:560px}
  .brandrow{display:flex;align-items:center;gap:12px;margin-bottom:22px}
  .brandrow .mark{width:46px;height:46px}
  .brandrow .name{font-size:19px;font-weight:800;letter-spacing:-.02em}
  h1{font-size:42px;font-weight:800;letter-spacing:-.035em;line-height:1.06;margin-bottom:16px}
  .tag{font-size:17px;line-height:1.55;color:${T.body};margin-bottom:22px}
  .meta{font-family:'JBM',monospace;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:${T.muted};line-height:1.9}
  .phone{width:330px;border-radius:34px;border:1px solid ${T.borderStrong};background:${T.surface};padding:10px;flex-shrink:0}
  .phone .screen{border-radius:26px;overflow:hidden;border:1px solid ${T.border}}
  .phone img{display:block;width:100%;height:auto}
`, `<div class="dotgrid"></div>
<div class="wrap">
  <div class="left">
    <div class="brandrow"><span class="mark">${LOGO_SVG}</span><span class="name">Google Photos Toolbox</span></div>
    <h1>Built for the phone,<br/>not just the desktop.</h1>
    <div class="tag">Touch bottom sheet, 44px targets, safe-area padding, wake lock, and a one-tap bookmarklet for stock mobile Chrome and Safari.</div>
    <div class="meta">WebKit iOS · Android Chromium<br/>Firefox for Android · Bookmarklet</div>
  </div>
  <div class="phone"><div class="screen"><img src="${SHOT_DATA('mobile-bottom-sheet.png')}" alt=""/></div></div>
</div>`);

async function renderArtboard(browser, { html, width, height, scale, outPath, rgb24 = false }) {
  const pageObj = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  try {
    await pageObj.setContent(html, { waitUntil: 'load' });
    await pageObj.evaluate(() => document.fonts.ready);
    await pageObj.waitForTimeout(120);
    const ov = await pageObj.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, sh: document.documentElement.scrollHeight, ch: document.documentElement.clientHeight }));
    if (ov.sw > ov.cw + 1 || ov.sh > ov.ch + 1) throw new Error(`Artboard overflow for ${path.basename(outPath)}: scroll=${ov.sw}x${ov.sh} > client=${ov.cw}x${ov.ch}`);
    const raw = await pageObj.screenshot({ omitBackground: false });
    fs.writeFileSync(outPath, rgb24 ? ensureRgb24Png(raw, width * scale, height * scale) : raw);
  } finally {
    await pageObj.close();
  }
}

async function main() {
  fs.mkdirSync(BRAND_DIR, { recursive: true }); fs.mkdirSync(STORE_DIR, { recursive: true });
  fs.writeFileSync(path.join(BRAND_DIR, 'logo.svg'), LOGO_SVG, 'utf8');
  fs.writeFileSync(path.join(BRAND_DIR, 'logo-mark.svg'), LOGO_SVG, 'utf8');
  fs.writeFileSync(path.join(DOCS_DIR, 'assets/logo.svg'), LOGO_SVG, 'utf8');
  fs.writeFileSync(path.join(DOCS_DIR, 'assets/favicon.svg'), LOGO_SVG, 'utf8');

  const launchOpts = { headless: true, args: ['--no-sandbox'] };
  if (process.env.CHROMIUM_PATH) launchOpts.executablePath = process.env.CHROMIUM_PATH;
  const browser = await chromium.launch(launchOpts);
  try {
    for (const spec of [
      { html: BANNER_HTML, width: 1280, height: 420, scale: 2, outPath: path.join(BRAND_DIR, 'banner.png') },
      { html: POSTER_HTML, width: 1280, height: 680, scale: 2, outPath: path.join(BRAND_DIR, 'poster.png') },
      { html: OG_HTML, width: 1280, height: 640, scale: 1, outPath: path.join(BRAND_DIR, 'og-image.png') },
      { html: CWS_SMALL_HTML, width: 440, height: 280, scale: 1, outPath: path.join(STORE_DIR, 'cws-small-440x280.png'), rgb24: true },
      { html: CWS_MARQUEE_HTML, width: 1400, height: 560, scale: 1, outPath: path.join(STORE_DIR, 'cws-marquee-1400x560.png'), rgb24: true },
      { html: CWS_SCREENSHOT_HTML, width: 1280, height: 800, scale: 1, outPath: path.join(STORE_DIR, 'cws-screenshot-1280x800.png'), rgb24: true },
      { html: CWS_MOBILE_HTML, width: 1280, height: 800, scale: 1, outPath: path.join(STORE_DIR, 'cws-screenshot-5-mobile-1280x800.png'), rgb24: true },
    ]) await renderArtboard(browser, spec);

    const realShots = [
      ['desktop-pro-tools.png', 'cws-screenshot-2-pro-tools-1280x800.png'],
      ['desktop-filter-preview.png', 'cws-screenshot-3-filter-preview-1280x800.png'],
      ['desktop-actions-canary.png', 'cws-screenshot-4-actions-canary-1280x800.png'],
    ];
    for (const [src, out] of realShots) {
      const html = page(1280, 800, `.wrap img{width:1280px;height:800px;display:block}`, `<div class="wrap"><img src="${SHOT_DATA(src)}" alt=""/></div>`);
      await renderArtboard(browser, { html, width: 1280, height: 800, scale: 1, outPath: path.join(STORE_DIR, out), rgb24: true });
    }

    for (const [out, size, opaqueBg] of [
      [path.join(DOCS_DIR, 'assets/apple-touch-icon.png'), 180, true],
      [path.join(DOCS_DIR, 'assets/icon-512.png'), 512, true],
      [path.join(DOCS_DIR, 'assets/favicon-32.png'), 32, false],
      [path.join(BRAND_DIR, 'logo-mark-512.png'), 512, false],
    ]) {
      const svg = opaqueBg ? LOGO_SVG.replace('<rect x="6" y="6" width="116" height="116" rx="28" fill="#111520"', '<rect x="0" y="0" width="128" height="128" rx="0" fill="#0c0e14"') : LOGO_SVG;
      const html = `<html><body style="margin:0;background:transparent"><div style="width:${size}px;height:${size}px"><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}" style="width:${size}px;height:${size}px;display:block"/></div></body></html>`;
      const p = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
      try {
        await p.setContent(html, { waitUntil: 'load' });
        const raw = await p.screenshot({ omitBackground: !opaqueBg });
        fs.writeFileSync(out, raw);
      } finally { await p.close(); }
    }

    for (const [mode, fg, sub] of [['light', '#0c0e14', '#3b4354'], ['dark', T.text, T.muted]]) {
      const html = `<html><head><style>${FONTS_CSS}body{margin:0;background:transparent} .l{display:inline-flex;align-items:center;gap:18px;padding:10px 4px}.m{width:88px;height:88px;display:block}.n{font-family:'PJS',sans-serif;font-weight:800;letter-spacing:-.03em;font-size:44px;line-height:1;color:${fg}} .s{font-family:'JBM',monospace;font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:${sub};margin-top:8px}</style></head><body><div class="l"><img class="m" src="data:image/svg+xml;base64,${Buffer.from(LOGO_SVG.replace('<rect x="6" y="6" width="116" height="116" rx="28" fill="#111520"', `<rect x="6" y="6" width="116" height="116" rx="28" fill="${mode === 'light' ? '#111520' : '#0c0e14'}"`)).toString('base64')}"/><div><div class="n">Google Photos Toolbox</div><div class="s">v${MINOR_VER} Pro · Open Source · MIT</div></div></div></body></html>`;
      const p = await browser.newPage({ viewport: { width: 720, height: 140 }, deviceScaleFactor: 2 });
      try {
        await p.setContent(html, { waitUntil: 'load' });
        await p.evaluate(() => document.fonts.ready);
        await p.waitForTimeout(80);
        const raw = await p.screenshot({ omitBackground: true });
        fs.writeFileSync(path.join(BRAND_DIR, `logo-lockup-${mode}.png`), raw);
      } finally { await p.close(); }
    }
  } finally {
    await browser.close();
  }
  console.log(`Rendered v${MINOR_VER} Optical Obsidian brand kit → docs/assets/brand/, docs/assets/store/`);
}

main().catch((err) => { console.error(err); process.exit(1); });
