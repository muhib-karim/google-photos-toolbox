import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const DOCS = path.join(ROOT, 'docs');

const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/**
 * Minimal ZIP parser validating local headers, central directory, and inflating entries.
 */
function parseZipEntries(buf: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // Find End of Central Directory signature (0x06054b50)
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  expect(eocdOffset).toBeGreaterThanOrEqual(0);

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder();
  const entries = new Map<string, ZipEntry>();

  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    expect(view.getUint32(pos, true)).toBe(0x02014b50);
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);

    const name = decoder.decode(buf.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    // Validate local file header
    expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compSize);

    let data: Uint8Array;
    if (method === 0) {
      data = rawSlice;
    } else if (method === 8) {
      data = new Uint8Array(zlib.inflateRawSync(rawSlice));
    } else {
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    }
    expect(data.length).toBe(uncompSize);
    entries.set(name, { name, data });
  }

  return entries;
}

function assertValidPng(filePath: string): void {
  expect(fs.existsSync(filePath), `Missing icon ${filePath}`).toBe(true);
  const bytes = fs.readFileSync(filePath);
  expect(bytes.length).toBeGreaterThan(32);
  for (let i = 0; i < PNG_MAGIC.length; i++) {
    expect(bytes[i]).toBe(PNG_MAGIC[i]);
  }
}

describe('multi-platform build outputs', () => {
  beforeAll(() => {
    execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], {
      cwd: ROOT,
      stdio: 'pipe',
    });
  }, 30_000);

  it('produces a valid, lightweight Universal Userscript under 95 KB gzipped', () => {
    const filePath = path.join(DIST, 'google-photos-toolbox.user.js');
    expect(fs.existsSync(filePath)).toBe(true);

    const raw = fs.readFileSync(filePath);
    const text = raw.toString('utf8');

    const headerStart = text.indexOf('// ==UserScript==');
    const headerEnd = text.indexOf('// ==/UserScript==');
    expect(headerStart).toBe(0);
    expect(headerEnd).toBeGreaterThan(headerStart);

    const header = text.slice(headerStart, headerEnd);
    expect(header).toContain('@name         Google Photos Toolbox');
    expect(header).toContain('@match        *://photos.google.com/*');
    expect(header).toContain('@grant        GM_registerMenuCommand');
    expect(header).toContain('@grant        unsafeWindow');
    expect(header).toContain('@run-at       document-idle');
    expect(header).toContain('@noframes');
    expect(header).toContain('@license      MIT');

    const body = text.slice(headerEnd + '// ==/UserScript=='.length).trim();
    expect(body.length).toBeGreaterThan(200);

    const gzipBytes = zlib.gzipSync(raw, { level: 9 }).length;
    expect(gzipBytes).toBeLessThan(95 * 1024);
  });

  it('produces a valid Chromium MV3 extension with MAIN world content script and crisp icons', () => {
    const extDir = path.join(DIST, 'extension-chromium');
    const manifestPath = path.join(extDir, 'manifest.json');
    expect(fs.existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe('Google Photos Toolbox');
    expect(manifest.permissions).toContain('activeTab');
    expect(manifest.permissions).toContain('scripting');
    expect(manifest.host_permissions).toContain('https://photos.google.com/*');

    expect(Array.isArray(manifest.content_scripts)).toBe(true);
    expect(manifest.content_scripts[0].world).toBe('MAIN');
    expect(manifest.content_scripts[0].run_at).toBe('document_idle');
    expect(manifest.content_scripts[0].matches).toContain('https://photos.google.com/*');

    for (const jsFile of manifest.content_scripts[0].js as string[]) {
      const full = path.join(extDir, jsFile);
      expect(fs.existsSync(full)).toBe(true);
      expect(fs.statSync(full).size).toBeGreaterThan(200);
    }

    expect(fs.existsSync(path.join(extDir, manifest.action.default_popup))).toBe(true);
    expect(fs.existsSync(path.join(extDir, 'popup.js'))).toBe(true);

    for (const iconRel of Object.values(manifest.icons as Record<string, string>)) {
      assertValidPng(path.join(extDir, iconRel));
    }

    const zipPath = path.join(DIST, 'google-photos-toolbox-chromium-mv3.zip');
    expect(fs.existsSync(zipPath)).toBe(true);
    const entries = parseZipEntries(fs.readFileSync(zipPath));
    expect(entries.has('manifest.json')).toBe(true);
    expect(entries.has('content-main.js')).toBe(true);
    expect(entries.has('popup.html')).toBe(true);
    expect(entries.has('popup.js')).toBe(true);
    expect(entries.has('icons/icon128.png')).toBe(true);

    const archivedManifest = JSON.parse(new TextDecoder().decode(entries.get('manifest.json')!.data));
    expect(archivedManifest.manifest_version).toBe(3);
  });

  it('produces a valid Firefox Desktop + Android WebExtension XPI with gecko_android settings', () => {
    const extDir = path.join(DIST, 'extension-firefox');
    const manifestPath = path.join(extDir, 'manifest.json');
    expect(fs.existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.browser_specific_settings?.gecko?.id).toBe(
      'google-photos-toolbox@muhib-karim.dev',
    );
    expect(manifest.browser_specific_settings?.gecko?.strict_min_version).toBe('128.0');
    expect(manifest.browser_specific_settings?.gecko_android?.strict_min_version).toBe('128.0');

    expect(manifest.permissions).toContain('activeTab');
    expect(manifest.permissions).toContain('scripting');
    expect(manifest.content_scripts[0].world).toBe('MAIN');
    expect(manifest.content_scripts[0].js).toContain('content-main.js');
    expect(manifest.web_accessible_resources).toBeUndefined();

    for (const rel of ['content-main.js', 'popup.html', 'popup.js']) {
      const full = path.join(extDir, rel);
      expect(fs.existsSync(full)).toBe(true);
      expect(fs.statSync(full).size).toBeGreaterThan(100);
    }

    for (const iconRel of Object.values(manifest.icons as Record<string, string>)) {
      assertValidPng(path.join(extDir, iconRel));
    }

    const xpiPath = path.join(DIST, 'google-photos-toolbox-firefox.xpi');
    expect(fs.existsSync(xpiPath)).toBe(true);
    const entries = parseZipEntries(fs.readFileSync(xpiPath));
    expect(entries.has('manifest.json')).toBe(true);
    expect(entries.has('content-main.js')).toBe(true);
    expect(entries.has('bridge.js')).toBe(false);
    expect(entries.has('page-bundle.js')).toBe(false);
    expect(entries.has('popup.html')).toBe(true);
    expect(entries.has('icons/icon48.png')).toBe(true);
  });

  it('produces valid compact and inline bookmarklet bundles', () => {
    const loaderPath = path.join(DIST, 'bookmarklet-loader.txt');
    const inlinePath = path.join(DIST, 'bookmarklet-inline.txt');
    const jsPath = path.join(DIST, 'bookmarklet.js');

    expect(fs.existsSync(loaderPath)).toBe(true);
    expect(fs.existsSync(inlinePath)).toBe(true);
    expect(fs.existsSync(jsPath)).toBe(true);

    const loader = fs.readFileSync(loaderPath, 'utf8').trim();
    expect(loader.startsWith('javascript:')).toBe(true);
    expect(loader.length).toBeLessThan(1000);
    expect(loader.length).toBeLessThan(500);
    expect(loader).toContain('.nonce');
    expect(loader).toContain('trustedTypes');

    const inline = fs.readFileSync(inlinePath, 'utf8').trim();
    expect(inline.startsWith('javascript:')).toBe(true);
    expect(decodeURIComponent(inline.slice('javascript:'.length)).length).toBeGreaterThan(200);
  });

  it('produces GitHub Pages showcase assets and verified SHA-256 build manifest', () => {
    expect(fs.existsSync(path.join(DOCS, 'index.html'))).toBe(true);
    expect(fs.existsSync(path.join(DOCS, 'demo-bundle.js'))).toBe(true);
    expect(fs.existsSync(path.join(DOCS, 'bookmarklet.js'))).toBe(true);
    expect(fs.statSync(path.join(DOCS, 'demo-bundle.js')).size).toBeGreaterThan(1000);

    const manifestPath = path.join(DIST, 'build-manifest.json');
    expect(fs.existsSync(manifestPath)).toBe(true);
    const buildManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(Array.isArray(buildManifest.artifacts)).toBe(true);
    expect(buildManifest.artifacts.length).toBeGreaterThanOrEqual(8);

    for (const art of buildManifest.artifacts as Array<{
      path: string;
      bytes: number;
      gzipBytes: number;
      sha256: string;
    }>) {
      const fullPath = path.join(ROOT, art.path);
      expect(fs.existsSync(fullPath)).toBe(true);
      const buf = fs.readFileSync(fullPath);
      expect(buf.length).toBe(art.bytes);
      const actualSha = createHash('sha256').update(buf).digest('hex');
      expect(actualSha).toBe(art.sha256);
    }

    const sumsPath = path.join(DIST, 'SHA256SUMS.txt');
    expect(fs.existsSync(sumsPath)).toBe(true);
    expect(fs.readFileSync(sumsPath, 'utf8')).toContain('google-photos-toolbox.user.js');
  });
});
