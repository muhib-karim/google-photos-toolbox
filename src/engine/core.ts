import { PhotosApiClient } from '../api/client';
import { getPageWindow, getSessionContext } from '../env/session';
import { DeltaSyncEngine } from '../storage/delta-sync';
import { LibraryIndexStore } from '../storage/idb-index';
import {
  DEFAULT_ENGINE_SETTINGS,
  type ActionExecutionOptions,
  type ActionId,
  type Album,
  type DryRunPreview,
  type DuplicateMergeOptions,
  type DuplicateMergePlan,
  type DuplicateMergeResult,
  type EngineSettings,
  type Filter,
  type IndexStats,
  type JobSummary,
  type LogLevel,
  type MediaItem,
  type MigrationExportOptions,
  type MigrationExportResult,
  type MigrationPreflightReport,
  type ProgressEvent,
  type QuotaForecastReport,
  type SharedLink,
  type SharedQuotaAuditReport,
  type SimilarityCluster,
  type Source,
  type StorageAnalysis,
  type TakeoutApplyOptions,
  type TakeoutApplyResult,
  type TakeoutReconcileOptions,
  type TakeoutReconciliationReport,
} from '../types';
import { DateRestorerEngine } from './date-restorer';
import { executeDuplicateMerge, planDuplicateMerge } from './duplicate-merger';
import {
  ActionExecutor,
  READ_ONLY_ACTIONS,
  acquireWakeLock,
  releaseWakeLock,
} from './executor';
import {
  filterMediaSinglePass,
  needsExtendedInfo,
  normalizeStringList,
  sortMediaItems,
  validateFilter,
} from './filters';
import {
  buildImmichAlbumSyncScript,
  buildImmichManifest,
  buildMigrationPreflight,
  exportMigrationBundle,
} from './migration-bridge';
import { forecastStorageQuota } from './quota-forecast';
import { analyzeStorage, generateFilterDescription } from './recipes';
import { auditSharedLibraryQuota } from './shared-audit';
import { findExactDuplicates, findSimilarItems } from './similarity';
import {
  applyTakeoutReconciliation,
  parseTakeoutInput,
  reconcileTakeoutAgainstCloud,
} from './takeout-reconciler';

export const TOOLBOX_VERSION = '2.0.0';

const VALID_ACTION_IDS: ReadonlySet<string> = new Set<ActionId>([
  'toExistingAlbum',
  'toNewAlbum',
  'removeFromAlbum',
  'toTrash',
  'restoreTrash',
  'toArchive',
  'unArchive',
  'toFavorite',
  'unFavorite',
  'lock',
  'unLock',
  'copyDescFromOther',
  'setDateFromFilename',
  'exportMetadata',
  'exportJson',
  'deleteGeoData',
  'setGeoData',
]);

export interface ToolboxCoreOptions {
  api?: PhotosApiClient;
  store?: LibraryIndexStore;
  syncEngine?: DeltaSyncEngine;
  executor?: ActionExecutor;
  dateRestorer?: DateRestorerEngine;
  account?: string;
  settings?: Partial<EngineSettings>;
  onProgress?: (event: ProgressEvent) => void;
  onLog?: (level: LogLevel, message: string) => void;
  /** Optional provider for albumKey -> Set<mediaKey|dedupKey> (e.g. demo or cached map) */
  albumMembershipProvider?: () => Promise<Map<string, Set<string>>>;
}

export interface GlobalToolboxHandle {
  core: ToolboxCore;
  api: PhotosApiClient;
  store: LibraryIndexStore;
  dateRestorer: DateRestorerEngine;
  version: string;
}

interface AbortSignalFlag {
  aborted: boolean;
}

/**
 * Runs `workerFn` across `items` with bounded concurrency, rejecting as soon as
 * the first error occurs and flagging `signal.aborted = true` so sibling workers
 * stop scheduling further work.
 */
export async function allOrFirstError<T, R>(
  items: readonly T[],
  concurrency: number,
  workerFn: (item: T, signal: AbortSignalFlag) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const signal: AbortSignalFlag = { aborted: false };
  let nextIdx = 0;
  let firstError: unknown = null;
  let hasError = false;

  const workerCount = Math.min(Math.max(1, Math.floor(concurrency)), items.length);

  const worker = async (): Promise<void> => {
    while (!signal.aborted && nextIdx < items.length) {
      const idx = nextIdx++;
      try {
        results[idx] = await workerFn(items[idx], signal);
      } catch (err: unknown) {
        if (!hasError) {
          hasError = true;
          firstError = err;
          signal.aborted = true;
        }
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (hasError) {
    throw firstError;
  }
  return results;
}

const RECONCILE_FLAG_PATCHES: Partial<Record<ActionId, Partial<MediaItem>>> = {
  toArchive: { isArchived: true },
  unArchive: { isArchived: false },
  toFavorite: { isFavorite: true },
  unFavorite: { isFavorite: false },
};

function resolveDefaultAccount(): string {
  try {
    const ctx = getSessionContext();
    return ctx.account || 'default';
  } catch {
    return 'default';
  }
}

function itemNeedsEnrichment(item: MediaItem): boolean {
  return (
    item.enrichedAt == null &&
    item.size == null &&
    item.spaceTaken == null &&
    item.takesUpSpace == null &&
    item.isOriginalQuality == null &&
    item.fileName == null
  );
}

function validateExecutionOptions(options: ActionExecutionOptions): void {
  if (!VALID_ACTION_IDS.has(options.actionId)) {
    throw new Error(`Unsupported action: "${String(options.actionId)}"`);
  }

  const filterError = validateFilter(options.filter);
  if (filterError) {
    throw new Error(filterError);
  }

  if (
    !options.preloadedItems &&
    options.source === 'search' &&
    (!options.filter.searchQuery || options.filter.searchQuery.trim().length === 0)
  ) {
    throw new Error('Search source requires a non-empty searchQuery.');
  }

  if (options.actionId === 'toExistingAlbum') {
    if (!options.targetAlbum || !options.targetAlbum.mediaKey?.trim()) {
      throw new Error('Action "toExistingAlbum" requires a targetAlbum with a valid mediaKey.');
    }
  }

  if (options.actionId === 'toNewAlbum') {
    if (!options.newTargetAlbumName || options.newTargetAlbumName.trim().length === 0) {
      throw new Error('Action "toNewAlbum" requires a non-empty newTargetAlbumName.');
    }
  }

  if (options.actionId === 'setGeoData') {
    const g = options.geoParams;
    if (
      !g ||
      !Array.isArray(g.center) ||
      g.center.length < 2 ||
      !Array.isArray(g.visible1) ||
      g.visible1.length < 2 ||
      !Array.isArray(g.visible2) ||
      g.visible2.length < 2 ||
      typeof g.scale !== 'number' ||
      !Number.isFinite(g.scale) ||
      typeof g.gMapsPlaceId !== 'string' ||
      g.gMapsPlaceId.trim().length === 0
    ) {
      throw new Error('Action "setGeoData" requires valid geoParams (center, visible1, visible2, scale, gMapsPlaceId).');
    }
  }
}

/**
 * Main orchestrator for Google Photos Toolbox: manages run isolation,
 * IndexedDB delta sync, local-first dry-run previews, safe bulk execution,
 * local index reconciliation, and global console/automation API exposure.
 */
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

  // Strict run isolation state.
  private runCounter = 0;
  private activeRunId = 0;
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
    this.syncEngine =
      options.syncEngine ??
      new DeltaSyncEngine(this.api, this.store, {
        isActive: () => this.syncRunId === 0 || this.activeRunId === this.syncRunId,
        onProgress: this.onProgress,
        onLog: this.onLog,
      });
    this.executor =
      options.executor ??
      new ActionExecutor({
        api: this.api,
        store: this.store,
        settings: this.currentSettings,
        account: this.accountName,
        onProgress: this.onProgress,
        onLog: this.onLog,
      });
    this.dateRestorer =
      options.dateRestorer ??
      new DateRestorerEngine({
        api: this.api,
        store: this.store,
        account: this.accountName,
        onProgress: this.onProgress,
        onLog: this.onLog,
      });
  }

  get account(): string {
    return this.accountName;
  }

  get settings(): EngineSettings {
    return { ...this.currentSettings };
  }

  updateSettings(patch: Partial<EngineSettings>): EngineSettings {
    this.currentSettings = { ...this.currentSettings, ...patch };
    return this.settings;
  }

  get isBusy(): boolean {
    return this.runInFlight;
  }

  /**
   * Immediately invalidates the active run ID so in-flight work unwinds cleanly
   * without sending further writes, and allows a newer run to start cleanly.
   */
  stop(): void {
    this.activeRunId = 0;
  }

  private beginRun(): number {
    if (this.activeRunId !== 0) {
      throw new Error('Another task is already running. Stop it before starting a new one.');
    }
    const runId = ++this.runCounter;
    this.activeRunId = runId;
    this.inFlightRunIds.add(runId);
    this.runInFlight = true;
    return runId;
  }

  private isRunActive(runId: number): boolean {
    return this.activeRunId === runId;
  }

  private finishRun(runId: number): void {
    this.inFlightRunIds.delete(runId);
    if (this.activeRunId === runId) {
      this.activeRunId = 0;
    }
    this.runInFlight = this.inFlightRunIds.size > 0;
  }

  /**
   * Synchronizes the local IndexedDB library index in either `'delta'` or `'full'` mode.
   */
  async syncIndex(
    modeOrOptions: 'delta' | 'full' | { mode?: 'delta' | 'full' } = 'delta'
  ): Promise<IndexStats> {
    const mode: 'delta' | 'full' =
      typeof modeOrOptions === 'string'
        ? modeOrOptions
        : (modeOrOptions.mode ?? 'delta');

    const runId = this.beginRun();
    this.syncRunId = runId;
    try {
      await this.syncEngine.syncLibrary(mode, {
        parallelSlices: this.currentSettings.parallelTimeSlices,
      });
      return await this.store.getStats();
    } finally {
      if (this.syncRunId === runId) {
        this.syncRunId = 0;
      }
      this.finishRun(runId);
    }
  }

  /**
   * Returns all user and shared albums, serving from local IndexedDB cache when
   * available unless `forceRefresh` is true.
   */
  async getAlbums(forceRefresh = false): Promise<Album[]> {
    if (!forceRefresh && this.currentSettings.useLocalIndex) {
      const cached = await this.store.getAlbums();
      if (cached.length > 0) {
        return cached;
      }
    }

    const rawAlbums = await this.paginateGeneric((pageId) => this.api.getAlbums(pageId));
    const seen = new Set<string>();
    const albums = rawAlbums.filter((album) => {
      if (!album.mediaKey || seen.has(album.mediaKey)) return false;
      seen.add(album.mediaKey);
      return true;
    });

    if (this.currentSettings.useLocalIndex) {
      await this.store.putAlbums(albums, { replace: true });
    }
    return albums;
  }

  /**
   * Analyzes library storage usage from the local index, optionally including
   * live Google account quota via `EzwWhf`.
   */
  async getStorageAnalysis(includeQuota = false): Promise<StorageAnalysis> {
    const items = await this.store.getAllMedia();
    const quota = includeQuota ? await this.api.getStorageQuota() : undefined;
    return analyzeStorage(items, quota);
  }

  /**
   * Runs a non-destructive dry-run preview of a source and filter.
   * Serves 100% locally in milliseconds when `source === 'library'` and the
   * IndexedDB index is populated (only enriching missing metadata if required).
   */
  async preview(source: Source, filter: Filter): Promise<DryRunPreview> {
    const validationError = validateFilter(filter);
    if (validationError) {
      throw new Error(validationError);
    }
    if (source === 'search' && (!filter.searchQuery || filter.searchQuery.trim().length === 0)) {
      throw new Error('Search source requires a non-empty searchQuery.');
    }

    return this.runPreviewInternal(source, filter, () => true, this.currentSettings);
  }

  /**
   * Validates inputs, resolves matching items (or uses `preloadedItems`),
   * acquires Wake Lock when enabled, runs `ActionExecutor`, and reconciles
   * local IndexedDB state for mutations.
   */
  async execute(options: ActionExecutionOptions): Promise<JobSummary> {
    // 1. Validate inputs strictly BEFORE reading or running Trash/Locked prep.
    validateExecutionOptions(options);

    const startMs = Date.now();
    const runId = this.beginRun();
    const isActive = (): boolean => this.isRunActive(runId);
    const effectiveSettings: EngineSettings = {
      ...this.currentSettings,
      ...options.settings,
    };

    let wakeLock: Awaited<ReturnType<typeof acquireWakeLock>> = null;

    try {
      // 2. Resolve items (use preloadedItems to skip re-reading when supplied).
      let items: MediaItem[];
      if (options.preloadedItems) {
        items = [...options.preloadedItems];
      } else {
        const previewRes = await this.runPreviewInternal(
          options.source,
          options.filter,
          isActive,
          effectiveSettings
        );
        items = previewRes.items;
      }

      if (!isActive()) {
        return {
          actionId: options.actionId,
          source: options.source,
          matchedCount: items.length,
          appliedCount: 0,
          failedCount: 0,
          notProcessedCount: items.length,
          stopped: true,
          canary: Boolean(options.canaryOnly),
          elapsedMs: Date.now() - startMs,
          failedKeys: [],
          notProcessedKeys: items.map((item) => item.mediaKey),
        };
      }

      if (options.selectedMediaKeys && options.selectedMediaKeys.size > 0) {
        items = items.filter((item) => options.selectedMediaKeys!.has(item.mediaKey));
      }

      // 3. Acquire Wake Lock for mutating operations when enabled.
      if (effectiveSettings.keepScreenAwake && !READ_ONLY_ACTIONS.has(options.actionId)) {
        wakeLock = await acquireWakeLock();
      }

      const preserveAlbumOrder = Boolean(
        options.filter.sortBy || options.filter.sortBySize === 'true'
      );

      // 4. Execute through ActionExecutor with per-run isolation guard.
      const summary = await this.executor.execute({
        actionId: options.actionId,
        source: options.source,
        items,
        targetAlbum: options.targetAlbum,
        newTargetAlbumName: options.newTargetAlbumName,
        geoParams: options.geoParams,
        canaryOnly: options.canaryOnly,
        preserveAlbumOrder,
        settings: effectiveSettings,
        account: this.accountName,
        isActive,
        onProgress: this.onProgress,
        onLog: this.onLog,
      });

      // 5. Reconcile local IndexedDB index on successful mutations.
      if (effectiveSettings.useLocalIndex && summary.appliedCount > 0) {
        await this.reconcileLocalIndex(options, items, summary);
      }

      return summary;
    } finally {
      await releaseWakeLock(wakeLock);
      this.finishRun(runId);
    }
  }

  /**
   * Attaches `window.gptb` and backward-compatible `window.gptkApi` / `window.gptkCore`
   * globals for DevTools, Chrome DevTools MCP, and Playwright MCP workflows.
   */
  attachGlobalApi(): void {
    const win = getPageWindow();
    if (!win) return;

    const handle: GlobalToolboxHandle = {
      core: this,
      api: this.api,
      store: this.store,
      dateRestorer: this.dateRestorer,
      version: TOOLBOX_VERSION,
    };

    win.gptb = handle;
    win.gptkApi = this.api;
    win.gptkCore = this;
  }

  private async runPreviewInternal(
    source: Source,
    filter: Filter,
    isActive: () => boolean,
    settings: EngineSettings
  ): Promise<DryRunPreview> {
    const startMs = Date.now();
    const filterDescription = generateFilterDescription(filter);
    const requiresExtended = needsExtendedInfo(filter);

    let fromLocalIndex = false;
    let items: MediaItem[] = [];

    if (source === 'library' && settings.useLocalIndex) {
      const localItems = await this.store.getAllMedia();
      if (localItems.length > 0) {
        fromLocalIndex = true;
        items = localItems;
      }
    }

    if (!fromLocalIndex) {
      items = await this.fetchSourceItems(source, filter, isActive, settings);
    }

    const emptyPreview = (): DryRunPreview => ({
      source,
      filterDescription,
      items: [],
      totalCount: 0,
      totalBytes: 0,
      consumingCount: 0,
      consumingBytes: 0,
      elapsedMs: Date.now() - startMs,
      fromLocalIndex,
    });

    if (!isActive()) return emptyPreview();

    // Enrich missing extended info only when required by filter/sort.
    if (requiresExtended && items.length > 0) {
      items = await this.enrichMissingItems(items, settings, isActive, fromLocalIndex);
    }

    if (!isActive()) return emptyPreview();

    // Optional exclusions (albumsExclude, excludeShared).
    const excludedDedupKeys = await this.collectExcludedDedupKeys(filter, isActive, settings);

    if (!isActive()) return emptyPreview();

    // Single-pass fused filtering + sorting.
    let filtered = filterMediaSinglePass(items, filter, {
      excludedDedupKeys: excludedDedupKeys.size > 0 ? excludedDedupKeys : undefined,
    });

    filtered = sortMediaItems(filtered, filter);

    // Exact or visual similarity clustering.
    let clusters: SimilarityCluster[] | undefined;
    if (filter.exactDuplicates) {
      clusters = findExactDuplicates(filtered);
      filtered = clusters.flatMap((c) => c.all);
    } else if (filter.similarityThreshold?.trim()) {
      const simResult = await findSimilarItems(filtered, filter, {
        concurrency: settings.similarityConcurrency,
        store: settings.useLocalIndex ? this.store : undefined,
        isActive,
        onProgress: this.onProgress,
        onLog: this.onLog,
      });
      clusters = simResult.clusters;
      filtered = simResult.flattened;
    }

    // Compute single-pass preview totals.
    let totalBytes = 0;
    let consumingCount = 0;
    let consumingBytes = 0;

    for (let i = 0; i < filtered.length; i++) {
      const item = filtered[i];
      const itemBytes =
        typeof item.size === 'number' && item.size > 0
          ? item.size
          : typeof item.spaceTaken === 'number' && item.spaceTaken > 0
            ? item.spaceTaken
            : 0;
      totalBytes += itemBytes;

      if (item.takesUpSpace === true) {
        consumingCount++;
        consumingBytes +=
          typeof item.spaceTaken === 'number' && item.spaceTaken > 0
            ? item.spaceTaken
            : itemBytes;
      } else if (
        item.takesUpSpace == null &&
        typeof item.spaceTaken === 'number' &&
        item.spaceTaken > 0
      ) {
        consumingCount++;
        consumingBytes += item.spaceTaken;
      }
    }

    return {
      source,
      filterDescription,
      items: filtered,
      totalCount: filtered.length,
      totalBytes,
      consumingCount,
      consumingBytes,
      ...(clusters ? { clusters } : {}),
      elapsedMs: Date.now() - startMs,
      fromLocalIndex,
    };
  }

  private async fetchSourceItems(
    source: Source,
    filter: Filter,
    isActive: () => boolean,
    settings: EngineSettings
  ): Promise<MediaItem[]> {
    switch (source) {
      case 'library': {
        if (filter.dateType === 'uploaded') {
          return this.paginateGeneric(
            (pageId) => this.api.getItemsByUploadedDate(pageId),
            isActive
          );
        }
        return this.paginateGeneric(
          (pageId) => this.api.getItemsByTakenDate(null, null, pageId, 500),
          isActive
        );
      }

      case 'search': {
        const query = filter.searchQuery?.trim() ?? '';
        return this.paginateGeneric(
          (pageId) => this.api.search(query, pageId),
          isActive
        );
      }

      case 'trash':
        return this.paginateGeneric(
          (pageId) => this.api.getTrashItems(pageId),
          isActive
        );

      case 'lockedFolder':
        return this.paginateGeneric(
          (pageId) => this.api.getLockedFolderItems(pageId),
          isActive
        );

      case 'favorites':
        return this.paginateGeneric(
          (pageId) => this.api.getFavoriteItems(pageId),
          isActive
        );

      case 'albums': {
        const allAlbums = await this.getAlbums();
        const albumMap = new Map<string, Album>(
          allAlbums.map((album) => [album.mediaKey, album])
        );
        const includeKeys = normalizeStringList(filter.albumsInclude);
        const targetKeys =
          includeKeys.length > 0
            ? includeKeys
            : allAlbums.map((album) => album.mediaKey);

        const perAlbum = await allOrFirstError(
          targetKeys,
          settings.maxConcurrentBatchApiReq,
          async (albumKey, signal) => {
            const meta = albumMap.get(albumKey);
            return this.fetchAlbumItems(
              albumKey,
              meta?.title,
              meta?.isShared,
              meta?.authKey ?? null,
              () => isActive() && !signal.aborted
            );
          }
        );

        return perAlbum.flat();
      }

      case 'sharedLinks': {
        const links = await this.fetchAllSharedLinks(isActive);
        const perLink = await allOrFirstError(
          links,
          settings.maxConcurrentBatchApiReq,
          async (link, signal) =>
            this.fetchAlbumItems(
              link.mediaKey,
              undefined,
              true,
              link.linkId ?? null,
              () => isActive() && !signal.aborted
            )
        );
        return perLink.flat();
      }

      default:
        throw new Error(`Unsupported source: "${String(source)}"`);
    }
  }

  private async paginateGeneric<T>(
    fetchPage: (pageId: string | null) => Promise<{ items?: T[]; nextPageId?: string }>,
    isActive: () => boolean = () => true
  ): Promise<T[]> {
    const items: T[] = [];
    let pageId: string | null = null;

    while (isActive()) {
      const page = await fetchPage(pageId);
      if (page.items) {
        for (let i = 0; i < page.items.length; i++) {
          items.push(page.items[i]);
        }
      }
      const next = page.nextPageId ?? null;
      if (!next || next === pageId) break;
      pageId = next;
    }

    return items;
  }

  private async fetchAlbumItems(
    albumMediaKey: string,
    title: string | undefined,
    isShared: boolean | undefined,
    authKey: string | null,
    isActive: () => boolean
  ): Promise<MediaItem[]> {
    const items: MediaItem[] = [];
    let pageId: string | null = null;
    let resolvedTitle = title;
    let resolvedShared = Boolean(isShared);

    while (isActive()) {
      const page = await this.api.getAlbumPage(albumMediaKey, pageId, authKey);
      if (!resolvedTitle && page.title) {
        resolvedTitle = page.title;
      }
      if (!resolvedShared && (page.authKey || (page.members && page.members.length > 1))) {
        resolvedShared = true;
      }
      if (page.items) {
        for (let i = 0; i < page.items.length; i++) {
          items.push({
            ...page.items[i],
            sourceAlbumMediaKey: albumMediaKey,
            sourceAlbumTitle: resolvedTitle,
            sourceAlbumIsShared: resolvedShared,
          });
        }
      }
      const next = page.nextPageId ?? null;
      if (!next || next === pageId) break;
      pageId = next;
    }

    return items;
  }

  private async fetchAllSharedLinks(isActive: () => boolean): Promise<SharedLink[]> {
    return this.paginateGeneric((pageId) => this.api.getSharedLinks(pageId), isActive);
  }

  private async collectExcludedDedupKeys(
    filter: Filter,
    isActive: () => boolean,
    settings: EngineSettings
  ): Promise<Set<string>> {
    const excluded = new Set<string>();
    const excludeAlbumKeys = normalizeStringList(filter.albumsExclude);
    const excludeShared = filter.excludeShared === 'true';

    if (excludeAlbumKeys.length === 0 && !excludeShared) {
      return excluded;
    }

    const albumKeySet = new Set<string>(excludeAlbumKeys);
    let sharedLinks: SharedLink[] = [];

    if (excludeShared) {
      const [albums, links] = await Promise.all([
        this.getAlbums(),
        this.fetchAllSharedLinks(isActive),
      ]);
      for (const album of albums) {
        if (album.isShared && album.mediaKey) {
          albumKeySet.add(album.mediaKey);
        }
      }
      sharedLinks = links;
    }

    const targets: Array<{ mediaKey: string; isShared?: boolean; authKey: string | null }> = [
      ...Array.from(albumKeySet, (mediaKey) => ({ mediaKey, authKey: null })),
      ...sharedLinks.map((link) => ({
        mediaKey: link.mediaKey,
        isShared: true,
        authKey: link.linkId ?? null,
      })),
    ];

    if (targets.length > 0 && isActive()) {
      const fetched = await allOrFirstError(
        targets,
        settings.maxConcurrentBatchApiReq,
        (target, signal) =>
          this.fetchAlbumItems(
            target.mediaKey,
            undefined,
            target.isShared,
            target.authKey,
            () => isActive() && !signal.aborted
          )
      );
      for (const item of fetched.flat()) {
        if (item.dedupKey) excluded.add(item.dedupKey);
      }
    }

    return excluded;
  }

  private async enrichMissingItems(
    items: MediaItem[],
    settings: EngineSettings,
    isActive: () => boolean,
    persistToStore: boolean
  ): Promise<MediaItem[]> {
    const missingKeys: string[] = [];
    const seen = new Set<string>();

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (itemNeedsEnrichment(item) && !seen.has(item.mediaKey)) {
        seen.add(item.mediaKey);
        missingKeys.push(item.mediaKey);
      }
    }

    if (missingKeys.length === 0) {
      return items;
    }

    const chunkSize = Math.max(1, settings.infoSize);
    const chunks: string[][] = [];
    for (let i = 0; i < missingKeys.length; i += chunkSize) {
      chunks.push(missingKeys.slice(i, i + chunkSize));
    }

    const infoByKey = new Map<string, Awaited<ReturnType<PhotosApiClient['getBatchMediaInfo']>>[number]>();

    await allOrFirstError(
      chunks,
      settings.maxConcurrentBatchApiReq,
      async (chunk, signal) => {
        if (!isActive() || signal.aborted) return;
        const batch = await this.api.getBatchMediaInfo(chunk);
        for (let i = 0; i < batch.length; i++) {
          const entry = batch[i];
          if (entry && entry.mediaKey) {
            infoByKey.set(entry.mediaKey, entry);
          }
        }
      }
    );

    const enrichedAt = Date.now();
    const updatedToStore: MediaItem[] = [];
    const result: MediaItem[] = new Array(items.length);

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const info = infoByKey.get(item.mediaKey);
      if (info) {
        const merged: MediaItem = {
          ...item,
          descriptionFull: info.descriptionFull ?? item.descriptionFull,
          fileName: info.fileName ?? item.fileName,
          size: info.size ?? item.size,
          takesUpSpace: info.takesUpSpace !== undefined ? info.takesUpSpace : item.takesUpSpace,
          spaceTaken: info.spaceTaken ?? item.spaceTaken,
          isOriginalQuality:
            info.isOriginalQuality !== undefined ? info.isOriginalQuality : item.isOriginalQuality,
          timestamp: info.timestamp ?? item.timestamp,
          timezoneOffset: info.timezoneOffset ?? item.timezoneOffset,
          creationTimestamp: info.creationTimestamp ?? item.creationTimestamp,
          enrichedAt,
        };
        result[i] = merged;
        updatedToStore.push(merged);
      } else {
        result[i] = item;
      }
    }

    if (persistToStore && updatedToStore.length > 0) {
      await this.store.putMediaBatch(updatedToStore);
    }

    return result;
  }

  private async reconcileLocalIndex(
    options: ActionExecutionOptions,
    items: MediaItem[],
    summary: JobSummary
  ): Promise<void> {
    const working =
      options.canaryOnly && items.length > 0 ? [items[0]] : items;
    const failedSet = new Set(summary.failedKeys);
    const notProcessedSet = new Set(summary.notProcessedKeys);

    const appliedItems = working.filter(
      (item) => !failedSet.has(item.mediaKey) && !notProcessedSet.has(item.mediaKey)
    );
    if (appliedItems.length === 0) return;

    const { actionId } = options;
    if (actionId === 'toTrash' || actionId === 'lock') {
      await this.store.deleteMediaKeys(appliedItems.map((item) => item.mediaKey));
      return;
    }

    const flagPatch = RECONCILE_FLAG_PATCHES[actionId];
    if (flagPatch) {
      await this.store.putMediaBatch(
        appliedItems.map((item) => ({ ...item, ...flagPatch }))
      );
      return;
    }

    if (actionId === 'copyDescFromOther' || actionId === 'setDateFromFilename') {
      await this.store.putMediaBatch(appliedItems);
    }
  }

  // =========================================================================
  // v2.0 Pro Toolbox Orchestrators
  // =========================================================================

  /**
   * Collects album membership (`albumKey -> Set<mediaKey|dedupKey>`).
   * Uses `albumMembershipProvider` when configured (e.g. demo mode), otherwise
   * fetches album pages with bounded concurrency.
   */
  async collectAlbumMembership(
    albums?: readonly Album[],
    options?: { sharedOnly?: boolean }
  ): Promise<Map<string, Set<string>>> {
    if (this.albumMembershipProvider) {
      return this.albumMembershipProvider();
    }
    const targetAlbums = (albums ?? (await this.getAlbums())).filter(
      (a) => Boolean(a.mediaKey) && (!options?.sharedOnly || a.isShared === true)
    );
    const membership = new Map<string, Set<string>>();
    if (targetAlbums.length === 0) return membership;

    const fetched = await allOrFirstError(
      targetAlbums,
      this.currentSettings.maxConcurrentBatchApiReq,
      async (album) => {
        const items = await this.fetchAlbumItems(
          album.mediaKey,
          undefined,
          album.isShared,
          null,
          () => true
        );
        return { albumKey: album.mediaKey, items };
      }
    );
    for (const entry of fetched) {
      const keys = new Set<string>();
      for (const item of entry.items) {
        if (item.mediaKey) keys.add(item.mediaKey);
        if (item.dedupKey) keys.add(item.dedupKey);
      }
      membership.set(entry.albumKey, keys);
    }
    return membership;
  }

  /**
   * Computes time-series storage burn rate, projected fill date, dynamic
   * recipe runway recommendations, and 5-dimension Library Health Score.
   */
  async getQuotaForecast(includeQuota = true): Promise<QuotaForecastReport> {
    await this.store.init();
    const [items, albums, quota] = await Promise.all([
      this.store.getAllMedia(),
      this.store.getAlbums(),
      includeQuota ? this.api.getStorageQuota().catch(() => null) : Promise.resolve(null),
    ]);
    const membership = this.albumMembershipProvider ? await this.albumMembershipProvider() : undefined;
    const sharedAudit = auditSharedLibraryQuota(items, albums, membership);
    return forecastStorageQuota(items, quota, { sharedAudit });
  }

  /**
   * Pre-flight completeness report before exporting an Immich / PhotoPrism migration bundle.
   */
  async getMigrationPreflight(options?: {
    includeAlbumMembership?: boolean;
  }): Promise<{
    preflight: MigrationPreflightReport;
    items: MediaItem[];
    albums: Album[];
    albumMembership?: Map<string, Set<string>>;
  }> {
    await this.store.init();
    const [items, albums] = await Promise.all([
      this.store.getAllMedia(),
      this.getAlbums(),
    ]);
    const albumMembership =
      options?.includeAlbumMembership || this.albumMembershipProvider
        ? await this.collectAlbumMembership(albums)
        : undefined;
    const preflight = buildMigrationPreflight(items, albums, albumMembership);
    return { preflight, items, albums, albumMembership };
  }

  /**
   * Exports local library index as Immich manifest (+ optional album sync script),
   * PhotoPrism / ExifTool JSON sidecars, or portable JSON / CSV.
   */
  async exportMigration(
    options: Omit<MigrationExportOptions, 'account'> & { includeAlbumMembership?: boolean }
  ): Promise<MigrationExportResult & { immichSyncScript?: string }> {
    const { items, albums, albumMembership } = await this.getMigrationPreflight({
      includeAlbumMembership: options.includeAlbumMembership,
    });
    const effectiveMembership = options.albumMembership ?? albumMembership;
    const result = exportMigrationBundle(items, albums, {
      ...options,
      account: this.accountName,
      albumMembership: effectiveMembership,
    });
    let immichSyncScript: string | undefined;
    if (options.format === 'immich') {
      const manifest = buildImmichManifest(items, albums, {
        account: this.accountName,
        albumMembership: effectiveMembership,
        exportedAt: options.exportedAt,
      });
      immichSyncScript = buildImmichAlbumSyncScript(manifest);
    }
    return { ...result, immichSyncScript };
  }

  /**
   * Parses `google-takeout-metadata-fixer` / ExifTool / Takeout sidecar / CSV / tuple input
   * and diffs local corrected dates against the cloud library index.
   */
  async reconcileTakeout(
    rawText: string,
    options?: TakeoutReconcileOptions
  ): Promise<{ report: TakeoutReconciliationReport; warnings: string[] }> {
    await this.store.init();
    const parsed = parseTakeoutInput(rawText);
    const cloudItems = await this.store.getAllMedia();
    const report = reconcileTakeoutAgainstCloud(parsed.entries, cloudItems, parsed.format, {
      ...options,
      account: options?.account ?? parsed.account ?? this.accountName,
    });
    return { report, warnings: parsed.warnings };
  }

  /**
   * Applies Takeout date (and optional description) mismatches via 20x multiplexed RPCs.
   */
  async applyTakeoutReconciliation(
    report: TakeoutReconciliationReport,
    options?: TakeoutApplyOptions
  ): Promise<TakeoutApplyResult> {
    const runId = this.beginRun();
    const wake = options?.keepScreenAwake !== false ? await acquireWakeLock() : null;
    try {
      return await applyTakeoutReconciliation(
        report,
        {
          api: this.api,
          dateRestorer: this.dateRestorer,
          store: this.store,
          isStopped: () => !this.isRunActive(runId),
        },
        {
          ...options,
          account: options?.account ?? this.accountName,
          onProgress: options?.onProgress ?? this.onProgress,
          onLog: options?.onLog ?? this.onLog,
        }
      );
    } finally {
      await releaseWakeLock(wake);
      this.finishRun(runId);
    }
  }

  /**
   * Plans non-lossy duplicate merges (winner metadata union before trashing losers).
   */
  async planDuplicateMerge(
    clusters?: readonly SimilarityCluster[],
    options?: DuplicateMergeOptions & { includeAlbumMembership?: boolean }
  ): Promise<DuplicateMergePlan> {
    await this.store.init();
    const [items, albums] = await Promise.all([
      this.store.getAllMedia(),
      this.getAlbums(),
    ]);
    const targetClusters = clusters ?? findExactDuplicates(items);
    const membership =
      options?.albumMembership ??
      (options?.includeAlbumMembership || this.albumMembershipProvider
        ? await this.collectAlbumMembership(albums)
        : undefined);
    return planDuplicateMerge(targetClusters, {
      ...options,
      albums: options?.albums ?? albums,
      albumMembership: membership,
    });
  }

  /**
   * Executes a DuplicateMergePlan with strict non-lossy ordering: losers in a cluster
   * are NEVER trashed unless 100% of that cluster's winner metadata upgrades succeed.
   */
  async executeDuplicateMerge(
    plan: DuplicateMergePlan,
    options?: DuplicateMergeOptions
  ): Promise<DuplicateMergeResult> {
    const runId = this.beginRun();
    const wake = this.currentSettings.keepScreenAwake ? await acquireWakeLock() : null;
    try {
      const albums = options?.albums ?? (await this.getAlbums().catch(() => [] as Album[]));
      return await executeDuplicateMerge(
        plan,
        {
          api: this.api,
          store: this.store,
          isStopped: () => !this.isRunActive(runId),
          onProgress: this.onProgress,
          onLog: this.onLog,
        },
        { ...options, albums }
      );
    } finally {
      await releaseWakeLock(wake);
      this.finishRun(runId);
    }
  }

  /**
   * Audits shared-album & partner-shared items consuming Google account storage quota.
   */
  async auditSharedQuota(options?: {
    includeAlbumMembership?: boolean;
    partnerActorId?: string;
    gaiaId?: string;
    partnerSharedKeys?: ReadonlySet<string>;
  }): Promise<SharedQuotaAuditReport> {
    await this.store.init();
    const [items, albums] = await Promise.all([
      this.store.getAllMedia(),
      this.getAlbums(),
    ]);
    const membership =
      options?.includeAlbumMembership || this.albumMembershipProvider
        ? await this.collectAlbumMembership(albums, { sharedOnly: true })
        : undefined;
    let partnerKeys: ReadonlySet<string> | undefined = options?.partnerSharedKeys;
    if (!partnerKeys && options?.partnerActorId && options?.gaiaId) {
      const actorId = options.partnerActorId;
      const gaiaId = options.gaiaId;
      try {
        const partnerItems = await this.paginateGeneric<MediaItem>((pageId) =>
          this.api.getPartnerSharedMedia(actorId, gaiaId, pageId)
        );
        const collected = new Set<string>();
        for (const it of partnerItems) {
          if (it.mediaKey) collected.add(it.mediaKey);
          if (it.dedupKey) collected.add(it.dedupKey);
        }
        partnerKeys = collected;
      } catch {
        // Partner sharing may be unavailable on the account
      }
    }
    return auditSharedLibraryQuota(items, albums, membership, partnerKeys);
  }
}
