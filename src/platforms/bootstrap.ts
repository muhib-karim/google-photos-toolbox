import { ToolboxCore } from '../engine/core';
import { getPageWindow, waitForSessionReady } from '../env/session';
import { ToolboxApp } from '../ui/app';

declare const __GPTB_VERSION__: string | undefined;

export interface BootOptions {
  autoOpen?: boolean;
  sessionTimeoutMs?: number;
}

interface MountedHandle {
  core: ToolboxCore;
  app: ToolboxApp;
  buildTarget: string;
}

const MOUNT_KEY = '__gptbMountedHandle';

export async function bootToolbox(
  buildTarget: string,
  options: BootOptions = {},
): Promise<MountedHandle | null> {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return null;
  }

  const pageWin = (getPageWindow() ?? window) as unknown as Record<string, unknown>;
  const existing = pageWin[MOUNT_KEY] as MountedHandle | undefined;
  if (existing) {
    if (options.autoOpen) {
      existing.app.open();
    } else {
      existing.app.toggle();
    }
    return existing;
  }

  const version = typeof __GPTB_VERSION__ === 'string' ? __GPTB_VERSION__ : '1.0.0';

  // Wait briefly for Google Photos WIZ_global_data hydration without blocking forever
  await waitForSessionReady(options.sessionTimeoutMs ?? 12_000, 120);

  const core = new ToolboxCore();
  core.attachGlobalApi();

  const app = new ToolboxApp(core, {
    version,
    buildTarget,
    demoMode: false,
  });

  const mountNow = (): void => {
    app.mount(document.body);
    if (options.autoOpen) {
      app.open();
    }
  };

  if (document.body) {
    mountNow();
  } else {
    document.addEventListener('DOMContentLoaded', mountNow, { once: true });
  }

  // Register Tampermonkey / Violentmonkey / Safari Userscripts menu command when available
  const gmRegister =
    (globalThis as unknown as { GM_registerMenuCommand?: (caption: string, fn: () => void) => void })
      .GM_registerMenuCommand ?? window.GM_registerMenuCommand;
  if (typeof gmRegister === 'function') {
    try {
      gmRegister('Open Google Photos Toolbox', () => app.open());
      gmRegister('Toggle Google Photos Toolbox', () => app.toggle());
    } catch {
      // Some userscript managers restrict menu commands on mobile; FAB handles access cleanly.
    }
  }

  const handle: MountedHandle = { core, app, buildTarget };
  pageWin[MOUNT_KEY] = handle;
  return handle;
}
