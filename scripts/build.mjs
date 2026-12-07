import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const DOCS = path.join(ROOT, 'docs');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version || '1.0.0';
const REPO_URL = 'https://github.com/muhib-karim/google-photos-toolbox';
const PAGES_URL = 'https://muhib-karim.github.io/google-photos-toolbox';

const TARGETS = ['es2022', 'chrome111', 'firefox128', 'safari16'];

// ---------------------------------------------------------------------------
// CRC32 (shared by PNG encoder and ZIP archiver)
// ---------------------------------------------------------------------------

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// Zero-dependency crisp PNG icon generator (RGBA, 8-bit)
// ---------------------------------------------------------------------------

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function blendPixel(buf, idx, r, g, b, alpha) {
  if (alpha <= 0) return;
  const a = Math.min(1, alpha);
  const inv = 1 - a;
  buf[idx] = clampByte(buf[idx] * inv + r * a);
  buf[idx + 1] = clampByte(buf[idx + 1] * inv + g * a);
  buf[idx + 2] = clampByte(buf[idx + 2] * inv + b * a);
  buf[idx + 3] = clampByte(Math.min(255, buf[idx + 3] + a * (255 - buf[idx + 3])));
}

function roundedRectSignedDistance(px, py, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(px - cx) - halfW + radius;
  const qy = Math.abs(py - cy) - halfH + radius;
  const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return out + inside - radius;
}

function renderIconPng(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const half = size / 2;
  const pad = size * 0.06;
  const radius = size * 0.24;

  // 4 Google Photos-inspired vibrant quadrant petals around a crisp center lens
  const petals = [
    { cx: 0.5, cy: 0.29, rx: 0.16, ry: 0.18, color: [59, 130, 246] }, // top: blue
    { cx: 0.71, cy: 0.5, rx: 0.18, ry: 0.16, color: [16, 185, 129] }, // right: emerald
    { cx: 0.5, cy: 0.71, rx: 0.16, ry: 0.18, color: [245, 158, 11] }, // bottom: amber
    { cx: 0.29, cy: 0.5, rx: 0.18, ry: 0.16, color: [244, 63, 94] }, // left: rose
  ];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const px = x + 0.5;
      const py = y + 0.5;
      const nx = px / size;
      const ny = py / size;

      const bgDist = roundedRectSignedDistance(px, py, half, half, half - pad, half - pad, radius);
      const bgCov = Math.max(0, Math.min(1, 0.5 - bgDist));
      if (bgCov <= 0) continue;

      // Subtle diagonal slate gradient background
      const t = (nx + ny) * 0.5;
      const bgR = 13 + t * 18;
      const bgG = 19 + t * 22;
      const bgB = 34 + t * 30;
      blendPixel(rgba, idx, bgR, bgG, bgB, bgCov);

      // Subtle inner border sheen
      if (bgDist > -size * 0.045 && bgDist <= 0) {
        blendPixel(rgba, idx, 148, 163, 184, 0.22 * bgCov);
      }

      // 4 color petals
      for (const p of petals) {
        const dx = (nx - p.cx) / p.rx;
        const dy = (ny - p.cy) / p.ry;
        const d = Math.hypot(dx, dy) - 1;
        const cov = Math.max(0, Math.min(1, 0.5 - d * size * 0.14));
        if (cov > 0) {
          blendPixel(rgba, idx, p.color[0], p.color[1], p.color[2], cov * 0.95 * bgCov);
        }
      }

      // Crisp center dark cutout + white aperture ring
      const distCenter = Math.hypot(nx - 0.5, ny - 0.5);
      const holeCov = Math.max(0, Math.min(1, 0.5 - (distCenter - 0.14) * size));
      if (holeCov > 0) {
        blendPixel(rgba, idx, 15, 23, 42, holeCov * bgCov);
      }
      const ringDist = Math.abs(distCenter - 0.12) - 0.028;
      const ringCov = Math.max(0, Math.min(1, 0.5 - ringDist * size));
      if (ringCov > 0) {
        blendPixel(rgba, idx, 248, 250, 252, ringCov * bgCov);
      }
    }
  }

  // Raw PNG scanlines with filter byte 0 (None)
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Zero-dependency deterministic ZIP / XPI writer
// ---------------------------------------------------------------------------

function walkFiles(dir, baseDir = dir) {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.includes('.tmp.')) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, baseDir));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, fullPath).split(path.sep).join('/');
      results.push({ rel, fullPath });
    }
  }
  return results;
}

function createZipArchive(sourceDir, outFile) {
  const files = walkFiles(sourceDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  // Deterministic DOS timestamp (2026-01-01 00:00:00) for reproducible builds
  const dosTime = 0x0000;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const file of files) {
    const raw = fs.readFileSync(file.fullPath);
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? compressed : raw;
    const checksum = crc32(raw);
    const nameBuf = Buffer.from(file.rel, 'utf8');

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4); // version made by: Unix 2.0
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file rw-r--r--
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const archive = Buffer.concat([...localParts, centralDir, eocd]);
  writeFileAtomic(outFile, archive);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeFileAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, filePath);
}

function copyFileAtomic(srcPath, destPath) {
  writeFileAtomic(destPath, fs.readFileSync(srcPath));
}

function writeIcons(targetIconsDir) {
  ensureDir(targetIconsDir);
  for (const size of [16, 32, 48, 128]) {
    writeFileAtomic(path.join(targetIconsDir, `icon${size}.png`), renderIconPng(size));
  }
}

function copyManifestWithVersion(srcPath, destPath) {
  const manifest = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
  manifest.version = VERSION;
  writeFileAtomic(destPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

function copyExtensionPopup(destDir, footerLeft, subtitle = '100% client-side bulk organizer') {
  const popupSrc = path.join(ROOT, 'src/platforms/extension-chromium');
  const html = fs
    .readFileSync(path.join(popupSrc, 'popup.html'), 'utf8')
    .replace('{{SUBTITLE}}', subtitle)
    .replace('{{FOOTER_LEFT}}', footerLeft)
    .replace('{{FOOTER_RIGHT}}', `v${VERSION}`);
  writeFileAtomic(path.join(destDir, 'popup.html'), html);
  copyFileAtomic(path.join(popupSrc, 'popup.js'), path.join(destDir, 'popup.js'));
}

async function bundleIife(entryPoint, outFile, banner = '') {
  const minifyStylesPlugin = {
    name: 'minify-inline-css',
    setup(build) {
      build.onLoad({ filter: /src[\\/]ui[\\/]styles\.ts$/ }, async (args) => {
        const src = await fs.promises.readFile(args.path, 'utf8');
        const minified = src.replace(
          /(export const TOOLBOX_CSS\s*=\s*`)([\s\S]*?)(`;)/,
          (_m, head, css, tail) => {
            const compact = css
              .replace(/\/\*[\s\S]*?\*\//g, '')
              .replace(/\s+/g, ' ')
              .replace(/\s*([{}:;,>~])\s*/g, '$1')
              .replace(/;}/g, '}')
              .trim();
            return `${head}${compact}${tail}`;
          },
        );
        return { contents: minified, loader: 'ts' };
      });
    },
  };

  const result = await esbuild.build({
    entryPoints: [entryPoint],
    bundle: true,
    minify: true,
    treeShaking: true,
    format: 'iife',
    platform: 'browser',
    target: TARGETS,
    legalComments: 'none',
    charset: 'utf8',
    write: false,
    plugins: [minifyStylesPlugin],
    define: {
      __GPTB_VERSION__: JSON.stringify(VERSION),
    },
  });

  const code = result.outputFiles[0].text;
  const full = banner ? `${banner}\n${code}` : code;
  writeFileAtomic(outFile, full);
  return code;
}

function measureArtifact(filePath) {
  const buf = fs.readFileSync(filePath);
  const gzipBytes = zlib.gzipSync(buf, { level: 9 }).length;
  const sha256 = createHash('sha256').update(buf).digest('hex');
  return {
    path: path.relative(ROOT, filePath).split(path.sep).join('/'),
    bytes: buf.length,
    gzipBytes,
    sha256,
  };
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

function buildUserscriptHeader() {
  return [
    '// ==UserScript==',
    '// @name         Google Photos Toolbox',
    `// @namespace    ${REPO_URL}`,
    `// @version      ${VERSION}`,
    `// @description  ${pkg.description}`,
    '// @author       Muhib Karim',
    '// @match        *://photos.google.com/*',
    '// @grant        GM_registerMenuCommand',
    '// @grant        unsafeWindow',
    '// @run-at       document-idle',
    '// @noframes',
    `// @homepageURL  ${PAGES_URL}/`,
    `// @supportURL   ${REPO_URL}/issues`,
    `// @downloadURL  ${REPO_URL}/releases/latest/download/google-photos-toolbox.user.js`,
    `// @updateURL    ${REPO_URL}/releases/latest/download/google-photos-toolbox.user.js`,
    '// @license      MIT',
    '// ==/UserScript==',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Main Build Pipeline
// ---------------------------------------------------------------------------

function removeStaleFiles(dir, staleNames) {
  for (const name of staleNames) {
    fs.rmSync(path.join(dir, name), { force: true });
  }
}

function mirrorStagingToDir(stageDir, targetDir, staleNames = []) {
  ensureDir(targetDir);
  removeStaleFiles(targetDir, staleNames);
  for (const file of walkFiles(stageDir)) {
    copyFileAtomic(file.fullPath, path.join(targetDir, file.rel));
  }
}

async function main() {
  const startedAt = Date.now();
  ensureDir(DIST);
  ensureDir(DOCS);
  const runTag = `${process.pid}.${Math.random().toString(36).slice(2, 8)}`;

  // 1. Universal Userscript
  const userscriptPath = path.join(DIST, 'google-photos-toolbox.user.js');
  await bundleIife(
    path.join(ROOT, 'src/platforms/entry-userscript.ts'),
    userscriptPath,
    buildUserscriptHeader(),
  );

  // 2. Chromium MV3 Extension (Desktop Chrome/Edge/Brave/Arc/Vivaldi + Android Kiwi/Quetta/Lemur/Mises)
  const chromiumDir = path.join(DIST, 'extension-chromium');
  const chromiumStage = path.join(DIST, `.tmp-stage-chromium-${runTag}`);
  const chromiumSrc = path.join(ROOT, 'src/platforms/extension-chromium');
  const chromiumZipPath = path.join(DIST, 'google-photos-toolbox-chromium-mv3.zip');
  try {
    ensureDir(chromiumStage);
    copyManifestWithVersion(
      path.join(chromiumSrc, 'manifest.json'),
      path.join(chromiumStage, 'manifest.json'),
    );
    copyExtensionPopup(chromiumStage, 'Chromium MV3');
    writeIcons(path.join(chromiumStage, 'icons'));
    await bundleIife(
      path.join(ROOT, 'src/platforms/entry-extension.ts'),
      path.join(chromiumStage, 'content-main.js'),
    );
    createZipArchive(chromiumStage, chromiumZipPath);
    mirrorStagingToDir(chromiumStage, chromiumDir);
  } finally {
    fs.rmSync(chromiumStage, { recursive: true, force: true });
  }

  // 3. Firefox Desktop + Firefox for Android WebExtension (native MV3 world: "MAIN" on Firefox >= 128)
  const firefoxDir = path.join(DIST, 'extension-firefox');
  const firefoxStage = path.join(DIST, `.tmp-stage-firefox-${runTag}`);
  const firefoxSrc = path.join(ROOT, 'src/platforms/extension-firefox');
  const firefoxXpiPath = path.join(DIST, 'google-photos-toolbox-firefox.xpi');
  try {
    ensureDir(firefoxStage);
    copyManifestWithVersion(
      path.join(firefoxSrc, 'manifest.json'),
      path.join(firefoxStage, 'manifest.json'),
    );
    copyExtensionPopup(firefoxStage, 'Firefox WebExtension', 'Firefox Desktop &amp; Android');
    writeIcons(path.join(firefoxStage, 'icons'));
    await bundleIife(
      path.join(ROOT, 'src/platforms/entry-extension.ts'),
      path.join(firefoxStage, 'content-main.js'),
    );
    createZipArchive(firefoxStage, firefoxXpiPath);
    mirrorStagingToDir(firefoxStage, firefoxDir, ['bridge.js', 'page-bundle.js']);
  } finally {
    fs.rmSync(firefoxStage, { recursive: true, force: true });
  }

  // 4. Bookmarklet (stock Mobile Chrome & Mobile Safari)
  const bookmarkletJsPath = path.join(DIST, 'bookmarklet.js');
  const bookmarkletCode = await bundleIife(
    path.join(ROOT, 'src/platforms/entry-bookmarklet.ts'),
    bookmarkletJsPath,
  );
  // Mirror hosted bookmarklet bundle into docs/ for GitHub Pages loader
  copyFileAtomic(bookmarkletJsPath, path.join(DOCS, 'bookmarklet.js'));

  const bookmarkletInline = `javascript:${encodeURIComponent(bookmarkletCode.trim())}`;
  const bookmarkletInlinePath = path.join(DIST, 'bookmarklet-inline.txt');
  writeFileAtomic(bookmarkletInlinePath, bookmarkletInline);

  // Nonce + Trusted Types aware 1-tap loader (passes live photos.google.com strict-dynamic + TT CSP)
  const bookmarkletLoader =
    `javascript:(()=>{if(window.gptb)return dispatchEvent(new CustomEvent('gptb:toggle'));` +
    `const u='${PAGES_URL}/bookmarklet.js',s=document.createElement('script'),` +
    `n=[...document.scripts].find(x=>x.nonce)?.nonce;if(n)s.nonce=n;` +
    `try{s.src=(window.__gptbTT||(window.__gptbTT=trustedTypes.createPolicy('gptb_l',{createScriptURL:x=>x}))).createScriptURL(u)}catch{s.src=u}` +
    `document.head.appendChild(s)})();`;
  const bookmarkletLoaderPath = path.join(DIST, 'bookmarklet-loader.txt');
  const bookmarkletTxtPath = path.join(DIST, 'bookmarklet.txt');
  writeFileAtomic(bookmarkletLoaderPath, bookmarkletLoader);
  writeFileAtomic(bookmarkletTxtPath, bookmarkletLoader);

  // 5. Interactive Showcase Demo Bundle for GitHub Pages
  const demoBundlePath = path.join(DOCS, 'demo-bundle.js');
  await bundleIife(path.join(ROOT, 'src/platforms/entry-demo.ts'), demoBundlePath);

  // Measure all artifacts and emit manifest + SHA256SUMS
  const trackedPaths = [
    userscriptPath,
    path.join(chromiumDir, 'content-main.js'),
    chromiumZipPath,
    path.join(firefoxDir, 'content-main.js'),
    firefoxXpiPath,
    bookmarkletJsPath,
    bookmarkletTxtPath,
    bookmarkletLoaderPath,
    bookmarkletInlinePath,
    demoBundlePath,
  ];

  const artifacts = trackedPaths.map(measureArtifact);
  const manifest = {
    name: pkg.name,
    version: VERSION,
    builtAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    artifacts,
  };

  writeFileAtomic(
    path.join(DIST, 'build-manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );

  const releaseFiles = [
    userscriptPath,
    chromiumZipPath,
    firefoxXpiPath,
    bookmarkletLoaderPath,
    bookmarkletInlinePath,
  ];
  const sumsText =
    releaseFiles
      .map((f) => {
        const info = measureArtifact(f);
        return `${info.sha256}  ${path.basename(f)}`;
      })
      .join('\n') + '\n';
  writeFileAtomic(path.join(DIST, 'SHA256SUMS.txt'), sumsText);

  // Clean summary table
  console.log(`\nGoogle Photos Toolbox v${VERSION} — built in ${manifest.durationMs}ms\n`);
  console.log(
    `${'Artifact'.padEnd(48)} ${'Raw'.padStart(11)} ${'Gzip'.padStart(11)}  SHA-256 (prefix)`,
  );
  console.log('-'.repeat(92));
  for (const a of artifacts) {
    console.log(
      `${a.path.padEnd(48)} ${formatKb(a.bytes).padStart(11)} ${formatKb(a.gzipBytes).padStart(11)}  ${a.sha256.slice(0, 16)}`,
    );
  }
  console.log('');
}

main().catch((err) => {
  console.error('[build] Failed:', err);
  process.exit(1);
});
