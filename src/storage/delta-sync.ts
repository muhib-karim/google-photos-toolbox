import { chunkArray, runPool } from '../engine/shared';
import type { Album, AlbumsPage, BulkMediaInfo, LogLevel, MediaItem, PaginatedPage, ProgressEvent } from '../types';
import type { LibraryIndexStore } from './idb-index';

export interface DeltaSyncApi {
  getItemsByTakenDate(ts?: number, source?: undefined, pageId?: string, pageSize?: number): Promise<PaginatedPage<MediaItem>>;
  getAlbums(pageId?: string, pageSize?: number): Promise<AlbumsPage>;
  getBatchMediaInfo(mediaKeyList: string[]): Promise<BulkMediaInfo[]>;
}
export interface DeltaSyncOptions { isActive?: () => boolean; onProgress?: (e: ProgressEvent) => void; onLog?: (level: LogLevel, msg: string) => void; }
export interface SyncLibraryOptions { parallelSlices?: number; pageSize?: number; timeRange?: { startMs: number; endMs: number }; }
export interface SyncLibraryResult { items: MediaItem[]; addedCount: number; pagesFetched: number; mode: 'delta' | 'full'; }

const ENRICHED_FIELDS = [
  'descriptionFull', 'fileName', 'size', 'takesUpSpace', 'spaceTaken',
  'isOriginalQuality', 'enrichedAt', 'dHashHex', 'clusterId', 'isDuplicate',
] as const satisfies ReadonlyArray<keyof MediaItem>;

const BULK_INFO_FIELDS = [
  'descriptionFull', 'fileName', 'size', 'takesUpSpace', 'spaceTaken',
  'isOriginalQuality', 'timestamp', 'timezoneOffset', 'creationTimestamp',
] as const satisfies ReadonlyArray<keyof BulkMediaInfo>;

function pickDefined<T extends object, K extends keyof T>(src: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const k of keys) if (src[k] !== undefined) out[k] = src[k];
  return out;
}

const mergePreservingEnriched = (existing: MediaItem | undefined, fresh: MediaItem): MediaItem =>
  existing ? { ...fresh, ...pickDefined(existing, ENRICHED_FIELDS), ...pickDefined(fresh, ENRICHED_FIELDS) } : { ...fresh };

export const applyBulkMediaInfo = (item: MediaItem, info: BulkMediaInfo, enrichedAt: number): MediaItem => ({
  ...item,
  ...pickDefined(info, BULK_INFO_FIELDS),
  enrichedAt,
});

function getPageOldestTimestamp(page: PaginatedPage<MediaItem>): number | null {
  let oldest: number | null = null;
  for (const item of page.items ?? []) {
    if (typeof item.timestamp === 'number' && Number.isFinite(item.timestamp)) {
      if (oldest === null || item.timestamp < oldest) oldest = item.timestamp;
    }
  }
  if (oldest === null && typeof page.lastItemTimestamp === 'number' && Number.isFinite(page.lastItemTimestamp)) {
    oldest = page.lastItemTimestamp;
  }
  return oldest;
}

/** Delta & parallel time-sliced library synchronization engine backed by LibraryIndexStore. */
export class DeltaSyncEngine {
  private readonly isActiveFn: () => boolean;
  private readonly onProgress?: (e: ProgressEvent) => void;
  private readonly onLog?: (level: LogLevel, msg: string) => void;

  constructor(private readonly api: DeltaSyncApi, private readonly store: LibraryIndexStore, options?: DeltaSyncOptions) {
    this.isActiveFn = options?.isActive ?? (() => true);
    this.onProgress = options?.onProgress;
    this.onLog = options?.onLog;
  }

  private emitProgress(phase: ProgressEvent['phase'], current: number, total: number, message: string, startTime: number): void {
    if (!this.onProgress) return;
    const elapsedMs = Math.max(0, Date.now() - startTime);
    this.onProgress({ phase, current, total, message, elapsedMs, itemsPerSec: elapsedMs > 0 ? Math.round((current * 1000) / elapsedMs) : undefined });
  }

  private async paginatePages<T>(
    label: string,
    fetchPage: (pageId: string | undefined) => Promise<PaginatedPage<T>>,
    onPage: (page: PaginatedPage<T>, items: T[], pageNumber: number) => boolean | void,
    initialPageId?: string
  ): Promise<number> {
    let pageId = initialPageId;
    let pagesFetched = 0;
    while (this.isActiveFn()) {
      const requested = pageId;
      const page = await fetchPage(requested);
      pagesFetched++;
      const items = page.items ?? [];
      if (requested !== undefined && items.length === 0) {
        throw new Error(`Mid-list empty continuation page returned during ${label} for pageId "${requested}"`);
      }
      if (items.length === 0 || onPage(page, items, pagesFetched) === false || !page.nextPageId) break;
      if (page.nextPageId === requested) throw new Error(`Pagination loop detected during ${label} for pageId "${requested}"`);
      pageId = page.nextPageId;
    }
    return pagesFetched;
  }

  async syncLibrary(mode: 'delta' | 'full', options?: SyncLibraryOptions): Promise<SyncLibraryResult> {
    await this.store.init();
    const startTime = Date.now();
    const pageSize = Math.max(1, options?.pageSize ?? 500);
    const existingMap = new Map<string, MediaItem>();
    let newestTs: number | null = null, oldestTs: number | null = null;

    for (const item of await this.store.getAllMedia()) {
      existingMap.set(item.mediaKey, item);
      if (typeof item.timestamp === 'number' && Number.isFinite(item.timestamp)) {
        if (newestTs === null || item.timestamp > newestTs) newestTs = item.timestamp;
        if (oldestTs === null || item.timestamp < oldestTs) oldestTs = item.timestamp;
      }
    }

    if (mode === 'delta' && existingMap.size > 0) {
      return this.runDeltaSync(existingMap, newestTs, pageSize, startTime);
    }
    return this.runFullSync(existingMap, oldestTs, pageSize, Math.max(1, Math.floor(options?.parallelSlices ?? 1)), options?.timeRange, startTime);
  }

  private async runDeltaSync(
    existingMap: Map<string, MediaItem>, prevNewestTs: number | null, pageSize: number, startTime: number
  ): Promise<SyncLibraryResult> {
    let addedCount = 0;
    const dirtyMap = new Map<string, MediaItem>();
    this.onLog?.('info', `Starting delta sync (indexed: ${existingMap.size} items)`);

    const pagesFetched = await this.paginatePages(
      'delta sync',
      (pageId) => this.api.getItemsByTakenDate(undefined, undefined, pageId, pageSize),
      (_page, pageItems, pageNumber) => {
        let allKnownAndOlder = prevNewestTs !== null;
        for (const fresh of pageItems) {
          const prev = existingMap.get(fresh.mediaKey);
          if (!prev) { addedCount++; allKnownAndOlder = false; }
          else if (prevNewestTs !== null && Number.isFinite(fresh.timestamp) && fresh.timestamp > prevNewestTs) {
            allKnownAndOlder = false;
          }
          const merged = mergePreservingEnriched(prev, fresh);
          existingMap.set(fresh.mediaKey, merged);
          dirtyMap.set(fresh.mediaKey, merged);
        }
        this.emitProgress('sync', existingMap.size, existingMap.size, `Delta sync: page ${pageNumber} (+${addedCount} new)`, startTime);
        if (allKnownAndOlder) {
          this.onLog?.('info', `Delta sync stopped early at page ${pageNumber} (+${addedCount} new items)`);
          return false;
        }
        return true;
      }
    );

    if (dirtyMap.size > 0) await this.store.putMediaBatch(Array.from(dirtyMap.values()));
    await this.store.setMeta('lastDeltaSyncAt', Date.now());
    const items = Array.from(existingMap.values()).sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
    return { items, addedCount, pagesFetched, mode: 'delta' };
  }

  private async runFullSync(
    existingMap: Map<string, MediaItem>, storedOldestTs: number | null, pageSize: number,
    parallelSlices: number, explicitRange: { startMs: number; endMs: number } | undefined, startTime: number
  ): Promise<SyncLibraryResult> {
    const syncedMap = new Map<string, MediaItem>();
    let pagesFetched = 0;

    const recordItems = (rawItems: MediaItem[], clamp?: { startMs: number; endMs: number }): void => {
      for (const fresh of rawItems) {
        if (clamp && (fresh.timestamp < clamp.startMs || fresh.timestamp > clamp.endMs)) continue;
        syncedMap.set(fresh.mediaKey, mergePreservingEnriched(syncedMap.get(fresh.mediaKey) ?? existingMap.get(fresh.mediaKey), fresh));
      }
    };

    const runSlice = (upperTs?: number, lowerTs?: number, clamp?: { startMs: number; endMs: number }, initialPageId?: string) =>
      this.paginatePages(
        'full sync',
        async (pageId) => { const p = await this.api.getItemsByTakenDate(upperTs, undefined, pageId, pageSize); pagesFetched++; return p; },
        (page, pageItems) => {
          recordItems(pageItems, clamp);
          this.emitProgress('sync', syncedMap.size, Math.max(syncedMap.size, existingMap.size), `Syncing library: ${syncedMap.size} items (${pagesFetched} pages)`, startTime);
          if (lowerTs !== undefined) {
            const oldest = getPageOldestTimestamp(page);
            if (oldest !== null && oldest < lowerTs) return false;
          }
          return true;
        },
        initialPageId
      );

    const runParallel = async (startMs: number, endMs: number, opts: { clamp?: { startMs: number; endMs: number }; openLower?: boolean; msg: (n: number) => string }) => {
      const span = endMs - startMs;
      const count = Math.min(parallelSlices, Math.max(1, span));
      const bounds = Array.from({ length: count + 1 }, (_, k) => (k === count ? endMs : startMs + Math.floor((span * k) / count)));
      this.onLog?.('info', opts.msg(count));
      await Promise.all(
        Array.from({ length: count }, (_, i) => {
          const k = count - 1 - i;
          return runSlice(bounds[k + 1], opts.openLower && k === 0 ? undefined : bounds[k], opts.clamp);
        })
      );
    };

    if (parallelSlices > 1 && explicitRange && Number.isFinite(explicitRange.startMs) && Number.isFinite(explicitRange.endMs) && explicitRange.endMs > explicitRange.startMs) {
      await runParallel(explicitRange.startMs, explicitRange.endMs, {
        clamp: explicitRange,
        msg: (n) => `Starting parallel full sync with ${n} time slices [${explicitRange.startMs}..${explicitRange.endMs}]`,
      });
    } else if (parallelSlices > 1 && storedOldestTs !== null) {
      if (this.isActiveFn()) {
        const probe = await this.api.getItemsByTakenDate(undefined, undefined, undefined, pageSize);
        pagesFetched++;
        recordItems(probe.items ?? []);
        this.emitProgress('sync', syncedMap.size, Math.max(syncedMap.size, existingMap.size), `Syncing library: ${syncedMap.size} items (${pagesFetched} pages)`, startTime);
        const probeOldest = getPageOldestTimestamp(probe);
        if (probe.nextPageId && probeOldest !== null && probeOldest > storedOldestTs) {
          await runParallel(storedOldestTs, probeOldest, {
            openLower: true,
            msg: (n) => `Probed newest page; spawning ${n} parallel time slices down from ${probeOldest}`,
          });
        } else if (probe.nextPageId) {
          await runSlice(undefined, undefined, undefined, probe.nextPageId);
        }
      }
    } else {
      await runSlice(explicitRange?.endMs, explicitRange?.startMs, explicitRange);
    }

    let addedCount = 0;
    const syncedItems: MediaItem[] = [];
    for (const [key, item] of syncedMap) {
      if (!existingMap.has(key)) addedCount++;
      syncedItems.push(item);
    }
    if (syncedItems.length > 0) await this.store.putMediaBatch(syncedItems);
    if (!explicitRange && this.isActiveFn()) {
      const stale = [...existingMap.keys()].filter((k) => !syncedMap.has(k));
      if (stale.length > 0) await this.store.deleteMediaKeys(stale);
    }
    const now = Date.now();
    await this.store.setMeta('lastFullSyncAt', now);
    await this.store.setMeta('lastDeltaSyncAt', now);
    syncedItems.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
    return { items: syncedItems, addedCount, pagesFetched, mode: 'full' };
  }

  async enrichMissingInfo(items: MediaItem[], infoSize = 5000, maxConcurrent = 4): Promise<MediaItem[]> {
    if (items.length === 0) return [];
    await this.store.init();
    const startTime = Date.now();
    const seen = new Set<string>();
    const keysToFetch: string[] = [];
    for (const item of items) {
      if (!(typeof item.enrichedAt === 'number' && item.enrichedAt > 0) && !seen.has(item.mediaKey)) {
        seen.add(item.mediaKey);
        keysToFetch.push(item.mediaKey);
      }
    }
    if (keysToFetch.length === 0) return items.slice();

    const chunks = chunkArray(keysToFetch, infoSize);
    const infoByKey = new Map<string, BulkMediaInfo>();
    let enrichedCount = 0;

    await runPool(chunks, maxConcurrent, async (batchKeys) => {
      const response = await this.api.getBatchMediaInfo(batchKeys);
      const batchMap = new Map<string, BulkMediaInfo>();
      for (const entry of response) if (entry?.mediaKey) batchMap.set(entry.mediaKey, entry);
      const missing = batchKeys.filter((k) => !batchMap.has(k));
      if (missing.length > 0) {
        throw new Error(`Partial getBatchMediaInfo response: missing ${missing.length} of ${batchKeys.length} requested keys (first missing: "${missing[0]}")`);
      }
      for (const [k, info] of batchMap) infoByKey.set(k, info);
      enrichedCount += batchKeys.length;
      this.emitProgress('enrich', enrichedCount, keysToFetch.length, `Enriched ${enrichedCount}/${keysToFetch.length} items`, startTime);
    }, this.isActiveFn);

    const enrichedAt = Date.now();
    const persisted = new Set<string>();
    const toPersist: MediaItem[] = [];
    const result = items.map((item) => {
      const info = infoByKey.get(item.mediaKey);
      if (!info) return item;
      const updated = applyBulkMediaInfo(item, info, enrichedAt);
      if (!persisted.has(updated.mediaKey)) { persisted.add(updated.mediaKey); toPersist.push(updated); }
      return updated;
    });
    if (toPersist.length > 0) await this.store.putMediaBatch(toPersist);
    return result;
  }

  async syncAlbums(): Promise<Album[]> {
    await this.store.init();
    const albumMap = new Map<string, Album>();
    await this.paginatePages('album sync', (pageId) => this.api.getAlbums(pageId), (_p, pageAlbums) => {
      for (const a of pageAlbums) albumMap.set(a.mediaKey, a);
    });
    const albums = Array.from(albumMap.values());
    await this.store.putAlbums(albums, { replace: this.isActiveFn() });
    return albums;
  }
}
