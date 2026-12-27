import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { LlmClient, LlmCredentialBlockerError } from './llm-client.mjs';
import { captureObservation, formatObservationForPrompt } from './observer.mjs';
import { getPersona } from './personas.mjs';
import {
  createTempQaFixtures,
  injectUserscriptUnderCsp,
  LIVE_PHOTOS_NONCE,
  resolveChromiumExtensionId,
  runBookmarkletLoaderUnderCsp,
  setupMockPhotosEnvironment,
  startStaticDocsServer,
} from './surfaces.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(REPO_ROOT, 'docs');
const DIST_DIR = path.join(REPO_ROOT, 'dist');

function parseArgs(argv) {
  const out = {};
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 2) out[arg.slice(2, eq)] = arg.slice(eq + 1);
    else out[arg.slice(2)] = 'true';
  }
  return out;
}

function buildSystemPrompt(persona) {
  const specialActions = [];
  if (persona.surface === 'userscript-bookmarklet') {
    specialActions.push(
      '{"type":"set_mock_empty","empty":false}',
      '{"type":"set_rpc_failure","mode":"none|http_429|http_500"}',
      '{"type":"trigger_bookmarklet","failNetwork":false}',
    );
  }
  if (persona.surface === 'extension-chromium' || persona.surface === 'userscript-bookmarklet') {
    specialActions.push('{"type":"upload_fixture","ref":"e1","fixture":"malformed-takeout.json|wrong-account-date-restore.json|valid-date-restore.json"}');
  }
  if (persona.surface === 'extension-firefox') {
    specialActions.push('{"type":"open_photos_surface"}');
  }

  return [
    'You are an autonomous end-user QA tester operating a real browser to verify Google Photos Toolbox from a real human user perspective.',
    `Persona: ${persona.title} (${persona.id}) | Browser=${persona.browser} | Viewport=${persona.viewport.width}x${persona.viewport.height} | Locale=${persona.locale} | Theme=${persona.colorScheme} | Dir=${persona.dir} | RootFont=${persona.rootFontSizePx}px | KeyboardOnly=${persona.keyboardOnly}`,
    '',
    'END-USER MISSION:',
    persona.goal,
    '',
    'RULES:',
    '- Act strictly from what a real user sees in the UI, screenshot, banners, and UX Telemetry. NEVER invent fake successes.',
    '- Look actively for: confusing navigation, dead ends, missing inline feedback (e.g. validation errors sent only to a hidden Logs tab instead of where the user clicked), horizontal overflow, clipped text, tiny touch targets (<40px on mobile), broken 200% text scaling, broken RTL alignment, violated reduced-motion, contrast issues, unlabeled controls, console/CSP errors, or recovery failures.',
    '- Stay strictly within the app under test (Showcase, Privacy Policy, Extension popup, or photos.google.com). NEVER click external third-party links (GitHub, BuyMeACoffee, etc.).',
    '- Leave "issues_noticed": [] unless you observed an actual concrete failure, error, blocked flow, or UX telemetry flag on this step. NEVER put passing checks or "works as expected" statements inside "issues_noticed".',
    '- Report EVERY concrete bug you observe in "issues_noticed" with exact repro steps. Only report actual observed issues (do NOT speculate).',
    '- If you get genuinely stuck and cannot figure out how to complete a flow as a user, call action {"type":"give_up_confused","reason":"...","step_stuck_on":"..."}.',
    '- When all requested journeys are complete, call {"type":"finish_journey","completed":true,"summary":"...","key_observations":["..."]}.',
    '- NEVER click a control already marked SELECTED or DISABLED, and NEVER click the same ref twice in a row. When DrawerOpen=true, interact with controls inside the drawer (marked "sh"), then close it or call finish_journey once goals are tested.',
    '',
    'Respond with ONE JSON object matching this schema:',
    '{',
    '  "thought": "short 1-2 sentence user thought",',
    '  "issues_noticed": [',
    '    {',
    '      "title": "concise issue title",',
    '      "severity": "critical|high|medium|low",',
    '      "category": "broken_flow|missing_feedback|layout_overflow|accessibility|i18n_rtl|text_scaling|theme_contrast|error_recovery|confusing_ux|console_csp_error",',
    '      "expected": "what user expects",',
    '      "actual": "what actually happened or UX telemetry observed",',
    '      "repro_steps": ["step 1", "step 2"]',
    '    }',
    '  ],',
    '  "action": <ONE OF>',
    '    {"type":"click","ref":"e1","label":"button name"}',
    '    {"type":"fill","ref":"e1","text":"value"}',
    '    {"type":"select","ref":"e1","value":"optionValueOrLabel"}',
    '    {"type":"check","ref":"e1","checked":true}',
    '    {"type":"press_key","key":"Tab"}  // key: Tab, Shift+Tab, Enter, Space, Escape, ArrowRight, or ArrowLeft',
    '    {"type":"scroll","direction":"down","target":"page"}  // direction: down or up; target: page or drawer',
    '    {"type":"navigate","url":"/privacy.html"}',
    '    {"type":"go_back"} | {"type":"go_forward"} | {"type":"reload"}',
    '    {"type":"set_offline","offline":true}  // true or false',
    ...(specialActions.length ? specialActions.map((s) => `    ${s}`) : []),
    '    {"type":"finish_journey","completed":true,"summary":"...","key_observations":["..."]}',
    '    {"type":"give_up_confused","reason":"...","step_stuck_on":"..."}',
    '}',
  ].join('\n');
}

async function applyPersonaEnvToPage(page, persona) {
  if (persona.dir === 'rtl' || persona.rootFontSizePx !== 16) {
    await page.addInitScript(({ dir, fontSizePx }) => {
      const applyOverrides = () => {
        const root = document.documentElement;
        if (!root) return;
        if (dir === 'rtl') root.setAttribute('dir', 'rtl');
        if (fontSizePx && fontSizePx !== 16) root.style.fontSize = `${fontSizePx}px`;
      };
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', applyOverrides, { once: true });
      }
      applyOverrides();
    }, { dir: persona.dir, fontSizePx: persona.rootFontSizePx });
  }
}

async function ensureImmediateOverrides(page, persona) {
  if (persona.dir === 'rtl' || persona.rootFontSizePx !== 16) {
    await page.evaluate(({ dir, fontSizePx }) => {
      if (dir === 'rtl') document.documentElement.setAttribute('dir', 'rtl');
      if (fontSizePx && fontSizePx !== 16) document.documentElement.style.fontSize = `${fontSizePx}px`;
    }, { dir: persona.dir, fontSizePx: persona.rootFontSizePx }).catch(() => {});
  }
}

function attachPageDiagnostics(page, runtimeErrors, getScopeOpts = null) {
  if (page.__qaDiagAttached) return;
  page.__qaDiagAttached = true;
  const inScope = () => !getScopeOpts || isInScopeUrl(page.url(), getScopeOpts());
  page.on('pageerror', (err) => {
    if (!inScope()) return;
    runtimeErrors.push({ type: 'pageerror', message: err.message, url: page.url(), ts: new Date().toISOString() });
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error' && inScope()) {
      runtimeErrors.push({ type: 'console.error', message: msg.text(), url: page.url(), ts: new Date().toISOString() });
    }
  });
  page.on('requestfailed', (req) => {
    if (!inScope()) return;
    const errText = req.failure()?.errorText || 'failed';
    // Ignore intentional abort during offline or CDN-failure test
    runtimeErrors.push({ type: 'requestfailed', message: `${req.method()} ${req.url()} -> ${errText}`, url: page.url(), ts: new Date().toISOString() });
  });
}

function isInScopeUrl(rawUrl, { baseDocsUrl = '', extId = null } = {}) {
  if (!rawUrl || rawUrl === 'about:blank') return true;
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.origin === 'https://photos.google.com') return true;
  if (u.protocol === 'chrome-extension:' && extId && u.host === extId) return true;
  if (u.protocol === 'file:' && (u.pathname.includes('/extension-firefox/') || u.pathname.includes('\\extension-firefox\\'))) {
    return true;
  }
  if (baseDocsUrl) {
    try {
      const base = new URL(baseDocsUrl);
      if (u.origin === base.origin) {
        if (!base.hostname.endsWith('.github.io')) return true;
        const prefix = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`;
        const barePrefix = prefix.slice(0, -1);
        return u.pathname === barePrefix || u.pathname.startsWith(prefix);
      }
    } catch {
      // ignore invalid baseDocsUrl
    }
  }
  return false;
}

async function waitForDrawerIdle(page, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const busy = await page.evaluate(() => {
      const sr = document.getElementById('gptb-host')?.shadowRoot;
      if (!sr) return false;
      if (sr.querySelector('[data-role="status-pill"][data-state="busy"]')) return true;
      return Boolean(
        sr.querySelector(
          '.gptb-drawer [data-dash-action]:disabled, .gptb-drawer [data-pro-action="migration-preflight"]:disabled, .gptb-drawer [data-pro-action="export-immich"]:disabled, .gptb-drawer [data-pro-action="takeout-diff"]:disabled, .gptb-drawer [data-pro-action="merge-plan"]:disabled, .gptb-drawer [data-pro-action="shared-audit-run"]:disabled, .gptb-drawer [data-pro-action="multi-diff-run"]:disabled, .gptb-drawer [data-pro-action="burst-run"]:disabled, .gptb-drawer [data-pro-action="playbook-toggle-json"]:disabled',
        ),
      );
    }).catch(() => false);
    if (!busy) return;
    await page.waitForTimeout(150);
  }
}

async function resolveControlLocator(page, ref, realCtrl) {
  const direct = page.locator(`[data-qa-ref="${ref}"]`).first();
  if ((await direct.count().catch(() => 0)) > 0) return direct;
  if (!realCtrl) return direct;

  const restamped = await page.evaluate(({ refArg, ctrl }) => {
    const isVisible = (el) => {
      if (!(el instanceof Element) || el.closest('[hidden]')) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number.parseFloat(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };
    const sr = document.getElementById('gptb-host')?.shadowRoot || null;
    const roots = ctrl.inShadow ? (sr ? [sr] : []) : [document];
    const attrNames = [
      'data-pro-action',
      'data-pro-section',
      'data-tab',
      'data-dash-action',
      'data-action-ctrl',
      'data-dr-action',
      'data-action',
      'data-role',
    ];

    for (const root of roots) {
      if (ctrl.dataAction) {
        if (typeof root.getElementById === 'function') {
          const byId = root.getElementById(ctrl.dataAction);
          if (byId && isVisible(byId) && !byId.disabled) {
            byId.setAttribute('data-qa-ref', refArg);
            return true;
          }
        }
        for (const attr of attrNames) {
          const sel = `[${attr}="${CSS.escape(ctrl.dataAction)}"]`;
          for (const candidate of root.querySelectorAll(sel)) {
            if (isVisible(candidate) && !candidate.disabled) {
              candidate.setAttribute('data-qa-ref', refArg);
              return true;
            }
          }
        }
      }
      const tagSel = ctrl.tag || 'button,a,input,select,textarea,[role="button"],[role="tab"]';
      const targetName = String(ctrl.name || '').trim();
      for (const candidate of root.querySelectorAll(tagSel)) {
        if (!isVisible(candidate) || candidate.disabled) continue;
        const candName = (
          candidate.getAttribute('aria-label') ||
          candidate.getAttribute('title') ||
          candidate.getAttribute('placeholder') ||
          candidate.textContent ||
          ''
        ).replace(/\s+/g, ' ').trim().slice(0, 72);
        if (targetName && candName === targetName) {
          candidate.setAttribute('data-qa-ref', refArg);
          return true;
        }
      }
    }
    return false;
  }, { refArg: ref, ctrl: realCtrl }).catch(() => false);

  return restamped ? page.locator(`[data-qa-ref="${ref}"]`).first() : direct;
}

async function executeBrowserAction({
  action,
  page,
  context,
  persona,
  baseDocsUrl,
  scopeOpts,
  onOffOriginBlocked,
  mockState,
  fixtures,
  setUserscriptAutoInject,
  switchActivePage,
  realCtrl = null,
  realLabel = '',
}) {
  const type = String(action?.type || '').trim();
  const locatorForRef = (ref) => resolveControlLocator(page, ref, realCtrl);

  if (type === 'click') {
    const loc = await locatorForRef(action.ref);
    await loc.waitFor({ state: 'visible', timeout: 5000 });
    const href = await loc.evaluate((el) => (el.tagName?.toLowerCase() === 'a' ? el.href || '' : '')).catch(() => '');
    if (href && !isInScopeUrl(href, scopeOpts)) {
      onOffOriginBlocked?.();
      return `Skipped off-origin external link (${href}) — staying within app under test`;
    }
    await loc.scrollIntoViewIfNeeded().catch(() => {});
    if (persona.keyboardOnly) {
      await loc.press('Enter', { timeout: 4000 });
      await page.waitForTimeout(300);
      await waitForDrawerIdle(page, 2500);
      return `Keyboard-activated ${action.ref} (${realLabel || action.label || ''})`;
    }
    await loc.click({ timeout: 5000 });
    await new Promise((r) => setTimeout(r, 450));
    await waitForDrawerIdle(page, 2500);
    return `Clicked ${action.ref} (${realLabel || action.label || ''})`;
  }

  if (type === 'fill') {
    const loc = await locatorForRef(action.ref);
    await loc.waitFor({ state: 'visible', timeout: 5000 });
    await loc.fill(String(action.text ?? ''), { timeout: 5000 });
    await page.waitForTimeout(200);
    return `Filled ${action.ref} with ${String(action.text ?? '').length} chars`;
  }

  if (type === 'select') {
    const loc = await locatorForRef(action.ref);
    await loc.waitFor({ state: 'visible', timeout: 5000 });
    const val = String(action.value ?? '');
    try {
      await loc.selectOption({ value: val }, { timeout: 3000 });
    } catch {
      await loc.selectOption({ label: val }, { timeout: 3000 });
    }
    await page.waitForTimeout(250);
    return `Selected "${val}" on ${action.ref}`;
  }

  if (type === 'check') {
    const loc = await locatorForRef(action.ref);
    await loc.waitFor({ state: 'visible', timeout: 5000 });
    if (action.checked) await loc.check({ timeout: 4000 });
    else await loc.uncheck({ timeout: 4000 });
    await page.waitForTimeout(200);
    return `Set checkbox ${action.ref} -> ${Boolean(action.checked)}`;
  }

  if (type === 'press_key') {
    const rawKey = String(action.key || 'Tab').split('|')[0].trim() || 'Tab';
    const key = rawKey.toLowerCase() === 'space' ? ' ' : rawKey;
    await page.keyboard.press(key);
    await page.waitForTimeout(250);
    return `Pressed key ${key}`;
  }

  if (type === 'scroll') {
    const dirStr = String(action.direction || 'down').split('|')[0].trim().toLowerCase();
    const targetStr = String(action.target || 'page').split('|')[0].trim().toLowerCase();
    const dir = dirStr === 'up' ? -500 : 500;
    if (targetStr === 'drawer') {
      await page.evaluate((delta) => {
        const scroller = document.getElementById('gptb-host')?.shadowRoot?.querySelector('.gptb-scroll-area');
        if (scroller) scroller.scrollTop += delta;
      }, dir);
    } else {
      await page.evaluate((delta) => window.scrollBy(0, delta), dir);
    }
    await page.waitForTimeout(200);
    return `Scrolled ${targetStr} ${dirStr === 'up' ? 'up' : 'down'}`;
  }

  if (type === 'navigate') {
    const raw = String(action.url || '/');
    const resolved = raw.startsWith('http')
      ? raw
      : raw.startsWith('#')
        ? `${page.url().split('#')[0]}${raw}`
        : new URL(raw, page.url().startsWith('https://photos.google.com') ? 'https://photos.google.com/' : baseDocsUrl).href;
    if (!isInScopeUrl(resolved, scopeOpts)) {
      onOffOriginBlocked?.();
      return `Blocked off-origin navigation (${resolved}) — staying within app under test`;
    }
    const resp = await page.goto(resolved, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    if (resp && resp.status() === 404 && persona.surface === 'web-showcase' && baseDocsUrl) {
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(async () => {
        await page.goto(baseDocsUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
      });
      await ensureImmediateOverrides(page, persona);
      return `404 Not Found for ${raw} (returned to Showcase; click visible controls instead of inventing URLs)`;
    }
    await ensureImmediateOverrides(page, persona);
    await page.waitForTimeout(450);
    return `Navigated to ${resolved}`;
  }

  if (type === 'go_back') {
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
    await ensureImmediateOverrides(page, persona);
    await page.waitForTimeout(400);
    return `Went back -> ${page.url()}`;
  }

  if (type === 'go_forward') {
    await page.goForward({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
    await ensureImmediateOverrides(page, persona);
    await page.waitForTimeout(400);
    return `Went forward -> ${page.url()}`;
  }

  if (type === 'reload') {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
    await ensureImmediateOverrides(page, persona);
    await page.waitForTimeout(500);
    return `Reloaded ${page.url()}`;
  }

  if (type === 'set_offline') {
    const offline = Boolean(action.offline);
    await context.setOffline(offline);
    await page.waitForTimeout(250);
    return `Network offline=${offline}`;
  }

  if (type === 'set_mock_empty' && mockState) {
    mockState.emptyLibrary = Boolean(action.empty);
    return `Mock library empty=${mockState.emptyLibrary}`;
  }

  if (type === 'set_rpc_failure' && mockState) {
    mockState.rpcFailureMode = ['none', 'http_429', 'http_500'].includes(action.mode) ? action.mode : 'none';
    return `Mock RPC failure mode=${mockState.rpcFailureMode}`;
  }

  if (type === 'upload_fixture') {
    const fname = String(action.fixture || '');
    const filePath = fixtures.files[fname];
    if (!filePath) throw new Error(`Unknown QA fixture: ${fname}`);
    const loc = await locatorForRef(action.ref);
    await loc.setInputFiles(filePath);
    await page.waitForTimeout(350);
    return `Uploaded fixture ${fname} to ${action.ref}`;
  }

  if (type === 'trigger_bookmarklet' && mockState) {
    setUserscriptAutoInject(false);
    const failNet = Boolean(action.failNetwork);
    mockState.bookmarkletFailMode = failNet ? 'fail' : 'ok';
    await page.goto('https://photos.google.com/', { waitUntil: 'domcontentloaded' });
    await runBookmarkletLoaderUnderCsp(page, DIST_DIR);
    await page.waitForTimeout(1000);
    const opened = await page.evaluate(() => Boolean(window.gptb && document.getElementById('gptb-host')?.shadowRoot));
    if (!failNet && opened) {
      await runBookmarkletLoaderUnderCsp(page, DIST_DIR);
      await page.waitForTimeout(250);
      const hiddenAfterSecond = await page.evaluate(() => Boolean(document.getElementById('gptb-host')?.shadowRoot?.querySelector('.gptb-backdrop')?.hasAttribute('hidden')));
      return `Bookmarklet injected=${opened}, second-tap toggled hidden=${hiddenAfterSecond}`;
    }
    return `Bookmarklet (failNetwork=${failNet}) injected=${opened}`;
  }

  if (type === 'open_photos_surface' && persona.surface === 'extension-firefox') {
    const p2 = await context.newPage();
    await p2.goto('https://photos.google.com/', { waitUntil: 'domcontentloaded' });
    const contentMain = fs.readFileSync(path.join(DIST_DIR, 'extension-firefox/content-main.js'), 'utf8');
    await p2.evaluate(({ code, nonce }) => {
      const pol = window.trustedTypes
        ? window.trustedTypes.createPolicy('ff_ext_qa', { createScript: (s) => s })
        : null;
      const s = document.createElement('script');
      s.nonce = nonce;
      s.textContent = pol ? pol.createScript(code) : code;
      document.head.appendChild(s);
    }, { code: contentMain, nonce: LIVE_PHOTOS_NONCE });
    await p2.waitForFunction(() => Boolean(window.gptb && document.getElementById('gptb-host')?.shadowRoot), { timeout: 10_000 });
    switchActivePage(p2);
    return 'Opened https://photos.google.com/ with Firefox extension content-main.js';
  }

  throw new Error(`Unsupported action type: ${type}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const personaId = args.persona || process.env.QA_PERSONA;
  const persona = getPersona(personaId);
  if (!persona) {
    console.error(`Unknown persona: ${personaId}`);
    process.exit(2);
  }

  const outDir = path.resolve(args['out-dir'] || path.join(__dirname, 'artifacts', persona.id));
  const shotsDir = path.join(outDir, 'screenshots');
  const videoDir = path.join(outDir, 'videos');
  fs.mkdirSync(shotsDir, { recursive: true });
  fs.mkdirSync(videoDir, { recursive: true });

  const targetUrlOverride = (args['target-url'] || process.env.TARGET_URL || '').trim();
  const fixtures = createTempQaFixtures();
  const runtimeErrors = [];
  const rawIssues = [];
  const history = [];
  const telemetryLog = [];

  let staticServer = null;
  let browser = null;
  let context = null;
  let tempProfileDir = null;
  let llm = null;

  const result = {
    personaId: persona.id,
    title: persona.title,
    os: process.platform,
    runnerOs: process.env.RUNNER_OS || os.platform(),
    browser: persona.browser,
    surface: persona.surface,
    viewport: persona.viewport,
    locale: persona.locale,
    colorScheme: persona.colorScheme,
    dir: persona.dir,
    rootFontSizePx: persona.rootFontSizePx,
    reducedMotion: persona.reducedMotion,
    keyboardOnly: persona.keyboardOnly,
    startedAt: new Date().toISOString(),
    completedAt: null,
    targetUrl: null,
    llmBlocked: false,
    llmBlockerDetail: null,
    harnessError: null,
    journeyCompleted: false,
    journeySummary: '',
    gaveUpConfused: false,
    giveUpDetail: null,
    stepsTaken: 0,
    successfulActions: 0,
    offOriginBlockedCount: 0,
    budgetExhausted: false,
    everOpenedDrawer: false,
    visitedTabs: [],
    llmProvider: null,
    visionSupported: false,
    llmStats: null,
    rawIssues,
    runtimeErrors,
    telemetrySummary: {
      maxDocOverflowPx: 0,
      maxDrawerOverflowPx: 0,
      clippedEvents: [],
      undersizedTouchCountMax: 0,
      undersizedTouchSamples: [],
      unlabeledControlsSeen: [],
      ignoredRootFontScale: false,
      shadowIgnoredRtl: false,
      reducedMotionViolated: false,
      lowContrastSamples: [],
    },
    screenshots: [],
  };

  try {
    llm = new LlmClient();
    result.llmProvider = llm.config.provider;
    result.visionSupported = llm.config.supportsVision;
    if (persona.staggerMs > 0 && llm.config.provider !== 'ollama') {
      await new Promise((r) => setTimeout(r, persona.staggerMs));
    }

    let baseDocsUrl = targetUrlOverride;
    if (!baseDocsUrl && persona.surface === 'web-showcase') {
      const srv = await startStaticDocsServer(DOCS_DIR, { slowMs: persona.slowNetworkMs });
      staticServer = srv.server;
      baseDocsUrl = srv.baseUrl;
    }

    const engine = persona.browser === 'firefox' ? firefox : persona.browser === 'webkit' ? webkit : chromium;
    const vidScale = Math.min(1, 720 / persona.viewport.width);
    const vidSize = {
      width: Math.round(persona.viewport.width * vidScale),
      height: Math.round(persona.viewport.height * vidScale),
    };
    const contextOpts = {
      viewport: persona.viewport,
      hasTouch: persona.hasTouch,
      locale: persona.locale,
      colorScheme: persona.colorScheme,
      reducedMotion: persona.reducedMotion,
      recordVideo: { dir: videoDir, size: vidSize },
    };
    if (persona.isMobile && persona.browser !== 'firefox') {
      contextOpts.isMobile = true;
    }

    let extId = null;
    const getScopeOpts = () => ({ baseDocsUrl, extId });
    if (persona.surface === 'extension-chromium') {
      const extDir = path.join(DIST_DIR, 'extension-chromium');
      tempProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gptb-qa-mv3-'));
      context = await chromium.launchPersistentContext(tempProfileDir, {
        ...contextOpts,
        channel: 'chromium',
        headless: true,
        args: [
          `--disable-extensions-except=${extDir}`,
          `--load-extension=${extDir}`,
          '--no-sandbox',
        ],
      });
      extId = await resolveChromiumExtensionId(context, tempProfileDir, extDir);
      if (!extId) {
        throw new Error('Failed to determine Chromium MV3 extension ID');
      }
    } else {
      browser = await engine.launch({
        headless: true,
        args: persona.browser === 'chromium' ? ['--no-sandbox'] : [],
      });
      context = await browser.newContext(contextOpts);
    }

    let mockState = null;
    let userscriptAutoInject = persona.surface === 'userscript-bookmarklet';
    if (
      persona.surface === 'extension-chromium' ||
      persona.surface === 'extension-firefox' ||
      persona.surface === 'userscript-bookmarklet'
    ) {
      mockState = await setupMockPhotosEnvironment(context, {
        repoRoot: REPO_ROOT,
        distDir: DIST_DIR,
        initialEmpty: persona.surface === 'userscript-bookmarklet',
      });
    }

    let page = context.pages()[0] || (await context.newPage());
    await applyPersonaEnvToPage(page, persona);
    attachPageDiagnostics(page, runtimeErrors, getScopeOpts);

    context.on('page', (newPage) => {
      attachPageDiagnostics(newPage, runtimeErrors, getScopeOpts);
      const setupPromise = (async () => {
        try {
          await applyPersonaEnvToPage(newPage, persona);
          await newPage.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {});
          if (persona.surface === 'extension-chromium' && newPage.url() === 'about:blank') {
            await newPage.waitForURL((u) => u.href !== 'about:blank', { timeout: 5_000 }).catch(() => {});
          }
          // Guard against chrome.tabs.create racing CDP Fetch attach and redirecting to google.com/photos/about
          if (persona.surface === 'extension-chromium' && /^https:\/\/(www\.)?google\.com\/photos/i.test(newPage.url())) {
            await newPage.goto('https://photos.google.com/', { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
          }
          if (!isInScopeUrl(newPage.url(), getScopeOpts())) {
            result.offOriginBlockedCount += 1;
            await newPage.close().catch(() => {});
            return;
          }
          page = newPage;
          await ensureImmediateOverrides(newPage, persona);
          if (userscriptAutoInject && newPage.url().startsWith('https://photos.google.com')) {
            await injectUserscriptUnderCsp(newPage, DIST_DIR).catch(() => {});
          }
          if (persona.surface === 'extension-chromium' && newPage.url().startsWith('https://photos.google.com')) {
            await newPage.waitForFunction(() => Boolean(window.gptb && document.getElementById('gptb-host')?.shadowRoot), { timeout: 10_000 }).catch(() => {});
          }
        } catch {
          // ignore transient page open hooks
        }
      })();
      newPage.__qaSetupPromise = setupPromise;
    });

    if (persona.surface === 'userscript-bookmarklet') {
      page.on('load', async () => {
        if (userscriptAutoInject && page.url().startsWith('https://photos.google.com')) {
          await injectUserscriptUnderCsp(page, DIST_DIR).catch((e) => {
            runtimeErrors.push({ type: 'userscript_inject_error', message: e.message, url: page.url(), ts: new Date().toISOString() });
          });
        }
      });
    }

    // Initial surface boot
    if (persona.surface === 'web-showcase') {
      result.targetUrl = baseDocsUrl;
      await page.goto(baseDocsUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      await ensureImmediateOverrides(page, persona);
      await page.waitForFunction(() => Boolean(window.GPTB_DEMO), { timeout: 25_000 });
    } else if (persona.surface === 'extension-chromium') {
      result.targetUrl = `chrome-extension://${extId}/popup.html`;
      await page.goto(result.targetUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    } else if (persona.surface === 'extension-firefox') {
      const popupUrl = `file://${path.join(DIST_DIR, 'extension-firefox/popup.html')}`;
      result.targetUrl = popupUrl;
      await page.addInitScript(() => {
        window.browser = {
          tabs: {
            query: async () => [{ id: 1, url: 'https://photos.google.com/' }],
            create: async ({ url }) => {
              window.__qaOpenedTab = url;
              // Mirror a real extension popup opening the Photos tab; the popup then
              // closes itself, so a real page must exist in the context for the runner.
              setTimeout(() => { try { window.open(url, '_blank'); } catch {} }, 0);
            },
          },
          scripting: {
            executeScript: async () => { window.__qaExecutedMain = true; },
          },
        };
      });
      await page.goto(popupUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    } else if (persona.surface === 'userscript-bookmarklet') {
      result.targetUrl = 'https://photos.google.com/';
      await page.goto(result.targetUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
      await injectUserscriptUnderCsp(page, DIST_DIR);
    }

    await page.waitForTimeout(450);

    const systemPrompt = buildSystemPrompt(persona);
    const actionsLogPath = path.join(outDir, 'actions.jsonl');
    const isOllama = llm.config.provider === 'ollama';
    const effectiveMaxSteps = persona.maxSteps;
    const maxControls = isOllama ? 42 : 55;
    let lastStateSig = '';
    let repeatCount = 0;
    let lastActionSig = '';

    for (let step = 1; step <= effectiveMaxSteps; step++) {
      result.stepsTaken = step;
      if (page.isClosed()) {
        for (let w = 0; w < 20; w++) {
          const alive = context.pages().find((p) => !p.isClosed());
          if (alive) { page = alive; break; }
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      if (page.isClosed()) {
        // Every tab closed (e.g. an extension popup that calls window.close() after
        // opening Photos). Re-open the persona's entry surface instead of crashing.
        page = await context.newPage();
        if (result.targetUrl) {
          await page.goto(result.targetUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
        }
      }
      if (page.__qaSetupPromise) {
        await page.__qaSetupPromise.catch(() => {});
      }
      if (page.isClosed()) {
        const alive = context.pages().find((p) => !p.isClosed());
        if (alive) page = alive;
      }
      await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {});
      if (persona.surface === 'extension-chromium' && /^https:\/\/(www\.)?google\.com\/photos/i.test(page.url())) {
        await page.goto('https://photos.google.com/', { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
      }
      const scopeOpts = getScopeOpts();
      if (!isInScopeUrl(page.url(), scopeOpts)) {
        result.offOriginBlockedCount += 1;
        await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
        if (!isInScopeUrl(page.url(), scopeOpts) && result.targetUrl) {
          await page.goto(result.targetUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
        }
        await ensureImmediateOverrides(page, persona);
      }
      if (persona.surface === 'extension-chromium' && page.url().startsWith('https://photos.google.com')) {
        await page.waitForFunction(() => Boolean(window.gptb && document.getElementById('gptb-host')?.shadowRoot), { timeout: 10_000 }).catch(() => {});
      }
      const obs = await captureObservation(page, {
        hasTouch: persona.hasTouch,
        expectedLargeText: persona.rootFontSizePx >= 24,
        expectedRtl: persona.dir === 'rtl',
        expectedReducedMotion: persona.reducedMotion === 'reduce',
        maxControls,
        takeScreenshot: true,
      });

      if (obs.dom.isDrawerOpen) result.everOpenedDrawer = true;
      if (obs.dom.activeTab && !result.visitedTabs.includes(obs.dom.activeTab)) {
        result.visitedTabs.push(obs.dom.activeTab);
      }

      const inScope = isInScopeUrl(obs.dom.url, scopeOpts);
      const t = obs.dom.uxTelemetry;
      telemetryLog.push({ step, url: obs.dom.url, inScope, activeTab: obs.dom.activeTab, ...t });
      if (inScope) {
        result.telemetrySummary.maxDocOverflowPx = Math.max(result.telemetrySummary.maxDocOverflowPx, t.docOverflowPx);
        result.telemetrySummary.maxDrawerOverflowPx = Math.max(result.telemetrySummary.maxDrawerOverflowPx, t.drawerOverflowPx);
        if (t.clippedSamples.length) result.telemetrySummary.clippedEvents.push(...t.clippedSamples);
        if (t.undersizedTouchCount > result.telemetrySummary.undersizedTouchCountMax) {
          result.telemetrySummary.undersizedTouchCountMax = t.undersizedTouchCount;
          result.telemetrySummary.undersizedTouchSamples = t.undersizedTouchSamples;
        }
        if (t.unlabeledControlSamples.length) result.telemetrySummary.unlabeledControlsSeen.push(...t.unlabeledControlSamples);
        if (t.ignoredRootFontScale) result.telemetrySummary.ignoredRootFontScale = true;
        if (t.shadowIgnoredRtl) result.telemetrySummary.shadowIgnoredRtl = true;
        if (t.reducedMotionViolated) result.telemetrySummary.reducedMotionViolated = true;
        if (t.lowContrastSamples.length) result.telemetrySummary.lowContrastSamples.push(...t.lowContrastSamples);
      }

      const sessionProgress = {
        everOpenedDrawer: result.everOpenedDrawer,
        visitedTabs: result.visitedTabs,
        successfulActions: result.successfulActions,
      };
      const promptText = formatObservationForPrompt(obs, step, effectiveMaxSteps, history, { compact: isOllama, sessionProgress });
      const { parsed, model, visionUsed } = await llm.callChatJson({
        systemPrompt,
        userText: promptText,
        imageBase64Jpeg: llm.config.supportsVision ? obs.screenshotBase64 : null,
        maxTokens: isOllama ? 380 : 850,
        temperature: 0.2,
      });

      const stepIssues = Array.isArray(parsed.issues_noticed) ? parsed.issues_noticed : [];
      let shotFile = null;
      if (stepIssues.length > 0 || step === 1 || parsed.action?.type === 'finish_journey' || parsed.action?.type === 'give_up_confused') {
        shotFile = `step-${String(step).padStart(2, '0')}.jpg`;
        fs.writeFileSync(path.join(shotsDir, shotFile), obs.screenshotBuffer);
        result.screenshots.push(shotFile);
      }

      for (const iss of stepIssues) {
        if (!iss || !iss.title) continue;
        rawIssues.push({
          ...iss,
          step,
          personaId: persona.id,
          surface: persona.surface,
          browser: persona.browser,
          url: obs.dom.url,
          screenshot: shotFile,
        });
      }

      const rawAct = parsed.action || {};
      const act = { ...rawAct, type: rawAct.type || rawAct['type:'] || rawAct.action || '' };
      const realCtrl = act.ref ? obs.dom.controls.find((c) => c.ref === act.ref) : null;
      const realLabel = realCtrl?.name || act.label || '';
      const actionSummary = `${act.type || 'unknown'}${act.ref ? `(${act.ref})` : ''}${realLabel ? ` "${realLabel}"` : ''}`;
      let outcome = 'ok';

      const minSteps = persona.minStepsBeforeFinish ?? 4;
      if (act.type === 'finish_journey') {
        if (step < minSteps || (!result.everOpenedDrawer && step < effectiveMaxSteps - 1)) {
          outcome = `Premature finish_journey ignored (step ${step}/${effectiveMaxSteps}, DrawerOpened=${result.everOpenedDrawer}): complete your assigned journeys and open/inspect the Toolbox drawer first.`;
          history.push({ step, actionSummary, outcome });
          fs.appendFileSync(actionsLogPath, `${JSON.stringify({ step, model, visionUsed, thought: parsed.thought, action: act, outcome: 'premature_finish_ignored' })}\n`);
          continue;
        }
        result.journeyCompleted = act.completed !== false;
        result.journeySummary = String(act.summary || 'Completed journey');
        fs.appendFileSync(actionsLogPath, `${JSON.stringify({ step, model, visionUsed, thought: parsed.thought, action: act, outcome: 'finished' })}\n`);
        break;
      }

      if (act.type === 'give_up_confused') {
        if (step < minSteps && result.successfulActions < 2) {
          outcome = `Premature give_up_confused ignored (step ${step}/${effectiveMaxSteps}, ActionsDone=${result.successfulActions}): try interacting with visible controls (e.g. e1) before giving up.`;
          history.push({ step, actionSummary, outcome });
          fs.appendFileSync(actionsLogPath, `${JSON.stringify({ step, model, visionUsed, thought: parsed.thought, action: act, outcome: 'premature_give_up_ignored' })}\n`);
          continue;
        }
        result.journeyCompleted = false;
        result.gaveUpConfused = true;
        result.giveUpDetail = { reason: String(act.reason || 'Agent stuck'), stepStuckOn: String(act.step_stuck_on || '') };
        rawIssues.push({
          title: `Agent could not complete journey: ${result.giveUpDetail.stepStuckOn || persona.id}`,
          severity: 'high',
          category: 'confusing_ux',
          fromGiveUp: true,
          expected: 'User can figure out and complete the workflow smoothly',
          actual: result.giveUpDetail.reason,
          repro_steps: history.map((h) => h.actionSummary),
          step,
          personaId: persona.id,
          surface: persona.surface,
          browser: persona.browser,
          url: obs.dom.url,
          screenshot: shotFile,
        });
        fs.appendFileSync(actionsLogPath, `${JSON.stringify({ step, model, visionUsed, thought: parsed.thought, action: act, outcome: 'gave_up_confused' })}\n`);
        break;
      }

      let execSucceeded = false;
      try {
        outcome = await executeBrowserAction({
          action: act,
          page,
          context,
          persona,
          baseDocsUrl,
          scopeOpts,
          onOffOriginBlocked: () => { result.offOriginBlockedCount += 1; },
          mockState,
          fixtures,
          setUserscriptAutoInject: (v) => { userscriptAutoInject = v; },
          switchActivePage: (p) => { page = p; },
          realCtrl,
          realLabel,
        });
        execSucceeded = true;
      } catch (execErr) {
        outcome = `ERROR: ${execErr.message}`;
      }
      if (execSucceeded && !outcome.startsWith('Skipped off-origin') && !outcome.startsWith('Blocked off-origin')) {
        result.successfulActions += 1;
      }

      const curStateSig = `${obs.dom.url}|${obs.dom.isDrawerOpen}|${obs.dom.activeTab}|${obs.dom.activeProSection}|${obs.dom.activeTheme}|${obs.dom.scrollY}|${obs.dom.banners.join('|')}`;
      const curActSig = `${act.type}:${act.ref || act.key || act.direction || ''}`;
      if ((curActSig === lastActionSig && curStateSig === lastStateSig) || realCtrl?.selected || realCtrl?.disabled) {
        repeatCount += 1;
        const altControls = obs.dom.controls
          .filter((c) => c.ref !== act.ref && !c.selected && !c.disabled)
          .slice(0, 6)
          .map((c) => `${c.ref}="${c.name}"`)
          .join(', ');
        outcome += ` (NOTE: ${curActSig} did NOT change state! Try an unused control instead: ${altControls || 'Close/Escape or finish_journey'}.)`;
      } else {
        repeatCount = 0;
      }
      lastActionSig = curActSig;
      lastStateSig = curStateSig;

      history.push({ step, actionSummary, outcome });
      fs.appendFileSync(actionsLogPath, `${JSON.stringify({ step, model, visionUsed, thought: parsed.thought, action: act, outcome, issuesCount: stepIssues.length, repeatCount })}\n`);

      if (step === effectiveMaxSteps && !result.journeyCompleted) {
        result.budgetExhausted = true;
        const finalShot = `step-final.jpg`;
        const buf = await page.screenshot({ type: 'jpeg', quality: 50, fullPage: false }).catch(() => null);
        if (buf) {
          fs.writeFileSync(path.join(shotsDir, finalShot), buf);
          result.screenshots.push(finalShot);
        }
        result.journeySummary = `Reached step budget (${effectiveMaxSteps}) without calling finish_journey`;
        if (result.successfulActions < 3 || llm.config.supportsVision) {
          rawIssues.push({
            title: `Journey incomplete within ${effectiveMaxSteps} steps on ${persona.id}`,
            severity: 'high',
            category: 'confusing_ux',
            expected: 'End user completes all primary tasks cleanly within step budget',
            actual: `Last action outcome: ${outcome}`,
            repro_steps: history.map((h) => `${h.actionSummary} -> ${h.outcome}`),
            step,
            personaId: persona.id,
            surface: persona.surface,
            browser: persona.browser,
            url: page.url(),
            screenshot: buf ? finalShot : null,
          });
        }
      }
    }
  } catch (err) {
    if (err instanceof LlmCredentialBlockerError) {
      result.llmBlocked = true;
      result.llmBlockerDetail = { status: err.status, provider: err.provider, message: err.message, detail: err.detail };
    } else {
      result.harnessError = err instanceof Error ? err.stack || err.message : String(err);
    }
  } finally {
    if (llm) result.llmStats = llm.stats;
    result.completedAt = new Date().toISOString();

    if (context) {
      await context.close().catch(() => {});
    }
    if (browser) await browser.close().catch(() => {});
    if (staticServer) staticServer.close();
    if (tempProfileDir) fs.rmSync(tempProfileDir, { recursive: true, force: true });
    fixtures.cleanup();

    fs.writeFileSync(path.join(outDir, 'telemetry.json'), `${JSON.stringify(telemetryLog, null, 2)}\n`, 'utf8');
    fs.writeFileSync(path.join(outDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }

  console.log(`[QA:${persona.id}] completed=${result.journeyCompleted} blocked=${result.llmBlocked} issues=${result.rawIssues.length} errors=${result.runtimeErrors.length}`);
  if (result.llmBlocked) {
    console.error(`[QA:${persona.id}] LLM CREDENTIAL BLOCKER:`, result.llmBlockerDetail?.message);
    process.exit(1);
  }
  if (result.harnessError) {
    console.error(`[QA:${persona.id}] HARNESS ERROR:`, result.harnessError);
    process.exit(1);
  }
}

main();
