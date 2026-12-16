import { PhotosApiClient } from '../api/client';
import { getPageWindow, getSessionContext } from '../env/session';
import { DeltaSyncEngine, applyBulkMediaInfo } from '../storage/delta-sync';
import { LibraryIndexStore } from '../storage/idb-index';
import {
  DEFAULT_ENGINE_SETTINGS,
  type AccountSnapshot, type ActionExecutionOptions, type ActionId, type Album,
  type AutomationPlaybook, type BurstRoiTriageReport, type BurstTriageOptions, type DryRunPreview,
  type DuplicateMergeOptions, type DuplicateMergePlan, type DuplicateMergeResult,
  type EngineSettings, type Filter, type IndexStats, type JobSummary, type LogLevel,
  type MediaItem, type MigrationExportOptions, type MigrationExportResult, type MigrationPreflightReport,
  type MultiAccountDiffOptions, type MultiAccountDiffReport, type PlaybookExecutionResult,
  type PlaybookSimulationReport, type ProgressEvent, type QuotaForecastReport, type SharedLink,
  type SharedQuotaAuditReport, type SimilarityCluster, type Source, type StorageAnalysis,
  type TakeoutApplyOptions, type TakeoutApplyResult, type TakeoutReconcileOptions, type TakeoutReconciliationReport,
} from '../types';
import { analyzeBurstsAndStorageRoi } from './burst-triage';
import { DateRestorerEngine } from './date-restorer';
import { executeDuplicateMerge, planDuplicateMerge } from './duplicate-merger';
import { ActionExecutor, READ_ONLY_ACTIONS, acquireWakeLock, releaseWakeLock } from './executor';
import { filterMediaSinglePass, needsExtendedInfo, normalizeStringList, sortMediaItems, validateFilter } from './filters';
import { buildImmichAlbumSyncScript, buildImmichManifest, buildMigrationPreflight, exportMigrationBundle } from './migration-bridge';
import { buildAccountSnapshot, diffAccountLibraries, parseAccountSnapshot } from './multi-account-diff';
import { BUILTIN_PLAYBOOKS, executePlaybook, simulatePlaybook, validatePlaybook } from './playbooks';
import { forecastStorageQuota } from './quota-forecast';
import { analyzeStorage, generateFilterDescription } from './recipes';
import { auditSharedLibraryQuota } from './shared-audit';
import { chunkArray, getEffectiveItemBytes } from './shared';
import { findExactDuplicates, findSimilarItems } from './similarity';
import { applyTakeoutReconciliation, parseTakeoutInput, reconcileTakeoutAgainstCloud } from './takeout-reconciler';

export const TOOLBOX_VERSION = '3.0.0';

const VALID_ACTION_IDS: ReadonlySet<string> = new Set<ActionId>([
  'toExistingAlbum', 'toNewAlbum', 'removeFromAlbum', 'toTrash', 'restoreTrash',
  'toArchive', 'unArchive', 'toFavorite', 'unFavorite', 'lock', 'unLock',
  'copyDescFromOther', 'setDateFromFilename', 'exportMetadata', 'exportJson',
  'deleteGeoData', 'setGeoData',
]);

const RECONCILE_PATCHES: Partial<Record<ActionId, Partial<MediaItem>>> = {
  toArchive: { isArchived: true }, unArchive: { isArchived: false },
  toFavorite: { isFavorite: true }, unFavorite: { isFavorite: false },
};

export interface ToolboxCoreOptions {
  api?: PhotosApiClient; store?: LibraryIndexStore; syncEngine?: DeltaSyncEngine;
  executor?: ActionExecutor; dateRestorer?: DateRestorerEngine; account?: string;
  settings?: Partial<EngineSettings>;
  onProgress?: (event: ProgressEvent) => void; onLog?: (level: LogLevel, message: string) => void;
  albumMembershipProvider?: () => Promise<Map<string, Set<string>>>;
}
export interface GlobalToolboxHandle {
  core: ToolboxCore; api: PhotosApiClient; store: LibraryIndexStore; dateRestorer: DateRestorerEngine; version: string;
}
interface AbortSignalFlag { aborted: boolean; }

/** Bounded-concurrency fan-out rejecting on first error and signaling siblings to stop. */
export async function allOrFirstError<T, R>(
  items: readonly T[], concurrency: number, workerFn: (item: T, signal: AbortSignalFlag) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const signal: AbortSignalFlag = { aborted: false };
  let nextIdx = 0, firstError: unknown = null, hasError = false;
  const count = Math.min(Math.max(1, Math.floor(concurrency)), items.length);

  await Promise.all(Array.from({ length: count }, async () => {
    while (!signal.aborted && nextIdx < items.length) {
      const idx = nextIdx++;
      try { results[idx] = await workerFn(items[idx], signal); }
      catch (err) {
        if (!hasError) { hasError = true; firstError = err; signal.aborted = true; }
        return;
      }
    }
  }));
  if (hasError) throw firstError;
  return results;
}

const resolveDefaultAccount = (): string => { try { return getSessionContext().account || 'default'; } catch { return 'default'; } };
const needsEnrich = (i: MediaItem): boolean =>
  i.enrichedAt == null && i.size == null && i.spaceTaken == null && i.takesUpSpace == null && i.isOriginalQuality == null && i.fileName == null;

function validateExecutionOptions(opts: ActionExecutionOptions): void {
  if (!VALID_ACTION_IDS.has(opts.actionId)) throw new Error(`Unsupported action: "${String(opts.actionId)}"`);
  const fErr = validateFilter(opts.filter);
  if (fErr) throw new Error(fErr);
  if (!opts.preloadedItems && opts.source === 'search' && !opts.filter.searchQuery?.trim()) {
    throw new Error('Search source requires a non-empty searchQuery.');
  }
  if (opts.actionId === 'toExistingAlbum' && !opts.targetAlbum?.mediaKey?.trim()) {
    throw new Error('Action "toExistingAlbum" requires a targetAlbum with a valid mediaKey.');
  }
  if (opts.actionId === 'toNewAlbum' && !opts.newTargetAlbumName?.trim()) {
    throw new Error('Action "toNewAlbum" requires a non-empty newTargetAlbumName.');
  }
  if (opts.actionId === 'setGeoData') {
    const g = opts.geoParams;
    if (!g || g.center?.length < 2 || g.visible1?.length < 2 || g.visible2?.length < 2 || !Number.isFinite(g.scale) || !g.gMapsPlaceId?.trim()) {
      throw new Error('Action "setGeoData" requires valid geoParams (center, visible1, visible2, scale, gMapsPlaceId).');
    }
  }
}

/** Main orchestrator for Google Photos Toolbox: run isolation, sync, preview, execution & Pro tools. */
export class ToolboxCore {
  readonly api: PhotosApiClient;
  readonly store: LibraryIndexStore;
  readonly syncEngine: DeltaSyncEngine;
  readonly executor: ActionExecutor;
  readonly dateRestorer: DateRestorerEngine;

  private readonly accountName: string;
  private currentSettings: EngineSettings;
  private readonly onProgress?: (event: ProgressEvent) => void;
  private readonly onLog?: (level: LogLevel, message: string) => void;
  private readonly albumMembershipProvider?: () => Promise<Map<string, Set<string>>>;

  private runCounter = 0;
  private activeRunId = 0;
  private stopEpoch = 0;
  private runInFlight = false;
  private readonly inFlightRunIds = new Set<number>();
  private syncRunId = 0;

  constructor(options: ToolboxCoreOptions = {}) {
    this.accountName = options.account ?? resolveDefaultAccount();
    this.currentSettings = { ...DEFAULT_ENGINE_SETTINGS, ...options.settings };
    this.onProgress = options.onProgress;
    this.onLog = options.onLog;
    this.albumMembershipProvider = options.albumMembershipProvider;

    this.api = options.api ?? new PhotosApiClient();
    this.store = options.store ?? new LibraryIndexStore(this.accountName);
    this.syncEngine = options.syncEngine ?? new DeltaSyncEngine(this.api, this.store, {
      isActive: () => this.syncRunId === 0 || this.activeRunId === this.syncRunId,
      onProgress: this.onProgress, onLog: this.onLog,
    });
    const sharedDeps = { api: this.api, store: this.store, account: this.accountName, onProgress: this.onProgress, onLog: this.onLog };
    this.executor = options.executor ?? new ActionExecutor({ ...sharedDeps, settings: this.currentSettings });
    this.dateRestorer = options.dateRestorer ?? new DateRestorerEngine(sharedDeps);
  }

  get account(): string { return this.accountName; }
  get settings(): EngineSettings { return { ...this.currentSettings }; }
  get isBusy(): boolean { return this.runInFlight; }

  updateSettings(patch: Partial<EngineSettings>): EngineSettings {
    this.currentSettings = { ...this.currentSettings, ...patch };
    return this.settings;
  }

  stop(): void { this.activeRunId = 0; this.stopEpoch++; }

  private async withRun<T>(useWakeLock: boolean, fn: (runId: number, isActive: () => boolean) => Promise<T>): Promise<T> {
    if (this.activeRunId !== 0) throw new Error('Another task is already running. Stop it before starting a new one.');
    const runId = ++this.runCounter;
    this.activeRunId = runId;
    this.inFlightRunIds.add(runId);
    this.runInFlight = true;
    const wake = useWakeLock ? await acquireWakeLock() : null;
    try {
      return await fn(runId, () => this.activeRunId === runId);
    } finally {
      await releaseWakeLock(wake);
      this.inFlightRunIds.delete(runId);
      if (this.activeRunId === runId) this.activeRunId = 0;
      this.runInFlight = this.inFlightRunIds.size > 0;
    }
  }

  async syncIndex(modeOrOpts: 'delta' | 'full' | { mode?: 'delta' | 'full' } = 'delta'): Promise<IndexStats> {
    const mode = typeof modeOrOpts === 'string' ? modeOrOpts : (modeOrOpts.mode ?? 'delta');
    return this.withRun(false, async (runId) => {
      this.syncRunId = runId;
      try {
        await this.syncEngine.syncLibrary(mode, { parallelSlices: this.currentSettings.parallelTimeSlices });
        return await this.store.getStats();
      } finally {
        if (this.syncRunId === runId) this.syncRunId = 0;
      }
    });
  }

  async getAlbums(forceRefresh = false): Promise<Album[]> {
    if (!forceRefresh && this.currentSettings.useLocalIndex) {
      const cached = await this.store.getAlbums();
      if (cached.length > 0) return cached;
    }
    const seen = new Set<string>();
    const albums = (await this.paginateGeneric((p) => this.api.getAlbums(p))).filter((a) => {
      if (!a.mediaKey || seen.has(a.mediaKey)) return false;
      seen.add(a.mediaKey);
      return true;
    });
    if (this.currentSettings.useLocalIndex) await this.store.putAlbums(albums, { replace: true });
    return albums;
  }

  async getStorageAnalysis(includeQuota = false): Promise<StorageAnalysis> {
    const quota = includeQuota ? await this.api.getStorageQuota() : undefined;
    if (this.currentSettings.useLocalIndex && typeof this.store.getColumnarIndex === 'function') {
      return (await this.store.getColumnarIndex()).analyzeStorageFast(quota);
    }
    return analyzeStorage(await this.store.getAllMedia(), quota);
  }

  async preview(source: Source, filter: Filter): Promise<DryRunPreview> {
    const err = validateFilter(filter);
    if (err) throw new Error(err);
    if (source === 'search' && !filter.searchQuery?.trim()) throw new Error('Search source requires a non-empty searchQuery.');
    return this.runPreview(source, filter, () => true, this.currentSettings);
  }

  async execute(options: ActionExecutionOptions): Promise<JobSummary> {
    validateExecutionOptions(options);
    const startMs = Date.now();
    const settings: EngineSettings = { ...this.currentSettings, ...options.settings };

    return this.withRun(false, async (_runId, isActive) => {
      let wake: Awaited<ReturnType<typeof acquireWakeLock>> = null;
      try {
        let items = options.preloadedItems
          ? [...options.preloadedItems]
          : (await this.runPreview(options.source, options.filter, isActive, settings)).items;

        if (!isActive()) {
          return {
            actionId: options.actionId, source: options.source, matchedCount: items.length,
            appliedCount: 0, failedCount: 0, notProcessedCount: items.length,
            stopped: true, canary: Boolean(options.canaryOnly), elapsedMs: Date.now() - startMs,
            failedKeys: [], notProcessedKeys: items.map((i) => i.mediaKey),
          };
        }
        if (options.selectedMediaKeys?.size) items = items.filter((i) => options.selectedMediaKeys!.has(i.mediaKey));
        if (settings.keepScreenAwake && !READ_ONLY_ACTIONS.has(options.actionId)) wake = await acquireWakeLock();

        const summary = await this.executor.execute({
          actionId: options.actionId, source: options.source, items,
          targetAlbum: options.targetAlbum, newTargetAlbumName: options.newTargetAlbumName,
          geoParams: options.geoParams, canaryOnly: options.canaryOnly,
          preserveAlbumOrder: Boolean(options.filter.sortBy || options.filter.sortBySize === 'true'),
          settings, account: this.accountName, isActive, onProgress: this.onProgress, onLog: this.onLog,
        });

        if (settings.useLocalIndex && summary.appliedCount > 0) await this.reconcileLocalIndex(options, items, summary);
        return summary;
      } finally {
        await releaseWakeLock(wake);
      }
    });
  }

  attachGlobalApi(): void {
    const win = getPageWindow();
    if (!win) return;
    win.gptb = { core: this, api: this.api, store: this.store, dateRestorer: this.dateRestorer, version: TOOLBOX_VERSION } satisfies GlobalToolboxHandle;
    win.gptkApi = this.api;
    win.gptkCore = this;
  }

  private async runPreview(source: Source, filter: Filter, isActive: () => boolean, settings: EngineSettings): Promise<DryRunPreview> {
    const startMs = Date.now();
    const filterDescription = generateFilterDescription(filter);
    let fromLocalIndex = false;
    let items: MediaItem[] = [];

    if (source === 'library' && settings.useLocalIndex) {
      const local = await this.store.getAllMedia();
      if (local.length > 0) { fromLocalIndex = true; items = local; }
    }
    if (!fromLocalIndex) items = await this.fetchSourceItems(source, filter, isActive, settings);

    const empty = (): DryRunPreview => ({
      source, filterDescription, items: [], totalCount: 0, totalBytes: 0,
      consumingCount: 0, consumingBytes: 0, elapsedMs: Date.now() - startMs, fromLocalIndex,
    });
    if (!isActive()) return empty();
    if (needsExtendedInfo(filter) && items.length > 0) items = await this.enrichMissingItems(items, settings, isActive, fromLocalIndex);
    if (!isActive()) return empty();

    const excludedDedupKeys = await this.collectExcludedDedupKeys(filter, isActive, settings);
    if (!isActive()) return empty();

    const filterOpts = { excludedDedupKeys: excludedDedupKeys.size > 0 ? excludedDedupKeys : undefined };
    let filtered = sortMediaItems(
      fromLocalIndex && typeof this.store.getColumnarIndex === 'function'
        ? (await this.store.getColumnarIndex()).queryItems(filter, filterOpts)
        : filterMediaSinglePass(items, filter, filterOpts),
      filter
    );

    let clusters: SimilarityCluster[] | undefined;
    if (filter.exactDuplicates) {
      clusters = findExactDuplicates(filtered);
      filtered = clusters.flatMap((c) => c.all);
    } else if (filter.similarityThreshold?.trim()) {
      const sim = await findSimilarItems(filtered, filter, {
        concurrency: settings.similarityConcurrency, store: settings.useLocalIndex ? this.store : undefined,
        isActive, onProgress: this.onProgress, onLog: this.onLog,
      });
      clusters = sim.clusters;
      filtered = sim.flattened;
    }

    let totalBytes = 0, consumingCount = 0, consumingBytes = 0;
    for (const item of filtered) {
      const bytes = getEffectiveItemBytes(item);
      totalBytes += bytes;
      if (item.takesUpSpace === true) {
        consumingCount++;
        consumingBytes += typeof item.spaceTaken === 'number' && item.spaceTaken > 0 ? item.spaceTaken : bytes;
      } else if (item.takesUpSpace == null && typeof item.spaceTaken === 'number' && item.spaceTaken > 0) {
        consumingCount++;
        consumingBytes += item.spaceTaken;
      }
    }

    return {
      source, filterDescription, items: filtered, totalCount: filtered.length,
      totalBytes, consumingCount, consumingBytes, ...(clusters ? { clusters } : {}),
      elapsedMs: Date.now() - startMs, fromLocalIndex,
    };
  }

  private async fetchSourceItems(source: Source, filter: Filter, isActive: () => boolean, settings: EngineSettings): Promise<MediaItem[]> {
    const simple: Partial<Record<Source, (pageId: string | null) => Promise<{ items?: MediaItem[]; nextPageId?: string }>>> = {
      library: (p) => filter.dateType === 'uploaded' ? this.api.getItemsByUploadedDate(p) : this.api.getItemsByTakenDate(null, null, p, 500),
      search: (p) => this.api.search(filter.searchQuery?.trim() ?? '', p),
      trash: (p) => this.api.getTrashItems(p),
      lockedFolder: (p) => this.api.getLockedFolderItems(p),
      favorites: (p) => this.api.getFavoriteItems(p),
    };
    if (simple[source]) return this.paginateGeneric(simple[source]!, isActive);

    if (source === 'albums') {
      const allAlbums = await this.getAlbums();
      const map = new Map(allAlbums.map((a) => [a.mediaKey, a]));
      const inc = normalizeStringList(filter.albumsInclude);
      const keys = inc.length > 0 ? inc : allAlbums.map((a) => a.mediaKey);
      return (await allOrFirstError(keys, settings.maxConcurrentBatchApiReq, (k, sig) => {
        const meta = map.get(k);
        return this.fetchAlbumItems(k, meta?.title, meta?.isShared, meta?.authKey ?? null, () => isActive() && !sig.aborted);
      })).flat();
    }
    if (source === 'sharedLinks') {
      const links = await this.paginateGeneric((p) => this.api.getSharedLinks(p), isActive);
      return (await allOrFirstError(links, settings.maxConcurrentBatchApiReq, (link, sig) =>
        this.fetchAlbumItems(link.mediaKey, undefined, true, link.linkId ?? null, () => isActive() && !sig.aborted)
      )).flat();
    }
    throw new Error(`Unsupported source: "${String(source)}"`);
  }

  private async paginateGeneric<T>(
    fetchPage: (pageId: string | null) => Promise<{ items?: T[]; nextPageId?: string }>,
    isActive: () => boolean = () => true
  ): Promise<T[]> {
    const items: T[] = [];
    let pageId: string | null = null;
    while (isActive()) {
      const page = await fetchPage(pageId);
      if (page.items) items.push(...page.items);
      const next = page.nextPageId ?? null;
      if (!next || next === pageId) break;
      pageId = next;
    }
    return items;
  }

  private async fetchAlbumItems(albumKey: string, title: string | undefined, isShared: boolean | undefined, authKey: string | null, isActive: () => boolean): Promise<MediaItem[]> {
    const items: MediaItem[] = [];
    let pageId: string | null = null, resTitle = title, resShared = Boolean(isShared);
    while (isActive()) {
      const page = await this.api.getAlbumPage(albumKey, pageId, authKey);
      if (!resTitle && page.title) resTitle = page.title;
      if (!resShared && (page.authKey || (page.members && page.members.length > 1))) resShared = true;
      for (const it of page.items ?? []) {
        items.push({ ...it, sourceAlbumMediaKey: albumKey, sourceAlbumTitle: resTitle, sourceAlbumIsShared: resShared });
      }
      const next = page.nextPageId ?? null;
      if (!next || next === pageId) break;
      pageId = next;
    }
    return items;
  }

  private async collectExcludedDedupKeys(filter: Filter, isActive: () => boolean, settings: EngineSettings): Promise<Set<string>> {
    const excluded = new Set<string>();
    const excAlbums = normalizeStringList(filter.albumsExclude);
    const excShared = filter.excludeShared === 'true';
    if (excAlbums.length === 0 && !excShared) return excluded;

    const albumKeys = new Set(excAlbums);
    let links: SharedLink[] = [];
    if (excShared) {
      const [albums, sharedLinks] = await Promise.all([this.getAlbums(), this.paginateGeneric((p) => this.api.getSharedLinks(p), isActive)]);
      for (const a of albums) if (a.isShared && a.mediaKey) albumKeys.add(a.mediaKey);
      links = sharedLinks;
    }
    const targets = [
      ...Array.from(albumKeys, (mediaKey) => ({ mediaKey, isShared: undefined as boolean | undefined, authKey: null as string | null })),
      ...links.map((l) => ({ mediaKey: l.mediaKey, isShared: true as boolean | undefined, authKey: l.linkId ?? null })),
    ];
    if (targets.length > 0 && isActive()) {
      const fetched = await allOrFirstError(targets, settings.maxConcurrentBatchApiReq, (t, sig) =>
        this.fetchAlbumItems(t.mediaKey, undefined, t.isShared, t.authKey, () => isActive() && !sig.aborted)
      );
      for (const it of fetched.flat()) if (it.dedupKey) excluded.add(it.dedupKey);
    }
    return excluded;
  }

  private async enrichMissingItems(items: MediaItem[], settings: EngineSettings, isActive: () => boolean, persist: boolean): Promise<MediaItem[]> {
    const seen = new Set<string>();
    const missingKeys = items.filter((it) => needsEnrich(it) && !seen.has(it.mediaKey) && Boolean(seen.add(it.mediaKey))).map((it) => it.mediaKey);
    if (missingKeys.length === 0) return items;

    const infoByKey = new Map<string, Awaited<ReturnType<PhotosApiClient['getBatchMediaInfo']>>[number]>();
    await allOrFirstError(chunkArray(missingKeys, settings.infoSize), settings.maxConcurrentBatchApiReq, async (chunk, sig) => {
      if (!isActive() || sig.aborted) return;
      for (const entry of await this.api.getBatchMediaInfo(chunk)) if (entry?.mediaKey) infoByKey.set(entry.mediaKey, entry);
    });

    const now = Date.now();
    const toStore: MediaItem[] = [];
    const result = items.map((item) => {
      const info = infoByKey.get(item.mediaKey);
      if (!info) return item;
      const merged = applyBulkMediaInfo(item, info, now);
      toStore.push(merged);
      return merged;
    });
    if (persist && toStore.length > 0) await this.store.putMediaBatch(toStore);
    return result;
  }

  private async reconcileLocalIndex(options: ActionExecutionOptions, items: MediaItem[], summary: JobSummary): Promise<void> {
    const working = options.canaryOnly && items.length > 0 ? [items[0]] : items;
    const failed = new Set(summary.failedKeys), skipped = new Set(summary.notProcessedKeys);
    const applied = working.filter((it) => !failed.has(it.mediaKey) && !skipped.has(it.mediaKey));
    if (applied.length === 0) return;

    if (options.actionId === 'toTrash' || options.actionId === 'lock') {
      await this.store.deleteMediaKeys(applied.map((i) => i.mediaKey));
    } else if (RECONCILE_PATCHES[options.actionId]) {
      await this.store.putMediaBatch(applied.map((i) => ({ ...i, ...RECONCILE_PATCHES[options.actionId] })));
    } else if (options.actionId === 'copyDescFromOther' || options.actionId === 'setDateFromFilename') {
      await this.store.putMediaBatch(applied);
    }
  }

  // --- v2.0 Pro Toolbox Orchestrators ---

  async collectAlbumMembership(albums?: readonly Album[], options?: { sharedOnly?: boolean }): Promise<Map<string, Set<string>>> {
    if (this.albumMembershipProvider) return this.albumMembershipProvider();
    const targets = (albums ?? (await this.getAlbums())).filter((a) => Boolean(a.mediaKey) && (!options?.sharedOnly || a.isShared === true));
    const membership = new Map<string, Set<string>>();
    if (targets.length === 0) return membership;

    const fetched = await allOrFirstError(targets, this.currentSettings.maxConcurrentBatchApiReq, async (a) => ({
      albumKey: a.mediaKey,
      items: await this.fetchAlbumItems(a.mediaKey, undefined, a.isShared, null, () => true),
    }));
    for (const { albumKey, items } of fetched) {
      const keys = new Set<string>();
      for (const it of items) { if (it.mediaKey) keys.add(it.mediaKey); if (it.dedupKey) keys.add(it.dedupKey); }
      membership.set(albumKey, keys);
    }
    return membership;
  }

  async getQuotaForecast(includeQuota = true): Promise<QuotaForecastReport> {
    await this.store.init();
    const [items, albums, quota] = await Promise.all([
      this.store.getAllMedia(), this.store.getAlbums(),
      includeQuota ? this.api.getStorageQuota().catch(() => null) : Promise.resolve(null),
    ]);
    const membership = this.albumMembershipProvider ? await this.albumMembershipProvider() : undefined;
    return forecastStorageQuota(items, quota, { sharedAudit: auditSharedLibraryQuota(items, albums, membership) });
  }

  async getMigrationPreflight(options?: { includeAlbumMembership?: boolean }): Promise<{
    preflight: MigrationPreflightReport; items: MediaItem[]; albums: Album[]; albumMembership?: Map<string, Set<string>>;
  }> {
    await this.store.init();
    const [items, albums] = await Promise.all([this.store.getAllMedia(), this.getAlbums()]);
    const albumMembership = options?.includeAlbumMembership || this.albumMembershipProvider ? await this.collectAlbumMembership(albums) : undefined;
    return { preflight: buildMigrationPreflight(items, albums, albumMembership), items, albums, albumMembership };
  }

  async exportMigration(
    options: Omit<MigrationExportOptions, 'account'> & { includeAlbumMembership?: boolean }
  ): Promise<MigrationExportResult & { immichSyncScript?: string }> {
    const { items, albums, albumMembership } = await this.getMigrationPreflight({ includeAlbumMembership: options.includeAlbumMembership });
    const effectiveMembership = options.albumMembership ?? albumMembership;
    const result = exportMigrationBundle(items, albums, { ...options, account: this.accountName, albumMembership: effectiveMembership });
    const immichSyncScript = options.format === 'immich'
      ? buildImmichAlbumSyncScript(buildImmichManifest(items, albums, { account: this.accountName, albumMembership: effectiveMembership, exportedAt: options.exportedAt }))
      : undefined;
    return { ...result, immichSyncScript };
  }

  async reconcileTakeout(rawText: string, options?: TakeoutReconcileOptions): Promise<{ report: TakeoutReconciliationReport; warnings: string[] }> {
    await this.store.init();
    const parsed = parseTakeoutInput(rawText);
    const cloudItems = await this.store.getAllMedia();
    return {
      report: reconcileTakeoutAgainstCloud(parsed.entries, cloudItems, parsed.format, { ...options, account: options?.account ?? parsed.account ?? this.accountName }),
      warnings: parsed.warnings,
    };
  }

  async applyTakeoutReconciliation(report: TakeoutReconciliationReport, options?: TakeoutApplyOptions): Promise<TakeoutApplyResult> {
    return this.withRun(options?.keepScreenAwake !== false, (_runId, isActive) =>
      applyTakeoutReconciliation(
        report,
        { api: this.api, dateRestorer: this.dateRestorer, store: this.store, isStopped: () => !isActive() },
        { ...options, account: options?.account ?? this.accountName, onProgress: options?.onProgress ?? this.onProgress, onLog: options?.onLog ?? this.onLog }
      )
    );
  }

  async planDuplicateMerge(
    clusters?: readonly SimilarityCluster[],
    options?: DuplicateMergeOptions & { includeAlbumMembership?: boolean }
  ): Promise<DuplicateMergePlan> {
    await this.store.init();
    const [items, albums] = await Promise.all([this.store.getAllMedia(), this.getAlbums()]);
    const targetClusters = clusters ?? findExactDuplicates(items);
    const albumMembership = options?.albumMembership ?? (options?.includeAlbumMembership || this.albumMembershipProvider ? await this.collectAlbumMembership(albums) : undefined);
    return planDuplicateMerge(targetClusters, { ...options, albums: options?.albums ?? albums, albumMembership });
  }

  async executeDuplicateMerge(plan: DuplicateMergePlan, options?: DuplicateMergeOptions): Promise<DuplicateMergeResult> {
    return this.withRun(this.currentSettings.keepScreenAwake, async (_runId, isActive) => {
      const albums = options?.albums ?? (await this.getAlbums().catch(() => [] as Album[]));
      return executeDuplicateMerge(
        plan,
        { api: this.api, store: this.store, isStopped: () => !isActive(), onProgress: this.onProgress, onLog: this.onLog },
        { ...options, albums }
      );
    });
  }

  async auditSharedQuota(options?: {
    includeAlbumMembership?: boolean; partnerActorId?: string; gaiaId?: string; partnerSharedKeys?: ReadonlySet<string>;
  }): Promise<SharedQuotaAuditReport> {
    await this.store.init();
    const [items, albums] = await Promise.all([this.store.getAllMedia(), this.getAlbums()]);
    const membership = options?.includeAlbumMembership || this.albumMembershipProvider ? await this.collectAlbumMembership(albums, { sharedOnly: true }) : undefined;
    let partnerKeys = options?.partnerSharedKeys;
    if (!partnerKeys && options?.partnerActorId && options?.gaiaId) {
      try {
        const partnerItems = await this.paginateGeneric<MediaItem>((p) => this.api.getPartnerSharedMedia(options.partnerActorId!, options.gaiaId!, p));
        const collected = new Set<string>();
        for (const it of partnerItems) { if (it.mediaKey) collected.add(it.mediaKey); if (it.dedupKey) collected.add(it.dedupKey); }
        partnerKeys = collected;
      } catch { /* partner sharing unavailable */ }
    }
    return auditSharedLibraryQuota(items, albums, membership, partnerKeys);
  }

  // --- v3.0 Pro Expansion Orchestrators ---

  async exportAccountSnapshot(): Promise<AccountSnapshot> {
    await this.store.init();
    const [items, albums] = await Promise.all([this.store.getAllMedia(), this.store.getAlbums()]);
    return buildAccountSnapshot(items, this.accountName, albums);
  }

  async listLocalAccounts(): Promise<string[]> {
    await this.store.init();
    return typeof this.store.listIndexedAccounts === 'function' ? this.store.listIndexedAccounts() : [this.accountName];
  }

  async diffAgainstAccount(rawOrSnapshot: string | AccountSnapshot, options?: MultiAccountDiffOptions): Promise<MultiAccountDiffReport> {
    await this.store.init();
    const primary = await this.store.getAllMedia();
    const parsed = typeof rawOrSnapshot === 'string' ? parseAccountSnapshot(rawOrSnapshot) : { account: rawOrSnapshot.account, items: rawOrSnapshot.items };
    return diffAccountLibraries(primary, parsed.items, {
      ...options, primaryAccount: options?.primaryAccount ?? this.accountName, secondaryAccount: options?.secondaryAccount ?? parsed.account,
    });
  }

  async analyzeBurstsAndRoi(options?: BurstTriageOptions): Promise<BurstRoiTriageReport> {
    await this.store.init();
    return analyzeBurstsAndStorageRoi(await this.store.getAllMedia(), options);
  }

  async getPlaybooks(): Promise<AutomationPlaybook[]> {
    await this.store.init();
    const custom = (await this.store.getMeta<AutomationPlaybook[]>('custom_playbooks_v1')) ?? [];
    return [...BUILTIN_PLAYBOOKS, ...custom];
  }

  async saveCustomPlaybook(pb: AutomationPlaybook): Promise<AutomationPlaybook[]> {
    const err = validatePlaybook(pb);
    if (err) throw new Error(err);
    await this.store.init();
    const custom = ((await this.store.getMeta<AutomationPlaybook[]>('custom_playbooks_v1')) ?? []).filter((p) => p.id !== pb.id);
    custom.push(pb);
    await this.store.setMeta('custom_playbooks_v1', custom);
    return [...BUILTIN_PLAYBOOKS, ...custom];
  }

  async deleteCustomPlaybook(id: string): Promise<AutomationPlaybook[]> {
    await this.store.init();
    const custom = ((await this.store.getMeta<AutomationPlaybook[]>('custom_playbooks_v1')) ?? []).filter((p) => p.id !== id);
    await this.store.setMeta('custom_playbooks_v1', custom);
    return [...BUILTIN_PLAYBOOKS, ...custom];
  }

  async simulatePlaybook(pb: AutomationPlaybook): Promise<PlaybookSimulationReport> {
    await this.store.init();
    const [items, columnarIndex] = await Promise.all([
      this.store.getAllMedia(),
      typeof this.store.getColumnarIndex === 'function' ? this.store.getColumnarIndex() : Promise.resolve(undefined),
    ]);
    return simulatePlaybook(pb, items, { columnarIndex });
  }

  async executePlaybook(pb: AutomationPlaybook, options?: { canaryOnly?: boolean }): Promise<PlaybookExecutionResult> {
    const startEpoch = this.stopEpoch;
    return executePlaybook(pb, this, { canaryOnly: options?.canaryOnly, isStopped: () => this.stopEpoch !== startEpoch });
  }
}
