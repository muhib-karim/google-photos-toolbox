import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const DOCS = path.join(ROOT, 'docs');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version || '3.0.0';
const REPO_URL = 'https://github.com/muhib-karim/google-photos-toolbox';
const PAGES_URL = 'https://muhib-karim.github.io/google-photos-toolbox';
const TARGETS = ['es2022', 'chrome111', 'firefox128', 'safari16'];

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii'), len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

const clampByte = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

function blendPixel(buf, idx, r, g, b, alpha) {
  if (alpha <= 0) return;
  const a = Math.min(1, alpha), inv = 1 - a;
  buf[idx] = clampByte(buf[idx] * inv + r * a);
  buf[idx + 1] = clampByte(buf[idx + 1] * inv + g * a);
  buf[idx + 2] = clampByte(buf[idx + 2] * inv + b * a);
  buf[idx + 3] = clampByte(Math.min(255, buf[idx + 3] + a * (255 - buf[idx + 3])));
}

function renderIconPng(size) {
  const rgba = Buffer.alloc(size * size * 4), half = size / 2, pad = size * 0.06, rad = size * 0.24;
  // Optical Obsidian brand mark: flat chromatic petals (matches docs/assets/brand/logo.svg).
  const petals = [
    [0.5, 0.29, 0.16, 0.18, 96, 165, 250], [0.71, 0.5, 0.18, 0.16, 52, 211, 153],
    [0.5, 0.71, 0.16, 0.18, 251, 191, 36], [0.29, 0.5, 0.18, 0.16, 251, 113, 133],
  ];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4, px = x + 0.5, py = y + 0.5, nx = px / size, ny = py / size;
      const qx = Math.abs(px - half) - (half - pad) + rad, qy = Math.abs(py - half) - (half - pad) + rad;
      const bgDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad;
      const bgCov = Math.max(0, Math.min(1, 0.5 - bgDist));
      if (bgCov <= 0) continue;

      blendPixel(rgba, idx, 17, 21, 32, bgCov);
      if (bgDist > -size * 0.045 && bgDist <= 0) blendPixel(rgba, idx, 255, 255, 255, 0.16 * bgCov);

      for (const [cx, cy, rx, ry, r, g, b] of petals) {
        const cov = Math.max(0, Math.min(1, 0.5 - (Math.hypot((nx - cx) / rx, (ny - cy) / ry) - 1) * size * 0.14));
        if (cov > 0) blendPixel(rgba, idx, r, g, b, cov * 0.95 * bgCov);
      }

      const dc = Math.hypot(nx - 0.5, ny - 0.5);
      const hole = Math.max(0, Math.min(1, 0.5 - (dc - 0.14) * size));
      if (hole > 0) blendPixel(rgba, idx, 12, 14, 20, hole * bgCov);
      const ring = Math.max(0, Math.min(1, 0.5 - (Math.abs(dc - 0.12) - 0.028) * size));
      if (ring > 0) blendPixel(rgba, idx, 245, 247, 251, ring * bgCov);
      const dot = Math.max(0, Math.min(1, 0.5 - (dc - 0.035) * size));
      if (dot > 0) blendPixel(rgba, idx, 37, 99, 235, dot * bgCov);
    }
  }

  const stride = size * 4, raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}

function walkFiles(dir, baseDir = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.includes('.tmp.')) continue;
    const fullPath = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(fullPath, baseDir));
    else if (e.isFile()) out.push({ rel: path.relative(baseDir, fullPath).split(path.sep).join('/'), fullPath });
  }
  return out;
}

const ensureDir = (d) => fs.mkdirSync(d, { recursive: true });
function writeFileAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
}

function createZipArchive(sourceDir, outFile) {
  const files = walkFiles(sourceDir), localParts = [], centralParts = [];
  let offset = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const file of files) {
    const raw = fs.readFileSync(file.fullPath), comp = zlib.deflateRawSync(raw, { level: 9 });
    const deflate = comp.length < raw.length, method = deflate ? 8 : 0, payload = deflate ? comp : raw;
    const sum = crc32(raw), nameBuf = Buffer.from(file.rel, 'utf8');

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(method, 8); lh.writeUInt16LE(dosDate, 12); lh.writeUInt32LE(sum, 14);
    lh.writeUInt32LE(payload.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, payload);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(0x0314, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(method, 10); ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(sum, 16); ch.writeUInt32LE(payload.length, 20); ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE((0o100644 << 16) >>> 0, 38); ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts), eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12); eocd.writeUInt32LE(offset, 16);
  writeFileAtomic(outFile, Buffer.concat([...localParts, centralDir, eocd]));
}

const minifyStylesPlugin = {
  name: 'minify-inline-css',
  setup(build) {
    build.onLoad({ filter: /src[\\/]ui[\\/]styles\.ts$/ }, async (args) => {
      const src = await fs.promises.readFile(args.path, 'utf8');
      const contents = src.replace(/(export const TOOLBOX_CSS\s*=\s*`)([\s\S]*?)(`;)/, (_m, head, css, tail) =>
        `${head}${css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').replace(/\s*([{}:;,>~])\s*/g, '$1').replace(/;}/g, '}').trim()}${tail}`
      );
      return { contents, loader: 'ts' };
    });
  },
};

async function bundleIife(entryPoint, outFile, banner = '') {
  const res = await esbuild.build({
    entryPoints: [entryPoint], bundle: true, minify: true, treeShaking: true, format: 'iife',
    platform: 'browser', target: TARGETS, legalComments: 'none', charset: 'utf8', write: false,
    plugins: [minifyStylesPlugin], define: { __GPTB_VERSION__: JSON.stringify(VERSION), __GPTB_DISABLE_WASM__: 'true' },
  });
  const code = res.outputFiles[0].text;
  writeFileAtomic(outFile, banner ? `${banner}\n${code}` : code);
  return code;
}

function measureArtifact(filePath) {
  const buf = fs.readFileSync(filePath);
  return { path: path.relative(ROOT, filePath).split(path.sep).join('/'), bytes: buf.length, gzipBytes: zlib.gzipSync(buf, { level: 9 }).length, sha256: createHash('sha256').update(buf).digest('hex') };
}

const buildUserscriptHeader = () => [
  '// ==UserScript==', '// @name         Google Photos Toolbox', `// @namespace    ${REPO_URL}`,
  `// @version      ${VERSION}`, `// @description  ${pkg.description}`, '// @author       Muhib Karim',
  '// @match        *://photos.google.com/*', '// @grant        GM_registerMenuCommand', '// @grant        unsafeWindow',
  '// @run-at       document-idle', '// @noframes', `// @homepageURL  ${PAGES_URL}/`, `// @supportURL   ${REPO_URL}/issues`,
  `// @downloadURL  ${REPO_URL}/releases/latest/download/google-photos-toolbox.user.js`,
  `// @updateURL    ${REPO_URL}/releases/latest/download/google-photos-toolbox.user.js`,
  '// @license      MIT', '// ==/UserScript==',
].join('\n');

async function buildExtensionTarget({ id, srcDir, outDir, archivePath, footerLeft, subtitle = '100% client-side bulk organizer', stale = [], runTag }) {
  const stage = path.join(DIST, `.tmp-stage-${id}-${runTag}`);
  const popupSrc = path.join(ROOT, 'src/platforms/extension-chromium');
  try {
    ensureDir(stage);
    const manifest = JSON.parse(fs.readFileSync(path.join(srcDir, 'manifest.json'), 'utf8'));
    manifest.version = VERSION;
    writeFileAtomic(path.join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    const html = fs.readFileSync(path.join(popupSrc, 'popup.html'), 'utf8')
      .replace('{{SUBTITLE}}', subtitle).replace('{{FOOTER_LEFT}}', footerLeft).replace('{{FOOTER_RIGHT}}', `v${VERSION}`);
    writeFileAtomic(path.join(stage, 'popup.html'), html);
    writeFileAtomic(path.join(stage, 'popup.js'), fs.readFileSync(path.join(popupSrc, 'popup.js')));
    for (const sz of [16, 32, 48, 128]) writeFileAtomic(path.join(stage, 'icons', `icon${sz}.png`), renderIconPng(sz));
    await bundleIife(path.join(ROOT, 'src/platforms/entry-extension.ts'), path.join(stage, 'content-main.js'));
    createZipArchive(stage, archivePath);
    ensureDir(outDir);
    for (const s of stale) fs.rmSync(path.join(outDir, s), { force: true });
    for (const f of walkFiles(stage)) writeFileAtomic(path.join(outDir, f.rel), fs.readFileSync(f.fullPath));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function main() {
  const startedAt = Date.now(), runTag = `${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  ensureDir(DIST); ensureDir(DOCS);

  const userscriptPath = path.join(DIST, 'google-photos-toolbox.user.js');
  await bundleIife(path.join(ROOT, 'src/platforms/entry-userscript.ts'), userscriptPath, buildUserscriptHeader());

  const chromiumDir = path.join(DIST, 'extension-chromium'), chromiumZipPath = path.join(DIST, 'google-photos-toolbox-chromium-mv3.zip');
  await buildExtensionTarget({ id: 'chromium', srcDir: path.join(ROOT, 'src/platforms/extension-chromium'), outDir: chromiumDir, archivePath: chromiumZipPath, footerLeft: 'Chromium MV3', runTag });

  const firefoxDir = path.join(DIST, 'extension-firefox'), firefoxXpiPath = path.join(DIST, 'google-photos-toolbox-firefox.xpi');
  await buildExtensionTarget({ id: 'firefox', srcDir: path.join(ROOT, 'src/platforms/extension-firefox'), outDir: firefoxDir, archivePath: firefoxXpiPath, footerLeft: 'Firefox WebExtension', subtitle: 'Firefox Desktop &amp; Android', stale: ['bridge.js', 'page-bundle.js'], runTag });

  const bookmarkletJsPath = path.join(DIST, 'bookmarklet.js');
  const bookmarkletCode = await bundleIife(path.join(ROOT, 'src/platforms/entry-bookmarklet.ts'), bookmarkletJsPath);
  writeFileAtomic(path.join(DOCS, 'bookmarklet.js'), fs.readFileSync(bookmarkletJsPath));

  const bookmarkletInlinePath = path.join(DIST, 'bookmarklet-inline.txt');
  writeFileAtomic(bookmarkletInlinePath, `javascript:${encodeURIComponent(bookmarkletCode.trim())}`);

  const bookmarkletLoader = `javascript:(()=>{if(window.gptb)return dispatchEvent(new CustomEvent('gptb:toggle'));const u='${PAGES_URL}/bookmarklet.js',s=document.createElement('script'),n=[...document.scripts].find(x=>x.nonce)?.nonce;if(n)s.nonce=n;try{s.src=(window.__gptbTT||(window.__gptbTT=trustedTypes.createPolicy('gptb_l',{createScriptURL:x=>x}))).createScriptURL(u)}catch{s.src=u}document.head.appendChild(s)})();`;
  const bookmarkletLoaderPath = path.join(DIST, 'bookmarklet-loader.txt'), bookmarkletTxtPath = path.join(DIST, 'bookmarklet.txt');
  writeFileAtomic(bookmarkletLoaderPath, bookmarkletLoader);
  writeFileAtomic(bookmarkletTxtPath, bookmarkletLoader);

  const demoBundlePath = path.join(DOCS, 'demo-bundle.js');
  await bundleIife(path.join(ROOT, 'src/platforms/entry-demo.ts'), demoBundlePath);

  const tracked = [userscriptPath, path.join(chromiumDir, 'content-main.js'), chromiumZipPath, path.join(firefoxDir, 'content-main.js'), firefoxXpiPath, bookmarkletJsPath, bookmarkletTxtPath, bookmarkletLoaderPath, bookmarkletInlinePath, demoBundlePath];
  const artifacts = tracked.map(measureArtifact);
  const manifest = { name: pkg.name, version: VERSION, builtAt: new Date().toISOString(), durationMs: Date.now() - startedAt, artifacts };
  writeFileAtomic(path.join(DIST, 'build-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const releaseFiles = [userscriptPath, chromiumZipPath, firefoxXpiPath, bookmarkletLoaderPath, bookmarkletInlinePath];
  writeFileAtomic(path.join(DIST, 'SHA256SUMS.txt'), releaseFiles.map((f) => `${measureArtifact(f).sha256}  ${path.basename(f)}`).join('\n') + '\n');

  const fmtKb = (b) => `${(b / 1024).toFixed(2)} KB`;
  console.log(`\nGoogle Photos Toolbox v${VERSION} — built in ${manifest.durationMs}ms\n`);
  console.log(`${'Artifact'.padEnd(48)} ${'Raw'.padStart(11)} ${'Gzip'.padStart(11)}  SHA-256 (prefix)\n${'-'.repeat(92)}`);
  for (const a of artifacts) console.log(`${a.path.padEnd(48)} ${fmtKb(a.bytes).padStart(11)} ${fmtKb(a.gzipBytes).padStart(11)}  ${a.sha256.slice(0, 16)}`);
  console.log('');
}

main().catch((err) => { console.error('[build] Failed:', err); process.exit(1); });
