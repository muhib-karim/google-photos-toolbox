import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const BRAND_DIR = path.join(ROOT, 'docs/assets/brand');

fs.mkdirSync(BRAND_DIR, { recursive: true });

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
    padding: 0 72px;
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
    width: 100%; gap: 48px;
  }
  .left { max-width: 760px; }
  .badge-row { display: flex; gap: 10px; margin-bottom: 18px; }
  .pill {
    font-size: 12px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase;
    padding: 5px 12px; border-radius: 999px;
    background: rgba(79,140,255,0.16); border: 1px solid rgba(79,140,255,0.4); color: #93c5fd;
  }
  .pill.green {
    background: rgba(52,211,153,0.14); border-color: rgba(52,211,153,0.4); color: #6ee7b7;
  }
  .pill.amber {
    background: rgba(251,191,36,0.14); border-color: rgba(251,191,36,0.38); color: #fde68a;
  }
  h1 {
    font-size: 56px; font-weight: 800; letter-spacing: -0.035em; line-height: 1.06;
    margin-bottom: 14px;
    background: linear-gradient(90deg, #ffffff 0%, #dbeafe 55%, #6ee7b7 100%);
    -webkit-background-clip: text; color: transparent;
  }
  p {
    font-size: 19px; line-height: 1.48; color: #cbd5e1; margin-bottom: 24px; font-weight: 400;
  }
  .platforms {
    display: flex; flex-wrap: wrap; gap: 10px;
    font-size: 13px; color: #94a3b8; font-weight: 600;
  }
  .plat {
    padding: 6px 13px; border-radius: 10px;
    background: rgba(15,23,42,0.75); border: 1px solid rgba(255,255,255,0.11); color: #e2e8f0;
  }
  .right {
    display: flex; flex-direction: column; align-items: center; gap: 16px;
    background: rgba(15,23,42,0.68);
    border: 1px solid rgba(255,255,255,0.13);
    border-radius: 24px;
    padding: 28px 30px;
    box-shadow: 0 24px 64px rgba(0,0,0,0.55);
    min-width: 320px;
  }
  .logo-box {
    width: 112px; height: 112px;
    filter: drop-shadow(0 12px 28px rgba(79,140,255,0.35));
  }
  .metrics {
    display: grid; grid-template-columns: 1fr 1fr; gap: 10px; width: 100%;
  }
  .m {
    background: rgba(9,12,20,0.72); border: 1px solid rgba(255,255,255,0.08);
    border-radius: 12px; padding: 10px 12px; text-align: center;
  }
  .mv { font-size: 20px; font-weight: 800; color: #60a5fa; }
  .mv.g { color: #34d399; }
  .mv.a { color: #fbbf24; }
  .mv.r { color: #fb7185; }
  .ml { font-size: 10.5px; color: #94a3b8; margin-top: 2px; font-weight: 600; }
</style>
</head>
<body>
  <div class="grid"></div>
  <div class="wrap">
    <div class="left">
      <div class="badge-row">
        <span class="pill">Open Source · MIT</span>
        <span class="pill green">Zero Dependencies</span>
        <span class="pill amber">100% Client-Side</span>
      </div>
      <h1>Google Photos Toolbox</h1>
      <p>Ultra-fast local IndexedDB delta indexer, single-pass 50k filter engine, MIH visual deduplicator, and 20× multiplexed organizer for Desktop &amp; Mobile browsers.</p>
      <div class="platforms">
        <span class="plat">Chrome / Edge / Brave MV3</span>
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
        <div class="m"><div class="mv r">54.8 KB</div><div class="ml">Gzipped Bundle</div></div>
      </div>
    </div>
  </div>
</body>
</html>`;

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
    padding: 40px 52px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .top { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 18px; }
  .kicker { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #60a5fa; margin-bottom: 6px; }
  .title { font-size: 32px; font-weight: 800; letter-spacing: -0.025em; }
  .sub { font-size: 13px; color: #94a3b8; white-space: nowrap; }
  .pipeline {
    display: grid; grid-template-columns: repeat(4, 1fr); gap: 18px; margin: 22px 0;
  }
  .stage {
    background: rgba(17,24,39,0.85);
    border: 1px solid rgba(255,255,255,0.11);
    border-radius: 18px;
    padding: 20px;
    display: flex; flex-direction: column; gap: 10px;
    position: relative;
  }
  .stage-num {
    font-size: 11px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase;
    padding: 4px 10px; border-radius: 999px; width: fit-content;
  }
  .s1 .stage-num { background: rgba(79,140,255,0.18); color: #93c5fd; }
  .s2 .stage-num { background: rgba(52,211,153,0.18); color: #6ee7b7; }
  .s3 .stage-num { background: rgba(251,191,36,0.18); color: #fde68a; }
  .s4 .stage-num { background: rgba(251,113,133,0.18); color: #fda4af; }
  .stage h3 { font-size: 18px; font-weight: 700; color: #f8fafc; }
  .stage p { font-size: 13px; color: #94a3b8; line-height: 1.48; }
  .stage code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11.5px; color: #cbd5e1;
    background: rgba(9,12,20,0.8); padding: 7px 10px; border-radius: 8px;
    border: 1px solid rgba(255,255,255,0.07); margin-top: auto;
  }
  .bottom {
    display: grid; grid-template-columns: 1.35fr 1fr; gap: 20px;
  }
  .card {
    background: rgba(17,24,39,0.78);
    border: 1px solid rgba(255,255,255,0.1);
    border-radius: 18px;
    padding: 20px 24px;
  }
  .card h4 { font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #94a3b8; margin-bottom: 14px; }
  .bar-row { display: grid; grid-template-columns: 185px 1fr 90px; align-items: center; gap: 12px; margin-bottom: 11px; font-size: 13px; }
  .track { height: 10px; border-radius: 999px; background: rgba(255,255,255,0.08); overflow: hidden; }
  .fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #4f8cff, #34d399); }
  .val { text-align: right; font-weight: 800; color: #34d399; font-family: ui-monospace, monospace; }
  .targets { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .tgt {
    background: rgba(9,12,20,0.72); border: 1px solid rgba(255,255,255,0.08);
    border-radius: 12px; padding: 12px 14px;
  }
  .tgt strong { display: block; font-size: 13.5px; color: #f8fafc; margin-bottom: 3px; }
  .tgt span { font-size: 11.5px; color: #94a3b8; }
</style>
</head>
<body>
  <div class="top">
    <div>
      <div class="kicker">Architecture &amp; Verified Performance Evidence</div>
      <div class="title">Built to Organize 100,000+ Photos Without Cloud Servers or Browser Lag</div>
    </div>
    <div class="sub">Chromium · Firefox Desktop &amp; Android · WebKit/Safari · Trusted Types Clean</div>
  </div>

  <div class="pipeline">
    <div class="stage s1">
      <span class="stage-num">01 · Local Index</span>
      <h3>IndexedDB Delta Sync</h3>
      <p>Per-account cache syncs timeline once, preserves EWgK9e sizes &amp; dHashes, and pulls only new delta pages.</p>
      <code>gptb_index_v1 · O(Δ) sync</code>
    </div>
    <div class="stage s2">
      <span class="stage-num">02 · Zero-Clone Engine</span>
      <h3>Single-Pass Fused Filters</h3>
      <p>Compiles dates, sizes, regexes, GPS antimeridian boxes &amp; quota flags into one tight predicate closure.</p>
      <code>50k items in &lt;20 ms · 0 clones</code>
    </div>
    <div class="stage s3">
      <span class="stage-num">03 · Deduplicator</span>
      <h3>Uint32 MIH Similarity</h3>
      <p>Zero-BigInt 64-bit dHash + pigeonhole band buckets with exact O(n²) parity &amp; automatic Keep-Best ranking.</p>
      <code>100% parity · O(1) peak RAM</code>
    </div>
    <div class="stage s4">
      <span class="stage-num">04 · Transport &amp; Safety</span>
      <h3>20× Multiplexed RPCs</h3>
      <p>Packs 20 RPCs/POST, batches 500-key album ordering, AIMD backoff, bisection, Canary &amp; checkpoints.</p>
      <code>500× fewer QD9nKf calls</code>
    </div>
  </div>

  <div class="bottom">
    <div class="card">
      <h4>Measured Gains vs Legacy Architecture</h4>
      <div class="bar-row"><span>50k Repeat Query</span><div class="track"><div class="fill" style="width:100%"></div></div><span class="val">1,875×</span></div>
      <div class="bar-row"><span>Album Ordering (1k)</span><div class="track"><div class="fill" style="width:84%"></div></div><span class="val">500×</span></div>
      <div class="bar-row"><span>10k UI Log Throughput</span><div class="track"><div class="fill" style="width:70%"></div></div><span class="val">198×</span></div>
      <div class="bar-row"><span>Metadata RPC Calls</span><div class="track"><div class="fill" style="width:46%"></div></div><span class="val">20×</span></div>
      <div class="bar-row"><span>10k MIH Clustering</span><div class="track"><div class="fill" style="width:38%"></div></div><span class="val">12.1×</span></div>
    </div>
    <div class="card">
      <h4>4 Shipped Cross-Platform Targets</h4>
      <div class="targets">
        <div class="tgt"><strong>Chromium MV3</strong><span>world: MAIN · Desktop + Kiwi/Quetta</span></div>
        <div class="tgt"><strong>Firefox XPI</strong><span>gecko + gecko_android ≥ 128</span></div>
        <div class="tgt"><strong>Universal .user.js</strong><span>Tampermonkey · Safari Userscripts</span></div>
        <div class="tgt"><strong>332B Bookmarklet</strong><span>Stock Mobile Chrome &amp; Safari</span></div>
      </div>
    </div>
  </div>
</body>
</html>`;

async function main() {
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
    const page1 = await browser.newPage({ viewport: { width: 1280, height: 420 }, deviceScaleFactor: 2 });
    await page1.setContent(BANNER_HTML, { waitUntil: 'load' });
    await page1.screenshot({ path: path.join(BRAND_DIR, 'banner.png') });
    await page1.close();

    const page2 = await browser.newPage({ viewport: { width: 1280, height: 680 }, deviceScaleFactor: 2 });
    await page2.setContent(POSTER_HTML, { waitUntil: 'load' });
    await page2.screenshot({ path: path.join(BRAND_DIR, 'poster.png') });
    await page2.close();
  } finally {
    await browser.close();
  }

  console.log('Rendered brand kit PNGs & SVGs into docs/assets/brand/');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
