import { buildBurstRoiCsv } from '../engine/burst-triage';
import type { ToolboxCore } from '../engine/core';
import { getSourceActionHint, triggerBrowserDownload } from '../engine/executor';
import { buildAccountSnapshot, buildMultiAccountDiffCsv } from '../engine/multi-account-diff';
import { serializePlaybook } from '../engine/playbooks';
import { generateFilterDescription, SMART_RECIPES } from '../engine/recipes';
import { errorMessage, getConsumingBytes, getEffectiveItemBytes } from '../engine/shared';
import { buildSharedAuditCsv } from '../engine/shared-audit';
import { getDefaultWorkerPool } from '../engine/worker-pool';
import { getPageWindow, getSessionContext, isInLockedFolder } from '../env/session';
import {
  DEFAULT_ENGINE_SETTINGS,
  type ActionExecutionOptions, type ActionId, type Album, type DateRestorePayload, type DateRestoreResult,
  type DryRunPreview, type EngineSettings, type Filter, type IndexStats, type LogEntry,
  type LogLevel, type MediaItem, type ProgressEvent, type QuotaForecastReport, type SharedQuotaAuditReport, type SmartRecipe,
  type Source, type StorageAnalysis,
} from '../types';
import { AlbumPicker } from './components/album-picker';
import { DateRestorerPanel, type DateRestoreCanaryComparison } from './components/date-restorer-panel';
import { PreviewGrid } from './components/preview-grid';
import { ProToolsPanel, type MigrationActionFormat, type MigrationExportSummary } from './components/pro-tools-panel';
import { StorageDashboard } from './components/storage-dashboard';
import { badge, banner, btn, card, checkRow, clearChildren, el, field, formatBytes, grid, hdr, ICONS, row, selectEl, sub, svgIcon } from './dom-helpers';
import { RingLog } from './ring-log';
import { TOOLBOX_CSS } from './styles';

export type TabId = 'dashboard' | 'filter' | 'actions' | 'pro' | 'date-restorer' | 'logs';
export interface ToolboxAppOptions {
  version?: string; buildTarget?: string; demoMode?: boolean;
  sampleTakeoutProvider?: () => string; sampleSecondaryAccountProvider?: () => string;
}

const TABS: ReadonlyArray<readonly [TabId, string, string]> = [
  ['dashboard', 'Dashboard', ICONS.dashboard], ['filter', 'Filter & Preview', ICONS.filter],
  ['actions', 'Actions', ICONS.actions], ['pro', 'Pro Tools', ICONS.sparkles],
  ['date-restorer', 'Date Restorer', ICONS.calendar], ['logs', 'Logs & Settings', ICONS.terminal],
];

const SOURCES: ReadonlyArray<readonly [Source, string]> = [
  ['library', 'Library'], ['search', 'Search'], ['albums', 'Albums'], ['sharedLinks', 'Shared'],
  ['favorites', 'Favorites'], ['trash', 'Trash'], ['lockedFolder', 'Locked Folder'],
];

const ACTIONS: ReadonlyArray<readonly [ActionId, string, string, boolean?]> = [
  ['toExistingAlbum', 'Add to Existing Album', 'Organize'], ['toNewAlbum', 'Add to New Album', 'Organize'],
  ['removeFromAlbum', 'Remove from Album', 'Organize'], ['toTrash', 'Trash', 'Cleanup', true],
  ['restoreTrash', 'Restore', 'Cleanup'], ['toArchive', 'Archive', 'Organize'],
  ['unArchive', 'Un-Archive', 'Organize'], ['toFavorite', 'Favorite', 'Organize'],
  ['unFavorite', 'Un-Favorite', 'Organize'], ['lock', 'Lock', 'Privacy', true],
  ['unLock', 'Unlock', 'Privacy'], ['copyDescFromOther', 'Copy EXIF Desc', 'Metadata'],
  ['setDateFromFilename', 'Set Date from Filename', 'Metadata'], ['deleteGeoData', 'Clear GPS', 'Metadata', true],
  ['setGeoData', 'Set GPS', 'Metadata'], ['exportMetadata', 'Export CSV', 'Export'], ['exportJson', 'Export JSON', 'Export'],
];

const NUMBER_SETTINGS = [
  ['multiplexBatchSize', 'Multiplex Batch Size (1–25)', 1, 25], ['parallelTimeSlices', 'Parallel Time Slices (1–6)', 1, 6],
  ['operationSize', 'Operation Chunk Size', 1, 500], ['infoSize', 'Batch Info Size', 50, 10000],
] as const;

type NumericSettingKey = (typeof NUMBER_SETTINGS)[number][0];
type FilterSpec = readonly [keyof Filter, string, 'text' | 'search' | 'date' | 'number' | 'select', string | ReadonlyArray<readonly [string, string]>, number?, string?];

const MATCH_OPTS: ReadonlyArray<readonly [string, string]> = [['include', 'Match regex'], ['exclude', 'Exclude regex']];
const FILTER_ROWS: ReadonlyArray<readonly [3 | 4, ReadonlyArray<FilterSpec>]> = [
  [3, [
    ['searchQuery', 'Search Query', 'search', 'e.g. screenshots, receipts…'],
    ['type', 'Media Type', 'select', [['', 'Any media type'], ['image', 'Photos / Images'], ['video', 'Videos'], ['live', 'Live / Motion Photos']]],
    ['sortBy', 'Sort Order', 'select', [['', 'Default order'], ['date-desc', 'Date: Newest first'], ['date-asc', 'Date: Oldest first'], ['size-desc', 'Size: Largest first'], ['size-asc', 'Size: Smallest first'], ['quota-desc', 'Quota: Highest impact'], ['name-asc', 'Filename: A → Z']]],
    ['space', 'Storage Quota', 'select', [['', 'Any storage quota'], ['consuming', 'Consuming Quota'], ['non-consuming', 'Non-Consuming (Free)']]],
    ['quality', 'Backup Quality', 'select', [['', 'Any quality'], ['original', 'Original Quality'], ['storage-saver', 'Storage Saver']]],
    ['owned', 'Ownership', 'select', [['', 'Any ownership'], ['true', 'Owned by me'], ['false', 'Not owned (Shared)']]],
    ['archived', 'Archived Status', 'select', [['', 'Any archive status'], ['true', 'Archived only'], ['false', 'Not archived']]],
    ['favorite', 'Favorite Status', 'select', [['', 'Any favorite status'], ['true', 'Favorites only'], ['false', 'Exclude favorites']]],
    ['uploadStatus', 'Upload Status', 'select', [['', 'Any upload status'], ['full', 'Complete upload'], ['partial', 'Partial / Failed upload']]],
  ]],
  [4, [
    ['dateType', 'Date Basis', 'select', [['taken', 'Date Taken'], ['uploaded', 'Date Uploaded']], undefined, 'taken'],
    ['intervalType', 'Date Interval', 'select', [['include', 'Include Range'], ['exclude', 'Exclude Range']], undefined, 'include'],
    ['lowerBoundaryDate', 'From Date', 'date', ''], ['higherBoundaryDate', 'To Date', 'date', ''],
  ]],
  [4, [
    ['lowerBoundarySize', 'Min File Size (e.g. 10MB)', 'text', 'e.g. 10MB, 500KB'], ['higherBoundarySize', 'Max File Size', 'text', 'e.g. 2GB'],
    ['minDuration', 'Min Duration (sec)', 'number', 'Min sec', 0], ['maxDuration', 'Max Duration (sec)', 'number', 'Max sec', 0],
  ]],
  [4, [
    ['minWidth', 'Min Width (px)', 'number', 'Min px', 0], ['maxWidth', 'Max Width (px)', 'number', 'Max px', 0],
    ['minHeight', 'Min Height (px)', 'number', 'Min px', 0], ['maxHeight', 'Max Height (px)', 'number', 'Max px', 0],
  ]],
  [4, [
    ['fileNameRegex', 'Filename Regex', 'text', 'e.g. ^IMG_|\\.png$'], ['fileNameMatchType', 'Filename Match', 'select', MATCH_OPTS, undefined, 'include'],
    ['descriptionRegex', 'Description Regex', 'text', 'Description regex…'], ['descriptionMatchType', 'Description Match', 'select', MATCH_OPTS, undefined, 'include'],
  ]],
  [4, [
    ['hasLocation', 'GPS Presence', 'select', [['', 'Any GPS status'], ['true', 'Has GPS location'], ['false', 'Missing GPS location']]],
    ['boundSouth', 'Bound South (lat)', 'text', 'South lat'], ['boundWest', 'Bound West (lng)', 'text', 'West lng'], ['boundNorth', 'Bound North (lat)', 'text', 'North lat'],
  ]],
  [4, [
    ['boundEast', 'Bound East (lng)', 'text', 'East lng'], ['similarityThreshold', 'Similarity Threshold', 'number', 'e.g. 6 (0–16)', 64],
    ['imageHeight', 'Hash Thumb Height', 'select', [['', 'Default (64px)'], ['32', '32px (Fastest)'], ['64', '64px (Balanced)'], ['128', '128px (High Precision)']]],
  ]],
];

const ALL_SPECS = FILTER_ROWS.flatMap(([, s]) => s);

function countActiveFilters(f: Filter): number {
  const hasList = (v: string | string[] | undefined) => (Array.isArray(v) ? v.length > 0 : Boolean(v));
  return [
    f.searchQuery?.trim(), f.type, f.lowerBoundaryDate?.trim() || f.higherBoundaryDate?.trim(),
    f.lowerBoundarySize?.trim() || f.higherBoundarySize?.trim(),
    f.minWidth?.trim() || f.maxWidth?.trim() || f.minHeight?.trim() || f.maxHeight?.trim(),
    f.minDuration?.trim() || f.maxDuration?.trim(), f.quality, f.space, f.owned, f.archived,
    f.favorite || f.excludeFavorites === 'true', f.hasLocation,
    f.boundSouth?.trim() || f.boundWest?.trim() || f.boundNorth?.trim() || f.boundEast?.trim(),
    f.uploadStatus, f.fileNameRegex?.trim(), f.descriptionRegex?.trim(),
    hasList(f.albumsInclude), hasList(f.albumsExclude), f.excludeShared === 'true',
    f.exactDuplicates, f.similarityThreshold?.trim(), f.sortBy,
  ].filter(Boolean).length;
}

const normStrArr = (v: string | string[] | undefined): string[] =>
  !v ? [] : Array.isArray(v) ? v.filter(Boolean) : v.split(',').map((s) => s.trim()).filter(Boolean);

/** Isolated Shadow DOM Desktop + Mobile UI for Google Photos Toolbox (100% Trusted Types safe). */
export class ToolboxApp {
  private readonly options: Required<Pick<ToolboxAppOptions, 'version' | 'buildTarget' | 'demoMode'>> & Pick<ToolboxAppOptions, 'sampleTakeoutProvider' | 'sampleSecondaryAccountProvider'>;
  private readonly ringLog = new RingLog(2000);

  private hostEl: HTMLDivElement | null = null;
  private _shadowRoot: ShadowRoot | null = null;
  private rootEl: HTMLDivElement | null = null;
  private backdropEl: HTMLDivElement | null = null;
  private fabEl: HTMLButtonElement | null = null;
  private navButtonInjected: HTMLButtonElement | null = null;
  private scrollAreaEl: HTMLElement | null = null;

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

  private source: Source = 'library';
  private filter: Filter = {};
  private lockedFolderAvailable = false;
  private albums: Album[] = [];
  private lastPreview: DryRunPreview | null = null;
  private sourceButtons = new Map<Source, HTMLButtonElement>();
  private filterEls = new Map<keyof Filter, HTMLInputElement | HTMLSelectElement>();
  private activeFilterBadgeEl: HTMLElement | null = null;
  private liveFilterDescEl: HTMLElement | null = null;
  private lockedFolderNoticeEl: HTMLElement | null = null;
  private previewBtnEl: HTMLButtonElement | null = null;
  private albumsIncludePicker: AlbumPicker;
  private albumsExcludePicker: AlbumPicker;
  private previewGrid: PreviewGrid;
  private storageDashboard: StorageDashboard;

  private selectedAction: ActionId = 'toNewAlbum';
  private canaryOnly = false;
  private actionArmed = false;
  private actionButtons = new Map<ActionId, HTMLButtonElement>();
  private actionHintEl: HTMLElement | null = null;
  private actionParamsEl: HTMLElement | null = null;
  private actionConfirmHostEl: HTMLElement | null = null;
  private actionResultHostEl: HTMLElement | null = null;
  private paramEls: { album?: HTMLSelectElement; name?: HTMLInputElement; lat?: HTMLInputElement; lng?: HTMLInputElement; placeId?: HTMLInputElement } = {};

  private proToolsPanel: ProToolsPanel;
  private dateRestorerPanel: DateRestorerPanel;
  private logConsoleEl: HTMLElement | null = null;
  private logCountBadgeEl: HTMLElement | null = null;
  private unsubscribeLog: (() => void) | null = null;

  private routeTargetWindow: Window | null = null;
  private boundEventWindows: Window[] = [];
  private origHistoryMethods: Partial<Pick<History, 'pushState' | 'replaceState'>> = {};
  private readonly handleToggleEvent: EventListener = () => this.toggle();
  private readonly handleKeyDown = (ev: KeyboardEvent) => { if (ev.key === 'Escape' && this.isOpen) this.close(); };
  private readonly handleRouteEvent: EventListener = () => this.refreshRouteState();

  constructor(private readonly core: ToolboxCore, options: ToolboxAppOptions = {}) {
    this.options = { version: options.version ?? '3.0.0', buildTarget: options.buildTarget ?? 'web', demoMode: options.demoMode ?? false, sampleTakeoutProvider: options.sampleTakeoutProvider, sampleSecondaryAccountProvider: options.sampleSecondaryAccountProvider };

    const makePicker = (label: string, placeholder: string, key: 'albumsInclude' | 'albumsExclude') =>
      new AlbumPicker({ label, placeholder, onRefresh: () => this.loadAlbums(true), onChange: (k) => { this.filter[key] = k.length ? k : undefined; this.syncFilterSummaryUI(); } });
    this.albumsIncludePicker = makePicker('Include Albums', 'Filter albums to include…', 'albumsInclude');
    this.albumsExcludePicker = makePicker('Exclude Albums', 'Filter albums to exclude…', 'albumsExclude');
    this.previewGrid = new PreviewGrid({ pageSize: 60, onSelectionChange: () => this.renderActionConfirmationBanner() });
    this.storageDashboard = new StorageDashboard(SMART_RECIPES, {
      onDeltaSync: () => this.runSync('delta'), onFullSync: () => this.runSync('full'),
      onClearIndex: () => this.runClearIndex(), onRefreshAnalysis: () => this.refreshDashboard(true),
      onSelectRecipe: (r) => this.applySmartRecipe(r),
    });
    this.proToolsPanel = new ProToolsPanel({
      onRefreshPreflight: (inc) => this.withBusy('Running Migration Pre-Flight…', async () => {
        const res = await this.core.getMigrationPreflight({ includeAlbumMembership: inc });
        this.pushLog('info', `Migration pre-flight: ${res.preflight.enrichedPercent}% enriched across ${res.preflight.totalItems} item(s).`);
        return res.preflight;
      }),
      onExportMigration: (fmt, inc) => this.runMigrationExport(fmt, inc),
      onLoadSampleTakeout: this.options.sampleTakeoutProvider,
      onTakeoutDiff: (raw, opts) => this.withBusy('Diffing Takeout against Cloud…', async () => {
        const res = await this.core.reconcileTakeout(raw, { ...opts, account: this.resolveCurrentAccount() });
        this.pushLog('info', `Takeout diff (${res.report.format}): ${res.report.mismatches.length} mismatch(es), ${res.report.matched.length} matched, ${res.report.unmatched.length} unmatched.`);
        return res;
      }),
      onTakeoutApply: (rep, opts) => this.withBusy(opts.canaryOnly ? 'Running Takeout Canary…' : 'Applying Takeout Fixes…', async () => {
        const r = await this.core.applyTakeoutReconciliation(rep, { ...opts, account: this.resolveCurrentAccount(), keepScreenAwake: this.core.settings?.keepScreenAwake ?? true, onProgress: (ev) => this.handleProgress(ev), onLog: (l, m) => this.pushLog(l, m) });
        this.pushLog(r.datesFailed || r.descriptionsFailed ? 'warn' : 'success', `Takeout reconciliation applied ${r.datesApplied} date(s), ${r.descriptionsApplied} description(s).`);
        return r;
      }),
      onBuildMergePlan: (opts) => this.withBusy('Scanning duplicate merge plan…', async () => {
        const p = await this.core.planDuplicateMerge(undefined, opts);
        this.pushLog('info', `Duplicate merge plan: ${p.totalClusters} cluster(s), ${p.totalLosers} loser(s), ${formatBytes(p.reclaimableBytes)} reclaimable.`);
        return p;
      }),
      onExecuteMerge: (plan, opts) => this.withBusy(opts.canaryOnly ? 'Running Merge Canary…' : 'Executing Atomic Duplicate Merge…', async () => {
        const r = await this.core.executeDuplicateMerge(plan, opts);
        this.pushLog(r.failedClusters > 0 ? 'warn' : 'success', `Duplicate merge: ${r.processedClusters}/${r.plannedClusters} clusters, ${r.trashedLosers} trashed, ${r.sparedLosers} spared.`);
        return r;
      }),
      onRunSharedAudit: () => this.withBusy('Auditing shared-library quota…', async () => {
        const r = await this.core.auditSharedQuota({ includeAlbumMembership: true });
        this.pushLog('info', `Shared quota audit: ${r.invisibleHogItems.length} hog item(s), ${r.percentOfQuotaInShared.toFixed(1)}% of quota in shared media.`);
        return r;
      }),
      onInspectSharedHogs: (rep) => this.inspectSharedAuditHogs(rep),
      onExportSharedAuditCsv: (rep) => {
        const fn = `gptb-shared-quota-audit-${Date.now()}.csv`;
        triggerBrowserDownload(fn, buildSharedAuditCsv(rep), 'text/csv;charset=utf-8');
        this.pushLog('success', `Exported shared quota audit CSV "${fn}".`);
      },
      onExportAccountSnapshot: () => this.withBusy('Exporting Account Snapshot…', async () => {
        const snap = typeof this.core.exportAccountSnapshot === 'function'
          ? await this.core.exportAccountSnapshot()
          : buildAccountSnapshot(await this.core.store.getAllMedia(), this.resolveCurrentAccount());
        const fn = `gptb-account-snapshot-${Date.now()}.json`;
        triggerBrowserDownload(fn, JSON.stringify(snap), 'application/json;charset=utf-8');
        this.pushLog('success', `Exported account snapshot "${fn}" (${snap.itemCount} items).`);
      }),
      onLoadSampleSecondarySnapshot: this.options.sampleSecondaryAccountProvider,
      onRunMultiAccountDiff: (raw) => this.withBusy('Diffing Account Libraries…', async () => {
        const rep = await this.core.diffAgainstAccount(raw);
        this.pushLog('info', `Multi-account diff: ${rep.inBoth.length} overlapping, ${formatBytes(rep.duplicateWasteBytes)} duplicate waste.`);
        return rep;
      }),
      onInspectMultiAccountDups: (rep) => this.loadItemsIntoPreview(
        `Multi-account redundant copies (${rep.inBoth.length} items)`,
        rep.inBoth.map((m) => (m.betterCopy === 'secondary' ? m.primary : m.secondary)),
        { sortBy: 'quota-desc' },
        `Loaded ${rep.inBoth.length} multi-account duplicate item(s) into Filter & Preview.`
      ),
      onExportMultiAccountCsv: (rep) => {
        const fn = `gptb-multi-account-diff-${Date.now()}.csv`;
        triggerBrowserDownload(fn, buildMultiAccountDiffCsv(rep), 'text/csv;charset=utf-8');
        this.pushLog('success', `Exported multi-account diff CSV "${fn}".`);
      },
      onRunBurstTriage: (opts) => this.withBusy('Analyzing Bursts & Storage ROI…', async () => {
        const rep = await this.core.analyzeBurstsAndRoi(opts);
        this.pushLog('info', `Burst & ROI triage: ${rep.burstGroups.length} burst(s), ${rep.totalBurstDiscardCount} discardable (${formatBytes(rep.totalBurstReclaimBytes)}).`);
        return rep;
      }),
      onInspectBurstDiscards: (rep) => this.loadItemsIntoPreview(
        `Burst discard candidates (${rep.totalBurstDiscardCount} items)`,
        rep.roiBuckets.find((b) => b.id === 'burst-extras')?.items ?? [],
        { sortBy: 'size-desc' },
        `Loaded ${rep.totalBurstDiscardCount} burst discard candidate(s) into Filter & Preview.`
      ),
      onInspectRoiBucket: (b) => this.loadItemsIntoPreview(
        `ROI Bucket: ${b.label} (${b.itemCount} items)`,
        b.items,
        { sortBy: 'quota-desc' },
        `Loaded ${b.itemCount} item(s) from "${b.label}" (${formatBytes(b.reclaimableBytes)}) into Filter & Preview.`,
        b.suggestedAction
      ),
      onExportBurstCsv: (rep) => {
        const fn = `gptb-burst-roi-triage-${Date.now()}.csv`;
        triggerBrowserDownload(fn, buildBurstRoiCsv(rep), 'text/csv;charset=utf-8');
        this.pushLog('success', `Exported Burst & ROI triage CSV "${fn}".`);
      },
      onSimulatePlaybook: (pb) => this.withBusy(`Simulating Playbook "${pb.name}"…`, async () => {
        const sim = await this.core.simulatePlaybook(pb);
        this.pushLog('info', `Playbook "${pb.name}" simulation: ${sim.uniqueAffectedItems} unique item(s) (${formatBytes(sim.totalAffectedBytes)}) in ${sim.elapsedMs.toFixed(1)}ms.`);
        return sim;
      }),
      onExecutePlaybook: (pb, opts) => this.withBusy(`${opts.canaryOnly ? 'Canary' : 'Running'} Playbook "${pb.name}"…`, async () => {
        const r = await this.core.executePlaybook(pb, opts);
        this.pushLog(r.totalFailed > 0 || r.stopped ? 'warn' : 'success', `Playbook "${pb.name}": ${r.stepsExecuted} step(s), ${r.totalApplied} applied, ${r.totalFailed} failed.`);
        return r;
      }),
      onSavePlaybook: (pb) => this.core.saveCustomPlaybook(pb),
      onExportPlaybook: (pb) => {
        const fn = `gptb-playbook-${pb.id}.json`;
        triggerBrowserDownload(fn, serializePlaybook(pb), 'application/json;charset=utf-8');
        this.pushLog('success', `Exported playbook "${fn}".`);
      },
      onLog: (lvl, msg) => this.pushLog(lvl, msg),
    });
    this.dateRestorerPanel = new DateRestorerPanel({
      getCurrentAccount: () => this.resolveCurrentAccount(),
      onTestCanary: (p, flip) => this.runDateRestoreCanary(p, flip),
      onRunRestore: (p, flip) => this.withBusy('Restoring photo dates…', async () => {
        if (typeof this.core.dateRestorer?.runRestore !== 'function') throw new Error('DateRestorer service is unavailable.');
        const r: DateRestoreResult = await this.core.dateRestorer.runRestore(p, { flipTimezone: flip, keepScreenAwake: this.core.settings?.keepScreenAwake ?? true, account: this.resolveCurrentAccount(), onProgress: (ev) => this.handleProgress(ev), onLog: (l, m) => this.pushLog(l, m) });
        this.pushLog(r.failed > 0 ? 'warn' : 'success', `Date Restore finished: applied ${r.applied}/${r.total}, failed ${r.failed}, skipped ${r.skipped}.`);
        return r;
      }),
      onStop: () => { this.core.stop(); this.pushLog('warn', 'Stop requested by user.'); },
      onResetCheckpoint: async () => { await this.core.dateRestorer?.resetCheckpoint?.(); this.pushLog('info', 'Date Restore checkpoint reset.'); },
      onLog: (lvl, msg) => this.pushLog(lvl, msg),
    });
  }

  public get shadowRoot(): ShadowRoot | null { return this._shadowRoot; }
  public get log(): RingLog { return this.ringLog; }
  public pushLog(level: LogLevel, message: string): LogEntry { return this.ringLog.push(level, message); }

  public handleProgress(ev: ProgressEvent): void {
    const pct = ev.total > 0 ? Math.min(100, Math.round((ev.current / ev.total) * 100)) : 0;
    if (this.footerProgressFillEl) this.footerProgressFillEl.style.width = `${pct}%`;
    if (this.footerProgressMsgEl) this.footerProgressMsgEl.textContent = `${ev.message}${ev.itemsPerSec ? ` (${ev.itemsPerSec.toFixed(0)}/s)` : ''}`;
    if (this.footerProgressPctEl) this.footerProgressPctEl.textContent = ev.total > 0 ? `${pct}%` : '';
    if (ev.phase === 'restore') this.dateRestorerPanel.setProgress(ev);
  }

  public mount(container?: HTMLElement): void {
    if (this.hostEl && this._shadowRoot) return;
    const target = container ?? document.body ?? document.documentElement;
    if (!target) throw new Error('Cannot mount ToolboxApp: no DOM container available.');

    const host = el('div', { id: 'gptb-host' }), shadow = host.attachShadow({ mode: 'open' });
    const styleEl = document.createElement('style'); styleEl.textContent = TOOLBOX_CSS;
    this.rootEl = el('div', { className: 'gptb-root', 'data-theme': this.theme });
    this.fabEl = this.buildFab(); this.backdropEl = this.buildModalShell();
    this.rootEl.append(this.fabEl, this.backdropEl); shadow.append(styleEl, this.rootEl); target.appendChild(host);
    this.hostEl = host; this._shadowRoot = shadow;

    this.injectNavbarButtonIfPresent(); this.installRouteObserver(); this.refreshRouteState();
    this.boundEventWindows = Array.from(new Set([getPageWindow(), window].filter((w): w is Window => Boolean(w))));
    for (const w of this.boundEventWindows) { w.addEventListener('gptb:toggle', this.handleToggleEvent); w.addEventListener('keydown', this.handleKeyDown); }
    this.unsubscribeLog = this.ringLog.subscribe((e) => this.renderLogEntries(e));
    this.pushLog('info', `Google Photos Toolbox v${this.options.version} (${this.options.buildTarget}${this.options.demoMode ? ', demo' : ''}) ready.`);
    this.ringLog.flushNow();
  }

  public open(): void { if (!this.backdropEl) return; this.isOpen = true; this.backdropEl.hidden = false; this.refreshRouteState(); void this.refreshDashboard(true); }
  public close(): void { if (!this.backdropEl) return; this.isOpen = false; this.backdropEl.hidden = true; }
  public toggle(): void { if (this.isOpen) this.close(); else this.open(); }

  public switchTab(tab: TabId): void {
    this.activeTab = tab;
    for (const [id, b] of this.navButtons) b.setAttribute('aria-selected', id === tab ? 'true' : 'false');
    for (const [id, p] of this.tabPanels) p.hidden = id !== tab;
    if (this.scrollAreaEl) this.scrollAreaEl.scrollTop = 0;
    this.navButtons.get(tab)?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
    if (tab === 'actions') { this.updateSourceActionHint(); this.renderActionConfirmationBanner(); }
    else if (tab === 'pro') {
      if (!this.proToolsPanel.hasPreflight() && typeof this.core.getMigrationPreflight === 'function') {
        void this.core.getMigrationPreflight({ includeAlbumMembership: false }).then((r) => this.proToolsPanel.setPreflight(r.preflight)).catch(() => {});
      }
      if (typeof this.core.getPlaybooks === 'function') {
        void this.core.getPlaybooks().then((pbs) => this.proToolsPanel.setPlaybooks(pbs)).catch(() => {});
      }
    } else if (tab === 'logs') this.ringLog.flushNow();
  }

  public setSource(source: Source): void {
    if (source === 'lockedFolder' && !this.lockedFolderAvailable) return;
    this.source = source;
    for (const [id, b] of this.sourceButtons) b.setAttribute('aria-pressed', id === source ? 'true' : 'false');
    this.actionArmed = false; this.updateSourceActionHint(); this.renderActionConfirmationBanner();
  }

  public refreshRouteState(): void {
    const inLocked = isInLockedFolder();
    this.lockedFolderAvailable = inLocked;
    const lockedBtn = this.sourceButtons.get('lockedFolder');
    if (lockedBtn) {
      lockedBtn.disabled = !inLocked;
      lockedBtn.setAttribute('data-locked-folder-available', String(inLocked));
      lockedBtn.title = inLocked ? 'Locked Folder unlocked for this session' : 'Navigate to photos.google.com/lockedfolder to enable Locked Folder source';
    }
    if (this.lockedFolderNoticeEl) {
      this.lockedFolderNoticeEl.textContent = inLocked ? 'Locked Folder route detected (/lockedfolder) — Locked Folder source is enabled.' : 'Locked Folder source unlocks automatically when viewing /lockedfolder.';
      this.lockedFolderNoticeEl.setAttribute('data-locked-folder-state', inLocked ? 'active' : 'inactive');
    }
    if (!inLocked && this.source === 'lockedFolder') this.setSource('library');
  }

  public destroy(): void {
    const wins = this.boundEventWindows.length ? this.boundEventWindows : Array.from(new Set([getPageWindow(), window].filter((w): w is Window => Boolean(w))));
    for (const w of wins) { w.removeEventListener('gptb:toggle', this.handleToggleEvent); w.removeEventListener('keydown', this.handleKeyDown); }
    this.boundEventWindows = [];
    this.teardownRouteObserver();
    this.unsubscribeLog?.(); this.unsubscribeLog = null;
    this.ringLog.dispose();
    getDefaultWorkerPool().terminate();
    this.navButtonInjected?.remove(); this.navButtonInjected = null;
    this.hostEl?.remove();
    this.hostEl = this._shadowRoot = this.rootEl = this.backdropEl = this.fabEl = this.scrollAreaEl = null;
    this.isOpen = false;
  }

  private async withBusy<T>(label: string, fn: () => Promise<T>): Promise<T> {
    this.setBusy(true, label);
    try { return await fn(); } finally { this.setBusy(false, 'Ready'); }
  }

  private buildFab(): HTMLButtonElement {
    const fab = el('button', { id: 'gptb-fab', type: 'button', 'aria-label': 'Open Google Photos Toolbox', title: 'Open Google Photos Toolbox' },
      el('span', { className: 'gptb-fab-dot' }), svgIcon(ICONS.toolbox, 17), el('span', undefined, 'Toolbox'));
    let drag = false, moved = false, sx = 0, sy = 0, ol = 0, ot = 0;
    fab.addEventListener('pointerdown', (ev: PointerEvent) => {
      drag = true; moved = false; sx = ev.clientX; sy = ev.clientY;
      const r = fab.getBoundingClientRect(); ol = r.left; ot = r.top;
      try { fab.setPointerCapture?.(ev.pointerId); } catch { /* ignore */ }
    });
    fab.addEventListener('pointermove', (ev: PointerEvent) => {
      if (!drag) return;
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 6) return;
      moved = true; fab.style.right = fab.style.bottom = 'auto';
      fab.style.left = `${Math.max(8, Math.min((window.innerWidth || 1024) - fab.offsetWidth - 8, ol + dx))}px`;
      fab.style.top = `${Math.max(8, Math.min((window.innerHeight || 768) - fab.offsetHeight - 8, ot + dy))}px`;
    });
    fab.addEventListener('pointerup', () => { drag = false; });
    fab.addEventListener('click', () => { if (moved) { moved = false; return; } this.toggle(); });
    return fab;
  }

  private buildModalShell(): HTMLDivElement {
    this.statusTextEl = el('span', undefined, this.options.demoMode ? 'Demo Mode' : 'Ready');
    this.statusPillEl = el('div', { className: 'gptb-status-pill', 'data-state': 'ready', 'data-role': 'status-pill' }, el('span', { className: 'gptb-status-dot' }), this.statusTextEl);
    const themeBtn = btn(svgIcon(ICONS.sun, 18), () => {
      this.theme = this.theme === 'dark' ? 'light' : 'dark';
      this.rootEl?.setAttribute('data-theme', this.theme);
      clearChildren(themeBtn); themeBtn.appendChild(svgIcon(this.theme === 'dark' ? ICONS.sun : ICONS.moon, 18));
    }, { 'aria-label': 'Toggle light or dark theme', title: 'Toggle light / dark theme', 'data-ui-action': 'toggle-theme' }, 'gptb-btn-icon gptb-btn-ghost');

    const header = el('header', { className: 'gptb-header' },
      el('div', { className: 'gptb-brand' },
        el('div', { className: 'gptb-brand-icon' }, svgIcon(ICONS.toolbox, 19)),
        el('div', { className: 'gptb-truncate' },
          row(el('span', { className: 'gptb-brand-title' }, 'Google Photos Toolbox'), badge(`v${this.options.version}`), this.options.demoMode ? badge('DEMO', 'warn') : null),
          el('div', { className: 'gptb-brand-meta' }, this.resolveCurrentAccount())
        )
      ),
      el('div', { className: 'gptb-header-right' }, this.statusPillEl, themeBtn, btn(svgIcon(ICONS.close, 19), () => this.close(), { 'aria-label': 'Close Toolbox', title: 'Close (Esc)', 'data-ui-action': 'close' }, 'gptb-btn-icon gptb-btn-ghost'))
    );

    const sidebar = el('nav', { className: 'gptb-sidebar', role: 'tablist', 'aria-label': 'Toolbox sections' });
    this.navButtons.clear();
    for (const [id, label, icon] of TABS) {
      const nb = id === 'filter' ? (this.filterNavBadge = el('span', { className: 'gptb-nav-badge', hidden: true }, '0')) : null;
      const b = el('button', { type: 'button', className: 'gptb-nav-btn', role: 'tab', 'data-tab': id, 'aria-selected': String(id === this.activeTab) }, svgIcon(icon, 17), el('span', undefined, label), nb);
      b.addEventListener('click', () => this.switchTab(id));
      this.navButtons.set(id, b); sidebar.appendChild(b);
    }

    const wrap = (id: TabId, child: HTMLElement, hidden = true) => el('section', { className: 'gptb-tab-panel', role: 'tabpanel', 'data-panel': id, hidden }, child);
    const panels: Array<[TabId, HTMLElement]> = [
      ['dashboard', wrap('dashboard', this.storageDashboard.element, false)], ['filter', this.buildFilterPreviewPanel()],
      ['actions', this.buildActionsPanel()], ['pro', wrap('pro', this.proToolsPanel.element)],
      ['date-restorer', wrap('date-restorer', this.dateRestorerPanel.element)], ['logs', this.buildLogsSettingsPanel()],
    ];
    for (const [id, p] of panels) this.tabPanels.set(id, p);

    this.scrollAreaEl = el('main', { className: 'gptb-scroll-area' }, ...panels.map(([, p]) => p));
    this.footerProgressMsgEl = el('span', { 'data-role': 'footer-progress-msg' }, 'Idle');
    this.footerProgressPctEl = el('span', { 'data-role': 'footer-progress-pct' }, '');
    this.footerProgressFillEl = el('div', { className: 'gptb-progress-fill', 'data-role': 'footer-progress-fill' });
    this.footerStopBtn = btn([svgIcon(ICONS.stop, 14), 'Stop'], () => { this.core.stop(); this.pushLog('warn', 'Stop requested by user.'); }, { disabled: true, 'data-ui-action': 'stop' }, 'gptb-btn-danger gptb-btn-sm');

    const footer = el('footer', { className: 'gptb-footer-bar' },
      el('div', { className: 'gptb-progress-wrap' }, el('div', { className: 'gptb-progress-meta' }, this.footerProgressMsgEl, this.footerProgressPctEl), el('div', { className: 'gptb-progress-track' }, this.footerProgressFillEl)),
      this.footerStopBtn
    );
    const backdrop = el('div', { className: 'gptb-backdrop', hidden: true, 'data-role': 'backdrop' },
      el('div', { className: 'gptb-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Google Photos Toolbox' },
        header, el('div', { className: 'gptb-body' }, sidebar, el('div', { className: 'gptb-workspace' }, this.scrollAreaEl, footer))
      )
    );
    backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) this.close(); });
    return backdrop;
  }

  private buildFilterPreviewPanel(): HTMLElement {
    this.sourceButtons.clear();
    const sourcePills = el('div', { className: 'gptb-pill-group', 'data-role': 'source-pills' }, ...SOURCES.map(([id, label]) => {
      const b = el('button', { type: 'button', className: 'gptb-pill-btn', 'data-source': id, 'aria-pressed': String(id === this.source), disabled: id === 'lockedFolder' && !this.lockedFolderAvailable }, id === 'lockedFolder' ? svgIcon(ICONS.lock, 14) : null, label);
      b.addEventListener('click', () => this.setSource(id));
      this.sourceButtons.set(id, b);
      return b;
    }));
    this.lockedFolderNoticeEl = sub('Locked Folder source unlocks automatically when viewing /lockedfolder.', { 'data-role': 'locked-folder-notice' });

    this.filterEls.clear();
    const onChange = () => { this.collectFilterFromInputs(); this.syncFilterSummaryUI(); };
    const register = (k: keyof Filter, node: HTMLInputElement | HTMLSelectElement) => {
      node.addEventListener('input', onChange); node.addEventListener('change', onChange);
      this.filterEls.set(k, node); return node;
    };

    const rowEls = FILTER_ROWS.map(([cols, specs], idx) => {
      const children = specs.map(([key, label, kind, arg, max]) => {
        const ctrl = kind === 'select'
          ? selectEl(arg as ReadonlyArray<readonly [string, string]>, { 'data-filter': key })
          : el('input', { type: kind, className: 'gptb-input', 'data-filter': key, placeholder: typeof arg === 'string' && arg ? arg : undefined, min: kind === 'number' ? 0 : undefined, max: max || undefined });
        return field(label, register(key, ctrl));
      });
      if (idx === FILTER_ROWS.length - 1) {
        const dup = register('exactDuplicates', el('input', { type: 'checkbox', 'data-filter': 'exactDuplicates' })) as HTMLInputElement;
        const exc = register('excludeShared', el('input', { type: 'checkbox', 'data-filter': 'excludeShared' })) as HTMLInputElement;
        children.push(el('div', { className: 'gptb-field' }, checkRow(dup, 'Exact duplicates only'), checkRow(exc, 'Exclude shared items')));
      }
      return grid(cols, ...children);
    });

    this.activeFilterBadgeEl = badge('0 active', 'accent', { 'data-role': 'active-filter-count' });
    this.previewBtnEl = btn([svgIcon(ICONS.search, 16), 'Dry-Run Preview'], () => { void this.runPreview(); }, { 'data-filter-action': 'preview' }, 'gptb-btn-primary');
    this.liveFilterDescEl = banner('info', { 'data-role': 'live-filter-desc' }, generateFilterDescription(this.filter));

    return el('section', { className: 'gptb-tab-panel', role: 'tabpanel', 'data-panel': 'filter', hidden: true },
      card('Media Source', undefined, sourcePills, this.lockedFolderNoticeEl),
      card(null, undefined,
        hdr(row(el('h3', { className: 'gptb-card-title' }, 'Filters'), this.activeFilterBadgeEl), row(btn([svgIcon(ICONS.refresh, 15), 'Reset Filters'], () => this.resetFilters(), { 'data-filter-action': 'reset' }, 'gptb-btn-sm gptb-btn-ghost'), this.previewBtnEl)),
        this.liveFilterDescEl, ...rowEls, grid(2, this.albumsIncludePicker.element, this.albumsExcludePicker.element)
      ),
      this.previewGrid.element
    );
  }

  private buildActionsPanel(): HTMLElement {
    this.actionButtons.clear();
    const aGrid = el('div', { className: 'gptb-action-grid', 'data-role': 'actions-grid' }, ...ACTIONS.map(([id, label, cat, dest]) => {
      const b = el('button', { type: 'button', className: 'gptb-action-btn', 'data-action-id': id, 'data-destructive': String(Boolean(dest)), 'aria-pressed': String(id === this.selectedAction) }, el('span', { className: 'gptb-action-name' }, label), el('span', { className: 'gptb-action-cat' }, cat));
      b.addEventListener('click', () => {
        this.selectedAction = id; this.actionArmed = false;
        for (const [aid, ab] of this.actionButtons) ab.setAttribute('aria-pressed', String(aid === id));
        this.renderActionParams(); this.updateSourceActionHint(); this.renderActionConfirmationBanner();
      });
      this.actionButtons.set(id, b); return b;
    }));

    this.actionHintEl = banner('warn', { 'data-role': 'source-action-hint', hidden: true });
    this.actionParamsEl = el('div', { 'data-role': 'action-params' });
    const canary = el('input', { type: 'checkbox', checked: this.canaryOnly, 'data-role': 'canary-toggle' });
    canary.addEventListener('change', () => { this.canaryOnly = canary.checked; this.renderActionConfirmationBanner(); });
    this.actionConfirmHostEl = el('div', { 'data-role': 'action-confirm-host' });
    this.actionResultHostEl = el('div', { 'data-role': 'action-result-host' });
    this.renderActionParams(); this.updateSourceActionHint();

    return el('section', { className: 'gptb-tab-panel', role: 'tabpanel', 'data-panel': 'actions', hidden: true },
      card('Select Bulk Action (17 Supported)', undefined, this.actionHintEl, aGrid),
      card('Action Options & 2-Step Confirmation', undefined, this.actionParamsEl,
        checkRow(canary, 'Test 1 Item (Canary) — apply only to the first matched photo as a safety check'),
        row(btn([svgIcon(ICONS.actions, 16), 'Arm Action'], () => { this.actionArmed = true; this.renderActionConfirmationBanner(); }, { 'data-action-ctrl': 'arm' }, 'gptb-btn-primary')),
        this.actionConfirmHostEl, this.actionResultHostEl
      )
    );
  }

  private buildLogsSettingsPanel(): HTMLElement {
    this.logCountBadgeEl = badge('0 entries', '', { 'data-role': 'log-count' });
    this.logConsoleEl = el('div', { className: 'gptb-log-console', role: 'log', 'aria-live': 'polite', 'data-role': 'log-console' });
    const s = this.core.settings ?? DEFAULT_ENGINE_SETTINGS;
    const nums = {} as Record<NumericSettingKey, HTMLInputElement>;
    const numFields = NUMBER_SETTINGS.map(([k, label, min, max]) => field(label, (nums[k] = el('input', { type: 'number', className: 'gptb-input', min, max, value: s[k], 'data-setting': k }))));
    const useIdx = el('input', { type: 'checkbox', checked: s.useLocalIndex, 'data-setting': 'useLocalIndex' });
    const awake = el('input', { type: 'checkbox', checked: s.keepScreenAwake, 'data-setting': 'keepScreenAwake' });

    return el('section', { className: 'gptb-tab-panel', role: 'tabpanel', 'data-panel': 'logs', hidden: true },
      card(null, undefined,
        hdr(row(el('h3', { className: 'gptb-card-title' }, 'Live Activity Console'), this.logCountBadgeEl), row(
          btn([svgIcon(ICONS.copy, 14), 'Copy JSONL'], () => {
            const j = this.ringLog.toJsonl();
            if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(j).then(() => this.pushLog('success', 'Copied RingLog JSONL to clipboard.'), () => this.pushLog('warn', 'Clipboard write permission unavailable.'));
            else this.pushLog('info', `JSONL ready (${j.length} chars).`);
          }, { 'data-log-action': 'copy' }, 'gptb-btn-sm'),
          btn([svgIcon(ICONS.download, 14), 'Download JSONL'], () => triggerBrowserDownload(`gptb-logs-${Date.now()}.jsonl`, this.ringLog.toJsonl(), 'application/x-ndjson'), { 'data-log-action': 'download' }, 'gptb-btn-sm'),
          btn([svgIcon(ICONS.trash, 14), 'Clear'], () => { this.ringLog.clear(); this.ringLog.flushNow(); }, { 'data-log-action': 'clear' }, 'gptb-btn-sm gptb-btn-ghost')
        )),
        this.logConsoleEl
      ),
      card('Engine Settings', { 'data-role': 'settings-form' },
        grid(4, ...numFields),
        row(checkRow(useIdx, 'Use Local IndexedDB Index'), checkRow(awake, 'Keep Screen Awake during long jobs')),
        row(
          btn([svgIcon(ICONS.check, 15), 'Save Settings'], () => {
            const next: Partial<EngineSettings> = { useLocalIndex: useIdx.checked, keepScreenAwake: awake.checked };
            for (const [k, , min, max] of NUMBER_SETTINGS) { const n = Number.parseInt(nums[k].value, 10); next[k] = Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : DEFAULT_ENGINE_SETTINGS[k]; }
            this.core.updateSettings(next); this.pushLog('success', 'Engine settings saved.');
          }, { 'data-settings-action': 'save' }, 'gptb-btn-primary'),
          btn([svgIcon(ICONS.refresh, 15), 'Reset Defaults'], () => {
            this.core.updateSettings({ ...DEFAULT_ENGINE_SETTINGS });
            for (const [k] of NUMBER_SETTINGS) nums[k].value = String(DEFAULT_ENGINE_SETTINGS[k]);
            useIdx.checked = DEFAULT_ENGINE_SETTINGS.useLocalIndex; awake.checked = DEFAULT_ENGINE_SETTINGS.keepScreenAwake;
            this.pushLog('info', 'Engine settings reset to defaults.');
          }, { 'data-settings-action': 'reset' }, 'gptb-btn-ghost')
        )
      )
    );
  }

  private renderActionParams(): void {
    if (!this.actionParamsEl) return;
    clearChildren(this.actionParamsEl);
    if (this.selectedAction === 'toExistingAlbum' || this.selectedAction === 'removeFromAlbum') {
      const opts: Array<[string, string]> = [['', 'Select target album…'], ...this.albums.map((a): [string, string] => [a.mediaKey, `${a.title || 'Untitled Album'}${a.itemCount !== undefined ? ` (${a.itemCount})` : ''}`])];
      this.paramEls.album = selectEl(opts, { 'data-action-param': 'targetAlbum' });
      this.actionParamsEl.appendChild(field('Target Album', row(this.paramEls.album, btn([svgIcon(ICONS.refresh, 14), 'Load Albums'], () => { void this.loadAlbums(true); }, undefined, 'gptb-btn-sm'))));
    } else if (this.selectedAction === 'toNewAlbum') {
      this.paramEls.name = el('input', { type: 'text', className: 'gptb-input', placeholder: 'New album title (e.g. Cleanup Review)', 'data-action-param': 'newTargetAlbumName' });
      this.actionParamsEl.appendChild(field('New Album Name', this.paramEls.name));
    } else if (this.selectedAction === 'setGeoData') {
      this.paramEls.lat = el('input', { type: 'number', step: 'any', className: 'gptb-input', placeholder: 'Latitude (e.g. 37.7749)', 'data-action-param': 'geoLat' });
      this.paramEls.lng = el('input', { type: 'number', step: 'any', className: 'gptb-input', placeholder: 'Longitude (e.g. -122.4194)', 'data-action-param': 'geoLng' });
      this.paramEls.placeId = el('input', { type: 'text', className: 'gptb-input', placeholder: 'Google Maps Place ID (required)', 'data-action-param': 'geoPlaceId' });
      this.actionParamsEl.appendChild(grid(3, field('Latitude', this.paramEls.lat), field('Longitude', this.paramEls.lng), field('Place ID', this.paramEls.placeId)));
    }
  }

  private updateSourceActionHint(): void {
    if (!this.actionHintEl) return;
    const hint = getSourceActionHint(this.source);
    this.actionHintEl.hidden = !hint; this.actionHintEl.textContent = hint ?? '';
  }

  private renderActionConfirmationBanner(): void {
    if (!this.actionConfirmHostEl) return;
    clearChildren(this.actionConfirmHostEl);
    if (!this.actionArmed) return;
    const meta = ACTIONS.find((a) => a[0] === this.selectedAction), label = meta?.[1] ?? this.selectedAction, dest = Boolean(meta?.[3]);
    const scope = this.lastPreview ? `${this.previewGrid.getSelectedKeys().size.toLocaleString()} selected item(s) from Dry-Run preview` : `items matching "${generateFilterDescription(this.filter)}"`;
    this.actionConfirmHostEl.appendChild(banner(dest ? 'danger' : 'warn', { 'data-role': 'action-confirm-banner' },
      el('div', undefined, el('strong', undefined, `Confirm ${label} on ${this.source}`), sub(`Target: ${scope}${this.canaryOnly ? ' · CANARY MODE ON (first item only)' : ''}.`)),
      row(
        btn('Cancel', () => { this.actionArmed = false; this.renderActionConfirmationBanner(); }, { 'data-action-ctrl': 'cancel' }, 'gptb-btn-sm'),
        btn([svgIcon(ICONS.check, 15), this.canaryOnly ? `Confirm Canary (1 item): ${label}` : `Confirm & Execute: ${label}`], () => { void this.executeSelectedAction(); }, { disabled: this.busy, 'data-action-ctrl': 'confirm' }, dest ? 'gptb-btn-danger' : 'gptb-btn-primary')
      )
    ));
  }

  private collectFilterFromInputs(): void {
    const next: Record<string, unknown> = {};
    for (const [k, , , , , def] of ALL_SPECS) {
      const v = this.filterEls.get(k)?.value.trim() ?? '';
      if (def) next[k] = v || def;
      else if (v) next[k] = v;
    }
    if ((this.filterEls.get('excludeShared') as HTMLInputElement | undefined)?.checked) next.excludeShared = 'true';
    if ((this.filterEls.get('exactDuplicates') as HTMLInputElement | undefined)?.checked) next.exactDuplicates = true;
    const inc = this.albumsIncludePicker.getSelectedKeys(), exc = this.albumsExcludePicker.getSelectedKeys();
    if (inc.length) next.albumsInclude = inc;
    if (exc.length) next.albumsExclude = exc;
    this.filter = next as Filter;
  }

  private applyFilterToInputs(filter: Filter): void {
    for (const [k, , , , , def] of ALL_SPECS) {
      const node = this.filterEls.get(k);
      if (node) node.value = (filter[k] as string | undefined) ?? def ?? '';
    }
    if (!filter.favorite && filter.excludeFavorites === 'true') { const fav = this.filterEls.get('favorite'); if (fav) fav.value = 'false'; }
    const exc = this.filterEls.get('excludeShared') as HTMLInputElement | undefined;
    const dup = this.filterEls.get('exactDuplicates') as HTMLInputElement | undefined;
    if (exc) exc.checked = filter.excludeShared === 'true';
    if (dup) dup.checked = Boolean(filter.exactDuplicates);
    this.albumsIncludePicker.setSelectedKeys(normStrArr(filter.albumsInclude));
    this.albumsExcludePicker.setSelectedKeys(normStrArr(filter.albumsExclude));
    this.filter = { ...filter };
    this.syncFilterSummaryUI();
  }

  private resetFilters(): void { this.applyFilterToInputs({}); this.lastPreview = null; this.previewGrid.setPreview(null); this.pushLog('info', 'Filters reset.'); }

  private syncFilterSummaryUI(): void {
    const n = countActiveFilters(this.filter);
    if (this.activeFilterBadgeEl) this.activeFilterBadgeEl.textContent = `${n} active`;
    if (this.filterNavBadge) { this.filterNavBadge.textContent = String(n); this.filterNavBadge.hidden = n === 0; }
    const desc = generateFilterDescription(this.filter);
    if (this.liveFilterDescEl) { this.liveFilterDescEl.textContent = desc; this.liveFilterDescEl.className = desc.startsWith('Error:') ? 'gptb-banner gptb-banner-danger' : 'gptb-banner gptb-banner-info'; }
  }

  private applySmartRecipe(recipe: SmartRecipe): void {
    this.setSource(recipe.source); this.applyFilterToInputs(recipe.filter); this.selectedAction = recipe.suggestedAction;
    for (const [id, b] of this.actionButtons) b.setAttribute('aria-pressed', String(id === this.selectedAction));
    this.renderActionParams(); this.switchTab('filter'); this.pushLog('info', `Loaded Smart Recipe "${recipe.title}".`);
  }

  private async runPreview(): Promise<void> {
    if (this.busy) return;
    this.collectFilterFromInputs();
    const desc = generateFilterDescription(this.filter);
    if (desc.startsWith('Error:')) { this.pushLog('error', desc); return; }
    try {
      await this.withBusy('Running Dry-Run Preview…', async () => {
        const res = await this.core.preview(this.source, { ...this.filter });
        this.lastPreview = res; this.previewGrid.setPreview(res);
        this.pushLog('success', `Preview matched ${res.totalCount} items (${formatBytes(res.totalBytes)}) in ${res.elapsedMs.toFixed(1)}ms.`);
      });
    } catch (err) { this.pushLog('error', `Preview failed: ${errorMessage(err)}`); }
  }

  private async executeSelectedAction(): Promise<void> {
    if (this.busy) return;
    this.actionArmed = false; this.renderActionConfirmationBanner();
    const opts: ActionExecutionOptions = { source: this.source, filter: { ...this.filter }, actionId: this.selectedAction, canaryOnly: this.canaryOnly };

    if (this.selectedAction === 'toExistingAlbum' || this.selectedAction === 'removeFromAlbum') {
      const alb = this.albums.find((a) => a.mediaKey === (this.paramEls.album?.value ?? ''));
      if (!alb) { this.pushLog('error', 'Please select a target album before executing this action.'); return; }
      opts.targetAlbum = alb;
    } else if (this.selectedAction === 'toNewAlbum') {
      const name = this.paramEls.name?.value.trim() ?? '';
      if (!name) { this.pushLog('error', 'Please enter a new album title before executing.'); return; }
      opts.newTargetAlbumName = name;
    } else if (this.selectedAction === 'setGeoData') {
      const lat = Number.parseFloat(this.paramEls.lat?.value ?? ''), lng = Number.parseFloat(this.paramEls.lng?.value ?? ''), placeId = this.paramEls.placeId?.value.trim() ?? '';
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !placeId) { this.pushLog('error', 'Please provide valid latitude, longitude, and Google Maps Place ID.'); return; }
      opts.geoParams = { center: [lat, lng], visible1: [lat - 0.01, lng - 0.01], visible2: [lat + 0.01, lng + 0.01], scale: 12, gMapsPlaceId: placeId };
    }
    if (this.lastPreview?.source === this.source) {
      opts.preloadedItems = this.lastPreview.items;
      const sel = this.previewGrid.getSelectedKeys(); if (sel.size) opts.selectedMediaKeys = sel;
    }

    try {
      await this.withBusy(`Running ${this.selectedAction}…`, async () => {
        const r = await this.core.execute(opts);
        if (this.actionResultHostEl) {
          clearChildren(this.actionResultHostEl);
          this.actionResultHostEl.appendChild(banner(r.failedCount > 0 ? 'warn' : 'success', { 'data-role': 'action-result' }, el('div', undefined,
            el('strong', undefined, `${r.actionId}${r.canary ? ' (Canary)' : ''}${r.stopped ? ' — Stopped' : ' — Completed'}`),
            sub(`Matched: ${r.matchedCount} · Applied: ${r.appliedCount} · Failed: ${r.failedCount} · Skipped: ${r.notProcessedCount} · ${(r.elapsedMs / 1000).toFixed(2)}s`)
          )));
        }
        this.pushLog(r.failedCount > 0 ? 'warn' : 'success', `Action ${r.actionId}: applied ${r.appliedCount}/${r.matchedCount}, failed ${r.failedCount}.`);
      });
    } catch (err) { this.pushLog('error', `Action failed: ${errorMessage(err)}`); }
  }

  private async loadAlbums(force = false): Promise<void> {
    try {
      this.albums = await this.core.getAlbums(force);
      this.albumsIncludePicker.setAlbums(this.albums); this.albumsExcludePicker.setAlbums(this.albums);
      if (this.selectedAction === 'toExistingAlbum' || this.selectedAction === 'removeFromAlbum') this.renderActionParams();
      this.pushLog('info', `Loaded ${this.albums.length} albums.`);
    } catch (err) { this.pushLog('error', `Failed to load albums: ${errorMessage(err)}`); }
  }

  private async refreshDashboard(includeQuota = false): Promise<void> {
    try {
      const [analysis, stats, forecast] = await Promise.all([
        this.core.getStorageAnalysis(includeQuota).catch(() => null as StorageAnalysis | null),
        this.core.store?.getStats ? this.core.store.getStats().catch(() => null as IndexStats | null) : Promise.resolve(null),
        typeof this.core.getQuotaForecast === 'function' ? this.core.getQuotaForecast(includeQuota).catch(() => null as QuotaForecastReport | null) : Promise.resolve(null),
      ]);
      this.storageDashboard.update(analysis, stats, forecast);
    } catch (err) { this.pushLog('warn', `Dashboard refresh note: ${errorMessage(err)}`); }
  }

  private runMigrationExport(format: MigrationActionFormat, includeAlbumMembership: boolean): Promise<MigrationExportSummary> {
    return this.withBusy(`Exporting ${format}…`, async () => {
      const res = await this.core.exportMigration({ format: format === 'immich-script' ? 'immich' : format, includeAlbumMembership });
      const isScript = format === 'immich-script';
      const fileName = isScript ? res.fileName.replace(/\.json$/i, '') + '-album-sync.mjs' : res.fileName;
      triggerBrowserDownload(fileName, isScript ? (res.immichSyncScript ?? '') : res.content, isScript ? 'text/javascript;charset=utf-8' : res.mimeType);
      this.pushLog('success', `Exported "${fileName}" (${res.assetCount} assets, ${res.albumCount} albums).`);
      return { fileName, assetCount: res.assetCount, albumCount: res.albumCount, preflight: res.preflight };
    });
  }

  private loadItemsIntoPreview(
    filterDescription: string, rawItems: readonly MediaItem[], filterPatch: Filter, logMsg: string, suggestedAction?: ActionId
  ): void {
    const items = [...rawItems];
    let totalBytes = 0, consumingCount = 0, consumingBytes = 0;
    for (const it of items) {
      totalBytes += getEffectiveItemBytes(it);
      const cb = getConsumingBytes(it);
      if (cb > 0) { consumingCount++; consumingBytes += cb; }
    }
    this.setSource('library'); this.applyFilterToInputs(filterPatch);
    if (suggestedAction) {
      this.selectedAction = suggestedAction;
      for (const [id, b] of this.actionButtons) b.setAttribute('aria-pressed', String(id === suggestedAction));
      this.renderActionParams();
    }
    this.lastPreview = { source: 'library', filterDescription, items, totalCount: items.length, totalBytes, consumingCount, consumingBytes, elapsedMs: 0, fromLocalIndex: true };
    this.previewGrid.setPreview(this.lastPreview); this.switchTab('filter');
    this.pushLog('info', logMsg);
  }

  private inspectSharedAuditHogs(report: SharedQuotaAuditReport): void {
    const items = report.invisibleHogItems;
    const consumingBytes = items.reduce((s, it) => s + getConsumingBytes(it), 0);
    this.loadItemsIntoPreview(
      `Shared & partner quota hogs (${items.length} items)`,
      items,
      { space: 'consuming', sortBy: 'quota-desc' },
      `Loaded ${items.length} shared-library quota hog item(s) (${formatBytes(consumingBytes)}) into Filter & Preview.`
    );
  }

  private async runSync(mode: 'delta' | 'full'): Promise<void> {
    if (this.busy) return;
    try {
      await this.withBusy(mode === 'full' ? 'Running Full Sync…' : 'Running Delta Sync…', async () => {
        await this.core.syncIndex({ mode });
        this.pushLog('success', `${mode === 'full' ? 'Full' : 'Delta'} sync completed.`);
        await this.refreshDashboard();
      });
    } catch (err) { this.pushLog('error', `Sync failed: ${errorMessage(err)}`); }
  }

  private async runClearIndex(): Promise<void> {
    if (this.busy) return;
    try { await this.core.store?.clearAccount?.(); this.pushLog('info', 'Local index cleared.'); await this.refreshDashboard(); }
    catch (err) { this.pushLog('error', `Failed to clear index: ${errorMessage(err)}`); }
  }

  private async runDateRestoreCanary(payload: DateRestorePayload, flipTz: boolean): Promise<DateRestoreCanaryComparison> {
    const row0 = payload.items[0];
    if (!row0) throw new Error('Date Restore payload has no items.');
    const [, mediaKey, fileName, tsSec, rawTzSec] = row0, effTz = flipTz ? -rawTzSec : rawTzSec;
    if (typeof this.core.dateRestorer?.testOneItem === 'function') {
      const r = await this.core.dateRestorer.testOneItem(payload, flipTz);
      this.pushLog('success', `Date Restore canary applied to "${fileName}".`);
      return { fileName, mediaKey, beforeTimestampMs: r.before?.timestamp, afterTimestampMs: r.after?.timestamp ?? tsSec * 1000, timezoneSec: r.sent?.timezoneSec ?? effTz, applied: true };
    }
    let beforeTimestampMs: number | undefined;
    try { beforeTimestampMs = (await this.core.api?.getItemInfo?.(mediaKey))?.timestamp; } catch { /* ignore */ }
    this.pushLog('info', `Date Restore canary checked "${fileName}".`);
    return { fileName, mediaKey, beforeTimestampMs, afterTimestampMs: tsSec * 1000, timezoneSec: effTz, applied: false };
  }

  private setBusy(busy: boolean, statusLabel: string): void {
    this.busy = busy; this.storageDashboard.setBusy(busy); this.proToolsPanel.setBusy(busy);
    this.fabEl?.classList.toggle('is-busy', busy);
    this.statusPillEl?.setAttribute('data-state', busy ? 'busy' : 'ready');
    if (this.statusTextEl) this.statusTextEl.textContent = statusLabel;
    if (this.previewBtnEl) this.previewBtnEl.disabled = busy;
    if (this.footerStopBtn) this.footerStopBtn.disabled = !busy;
    if (!busy && this.footerProgressMsgEl && this.footerProgressFillEl && this.footerProgressPctEl) {
      this.footerProgressMsgEl.textContent = 'Idle'; this.footerProgressPctEl.textContent = ''; this.footerProgressFillEl.style.width = '0%';
    }
  }

  private renderLogEntries(entries: LogEntry[]): void {
    if (this.logCountBadgeEl) this.logCountBadgeEl.textContent = `${entries.length.toLocaleString()} entries`;
    const c = this.logConsoleEl;
    if (!c) return;
    const nearBottom = c.scrollHeight - c.scrollTop - c.clientHeight < 48;
    clearChildren(c);
    const frag = document.createDocumentFragment();
    for (const e of entries.slice(-200)) {
      frag.appendChild(el('div', { className: 'gptb-log-line', 'data-level': e.level, 'data-log-id': String(e.id) },
        el('span', { className: 'gptb-log-ts' }, new Date(e.ts).toISOString().slice(11, 19)), el('span', { className: 'gptb-log-lvl' }, e.level), el('span', undefined, e.message)
      ));
    }
    c.appendChild(frag);
    if (nearBottom) c.scrollTop = c.scrollHeight;
  }

  private resolveCurrentAccount(): string {
    try { return getSessionContext().account; } catch { return this.options.demoMode ? 'demo@photos.local' : 'offline'; }
  }

  private injectNavbarButtonIfPresent(): void {
    const navbar = document.querySelector('.J3TAe, .c9yG5b');
    if (!navbar || document.getElementById('gptb-nav-btn')) return;
    const b = el('button', { id: 'gptb-nav-btn', type: 'button', title: 'Open Google Photos Toolbox', 'aria-label': 'Open Google Photos Toolbox' }, svgIcon(ICONS.toolbox, 20));
    Object.assign(b.style, { background: 'transparent', border: 'none', cursor: 'pointer', color: 'inherit', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: '44px', minHeight: '44px', borderRadius: '999px' });
    b.addEventListener('click', () => this.toggle());
    navbar.appendChild(b); this.navButtonInjected = b;
  }

  private installRouteObserver(): void {
    const tw = getPageWindow() ?? window;
    this.routeTargetWindow = tw;
    for (const w of new Set([tw, window])) { w.addEventListener('popstate', this.handleRouteEvent); w.addEventListener('hashchange', this.handleRouteEvent); }
    const h = tw.history;
    if (!h) return;
    for (const m of ['pushState', 'replaceState'] as const) {
      if (typeof h[m] === 'function' && !this.origHistoryMethods[m]) {
        const orig = h[m].bind(h); this.origHistoryMethods[m] = h[m];
        h[m] = (...args: Parameters<History['pushState']>): void => { orig(...args); this.refreshRouteState(); };
      }
    }
  }

  private teardownRouteObserver(): void {
    const tw = this.routeTargetWindow ?? getPageWindow() ?? window;
    for (const w of new Set([tw, window])) { w.removeEventListener('popstate', this.handleRouteEvent); w.removeEventListener('hashchange', this.handleRouteEvent); }
    const h = tw.history;
    if (h) for (const m of ['pushState', 'replaceState'] as const) { if (this.origHistoryMethods[m]) { h[m] = this.origHistoryMethods[m]!; delete this.origHistoryMethods[m]; } }
    this.routeTargetWindow = null;
  }
}
