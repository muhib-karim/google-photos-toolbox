import type { SessionContext } from '../types';

/**
 * Dynamically resolves Google Photos' runtime session tokens from `WIZ_global_data`.
 *
 * Unlike static module-load capture, this reads live values on every call so:
 * - SPA navigation into `/lockedfolder` picks up fresh `rapt` tokens immediately
 * - Multi-account switches (`/u/1/`) resolve the active account & path
 * - Works uniformly across Userscripts (`unsafeWindow`), Chromium MV3 `MAIN` world,
 *   Firefox WebExtensions, Safari Userscripts, Bookmarklets, and Node/test mocks
 */
export function getPageWindow(): Window | undefined {
  if (typeof globalThis === 'undefined') return undefined;
  const g = globalThis as unknown as { unsafeWindow?: Window; window?: Window };
  if (g.unsafeWindow && typeof g.unsafeWindow === 'object') {
    return g.unsafeWindow;
  }
  if (g.window && typeof g.window === 'object') {
    return g.window;
  }
  return undefined;
}

let testSessionOverride: SessionContext | null = null;

/** Test / sandbox helper to inject a deterministic session context without DOM globals. */
export function setSessionOverride(ctx: SessionContext | null): void {
  testSessionOverride = ctx;
}

export function isPhotosSessionReady(): boolean {
  if (testSessionOverride) return true;
  const win = getPageWindow();
  const wiz = win?.WIZ_global_data;
  return Boolean(wiz && typeof wiz['SNlM0e'] === 'string' && wiz['SNlM0e'].length > 0);
}

export function getSessionContext(): SessionContext {
  if (testSessionOverride) {
    return { ...testSessionOverride };
  }

  const win = getPageWindow();
  const wiz = win?.WIZ_global_data;
  if (!wiz || typeof wiz !== 'object') {
    throw new Error(
      'Google Photos session data (WIZ_global_data) is not available yet. Open https://photos.google.com while signed in.'
    );
  }

  const at = typeof wiz['SNlM0e'] === 'string' ? wiz['SNlM0e'] : '';
  const fsid = wiz['FdrFJe'] != null ? String(wiz['FdrFJe']) : '';
  const bl = typeof wiz['cfb2h'] === 'string' ? wiz['cfb2h'] : '';
  const rawPath = typeof wiz['eptZe'] === 'string' ? wiz['eptZe'] : '/';
  const path = rawPath.endsWith('/') ? rawPath : `${rawPath}/`;
  const account = typeof wiz['oPEP7c'] === 'string' ? wiz['oPEP7c'] : 'unknown';
  const rapt = typeof wiz['Dbw5Ud'] === 'string' && wiz['Dbw5Ud'].length > 0 ? wiz['Dbw5Ud'] : undefined;
  const pathname = win?.location?.pathname ?? '/';

  return {
    account,
    at,
    'f.sid': fsid,
    bl,
    path,
    rapt,
    pathname,
  };
}

export function isInLockedFolder(): boolean {
  if (testSessionOverride) {
    return Boolean(testSessionOverride.rapt) || testSessionOverride.pathname.includes('lockedfolder');
  }
  const win = getPageWindow();
  const href = win?.location?.href ?? '';
  const wiz = win?.WIZ_global_data;
  return href.includes('lockedfolder') || (typeof wiz?.['Dbw5Ud'] === 'string' && wiz['Dbw5Ud'].length > 0);
}

/**
 * Waits until `WIZ_global_data` is hydrated on `photos.google.com`.
 * Safe for `document-start` / fast mobile loads where scripts execute before WIZ finishes.
 */
export async function waitForSessionReady(timeoutMs = 15_000, pollMs = 120): Promise<boolean> {
  if (isPhotosSessionReady()) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    if (isPhotosSessionReady()) return true;
  }
  return isPhotosSessionReady();
}
