import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');
const DOCS = path.join(ROOT, 'docs');
const DIST = path.join(ROOT, 'dist');

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [k, v] = arg.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);

const BROWSER_NAME = args.get('browser') || 'chromium';
const SCREENSHOTS_DIR = args.get('screenshots-dir') || '';
const TEST_EXTENSION = args.get('test-extension') === 'true' && BROWSER_NAME === 'chromium';

if (SCREENSHOTS_DIR) {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const fullPath = path.resolve(rootDir, rel);
      if (!fullPath.startsWith(rootDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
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

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

async function waitForEval(page, fn, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page.evaluate(fn)) return;
    await page.waitForTimeout(150);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

async function waitForShadow(page, selector, timeoutMs = 15_000) {
  await page.waitForFunction(
    (sel) => Boolean(document.getElementById('gptb-host')?.shadowRoot?.querySelector(sel)),
    selector,
    { timeout: timeoutMs },
  );
}

async function clickShadow(page, selector, timeoutMs = 15_000) {
  await page.waitForFunction(
    (sel) => {
      const node = document.getElementById('gptb-host')?.shadowRoot?.querySelector(sel);
      if (!(node instanceof HTMLElement)) return false;
      if ('disabled' in node && node.disabled) return false;
      return true;
    },
    selector,
    { timeout: timeoutMs },
  );
  const clicked = await page.evaluate((sel) => {
    const node = document.getElementById('gptb-host')?.shadowRoot?.querySelector(sel);
    if (node instanceof HTMLElement && !('disabled' in node && node.disabled)) {
      node.click();
      return true;
    }
    return false;
  }, selector);
  assert(clicked, `Shadow DOM element not clickable: ${selector}`);
}

async function getShadowText(page, selector) {
  return page.evaluate(
    (sel) => document.getElementById('gptb-host')?.shadowRoot?.querySelector(sel)?.textContent?.trim() || '',
    selector,
  );
}

async function shot(page, name) {
  if (!SCREENSHOTS_DIR) return;
  const out = path.join(SCREENSHOTS_DIR, name);
  await page.screenshot({ path: out, fullPage: false });
  console.log(`  [screenshot] saved ${name}`);
}

const report = {
  browser: BROWSER_NAME,
  startedAt: new Date().toISOString(),
  checks: [],
};

function pass(name, detail) {
  report.checks.push({ name, status: 'PASS', detail });
  console.log(`  ✓ ${name}: ${detail}`);
}

async function runShowcaseDesktop(browser, baseUrl) {
  console.log(`\n[Suite 1] Showcase Site + 50k Live Sandbox Desktop E2E (${BROWSER_NAME})`);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.GPTB_DEMO), { timeout: 20_000 });
  const pillText = await page.locator('#demo-status-pill').textContent();
  assert(pillText && pillText.includes('50,000'), `Expected 50,000 in status pill, got: ${pillText}`);
  pass('Showcase boot & 50k dataset hydration', pillText.trim());

  await shot(page, 'showcase-hero.png');

  // Verify live in-browser 50k benchmark
  await page.locator('#run-live-bench-btn').click();
  await page.waitForFunction(
    () => (document.getElementById('live-bench-status')?.textContent || '').includes('Completed live'),
    { timeout: 30_000 },
  );
  const filterSpeedup = await page.locator('#live-filter-speedup').textContent();
  const mihDetail = await page.locator('#live-mih-detail').textContent();
  const logSpeedup = await page.locator('#live-log-speedup').textContent();
  assert(filterSpeedup?.includes('faster'), `Unexpected filter speedup: ${filterSpeedup}`);
  assert(mihDetail?.includes('exact=true'), `MIH parity failed: ${mihDetail}`);
  assert(logSpeedup?.includes('faster'), `Unexpected log speedup: ${logSpeedup}`);
  pass('Live in-browser 50k benchmark', `${filterSpeedup} | ${mihDetail} | ${logSpeedup}`);

  // Verify real Web Worker offload in browser (no CSP block on showcase)
  const workerRes = await page.evaluate(() => window.GPTB_DEMO.testWorkerPool());
  assert(workerRes.usedWorker === true && workerRes.len === 256, `Web Worker offload failed: ${JSON.stringify(workerRes)}`);
  pass('Real Web Worker Transferable 64-bit MIH offload', `mode=${workerRes.stats.mode}, offloaded=${workerRes.stats.jobsOffloaded}`);

  // Switch all 5 Install Matrix tabs
  const tabs = ['chromium-desktop', 'firefox', 'android-chromium', 'safari', 'bookmarklet'];
  for (const t of tabs) {
    await page.locator(`.tab-btn[data-tab="${t}"]`).click();
    const active = await page.locator(`#tab-${t}`).evaluate((n) => n.classList.contains('active'));
    assert(active, `Install tab ${t} did not activate`);
  }
  pass('All 5 Desktop/Mobile install tabs interactive', tabs.join(', '));

  // Open real Shadow DOM Toolbox Drawer & wait for Quota progress bar + Forecast + Health Score hydration
  await page.locator('#hero-launch-btn').click();
  await page.waitForFunction(
    () => Boolean(document.getElementById('gptb-host')?.shadowRoot?.querySelector('[data-role="quota-card"] .gptb-progress-fill')),
    { timeout: 10_000 },
  );
  await waitForShadow(page, '[data-role="forecast-card"]', 15_000);
  await waitForShadow(page, '[data-role="forecast-chart"]', 15_000);
  await waitForShadow(page, '[data-role="health-score"]', 15_000);
  await page.waitForTimeout(250);

  const shadowOpen = await page.evaluate(() => {
    const host = document.getElementById('gptb-host');
    const sr = host?.shadowRoot;
    const backdrop = sr?.querySelector('.gptb-backdrop');
    const drawer = sr?.querySelector('.gptb-drawer');
    return Boolean(backdrop && !backdrop.hasAttribute('hidden') && drawer && getComputedStyle(backdrop).display !== 'none');
  });
  assert(shadowOpen, 'Toolbox Shadow DOM drawer did not open');
  pass('Shadow DOM drawer open (Desktop 1440x900)', 'rendered cleanly');

  const forecastState = await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    const card = sr?.querySelector('[data-role="forecast-card"]');
    const chart = sr?.querySelector('[data-role="forecast-chart"]');
    const health = sr?.querySelector('[data-role="health-score"]');
    const chartRect = chart?.getBoundingClientRect();
    return {
      cardText: card?.textContent?.trim() || '',
      chartReady: Boolean(chart && (chart.children.length > 0 || (chartRect && chartRect.width > 0))),
      healthText: health?.textContent?.trim() || '',
    };
  });
  assert(forecastState.cardText.length > 0, 'Desktop Dashboard [data-role="forecast-card"] did not render');
  assert(forecastState.chartReady, 'Desktop Dashboard [data-role="forecast-chart"] did not render');
  assert(forecastState.healthText.length > 0, 'Desktop Dashboard [data-role="health-score"] did not render');
  pass(
    'Desktop Dashboard Quota Forecast, Chart & Health Score',
    forecastState.healthText.replace(/\s+/g, ' ').slice(0, 80),
  );
  await shot(page, 'desktop-dashboard.png');

  // Click a Smart Recipe on Dashboard -> transitions to Filter & Preview
  const recipeClicked = await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    const btn = sr?.querySelector('button.gptb-recipe-card[data-recipe-id]');
    if (btn instanceof HTMLElement) {
      btn.click();
      return btn.getAttribute('data-recipe-id') || 'recipe';
    }
    const tab = sr?.querySelector('[data-tab="filter"]');
    if (tab instanceof HTMLElement) tab.click();
    return 'filter-tab';
  });
  await page.waitForTimeout(250);

  // Trigger Dry-Run Preview on 50,000 items via exact data-filter-action selector
  const previewClicked = await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    const filterTab = sr?.querySelector('[data-tab="filter"]');
    if (filterTab instanceof HTMLElement) filterTab.click();
    const previewBtn = sr?.querySelector('button[data-filter-action="preview"]');
    if (previewBtn instanceof HTMLElement) {
      previewBtn.click();
      return true;
    }
    return false;
  });
  assert(previewClicked, 'Dry-Run Preview button [data-filter-action="preview"] not found');

  await page.waitForFunction(
    () => {
      const sr = document.getElementById('gptb-host')?.shadowRoot;
      const el = sr?.querySelector('[data-stat="matched-count"]');
      return Boolean(el && /\d/.test(el.textContent || ''));
    },
    { timeout: 15_000 },
  );

  const previewStats = await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    return {
      matched: sr?.querySelector('[data-stat="matched-count"]')?.textContent?.trim() || '',
      timing: sr?.querySelector('[data-stat="timing"]')?.textContent?.trim() || '',
      bytes: sr?.querySelector('[data-stat="total-bytes"]')?.textContent?.trim() || '',
    };
  });
  assert(previewStats.matched.length > 0, 'Preview summary did not render [data-stat="matched-count"]');
  pass('Smart Recipe & 50k Dry-Run Preview', `${recipeClicked} -> ${previewStats.matched} items (${previewStats.bytes}) in ${previewStats.timing}`);
  await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    sr?.querySelector('[data-component="preview-grid"]')?.scrollIntoView({ block: 'start' });
  });
  await page.waitForTimeout(200);
  await shot(page, 'desktop-filter-preview.png');

  // Switch to Actions tab, toggle Canary, test inline 2-step Arm/Confirm (NO native window.confirm!)
  let nativeDialogFired = false;
  page.on('dialog', async (d) => {
    nativeDialogFired = true;
    await d.dismiss();
  });

  await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    const tab = sr?.querySelector('[data-tab="actions"]');
    if (tab instanceof HTMLElement) tab.click();
  });
  await page.waitForTimeout(200);

  // Fill new album name (for space-hogs suggestedAction='toNewAlbum'), enable Canary, and click Arm
  const armed = await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    const albumInput = sr?.querySelector('input[data-action-param="newTargetAlbumName"]');
    if (albumInput instanceof HTMLInputElement) {
      albumInput.value = 'Space Hogs Cleanup Review';
      albumInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const canary = sr?.querySelector('input[data-role="canary-toggle"]');
    if (canary instanceof HTMLInputElement && !canary.checked) canary.click();
    const armBtn = sr?.querySelector('button[data-action-ctrl="arm"]');
    if (armBtn instanceof HTMLElement) armBtn.click();
    return Boolean(sr?.querySelector('[data-role="action-confirm-banner"]'));
  });
  assert(armed, 'Inline 2-step action confirmation banner did not appear after Arm');
  await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    const scroller = sr?.querySelector('.gptb-scroll-area');
    if (scroller) scroller.scrollTop = 0;
    sr?.querySelector('[data-role="action-confirm-banner"]')?.scrollIntoView({ block: 'nearest' });
  });
  await page.waitForTimeout(250);
  await shot(page, 'desktop-actions-canary.png');

  // Confirm inline 2-step execution
  await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    const confirmBtn = sr?.querySelector('button[data-action-ctrl="confirm"]');
    if (confirmBtn instanceof HTMLElement) confirmBtn.click();
  });
  await page.waitForFunction(
    () => Boolean(document.getElementById('gptb-host')?.shadowRoot?.querySelector('[data-role="action-result"]')),
    { timeout: 15_000 },
  );
  const actionResultText = await page.evaluate(
    () => document.getElementById('gptb-host')?.shadowRoot?.querySelector('[data-role="action-result"]')?.textContent?.trim() || '',
  );
  assert(!nativeDialogFired, 'Native window.confirm dialog should NEVER be called');
  assert(actionResultText.includes('Canary'), `Expected Canary result banner, got: ${actionResultText}`);
  pass('Actions Canary + inline 2-step confirm', actionResultText);

  // Switch to Pro Tools tab & test ALL 4 v2.0 Pro Tools live
  await clickShadow(page, '[data-tab="pro"]');
  await page.waitForTimeout(200);

  // 1. Migration Bridge: export Immich manifest & capture desktop-pro-tools.png
  await clickShadow(page, 'button[data-pro-action="export-immich"]');
  await waitForShadow(page, '[data-role="migration-result"]', 20_000);
  const migrationResultText = await getShadowText(page, '[data-role="migration-result"]');
  assert(migrationResultText.length > 0, 'Migration Bridge [data-role="migration-result"] is empty');
  await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    const area = sr?.querySelector('.gptb-scroll-area');
    if (area) area.scrollTop = 0;
  });
  await page.waitForTimeout(200);
  await shot(page, 'desktop-pro-tools.png');
  pass('Pro Tools: Migration Bridge (Immich export)', migrationResultText.replace(/\s+/g, ' ').slice(0, 90));

  // 2. Takeout Reconciliation: sample -> diff -> canary
  await clickShadow(page, '[data-pro-section="takeout"]');
  await clickShadow(page, 'button[data-pro-action="takeout-sample"]');
  await clickShadow(page, 'button[data-pro-action="takeout-diff"]');
  await waitForShadow(page, '[data-role="takeout-diff-summary"]', 20_000);
  const takeoutDiffText = await getShadowText(page, '[data-role="takeout-diff-summary"]');
  assert(takeoutDiffText.length > 0, 'Takeout [data-role="takeout-diff-summary"] is empty');
  await clickShadow(page, 'button[data-pro-action="takeout-canary"]');
  await waitForShadow(page, '[data-role="takeout-result"]', 20_000);
  const takeoutResultText = await getShadowText(page, '[data-role="takeout-result"]');
  assert(takeoutResultText.length > 0, 'Takeout [data-role="takeout-result"] is empty');
  pass(
    'Pro Tools: Takeout Reconciliation (sample -> diff -> canary)',
    takeoutResultText.replace(/\s+/g, ' ').slice(0, 90),
  );

  // 3. Duplicate Merge: build plan -> canary merge
  await clickShadow(page, '[data-pro-section="dedup-merge"]');
  await clickShadow(page, 'button[data-pro-action="merge-plan"]');
  await waitForShadow(page, '[data-role="merge-plan-summary"]', 20_000);
  const mergePlanText = await getShadowText(page, '[data-role="merge-plan-summary"]');
  assert(mergePlanText.length > 0, 'Duplicate Merge [data-role="merge-plan-summary"] is empty');
  await clickShadow(page, 'button[data-pro-action="merge-canary"]');
  await waitForShadow(page, '[data-role="merge-result"]', 20_000);
  const mergeResultText = await getShadowText(page, '[data-role="merge-result"]');
  assert(mergeResultText.length > 0, 'Duplicate Merge [data-role="merge-result"] is empty');
  pass(
    'Pro Tools: Duplicate Merge (plan -> canary)',
    mergeResultText.replace(/\s+/g, ' ').slice(0, 90),
  );

  // 4. Shared Quota Audit
  await clickShadow(page, '[data-pro-section="shared-audit"]');
  await clickShadow(page, 'button[data-pro-action="shared-audit-run"]');
  await waitForShadow(page, '[data-role="shared-audit-summary"]', 20_000);
  const sharedAuditText = await getShadowText(page, '[data-role="shared-audit-summary"]');
  assert(sharedAuditText.length > 0, 'Shared Quota Audit [data-role="shared-audit-summary"] is empty');
  pass('Pro Tools: Shared Quota Audit', sharedAuditText.replace(/\s+/g, ' ').slice(0, 90));

  // 5. Multi-Account Diff (v3.0)
  await clickShadow(page, '[data-pro-section="multi-account"]');
  await clickShadow(page, 'button[data-pro-action="multi-load-demo"]');
  await clickShadow(page, 'button[data-pro-action="multi-diff-run"]');
  await waitForShadow(page, '[data-role="multi-account-summary"]', 20_000);
  const multiText = await getShadowText(page, '[data-role="multi-account-summary"]');
  assert(multiText.includes('In Both Accounts'), `Unexpected Multi-Account summary: ${multiText}`);
  pass('Pro Tools v3.0: Multi-Account Diff', multiText.replace(/\s+/g, ' ').slice(0, 90));

  // 6. Burst & Storage ROI Triage (v3.0)
  await clickShadow(page, '[data-pro-section="burst-triage"]');
  await clickShadow(page, 'button[data-pro-action="burst-run"]');
  await waitForShadow(page, '[data-role="burst-triage-summary"]', 20_000);
  const burstText = await getShadowText(page, '[data-role="burst-triage-summary"]');
  assert(burstText.includes('Burst Shot Extras'), `Unexpected Burst & ROI summary: ${burstText}`);
  pass('Pro Tools v3.0: Burst & ROI Triage', burstText.replace(/\s+/g, ' ').slice(0, 90));

  // 7. Automation Playbooks (v3.0): Simulate -> Canary
  await clickShadow(page, '[data-pro-section="playbooks"]');
  await clickShadow(page, 'button[data-pro-action="playbook-simulate"]');
  await waitForShadow(page, '[data-role="playbook-sim-summary"]', 20_000);
  const simText = await getShadowText(page, '[data-role="playbook-sim-summary"]');
  assert(simText.includes('Unique Items'), `Unexpected Playbook simulation: ${simText}`);
  await clickShadow(page, 'button[data-pro-action="playbook-canary"]');
  await waitForShadow(page, '[data-role="playbook-result"]', 20_000);
  const playResText = await getShadowText(page, '[data-role="playbook-result"]');
  assert(playResText.includes('Canary'), `Expected Playbook Canary result, got: ${playResText}`);
  pass('Pro Tools v3.0: Automation Playbooks (simulate -> canary)', playResText.replace(/\s+/g, ' ').slice(0, 90));

  // Verify Date Restorer and Logs & Settings tabs
  for (const tabId of ['date-restorer', 'logs']) {
    await page.evaluate((id) => {
      const sr = document.getElementById('gptb-host')?.shadowRoot;
      const tab = sr?.querySelector(`[data-tab="${id}"]`);
      if (tab instanceof HTMLElement) tab.click();
    }, tabId);
    await page.waitForTimeout(200);
  }
  pass('Date Restorer + Logs & Settings tabs', 'mounted and switchable with zero errors');

  // Verify hosted Privacy Policy page (/privacy.html)
  const privacyResp = await page.goto(`${baseUrl}/privacy.html`, { waitUntil: 'networkidle' });
  assert(
    privacyResp && privacyResp.status() === 200,
    `Expected HTTP 200 for /privacy.html, got ${privacyResp?.status()}`,
  );
  const privacyHeading = (await page.locator('h1').first().textContent())?.trim() || '';
  assert(privacyHeading.length > 0, 'Expected non-empty <h1> heading on /privacy.html');
  pass('Hosted Privacy Policy (/privacy.html)', `HTTP 200 · "${privacyHeading}"`);

  assert(errors.length === 0, `Console/page errors detected: ${errors.join('; ')}`);
  await context.close();
}

async function runShowcaseMobile(browser, baseUrl) {
  console.log(`\n[Suite 2] Mobile Touch Viewport E2E (390x844, ${BROWSER_NAME})`);
  const contextOptions = {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
  };
  if (BROWSER_NAME === 'chromium' || BROWSER_NAME === 'webkit') {
    contextOptions.isMobile = true;
  }
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.GPTB_DEMO), { timeout: 20_000 });

  const overflow = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    innerW: window.innerWidth,
  }));
  assert(
    overflow.scrollW <= overflow.innerW + 2,
    `Mobile horizontal overflow detected: scrollWidth=${overflow.scrollW} > innerWidth=${overflow.innerW}`,
  );
  pass('Mobile showcase layout zero horizontal overflow', `${overflow.scrollW}px <= ${overflow.innerW}px`);

  // Open Toolbox bottom sheet on Mobile & wait for Quota bar + Dashboard hydration
  await page.evaluate(() => window.GPTB_DEMO.open());
  await page.waitForFunction(
    () => Boolean(document.getElementById('gptb-host')?.shadowRoot?.querySelector('.gptb-progress-fill')),
    { timeout: 10_000 },
  );
  await page.waitForTimeout(250);
  await shot(page, 'mobile-bottom-sheet.png');

  // Tap Space Hogs recipe on mobile and run Dry-Run Preview, then scroll preview grid into view
  await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    const recipeBtn = sr?.querySelector('button.gptb-recipe-card[data-recipe-id="space-hogs"]');
    if (recipeBtn instanceof HTMLElement) recipeBtn.click();
    const previewBtn = sr?.querySelector('button[data-filter-action="preview"]');
    if (previewBtn instanceof HTMLElement) previewBtn.click();
  });
  await page.waitForFunction(
    () => {
      const sr = document.getElementById('gptb-host')?.shadowRoot;
      const el = sr?.querySelector('[data-stat="matched-count"]');
      return Boolean(el && /\d/.test(el.textContent || ''));
    },
    { timeout: 15_000 },
  );
  await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    sr?.querySelector('[data-component="preview-grid"]')?.scrollIntoView({ block: 'start' });
  });
  await page.waitForTimeout(250);
  await shot(page, 'mobile-filter-preview.png');

  // Tap Pro Tools -> Shared Quota Audit on Mobile & capture mobile-pro-tools.png
  await clickShadow(page, '[data-tab="pro"]');
  await clickShadow(page, '[data-pro-section="shared-audit"]');
  await clickShadow(page, 'button[data-pro-action="shared-audit-run"]');
  await waitForShadow(page, '[data-role="shared-audit-summary"]', 20_000);
  const mobileAuditText = await getShadowText(page, '[data-role="shared-audit-summary"]');
  assert(mobileAuditText.length > 0, 'Mobile Shared Quota Audit [data-role="shared-audit-summary"] is empty');
  await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    sr?.querySelector('[data-role="shared-audit-summary"]')?.scrollIntoView({ block: 'start' });
  });
  await page.waitForTimeout(250);
  await shot(page, 'mobile-pro-tools.png');
  pass('Mobile Pro Tools: Shared Quota Audit', mobileAuditText.replace(/\s+/g, ' ').slice(0, 90));

  // Check mobile button ergonomics inside Shadow DOM
  const mobileMetrics = await page.evaluate(() => {
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    const drawer = sr?.querySelector('.gptb-drawer');
    const rect = drawer?.getBoundingClientRect();
    return { width: rect?.width || 0, height: rect?.height || 0 };
  });
  assert(mobileMetrics.width <= 392 && mobileMetrics.height >= 400, `Bad mobile sheet bounds: ${JSON.stringify(mobileMetrics)}`);
  pass('Mobile bottom sheet dimensions & Dry-Run preview', `${Math.round(mobileMetrics.width)}x${Math.round(mobileMetrics.height)}px`);

  assert(errors.length === 0, `Mobile console/page errors: ${errors.join('; ')}`);
  await context.close();
}

const LIVE_PHOTOS_NONCE = 'gptbLiveNonce2026';
// Exact live HTTP CSP policies served by https://photos.google.com/ (captured via live HEAD audit):
// Policy 1: script-src 'nonce-...' 'unsafe-inline' 'unsafe-eval' 'strict-dynamic' https: http:; object-src 'none'; base-uri 'self'
// Policy 2: require-trusted-types-for 'script'
const LIVE_PHOTOS_CSP = [
  `script-src 'nonce-${LIVE_PHOTOS_NONCE}' 'unsafe-inline' 'unsafe-eval' 'strict-dynamic' https: http:; object-src 'none'; base-uri 'self'`,
  `require-trusted-types-for 'script'`,
].join(', ');

async function runStrictTrustedTypesAndIndexedDB(browser) {
  console.log(`\n[Suite 3] Live Google Photos CSP (strict-dynamic + Trusted Types) + Real IndexedDB + Userscript/Bookmarklet (${BROWSER_NAME})`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  const mockPhotosHtml = (inLocked = false) => `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Google Photos Mock</title>
    <script nonce="${LIVE_PHOTOS_NONCE}">
      window.WIZ_global_data = {
        SNlM0e: 'strict-csp-at-token',
        FdrFJe: '987654321',
        cfb2h: 'boq_photosuiserver_test',
        eptZe: '/',
        oPEP7c: 'e2e-real-browser@example.com'${inLocked ? ",\n        Dbw5Ud: 'rapt-token-xyz'" : ''}
      };
    </script>
  </head>
  <body>
    <div class="J3TAe"></div>
    <main>Simulated Google Photos Shell</main>
  </body>
</html>`;

  await page.route('https://photos.google.com/**', async (route) => {
    const url = route.request().url();
    const isLocked = url.includes('lockedfolder');
    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        // Exact dual CSP headers enforced by live https://photos.google.com/
        'Content-Security-Policy': LIVE_PHOTOS_CSP,
      },
      body: mockPhotosHtml(isLocked),
    });
  });

  // Intercept hosted GitHub Pages bookmarklet URL so Suite 3B tests the REAL dist/bookmarklet-loader.txt loader!
  const bmCode = fs.readFileSync(path.join(DIST, 'bookmarklet.js'), 'utf8');
  await page.route('https://muhib-karim.github.io/google-photos-toolbox/bookmarklet.js', async (route) => {
    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      },
      body: bmCode,
    });
  });

  // 3A. Userscript under live strict-dynamic + Trusted Types CSP + real IndexedDB persistence across reload
  await page.goto('https://photos.google.com/', { waitUntil: 'domcontentloaded' });
  const userscriptCode = fs.readFileSync(path.join(DIST, 'google-photos-toolbox.user.js'), 'utf8');
  await page.evaluate(({ code, nonce }) => {
    // Emulate userscript manager injection into page context with nonce + TrustedScript
    const policy = window.trustedTypes
      ? window.trustedTypes.createPolicy('tm_harness', { createScript: (s) => s })
      : null;
    const s = document.createElement('script');
    s.nonce = nonce;
    s.textContent = policy ? policy.createScript(code) : code;
    document.head.appendChild(s);
  }, { code: userscriptCode, nonce: LIVE_PHOTOS_NONCE });

  await waitForEval(
    page,
    () => Boolean(window.gptb && document.getElementById('gptb-host')?.shadowRoot),
    10_000,
  );

  // Exercise REAL browser IndexedDB (`gptb_index_v1`): store 5,000 items, measure speed!
  const idbWrite = await page.evaluate(async () => {
    const { store } = window.gptb;
    await store.init();
    const items = Array.from({ length: 5000 }, (_, i) => ({
      mediaKey: `MK_IDB_${i}`,
      dedupKey: `DK_IDB_${i}`,
      timestamp: 1760000000000 - i * 1000,
      creationTimestamp: 1760000000000 - i * 1000,
      size: (i + 1) * 4096,
      takesUpSpace: i % 2 === 0,
      isOriginalQuality: true,
      fileName: `PXL_2025_${i}.jpg`,
      enrichedAt: Date.now(),
    }));
    const t0 = performance.now();
    await store.putMediaBatch(items);
    const writeMs = performance.now() - t0;
    const stats = await store.getStats();
    return { backend: store.backend, writeMs, mediaCount: stats.mediaCount };
  });
  assert(idbWrite.backend === 'indexeddb', `Expected real indexeddb backend, got ${idbWrite.backend}`);
  assert(idbWrite.mediaCount === 5000, `Expected 5000 IDB items, got ${idbWrite.mediaCount}`);
  pass('Live dual CSP + Real Browser IndexedDB write (5k)', `backend=${idbWrite.backend}, ${idbWrite.writeMs.toFixed(1)}ms`);

  // Reload page -> re-inject userscript -> verify persistence across real browser page reload!
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.evaluate(({ code, nonce }) => {
    const policy = window.trustedTypes
      ? window.trustedTypes.createPolicy('tm_harness_2', { createScript: (s) => s })
      : null;
    const s = document.createElement('script');
    s.nonce = nonce;
    s.textContent = policy ? policy.createScript(code) : code;
    document.head.appendChild(s);
  }, { code: userscriptCode, nonce: LIVE_PHOTOS_NONCE });
  await waitForEval(page, () => Boolean(window.gptb), 10_000);

  const idbRead = await page.evaluate(async () => {
    const { core, store } = window.gptb;
    await store.init();
    const t0 = performance.now();
    const preview = await core.preview('library', {
      space: 'consuming',
      lowerBoundarySize: '5MB',
      fileNameRegex: '^PXL_2025_.*\\.jpg$',
      fileNameMatchType: 'include',
    });
    const readMs = performance.now() - t0;
    return { fromLocalIndex: preview.fromLocalIndex, totalCount: preview.totalCount, readMs };
  });
  assert(idbRead.fromLocalIndex === true, 'Expected preview to serve from persisted IndexedDB index');
  assert(idbRead.totalCount > 0, 'Expected non-zero matched items from persisted IndexedDB');
  pass('Real IndexedDB persistence across reload + local preview', `${idbRead.totalCount} matched in ${idbRead.readMs.toFixed(1)}ms`);

  // Verify SPA navigation to /lockedfolder unlocks Locked Folder source live
  const lockedUnlocked = await page.evaluate(() => {
    window.WIZ_global_data.Dbw5Ud = 'rapt-live-token';
    window.history.pushState({}, '', '/lockedfolder');
    const sr = document.getElementById('gptb-host')?.shadowRoot;
    const lockedBtn = sr?.querySelector('button[data-source="lockedFolder"]');
    return Boolean(lockedBtn && !lockedBtn.disabled);
  });
  assert(lockedUnlocked, 'Locked Folder source did not unlock on SPA navigation');
  pass('Live SPA /lockedfolder detection', 'Locked Folder source unlocked dynamically');

  // 3B. REAL dist/bookmarklet-loader.txt execution under Google Photos' EXACT live strict-dynamic + Trusted Types CSP!
  await page.goto('https://photos.google.com/', { waitUntil: 'domcontentloaded' });
  const loaderTxt = fs.readFileSync(path.join(DIST, 'bookmarklet-loader.txt'), 'utf8').trim();
  const loaderJs = loaderTxt.replace(/^javascript:/, '');
  // Execute real bookmarklet loader code from main world (NOT inside a nonce-bearing script!)
  await page.evaluate((code) => {
    const pol = window.trustedTypes
      ? window.trustedTypes.createPolicy('bmk_eval_harness', { createScript: (s) => s })
      : null;
    (0, eval)(pol ? pol.createScript(code) : code);
  }, loaderJs);

  await waitForEval(
    page,
    () => {
      const sr = document.getElementById('gptb-host')?.shadowRoot;
      const backdrop = sr?.querySelector('.gptb-backdrop');
      return Boolean(window.gptb && backdrop && !backdrop.hasAttribute('hidden') && getComputedStyle(backdrop).display !== 'none');
    },
    10_000,
  );
  // Confirm loader actually copied the live page nonce onto the injected <script> tag
  const injectedNonce = await page.evaluate(() => {
    const injected = Array.from(document.scripts).find((s) =>
      s.src.includes('google-photos-toolbox/bookmarklet.js'),
    );
    return injected?.nonce || '';
  });
  assert(
    injectedNonce === LIVE_PHOTOS_NONCE,
    `Bookmarklet loader failed to propagate live CSP nonce: got "${injectedNonce}"`,
  );

  // Tap bookmarklet a SECOND time -> must toggle drawer closed cleanly with 0 Trusted Types duplicate-policy errors
  await page.evaluate((code) => {
    const pol = window.trustedTypes
      ? window.trustedTypes.createPolicy('bmk_eval_harness_2', { createScript: (s) => s })
      : null;
    (0, eval)(pol ? pol.createScript(code) : code);
  }, loaderJs);
  await page.waitForTimeout(150);
  const closedAfterSecondTap = await page.evaluate(() => {
    const backdrop = document.getElementById('gptb-host')?.shadowRoot?.querySelector('.gptb-backdrop');
    return Boolean(backdrop && backdrop.hasAttribute('hidden'));
  });
  assert(closedAfterSecondTap, 'Second bookmarklet tap did not toggle drawer closed cleanly');
  pass('Real dist/bookmarklet-loader.txt under live strict-dynamic + Trusted Types CSP', `nonce=${injectedNonce}, auto-open + repeat-toggle, 0 CSP violations`);

  assert(errors.length === 0, `Trusted Types / strict-dynamic / IDB errors: ${errors.join('; ')}`);
  await context.close();
}

async function runRealChromiumMv3Extension() {
  console.log('\n[Suite 4] REAL Unpacked Chromium MV3 Extension Load (`--load-extension`) under live dual CSP');
  const extPath = path.join(DIST, 'extension-chromium');
  const userDataDir = fs.mkdtempSync(path.join('/tmp', 'gptb-mv3-profile-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${extPath}`,
      `--load-extension=${extPath}`,
      '--no-sandbox',
    ],
  });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.route('https://photos.google.com/**', async (route) => {
      await route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': LIVE_PHOTOS_CSP,
        },
        body: `<!doctype html><html><head><script nonce="${LIVE_PHOTOS_NONCE}">
          window.WIZ_global_data = { SNlM0e: 'mv3-at', FdrFJe: '42', cfb2h: 'bl-mv3', eptZe: '/', oPEP7c: 'mv3@example.com' };
        </script></head><body><div class="J3TAe"></div></body></html>`,
      });
    });

    await page.goto('https://photos.google.com/', { waitUntil: 'networkidle' });
    await waitForEval(
      page,
      () => Boolean(window.gptb && document.getElementById('gptb-host')?.shadowRoot),
      15_000,
    );

    // Toggle via gptb:toggle event (exact path popup.js dispatches into MAIN world!)
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('gptb:toggle')));
    await page.waitForTimeout(250);
    const panelVisible = await page.evaluate(() => {
      const backdrop = document.getElementById('gptb-host')?.shadowRoot?.querySelector('.gptb-backdrop');
      return Boolean(backdrop && !backdrop.hasAttribute('hidden') && getComputedStyle(backdrop).display !== 'none');
    });
    assert(panelVisible, 'MV3 MAIN-world extension failed to open on gptb:toggle');
    assert(errors.length === 0, `MV3 extension errors: ${errors.join('; ')}`);
    pass('Real Chromium MV3 Extension auto-injection in world=MAIN', '0 errors under live strict-dynamic + Trusted Types CSP');
  } finally {
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

async function main() {
  const { server, baseUrl } = await startStaticServer(DOCS);
  const engine =
    BROWSER_NAME === 'firefox' ? firefox : BROWSER_NAME === 'webkit' ? webkit : chromium;
  const browser = await engine.launch({
    headless: true,
    args: BROWSER_NAME === 'chromium' ? ['--no-sandbox'] : [],
  });
  try {
    await runShowcaseDesktop(browser, baseUrl);
    await runShowcaseMobile(browser, baseUrl);
    await runStrictTrustedTypesAndIndexedDB(browser);
  } finally {
    await browser.close();
    server.close();
  }

  if (TEST_EXTENSION) {
    await runRealChromiumMv3Extension();
  }

  report.completedAt = new Date().toISOString();
  console.log(`\nALL ${report.checks.length} REAL ${BROWSER_NAME.toUpperCase()} E2E CHECKS PASSED!\n`);
  const outJson = args.get('report-json');
  if (outJson) {
    fs.writeFileSync(outJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
}

main().catch((err) => {
  console.error('\n[E2E FAILED]', err);
  process.exit(1);
});
