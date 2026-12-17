import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

export const LIVE_PHOTOS_NONCE = 'gptbQaLiveNonce2026';
export const LIVE_PHOTOS_CSP = [
  `script-src 'nonce-${LIVE_PHOTOS_NONCE}' 'unsafe-inline' 'unsafe-eval' 'strict-dynamic' https: http:; object-src 'none'; base-uri 'self'`,
  `require-trusted-types-for 'script'`,
].join(', ');

export function startStaticDocsServer(docsDir, { slowMs = 0 } = {}) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      if (slowMs > 0) await new Promise((r) => setTimeout(r, slowMs));
      const urlPath = (req.url || '/').split('?')[0];
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const fullPath = path.resolve(docsDir, rel);
      if (!fullPath.startsWith(docsDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(fullPath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

export function createTempQaFixtures() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gptb-qa-fixtures-'));

  const malformedTakeout = path.join(dir, 'malformed-takeout.json');
  fs.writeFileSync(malformedTakeout, '{ not valid json at all ::: [', 'utf8');

  const wrongAccountDateRestore = path.join(dir, 'wrong-account-date-restore.json');
  fs.writeFileSync(
    wrongAccountDateRestore,
    JSON.stringify({
      targetAccount: 'someone-else-other-account@example.com',
      generatedAt: '2026-12-17T00:00:00Z',
      items: [['DK_WRONG_1', 'MK_WRONG_1', 'IMG_20250101_120000.jpg', 1735732800, 0]],
    }),
    'utf8',
  );

  const validDateRestore = path.join(dir, 'valid-date-restore.json');
  fs.writeFileSync(
    validDateRestore,
    JSON.stringify({
      targetAccount: 'qa-user@example.com',
      generatedAt: '2026-12-17T00:00:00Z',
      items: [['DK_VALID_1', 'MK_VALID_1', 'IMG_20250101_120000.jpg', 1735732800, 0]],
    }),
    'utf8',
  );

  return {
    dir,
    files: {
      'malformed-takeout.json': malformedTakeout,
      'wrong-account-date-restore.json': wrongAccountDateRestore,
      'valid-date-restore.json': validDateRestore,
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function loadParserFixture(repoRoot, name) {
  const p = path.join(repoRoot, 'tests/fixtures/parser', `${name}.json`);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export async function setupMockPhotosEnvironment(target, { repoRoot, distDir, initialEmpty = false }) {
  const state = {
    emptyLibrary: initialEmpty,
    rpcFailureMode: 'none', // 'none' | 'http_429' | 'http_500'
    bookmarkletFailMode: 'ok', // 'ok' | 'fail'
    rpcCalls: [],
  };

  const fixtures = {
    EzwWhf: loadParserFixture(repoRoot, 'EzwWhf'),
    lcxiM: loadParserFixture(repoRoot, 'lcxiM'),
    Z5xsfc: loadParserFixture(repoRoot, 'Z5xsfc'),
    e9T5je: loadParserFixture(repoRoot, 'e9T5je'),
    fDcn4b: loadParserFixture(repoRoot, 'fDcn4b'),
    VrseUb: loadParserFixture(repoRoot, 'VrseUb'),
    snAcKc: loadParserFixture(repoRoot, 'snAcKc'),
    nMFwOc: loadParserFixture(repoRoot, 'nMFwOc'),
  };
  // Prevent endless pagination loops by clearing nextPageId on copies, and append realistic dup/burst entries
  const baseLcxiItems = Array.isArray(fixtures.lcxiM[0]) ? [...fixtures.lcxiM[0]] : [];
  if (baseLcxiItems.length > 0 && Array.isArray(baseLcxiItems[0])) {
    const template = baseLcxiItems[0];
    const mkClone = (mk, dk, tsDeltaMs, scaleRes = false) => {
      const c = JSON.parse(JSON.stringify(template));
      c[0] = mk;
      if (dk) c[3] = dk;
      if (typeof c[2] === 'number') c[2] = c[2] + tsDeltaMs;
      if (typeof c[5] === 'number') c[5] = c[5] + tsDeltaMs;
      if (scaleRes && Array.isArray(c[1])) { c[1][1] = 800; c[1][2] = 600; }
      return c;
    };
    baseLcxiItems.push(
      mkClone('AF1Qip_QA_DUP_LOSER_1', template[3], 5000, true),
      mkClone('AF1Qip_QA_BURST_1', 'DK_QA_BURST_1', 1000, false),
      mkClone('AF1Qip_QA_BURST_2', 'DK_QA_BURST_2', 2200, false),
      mkClone('AF1Qip_QA_BURST_3', 'DK_QA_BURST_3', 3400, false),
    );
  }
  const onePageLcxiM = [baseLcxiItems, null, fixtures.lcxiM[2] ?? '0'];
  const onePageZ5xsfc = [fixtures.Z5xsfc[0], null];
  const onePageE9T5je = [null, fixtures.e9T5je[1], fixtures.e9T5je[2], fixtures.e9T5je[3], fixtures.e9T5je[4], fixtures.e9T5je[5]];
  const onePageNMfwOc = [null, fixtures.nMFwOc[1]];

  const buildMockPhotosHtml = (pathname) => {
    const inLocked = pathname.includes('lockedfolder');
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Google Photos</title>
    <script nonce="${LIVE_PHOTOS_NONCE}">
      window.WIZ_global_data = {
        SNlM0e: 'qa-strict-csp-at-token',
        FdrFJe: '9876543210',
        cfb2h: 'boq_photosuiserver_qa',
        eptZe: '/',
        oPEP7c: 'qa-user@example.com'${inLocked ? ",\n        Dbw5Ud: 'rapt-qa-token'" : ''}
      };
    </script>
    <style>
      body { margin: 0; font-family: system-ui, sans-serif; background: #14161b; color: #eef2ff; }
      header.J3TAe { display: flex; align-items: center; justify-content: space-between; padding: 10px 18px; border-bottom: 1px solid #2b313e; background: #181c24; }
      main { padding: 20px; }
      .qa-photo-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 10px; margin-top: 14px; }
      .qa-tile { height: 90px; border-radius: 6px; background: #222834; border: 1px solid #2f3646; display: grid; place-items: center; font-size: 12px; color: #9ca3af; }
    </style>
  </head>
  <body>
    <header class="J3TAe">
      <strong>Google Photos (CSP Sandbox)</strong>
      <nav style="display:flex;gap:12px;">
        <a href="https://photos.google.com/" style="color:#93c5fd;">Library</a>
        <a href="https://photos.google.com/lockedfolder" style="color:#93c5fd;">Locked Folder</a>
      </nav>
    </header>
    <main>
      <h1>${inLocked ? 'Locked Folder' : 'Photos Library'}</h1>
      <p>Live dual Content-Security-Policy ('strict-dynamic' + Trusted Types) test surface.</p>
      <div class="qa-photo-grid">
        <div class="qa-tile">IMG_2025_01.jpg</div>
        <div class="qa-tile">PXL_2025_02.jpg</div>
        <div class="qa-tile">VID_2025_03.mp4</div>
      </div>
    </main>
  </body>
</html>`;
  };

  // Bounce any signed-out Google Photos redirect (e.g. chrome.tabs.create racing CDP attach) back to mocked origin
  await target.route('https://www.google.com/photos/**', async (route) => {
    const req = route.request();
    if (req.resourceType() === 'document') {
      await route.fulfill({
        status: 302,
        headers: { Location: 'https://photos.google.com/' },
        body: '',
      });
      return;
    }
    const isCss = req.resourceType() === 'stylesheet' || req.url().endsWith('.css');
    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': isCss ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      },
      body: '',
    });
  });

  // Register general page route FIRST so specific batchexecute route registered AFTER takes priority in Playwright
  await target.route('https://photos.google.com/**', async (route) => {
    const reqUrl = route.request().url();
    const pathname = new URL(reqUrl).pathname;
    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': LIVE_PHOTOS_CSP,
      },
      body: buildMockPhotosHtml(pathname),
    });
  });

  await target.route('https://photos.google.com/_/PhotosUi/data/batchexecute**', async (route) => {
    const req = route.request();
    const postData = req.postData() || '';
    const params = new URLSearchParams(postData);
    let calls = [];
    try {
      const fReq = JSON.parse(params.get('f.req') || '[]');
      calls = Array.isArray(fReq[0]) ? fReq[0] : [];
    } catch {
      calls = [];
    }

    for (const c of calls) {
      if (Array.isArray(c) && c[0]) state.rpcCalls.push(String(c[0]));
    }

    if (state.rpcFailureMode === 'http_429') {
      await route.fulfill({ status: 429, headers: { 'Content-Type': 'text/plain' }, body: 'Rate limit exceeded' });
      return;
    }
    if (state.rpcFailureMode === 'http_500') {
      await route.fulfill({ status: 500, headers: { 'Content-Type': 'text/plain' }, body: 'Backend error' });
      return;
    }

    const envelopes = calls.map((c, idx) => {
      const rpcid = String(c?.[0] || '');
      const tag = String(c?.[3] ?? idx + 1);
      let payloadObj = [];
      if (rpcid === 'EzwWhf') {
        payloadObj = state.emptyLibrary
          ? [false, null, null, false, true, 3, [0, 16106127360, false, 0, [[1]], null, 0, 0, null, null, 1]]
          : fixtures.EzwWhf;
      } else if (rpcid === 'lcxiM') {
        payloadObj = state.emptyLibrary ? [[], null, '0'] : onePageLcxiM;
      } else if (rpcid === 'Z5xsfc') {
        payloadObj = state.emptyLibrary ? [[], null] : onePageZ5xsfc;
      } else if (rpcid === 'e9T5je') {
        payloadObj = state.emptyLibrary ? [null, []] : onePageE9T5je;
      } else if (rpcid === 'nMFwOc') {
        payloadObj = state.emptyLibrary ? [null, []] : onePageNMfwOc;
      } else if (rpcid === 'EzkLib' || rpcid === 'zy0IHe' || rpcid === 'F2A0H') {
        payloadObj = [[], null];
      } else if (rpcid === 'fDcn4b') {
        payloadObj = fixtures.fDcn4b;
      } else if (rpcid === 'VrseUb') {
        payloadObj = fixtures.VrseUb;
      } else if (rpcid === 'EWgK9e') {
        let reqKeys = [];
        try {
          const parsedPayload = JSON.parse(String(c?.[1] || '[]'));
          reqKeys = Array.isArray(parsedPayload?.[0]) ? parsedPayload[0].map((x) => x?.[0]).filter(Boolean) : [];
        } catch {
          reqKeys = [];
        }
        payloadObj = reqKeys.map((mk, i) => [
          mk,
          [null, null, `QA caption ${i}`, `IMG_QA_${i}.jpg`, null, null, 1761753048000, 0, 1761753048000, 1048576 + i * 1024, [1, 1048576, 2]],
        ]);
      } else if (rpcid === 'OXvT9d') {
        payloadObj = ['AF1Qip_QA_CREATED_ALBUM'];
      } else {
        payloadObj = [];
      }
      return ['wrb.fr', rpcid, JSON.stringify(payloadObj), null, null, null, tag];
    });

    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: `)]}'\n${JSON.stringify(envelopes)}`,
    });
  });

  const bmPath = path.join(distDir, 'bookmarklet.js');
  const bmCode = fs.existsSync(bmPath) ? fs.readFileSync(bmPath, 'utf8') : '';
  await target.route('https://muhib-karim.github.io/google-photos-toolbox/bookmarklet.js', async (route) => {
    if (state.bookmarkletFailMode === 'fail') {
      await route.abort('failed');
      return;
    }
    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      },
      body: bmCode,
    });
  });

  return state;
}

export async function injectUserscriptUnderCsp(page, distDir) {
  const code = fs.readFileSync(path.join(distDir, 'google-photos-toolbox.user.js'), 'utf8');
  await page.evaluate(({ userscript, nonce }) => {
    const pol = window.trustedTypes
      ? window.trustedTypes.createPolicy('tm_qa_harness', { createScript: (s) => s })
      : null;
    const s = document.createElement('script');
    s.nonce = nonce;
    s.textContent = pol ? pol.createScript(userscript) : userscript;
    document.head.appendChild(s);
  }, { userscript: code, nonce: LIVE_PHOTOS_NONCE });
  await page.waitForFunction(() => Boolean(window.gptb && document.getElementById('gptb-host')?.shadowRoot), {
    timeout: 15_000,
  });
}

export async function runBookmarkletLoaderUnderCsp(page, distDir) {
  const loaderTxt = fs.readFileSync(path.join(distDir, 'bookmarklet-loader.txt'), 'utf8').trim();
  const loaderJs = loaderTxt.replace(/^javascript:/, '');
  await page.evaluate((code) => {
    const pol = window.trustedTypes
      ? window.trustedTypes.createPolicy(`bmk_qa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, { createScript: (s) => s })
      : null;
    (0, eval)(pol ? pol.createScript(code) : code);
  }, loaderJs);
}

function computeChromiumExtensionIdFromPath(extPath) {
  // Chromium ExtensionId generation: SHA-256 of canonical absolute path, first 16 bytes mapped 0..15 -> 'a'..'p'
  const hash = crypto.createHash('sha256').update(path.resolve(extPath)).digest();
  let id = '';
  for (let i = 0; i < 16; i++) {
    id += String.fromCharCode(97 + ((hash[i] >> 4) & 0xf));
    id += String.fromCharCode(97 + (hash[i] & 0xf));
  }
  return id;
}

export async function resolveChromiumExtensionId(context, userDataDir, extPath) {
  const resolvedExtPath = path.resolve(extPath);
  const candidateId = computeChromiumExtensionIdFromPath(resolvedExtPath);

  // Tier 1: Probe computed GenerateIdForPath directly via chrome-extension://<id>/popup.html
  const probe = await context.newPage();
  try {
    await probe.goto(`chrome-extension://${candidateId}/popup.html`, { waitUntil: 'domcontentloaded', timeout: 5000 }).catch(() => {});
    const ok = await probe.evaluate(() => Boolean(document.getElementById('primary-btn'))).catch(() => false);
    if (ok) return candidateId;

    // Tier 2: Inspect chrome://extensions Shadow DOM
    await probe.goto('chrome://extensions/', { waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {});
    await probe.waitForTimeout(500);
    const uiId = await probe.evaluate(() => {
      const mgr = document.querySelector('extensions-manager');
      const list = mgr?.shadowRoot?.querySelector('extensions-item-list');
      const items = list?.shadowRoot?.querySelectorAll('extensions-item') || [];
      for (const it of items) {
        const name = it.shadowRoot?.querySelector('#name')?.textContent?.trim() || '';
        if (name.includes('Google Photos Toolbox') && it.id) return it.id;
      }
      return items[0]?.id || null;
    }).catch(() => null);
    if (uiId) return uiId;
  } finally {
    await probe.close().catch(() => {});
  }

  // Tier 3: Inspect Default/Preferences and Default/Secure Preferences on disk
  for (let i = 0; i < 12; i++) {
    for (const fname of ['Preferences', 'Secure Preferences']) {
      const prefPath = path.join(userDataDir, 'Default', fname);
      if (!fs.existsSync(prefPath)) continue;
      try {
        const prefs = JSON.parse(fs.readFileSync(prefPath, 'utf8'));
        const settings = prefs?.extensions?.settings || {};
        for (const [id, info] of Object.entries(settings)) {
          if (info?.path && path.resolve(String(info.path)) === resolvedExtPath) return id;
          if (info?.manifest?.name === 'Google Photos Toolbox') return id;
        }
      } catch {
        // file may still be flushing
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

export async function seedDeterministicMediaInPage(page, count = 300) {
  return page.evaluate(async (n) => {
    const { store, core } = window.gptb;
    await store.init();
    const now = 1765000000000;
    const items = Array.from({ length: n }, (_, i) => {
      const isBurst = i >= 10 && i < 16;
      const isDup = i < 8;
      return {
        mediaKey: `MK_QA_${i}`,
        dedupKey: isDup ? `DK_DUP_${Math.floor(i / 2)}` : `DK_QA_${i}`,
        timestamp: isBurst ? now - 100_000 - (i - 10) * 1500 : now - i * 86_400_000,
        creationTimestamp: isBurst ? now - 100_000 - (i - 10) * 1500 : now - i * 86_400_000,
        timezoneOffset: 0,
        size: (i % 7 === 0 ? 18 : 2 + (i % 5)) * 1024 * 1024,
        resWidth: isDup && i % 2 === 1 ? 1280 : 4032,
        resHeight: isDup && i % 2 === 1 ? 720 : 3024,
        takesUpSpace: i % 4 !== 0,
        isOriginalQuality: i % 4 !== 0,
        isOwned: i % 10 !== 0,
        isFavorite: i % 12 === 0,
        fileName: isDup ? `IMG_DUP_${Math.floor(i / 2)}.jpg` : `IMG_QA_${i}.jpg`,
        descriptionShort: i % 3 === 0 ? `Memory ${i}` : '',
        enrichedAt: Date.now(),
        sourceAlbumMediaKey: i % 5 === 0 ? 'ALB_SHARED_1' : undefined,
      };
    });
    await store.putMediaBatch(items);
    if (typeof core.invalidateCaches === 'function') core.invalidateCaches();
    const stats = await store.getStats();
    return { backend: store.backend, mediaCount: stats.mediaCount };
  }, count);
}
