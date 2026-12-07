import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type {
  Album,
  AlbumsPage,
  BulkMediaInfo,
  JobCheckpoint,
  MediaItem,
  PaginatedPage,
} from '../src/types';
import { LibraryIndexStore } from '../src/storage/idb-index';
import { DeltaSyncEngine, type DeltaSyncApi } from '../src/storage/delta-sync';

let dbSeq = 0;
function uniqueDbName(prefix = 'gptb_test'): string {
  dbSeq++;
  return `${prefix}_${Date.now()}_${dbSeq}`;
}

function makeItem(id: number, timestamp: number, overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    mediaKey: `mk_${id}`,
    dedupKey: `dk_${id}`,
    timestamp,
    creationTimestamp: timestamp + 500,
    thumb: `https://photos.example/${id}`,
    resWidth: 1920,
    resHeight: 1080,
    ...overrides,
  };
}

describe('LibraryIndexStore (fake-indexeddb & memory fallback)', () => {
  it('persists media, albums, hashes, checkpoints, meta, and stats across reopen in IndexedDB', async () => {
    const dbName = uniqueDbName('idb_roundtrip');
    const store = new LibraryIndexStore('alice@example.com', { dbName });
    await store.init();
    expect(store.backend).toBe('indexeddb');

    const items = [
      makeItem(1, 1_700_000_001_000, {
        fileName: 'one.jpg',
        size: 1234,
        enrichedAt: 1_700_100_000_000,
      }),
      makeItem(2, 1_700_000_005_000),
      makeItem(3, 1_700_000_003_000),
    ];
    await store.putMediaBatch(items);

    const albums: Album[] = [
      { mediaKey: 'alb_1', title: 'Trips', itemCount: 25 },
      { mediaKey: 'alb_2', title: 'Pets', itemCount: 10 },
    ];
    await store.putAlbums(albums);

    await store.putHashBatch([
      { dedupKey: 'dk_1', hashHex: '0123456789abcdef' },
      { dedupKey: 'dk_2', hashHex: 'fedcba9876543210' },
    ]);

    const cp1: JobCheckpoint = {
      id: 'job_1',
      account: 'alice@example.com',
      actionId: 'toTrash',
      source: 'library',
      createdAt: 100,
      updatedAt: 200,
      totalKeys: 10,
      completedKeys: ['mk_1'],
      failedKeys: [],
      cursorIndex: 1,
    };
    const cp2: JobCheckpoint = {
      ...cp1,
      id: 'job_2',
      updatedAt: 500,
    };
    await store.saveCheckpoint(cp1);
    await store.saveCheckpoint(cp2);

    await store.setMeta('lastFullSyncAt', 1_700_200_000_000);
    await store.setMeta('lastDeltaSyncAt', 1_700_300_000_000);
    await store.setMeta('zeroFlag', 0);
    await store.setMeta('boolFlag', false);

    store.close();

    // Reopen fresh instance on same database
    const reopened = new LibraryIndexStore('alice@example.com', { dbName });
    await reopened.init();
    expect(reopened.backend).toBe('indexeddb');

    const loadedMedia = await reopened.getAllMedia();
    expect(loadedMedia.map((i) => i.mediaKey).sort()).toEqual(['mk_1', 'mk_2', 'mk_3']);

    await reopened.deleteMediaKeys(['mk_3']);
    expect((await reopened.getAllMedia()).map((i) => i.mediaKey).sort()).toEqual(['mk_1', 'mk_2']);

    expect((await reopened.getAlbums()).map((a) => a.mediaKey).sort()).toEqual(['alb_1', 'alb_2']);

    const hashMap = await reopened.getHashBatch(['dk_1', 'dk_2', 'dk_missing']);
    expect(hashMap.get('dk_1')).toBe('0123456789abcdef');
    expect(hashMap.get('dk_2')).toBe('fedcba9876543210');
    expect(hashMap.has('dk_missing')).toBe(false);

    expect(await reopened.getCheckpoint('job_1')).toEqual(cp1);
    expect((await reopened.listCheckpoints()).map((c) => c.id)).toEqual(['job_2', 'job_1']);
    await reopened.deleteCheckpoint('job_1');
    expect(await reopened.getCheckpoint('job_1')).toBeNull();

    expect(await reopened.getMeta<number>('zeroFlag')).toBe(0);
    expect(await reopened.getMeta<boolean>('boolFlag')).toBe(false);
    expect(await reopened.getMeta<string>('nonexistent')).toBeNull();

    const stats = await reopened.getStats();
    expect(stats).toEqual({
      account: 'alice@example.com',
      mediaCount: 2,
      enrichedCount: 1,
      albumCount: 2,
      hashCount: 2,
      lastFullSyncAt: 1_700_200_000_000,
      lastDeltaSyncAt: 1_700_300_000_000,
      newestTimestamp: 1_700_000_005_000,
      oldestTimestamp: 1_700_000_001_000,
      storageBackend: 'indexeddb',
    });

    reopened.close();
  });

  it('isolates accounts cleanly (including prefix-overlapping names) and supports large hash batches', async () => {
    const dbName = uniqueDbName('idb_isolation');
    const storeA = new LibraryIndexStore('alice', { dbName });
    const storeB = new LibraryIndexStore('alice::work', { dbName });
    await storeA.init();
    await storeB.init();

    await storeA.putMediaBatch([makeItem(1, 1000)]);
    await storeB.putMediaBatch([makeItem(1, 2000), makeItem(2, 3000)]);

    // Large hash batch (> 1,000 keys) exercises the indexed scan optimization
    const bulkHashes = Array.from({ length: 1_100 }, (_, i) => ({
      dedupKey: `bulk_${i}`,
      hashHex: i.toString(16).padStart(16, '0'),
    }));
    await storeA.putHashBatch(bulkHashes);
    const fetchedHashes = await storeA.getHashBatch(bulkHashes.map((h) => h.dedupKey));
    expect(fetchedHashes.size).toBe(1_100);
    expect(fetchedHashes.get('bulk_1099')).toBe((1099).toString(16).padStart(16, '0'));

    await storeA.clearAccount();
    expect(await storeA.getAllMedia()).toHaveLength(0);
    expect((await storeA.getStats()).hashCount).toBe(0);
    // Account B is completely unaffected!
    expect(await storeB.getAllMedia()).toHaveLength(2);

    storeA.close();
    storeB.close();
  });

  it('falls back gracefully to in-memory Maps when forceMemory is set or indexedDB is blocked/missing', async () => {
    const memStore = new LibraryIndexStore('mem@example.com', { forceMemory: true });
    await memStore.init();
    expect(memStore.backend).toBe('memory');
    await memStore.putMediaBatch([makeItem(1, 1000)]);
    expect(await memStore.getAllMedia()).toHaveLength(1);
    expect((await memStore.getStats()).storageBackend).toBe('memory');

    // Simulate blocked IndexedDB open
    const originalIdb = globalThis.indexedDB;
    try {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        value: {
          open: () => {
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              if (typeof req['onblocked'] === 'function') {
                (req['onblocked'] as () => void)();
              }
            });
            return req;
          },
        },
      });

      const blockedStore = new LibraryIndexStore('blocked@example.com', {
        dbName: uniqueDbName('blocked'),
      });
      await blockedStore.init();
      expect(blockedStore.backend).toBe('memory');
      await blockedStore.putMediaBatch([makeItem(7, 7000)]);
      expect(await blockedStore.getAllMedia()).toHaveLength(1);
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        value: originalIdb,
      });
    }
  });
});

describe('DeltaSyncEngine', () => {
  it('stops delta sync early on the first all-known page and preserves existing enriched metadata', async () => {
    const dbName = uniqueDbName('delta_early_stop');
    const store = new LibraryIndexStore('delta@example.com', { dbName });
    await store.init();

    // Seed 12 existing items (ts: 12000 down to 1000) with enriched metadata & dHashHex
    const existing: MediaItem[] = [];
    for (let i = 12; i >= 1; i--) {
      existing.push(
        makeItem(i, i * 1000, {
          fileName: `photo_${i}.jpg`,
          size: i * 100_000,
          takesUpSpace: true,
          isOriginalQuality: true,
          enrichedAt: 1_700_000_000_000,
          dHashHex: `000000000000000${i.toString(16)}`,
        })
      );
    }
    await store.putMediaBatch(existing);

    // Server now has 2 brand-new items (14, 13) + all 12 older items across 5 pages of 3
    const serverTimeline: MediaItem[] = [];
    for (let i = 14; i >= 1; i--) {
      // Timeline API returns unenriched base items (no fileName, size, takesUpSpace, dHashHex)
      serverTimeline.push(makeItem(i, i * 1000));
    }

    const requestedPages: Array<string | undefined> = [];
    const api: DeltaSyncApi = {
      async getItemsByTakenDate(_ts, _src, pageId, pageSize = 3): Promise<PaginatedPage<MediaItem>> {
        requestedPages.push(pageId);
        const offset = pageId ? Number(pageId) : 0;
        const slice = serverTimeline.slice(offset, offset + pageSize);
        const nextOffset = offset + pageSize;
        return {
          items: slice,
          nextPageId: nextOffset < serverTimeline.length ? String(nextOffset) : undefined,
          lastItemTimestamp: slice.length > 0 ? slice[slice.length - 1].timestamp : 0,
        };
      },
      async getAlbums(): Promise<AlbumsPage> {
        return { items: [] };
      },
      async getBatchMediaInfo(): Promise<BulkMediaInfo[]> {
        return [];
      },
    };

    const engine = new DeltaSyncEngine(api, store);
    const res = await engine.syncLibrary('delta', { pageSize: 3 });

    // Page 0: [14 (new), 13 (new), 12 (known)] -> continues
    // Page 1: [11 (known), 10 (known), 9 (known)] -> ALL known & <= 12000 -> STOPS EARLY!
    // Pages 2, 3, 4 are NEVER fetched!
    expect(res.mode).toBe('delta');
    expect(res.pagesFetched).toBe(2);
    expect(requestedPages).toEqual([undefined, '3']);
    expect(res.addedCount).toBe(2);
    expect(res.items).toHaveLength(14);

    // Existing enriched fields & dHashHex were preserved on re-fetched boundary items!
    const item12 = res.items.find((i) => i.mediaKey === 'mk_12');
    expect(item12).toMatchObject({
      fileName: 'photo_12.jpg',
      size: 1_200_000,
      takesUpSpace: true,
      enrichedAt: 1_700_000_000_000,
      dHashHex: '000000000000000c',
    });

    // Running delta again with zero new items stops after just 1 page!
    requestedPages.length = 0;
    const resNoChange = await engine.syncLibrary('delta', { pageSize: 3 });
    expect(resNoChange.pagesFetched).toBe(1);
    expect(resNoChange.addedCount).toBe(0);

    store.close();
  });

  it('runs parallel time-sliced full sync, deduplicates boundary overlaps, and preserves enriched fields', async () => {
    const dbName = uniqueDbName('parallel_slices');
    const store = new LibraryIndexStore('parallel@example.com', { dbName });
    await store.init();

    // Seed one item with enriched metadata to ensure parallel full sync preserves it
    await store.putMediaBatch([
      makeItem(50, 5000, {
        fileName: 'keep_me.jpg',
        size: 9_999,
        enrichedAt: 1_700_555_000_000,
        dHashHex: 'abcdef0123456789',
      }),
    ]);

    // 100 items from timestamp 1000..10000 step 100 (including boundary items right at 2500, 5000, 7500)
    const serverItems: MediaItem[] = [];
    for (let i = 100; i >= 1; i--) {
      serverItems.push(makeItem(i, i * 100));
    }

    const startTimestampsSeen: Array<number | undefined> = [];
    const api: DeltaSyncApi = {
      async getItemsByTakenDate(ts, _src, pageId, pageSize = 10): Promise<PaginatedPage<MediaItem>> {
        if (pageId === undefined) {
          startTimestampsSeen.push(ts);
        }
        const filtered =
          ts !== undefined ? serverItems.filter((item) => item.timestamp <= ts) : serverItems;
        const offset = pageId ? Number(pageId) : 0;
        const slice = filtered.slice(offset, offset + pageSize);
        const nextOffset = offset + pageSize;
        return {
          items: slice,
          nextPageId: nextOffset < filtered.length ? String(nextOffset) : undefined,
          lastItemTimestamp: slice.length > 0 ? slice[slice.length - 1].timestamp : 0,
        };
      },
      async getAlbums(): Promise<AlbumsPage> {
        return { items: [] };
      },
      async getBatchMediaInfo(): Promise<BulkMediaInfo[]> {
        return [];
      },
    };

    const engine = new DeltaSyncEngine(api, store);
    const res = await engine.syncLibrary('full', {
      parallelSlices: 4,
      pageSize: 10,
      timeRange: { startMs: 100, endMs: 10_000 },
    });

    // Spawned 4 parallel slice workers with distinct upper timestamps
    expect(startTimestampsSeen).toHaveLength(4);
    expect(new Set(startTimestampsSeen).size).toBe(4);

    // Every single item captured with ZERO duplicates and ZERO gaps
    expect(res.items).toHaveLength(100);
    expect(new Set(res.items.map((i) => i.mediaKey)).size).toBe(100);
    expect(res.addedCount).toBe(99);

    // Enriched metadata preserved on item 50
    const item50 = res.items.find((i) => i.mediaKey === 'mk_50');
    expect(item50).toMatchObject({
      fileName: 'keep_me.jpg',
      size: 9_999,
      enrichedAt: 1_700_555_000_000,
      dHashHex: 'abcdef0123456789',
    });

    // Also verify automatic probe + stored oldest parallel slicing (without explicit timeRange)
    startTimestampsSeen.length = 0;
    const resProbed = await engine.syncLibrary('full', { parallelSlices: 3, pageSize: 10 });
    expect(resProbed.items).toHaveLength(100);
    expect(startTimestampsSeen.length).toBeGreaterThanOrEqual(4); // 1 probe + 3 slices

    store.close();
  });

  it('throws on mid-list empty continuation pages', async () => {
    const store = new LibraryIndexStore('empty-page@example.com', { forceMemory: true });
    await store.init();

    const api: DeltaSyncApi = {
      async getItemsByTakenDate(_ts, _src, pageId): Promise<PaginatedPage<MediaItem>> {
        if (!pageId) {
          return {
            items: [makeItem(1, 5000)],
            nextPageId: 'page_2_broken',
            lastItemTimestamp: 5000,
          };
        }
        // Broken mid-list empty continuation page!
        return { items: [], nextPageId: undefined, lastItemTimestamp: 0 };
      },
      async getAlbums(pageId): Promise<AlbumsPage> {
        if (!pageId) {
          return { items: [{ mediaKey: 'a1', title: 'Album 1' }], nextPageId: 'broken_alb' };
        }
        return { items: [] };
      },
      async getBatchMediaInfo(): Promise<BulkMediaInfo[]> {
        return [];
      },
    };

    const engine = new DeltaSyncEngine(api, store);
    await expect(engine.syncLibrary('full')).rejects.toThrow(/empty continuation page/i);
    await expect(engine.syncAlbums()).rejects.toThrow(/empty continuation page/i);
  });

  it('enrichMissingInfo skips already enriched items, batches misses, persists to store, and rejects partial responses', async () => {
    const dbName = uniqueDbName('enrich_test');
    const store = new LibraryIndexStore('enrich@example.com', { dbName });
    await store.init();

    const cachedItem = makeItem(1, 1000, {
      fileName: 'already.jpg',
      size: 5555,
      takesUpSpace: true,
      enrichedAt: 1_700_000_000_000,
    });
    const unenriched2 = makeItem(2, 2000);
    const unenriched3 = makeItem(3, 3000);
    const unenriched4 = makeItem(4, 4000);
    await store.putMediaBatch([cachedItem, unenriched2, unenriched3, unenriched4]);

    const requestedBatches: string[][] = [];
    const api: DeltaSyncApi = {
      async getItemsByTakenDate(): Promise<PaginatedPage<MediaItem>> {
        return { items: [] };
      },
      async getAlbums(pageId): Promise<AlbumsPage> {
        if (!pageId) {
          return { items: [{ mediaKey: 'alb_a', title: 'A' }], nextPageId: 'p2' };
        }
        return { items: [{ mediaKey: 'alb_b', title: 'B' }] };
      },
      async getBatchMediaInfo(keys: string[]): Promise<BulkMediaInfo[]> {
        requestedBatches.push(keys.slice());
        return keys.map((k) => ({
          mediaKey: k,
          fileName: `${k}.jpg`,
          size: 42_000,
          takesUpSpace: true,
          spaceTaken: 42_000,
          isOriginalQuality: true,
        }));
      },
    };

    const engine = new DeltaSyncEngine(api, store);
    const enriched = await engine.enrichMissingInfo(
      [cachedItem, unenriched2, unenriched3, unenriched4],
      2,
      2
    );

    // Cached item mk_1 was NEVER requested!
    const allRequestedKeys = requestedBatches.flat().sort();
    expect(allRequestedKeys).toEqual(['mk_2', 'mk_3', 'mk_4']);
    expect(requestedBatches.every((b) => b.length <= 2)).toBe(true);

    // Enriched fields merged & persisted into IndexedDB
    expect(enriched).toHaveLength(4);
    expect(enriched[0].fileName).toBe('already.jpg');
    expect(enriched[1].fileName).toBe('mk_2.jpg');
    expect(enriched[1].enrichedAt).toBeGreaterThan(0);

    const persisted = await store.getAllMedia();
    expect(persisted.every((i) => typeof i.enrichedAt === 'number' && i.enrichedAt > 0)).toBe(true);

    // Sync albums across multiple pages
    const albums = await engine.syncAlbums();
    expect(albums.map((a) => a.mediaKey).sort()).toEqual(['alb_a', 'alb_b']);
    expect((await store.getAlbums()).map((a) => a.mediaKey).sort()).toEqual(['alb_a', 'alb_b']);

    // Partial getBatchMediaInfo response MUST throw!
    const partialApi: DeltaSyncApi = {
      ...api,
      async getBatchMediaInfo(keys: string[]): Promise<BulkMediaInfo[]> {
        // Drops the last key!
        return keys.slice(0, -1).map((k) => ({ mediaKey: k, fileName: `${k}.jpg`, size: 100 }));
      },
    };
    const partialEngine = new DeltaSyncEngine(partialApi, store);
    await expect(
      partialEngine.enrichMissingInfo([makeItem(10, 10_000), makeItem(11, 11_000)])
    ).rejects.toThrow(/partial getBatchMediaInfo/i);

    store.close();
  });
});
