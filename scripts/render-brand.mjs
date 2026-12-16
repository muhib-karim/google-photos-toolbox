import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRAND_DIR = path.join(ROOT, 'docs/assets/brand');
const STORE_DIR = path.join(ROOT, 'docs/assets/store');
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

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e293b"/></linearGradient>
    <linearGradient id="p1" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#60a5fa"/><stop offset="100%" stop-color="#2563eb"/></linearGradient>
    <linearGradient id="p2" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#34d399"/><stop offset="100%" stop-color="#059669"/></linearGradient>
    <linearGradient id="p3" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#fbbf24"/><stop offset="100%" stop-color="#d97706"/></linearGradient>
    <linearGradient id="p4" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#fb7185"/><stop offset="100%" stop-color="#e11d48"/></linearGradient>
  </defs>
  <rect x="6" y="6" width="116" height="116" rx="28" fill="url(#bg)" stroke="rgba(148,163,184,0.28)" stroke-width="2.5"/>
  <ellipse cx="64" cy="36" rx="18" ry="22" fill="url(#p1)" opacity="0.95"/>
  <ellipse cx="92" cy="64" rx="22" ry="18" fill="url(#p2)" opacity="0.95"/>
  <ellipse cx="64" cy="92" rx="18" ry="22" fill="url(#p3)" opacity="0.95"/>
  <ellipse cx="36" cy="64" rx="22" ry="18" fill="url(#p4)" opacity="0.95"/>
  <circle cx="64" cy="64" r="18" fill="#0b1120"/>
  <circle cx="64" cy="64" r="13.5" fill="none" stroke="#f8fafc" stroke-width="3.5"/>
  <circle cx="64" cy="64" r="4.5" fill="#4f8cff"/>
</svg>\n`;

const pillSvg = (label, bg, border, fg, w) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="34" viewBox="0 0 ${w} 34"><rect x="1" y="1" width="${w - 2}" height="32" rx="17" fill="${bg}" stroke="${border}" stroke-width="1.2"/><text x="${w / 2}" y="21.5" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,sans-serif" font-size="13" font-weight="600" fill="${fg}">${label}</text></svg>\n`;

const BASE_CSS = `*{box-sizing:border-box;margin:0;padding:0}body{overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;color:#f8fafc;position:relative}.grid{position:absolute;inset:0;background-image:linear-gradient(rgba(148,163,184,.06) 1px,transparent 1px),linear-gradient(90deg,rgba(148,163,184,.06) 1px,transparent 1px);background-size:40px 40px;mask-image:radial-gradient(ellipse 85% 85% at 50% 50%,black 40%,transparent 100%)}.pill{font-weight:700;letter-spacing:.04em;text-transform:uppercase;border-radius:999px;white-space:nowrap;background:rgba(79,140,255,.18);border:1px solid rgba(79,140,255,.45);color:#93c5fd}.pill.pro{background:rgba(167,139,250,.2);border-color:rgba(167,139,250,.48);color:#ddd6fe}.pill.green{background:rgba(52,211,153,.16);border-color:rgba(52,211,153,.45);color:#6ee7b7}.pill.amber{background:rgba(251,191,36,.16);border-color:rgba(251,191,36,.42);color:#fde68a}.grad-h{background:linear-gradient(90deg,#fff 0%,#dbeafe 55%,#6ee7b7 100%);-webkit-background-clip:text;color:transparent}`;

const page = (w, h, css, body) => `<!doctype html><html><head><meta charset="utf-8"/><style>${BASE_CSS}body{width:${w}px;height:${h}px}${css}</style></head><body>${body}</body></html>`;

const burnBars = (pairs, colCls, vCls, pCls) =>
  pairs.map(([v, p]) => `<div class="${colCls}"><div class="${vCls}" style="height:${v}%"></div><div class="${pCls}" style="height:${p}%"></div></div>`).join('');

const BURN_DATA = [[12, 24], [14, 26], [16, 28], [17, 30], [19, 31], [21, 33], [24, 34], [26, 35], [29, 37], [36, 40], [42, 42], [48, 44]];

const BANNER_HTML = page(1280, 420, `
  body{background:radial-gradient(ellipse 60% 90% at 15% 20%,rgba(79,140,255,.28),transparent 65%),radial-gradient(ellipse 50% 80% at 85% 85%,rgba(52,211,153,.22),transparent 60%),radial-gradient(ellipse 40% 60% at 75% 10%,rgba(251,191,36,.12),transparent 60%),linear-gradient(135deg,#090c14 0%,#0f1626 55%,#0c1220 100%);display:flex;align-items:center;padding:0 64px}
  .wrap{position:relative;z-index:2;display:flex;align-items:center;justify-content:space-between;width:100%;gap:44px}.left{max-width:760px}
  .badge-row{display:flex;gap:9px;margin-bottom:16px}.pill{font-size:11.5px;padding:5px 11px}
  h1{font-size:54px;font-weight:800;letter-spacing:-.035em;line-height:1.06;margin-bottom:12px}
  p{font-size:17.5px;line-height:1.48;color:#cbd5e1;margin-bottom:20px}
  .platforms{display:flex;flex-wrap:wrap;gap:8px;font-size:12.5px;font-weight:600}
  .plat{padding:6px 12px;border-radius:10px;white-space:nowrap;background:rgba(15,23,42,.8);border:1px solid rgba(255,255,255,.13);color:#e2e8f0}
  .right{display:flex;flex-direction:column;align-items:center;gap:14px;background:rgba(15,23,42,.74);border:1px solid rgba(255,255,255,.14);border-radius:24px;padding:24px 26px;box-shadow:0 24px 64px rgba(0,0,0,.55);min-width:332px}
  .logo-box,.logo-box svg{width:104px;height:104px;display:block;filter:drop-shadow(0 12px 28px rgba(79,140,255,.35))}
  .metrics{display:grid;grid-template-columns:1fr 1fr;gap:10px;width:100%}.m{background:rgba(9,12,20,.78);border:1px solid rgba(255,255,255,.09);border-radius:12px;padding:10px;text-align:center}
  .mv{font-size:19px;font-weight:800;color:#60a5fa}.mv.g{color:#34d399}.mv.a{color:#fbbf24}.mv.p{color:#c4b5fd}.ml{font-size:10.5px;color:#94a3b8;margin-top:2px;font-weight:600;white-space:nowrap}
`, `<div class="grid"></div><div class="wrap"><div class="left">
  <div class="badge-row"><span class="pill pro">v${MINOR_VER} Pro Toolbox</span><span class="pill">Open Source · MIT</span><span class="pill green">Zero Dependencies</span><span class="pill amber">100% Client-Side</span></div>
  <h1 class="grad-h">Google Photos Toolbox</h1>
  <p>Columnar Bitset Query Engine, Multi&#8209;Account Diff, Burst &amp; Storage ROI Triage, Automation Playbooks, Immich Bridge, Takeout Sync &amp; 500k Local Index.</p>
  <div class="platforms"><span class="plat">Chrome Web Store MV3</span><span class="plat">Firefox Desktop &amp; Android XPI</span><span class="plat">Safari iOS / macOS</span><span class="plat">1-Tap Mobile Bookmarklet</span></div>
</div><div class="right"><div class="logo-box">${LOGO_SVG}</div><div class="metrics">
  <div class="m"><div class="mv g">4,387×</div><div class="ml">50k Repeat Query</div></div>
  <div class="m"><div class="mv">500×</div><div class="ml">Fewer Order Calls</div></div>
  <div class="m"><div class="mv a">27.2×</div><div class="ml">Columnar 50k CPU</div></div>
  <div class="m"><div class="mv p">7 Pro</div><div class="ml">v${MINOR_VER} Local Engines</div></div>
</div></div></div>`);

const POSTER_HTML = page(1280, 680, `
  body{background:radial-gradient(ellipse 65% 55% at 15% 15%,rgba(79,140,255,.2),transparent 65%),radial-gradient(ellipse 60% 55% at 88% 85%,rgba(52,211,153,.16),transparent 65%),#0a0e17;color:#f1f5f9;padding:34px 48px;display:flex;flex-direction:column;justify-content:space-between}
  .top{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:1px solid rgba(255,255,255,.1);padding-bottom:16px;gap:20px}
  .kicker{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:#60a5fa;margin-bottom:5px}.title{font-size:29px;font-weight:800;letter-spacing:-.025em;line-height:1.15}.sub{font-size:12.5px;color:#94a3b8;white-space:nowrap}
  .pipeline{display:grid;grid-template-columns:repeat(5,1fr);gap:14px;margin:18px 0}
  .stage{background:rgba(17,24,39,.88);border:1px solid rgba(255,255,255,.11);border-radius:16px;padding:16px;display:flex;flex-direction:column;gap:8px;min-height:222px}
  .stage-num{font-size:10.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;padding:4px 9px;border-radius:999px;width:fit-content;white-space:nowrap}
  .s1 .stage-num{background:rgba(79,140,255,.18);color:#93c5fd}.s2 .stage-num{background:rgba(52,211,153,.18);color:#6ee7b7}.s3 .stage-num{background:rgba(251,191,36,.18);color:#fde68a}.s4 .stage-num{background:rgba(251,113,133,.18);color:#fda4af}.s5 .stage-num{background:rgba(167,139,250,.2);color:#ddd6fe}
  .stage h3{font-size:16px;font-weight:700;color:#f8fafc;line-height:1.25}.stage p{font-size:12.2px;color:#94a3b8;line-height:1.45}
  .stage code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#cbd5e1;background:rgba(9,12,20,.82);padding:6px 9px;border-radius:8px;border:1px solid rgba(255,255,255,.08);margin-top:auto;white-space:nowrap}
  .bottom{display:grid;grid-template-columns:1.32fr 1fr;gap:18px}
  .card{background:rgba(17,24,39,.8);border:1px solid rgba(255,255,255,.11);border-radius:16px;padding:18px 22px}
  .card h4{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:#94a3b8;margin-bottom:13px}
  .bar-row{display:grid;grid-template-columns:188px 1fr 78px;align-items:center;gap:12px;margin-bottom:8px;font-size:12.5px}.bar-row:last-child{margin-bottom:0}
  .track{height:10px;border-radius:999px;background:rgba(255,255,255,.08);overflow:hidden}.fill{height:100%;border-radius:999px;background:linear-gradient(90deg,#4f8cff,#34d399)}
  .val{text-align:right;font-weight:800;color:#34d399;font-family:ui-monospace,monospace}
  .targets{display:grid;grid-template-columns:1fr 1fr;gap:10px}.tgt{background:rgba(9,12,20,.76);border:1px solid rgba(255,255,255,.09);border-radius:12px;padding:12px 13px}
  .tgt strong{display:block;font-size:13px;color:#f8fafc;margin-bottom:3px}.tgt span{font-size:11.5px;color:#94a3b8;line-height:1.35;display:block}
`, `<div class="top"><div><div class="kicker">v${MINOR_VER} Pro Architecture · Columnar Bitsets, Online MIH, Chunked IDB v2 &amp; Worker Offload</div><div class="title">Organize, Deduplicate, Forecast, Triage &amp; Migrate 500,000+ Photos — 100% Locally</div></div><div class="sub">CWS MV3 · Firefox Desktop &amp; Android · WebKit/Safari · Trusted Types Clean</div></div>
<div class="pipeline">
  <div class="stage s1"><span class="stage-num">01 · Columnar</span><h3>Columnar &amp; Worker</h3><p>SoA bitsets, 256-item zone maps, online 4×16 MIH, chunked IDB v2 &amp; safe Worker pool.</p><code>O(n/32) · 500k scale</code></div>
  <div class="stage s2"><span class="stage-num">02 · Migrate</span><h3>Migration &amp; Sync</h3><p>Immich manifests + album sync, ExifTool JSON, plus 5-format Takeout diff &amp; 1-item Canary.</p><code>Immich + Takeout</code></div>
  <div class="stage s3"><span class="stage-num">03 · Multi-Acct</span><h3>Cross-Account Diff</h3><p>3-tier O(P+S) matching across accounts to find duplicate waste &amp; caption/GPS gaps.</p><code>3-tier O(P+S)</code></div>
  <div class="stage s4"><span class="stage-num">04 · Triage</span><h3>Burst &amp; ROI Triage</h3><p>Detects rapid bursts (best kept) + ranks 6 Storage ROI buckets &amp; Top-100 Pareto share.</p><code>MB/item ROI sort</code></div>
  <div class="stage s5"><span class="stage-num">05 · Playbooks</span><h3>Automation Rules</h3><p>Multi-step dry-run simulation across shared columnar index + Canary &amp; 2-step confirm.</p><code>4 built-in + JSON</code></div>
</div>
<div class="bottom">
  <div class="card"><h4>Measured Gains vs Legacy Architecture (x86_64 Colab)</h4>
    <div class="bar-row"><span>50k Repeat Query</span><div class="track"><div class="fill" style="width:100%"></div></div><span class="val">4,387×</span></div>
    <div class="bar-row"><span>Album Ordering (1k)</span><div class="track"><div class="fill" style="width:84%"></div></div><span class="val">500×</span></div>
    <div class="bar-row"><span>10k UI Log Throughput</span><div class="track"><div class="fill" style="width:70%"></div></div><span class="val">190.7×</span></div>
    <div class="bar-row"><span>50k Columnar CPU Filter</span><div class="track"><div class="fill" style="width:52%"></div></div><span class="val">27.2×</span></div>
    <div class="bar-row"><span>Metadata RPC Calls</span><div class="track"><div class="fill" style="width:40%"></div></div><span class="val">20×</span></div>
    <div class="bar-row"><span>10k Online MIH Clustering</span><div class="track"><div class="fill" style="width:30%"></div></div><span class="val">13.1×</span></div>
  </div>
  <div class="card"><h4>4 Shipped Cross-Platform Targets</h4><div class="targets">
    <div class="tgt"><strong>Chrome Web Store MV3</strong><span>world: MAIN · Desktop + Kiwi/Quetta</span></div>
    <div class="tgt"><strong>Firefox XPI</strong><span>Native MAIN · gecko_android ≥ 128</span></div>
    <div class="tgt"><strong>Universal .user.js</strong><span>Tampermonkey · Safari Userscripts</span></div>
    <div class="tgt"><strong>1-Tap Bookmarklet</strong><span>CSP-Nonce · Stock Chrome &amp; Safari</span></div>
  </div></div>
</div>`);

const CWS_SMALL_HTML = page(440, 280, `
  body{background:radial-gradient(ellipse 80% 90% at 15% 15%,rgba(79,140,255,.3),transparent 65%),radial-gradient(ellipse 70% 80% at 90% 90%,rgba(52,211,153,.22),transparent 60%),linear-gradient(145deg,#090c14 0%,#10182b 58%,#0b1120 100%);padding:24px 26px;display:flex;flex-direction:column;justify-content:space-between}
  .top{display:flex;align-items:center;justify-content:space-between}.logo,.logo svg{width:52px;height:52px;display:block;filter:drop-shadow(0 8px 18px rgba(79,140,255,.35))}
  .badge{font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;padding:5px 11px;border-radius:999px;background:rgba(52,211,153,.16);border:1px solid rgba(52,211,153,.45);color:#6ee7b7}
  .center{margin:6px 0}h1{font-size:30px;font-weight:800;letter-spacing:-.03em;line-height:1.08;margin-bottom:8px}p{font-size:14px;line-height:1.4;color:#cbd5e1;font-weight:500}
  .chips{display:flex;gap:7px}.chip{flex:1;text-align:center;white-space:nowrap;font-size:11px;font-weight:700;color:#e2e8f0;padding:6px;border-radius:9px;background:rgba(15,23,42,.85);border:1px solid rgba(255,255,255,.14)}
`, `<div class="top"><div class="logo">${LOGO_SVG}</div><span class="badge">v${MINOR_VER} Pro · 100% Local</span></div>
<div class="center"><h1 class="grad-h">Google Photos Toolbox</h1><p>Forecast Quota, Non-Lossy Merge Duplicates &amp; Migrate 500k+ Photos.</p></div>
<div class="chips"><span class="chip">Immich Bridge</span><span class="chip">Takeout Sync</span><span class="chip">Zero Telemetry</span></div>`);

const CWS_MARQUEE_HTML = page(1400, 560, `
  body{background:radial-gradient(ellipse 60% 85% at 14% 18%,rgba(79,140,255,.3),transparent 62%),radial-gradient(ellipse 55% 80% at 88% 85%,rgba(52,211,153,.22),transparent 62%),radial-gradient(ellipse 40% 55% at 62% 10%,rgba(167,139,250,.14),transparent 60%),linear-gradient(135deg,#090c14 0%,#0f172a 55%,#0b1120 100%);padding:46px 68px;display:flex;align-items:center;justify-content:space-between;gap:48px}
  .left{position:relative;z-index:2;max-width:740px}.pills{display:flex;gap:10px;margin-bottom:20px}.pill{font-size:12.5px;padding:6px 13px}
  h1{font-size:62px;font-weight:800;letter-spacing:-.035em;line-height:1.05;margin-bottom:16px}.lead{font-size:20px;line-height:1.48;color:#cbd5e1;margin-bottom:26px}
  .features{display:flex;flex-wrap:wrap;gap:10px}.feat{padding:8px 14px;border-radius:11px;font-size:13.5px;font-weight:600;background:rgba(15,23,42,.82);border:1px solid rgba(255,255,255,.14);color:#e2e8f0;white-space:nowrap}
  .right{position:relative;z-index:2;width:472px;flex-shrink:0;background:rgba(15,23,42,.82);border:1px solid rgba(255,255,255,.15);border-radius:24px;padding:26px 28px;box-shadow:0 28px 70px rgba(0,0,0,.58);display:flex;flex-direction:column;gap:18px}
  .r-head{display:flex;align-items:center;gap:14px}.r-logo,.r-logo svg{width:64px;height:64px;flex-shrink:0;display:block}.r-title{font-size:18px;font-weight:800}.r-sub{font-size:13px;color:#94a3b8;margin-top:2px}
  .chart-card{background:rgba(9,12,20,.8);border:1px solid rgba(255,255,255,.09);border-radius:14px;padding:14px 16px}
  .chart-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-size:12px;font-weight:700;color:#cbd5e1}
  .accel{font-size:11px;font-weight:700;color:#fde68a;background:rgba(251,191,36,.16);border:1px solid rgba(251,191,36,.36);padding:2px 8px;border-radius:999px}
  .bars{display:flex;align-items:flex-end;gap:7px;height:84px}.bar-col{flex:1;display:flex;flex-direction:column;justify-content:flex-end;height:100%;gap:2px}
  .b-vid{border-radius:4px 4px 1px 1px;background:linear-gradient(180deg,#fbbf24,#f59e0b)}.b-img{border-radius:1px 1px 3px 3px;background:linear-gradient(180deg,#60a5fa,#2563eb)}
  .stats{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}.st{background:rgba(9,12,20,.8);border:1px solid rgba(255,255,255,.09);border-radius:12px;padding:11px 12px;text-align:center}
  .stv{font-size:21px;font-weight:800;color:#60a5fa}.stv.g{color:#34d399}.stv.a{color:#fbbf24}.stv.p{color:#c4b5fd}.stl{font-size:11.5px;color:#94a3b8;font-weight:600;margin-top:2px}
`, `<div class="grid"></div><div class="left">
  <div class="pills"><span class="pill pro">v${MINOR_VER} Pro Toolbox</span><span class="pill green">100% Client-Side</span><span class="pill">Zero Telemetry</span><span class="pill amber">Chrome MV3</span></div>
  <h1 class="grad-h">Google Photos Toolbox</h1>
  <p class="lead">Organize 500,000+ photos in milliseconds inside Chrome — with Columnar Bitset filtering, 7 Pro Engines (Multi-Account Diff, Burst &amp; ROI Triage, Playbooks, Immich Bridge, Takeout Sync, Non-Lossy Merge &amp; Quota Audit).</p>
  <div class="features"><span class="feat">Columnar Bitsets</span><span class="feat">Multi-Account Diff</span><span class="feat">Burst &amp; ROI Triage</span><span class="feat">Playbooks</span><span class="feat">Immich + Takeout</span></div>
</div><div class="right">
  <div class="r-head"><div class="r-logo">${LOGO_SVG}</div><div><div class="r-title">500k-Ready Chunked IDB v2</div><div class="r-sub">Zero backend servers · Safe 1-Item Canary</div></div></div>
  <div class="chart-card"><div class="chart-head"><span>12-Month Storage Burn Forecast</span><span class="accel">Accelerating · 4.1 mo runway</span></div><div class="bars">${burnBars(BURN_DATA, 'bar-col', 'b-vid', 'b-img')}</div></div>
  <div class="stats"><div class="st"><div class="stv g">4,387×</div><div class="stl">50k Repeat Query</div></div><div class="st"><div class="stv">500×</div><div class="stl">Fewer Order Calls</div></div><div class="st"><div class="stv a">27.2×</div><div class="stl">Columnar 50k CPU</div></div><div class="st"><div class="stv p">7 Pro</div><div class="stl">Local Engines</div></div></div>
</div>`);

const CWS_SCREENSHOT_HTML = page(1280, 800, `
  body{background:radial-gradient(ellipse 65% 55% at 15% 10%,rgba(79,140,255,.22),transparent 62%),radial-gradient(ellipse 60% 55% at 88% 90%,rgba(52,211,153,.16),transparent 62%),#090c14;color:#f3f5f9;padding:26px 38px;display:flex;flex-direction:column;gap:18px}
  .banner{display:flex;align-items:center;justify-content:space-between;gap:20px}.b-left{display:flex;align-items:center;gap:14px}.b-logo,.b-logo svg{width:44px;height:44px;display:block}
  .b-title{font-size:22px;font-weight:800;letter-spacing:-.02em}.b-sub{font-size:13px;color:#94a3b8;margin-top:2px}.b-pills{display:flex;gap:8px}
  .bp{font-size:12px;font-weight:700;padding:6px 12px;border-radius:999px;white-space:nowrap;background:rgba(52,211,153,.14);border:1px solid rgba(52,211,153,.4);color:#6ee7b7}
  .bp.blue{background:rgba(79,140,255,.15);border-color:rgba(79,140,255,.42);color:#93c5fd}
  .drawer{flex:1;background:#111624;border:1px solid rgba(255,255,255,.13);border-radius:18px;box-shadow:0 24px 64px rgba(0,0,0,.6);display:flex;overflow:hidden}
  .sidebar{width:222px;background:#0d1220;border-right:1px solid rgba(255,255,255,.09);padding:18px 14px;display:flex;flex-direction:column;gap:6px}
  .acct{padding:10px 12px;border-radius:12px;margin-bottom:10px;background:rgba(79,140,255,.1);border:1px solid rgba(79,140,255,.28)}.acct-k{font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:#93c5fd;font-weight:700}.acct-v{font-size:12.5px;color:#f8fafc;font-weight:600;margin-top:2px}
  .tab{padding:10px 12px;border-radius:10px;font-size:13.5px;font-weight:600;color:#94a3b8;display:flex;align-items:center;justify-content:space-between}.tab.active{background:rgba(79,140,255,.18);color:#f8fafc;border:1px solid rgba(79,140,255,.35)}
  .tag-new{font-size:10px;font-weight:800;padding:2px 6px;border-radius:6px;background:rgba(167,139,250,.25);color:#ddd6fe}
  .sb-foot{margin-top:auto;padding:11px 12px;border-radius:12px;background:rgba(52,211,153,.1);border:1px solid rgba(52,211,153,.28);font-size:11.5px;color:#6ee7b7;font-weight:600;line-height:1.4}
  .main{flex:1;padding:20px 24px;display:flex;flex-direction:column;justify-content:space-between;gap:14px}.top-grid{display:grid;grid-template-columns:1.5fr 1fr;gap:14px}
  .panel{background:#161d2f;border:1px solid rgba(255,255,255,.09);border-radius:14px;padding:16px 18px}
  .p-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px}.p-title{font-size:14px;font-weight:700}
  .p-badge{font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px;background:rgba(251,191,36,.16);color:#fde68a;border:1px solid rgba(251,191,36,.38)}.p-badge.green{background:rgba(52,211,153,.16);color:#6ee7b7;border-color:rgba(52,211,153,.38)}
  .quota-meta{display:flex;justify-content:space-between;font-size:12px;color:#94a3b8;margin-bottom:6px}.q-track{height:9px;border-radius:999px;background:rgba(255,255,255,.08);overflow:hidden;margin-bottom:14px}.q-fill{width:85%;height:100%;border-radius:999px;background:linear-gradient(90deg,#4f8cff 0%,#fbbf24 100%)}
  .m-bars{display:flex;align-items:flex-end;gap:8px;height:106px;margin-bottom:10px}.mc{flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;gap:2px}.mv-bar{background:linear-gradient(180deg,#fbbf24,#d97706);border-radius:4px 4px 1px 1px}.mp-bar{background:linear-gradient(180deg,#60a5fa,#2563eb);border-radius:1px 1px 3px 3px}
  .f-meta{display:flex;gap:6px;font-size:10.5px;color:#cbd5e1}.f-chip{background:rgba(9,12,20,.75);border:1px solid rgba(255,255,255,.08);padding:5px 7px;border-radius:8px;white-space:nowrap}
  .health-top{display:flex;align-items:baseline;gap:10px;margin-bottom:12px}.h-score{font-size:34px;font-weight:800;color:#34d399;line-height:1}.h-grade{font-size:13px;font-weight:800;padding:3px 10px;border-radius:8px;background:rgba(251,191,36,.16);color:#fde68a;border:1px solid rgba(251,191,36,.38)}
  .dim{display:grid;grid-template-columns:118px 1fr 38px;align-items:center;gap:8px;font-size:11.5px;color:#cbd5e1;margin-bottom:8px}.dim:last-child{margin-bottom:0}.d-track{height:7px;border-radius:999px;background:rgba(255,255,255,.08);overflow:hidden}.d-fill{height:100%;border-radius:999px;background:#34d399}.d-fill.warn{background:#fbbf24}.d-val{text-align:right;font-family:ui-monospace,monospace;color:#94a3b8;font-weight:700}
  .sec-label{font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:#94a3b8;margin-bottom:8px}
  .pro-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.pro-card{background:#161d2f;border:1px solid rgba(255,255,255,.1);border-radius:13px;padding:14px;display:flex;flex-direction:column;gap:6px}
  .pro-tag{font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.06em;padding:3px 8px;border-radius:999px;width:fit-content;background:rgba(79,140,255,.18);color:#93c5fd}.pro-tag.g{background:rgba(52,211,153,.18);color:#6ee7b7}.pro-tag.a{background:rgba(251,191,36,.18);color:#fde68a}.pro-tag.p{background:rgba(167,139,250,.2);color:#ddd6fe}
  .pro-card h3{font-size:14.5px;font-weight:700}.pro-card p{font-size:12px;line-height:1.42;color:#94a3b8}.pro-stat{margin-top:auto;padding-top:6px;border-top:1px solid rgba(255,255,255,.07);font-family:ui-monospace,monospace;font-size:11px;color:#cbd5e1}
  .safety{display:flex;justify-content:space-between;align-items:center;background:rgba(13,18,32,.9);border:1px solid rgba(255,255,255,.09);border-radius:12px;padding:11px 16px;font-size:12px;color:#cbd5e1}.s-item strong{color:#6ee7b7;margin-right:4px}
`, `<div class="banner"><div class="b-left"><div class="b-logo">${LOGO_SVG}</div><div><div class="b-title">Google Photos Toolbox v${MINOR_VER} Pro</div><div class="b-sub">Columnar Bitset Engine · 7 Pro Engines · Chunked IndexedDB v2 · 1-Item Canary</div></div></div><div class="b-pills"><span class="bp blue">50,000-Photo Sandbox</span><span class="bp">100% Client-Side · Zero Telemetry</span></div></div>
<div class="drawer">
  <div class="sidebar"><div class="acct"><div class="acct-k">Active Account</div><div class="acct-v">demo@photos.sandbox</div></div><div class="tab active"><span>Dashboard</span></div><div class="tab"><span>Filter &amp; Preview</span></div><div class="tab"><span>Bulk Actions</span></div><div class="tab"><span>Pro Tools</span><span class="tag-new">7 Pro</span></div><div class="tab"><span>Date Restorer</span></div><div class="tab"><span>Logs &amp; Settings</span></div><div class="sb-foot">Chunked IDB v2 Ready<br/>50,000 items · 20 albums</div></div>
  <div class="main">
    <div class="top-grid">
      <div class="panel"><div class="p-head"><span class="p-title">Storage Quota &amp; 12-Month Burn Forecast</span><span class="p-badge">Accelerating Trend</span></div><div class="quota-meta"><span>298.4 GB of 350.0 GB used (85.2%)</span><span>Projected full: ~4.1 months</span></div><div class="q-track"><div class="q-fill"></div></div><div class="m-bars">${burnBars(BURN_DATA, 'mc', 'mv-bar', 'mp-bar')}</div><div class="f-meta"><span class="f-chip">Space Hogs: +8.2 mo runway</span><span class="f-chip">Large Videos: +5.6 mo runway</span><span class="f-chip">Exact Duplicates: +0.9 mo runway</span></div></div>
      <div class="panel"><div class="p-head"><span class="p-title">Library Health Score</span><span class="p-badge green">5 Dimensions</span></div><div class="health-top"><span class="h-score">78</span><span style="color:#94a3b8;font-size:15px;font-weight:700">/ 100</span><span class="h-grade">Grade C</span></div>
        <div class="dim"><span>Quota Runway</span><div class="d-track"><div class="d-fill warn" style="width:65%"></div></div><span class="d-val">13/20</span></div>
        <div class="dim"><span>Duplicate Hygiene</span><div class="d-track"><div class="d-fill" style="width:80%"></div></div><span class="d-val">16/20</span></div>
        <div class="dim"><span>GPS Coverage</span><div class="d-track"><div class="d-fill" style="width:75%"></div></div><span class="d-val">15/20</span></div>
        <div class="dim"><span>Shared Footprint</span><div class="d-track"><div class="d-fill warn" style="width:70%"></div></div><span class="d-val">14/20</span></div>
        <div class="dim"><span>Upload Integrity</span><div class="d-track"><div class="d-fill" style="width:100%"></div></div><span class="d-val">20/20</span></div>
      </div>
    </div>
    <div><div class="sec-label">v${MINOR_VER} Pro Tools Suite — 7 Local Engines</div><div class="pro-grid">
      <div class="pro-card"><span class="pro-tag">Export</span><h3>Migration Bridge</h3><p>Generate Immich manifests + album sync scripts and PhotoPrism ExifTool sidecars.</p><div class="pro-stat">50,000 assets · 20 albums</div></div>
      <div class="pro-card"><span class="pro-tag a">Reconcile</span><h3>Takeout Sync</h3><p>Auto-detect 5 Takeout &amp; ExifTool formats, diff cloud dates, and restore safely.</p><div class="pro-stat">8 mismatches · 1 caption</div></div>
      <div class="pro-card"><span class="pro-tag g">Non-Lossy</span><h3>Duplicate Merge</h3><p>Union captions, favorites &amp; album memberships onto winners before trashing losers.</p><div class="pro-stat">400 clusters · Metadata-first</div></div>
      <div class="pro-card"><span class="pro-tag p">Audit</span><h3>Shared Quota Audit</h3><p>Find shared-album &amp; non-owned quota hogs with zero cross-album double-counting.</p><div class="pro-stat">5 shared albums · CSV ready</div></div>
    </div></div>
    <div class="safety"><span class="s-item"><strong>✓</strong> Dry-Run Preview First</span><span class="s-item"><strong>✓</strong> 1-Item Canary Mode</span><span class="s-item"><strong>✓</strong> Resumable Checkpoints</span><span class="s-item"><strong>✓</strong> 20× Multiplexed Same-Origin RPCs</span><span class="s-item"><strong>✓</strong> Trusted Types Clean</span></div>
  </div>
</div>`);

async function renderArtboard(browser, { html, width, height, scale, outPath, rgb24 = false }) {
  const pageObj = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  try {
    await pageObj.setContent(html, { waitUntil: 'load' });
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
  for (const [name, label, bg, bd, fg, w] of [
    ['btn-site.svg', 'Live 50k Sandbox', '#1d4ed8', '#60a5fa', '#ffffff', 148],
    ['btn-install.svg', 'Desktop & Mobile Install', '#0f172a', '#334155', '#e2e8f0', 184],
    ['btn-benchmarks.svg', 'Benchmarks', '#0f172a', '#334155', '#e2e8f0', 114],
    ['btn-security.svg', 'Security', '#0f172a', '#334155', '#e2e8f0', 96],
  ]) fs.writeFileSync(path.join(BRAND_DIR, name), pillSvg(label, bg, bd, fg, w), 'utf8');

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    for (const spec of [
      { html: BANNER_HTML, width: 1280, height: 420, scale: 2, outPath: path.join(BRAND_DIR, 'banner.png') },
      { html: POSTER_HTML, width: 1280, height: 680, scale: 2, outPath: path.join(BRAND_DIR, 'poster.png') },
      { html: CWS_SMALL_HTML, width: 440, height: 280, scale: 1, outPath: path.join(STORE_DIR, 'cws-small-440x280.png'), rgb24: true },
      { html: CWS_MARQUEE_HTML, width: 1400, height: 560, scale: 1, outPath: path.join(STORE_DIR, 'cws-marquee-1400x560.png'), rgb24: true },
      { html: CWS_SCREENSHOT_HTML, width: 1280, height: 800, scale: 1, outPath: path.join(STORE_DIR, 'cws-screenshot-1280x800.png'), rgb24: true },
    ]) await renderArtboard(browser, spec);
  } finally {
    await browser.close();
  }
  console.log(`Rendered v${MINOR_VER} brand kit (docs/assets/brand/) and CWS 1x RGB24 promo assets (docs/assets/store/)`);
}

main().catch((err) => { console.error(err); process.exit(1); });
