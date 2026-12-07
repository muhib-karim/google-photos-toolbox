import { execFileSync } from 'node:child_process';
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

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ZIP_LOCAL_MAGIC = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
const REQUIRED_ICON_SIZES = [16, 32, 48, 128] as const;
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024;
const CWS_DESCRIPTION_MAX_CHARS = 132;
const EXPECTED_HOST_PERMISSIONS = ['https://photos.google.com/*'];

interface ExtensionManifestBase {
  manifest_version: number;
  name: string;
  short_name?: string;
  version: string;
  description: string;
  homepage_url?: string;
  minimum_chrome_version?: string;
  offline_enabled?: boolean;
  icons: Record<string, string>;
  action: {
    default_title: string;
    default_popup: string;
    default_icon: Record<string, string>;
  };
  permissions: string[];
  host_permissions: string[];
  content_scripts: Array<{
    matches: string[];
    js: string[];
    world?: string;
    run_at?: string;
    all_frames?: boolean;
  }>;
  web_accessible_resources?: Array<{
    resources: string[];
    matches: string[];
  }>;
  browser_specific_settings?: {
    gecko?: {
      id?: string;
      strict_min_version?: string;
    };
    gecko_android?: {
      strict_min_version?: string;
    };
  };
  background?: unknown;
  externally_connectable?: unknown;
  content_security_policy?: unknown;
}

interface PngMetadata {
  width: number;
  height: number;
}

function parsePngMetadata(buf: Uint8Array, label: string): PngMetadata {
  expect(buf.length, `${label}: PNG too small`).toBeGreaterThanOrEqual(33);
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    expect(buf[i], `${label}: PNG magic byte ${i}`).toBe(PNG_SIGNATURE[i]);
  }
  const chunkType = Buffer.from(buf.subarray(12, 16)).toString('ascii');
  expect(chunkType, `${label}: first PNG chunk must be IHDR`).toBe('IHDR');

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const ihdrLen = view.getUint32(8, false);
  expect(ihdrLen, `${label}: IHDR chunk length must be 13`).toBe(13);

  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return { width, height };
}

function parseZipEntries(buf: Uint8Array): Map<string, Uint8Array> {
  expect(buf.length).toBeGreaterThanOrEqual(22);
  for (let i = 0; i < ZIP_LOCAL_MAGIC.length; i++) {
    expect(buf[i], `ZIP magic byte ${i}`).toBe(ZIP_LOCAL_MAGIC[i]);
  }

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  expect(eocdOffset, 'ZIP EOCD header missing').toBeGreaterThanOrEqual(0);

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder();
  const entries = new Map<string, Uint8Array>();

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

    expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compSize);

    const data =
      method === 0
        ? rawSlice
        : method === 8
          ? new Uint8Array(zlib.inflateRawSync(rawSlice))
          : (() => {
              throw new Error(`Unsupported ZIP method: ${method}`);
            })();

    expect(data.length).toBe(uncompSize);
    entries.set(name, data);
  }

  return entries;
}

function assertZeroRemoteCodeAndDomSecurity(source: string, label: string): void {
  expect(source, `${label}: forbidden eval(`).not.toMatch(/\beval\s*\(/);
  expect(source, `${label}: forbidden new Function(`).not.toMatch(/\bnew\s+Function\s*\(/);
  expect(source, `${label}: forbidden innerHTML`).not.toContain('innerHTML');
  expect(source, `${label}: forbidden outerHTML`).not.toContain('outerHTML');
  expect(source, `${label}: forbidden insertAdjacentHTML`).not.toContain('insertAdjacentHTML');
  expect(source, `${label}: forbidden document.write(`).not.toMatch(/\bdocument\.write\s*\(/);
  expect(source, `${label}: forbidden trustedTypes defaultPolicy clobber`).not.toMatch(
    /trustedTypes\s*\.\s*createPolicy\s*\(\s*['"]default['"]/,
  );
  expect(source, `${label}: forbidden external <script src=...> remote loading`).not.toMatch(
    /<script\b[^>]*\bsrc\s*=\s*['"]?(?:https?:)?\/\//i,
  );
  expect(source, `${label}: forbidden bookmarklet remote loader URL`).not.toContain(
    'github.io/google-photos-toolbox/bookmarklet.js',
  );
}

describe('Chrome Web Store & Firefox AMO policy compliance suite', () => {
  beforeAll(() => {
    execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], {
      cwd: ROOT,
      stdio: 'pipe',
    });
  }, 30_000);

  describe('Chromium Manifest V3 schema & least-privilege policy', () => {
    it('enforces MV3 schema, 132-char description cap, minimal permissions, and MAIN world scope', () => {
      const extDir = path.join(DIST, 'extension-chromium');
      const manifestPath = path.join(extDir, 'manifest.json');
      expect(fs.existsSync(manifestPath)).toBe(true);

      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ExtensionManifestBase;

      expect(manifest.manifest_version).toBe(3);
      expect(manifest.name).toBe('Google Photos Toolbox');
      expect(manifest.description.length).toBeGreaterThan(20);
      expect(manifest.description.length).toBeLessThanOrEqual(CWS_DESCRIPTION_MAX_CHARS);
      expect(manifest.homepage_url).toMatch(/^https:\/\//);
      expect(manifest.homepage_url).toBe('https://muhib-karim.github.io/google-photos-toolbox/');
      expect(manifest.minimum_chrome_version).toBe('111');
      expect(manifest.offline_enabled).toBe(false);

      // Strictly minimal permissions: subset of ['activeTab', 'scripting']
      const allowedPermissions = new Set(['activeTab', 'scripting']);
      expect(Array.isArray(manifest.permissions)).toBe(true);
      expect(manifest.permissions.length).toBeGreaterThan(0);
      for (const perm of manifest.permissions) {
        expect(allowedPermissions.has(perm), `Unexpected Chromium permission: ${perm}`).toBe(true);
      }
      expect(manifest.permissions).toEqual(['activeTab', 'scripting']);

      // Strictly scoped host_permissions
      expect(manifest.host_permissions).toEqual(EXPECTED_HOST_PERMISSIONS);

      // MAIN world content script strictly on https://photos.google.com/*
      expect(manifest.content_scripts).toHaveLength(1);
      expect(manifest.content_scripts[0].world).toBe('MAIN');
      expect(manifest.content_scripts[0].run_at).toBe('document_idle');
      expect(manifest.content_scripts[0].all_frames).toBe(false);
      expect(manifest.content_scripts[0].matches).toEqual(EXPECTED_HOST_PERMISSIONS);
      expect(manifest.content_scripts[0].js).toEqual(['content-main.js']);

      // No unnecessary background workers, external connections, or CSP relaxations
      expect(manifest.background).toBeUndefined();
      expect(manifest.externally_connectable).toBeUndefined();
      expect(manifest.content_security_policy).toBeUndefined();

      // Complete 4-size icon maps for both manifest.icons and action.default_icon
      for (const size of REQUIRED_ICON_SIZES) {
        const key = String(size);
        expect(manifest.icons[key]).toBe(`icons/icon${size}.png`);
        expect(manifest.action.default_icon[key]).toBe(`icons/icon${size}.png`);
      }
    });
  });

  describe('Firefox AMO Manifest V3 schema & least-privilege policy', () => {
    it('enforces MV3 schema, minimal permissions, gecko/gecko_android settings, and 4 icon sizes', () => {
      const extDir = path.join(DIST, 'extension-firefox');
      const manifestPath = path.join(extDir, 'manifest.json');
      expect(fs.existsSync(manifestPath)).toBe(true);

      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ExtensionManifestBase;

      expect(manifest.manifest_version).toBe(3);
      expect(manifest.description.length).toBeGreaterThan(20);
      expect(manifest.description.length).toBeLessThanOrEqual(CWS_DESCRIPTION_MAX_CHARS);
      expect(manifest.homepage_url).toMatch(/^https:\/\//);
      expect(manifest.homepage_url).toBe('https://muhib-karim.github.io/google-photos-toolbox/');
      expect(manifest.permissions).toEqual(['activeTab', 'scripting']);
      expect(manifest.host_permissions).toEqual(EXPECTED_HOST_PERMISSIONS);
      expect(manifest.content_scripts).toHaveLength(1);
      expect(manifest.content_scripts[0].world).toBe('MAIN');
      expect(manifest.content_scripts[0].run_at).toBe('document_idle');
      expect(manifest.content_scripts[0].all_frames).toBe(false);
      expect(manifest.content_scripts[0].matches).toEqual(EXPECTED_HOST_PERMISSIONS);
      expect(manifest.content_scripts[0].js).toEqual(['content-main.js']);
      expect(manifest.browser_specific_settings?.gecko?.id).toBe(
        'google-photos-toolbox@muhib-karim.dev',
      );
      expect(manifest.browser_specific_settings?.gecko?.strict_min_version).toBe('128.0');
      expect(manifest.browser_specific_settings?.gecko_android?.strict_min_version).toBe('128.0');
      expect(manifest.web_accessible_resources).toBeUndefined();

      for (const size of REQUIRED_ICON_SIZES) {
        const key = String(size);
        expect(manifest.icons[key]).toBe(`icons/icon${size}.png`);
        expect(manifest.action.default_icon[key]).toBe(`icons/icon${size}.png`);
      }
    });
  });

  describe('PNG icon integrity (magic bytes + exact IHDR dimensions)', () => {
    it('emits valid 16, 32, 48, and 128 px PNG icons in both Chromium and Firefox dist outputs', () => {
      for (const target of ['extension-chromium', 'extension-firefox'] as const) {
        const iconsDir = path.join(DIST, target, 'icons');
        for (const size of REQUIRED_ICON_SIZES) {
          const iconPath = path.join(iconsDir, `icon${size}.png`);
          expect(fs.existsSync(iconPath), `Missing ${iconPath}`).toBe(true);
          const buf = fs.readFileSync(iconPath);
          const { width, height } = parsePngMetadata(buf, `${target}/icons/icon${size}.png`);
          expect(width).toBe(size);
          expect(height).toBe(size);
        }
      }
    });
  });

  describe('CWS zero-remote-code & DOM/CSP security policy', () => {
    it('guarantees Chromium extension scripts and popup contain zero dynamic code or unsafe HTML sinks', () => {
      const extDir = path.join(DIST, 'extension-chromium');
      const contentMain = fs.readFileSync(path.join(extDir, 'content-main.js'), 'utf8');
      const popupJs = fs.readFileSync(path.join(extDir, 'popup.js'), 'utf8');
      const popupHtml = fs.readFileSync(path.join(extDir, 'popup.html'), 'utf8');

      assertZeroRemoteCodeAndDomSecurity(contentMain, 'extension-chromium/content-main.js');
      assertZeroRemoteCodeAndDomSecurity(popupJs, 'extension-chromium/popup.js');
      assertZeroRemoteCodeAndDomSecurity(popupHtml, 'extension-chromium/popup.html');

      // Popup HTML must only load its local popup.js script and avoid inline event handlers
      expect(popupHtml).toContain('<script src="popup.js"></script>');
      expect(popupHtml).not.toMatch(/\son[a-z]+\s*=/i);
    });

    it('guarantees Firefox extension bundles contain zero dynamic code, remote scripts, or unsafe HTML sinks', () => {
      const extDir = path.join(DIST, 'extension-firefox');
      const contentMain = fs.readFileSync(path.join(extDir, 'content-main.js'), 'utf8');
      const popupJs = fs.readFileSync(path.join(extDir, 'popup.js'), 'utf8');
      const popupHtml = fs.readFileSync(path.join(extDir, 'popup.html'), 'utf8');

      assertZeroRemoteCodeAndDomSecurity(contentMain, 'extension-firefox/content-main.js');
      assertZeroRemoteCodeAndDomSecurity(popupJs, 'extension-firefox/popup.js');
      assertZeroRemoteCodeAndDomSecurity(popupHtml, 'extension-firefox/popup.html');
    });
  });

  describe('Release archive integrity & size budget', () => {
    it('produces valid ZIP/XPI archives under 2 MB with exact archived icons and manifests', () => {
      const chromiumZipPath = path.join(DIST, 'google-photos-toolbox-chromium-mv3.zip');
      const firefoxXpiPath = path.join(DIST, 'google-photos-toolbox-firefox.xpi');

      for (const archivePath of [chromiumZipPath, firefoxXpiPath]) {
        expect(fs.existsSync(archivePath), `Missing ${archivePath}`).toBe(true);
        const stat = fs.statSync(archivePath);
        expect(stat.size).toBeGreaterThan(10 * 1024);
        expect(stat.size).toBeLessThan(MAX_ARCHIVE_BYTES);

        const raw = fs.readFileSync(archivePath);
        const entries = parseZipEntries(raw);

        // No stray temp files inside archives
        for (const name of entries.keys()) {
          expect(name).not.toContain('.tmp.');
        }

        // Verify all 4 icons exist inside the archive with exact IHDR dimensions
        for (const size of REQUIRED_ICON_SIZES) {
          const entryName = `icons/icon${size}.png`;
          const iconData = entries.get(entryName);
          expect(iconData, `${path.basename(archivePath)} missing ${entryName}`).toBeDefined();
          const { width, height } = parsePngMetadata(
            iconData!,
            `${path.basename(archivePath)}:${entryName}`,
          );
          expect(width).toBe(size);
          expect(height).toBe(size);
        }
      }

      // Cross-check Chromium archived manifest matches dist manifest byte-for-byte
      const chromiumEntries = parseZipEntries(fs.readFileSync(chromiumZipPath));
      const diskManifest = fs.readFileSync(
        path.join(DIST, 'extension-chromium/manifest.json'),
        'utf8',
      );
      expect(new TextDecoder().decode(chromiumEntries.get('manifest.json')!)).toBe(diskManifest);
      expect(chromiumEntries.has('content-main.js')).toBe(true);
      expect(chromiumEntries.has('popup.html')).toBe(true);
      expect(chromiumEntries.has('popup.js')).toBe(true);

      // Cross-check Firefox archived entries (native MV3 MAIN world, zero bridge/WAR)
      const firefoxEntries = parseZipEntries(fs.readFileSync(firefoxXpiPath));
      expect(firefoxEntries.has('manifest.json')).toBe(true);
      expect(firefoxEntries.has('content-main.js')).toBe(true);
      expect(firefoxEntries.has('bridge.js')).toBe(false);
      expect(firefoxEntries.has('page-bundle.js')).toBe(false);
      expect(firefoxEntries.has('popup.html')).toBe(true);
      expect(firefoxEntries.has('popup.js')).toBe(true);
    });
  });

  describe('Privacy Policy & Store Submission documentation compliance', () => {
    it('ships complete PRIVACY_POLICY.md with zero-collection, IndexedDB, and CWS Limited Use disclosures', () => {
      const mdPath = path.join(DOCS, 'PRIVACY_POLICY.md');
      expect(fs.existsSync(mdPath)).toBe(true);
      const md = fs.readFileSync(mdPath, 'utf8');

      expect(md).toContain('gptb_index_v1');
      expect(md).toContain('https://photos.google.com/*');
      expect(md).toContain('Limited Use');
      expect(md).toContain('Chrome Web Store User Data Policy');
      expect(md).toContain('https://github.com/muhib-karim/google-photos-toolbox/issues');
      expect(md).toContain('https://muhib-karim.github.io/google-photos-toolbox/privacy.html');
      expect(md).toMatch(/zero\s+(?:user\s+)?data\s+collection/i);
      expect(md).toMatch(/zero\s+analytics|zero\s+telemetry/i);
      expect(md).toMatch(/1\s+click/i);
    });

    it('ships standalone dark-mode docs/privacy.html suitable as the official CWS Privacy Policy URL', () => {
      const htmlPath = path.join(DOCS, 'privacy.html');
      expect(fs.existsSync(htmlPath)).toBe(true);
      const html = fs.readFileSync(htmlPath, 'utf8');

      expect(html.toLowerCase()).toContain('<!doctype html>');
      expect(html).toContain('color-scheme: dark');
      expect(html).toContain('--bg: #0c0e14');
      expect(html).toContain('gptb_index_v1');
      expect(html).toContain('https://photos.google.com/*');
      expect(html).toContain('Limited Use');
      expect(html).toContain('https://github.com/muhib-karim/google-photos-toolbox/issues');
      // Standalone privacy page must load zero external scripts
      expect(html).not.toMatch(/<script\b/i);
    });

    it('ships docs/CHROME_WEB_STORE.md synced with manifest copy, permissions, remote code, and AMO build guide', () => {
      const cwsPath = path.join(DOCS, 'CHROME_WEB_STORE.md');
      expect(fs.existsSync(cwsPath)).toBe(true);
      const doc = fs.readFileSync(cwsPath, 'utf8');

      const chromiumManifest = JSON.parse(
        fs.readFileSync(path.join(DIST, 'extension-chromium/manifest.json'), 'utf8'),
      ) as ExtensionManifestBase;

      // Exact listing description sync with manifest.json
      expect(doc).toContain(chromiumManifest.description);
      expect(doc).toContain('Productivity');
      expect(doc).toContain('https://muhib-karim.github.io/google-photos-toolbox/');
      expect(doc).toContain('https://muhib-karim.github.io/google-photos-toolbox/privacy.html');

      // Single purpose & permission justifications (including intentionally omitted broad permissions)
      expect(doc).toContain('Single Purpose');
      expect(doc).toContain('activeTab');
      expect(doc).toContain('scripting');
      expect(doc).toContain('https://photos.google.com/*');
      expect(doc).toContain('"tabs"');
      expect(doc).toContain('"storage"');
      expect(doc).toContain('"<all_urls>"');

      // Remote code & Data usage declarations
      expect(doc).toContain('No, I am not using remote code');
      expect(doc).toContain('Data Usage Certification');

      // Reviewer test guide & promotional asset checklist
      expect(doc).toContain('Reviewer Test Guide');
      expect(doc).toContain('photos.google.com');
      expect(doc).toContain('128×128');
      expect(doc).toContain('440×280');
      expect(doc).toContain('1400×560');
      expect(doc).toContain('1280×800');

      // Firefox AMO reproducible build instructions
      expect(doc).toContain('addons.mozilla.org');
      expect(doc).toContain('pnpm install --frozen-lockfile && pnpm build');
    });
  });
});
