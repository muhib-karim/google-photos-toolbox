import type { SessionContext } from '../types';

export function getPageWindow(): Window | undefined {
  if (typeof globalThis === 'undefined') return undefined;
  const g = globalThis as unknown as { unsafeWindow?: Window; window?: Window };
  if (g.unsafeWindow && typeof g.unsafeWindow === 'object') return g.unsafeWindow;
  return g.window && typeof g.window === 'object' ? g.window : undefined;
}

let testSessionOverride: SessionContext | null = null;

export function setSessionOverride(ctx: SessionContext | null): void {
  testSessionOverride = ctx;
}

const strProp = (obj: Record<string, unknown>, key: string, fallback = ''): string =>
  typeof obj[key] === 'string' ? (obj[key] as string) : fallback;

export function isPhotosSessionReady(): boolean {
  if (testSessionOverride) return true;
  const wiz = getPageWindow()?.WIZ_global_data;
  return Boolean(wiz && strProp(wiz, 'SNlM0e').length > 0);
}

export function getSessionContext(): SessionContext {
  if (testSessionOverride) return { ...testSessionOverride };
  const win = getPageWindow();
  const wiz = win?.WIZ_global_data;
  if (!wiz || typeof wiz !== 'object') {
    throw new Error(
      'Google Photos session data (WIZ_global_data) is not available yet. Open https://photos.google.com while signed in.'
    );
  }
  const rawPath = strProp(wiz, 'eptZe', '/');
  const rapt = strProp(wiz, 'Dbw5Ud') || undefined;
  return {
    account: strProp(wiz, 'oPEP7c', 'unknown'),
    at: strProp(wiz, 'SNlM0e'),
    'f.sid': wiz['FdrFJe'] != null ? String(wiz['FdrFJe']) : '',
    bl: strProp(wiz, 'cfb2h'),
    path: rawPath.endsWith('/') ? rawPath : `${rawPath}/`,
    rapt,
    pathname: win?.location?.pathname ?? '/',
  };
}

export function isInLockedFolder(): boolean {
  if (testSessionOverride) {
    return Boolean(testSessionOverride.rapt) || testSessionOverride.pathname.includes('lockedfolder');
  }
  const win = getPageWindow();
  const wiz = win?.WIZ_global_data;
  return (win?.location?.href ?? '').includes('lockedfolder') || Boolean(wiz && strProp(wiz, 'Dbw5Ud'));
}

export async function waitForSessionReady(timeoutMs = 15_000, pollMs = 120): Promise<boolean> {
  if (isPhotosSessionReady()) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    if (isPhotosSessionReady()) return true;
  }
  return isPhotosSessionReady();
}
