import type { ToolboxCore } from '../engine/core';
import { getSourceActionHint } from '../engine/executor';
import { generateFilterDescription, SMART_RECIPES } from '../engine/recipes';
import { getPageWindow, getSessionContext, isInLockedFolder } from '../env/session';
import {
  DEFAULT_ENGINE_SETTINGS,
  type ActionExecutionOptions,
  type ActionId,
  type Album,
  type DateRestorePayload,
  type DateRestoreResult,
  type DryRunPreview,
  type EngineSettings,
  type Filter,
  type GeoEditParams,
  type IndexStats,
  type JobSummary,
  type LogEntry,
  type LogLevel,
  type ProgressEvent,
  type SmartRecipe,
  type SortMode,
  type Source,
  type StorageAnalysis,
} from '../types';
import { AlbumPicker } from './components/album-picker';
import { DateRestorerPanel, type DateRestoreCanaryComparison } from './components/date-restorer-panel';
import { PreviewGrid } from './components/preview-grid';
import { StorageDashboard } from './components/storage-dashboard';
import { clearChildren, el, formatBytes, ICONS, svgIcon } from './dom-helpers';
import { RingLog } from './ring-log';
import { TOOLBOX_CSS } from './styles';

export type TabId = 'dashboard' | 'filter' | 'actions' | 'date-restorer' | 'logs';

export interface ToolboxAppOptions {
  version?: string;
  buildTarget?: string;
  demoMode?: boolean;
}

interface ActionMeta {
  id: ActionId;
  label: string;
  category: string;
  destructive?: boolean;
}

const TABS: ReadonlyArray<{ id: TabId; label: string; icon: string }> = [
  { id: 'dashboard', label: 'Dashboard', icon: ICONS.dashboard },
  { id: 'filter', label: 'Filter & Preview', icon: ICONS.filter },
  { id: 'actions', label: 'Actions', icon: ICONS.actions },
  { id: 'date-restorer', label: 'Date Restorer', icon: ICONS.calendar },
  { id: 'logs', label: 'Logs & Settings', icon: ICONS.terminal },
];

const SOURCES: ReadonlyArray<{ id: Source; label: string }> = [
  { id: 'library', label: 'Library' },
  { id: 'search', label: 'Search' },
  { id: 'albums', label: 'Albums' },
  { id: 'sharedLinks', label: 'Shared' },
  { id: 'favorites', label: 'Favorites' },
  { id: 'trash', label: 'Trash' },
  { id: 'lockedFolder', label: 'Locked Folder' },
];

const ACTIONS: ReadonlyArray<ActionMeta> = [
  { id: 'toExistingAlbum', label: 'Add to Existing Album', category: 'Organize' },
  { id: 'toNewAlbum', label: 'Add to New Album', category: 'Organize' },
  { id: 'removeFromAlbum', label: 'Remove from Album', category: 'Organize' },
  { id: 'toTrash', label: 'Trash', category: 'Cleanup', destructive: true },
  { id: 'restoreTrash', label: 'Restore', category: 'Cleanup' },
  { id: 'toArchive', label: 'Archive', category: 'Organize' },
  { id: 'unArchive', label: 'Un-Archive', category: 'Organize' },
  { id: 'toFavorite', label: 'Favorite', category: 'Organize' },
  { id: 'unFavorite', label: 'Un-Favorite', category: 'Organize' },
  { id: 'lock', label: 'Lock', category: 'Privacy', destructive: true },
  { id: 'unLock', label: 'Unlock', category: 'Privacy' },
  { id: 'copyDescFromOther', label: 'Copy EXIF Desc', category: 'Metadata' },
  { id: 'setDateFromFilename', label: 'Set Date from Filename', category: 'Metadata' },
  { id: 'deleteGeoData', label: 'Clear GPS', category: 'Metadata', destructive: true },
  { id: 'setGeoData', label: 'Set GPS', category: 'Metadata' },
  { id: 'exportMetadata', label: 'Export CSV', category: 'Export' },
  { id: 'exportJson', label: 'Export JSON', category: 'Export' },
];

const MAX_VISIBLE_LOG_LINES = 200;

interface FilterControls {
  searchQuery: HTMLInputElement;
  type: HTMLSelectElement;
  dateType: HTMLSelectElement;
  intervalType: HTMLSelectElement;
  lowerBoundaryDate: HTMLInputElement;
  higherBoundaryDate: HTMLInputElement;
  lowerBoundarySize: HTMLInputElement;
  higherBoundarySize: HTMLInputElement;
  minWidth: HTMLInputElement;
  maxWidth: HTMLInputElement;
  minHeight: HTMLInputElement;
  maxHeight: HTMLInputElement;
  minDuration: HTMLInputElement;
  maxDuration: HTMLInputElement;
  quality: HTMLSelectElement;
  space: HTMLSelectElement;
  owned: HTMLSelectElement;
  archived: HTMLSelectElement;
  favorite: HTMLSelectElement;
  hasLocation: HTMLSelectElement;
  boundSouth: HTMLInputElement;
  boundWest: HTMLInputElement;
  boundNorth: HTMLInputElement;
  boundEast: HTMLInputElement;
  uploadStatus: HTMLSelectElement;
  fileNameRegex: HTMLInputElement;
  fileNameMatchType: HTMLSelectElement;
  descriptionRegex: HTMLInputElement;
  descriptionMatchType: HTMLSelectElement;
  excludeShared: HTMLInputElement;
  exactDuplicates: HTMLInputElement;
  similarityThreshold: HTMLInputElement;
  imageHeight: HTMLSelectElement;
  sortBy: HTMLSelectElement;
}

interface SettingsControls {
  multiplexBatchSize: HTMLInputElement;
  parallelTimeSlices: HTMLInputElement;
  operationSize: HTMLInputElement;
  infoSize: HTMLInputElement;
  useLocalIndex: HTMLInputElement;
  keepScreenAwake: HTMLInputElement;
}

function buildSelect(
  attrs: Record<string, string | boolean | number | undefined>,
  options: ReadonlyArray<{ value: string; label: string }>
): HTMLSelectElement {
  const select = el('select', { className: 'gptb-select', ...attrs });
  for (const opt of options) {
    select.appendChild(el('option', { value: opt.value }, opt.label));
  }
  return select;
}

function countActiveFilters(filter: Filter): number {
  let count = 0;
  if (filter.searchQuery?.trim()) count += 1;
  if (filter.type) count += 1;
  if (filter.lowerBoundaryDate?.trim() || filter.higherBoundaryDate?.trim()) count += 1;
  if (filter.lowerBoundarySize?.trim() || filter.higherBoundarySize?.trim()) count += 1;
  if (
    filter.minWidth?.trim() ||
    filter.maxWidth?.trim() ||
    filter.minHeight?.trim() ||
    filter.maxHeight?.trim()
  ) {
    count += 1;
  }
  if (filter.minDuration?.trim() || filter.maxDuration?.trim()) count += 1;
  if (filter.quality) count += 1;
  if (filter.space) count += 1;
  if (filter.owned) count += 1;
  if (filter.archived) count += 1;
  if (filter.favorite || filter.excludeFavorites === 'true') count += 1;
  if (filter.hasLocation) count += 1;
  if (
    filter.boundSouth?.trim() ||
    filter.boundWest?.trim() ||
    filter.boundNorth?.trim() ||
    filter.boundEast?.trim()
  ) {
    count += 1;
  }
  if (filter.uploadStatus) count += 1;
  if (filter.fileNameRegex?.trim()) count += 1;
  if (filter.descriptionRegex?.trim()) count += 1;
  if (Array.isArray(filter.albumsInclude) ? filter.albumsInclude.length > 0 : Boolean(filter.albumsInclude)) {
    count += 1;
  }
  if (Array.isArray(filter.albumsExclude) ? filter.albumsExclude.length > 0 : Boolean(filter.albumsExclude)) {
    count += 1;
  }
  if (filter.excludeShared === 'true') count += 1;
  if (filter.exactDuplicates) count += 1;
  if (filter.similarityThreshold?.trim()) count += 1;
  if (filter.sortBy) count += 1;
  return count;
}

function normalizeStringArray(val: string | string[] | undefined): string[] {
  if (!val) return [];
  if (Array.isArray(val)) return val.filter(Boolean);
  return val
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Isolated Shadow DOM Desktop + Mobile UI for Google Photos Toolbox.
 *
 * Zero string-based HTML APIs, zero Trusted Types policy overrides, and zero
 * browser blocking modal dialogs (all confirmations are inline 2-step banners).
 */
export class ToolboxApp {
  private readonly core: ToolboxCore;
  private readonly options: Required<ToolboxAppOptions>;
  private readonly ringLog = new RingLog(2000);

  private hostEl: HTMLDivElement | null = null;
  private _shadowRoot: ShadowRoot | null = null;
  private rootEl: HTMLDivElement | null = null;
  private backdropEl: HTMLDivElement | null = null;
  private fabEl: HTMLButtonElement | null = null;
  private navButtonInjected: HTMLButtonElement | null = null;

  private statusPillEl: HTMLElement | null = null;
  private statusTextEl: HTMLElement | null = null;
  private footerProgressFillEl: HTMLElement | null = null;
  private footerProgressMsgEl: HTMLElement | null = null;
  private footerProgressPctEl: HTMLElement | null = null;
  private footerStopBtn: HTMLButtonElement | null = null;

  private navButtons = new Map<TabId, HTMLButtonElement>();
  private tabPanels = new Map<TabId, HTMLElement>();
  private filterNavBadge: HTMLElement | null = null;

  private activeTab: TabId = 'dashboard';
  private theme: 'dark' | 'light' = 'dark';
  private isOpen = false;
  private busy = false;

  // Source & Filter state
  private source: Source = 'library';
  private filter: Filter = {};
  private lockedFolderAvailable = false;
  private albums: Album[] = [];
  private lastPreview: DryRunPreview | null = null;
  private sourceButtons = new Map<Source, HTMLButtonElement>();
  private filterControls: FilterControls | null = null;
  private activeFilterBadgeEl: HTMLElement | null = null;
  private liveFilterDescEl: HTMLElement | null = null;
  private lockedFolderNoticeEl: HTMLElement | null = null;
  private previewBtnEl: HTMLButtonElement | null = null;
  private albumsIncludePicker: AlbumPicker;
  private albumsExcludePicker: AlbumPicker;
  private previewGrid: PreviewGrid;

  // Dashboard component
  private storageDashboard: StorageDashboard;

  // Actions tab state
  private selectedAction: ActionId = 'toNewAlbum';
  private canaryOnly = false;
  private actionArmed = false;
  private actionButtons = new Map<ActionId, HTMLButtonElement>();
  private actionHintEl: HTMLElement | null = null;
  private actionParamsEl: HTMLElement | null = null;
  private actionConfirmHostEl: HTMLElement | null = null;
  private actionResultHostEl: HTMLElement | null = null;
  private actionArmBtnEl: HTMLButtonElement | null = null;
  private targetAlbumSelectEl: HTMLSelectElement | null = null;
  private newAlbumNameInputEl: HTMLInputElement | null = null;
  private geoLatInputEl: HTMLInputElement | null = null;
  private geoLngInputEl: HTMLInputElement | null = null;
  private geoPlaceIdInputEl: HTMLInputElement | null = null;
  private lastJobSummary: JobSummary | null = null;

  // Date restorer component
  private dateRestorerPanel: DateRestorerPanel;

  // Logs & Settings tab
  private logConsoleEl: HTMLElement | null = null;
  private logCountBadgeEl: HTMLElement | null = null;
  private settingsControls: SettingsControls | null = null;
  private unsubscribeLog: (() => void) | null = null;

  // Event & SPA route listeners
  private readonly handleToggleEvent: EventListener;
  private readonly handleKeyDown: (ev: KeyboardEvent) => void;
  private readonly handleRouteEvent: EventListener;
  private origPushState: History['pushState'] | null = null;
  private origReplaceState: History['replaceState'] | null = null;

  constructor(core: ToolboxCore, options: ToolboxAppOptions = {}) {
    this.core = core;
    this.options = {
      version: options.version ?? '1.0.0',
      buildTarget: options.buildTarget ?? 'web',
      demoMode: options.demoMode ?? false,
    };

    this.albumsIncludePicker = new AlbumPicker({
      label: 'Include Albums',
      placeholder: 'Filter albums to include…',
      onRefresh: () => this.loadAlbums(true),
      onChange: (keys) => {
        this.filter.albumsInclude = keys.length > 0 ? keys : undefined;
        this.syncFilterSummaryUI();
      },
    });

    this.albumsExcludePicker = new AlbumPicker({
      label: 'Exclude Albums',
      placeholder: 'Filter albums to exclude…',
      onRefresh: () => this.loadAlbums(true),
      onChange: (keys) => {
        this.filter.albumsExclude = keys.length > 0 ? keys : undefined;
        this.syncFilterSummaryUI();
      },
    });

    this.previewGrid = new PreviewGrid({
      pageSize: 60,
      onSelectionChange: () => {
        this.renderActionConfirmationBanner();
      },
    });

    this.storageDashboard = new StorageDashboard(SMART_RECIPES, {
      onDeltaSync: () => this.runSync('delta'),
      onFullSync: () => this.runSync('full'),
      onClearIndex: () => this.runClearIndex(),
      onRefreshAnalysis: () => this.refreshDashboard(true),
      onSelectRecipe: (recipe) => this.applySmartRecipe(recipe),
    });

    this.dateRestorerPanel = new DateRestorerPanel({
      getCurrentAccount: () => this.resolveCurrentAccount(),
      onTestCanary: (payload, flipTz) => this.runDateRestoreCanary(payload, flipTz),
      onRunRestore: (payload, flipTz) => this.runDateRestoreFull(payload, flipTz),
      onStop: () => this.stopActiveJob(),
      onResetCheckpoint: (payload) => this.resetDateRestoreCheckpoint(payload),
      onLog: (level, msg) => this.pushLog(level, msg),
    });

    this.handleToggleEvent = () => {
      this.toggle();
    };

    this.handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && this.isOpen) {
        this.close();
      }
    };

    this.handleRouteEvent = () => {
      this.refreshRouteState();
    };
  }

  public get shadowRoot(): ShadowRoot | null {
    return this._shadowRoot;
  }

  public get log(): RingLog {
    return this.ringLog;
  }

  public pushLog(level: LogLevel, message: string): LogEntry {
    return this.ringLog.push(level, message);
  }

  public handleProgress(event: ProgressEvent): void {
    const pct = event.total > 0 ? Math.min(100, Math.round((event.current / event.total) * 100)) : 0;
    if (this.footerProgressFillEl) {
      this.footerProgressFillEl.style.width = `${pct}%`;
    }
    if (this.footerProgressMsgEl) {
      const rate = event.itemsPerSec ? ` (${event.itemsPerSec.toFixed(0)}/s)` : '';
      this.footerProgressMsgEl.textContent = `${event.message}${rate}`;
    }
    if (this.footerProgressPctEl) {
      this.footerProgressPctEl.textContent = event.total > 0 ? `${pct}%` : '';
    }
    if (event.phase === 'restore') {
      this.dateRestorerPanel.setProgress(event);
    }
  }

  public mount(container?: HTMLElement): void {
    if (this.hostEl && this._shadowRoot) {
      return;
    }

    const mountTarget = container ?? document.body ?? document.documentElement;
    if (!mountTarget) {
      throw new Error('Cannot mount ToolboxApp: no DOM container available.');
    }

    const host = el('div', { id: 'gptb-host' });
    const shadow = host.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = TOOLBOX_CSS;
    shadow.appendChild(styleEl);

    const root = el('div', { className: 'gptb-root', 'data-theme': this.theme });
    this.rootEl = root;

    this.fabEl = this.buildFab();
    this.backdropEl = this.buildModalShell();

    root.appendChild(this.fabEl);
    root.appendChild(this.backdropEl);
    shadow.appendChild(root);

    mountTarget.appendChild(host);
    this.hostEl = host;
    this._shadowRoot = shadow;

    this.injectNavbarButtonIfPresent();
    this.installRouteObserver();
    this.refreshRouteState();

    window.addEventListener('gptb:toggle', this.handleToggleEvent);
    window.addEventListener('keydown', this.handleKeyDown);

    this.unsubscribeLog = this.ringLog.subscribe((entries) => {
      this.renderLogEntries(entries);
    });

    this.pushLog(
      'info',
      `Google Photos Toolbox v${this.options.version} (${this.options.buildTarget}${
        this.options.demoMode ? ', demo' : ''
      }) ready.`
    );
    this.ringLog.flushNow();
  }

  public open(): void {
    if (!this.backdropEl) return;
    this.isOpen = true;
    this.backdropEl.hidden = false;
    this.refreshRouteState();
    void this.refreshDashboard();
  }

  public close(): void {
    if (!this.backdropEl) return;
    this.isOpen = false;
    this.backdropEl.hidden = true;
  }

  public toggle(): void {
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  public switchTab(tab: TabId): void {
    this.activeTab = tab;
    for (const [id, btn] of this.navButtons) {
      btn.setAttribute('aria-selected', id === tab ? 'true' : 'false');
    }
    for (const [id, panel] of this.tabPanels) {
      panel.hidden = id !== tab;
    }

    if (tab === 'actions') {
      this.updateSourceActionHint();
      this.renderActionConfirmationBanner();
    } else if (tab === 'logs') {
      this.ringLog.flushNow();
    }
  }

  public setSource(source: Source): void {
    if (source === 'lockedFolder' && !this.lockedFolderAvailable) {
      return;
    }
    this.source = source;
    for (const [id, btn] of this.sourceButtons) {
      btn.setAttribute('aria-pressed', id === source ? 'true' : 'false');
    }
    this.actionArmed = false;
    this.updateSourceActionHint();
    this.renderActionConfirmationBanner();
  }

  public refreshRouteState(): void {
    const inLocked = isInLockedFolder();
    this.lockedFolderAvailable = inLocked;

    const lockedBtn = this.sourceButtons.get('lockedFolder');
    if (lockedBtn) {
      lockedBtn.disabled = !inLocked;
      lockedBtn.setAttribute('data-locked-folder-available', inLocked ? 'true' : 'false');
      lockedBtn.title = inLocked
        ? 'Locked Folder unlocked for this session'
        : 'Navigate to photos.google.com/lockedfolder to enable Locked Folder source';
    }

    if (this.lockedFolderNoticeEl) {
      this.lockedFolderNoticeEl.textContent = inLocked
        ? 'Locked Folder route detected (/lockedfolder) — Locked Folder source is enabled.'
        : 'Locked Folder source unlocks automatically when viewing /lockedfolder.';
      this.lockedFolderNoticeEl.setAttribute('data-locked-folder-state', inLocked ? 'active' : 'inactive');
    }

    if (!inLocked && this.source === 'lockedFolder') {
      this.setSource('library');
    }
  }

  public destroy(): void {
    window.removeEventListener('gptb:toggle', this.handleToggleEvent);
    window.removeEventListener('keydown', this.handleKeyDown);
    this.teardownRouteObserver();

    if (this.unsubscribeLog) {
      this.unsubscribeLog();
      this.unsubscribeLog = null;
    }
    this.ringLog.dispose();

    if (this.navButtonInjected) {
      this.navButtonInjected.remove();
      this.navButtonInjected = null;
    }

    if (this.hostEl) {
      this.hostEl.remove();
      this.hostEl = null;
    }
    this._shadowRoot = null;
    this.rootEl = null;
    this.backdropEl = null;
    this.fabEl = null;
    this.isOpen = false;
  }

  private buildFab(): HTMLButtonElement {
    const fab = el(
      'button',
      {
        id: 'gptb-fab',
        type: 'button',
        'aria-label': 'Open Google Photos Toolbox',
        title: 'Open Google Photos Toolbox',
      },
      el('span', { className: 'gptb-fab-dot' }),
      svgIcon(ICONS.toolbox, 17),
      el('span', undefined, 'Toolbox')
    );

    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    fab.addEventListener('pointerdown', (ev: PointerEvent) => {
      dragging = true;
      moved = false;
      startX = ev.clientX;
      startY = ev.clientY;
      const rect = fab.getBoundingClientRect();
      origLeft = rect.left;
      origTop = rect.top;
      if (typeof fab.setPointerCapture === 'function') {
        try {
          fab.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore pointer capture errors on synthetic events
        }
      }
    });

    fab.addEventListener('pointermove', (ev: PointerEvent) => {
      if (!dragging) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 6) return;
      moved = true;
      const vw = window.innerWidth || 1024;
      const vh = window.innerHeight || 768;
      const nextLeft = Math.max(8, Math.min(vw - fab.offsetWidth - 8, origLeft + dx));
      const nextTop = Math.max(8, Math.min(vh - fab.offsetHeight - 8, origTop + dy));
      fab.style.right = 'auto';
      fab.style.bottom = 'auto';
      fab.style.left = `${nextLeft}px`;
      fab.style.top = `${nextTop}px`;
    });

    fab.addEventListener('pointerup', () => {
      dragging = false;
    });

    fab.addEventListener('click', () => {
      if (moved) {
        moved = false;
        return;
      }
      this.toggle();
    });

    return fab;
  }

  private buildModalShell(): HTMLDivElement {
    const accountLabel = this.resolveCurrentAccount();
    this.statusTextEl = el('span', undefined, this.options.demoMode ? 'Demo Mode' : 'Ready');
    this.statusPillEl = el(
      'div',
      { className: 'gptb-status-pill', 'data-state': 'ready', 'data-role': 'status-pill' },
      el('span', { className: 'gptb-status-dot' }),
      this.statusTextEl
    );

    const themeBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-icon gptb-btn-ghost',
        'aria-label': 'Toggle light or dark theme',
        title: 'Toggle light / dark theme',
        'data-ui-action': 'toggle-theme',
      },
      svgIcon(ICONS.sun, 18)
    );
    themeBtn.addEventListener('click', () => {
      this.theme = this.theme === 'dark' ? 'light' : 'dark';
      this.rootEl?.setAttribute('data-theme', this.theme);
      clearChildren(themeBtn);
      themeBtn.appendChild(svgIcon(this.theme === 'dark' ? ICONS.sun : ICONS.moon, 18));
    });

    const closeBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-icon gptb-btn-ghost',
        'aria-label': 'Close Toolbox',
        title: 'Close (Esc)',
        'data-ui-action': 'close',
      },
      svgIcon(ICONS.close, 19)
    );
    closeBtn.addEventListener('click', () => this.close());

    const header = el(
      'header',
      { className: 'gptb-header' },
      el(
        'div',
        { className: 'gptb-brand' },
        el('div', { className: 'gptb-brand-icon' }, svgIcon(ICONS.toolbox, 19)),
        el(
          'div',
          { className: 'gptb-truncate' },
          el(
            'div',
            { className: 'gptb-row' },
            el('span', { className: 'gptb-brand-title' }, 'Google Photos Toolbox'),
            el('span', { className: 'gptb-badge' }, `v${this.options.version}`),
            this.options.demoMode ? el('span', { className: 'gptb-badge gptb-badge-warn' }, 'DEMO') : null
          ),
          el('div', { className: 'gptb-brand-meta' }, accountLabel)
        )
      ),
      el('div', { className: 'gptb-header-right' }, this.statusPillEl, themeBtn, closeBtn)
    );

    // Sidebar / Mobile horizontal tab bar
    const sidebar = el('nav', { className: 'gptb-sidebar', role: 'tablist', 'aria-label': 'Toolbox sections' });
    this.navButtons.clear();

    for (const tab of TABS) {
      const badge =
        tab.id === 'filter'
          ? (this.filterNavBadge = el('span', { className: 'gptb-nav-badge', hidden: true }, '0'))
          : null;

      const btn = el(
        'button',
        {
          type: 'button',
          className: 'gptb-nav-btn',
          role: 'tab',
          'data-tab': tab.id,
          'aria-selected': tab.id === this.activeTab ? 'true' : 'false',
        },
        svgIcon(tab.icon, 17),
        el('span', undefined, tab.label),
        badge
      );
      btn.addEventListener('click', () => this.switchTab(tab.id));
      this.navButtons.set(tab.id, btn);
      sidebar.appendChild(btn);
    }

    // Tab panels
    const dashboardPanel = el(
      'section',
      { className: 'gptb-tab-panel', role: 'tabpanel', 'data-panel': 'dashboard' },
      this.storageDashboard.element
    );
    const filterPanel = this.buildFilterPreviewPanel();
    const actionsPanel = this.buildActionsPanel();
    const dateRestorerPanel = el(
      'section',
      { className: 'gptb-tab-panel', role: 'tabpanel', 'data-panel': 'date-restorer', hidden: true },
      this.dateRestorerPanel.element
    );
    const logsPanel = this.buildLogsSettingsPanel();

    this.tabPanels.set('dashboard', dashboardPanel);
    this.tabPanels.set('filter', filterPanel);
    this.tabPanels.set('actions', actionsPanel);
    this.tabPanels.set('date-restorer', dateRestorerPanel);
    this.tabPanels.set('logs', logsPanel);

    const scrollArea = el(
      'main',
      { className: 'gptb-scroll-area' },
      dashboardPanel,
      filterPanel,
      actionsPanel,
      dateRestorerPanel,
      logsPanel
    );

    // Sticky Footer Progress Bar + Stop
    this.footerProgressMsgEl = el('span', { 'data-role': 'footer-progress-msg' }, 'Idle');
    this.footerProgressPctEl = el('span', { 'data-role': 'footer-progress-pct' }, '');
    this.footerProgressFillEl = el('div', { className: 'gptb-progress-fill', 'data-role': 'footer-progress-fill' });
    this.footerStopBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-danger gptb-btn-sm',
        disabled: true,
        'data-ui-action': 'stop',
      },
      svgIcon(ICONS.stop, 14),
      'Stop'
    );
    this.footerStopBtn.addEventListener('click', () => this.stopActiveJob());

    const footer = el(
      'footer',
      { className: 'gptb-footer-bar' },
      el(
        'div',
        { className: 'gptb-progress-wrap' },
        el('div', { className: 'gptb-progress-meta' }, this.footerProgressMsgEl, this.footerProgressPctEl),
        el('div', { className: 'gptb-progress-track' }, this.footerProgressFillEl)
      ),
      this.footerStopBtn
    );

    const workspace = el('div', { className: 'gptb-workspace' }, scrollArea, footer);
    const body = el('div', { className: 'gptb-body' }, sidebar, workspace);
    const drawer = el('div', { className: 'gptb-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Google Photos Toolbox' }, header, body);

    const backdrop = el('div', { className: 'gptb-backdrop', hidden: true, 'data-role': 'backdrop' }, drawer);
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) {
        this.close();
      }
    });

    return backdrop;
  }

  private buildFilterPreviewPanel(): HTMLElement {
    // Source selector pills
    const sourcePills = el('div', { className: 'gptb-pill-group', 'data-role': 'source-pills' });
    this.sourceButtons.clear();

    for (const src of SOURCES) {
      const btn = el(
        'button',
        {
          type: 'button',
          className: 'gptb-pill-btn',
          'data-source': src.id,
          'aria-pressed': src.id === this.source ? 'true' : 'false',
          disabled: src.id === 'lockedFolder' ? !this.lockedFolderAvailable : false,
        },
        src.id === 'lockedFolder' ? svgIcon(ICONS.lock, 14) : null,
        src.label
      );
      btn.addEventListener('click', () => this.setSource(src.id));
      this.sourceButtons.set(src.id, btn);
      sourcePills.appendChild(btn);
    }

    this.lockedFolderNoticeEl = el(
      'p',
      { className: 'gptb-card-sub', 'data-role': 'locked-folder-notice' },
      'Locked Folder source unlocks automatically when viewing /lockedfolder.'
    );

    const sourceCard = el(
      'div',
      { className: 'gptb-card' },
      el('h3', { className: 'gptb-card-title' }, 'Media Source'),
      sourcePills,
      this.lockedFolderNoticeEl
    );

    // Build all 21+ Filter controls
    const controls: FilterControls = {
      searchQuery: el('input', { type: 'search', className: 'gptb-input', placeholder: 'e.g. screenshots, receipts, beach…', 'data-filter': 'searchQuery' }),
      type: buildSelect({ 'data-filter': 'type' }, [
        { value: '', label: 'Any media type' },
        { value: 'image', label: 'Photos / Images' },
        { value: 'video', label: 'Videos' },
        { value: 'live', label: 'Live / Motion Photos' },
      ]),
      dateType: buildSelect({ 'data-filter': 'dateType' }, [
        { value: 'taken', label: 'Date Taken' },
        { value: 'uploaded', label: 'Date Uploaded' },
      ]),
      intervalType: buildSelect({ 'data-filter': 'intervalType' }, [
        { value: 'include', label: 'Include Range' },
        { value: 'exclude', label: 'Exclude Range' },
      ]),
      lowerBoundaryDate: el('input', { type: 'date', className: 'gptb-input', 'data-filter': 'lowerBoundaryDate' }),
      higherBoundaryDate: el('input', { type: 'date', className: 'gptb-input', 'data-filter': 'higherBoundaryDate' }),
      lowerBoundarySize: el('input', { type: 'text', className: 'gptb-input', placeholder: 'e.g. 10MB, 500KB', 'data-filter': 'lowerBoundarySize' }),
      higherBoundarySize: el('input', { type: 'text', className: 'gptb-input', placeholder: 'e.g. 2GB', 'data-filter': 'higherBoundarySize' }),
      minWidth: el('input', { type: 'number', className: 'gptb-input', placeholder: 'Min px', min: 0, 'data-filter': 'minWidth' }),
      maxWidth: el('input', { type: 'number', className: 'gptb-input', placeholder: 'Max px', min: 0, 'data-filter': 'maxWidth' }),
      minHeight: el('input', { type: 'number', className: 'gptb-input', placeholder: 'Min px', min: 0, 'data-filter': 'minHeight' }),
      maxHeight: el('input', { type: 'number', className: 'gptb-input', placeholder: 'Max px', min: 0, 'data-filter': 'maxHeight' }),
      minDuration: el('input', { type: 'number', className: 'gptb-input', placeholder: 'Min sec', min: 0, 'data-filter': 'minDuration' }),
      maxDuration: el('input', { type: 'number', className: 'gptb-input', placeholder: 'Max sec', min: 0, 'data-filter': 'maxDuration' }),
      quality: buildSelect({ 'data-filter': 'quality' }, [
        { value: '', label: 'Any quality' },
        { value: 'original', label: 'Original Quality' },
        { value: 'storage-saver', label: 'Storage Saver' },
      ]),
      space: buildSelect({ 'data-filter': 'space' }, [
        { value: '', label: 'Any storage quota' },
        { value: 'consuming', label: 'Consuming Quota' },
        { value: 'non-consuming', label: 'Non-Consuming (Free)' },
      ]),
      owned: buildSelect({ 'data-filter': 'owned' }, [
        { value: '', label: 'Any ownership' },
        { value: 'true', label: 'Owned by me' },
        { value: 'false', label: 'Not owned (Shared)' },
      ]),
      archived: buildSelect({ 'data-filter': 'archived' }, [
        { value: '', label: 'Any archive status' },
        { value: 'true', label: 'Archived only' },
        { value: 'false', label: 'Not archived' },
      ]),
      favorite: buildSelect({ 'data-filter': 'favorite' }, [
        { value: '', label: 'Any favorite status' },
        { value: 'true', label: 'Favorites only' },
        { value: 'false', label: 'Exclude favorites' },
      ]),
      hasLocation: buildSelect({ 'data-filter': 'hasLocation' }, [
        { value: '', label: 'Any GPS status' },
        { value: 'true', label: 'Has GPS location' },
        { value: 'false', label: 'Missing GPS location' },
      ]),
      boundSouth: el('input', { type: 'text', className: 'gptb-input', placeholder: 'South lat', 'data-filter': 'boundSouth' }),
      boundWest: el('input', { type: 'text', className: 'gptb-input', placeholder: 'West lng', 'data-filter': 'boundWest' }),
      boundNorth: el('input', { type: 'text', className: 'gptb-input', placeholder: 'North lat', 'data-filter': 'boundNorth' }),
      boundEast: el('input', { type: 'text', className: 'gptb-input', placeholder: 'East lng', 'data-filter': 'boundEast' }),
      uploadStatus: buildSelect({ 'data-filter': 'uploadStatus' }, [
        { value: '', label: 'Any upload status' },
        { value: 'full', label: 'Complete upload' },
        { value: 'partial', label: 'Partial / Failed upload' },
      ]),
      fileNameRegex: el('input', { type: 'text', className: 'gptb-input', placeholder: 'e.g. ^IMG_|\\.png$', 'data-filter': 'fileNameRegex' }),
      fileNameMatchType: buildSelect({ 'data-filter': 'fileNameMatchType' }, [
        { value: 'include', label: 'Match regex' },
        { value: 'exclude', label: 'Exclude regex' },
      ]),
      descriptionRegex: el('input', { type: 'text', className: 'gptb-input', placeholder: 'Description regex…', 'data-filter': 'descriptionRegex' }),
      descriptionMatchType: buildSelect({ 'data-filter': 'descriptionMatchType' }, [
        { value: 'include', label: 'Match regex' },
        { value: 'exclude', label: 'Exclude regex' },
      ]),
      excludeShared: el('input', { type: 'checkbox', 'data-filter': 'excludeShared' }),
      exactDuplicates: el('input', { type: 'checkbox', 'data-filter': 'exactDuplicates' }),
      similarityThreshold: el('input', { type: 'number', className: 'gptb-input', placeholder: 'e.g. 6 (0–16)', min: 0, max: 64, 'data-filter': 'similarityThreshold' }),
      imageHeight: buildSelect({ 'data-filter': 'imageHeight' }, [
        { value: '', label: 'Default (64px)' },
        { value: '32', label: '32px (Fastest)' },
        { value: '64', label: '64px (Balanced)' },
        { value: '128', label: '128px (High Precision)' },
      ]),
      sortBy: buildSelect({ 'data-filter': 'sortBy' }, [
        { value: '', label: 'Default order' },
        { value: 'date-desc', label: 'Date: Newest first' },
        { value: 'date-asc', label: 'Date: Oldest first' },
        { value: 'size-desc', label: 'Size: Largest first' },
        { value: 'size-asc', label: 'Size: Smallest first' },
        { value: 'quota-desc', label: 'Quota: Highest impact' },
        { value: 'name-asc', label: 'Filename: A → Z' },
      ]),
    };

    this.filterControls = controls;

    const onControlChange = (): void => {
      this.collectFilterFromInputs();
      this.syncFilterSummaryUI();
    };

    for (const ctrl of Object.values(controls)) {
      ctrl.addEventListener('input', onControlChange);
      ctrl.addEventListener('change', onControlChange);
    }

    const field = (label: string, input: HTMLElement): HTMLElement =>
      el('div', { className: 'gptb-field' }, el('label', { className: 'gptb-label' }, label), input);

    this.activeFilterBadgeEl = el(
      'span',
      { className: 'gptb-badge gptb-badge-accent', 'data-role': 'active-filter-count' },
      '0 active'
    );

    const resetBtn = el(
      'button',
      { type: 'button', className: 'gptb-btn gptb-btn-sm gptb-btn-ghost', 'data-filter-action': 'reset' },
      svgIcon(ICONS.refresh, 15),
      'Reset Filters'
    );
    resetBtn.addEventListener('click', () => {
      this.resetFilters();
    });

    this.previewBtnEl = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-primary',
        'data-filter-action': 'preview',
      },
      svgIcon(ICONS.search, 16),
      'Dry-Run Preview'
    );
    this.previewBtnEl.addEventListener('click', () => {
      void this.runPreview();
    });

    this.liveFilterDescEl = el(
      'div',
      { className: 'gptb-banner gptb-banner-info', 'data-role': 'live-filter-desc' },
      generateFilterDescription(this.filter)
    );

    const filterCard = el(
      'div',
      { className: 'gptb-card' },
      el(
        'div',
        { className: 'gptb-card-header' },
        el('div', { className: 'gptb-row' }, el('h3', { className: 'gptb-card-title' }, 'Filters'), this.activeFilterBadgeEl),
        el('div', { className: 'gptb-row' }, resetBtn, this.previewBtnEl)
      ),
      this.liveFilterDescEl,
      el(
        'div',
        { className: 'gptb-grid-3' },
        field('Search Query', controls.searchQuery),
        field('Media Type', controls.type),
        field('Sort Order', controls.sortBy),
        field('Storage Quota', controls.space),
        field('Backup Quality', controls.quality),
        field('Ownership', controls.owned),
        field('Archived Status', controls.archived),
        field('Favorite Status', controls.favorite),
        field('Upload Status', controls.uploadStatus)
      ),
      el(
        'div',
        { className: 'gptb-grid-4' },
        field('Date Basis', controls.dateType),
        field('Date Interval', controls.intervalType),
        field('From Date', controls.lowerBoundaryDate),
        field('To Date', controls.higherBoundaryDate)
      ),
      el(
        'div',
        { className: 'gptb-grid-4' },
        field('Min File Size (e.g. 10MB)', controls.lowerBoundarySize),
        field('Max File Size', controls.higherBoundarySize),
        field('Min Duration (sec)', controls.minDuration),
        field('Max Duration (sec)', controls.maxDuration)
      ),
      el(
        'div',
        { className: 'gptb-grid-4' },
        field('Min Width (px)', controls.minWidth),
        field('Max Width (px)', controls.maxWidth),
        field('Min Height (px)', controls.minHeight),
        field('Max Height (px)', controls.maxHeight)
      ),
      el(
        'div',
        { className: 'gptb-grid-4' },
        field('Filename Regex', controls.fileNameRegex),
        field('Filename Match', controls.fileNameMatchType),
        field('Description Regex', controls.descriptionRegex),
        field('Description Match', controls.descriptionMatchType)
      ),
      el(
        'div',
        { className: 'gptb-grid-4' },
        field('GPS Presence', controls.hasLocation),
        field('Bound South (lat)', controls.boundSouth),
        field('Bound West (lng)', controls.boundWest),
        field('Bound North (lat)', controls.boundNorth)
      ),
      el(
        'div',
        { className: 'gptb-grid-4' },
        field('Bound East (lng)', controls.boundEast),
        field('Similarity Threshold', controls.similarityThreshold),
        field('Hash Thumb Height', controls.imageHeight),
        el(
          'div',
          { className: 'gptb-field' },
          el('label', { className: 'gptb-checkbox-row' }, controls.exactDuplicates, el('span', undefined, 'Exact duplicates only')),
          el('label', { className: 'gptb-checkbox-row' }, controls.excludeShared, el('span', undefined, 'Exclude shared items'))
        )
      ),
      el('div', { className: 'gptb-grid-2' }, this.albumsIncludePicker.element, this.albumsExcludePicker.element)
    );

    return el(
      'section',
      { className: 'gptb-tab-panel', role: 'tabpanel', 'data-panel': 'filter', hidden: true },
      sourceCard,
      filterCard,
      this.previewGrid.element
    );
  }

  private buildActionsPanel(): HTMLElement {
    const grid = el('div', { className: 'gptb-action-grid', 'data-role': 'actions-grid' });
    this.actionButtons.clear();

    for (const action of ACTIONS) {
      const btn = el(
        'button',
        {
          type: 'button',
          className: 'gptb-action-btn',
          'data-action-id': action.id,
          'data-destructive': action.destructive ? 'true' : 'false',
          'aria-pressed': action.id === this.selectedAction ? 'true' : 'false',
        },
        el('span', { className: 'gptb-action-name' }, action.label),
        el('span', { className: 'gptb-action-cat' }, action.category)
      );
      btn.addEventListener('click', () => {
        this.selectedAction = action.id;
        this.actionArmed = false;
        for (const [id, b] of this.actionButtons) {
          b.setAttribute('aria-pressed', id === action.id ? 'true' : 'false');
        }
        this.renderActionParams();
        this.updateSourceActionHint();
        this.renderActionConfirmationBanner();
      });
      this.actionButtons.set(action.id, btn);
      grid.appendChild(btn);
    }

    this.actionHintEl = el('div', { className: 'gptb-banner gptb-banner-warn', 'data-role': 'source-action-hint', hidden: true });
    this.actionParamsEl = el('div', { 'data-role': 'action-params' });

    const canaryInput = el('input', {
      type: 'checkbox',
      checked: this.canaryOnly,
      'data-role': 'canary-toggle',
    });
    canaryInput.addEventListener('change', () => {
      this.canaryOnly = canaryInput.checked;
      this.renderActionConfirmationBanner();
    });

    this.actionArmBtnEl = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-primary',
        'data-action-ctrl': 'arm',
      },
      svgIcon(ICONS.actions, 16),
      'Arm Action'
    );
    this.actionArmBtnEl.addEventListener('click', () => {
      this.actionArmed = true;
      this.renderActionConfirmationBanner();
    });

    this.actionConfirmHostEl = el('div', { 'data-role': 'action-confirm-host' });
    this.actionResultHostEl = el('div', { 'data-role': 'action-result-host' });

    const actionsCard = el(
      'div',
      { className: 'gptb-card' },
      el('h3', { className: 'gptb-card-title' }, 'Select Bulk Action (17 Supported)'),
      this.actionHintEl,
      grid
    );

    const execCard = el(
      'div',
      { className: 'gptb-card' },
      el('h3', { className: 'gptb-card-title' }, 'Action Options & 2-Step Confirmation'),
      this.actionParamsEl,
      el(
        'label',
        { className: 'gptb-checkbox-row' },
        canaryInput,
        el('span', undefined, 'Test 1 Item (Canary) — apply only to the first matched photo as a safety check')
      ),
      el('div', { className: 'gptb-row' }, this.actionArmBtnEl),
      this.actionConfirmHostEl,
      this.actionResultHostEl
    );

    this.renderActionParams();
    this.updateSourceActionHint();

    return el(
      'section',
      { className: 'gptb-tab-panel', role: 'tabpanel', 'data-panel': 'actions', hidden: true },
      actionsCard,
      execCard
    );
  }

  private buildLogsSettingsPanel(): HTMLElement {
    this.logCountBadgeEl = el('span', { className: 'gptb-badge', 'data-role': 'log-count' }, '0 entries');

    const copyBtn = el(
      'button',
      { type: 'button', className: 'gptb-btn gptb-btn-sm', 'data-log-action': 'copy' },
      svgIcon(ICONS.copy, 14),
      'Copy JSONL'
    );
    copyBtn.addEventListener('click', () => {
      const jsonl = this.ringLog.toJsonl();
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        void navigator.clipboard.writeText(jsonl).then(
          () => this.pushLog('success', 'Copied RingLog JSONL to clipboard.'),
          () => this.pushLog('warn', 'Clipboard write permission unavailable.')
        );
      } else {
        this.pushLog('info', `JSONL ready (${jsonl.length} chars).`);
      }
    });

    const downloadBtn = el(
      'button',
      { type: 'button', className: 'gptb-btn gptb-btn-sm', 'data-log-action': 'download' },
      svgIcon(ICONS.download, 14),
      'Download JSONL'
    );
    downloadBtn.addEventListener('click', () => {
      this.downloadTextFile(`gptb-logs-${Date.now()}.jsonl`, this.ringLog.toJsonl(), 'application/x-ndjson');
    });

    const clearBtn = el(
      'button',
      { type: 'button', className: 'gptb-btn gptb-btn-sm gptb-btn-ghost', 'data-log-action': 'clear' },
      svgIcon(ICONS.trash, 14),
      'Clear'
    );
    clearBtn.addEventListener('click', () => {
      this.ringLog.clear();
      this.ringLog.flushNow();
    });

    this.logConsoleEl = el('div', {
      className: 'gptb-log-console',
      role: 'log',
      'aria-live': 'polite',
      'data-role': 'log-console',
    });

    const logsCard = el(
      'div',
      { className: 'gptb-card' },
      el(
        'div',
        { className: 'gptb-card-header' },
        el('div', { className: 'gptb-row' }, el('h3', { className: 'gptb-card-title' }, 'Live Activity Console'), this.logCountBadgeEl),
        el('div', { className: 'gptb-row' }, copyBtn, downloadBtn, clearBtn)
      ),
      this.logConsoleEl
    );

    const s = this.core.settings ?? DEFAULT_ENGINE_SETTINGS;
    const settingsControls: SettingsControls = {
      multiplexBatchSize: el('input', {
        type: 'number',
        className: 'gptb-input',
        min: 1,
        max: 25,
        value: s.multiplexBatchSize,
        'data-setting': 'multiplexBatchSize',
      }),
      parallelTimeSlices: el('input', {
        type: 'number',
        className: 'gptb-input',
        min: 1,
        max: 6,
        value: s.parallelTimeSlices,
        'data-setting': 'parallelTimeSlices',
      }),
      operationSize: el('input', {
        type: 'number',
        className: 'gptb-input',
        min: 1,
        max: 500,
        value: s.operationSize,
        'data-setting': 'operationSize',
      }),
      infoSize: el('input', {
        type: 'number',
        className: 'gptb-input',
        min: 50,
        max: 10000,
        value: s.infoSize,
        'data-setting': 'infoSize',
      }),
      useLocalIndex: el('input', {
        type: 'checkbox',
        checked: s.useLocalIndex,
        'data-setting': 'useLocalIndex',
      }),
      keepScreenAwake: el('input', {
        type: 'checkbox',
        checked: s.keepScreenAwake,
        'data-setting': 'keepScreenAwake',
      }),
    };
    this.settingsControls = settingsControls;

    const saveBtn = el(
      'button',
      { type: 'button', className: 'gptb-btn gptb-btn-primary', 'data-settings-action': 'save' },
      svgIcon(ICONS.check, 15),
      'Save Settings'
    );
    saveBtn.addEventListener('click', () => {
      const next: Partial<EngineSettings> = {
        multiplexBatchSize: this.clampInt(settingsControls.multiplexBatchSize.value, 1, 25, DEFAULT_ENGINE_SETTINGS.multiplexBatchSize),
        parallelTimeSlices: this.clampInt(settingsControls.parallelTimeSlices.value, 1, 6, DEFAULT_ENGINE_SETTINGS.parallelTimeSlices),
        operationSize: this.clampInt(settingsControls.operationSize.value, 1, 500, DEFAULT_ENGINE_SETTINGS.operationSize),
        infoSize: this.clampInt(settingsControls.infoSize.value, 50, 10000, DEFAULT_ENGINE_SETTINGS.infoSize),
        useLocalIndex: settingsControls.useLocalIndex.checked,
        keepScreenAwake: settingsControls.keepScreenAwake.checked,
      };
      this.core.updateSettings(next);
      this.pushLog('success', 'Engine settings saved.');
    });

    const resetSettingsBtn = el(
      'button',
      { type: 'button', className: 'gptb-btn gptb-btn-ghost', 'data-settings-action': 'reset' },
      svgIcon(ICONS.refresh, 15),
      'Reset Defaults'
    );
    resetSettingsBtn.addEventListener('click', () => {
      this.core.updateSettings({ ...DEFAULT_ENGINE_SETTINGS });
      this.populateSettingsInputs(DEFAULT_ENGINE_SETTINGS);
      this.pushLog('info', 'Engine settings reset to defaults.');
    });

    const field = (label: string, input: HTMLElement): HTMLElement =>
      el('div', { className: 'gptb-field' }, el('label', { className: 'gptb-label' }, label), input);

    const settingsCard = el(
      'div',
      { className: 'gptb-card', 'data-role': 'settings-form' },
      el('h3', { className: 'gptb-card-title' }, 'Engine Settings'),
      el(
        'div',
        { className: 'gptb-grid-4' },
        field('Multiplex Batch Size (1–25)', settingsControls.multiplexBatchSize),
        field('Parallel Time Slices (1–6)', settingsControls.parallelTimeSlices),
        field('Operation Chunk Size', settingsControls.operationSize),
        field('Batch Info Size', settingsControls.infoSize)
      ),
      el(
        'div',
        { className: 'gptb-row' },
        el('label', { className: 'gptb-checkbox-row' }, settingsControls.useLocalIndex, el('span', undefined, 'Use Local IndexedDB Index')),
        el('label', { className: 'gptb-checkbox-row' }, settingsControls.keepScreenAwake, el('span', undefined, 'Keep Screen Awake during long jobs'))
      ),
      el('div', { className: 'gptb-row' }, saveBtn, resetSettingsBtn)
    );

    return el(
      'section',
      { className: 'gptb-tab-panel', role: 'tabpanel', 'data-panel': 'logs', hidden: true },
      logsCard,
      settingsCard
    );
  }

  private renderActionParams(): void {
    if (!this.actionParamsEl) return;
    clearChildren(this.actionParamsEl);

    if (this.selectedAction === 'toExistingAlbum' || this.selectedAction === 'removeFromAlbum') {
      const select = el('select', { className: 'gptb-select', 'data-action-param': 'targetAlbum' });
      select.appendChild(el('option', { value: '' }, 'Select target album…'));
      for (const album of this.albums) {
        select.appendChild(
          el('option', { value: album.mediaKey }, `${album.title || 'Untitled Album'}${album.itemCount !== undefined ? ` (${album.itemCount})` : ''}`)
        );
      }
      this.targetAlbumSelectEl = select;

      const refreshBtn = el(
        'button',
        { type: 'button', className: 'gptb-btn gptb-btn-sm' },
        svgIcon(ICONS.refresh, 14),
        'Load Albums'
      );
      refreshBtn.addEventListener('click', () => {
        void this.loadAlbums(true);
      });

      this.actionParamsEl.appendChild(
        el(
          'div',
          { className: 'gptb-field' },
          el('label', { className: 'gptb-label' }, 'Target Album'),
          el('div', { className: 'gptb-row' }, select, refreshBtn)
        )
      );
    } else if (this.selectedAction === 'toNewAlbum') {
      const input = el('input', {
        type: 'text',
        className: 'gptb-input',
        placeholder: 'New album title (e.g. Cleanup Review)',
        'data-action-param': 'newTargetAlbumName',
      });
      this.newAlbumNameInputEl = input;
      this.actionParamsEl.appendChild(
        el('div', { className: 'gptb-field' }, el('label', { className: 'gptb-label' }, 'New Album Name'), input)
      );
    } else if (this.selectedAction === 'setGeoData') {
      this.geoLatInputEl = el('input', { type: 'number', step: 'any', className: 'gptb-input', placeholder: 'Latitude (e.g. 37.7749)', 'data-action-param': 'geoLat' });
      this.geoLngInputEl = el('input', { type: 'number', step: 'any', className: 'gptb-input', placeholder: 'Longitude (e.g. -122.4194)', 'data-action-param': 'geoLng' });
      this.geoPlaceIdInputEl = el('input', { type: 'text', className: 'gptb-input', placeholder: 'Google Maps Place ID (required)', 'data-action-param': 'geoPlaceId' });
      this.actionParamsEl.appendChild(
        el(
          'div',
          { className: 'gptb-grid-3' },
          el('div', { className: 'gptb-field' }, el('label', { className: 'gptb-label' }, 'Latitude'), this.geoLatInputEl),
          el('div', { className: 'gptb-field' }, el('label', { className: 'gptb-label' }, 'Longitude'), this.geoLngInputEl),
          el('div', { className: 'gptb-field' }, el('label', { className: 'gptb-label' }, 'Place ID'), this.geoPlaceIdInputEl)
        )
      );
    }
  }

  private updateSourceActionHint(): void {
    if (!this.actionHintEl) return;
    const hint = getSourceActionHint(this.source);
    if (hint) {
      this.actionHintEl.hidden = false;
      this.actionHintEl.textContent = hint;
    } else {
      this.actionHintEl.hidden = true;
      this.actionHintEl.textContent = '';
    }
  }

  private renderActionConfirmationBanner(): void {
    if (!this.actionConfirmHostEl) return;
    clearChildren(this.actionConfirmHostEl);

    if (!this.actionArmed) {
      return;
    }

    const meta = ACTIONS.find((a) => a.id === this.selectedAction);
    const label = meta?.label ?? this.selectedAction;
    const selectedCount = this.previewGrid.getSelectedKeys().size;
    const scopeSummary = this.lastPreview
      ? `${selectedCount.toLocaleString()} selected item(s) from Dry-Run preview`
      : `items matching "${generateFilterDescription(this.filter)}"`;

    const cancelBtn = el(
      'button',
      { type: 'button', className: 'gptb-btn gptb-btn-sm', 'data-action-ctrl': 'cancel' },
      'Cancel'
    );
    cancelBtn.addEventListener('click', () => {
      this.actionArmed = false;
      this.renderActionConfirmationBanner();
    });

    const confirmBtn = el(
      'button',
      {
        type: 'button',
        className: meta?.destructive ? 'gptb-btn gptb-btn-danger' : 'gptb-btn gptb-btn-primary',
        disabled: this.busy,
        'data-action-ctrl': 'confirm',
      },
      svgIcon(ICONS.check, 15),
      this.canaryOnly ? `Confirm Canary (1 item): ${label}` : `Confirm & Execute: ${label}`
    );
    confirmBtn.addEventListener('click', () => {
      void this.executeSelectedAction();
    });

    const bannerClass = meta?.destructive ? 'gptb-banner gptb-banner-danger' : 'gptb-banner gptb-banner-warn';
    this.actionConfirmHostEl.appendChild(
      el(
        'div',
        { className: bannerClass, 'data-role': 'action-confirm-banner' },
        el(
          'div',
          undefined,
          el('strong', undefined, `Confirm ${label} on ${this.source}`),
          el(
            'div',
            { className: 'gptb-card-sub' },
            `Target: ${scopeSummary}${this.canaryOnly ? ' · CANARY MODE ON (first item only)' : ''}.`
          )
        ),
        el('div', { className: 'gptb-row' }, cancelBtn, confirmBtn)
      )
    );
  }

  private renderActionResult(): void {
    if (!this.actionResultHostEl) return;
    clearChildren(this.actionResultHostEl);
    if (!this.lastJobSummary) return;

    const r = this.lastJobSummary;
    this.actionResultHostEl.appendChild(
      el(
        'div',
        {
          className: r.failedCount > 0 ? 'gptb-banner gptb-banner-warn' : 'gptb-banner gptb-banner-success',
          'data-role': 'action-result',
        },
        el(
          'div',
          undefined,
          el('strong', undefined, `${r.actionId}${r.canary ? ' (Canary)' : ''}${r.stopped ? ' — Stopped' : ' — Completed'}`),
          el(
            'div',
            { className: 'gptb-card-sub' },
            `Matched: ${r.matchedCount} · Applied: ${r.appliedCount} · Failed: ${r.failedCount} · Skipped: ${r.notProcessedCount} · ${(
              r.elapsedMs / 1000
            ).toFixed(2)}s`
          )
        )
      )
    );
  }

  private collectFilterFromInputs(): void {
    const c = this.filterControls;
    if (!c) return;

    const val = (input: HTMLInputElement | HTMLSelectElement): string | undefined => {
      const trimmed = input.value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    };

    const next: Filter = {
      searchQuery: val(c.searchQuery),
      type: val(c.type) as Filter['type'],
      dateType: (c.dateType.value as Filter['dateType']) || 'taken',
      intervalType: (c.intervalType.value as Filter['intervalType']) || 'include',
      lowerBoundaryDate: val(c.lowerBoundaryDate),
      higherBoundaryDate: val(c.higherBoundaryDate),
      lowerBoundarySize: val(c.lowerBoundarySize),
      higherBoundarySize: val(c.higherBoundarySize),
      minWidth: val(c.minWidth),
      maxWidth: val(c.maxWidth),
      minHeight: val(c.minHeight),
      maxHeight: val(c.maxHeight),
      minDuration: val(c.minDuration),
      maxDuration: val(c.maxDuration),
      quality: val(c.quality) as Filter['quality'],
      space: val(c.space) as Filter['space'],
      owned: val(c.owned) as Filter['owned'],
      archived: val(c.archived) as Filter['archived'],
      favorite: val(c.favorite) as Filter['favorite'],
      hasLocation: val(c.hasLocation) as Filter['hasLocation'],
      boundSouth: val(c.boundSouth),
      boundWest: val(c.boundWest),
      boundNorth: val(c.boundNorth),
      boundEast: val(c.boundEast),
      uploadStatus: val(c.uploadStatus) as Filter['uploadStatus'],
      fileNameRegex: val(c.fileNameRegex),
      fileNameMatchType: (c.fileNameMatchType.value as Filter['fileNameMatchType']) || 'include',
      descriptionRegex: val(c.descriptionRegex),
      descriptionMatchType: (c.descriptionMatchType.value as Filter['descriptionMatchType']) || 'include',
      excludeShared: c.excludeShared.checked ? 'true' : undefined,
      exactDuplicates: c.exactDuplicates.checked ? true : undefined,
      similarityThreshold: val(c.similarityThreshold),
      imageHeight: val(c.imageHeight),
      sortBy: val(c.sortBy) as SortMode | undefined,
      albumsInclude: this.albumsIncludePicker.getSelectedKeys().length > 0 ? this.albumsIncludePicker.getSelectedKeys() : undefined,
      albumsExclude: this.albumsExcludePicker.getSelectedKeys().length > 0 ? this.albumsExcludePicker.getSelectedKeys() : undefined,
    };

    this.filter = next;
  }

  private applyFilterToInputs(filter: Filter): void {
    const c = this.filterControls;
    if (!c) return;

    c.searchQuery.value = filter.searchQuery ?? '';
    c.type.value = filter.type ?? '';
    c.dateType.value = filter.dateType ?? 'taken';
    c.intervalType.value = filter.intervalType ?? 'include';
    c.lowerBoundaryDate.value = filter.lowerBoundaryDate ?? '';
    c.higherBoundaryDate.value = filter.higherBoundaryDate ?? '';
    c.lowerBoundarySize.value = filter.lowerBoundarySize ?? '';
    c.higherBoundarySize.value = filter.higherBoundarySize ?? '';
    c.minWidth.value = filter.minWidth ?? '';
    c.maxWidth.value = filter.maxWidth ?? '';
    c.minHeight.value = filter.minHeight ?? '';
    c.maxHeight.value = filter.maxHeight ?? '';
    c.minDuration.value = filter.minDuration ?? '';
    c.maxDuration.value = filter.maxDuration ?? '';
    c.quality.value = filter.quality ?? '';
    c.space.value = filter.space ?? '';
    c.owned.value = filter.owned ?? '';
    c.archived.value = filter.archived ?? '';
    c.favorite.value = filter.favorite ?? (filter.excludeFavorites === 'true' ? 'false' : '');
    c.hasLocation.value = filter.hasLocation ?? '';
    c.boundSouth.value = filter.boundSouth ?? '';
    c.boundWest.value = filter.boundWest ?? '';
    c.boundNorth.value = filter.boundNorth ?? '';
    c.boundEast.value = filter.boundEast ?? '';
    c.uploadStatus.value = filter.uploadStatus ?? '';
    c.fileNameRegex.value = filter.fileNameRegex ?? '';
    c.fileNameMatchType.value = filter.fileNameMatchType ?? 'include';
    c.descriptionRegex.value = filter.descriptionRegex ?? '';
    c.descriptionMatchType.value = filter.descriptionMatchType ?? 'include';
    c.excludeShared.checked = filter.excludeShared === 'true';
    c.exactDuplicates.checked = Boolean(filter.exactDuplicates);
    c.similarityThreshold.value = filter.similarityThreshold ?? '';
    c.imageHeight.value = filter.imageHeight ?? '';
    c.sortBy.value = filter.sortBy ?? '';

    this.albumsIncludePicker.setSelectedKeys(normalizeStringArray(filter.albumsInclude));
    this.albumsExcludePicker.setSelectedKeys(normalizeStringArray(filter.albumsExclude));

    this.filter = { ...filter };
    this.syncFilterSummaryUI();
  }

  private resetFilters(): void {
    this.applyFilterToInputs({});
    this.lastPreview = null;
    this.previewGrid.setPreview(null);
    this.pushLog('info', 'Filters reset.');
  }

  private syncFilterSummaryUI(): void {
    const activeCount = countActiveFilters(this.filter);
    if (this.activeFilterBadgeEl) {
      this.activeFilterBadgeEl.textContent = `${activeCount} active`;
    }
    if (this.filterNavBadge) {
      this.filterNavBadge.textContent = String(activeCount);
      this.filterNavBadge.hidden = activeCount === 0;
    }

    const description = generateFilterDescription(this.filter);
    if (this.liveFilterDescEl) {
      this.liveFilterDescEl.textContent = description;
      const isErr = description.startsWith('Error:');
      this.liveFilterDescEl.className = isErr ? 'gptb-banner gptb-banner-danger' : 'gptb-banner gptb-banner-info';
    }
  }

  private applySmartRecipe(recipe: SmartRecipe): void {
    this.setSource(recipe.source);
    this.applyFilterToInputs(recipe.filter);
    this.selectedAction = recipe.suggestedAction;
    for (const [id, btn] of this.actionButtons) {
      btn.setAttribute('aria-pressed', id === this.selectedAction ? 'true' : 'false');
    }
    this.renderActionParams();
    this.switchTab('filter');
    this.pushLog('info', `Loaded Smart Recipe "${recipe.title}".`);
  }

  private async runPreview(): Promise<void> {
    if (this.busy) return;
    this.collectFilterFromInputs();
    const desc = generateFilterDescription(this.filter);
    if (desc.startsWith('Error:')) {
      this.pushLog('error', desc);
      return;
    }

    this.setBusy(true, 'Running Dry-Run Preview…');
    try {
      const result = await this.core.preview(this.source, { ...this.filter });
      this.lastPreview = result;
      this.previewGrid.setPreview(result);
      this.pushLog(
        'success',
        `Preview matched ${result.totalCount} items (${formatBytes(result.totalBytes)}) in ${result.elapsedMs.toFixed(1)}ms.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushLog('error', `Preview failed: ${msg}`);
    } finally {
      this.setBusy(false, 'Ready');
    }
  }

  private async executeSelectedAction(): Promise<void> {
    if (this.busy) return;
    this.actionArmed = false;
    this.renderActionConfirmationBanner();

    const opts: ActionExecutionOptions = {
      source: this.source,
      filter: { ...this.filter },
      actionId: this.selectedAction,
      canaryOnly: this.canaryOnly,
    };

    if (this.selectedAction === 'toExistingAlbum' || this.selectedAction === 'removeFromAlbum') {
      const key = this.targetAlbumSelectEl?.value ?? '';
      const album = this.albums.find((a) => a.mediaKey === key);
      if (!album) {
        this.pushLog('error', 'Please select a target album before executing this action.');
        return;
      }
      opts.targetAlbum = album;
    } else if (this.selectedAction === 'toNewAlbum') {
      const name = this.newAlbumNameInputEl?.value.trim() ?? '';
      if (!name) {
        this.pushLog('error', 'Please enter a new album title before executing.');
        return;
      }
      opts.newTargetAlbumName = name;
    } else if (this.selectedAction === 'setGeoData') {
      const lat = Number.parseFloat(this.geoLatInputEl?.value ?? '');
      const lng = Number.parseFloat(this.geoLngInputEl?.value ?? '');
      const placeId = this.geoPlaceIdInputEl?.value.trim() ?? '';
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !placeId) {
        this.pushLog('error', 'Please provide valid latitude, longitude, and Google Maps Place ID.');
        return;
      }
      const geo: GeoEditParams = {
        center: [lat, lng],
        visible1: [lat - 0.01, lng - 0.01],
        visible2: [lat + 0.01, lng + 0.01],
        scale: 12,
        gMapsPlaceId: placeId,
      };
      opts.geoParams = geo;
    }

    if (this.lastPreview && this.lastPreview.source === this.source) {
      opts.preloadedItems = this.lastPreview.items;
      const selected = this.previewGrid.getSelectedKeys();
      if (selected.size > 0) {
        opts.selectedMediaKeys = selected;
      }
    }

    this.setBusy(true, `Running ${this.selectedAction}…`);
    try {
      const summary = await this.core.execute(opts);
      this.lastJobSummary = summary;
      this.renderActionResult();
      this.pushLog(
        summary.failedCount > 0 ? 'warn' : 'success',
        `Action ${summary.actionId}: applied ${summary.appliedCount}/${summary.matchedCount}, failed ${summary.failedCount}.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushLog('error', `Action failed: ${msg}`);
    } finally {
      this.setBusy(false, 'Ready');
    }
  }

  private async loadAlbums(forceRefresh = false): Promise<void> {
    try {
      const albums = await this.core.getAlbums(forceRefresh);
      this.albums = albums;
      this.albumsIncludePicker.setAlbums(albums);
      this.albumsExcludePicker.setAlbums(albums);
      if (this.selectedAction === 'toExistingAlbum' || this.selectedAction === 'removeFromAlbum') {
        this.renderActionParams();
      }
      this.pushLog('info', `Loaded ${albums.length} albums.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushLog('error', `Failed to load albums: ${msg}`);
    }
  }

  private async refreshDashboard(includeQuota = false): Promise<void> {
    try {
      const [analysis, stats] = await Promise.all([
        this.core.getStorageAnalysis(includeQuota).catch(() => null as StorageAnalysis | null),
        this.core.store && typeof this.core.store.getStats === 'function'
          ? this.core.store.getStats().catch(() => null as IndexStats | null)
          : Promise.resolve(null),
      ]);
      this.storageDashboard.update(analysis, stats);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushLog('warn', `Dashboard refresh note: ${msg}`);
    }
  }

  private async runSync(mode: 'delta' | 'full'): Promise<void> {
    if (this.busy) return;
    this.setBusy(true, mode === 'full' ? 'Running Full Sync…' : 'Running Delta Sync…');
    try {
      await this.core.syncIndex({ mode });
      this.pushLog('success', `${mode === 'full' ? 'Full' : 'Delta'} sync completed.`);
      await this.refreshDashboard();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushLog('error', `Sync failed: ${msg}`);
    } finally {
      this.setBusy(false, 'Ready');
    }
  }

  private async runClearIndex(): Promise<void> {
    if (this.busy) return;
    try {
      if (this.core.store && typeof this.core.store.clearAccount === 'function') {
        await this.core.store.clearAccount();
      }
      this.pushLog('info', 'Local index cleared.');
      await this.refreshDashboard();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushLog('error', `Failed to clear index: ${msg}`);
    }
  }

  private async runDateRestoreCanary(
    payload: DateRestorePayload,
    flipTimezone: boolean
  ): Promise<DateRestoreCanaryComparison> {
    const firstRow = payload.items[0];
    if (!firstRow) {
      throw new Error('Date Restore payload has no items.');
    }

    const [, mediaKey, fileName, timestampSec, rawTzSec] = firstRow;
    const effectiveTz = flipTimezone ? -rawTzSec : rawTzSec;
    const afterTimestampMs = timestampSec * 1000;

    if (this.core.dateRestorer && typeof this.core.dateRestorer.testOneItem === 'function') {
      const testRes = await this.core.dateRestorer.testOneItem(payload, flipTimezone);
      this.pushLog('success', `Date Restore canary applied to "${fileName}".`);
      return {
        fileName,
        mediaKey,
        beforeTimestampMs: testRes.before?.timestamp,
        afterTimestampMs: testRes.after?.timestamp ?? afterTimestampMs,
        timezoneSec: testRes.sent?.timezoneSec ?? effectiveTz,
        applied: true,
      };
    }

    let beforeTimestampMs: number | undefined;
    if (this.core.api && typeof this.core.api.getItemInfo === 'function') {
      try {
        const info = await this.core.api.getItemInfo(mediaKey);
        beforeTimestampMs = info?.timestamp;
      } catch {
        // Proceed even if before-timestamp lookup fails
      }
    }

    this.pushLog('info', `Date Restore canary checked "${fileName}".`);
    return {
      fileName,
      mediaKey,
      beforeTimestampMs,
      afterTimestampMs,
      timezoneSec: effectiveTz,
      applied: false,
    };
  }

  private async runDateRestoreFull(
    payload: DateRestorePayload,
    flipTimezone: boolean
  ): Promise<DateRestoreResult> {
    this.setBusy(true, 'Restoring photo dates…');
    try {
      if (!this.core.dateRestorer || typeof this.core.dateRestorer.runRestore !== 'function') {
        throw new Error('DateRestorer service is unavailable.');
      }

      const result = await this.core.dateRestorer.runRestore(payload, {
        flipTimezone,
        keepScreenAwake: this.core.settings?.keepScreenAwake ?? true,
        account: this.resolveCurrentAccount(),
        onProgress: (ev) => this.handleProgress(ev),
        onLog: (lvl, msg) => this.pushLog(lvl, msg),
      });

      this.pushLog(
        result.failed > 0 ? 'warn' : 'success',
        `Date Restore finished: applied ${result.applied}/${result.total}, failed ${result.failed}, skipped ${result.skipped}.`
      );
      return result;
    } finally {
      this.setBusy(false, 'Ready');
    }
  }

  private async resetDateRestoreCheckpoint(_payload: DateRestorePayload | null): Promise<void> {
    if (this.core.dateRestorer && typeof this.core.dateRestorer.resetCheckpoint === 'function') {
      await this.core.dateRestorer.resetCheckpoint();
    }
    this.pushLog('info', 'Date Restore checkpoint reset.');
  }

  private stopActiveJob(): void {
    this.core.stop();
    this.pushLog('warn', 'Stop requested by user.');
  }

  private setBusy(busy: boolean, statusLabel: string): void {
    this.busy = busy;
    this.storageDashboard.setBusy(busy);
    if (this.fabEl) {
      this.fabEl.classList.toggle('is-busy', busy);
    }
    if (this.statusPillEl) {
      this.statusPillEl.setAttribute('data-state', busy ? 'busy' : 'ready');
    }
    if (this.statusTextEl) {
      this.statusTextEl.textContent = statusLabel;
    }
    if (this.previewBtnEl) {
      this.previewBtnEl.disabled = busy;
    }
    if (this.footerStopBtn) {
      this.footerStopBtn.disabled = !busy;
    }
    if (!busy && this.footerProgressMsgEl && this.footerProgressFillEl && this.footerProgressPctEl) {
      this.footerProgressMsgEl.textContent = 'Idle';
      this.footerProgressPctEl.textContent = '';
      this.footerProgressFillEl.style.width = '0%';
    }
  }

  private renderLogEntries(entries: LogEntry[]): void {
    if (this.logCountBadgeEl) {
      this.logCountBadgeEl.textContent = `${entries.length.toLocaleString()} entries`;
    }
    if (!this.logConsoleEl) return;

    const consoleEl = this.logConsoleEl;
    const nearBottom = consoleEl.scrollHeight - consoleEl.scrollTop - consoleEl.clientHeight < 48;
    const visible = entries.slice(-MAX_VISIBLE_LOG_LINES);

    clearChildren(consoleEl);
    const frag = document.createDocumentFragment();

    for (const entry of visible) {
      const ts = new Date(entry.ts).toISOString().slice(11, 19);
      frag.appendChild(
        el(
          'div',
          { className: 'gptb-log-line', 'data-level': entry.level, 'data-log-id': String(entry.id) },
          el('span', { className: 'gptb-log-ts' }, ts),
          el('span', { className: 'gptb-log-lvl' }, entry.level),
          el('span', undefined, entry.message)
        )
      );
    }

    consoleEl.appendChild(frag);
    if (nearBottom) {
      consoleEl.scrollTop = consoleEl.scrollHeight;
    }
  }

  private populateSettingsInputs(settings: EngineSettings): void {
    const sc = this.settingsControls;
    if (!sc) return;
    sc.multiplexBatchSize.value = String(settings.multiplexBatchSize);
    sc.parallelTimeSlices.value = String(settings.parallelTimeSlices);
    sc.operationSize.value = String(settings.operationSize);
    sc.infoSize.value = String(settings.infoSize);
    sc.useLocalIndex.checked = settings.useLocalIndex;
    sc.keepScreenAwake.checked = settings.keepScreenAwake;
  }

  private clampInt(raw: string, min: number, max: number, fallback: number): number {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, parsed));
  }

  private resolveCurrentAccount(): string {
    try {
      return getSessionContext().account;
    } catch {
      return this.options.demoMode ? 'demo@photos.local' : 'offline';
    }
  }

  private injectNavbarButtonIfPresent(): void {
    const navbar = document.querySelector('.J3TAe, .c9yG5b');
    if (!navbar || document.getElementById('gptb-nav-btn')) {
      return;
    }
    const btn = el(
      'button',
      {
        id: 'gptb-nav-btn',
        type: 'button',
        title: 'Open Google Photos Toolbox',
        'aria-label': 'Open Google Photos Toolbox',
      },
      svgIcon(ICONS.toolbox, 20)
    );
    btn.style.background = 'transparent';
    btn.style.border = 'none';
    btn.style.cursor = 'pointer';
    btn.style.color = 'inherit';
    btn.style.display = 'inline-flex';
    btn.style.alignItems = 'center';
    btn.style.justifyContent = 'center';
    btn.style.minWidth = '44px';
    btn.style.minHeight = '44px';
    btn.style.borderRadius = '999px';
    btn.addEventListener('click', () => this.toggle());

    navbar.appendChild(btn);
    this.navButtonInjected = btn;
  }

  private routeTargetWindow: Window | null = null;

  private installRouteObserver(): void {
    const targetWin = getPageWindow() ?? window;
    this.routeTargetWindow = targetWin;
    targetWin.addEventListener('popstate', this.handleRouteEvent);
    targetWin.addEventListener('hashchange', this.handleRouteEvent);
    if (targetWin !== window) {
      window.addEventListener('popstate', this.handleRouteEvent);
      window.addEventListener('hashchange', this.handleRouteEvent);
    }

    if (typeof targetWin.history !== 'undefined') {
      const hist = targetWin.history;
      if (typeof hist.pushState === 'function' && !this.origPushState) {
        const origPush = hist.pushState.bind(hist);
        this.origPushState = hist.pushState;
        hist.pushState = (...args: Parameters<History['pushState']>): void => {
          origPush(...args);
          this.refreshRouteState();
        };
      }
      if (typeof hist.replaceState === 'function' && !this.origReplaceState) {
        const origReplace = hist.replaceState.bind(hist);
        this.origReplaceState = hist.replaceState;
        hist.replaceState = (...args: Parameters<History['replaceState']>): void => {
          origReplace(...args);
          this.refreshRouteState();
        };
      }
    }
  }

  private teardownRouteObserver(): void {
    const targetWin = this.routeTargetWindow ?? getPageWindow() ?? window;
    targetWin.removeEventListener('popstate', this.handleRouteEvent);
    targetWin.removeEventListener('hashchange', this.handleRouteEvent);
    if (targetWin !== window) {
      window.removeEventListener('popstate', this.handleRouteEvent);
      window.removeEventListener('hashchange', this.handleRouteEvent);
    }

    if (typeof targetWin.history !== 'undefined') {
      if (this.origPushState) {
        targetWin.history.pushState = this.origPushState;
        this.origPushState = null;
      }
      if (this.origReplaceState) {
        targetWin.history.replaceState = this.origReplaceState;
        this.origReplaceState = null;
      }
    }
    this.routeTargetWindow = null;
  }

  private downloadTextFile(fileName: string, content: string, mimeType: string): void {
    if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return;
    }
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = el('a', { href: url, download: fileName });
    link.style.display = 'none';
    const parent = document.body ?? document.documentElement;
    parent?.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
      if (typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    }
  }
}
