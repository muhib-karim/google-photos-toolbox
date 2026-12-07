import type {
  Album,
  AlbumsPage,
  BulkMediaInfo,
  LogLevel,
  MediaItem,
  PaginatedPage,
  ProgressEvent,
} from '../types';
import type { LibraryIndexStore } from './idb-index';

/**
 * Minimal structural subset of PhotosApiClient required by DeltaSyncEngine.
 * Structurally compatible with `Pick<PhotosApiClient, 'getItemsByTakenDate' | 'getAlbums' | 'getBatchMediaInfo'>`.
 */
export interface DeltaSyncApi {
  getItemsByTakenDate(
    timestamp?: number,
    source?: undefined,
    pageId?: string,
    pageSize?: number
  ): Promise<PaginatedPage<MediaItem>>;
  getAlbums(pageId?: string, pageSize?: number): Promise<AlbumsPage>;
  getBatchMediaInfo(mediaKeyList: string[]): Promise<BulkMediaInfo[]>;
}

export interface DeltaSyncOptions {
  isActive?: () => boolean;
  onProgress?: (e: ProgressEvent) => void;
  onLog?: (level: LogLevel, msg: string) => void;
}

export interface SyncLibraryOptions {
  parallelSlices?: number;
  pageSize?: number;
  timeRange?: { startMs: number; endMs: number };
}

export interface SyncLibraryResult {
  items: MediaItem[];
  addedCount: number;
  pagesFetched: number;
  mode: 'delta' | 'full';
}

const DEFAULT_PAGE_SIZE = 500;
const DEFAULT_INFO_SIZE = 5000;
const DEFAULT_ENRICH_CONCURRENCY = 4;

/**
 * Merges a freshly fetched timeline MediaItem over an existing stored item,
 * preserving enriched metadata (EWgK9e) and locally computed fields (dHashHex).
 */
function mergePreservingEnriched(existing: MediaItem | undefined, fresh: MediaItem): MediaItem {
  if (!existing) {
    return { ...fresh };
  }
  return {
    ...fresh,
    descriptionFull:
      fresh.descriptionFull !== undefined ? fresh.descriptionFull : existing.descriptionFull,
    fileName: fresh.fileName !== undefined ? fresh.fileName : existing.fileName,
    size: fresh.size !== undefined ? fresh.size : existing.size,
    takesUpSpace: fresh.takesUpSpace !== undefined ? fresh.takesUpSpace : existing.takesUpSpace,
    spaceTaken: fresh.spaceTaken !== undefined ? fresh.spaceTaken : existing.spaceTaken,
    isOriginalQuality:
      fresh.isOriginalQuality !== undefined
        ? fresh.isOriginalQuality
        : existing.isOriginalQuality,
    enrichedAt: fresh.enrichedAt !== undefined ? fresh.enrichedAt : existing.enrichedAt,
    dHashHex: fresh.dHashHex !== undefined ? fresh.dHashHex : existing.dHashHex,
    clusterId: fresh.clusterId !== undefined ? fresh.clusterId : existing.clusterId,
    isDuplicate: fresh.isDuplicate !== undefined ? fresh.isDuplicate : existing.isDuplicate,
  };
}

function applyBulkMediaInfo(item: MediaItem, info: BulkMediaInfo, enrichedAt: number): MediaItem {
  return {
    ...item,
    descriptionFull:
      info.descriptionFull !== undefined ? info.descriptionFull : item.descriptionFull,
    fileName: info.fileName !== undefined ? info.fileName : item.fileName,
    size: info.size !== undefined ? info.size : item.size,
    takesUpSpace: info.takesUpSpace !== undefined ? info.takesUpSpace : item.takesUpSpace,
    spaceTaken: info.spaceTaken !== undefined ? info.spaceTaken : item.spaceTaken,
    isOriginalQuality:
      info.isOriginalQuality !== undefined ? info.isOriginalQuality : item.isOriginalQuality,
    timestamp: info.timestamp !== undefined ? info.timestamp : item.timestamp,
    timezoneOffset:
      info.timezoneOffset !== undefined ? info.timezoneOffset : item.timezoneOffset,
    creationTimestamp:
      info.creationTimestamp !== undefined ? info.creationTimestamp : item.creationTimestamp,
    enrichedAt,
  };
}

function getPageOldestTimestamp(page: PaginatedPage<MediaItem>): number | null {
  let oldest: number | null = null;
  const items = page.items;
  if (items) {
    for (let i = 0; i < items.length; i++) {
      const ts = items[i].timestamp;
      if (typeof ts === 'number' && Number.isFinite(ts)) {
        if (oldest === null || ts < oldest) {
          oldest = ts;
        }
      }
    }
  }
  if (
    oldest === null &&
    typeof page.lastItemTimestamp === 'number' &&
    Number.isFinite(page.lastItemTimestamp)
  ) {
    oldest = page.lastItemTimestamp;
  }
  return oldest;
}

/**
 * High-performance delta & parallel time-sliced library synchronization engine
 * backed by `LibraryIndexStore`.
 */
export class DeltaSyncEngine {
  private readonly api: DeltaSyncApi;
  private readonly store: LibraryIndexStore;
  private readonly isActiveFn: () => boolean;
  private readonly onProgress?: (e: ProgressEvent) => void;
  private readonly onLog?: (level: LogLevel, msg: string) => void;

  constructor(api: DeltaSyncApi, store: LibraryIndexStore, options?: DeltaSyncOptions) {
    this.api = api;
    this.store = store;
    this.isActiveFn = options?.isActive ?? (() => true);
    this.onProgress = options?.onProgress;
    this.onLog = options?.onLog;
  }

  private emitProgress(
    phase: ProgressEvent['phase'],
    current: number,
    total: number,
    message: string,
    startTime: number
  ): void {
    if (!this.onProgress) return;
    const elapsedMs = Math.max(0, Date.now() - startTime);
    const itemsPerSec = elapsedMs > 0 ? Math.round((current * 1000) / elapsedMs) : undefined;
    this.onProgress({ phase, current, total, message, elapsedMs, itemsPerSec });
  }

  private log(level: LogLevel, msg: string): void {
    this.onLog?.(level, msg);
  }

  async syncLibrary(
    mode: 'delta' | 'full',
    options?: SyncLibraryOptions
  ): Promise<SyncLibraryResult> {
    await this.store.init();
    const startTime = Date.now();
    const pageSize = Math.max(1, options?.pageSize ?? DEFAULT_PAGE_SIZE);
    const existingItems = await this.store.getAllMedia();

    const existingMap = new Map<string, MediaItem>();
    let storedNewestTs: number | null = null;
    let storedOldestTs: number | null = null;

    for (let i = 0; i < existingItems.length; i++) {
      const item = existingItems[i];
      existingMap.set(item.mediaKey, item);
      if (typeof item.timestamp === 'number' && Number.isFinite(item.timestamp)) {
        if (storedNewestTs === null || item.timestamp > storedNewestTs) {
          storedNewestTs = item.timestamp;
        }
        if (storedOldestTs === null || item.timestamp < storedOldestTs) {
          storedOldestTs = item.timestamp;
        }
      }
    }

    // Delta mode with populated local index: fetch newest pages and stop early
    // once an entire page consists of already-known items at/older than boundary.
    if (mode === 'delta' && existingMap.size > 0) {
      return this.runDeltaSync(existingMap, storedNewestTs, pageSize, startTime);
    }

    const effectiveMode: 'delta' | 'full' = 'full';
    const parallelSlices = Math.max(1, Math.floor(options?.parallelSlices ?? 1));
    return this.runFullSync(
      existingMap,
      storedOldestTs,
      pageSize,
      parallelSlices,
      options?.timeRange,
      startTime,
      effectiveMode
    );
  }

  private async runDeltaSync(
    existingMap: Map<string, MediaItem>,
    previousNewestTs: number | null,
    pageSize: number,
    startTime: number
  ): Promise<SyncLibraryResult> {
    let pageId: string | undefined = undefined;
    let pagesFetched = 0;
    let addedCount = 0;
    const dirtyMap = new Map<string, MediaItem>();

    this.log('info', `Starting delta sync (indexed: ${existingMap.size} items)`);

    while (this.isActiveFn()) {
      const requestedPageId: string | undefined = pageId;
      const page = await this.api.getItemsByTakenDate(undefined, undefined, requestedPageId, pageSize);
      pagesFetched++;

      const pageItems = page.items ?? [];
      if (requestedPageId !== undefined && pageItems.length === 0) {
        throw new Error(
          `Mid-list empty continuation page returned during delta sync for pageId "${requestedPageId}"`
        );
      }

      if (pageItems.length === 0) {
        break;
      }

      let allKnownAndOlder = previousNewestTs !== null;

      for (let i = 0; i < pageItems.length; i++) {
        const fresh = pageItems[i];
        const prev = existingMap.get(fresh.mediaKey);
        if (!prev) {
          addedCount++;
          allKnownAndOlder = false;
        } else if (
          previousNewestTs !== null &&
          typeof fresh.timestamp === 'number' &&
          Number.isFinite(fresh.timestamp) &&
          fresh.timestamp > previousNewestTs
        ) {
          allKnownAndOlder = false;
        }

        const merged = mergePreservingEnriched(prev, fresh);
        existingMap.set(fresh.mediaKey, merged);
        dirtyMap.set(fresh.mediaKey, merged);
      }

      this.emitProgress(
        'sync',
        existingMap.size,
        existingMap.size,
        `Delta sync: page ${pagesFetched} (+${addedCount} new)`,
        startTime
      );

      if (allKnownAndOlder) {
        this.log(
          'info',
          `Delta sync stopped early at page ${pagesFetched} (+${addedCount} new items)`
        );
        break;
      }

      if (!page.nextPageId) {
        break;
      }
      if (page.nextPageId === requestedPageId) {
        throw new Error(`Pagination loop detected during delta sync for pageId "${requestedPageId}"`);
      }
      pageId = page.nextPageId;
    }

    if (dirtyMap.size > 0) {
      await this.store.putMediaBatch(Array.from(dirtyMap.values()));
    }
    await this.store.setMeta('lastDeltaSyncAt', Date.now());

    const items = Array.from(existingMap.values());
    items.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));

    return {
      items,
      addedCount,
      pagesFetched,
      mode: 'delta',
    };
  }

  private async runFullSync(
    existingMap: Map<string, MediaItem>,
    storedOldestTs: number | null,
    pageSize: number,
    parallelSlices: number,
    explicitRange: { startMs: number; endMs: number } | undefined,
    startTime: number,
    resultMode: 'delta' | 'full'
  ): Promise<SyncLibraryResult> {
    const syncedMap = new Map<string, MediaItem>();
    let pagesFetched = 0;

    const recordItems = (
      rawItems: MediaItem[],
      clampRange?: { startMs: number; endMs: number }
    ): void => {
      for (let i = 0; i < rawItems.length; i++) {
        const fresh = rawItems[i];
        if (clampRange) {
          if (fresh.timestamp < clampRange.startMs || fresh.timestamp > clampRange.endMs) {
            continue;
          }
        }
        const prev = syncedMap.get(fresh.mediaKey) ?? existingMap.get(fresh.mediaKey);
        const merged = mergePreservingEnriched(prev, fresh);
        syncedMap.set(fresh.mediaKey, merged);
      }
    };

    const runSliceWorker = async (
      upperTs: number | undefined,
      lowerTs: number | undefined,
      clampRange?: { startMs: number; endMs: number }
    ): Promise<number> => {
      let pageId: string | undefined = undefined;
      let workerPages = 0;

      while (this.isActiveFn()) {
        const requestedPageId: string | undefined = pageId;
        const page = await this.api.getItemsByTakenDate(
          upperTs,
          undefined,
          requestedPageId,
          pageSize
        );
        workerPages++;
        pagesFetched++;

        const pageItems = page.items ?? [];
        if (requestedPageId !== undefined && pageItems.length === 0) {
          throw new Error(
            `Mid-list empty continuation page returned during full sync for pageId "${requestedPageId}"`
          );
        }

        if (pageItems.length === 0) {
          break;
        }

        recordItems(pageItems, clampRange);

        this.emitProgress(
          'sync',
          syncedMap.size,
          Math.max(syncedMap.size, existingMap.size),
          `Syncing library: ${syncedMap.size} items (${pagesFetched} pages)`,
          startTime
        );

        if (lowerTs !== undefined) {
          const oldestInPage = getPageOldestTimestamp(page);
          if (oldestInPage !== null && oldestInPage < lowerTs) {
            break;
          }
        }

        if (!page.nextPageId) {
          break;
        }
        if (page.nextPageId === requestedPageId) {
          throw new Error(
            `Pagination loop detected during full sync for pageId "${requestedPageId}"`
          );
        }
        pageId = page.nextPageId;
      }

      return workerPages;
    };

    if (
      parallelSlices > 1 &&
      explicitRange &&
      Number.isFinite(explicitRange.startMs) &&
      Number.isFinite(explicitRange.endMs) &&
      explicitRange.endMs > explicitRange.startMs
    ) {
      // Explicit time range: split into N non-overlapping parallel timestamp slices
      const span = explicitRange.endMs - explicitRange.startMs;
      const sliceCount = Math.min(parallelSlices, Math.max(1, span));
      const boundaries: number[] = new Array(sliceCount + 1);
      for (let k = 0; k <= sliceCount; k++) {
        boundaries[k] =
          k === sliceCount
            ? explicitRange.endMs
            : explicitRange.startMs + Math.floor((span * k) / sliceCount);
      }

      this.log(
        'info',
        `Starting parallel full sync with ${sliceCount} time slices [${explicitRange.startMs}..${explicitRange.endMs}]`
      );

      const workers: Array<Promise<number>> = [];
      for (let k = sliceCount - 1; k >= 0; k--) {
        const upper = boundaries[k + 1];
        const lower = boundaries[k];
        workers.push(runSliceWorker(upper, lower, explicitRange));
      }
      await Promise.all(workers);
    } else if (parallelSlices > 1 && storedOldestTs !== null) {
      // Probe page 1 to discover newest timestamp and check whether multiple pages exist
      if (this.isActiveFn()) {
        const probePage = await this.api.getItemsByTakenDate(undefined, undefined, undefined, pageSize);
        pagesFetched++;
        const probeItems = probePage.items ?? [];
        recordItems(probeItems);

        this.emitProgress(
          'sync',
          syncedMap.size,
          Math.max(syncedMap.size, existingMap.size),
          `Syncing library: ${syncedMap.size} items (${pagesFetched} pages)`,
          startTime
        );

        const probeOldestTs = getPageOldestTimestamp(probePage);
        if (probePage.nextPageId && probeOldestTs !== null && probeOldestTs > storedOldestTs) {
          const span = probeOldestTs - storedOldestTs;
          const sliceCount = Math.min(parallelSlices, Math.max(1, span));
          const boundaries: number[] = new Array(sliceCount + 1);
          for (let k = 0; k <= sliceCount; k++) {
            boundaries[k] =
              k === sliceCount
                ? probeOldestTs
                : storedOldestTs + Math.floor((span * k) / sliceCount);
          }

          this.log(
            'info',
            `Probed newest page; spawning ${sliceCount} parallel time slices down from ${probeOldestTs}`
          );

          const workers: Array<Promise<number>> = [];
          for (let k = sliceCount - 1; k >= 0; k--) {
            const upper = boundaries[k + 1];
            // Oldest slice has no lower bound so items older than storedOldestTs are never missed
            const lower = k === 0 ? undefined : boundaries[k];
            workers.push(runSliceWorker(upper, lower, undefined));
          }
          await Promise.all(workers);
        } else if (probePage.nextPageId) {
          // Continue sequentially from probePage.nextPageId
          let pageId: string | undefined = probePage.nextPageId;
          while (this.isActiveFn() && pageId !== undefined) {
            const requestedPageId: string = pageId;
            const page = await this.api.getItemsByTakenDate(
              undefined,
              undefined,
              requestedPageId,
              pageSize
            );
            pagesFetched++;
            const pageItems = page.items ?? [];
            if (pageItems.length === 0) {
              throw new Error(
                `Mid-list empty continuation page returned during full sync for pageId "${requestedPageId}"`
              );
            }
            recordItems(pageItems);
            this.emitProgress(
              'sync',
              syncedMap.size,
              Math.max(syncedMap.size, existingMap.size),
              `Syncing library: ${syncedMap.size} items (${pagesFetched} pages)`,
              startTime
            );
            if (!page.nextPageId) break;
            if (page.nextPageId === requestedPageId) {
              throw new Error(
                `Pagination loop detected during full sync for pageId "${requestedPageId}"`
              );
            }
            pageId = page.nextPageId;
          }
        }
      }
    } else {
      // Single sequential full scan (or bounded by explicitRange if provided)
      const upper = explicitRange ? explicitRange.endMs : undefined;
      const lower = explicitRange ? explicitRange.startMs : undefined;
      await runSliceWorker(upper, lower, explicitRange);
    }

    let addedCount = 0;
    const syncedItems: MediaItem[] = [];
    for (const [key, item] of syncedMap) {
      if (!existingMap.has(key)) {
        addedCount++;
      }
      syncedItems.push(item);
    }

    if (syncedItems.length > 0) {
      await this.store.putMediaBatch(syncedItems);
    }

    // If this was a complete unbounded full sync, prune items deleted from Google Photos
    if (!explicitRange && this.isActiveFn()) {
      const staleKeys: string[] = [];
      for (const oldKey of existingMap.keys()) {
        if (!syncedMap.has(oldKey)) {
          staleKeys.push(oldKey);
        }
      }
      if (staleKeys.length > 0) {
        await this.store.deleteMediaKeys(staleKeys);
      }
    }

    const now = Date.now();
    await this.store.setMeta('lastFullSyncAt', now);
    await this.store.setMeta('lastDeltaSyncAt', now);

    syncedItems.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));

    return {
      items: syncedItems,
      addedCount,
      pagesFetched,
      mode: resultMode,
    };
  }

  async enrichMissingInfo(
    items: MediaItem[],
    infoSize = DEFAULT_INFO_SIZE,
    maxConcurrent = DEFAULT_ENRICH_CONCURRENCY
  ): Promise<MediaItem[]> {
    if (items.length === 0) return [];
    await this.store.init();

    const startTime = Date.now();
    const keysToFetch: string[] = [];
    const seenKeys = new Set<string>();

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const alreadyEnriched = typeof item.enrichedAt === 'number' && item.enrichedAt > 0;
      if (!alreadyEnriched && !seenKeys.has(item.mediaKey)) {
        seenKeys.add(item.mediaKey);
        keysToFetch.push(item.mediaKey);
      }
    }

    if (keysToFetch.length === 0) {
      return items.slice();
    }

    const chunkSize = Math.max(1, Math.floor(infoSize));
    const chunks: string[][] = [];
    for (let i = 0; i < keysToFetch.length; i += chunkSize) {
      chunks.push(keysToFetch.slice(i, i + chunkSize));
    }

    const concurrency = Math.max(1, Math.min(chunks.length, Math.floor(maxConcurrent)));
    const infoByKey = new Map<string, BulkMediaInfo>();
    let nextChunkIdx = 0;
    let enrichedKeysCount = 0;

    const worker = async (): Promise<void> => {
      while (this.isActiveFn()) {
        const idx = nextChunkIdx++;
        if (idx >= chunks.length) break;

        const batchKeys = chunks[idx];
        const response = await this.api.getBatchMediaInfo(batchKeys);

        const batchMap = new Map<string, BulkMediaInfo>();
        for (let i = 0; i < response.length; i++) {
          const entry = response[i];
          if (entry && entry.mediaKey) {
            batchMap.set(entry.mediaKey, entry);
          }
        }

        const missingKeys: string[] = [];
        for (let i = 0; i < batchKeys.length; i++) {
          const key = batchKeys[i];
          if (!batchMap.has(key)) {
            missingKeys.push(key);
          }
        }

        if (missingKeys.length > 0) {
          throw new Error(
            `Partial getBatchMediaInfo response: missing ${missingKeys.length} of ${batchKeys.length} requested keys (first missing: "${missingKeys[0]}")`
          );
        }

        for (const [key, info] of batchMap) {
          infoByKey.set(key, info);
        }

        enrichedKeysCount += batchKeys.length;
        this.emitProgress(
          'enrich',
          enrichedKeysCount,
          keysToFetch.length,
          `Enriched ${enrichedKeysCount}/${keysToFetch.length} items`,
          startTime
        );
      }
    };

    const workers: Array<Promise<void>> = [];
    for (let w = 0; w < concurrency; w++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    const enrichedAt = Date.now();
    const result: MediaItem[] = new Array(items.length);
    const toPersist: MediaItem[] = [];
    const persistedKeys = new Set<string>();

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const info = infoByKey.get(item.mediaKey);
      if (info) {
        const updated = applyBulkMediaInfo(item, info, enrichedAt);
        result[i] = updated;
        if (!persistedKeys.has(updated.mediaKey)) {
          persistedKeys.add(updated.mediaKey);
          toPersist.push(updated);
        }
      } else {
        result[i] = item;
      }
    }

    if (toPersist.length > 0) {
      await this.store.putMediaBatch(toPersist);
    }

    return result;
  }

  async syncAlbums(): Promise<Album[]> {
    await this.store.init();
    const albumMap = new Map<string, Album>();
    let pageId: string | undefined = undefined;

    while (this.isActiveFn()) {
      const requestedPageId: string | undefined = pageId;
      const page = await this.api.getAlbums(requestedPageId);
      const pageAlbums = page.items ?? [];

      if (requestedPageId !== undefined && pageAlbums.length === 0) {
        throw new Error(
          `Mid-list empty continuation page returned during album sync for pageId "${requestedPageId}"`
        );
      }

      for (let i = 0; i < pageAlbums.length; i++) {
        const album = pageAlbums[i];
        albumMap.set(album.mediaKey, album);
      }

      if (!page.nextPageId) {
        break;
      }
      if (page.nextPageId === requestedPageId) {
        throw new Error(`Pagination loop detected during album sync for pageId "${requestedPageId}"`);
      }
      pageId = page.nextPageId;
    }

    const albums = Array.from(albumMap.values());
    await this.store.putAlbums(albums, { replace: this.isActiveFn() });
    return albums;
  }
}
