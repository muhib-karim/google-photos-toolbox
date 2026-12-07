import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError, TaskStoppedError } from '../src/api/batchexecute';
import type {
  DescriptionBatchEntry,
  ItemInfoExtBatchEntry,
  PhotosApiClient,
} from '../src/api/client';
import {
  ActionExecutor,
  ALBUM_MAX_ITEMS,
  MAX_REJECTIONS_WITHOUT_SUCCESS,
  READ_ONLY_ACTIONS,
  buildMetadataCsv,
  buildMetadataJson,
  getPrepAction,
  getSourceActionHint,
} from '../src/engine/executor';
import { ToolboxCore, TOOLBOX_VERSION } from '../src/engine/core';
import {
  DEFAULT_DATE_RESTORE_CHECKPOINT_ID,
  DateRestorerEngine,
} from '../src/engine/date-restorer';
import {
  SMART_RECIPES,
  analyzeStorage,
  generateFilterDescription,
} from '../src/engine/recipes';
import { LibraryIndexStore } from '../src/storage/idb-index';
import type {
  Album,
  BulkMediaInfo,
  DateRestorePayload,
  GeoEditParams,
  ItemInfo,
  MediaItem,
  StorageQuota,
} from '../src/types';

function makeItem(i: number, overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    mediaKey: `mk-${i}`,
    dedupKey: `dk-${i}`,
    timestamp: 1_700_000_000_000 + i * 1000,
    creationTimestamp: 1_700_000_000_000 + i * 1000,
    timezoneOffset: 0,
    resWidth: 1920,
    resHeight: 1080,
    isOwned: true,
    isArchived: false,
    isFavorite: false,
    ...overrides,
  };
}

function makeMockApi(overrides: Partial<Record<keyof PhotosApiClient, unknown>> = {}): PhotosApiClient {
  const base = {
    getItemsByTakenDate: vi.fn(async () => ({ items: [], lastItemTimestamp: 0 })),
    getItemsByUploadedDate: vi.fn(async () => ({ items: [] })),
    search: vi.fn(async () => ({ items: [] })),
    getFavoriteItems: vi.fn(async () => ({ items: [] })),
    getTrashItems: vi.fn(async () => ({ items: [] })),
    getLockedFolderItems: vi.fn(async () => ({ items: [] })),
    getSharedLinks: vi.fn(async () => ({ items: [] })),
    getAlbums: vi.fn(async () => ({ items: [] })),
    getAlbumPage: vi.fn(async () => ({ items: [] })),
    createAlbum: vi.fn(async (name: string) => `created-alb-${name}`),
    addItemsToAlbum: vi.fn(async (keys: string[]) => keys.map((k) => `albItem-${k}`)),
    addItemsToSharedAlbum: vi.fn(async (keys: string[]) => keys.map((k) => `sharedItem-${k}`)),
    removeItemsFromAlbum: vi.fn(async () => undefined),
    removeItemsFromSharedAlbum: vi.fn(async () => undefined),
    setAlbumItemOrder: vi.fn(async () => undefined),
    moveItemsToTrash: vi.fn(async () => undefined),
    restoreFromTrash: vi.fn(async () => undefined),
    setArchive: vi.fn(async () => undefined),
    setFavorite: vi.fn(async () => undefined),
    moveToLockedFolder: vi.fn(async () => undefined),
    removeFromLockedFolder: vi.fn(async () => undefined),
    setItemsTimestamp: vi.fn(async () => undefined),
    setItemGeoData: vi.fn(async () => undefined),
    deleteItemGeoData: vi.fn(async () => undefined),
    getItemInfo: vi.fn(async (mk: string): Promise<ItemInfo> => ({
      mediaKey: mk,
      timestamp: 1_700_000_000_000,
      timezoneOffset: 0,
    })),
    getItemInfoExt: vi.fn(async () => ({ source: [null, null] as [null, null] })),
    setItemDescription: vi.fn(async () => undefined),
    getBatchMediaInfo: vi.fn(async (): Promise<BulkMediaInfo[]> => []),
    getStorageQuota: vi.fn(async (): Promise<StorageQuota> => ({
      totalUsed: 5_000_000_000,
      totalAvailable: 15_000_000_000,
      usedByGPhotos: 3_000_000_000,
    })),
    getItemInfoExtBatch: vi.fn(async (): Promise<ItemInfoExtBatchEntry[]> => []),
    setItemsDescriptionBatch: vi.fn(async (): Promise<DescriptionBatchEntry[]> => []),
    ...overrides,
  };
  return base as unknown as PhotosApiClient;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Smart Recipes & Storage Analyzer', () => {
  it('provides 8 valid smart recipes with clean descriptions', () => {
    expect(SMART_RECIPES).toHaveLength(8);
    const ids = new Set(SMART_RECIPES.map((r) => r.id));
    expect(ids.size).toBe(8);

    for (const recipe of SMART_RECIPES) {
      const desc = generateFilterDescription(recipe.filter);
      expect(desc).not.toMatch(/^Error:/);
      expect(desc.length).toBeGreaterThan(0);
    }
  });

  it('returns Error: prefix from generateFilterDescription when filter is invalid', () => {
    expect(generateFilterDescription({ fileNameRegex: '[unclosed' })).toMatch(/^Error:/);
    expect(
      generateFilterDescription({
        lowerBoundarySize: '50MB',
        higherBoundarySize: '10MB',
      })
    ).toMatch(/^Error:/);
    expect(generateFilterDescription({})).toContain('All items');
  });

  it('computes single-pass storage analysis and caps topLargest to 20 sorted desc', () => {
    const items: MediaItem[] = [];
    for (let i = 1; i <= 30; i++) {
      const isVideo = i % 5 === 0;
      const consuming = i % 2 === 0;
      items.push(
        makeItem(i, {
          size: i * 1_000_000,
          spaceTaken: consuming ? i * 1_000_000 : 0,
          takesUpSpace: consuming,
          isOriginalQuality: consuming,
          duration: isVideo ? 30_000 : undefined,
          isLivePhoto: i === 1,
          isArchived: i <= 3,
          isFavorite: i <= 4,
          enrichedAt: Date.now(),
        })
      );
    }

    const quota: StorageQuota = {
      totalUsed: 100_000_000,
      totalAvailable: 1_000_000_000,
      usedByGPhotos: 90_000_000,
    };
    const analysis = analyzeStorage(items, quota);

    expect(analysis.totalItems).toBe(30);
    expect(analysis.enrichedItems).toBe(30);
    expect(analysis.consumingCount).toBe(15);
    expect(analysis.nonConsumingCount).toBe(15);
    expect(analysis.originalQualityCount).toBe(15);
    expect(analysis.storageSaverCount).toBe(15);
    expect(analysis.videoCount).toBe(6);
    expect(analysis.imageCount).toBe(24);
    expect(analysis.livePhotoCount).toBe(1);
    expect(analysis.archivedCount).toBe(3);
    expect(analysis.favoriteCount).toBe(4);
    expect(analysis.quota).toEqual(quota);

    expect(analysis.topLargest).toHaveLength(20);
    expect(analysis.topLargest[0].mediaKey).toBe('mk-30');
    expect(analysis.topLargest[19].mediaKey).toBe('mk-11');
    for (let i = 1; i < analysis.topLargest.length; i++) {
      expect(analysis.topLargest[i - 1].size!).toBeGreaterThanOrEqual(
        analysis.topLargest[i].size!
      );
    }
  });
});

describe('Prep actions & Export helpers', () => {
  it('resolves prep actions for trash and lockedFolder while skipping read-only and self', () => {
    expect(READ_ONLY_ACTIONS.has('exportMetadata')).toBe(true);
    expect(READ_ONLY_ACTIONS.has('exportJson')).toBe(true);

    expect(getPrepAction('toArchive', 'trash')?.id).toBe('restoreTrash');
    expect(getPrepAction('restoreTrash', 'trash')).toBeUndefined();
    expect(getPrepAction('exportMetadata', 'trash')).toBeUndefined();
    expect(getPrepAction('exportJson', 'trash')).toBeUndefined();

    expect(getPrepAction('toFavorite', 'lockedFolder')?.id).toBe('unLock');
    expect(getPrepAction('unLock', 'lockedFolder')).toBeUndefined();
    expect(getPrepAction('exportMetadata', 'lockedFolder')).toBeUndefined();
    expect(getPrepAction('exportJson', 'lockedFolder')).toBeUndefined();

    expect(getPrepAction('toArchive', 'library')).toBeUndefined();
    expect(getSourceActionHint('trash')).toBeDefined();
    expect(getSourceActionHint('lockedFolder')).toBeDefined();
    expect(getSourceActionHint('library')).toBeUndefined();
  });

  it('builds properly escaped CSV and JSON exports', () => {
    const items = [
      makeItem(1, {
        fileName: 'hello, "world".jpg',
        descriptionFull: 'line1\nline2',
        geoLocation: { coordinates: [-33.86, 151.2], name: 'Sydney, AU' },
      }),
    ];
    const csv = buildMetadataCsv(items);
    expect(csv).toContain('"hello, ""world"".jpg"');
    expect(csv).toContain('"line1\nline2"');
    expect(csv).toContain('"Sydney, AU"');

    const parsed = JSON.parse(buildMetadataJson(items)) as MediaItem[];
    expect(parsed).toHaveLength(1);
    expect(parsed[0].mediaKey).toBe('mk-1');
  });
});

describe('ActionExecutor', () => {
  it('bisects rejected batches to isolate bad items while applying all good items', async () => {
    const badKeys = new Set(['dk-3', 'dk-12']);
    const appliedKeys: string[] = [];
    const moveItemsToTrash = vi.fn(async (dedupKeys: string[]) => {
      if (dedupKeys.some((k) => badKeys.has(k))) {
        throw new ApiRequestError('Invalid item in batch', {
          rpcid: 'XwAOJf',
          code: 3,
          retryable: false,
        });
      }
      appliedKeys.push(...dedupKeys);
    });

    const api = makeMockApi({ moveItemsToTrash });
    const executor = new ActionExecutor({
      api,
      settings: { operationSize: 16, maxConcurrentBatchApiReq: 1 },
    });

    const items = Array.from({ length: 16 }, (_, i) => makeItem(i));
    const summary = await executor.execute({
      actionId: 'toTrash',
      source: 'library',
      items,
    });

    expect(summary.appliedCount).toBe(14);
    expect(summary.failedCount).toBe(2);
    expect(summary.notProcessedCount).toBe(0);
    expect(summary.failedKeys.sort()).toEqual(['mk-12', 'mk-3']);
    expect(appliedKeys).toHaveLength(14);
    expect(appliedKeys).not.toContain('dk-3');
    expect(appliedKeys).not.toContain('dk-12');
  });

  it('enforces shared MAX_REJECTIONS_WITHOUT_SUCCESS=50 cap when all items reject', async () => {
    const moveItemsToTrash = vi.fn(async () => {
      throw new ApiRequestError('Permission denied', {
        rpcid: 'XwAOJf',
        code: 7,
        retryable: false,
      });
    });

    const api = makeMockApi({ moveItemsToTrash });
    const executor = new ActionExecutor({
      api,
      settings: { operationSize: 100, maxConcurrentBatchApiReq: 1 },
    });

    const items = Array.from({ length: 500 }, (_, i) => makeItem(i));
    const summary = await executor.execute({
      actionId: 'toTrash',
      source: 'library',
      items,
    });

    expect(moveItemsToTrash.mock.calls.length).toBeLessThanOrEqual(
      MAX_REJECTIONS_WITHOUT_SUCCESS
    );
    expect(summary.appliedCount).toBe(0);
    expect(summary.notProcessedCount).toBeGreaterThan(0);
    expect(
      summary.appliedCount + summary.failedCount + summary.notProcessedCount
    ).toBe(500);
  });

  it('does NOT bisect retryable transport failures', async () => {
    const moveItemsToTrash = vi.fn(async () => {
      throw new ApiRequestError('HTTP 503 Service Unavailable', {
        rpcid: 'XwAOJf',
        code: 503,
        retryable: true,
      });
    });

    const api = makeMockApi({ moveItemsToTrash });
    const executor = new ActionExecutor({
      api,
      settings: { operationSize: 10, maxConcurrentBatchApiReq: 1 },
    });

    const items = Array.from({ length: 10 }, (_, i) => makeItem(i));
    const summary = await executor.execute({
      actionId: 'toTrash',
      source: 'library',
      items,
    });

    expect(moveItemsToTrash).toHaveBeenCalledTimes(1);
    expect(summary.appliedCount).toBe(0);
    expect(summary.failedCount).toBe(10);
    expect(summary.notProcessedCount).toBe(0);
  });

  it('runs Trash & Locked Folder prep actions, skips failed prep items, and skips prep for exports', async () => {
    const restoreFromTrash = vi.fn(async (dedupKeys: string[]) => {
      if (dedupKeys.includes('dk-1')) {
        throw new ApiRequestError('Cannot restore item', {
          rpcid: 'XwAOJf',
          code: 3,
          retryable: false,
        });
      }
    });
    const setArchive = vi.fn(async () => undefined);
    const removeFromLockedFolder = vi.fn(async () => undefined);
    const setFavorite = vi.fn(async () => undefined);

    const api = makeMockApi({
      restoreFromTrash,
      setArchive,
      removeFromLockedFolder,
      setFavorite,
    });
    const executor = new ActionExecutor({
      api,
      settings: { operationSize: 10, maxConcurrentBatchApiReq: 1 },
    });

    const items = [makeItem(0), makeItem(1), makeItem(2), makeItem(3)];

    // Trash -> toArchive: item 1 fails prep, must NOT be archived.
    const trashSummary = await executor.execute({
      actionId: 'toArchive',
      source: 'trash',
      items,
    });

    expect(restoreFromTrash).toHaveBeenCalled();
    expect(setArchive).toHaveBeenCalledTimes(1);
    expect(setArchive).toHaveBeenCalledWith(['dk-0', 'dk-2', 'dk-3'], true);
    expect(trashSummary.appliedCount).toBe(3);
    expect(trashSummary.failedKeys).toEqual(['mk-1']);

    // Locked Folder -> toFavorite: unlocks first.
    const lockedSummary = await executor.execute({
      actionId: 'toFavorite',
      source: 'lockedFolder',
      items: [makeItem(10), makeItem(11)],
    });
    expect(removeFromLockedFolder).toHaveBeenCalledWith(['dk-10', 'dk-11']);
    expect(setFavorite).toHaveBeenCalledWith(['dk-10', 'dk-11'], true);
    expect(lockedSummary.appliedCount).toBe(2);

    // Export actions on trash/lockedFolder must NOT trigger prep!
    restoreFromTrash.mockClear();
    removeFromLockedFolder.mockClear();
    const csvSummary = await executor.execute({
      actionId: 'exportMetadata',
      source: 'trash',
      items,
    });
    const jsonSummary = await executor.execute({
      actionId: 'exportJson',
      source: 'lockedFolder',
      items,
    });
    expect(restoreFromTrash).not.toHaveBeenCalled();
    expect(removeFromLockedFolder).not.toHaveBeenCalled();
    expect(csvSummary.appliedCount).toBe(4);
    expect(jsonSummary.appliedCount).toBe(4);
  });

  it('auto-overflows albums beyond 20,000 items for toNewAlbum and toExistingAlbum', async () => {
    const createdAlbums: string[] = [];
    const addedCountsByAlbum = new Map<string, number>();

    const createAlbum = vi.fn(async (title: string) => {
      createdAlbums.push(title);
      return `alb-key-${createdAlbums.length}`;
    });
    const addItemsToAlbum = vi.fn(async (keys: string[], albumKey: string) => {
      addedCountsByAlbum.set(albumKey, (addedCountsByAlbum.get(albumKey) ?? 0) + keys.length);
      return keys;
    });

    const api = makeMockApi({ createAlbum, addItemsToAlbum });
    const executor = new ActionExecutor({
      api,
      settings: { operationSize: 5000, maxConcurrentBatchApiReq: 4 },
    });

    // 20,005 items -> "Mega Trip" (20,000) + "Mega Trip (2)" (5)
    const items = Array.from({ length: ALBUM_MAX_ITEMS + 5 }, (_, i) => makeItem(i));
    const newAlbumRes = await executor.execute({
      actionId: 'toNewAlbum',
      source: 'library',
      items,
      newTargetAlbumName: 'Mega Trip',
    });

    expect(createdAlbums).toEqual(['Mega Trip', 'Mega Trip (2)']);
    expect(addedCountsByAlbum.get('alb-key-1')).toBe(ALBUM_MAX_ITEMS);
    expect(addedCountsByAlbum.get('alb-key-2')).toBe(5);
    expect(newAlbumRes.appliedCount).toBe(ALBUM_MAX_ITEMS + 5);

    // Existing album with 19,995 items + 12 new items -> 5 in existing, 7 in "Vacation (2)"
    createdAlbums.length = 0;
    addedCountsByAlbum.clear();
    const existingAlbum: Album = {
      mediaKey: 'existing-alb',
      title: 'Vacation',
      itemCount: ALBUM_MAX_ITEMS - 5,
      isShared: false,
    };
    const existingRes = await executor.execute({
      actionId: 'toExistingAlbum',
      source: 'library',
      items: Array.from({ length: 12 }, (_, i) => makeItem(i)),
      targetAlbum: existingAlbum,
    });

    expect(createdAlbums).toEqual(['Vacation (2)']);
    expect(addedCountsByAlbum.get('existing-alb')).toBe(5);
    expect(addedCountsByAlbum.get('alb-key-1')).toBe(7);
    expect(existingRes.appliedCount).toBe(12);
  });

  it('batches QD9nKf setAlbumItemOrder so 1,000 items take <= 3 RPC calls instead of 1,000', async () => {
    const calls: Array<{ albumKey: string; keys: string[]; insertAfter: string | null }> = [];
    const setAlbumItemOrder = vi.fn(
      async (albumKey: string, keys: string[], insertAfter: string | null = null) => {
        calls.push({ albumKey, keys, insertAfter });
      }
    );

    const api = makeMockApi({ setAlbumItemOrder });
    const executor = new ActionExecutor({ api });

    const keys1000 = Array.from({ length: 1000 }, (_, i) => `alb-item-${i}`);
    const orderResult = await executor.orderAlbumItems('alb-1', keys1000);

    expect(orderResult.stopped).toBe(false);
    expect(orderResult.orderedCount).toBe(1000);
    expect(orderResult.calls).toBeLessThanOrEqual(3);
    expect(setAlbumItemOrder.mock.calls.length).toBeLessThanOrEqual(3);
    expect(calls[0].insertAfter).toBeNull();
    expect(calls[0].keys).toHaveLength(500);
    expect(calls[1].insertAfter).toBe('alb-item-499');
    expect(calls[1].keys).toHaveLength(500);

    // Also verify end-to-end preserveAlbumOrder inside toNewAlbum
    setAlbumItemOrder.mockClear();
    const items1000 = Array.from({ length: 1000 }, (_, i) => makeItem(i));
    await executor.execute({
      actionId: 'toNewAlbum',
      source: 'library',
      items: items1000,
      newTargetAlbumName: 'Sorted 1k',
      preserveAlbumOrder: true,
      settings: { operationSize: 500, maxConcurrentBatchApiReq: 2 },
    });
    expect(setAlbumItemOrder.mock.calls.length).toBeLessThanOrEqual(3);
    expect(setAlbumItemOrder.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('multiplexes copyDescFromOther, appends \\u200B, and skips existing descriptions', async () => {
    const getItemInfoExtBatch = vi.fn(async (mediaKeys: string[]): Promise<ItemInfoExtBatchEntry[]> =>
      mediaKeys.map((mk) => {
        if (mk === 'mk-0') {
          return {
            mediaKey: mk,
            rpcid: 'fDcn4b',
            ok: true,
            data: { mediaKey: mk, descriptionFull: '', other: 'Shot on Pixel', source: [null, null] },
          };
        }
        if (mk === 'mk-1') {
          return {
            mediaKey: mk,
            rpcid: 'fDcn4b',
            ok: true,
            data: { mediaKey: mk, descriptionFull: 'Keep existing', other: 'EXIF note', source: [null, null] },
          };
        }
        if (mk === 'mk-2') {
          return {
            mediaKey: mk,
            rpcid: 'fDcn4b',
            ok: true,
            data: { mediaKey: mk, descriptionFull: undefined, other: '', source: [null, null] },
          };
        }
        return {
          mediaKey: mk,
          rpcid: 'fDcn4b',
          ok: true,
          data: { mediaKey: mk, descriptionFull: '   ', other: 'Canon EOS', source: [null, null] },
        };
      })
    );

    const written: Array<{ dedupKey: string; description: string }> = [];
    const setItemsDescriptionBatch = vi.fn(
      async (entries: Array<{ dedupKey: string; description: string }>): Promise<DescriptionBatchEntry[]> => {
        written.push(...entries);
        return entries.map((e) => ({ dedupKey: e.dedupKey, rpcid: 'AQNOFd', ok: true }));
      }
    );

    const api = makeMockApi({ getItemInfoExtBatch, setItemsDescriptionBatch });
    const executor = new ActionExecutor({
      api,
      settings: { multiplexBatchSize: 20, maxConcurrentBatchApiReq: 1 },
    });

    const items = [makeItem(0), makeItem(1), makeItem(2), makeItem(3)];
    const summary = await executor.execute({
      actionId: 'copyDescFromOther',
      source: 'library',
      items,
    });

    expect(getItemInfoExtBatch).toHaveBeenCalledTimes(1);
    expect(setItemsDescriptionBatch).toHaveBeenCalledTimes(1);
    expect(written).toEqual([
      { dedupKey: 'dk-0', description: 'Shot on Pixel\u200B' },
      { dedupKey: 'dk-3', description: 'Canon EOS\u200B' },
    ]);
    expect(summary.appliedCount).toBe(2);
    expect(summary.failedCount).toBe(0);
    expect(summary.notProcessedCount).toBe(0);
  });

  it('routes removeFromAlbum separately for regular vs shared albums using album-scoped mediaKeys', async () => {
    const removeItemsFromAlbum = vi.fn(async () => undefined);
    const removeItemsFromSharedAlbum = vi.fn(async () => undefined);

    const api = makeMockApi({ removeItemsFromAlbum, removeItemsFromSharedAlbum });
    const executor = new ActionExecutor({ api });

    const items: MediaItem[] = [
      makeItem(0, {
        mediaKey: 'reg-album-mk-0',
        sourceAlbumMediaKey: 'reg-album',
        sourceAlbumIsShared: false,
      }),
      makeItem(1, {
        mediaKey: 'reg-album-mk-1',
        sourceAlbumMediaKey: 'reg-album',
        sourceAlbumIsShared: false,
      }),
      makeItem(2, {
        mediaKey: 'shr-album-mk-2',
        sourceAlbumMediaKey: 'shared-album',
        sourceAlbumIsShared: true,
      }),
      makeItem(3, {
        mediaKey: 'shr-album-mk-3',
        sourceAlbumMediaKey: 'shared-album',
        sourceAlbumIsShared: true,
      }),
    ];

    const summary = await executor.execute({
      actionId: 'removeFromAlbum',
      source: 'albums',
      items,
    });

    expect(removeItemsFromAlbum).toHaveBeenCalledTimes(1);
    expect(removeItemsFromAlbum).toHaveBeenCalledWith([
      'reg-album-mk-0',
      'reg-album-mk-1',
    ]);
    expect(removeItemsFromSharedAlbum).toHaveBeenCalledTimes(1);
    expect(removeItemsFromSharedAlbum).toHaveBeenCalledWith('shared-album', [
      'shr-album-mk-2',
      'shr-album-mk-3',
    ]);
    expect(summary.appliedCount).toBe(4);
    expect(summary.failedCount).toBe(0);
  });

  it('enriches filenames and updates timestamps concurrently in setDateFromFilename', async () => {
    const getBatchMediaInfo = vi.fn(async (keys: string[]): Promise<BulkMediaInfo[]> =>
      keys.map((mk) => ({
        mediaKey: mk,
        fileName: mk === 'mk-0' ? 'IMG_20230515_123045.jpg' : 'no-date-here.jpg',
        timezoneOffset: 3_600_000,
      }))
    );
    const sentUpdates: Array<{ dedupKey: string; timestampSec: number; timezoneSec: number }> = [];
    const setItemsTimestamp = vi.fn(
      async (updates: Array<{ dedupKey: string; timestampSec: number; timezoneSec: number }>) => {
        sentUpdates.push(...updates);
      }
    );

    const api = makeMockApi({ getBatchMediaInfo, setItemsTimestamp });
    const executor = new ActionExecutor({ api });

    const items = [
      makeItem(0), // missing fileName -> enriched -> parsed
      makeItem(1), // missing fileName -> enriched -> unparseable -> skipped
      makeItem(2, { fileName: 'PXL_20240102_081500123.jpg', timezoneOffset: 0 }),
    ];

    const summary = await executor.execute({
      actionId: 'setDateFromFilename',
      source: 'library',
      items,
    });

    expect(getBatchMediaInfo).toHaveBeenCalledWith(['mk-0', 'mk-1']);
    expect(sentUpdates).toHaveLength(2);
    expect(sentUpdates[0]).toEqual({
      dedupKey: 'dk-0',
      timestampSec: Math.floor(Date.UTC(2023, 4, 15, 12, 30, 45) / 1000),
      timezoneSec: 3600,
    });
    expect(sentUpdates[1]).toEqual({
      dedupKey: 'dk-2',
      timestampSec: Math.floor(Date.UTC(2024, 0, 2, 8, 15, 0) / 1000),
      timezoneSec: 0,
    });
    expect(summary.appliedCount).toBe(2);
    expect(summary.failedCount).toBe(0);
  });

  it('supports setGeoData and deleteGeoData via EtUHOe', async () => {
    const setItemGeoData = vi.fn(async () => undefined);
    const deleteItemGeoData = vi.fn(async () => undefined);
    const api = makeMockApi({ setItemGeoData, deleteItemGeoData });
    const executor = new ActionExecutor({ api });

    const geoParams: GeoEditParams = {
      center: [-33.8688, 151.2093],
      visible1: [-33.9, 151.1],
      visible2: [-33.8, 151.3],
      scale: 12,
      gMapsPlaceId: 'ChIJP3Sa8ziYEmsRUKgyFmh9AQM',
    };

    const items = [makeItem(0), makeItem(1)];
    const setRes = await executor.execute({
      actionId: 'setGeoData',
      source: 'library',
      items,
      geoParams,
    });
    expect(setItemGeoData).toHaveBeenCalledWith(
      ['dk-0', 'dk-1'],
      geoParams.center,
      geoParams.visible1,
      geoParams.visible2,
      geoParams.scale,
      geoParams.gMapsPlaceId
    );
    expect(setRes.appliedCount).toBe(2);

    const delRes = await executor.execute({
      actionId: 'deleteGeoData',
      source: 'library',
      items,
    });
    expect(deleteItemGeoData).toHaveBeenCalledWith(['dk-0', 'dk-1']);
    expect(delRes.appliedCount).toBe(2);
  });

  it('canary mode (canaryOnly: true) only applies the first matched item', async () => {
    const moveItemsToTrash = vi.fn(async () => undefined);
    const api = makeMockApi({ moveItemsToTrash });
    const executor = new ActionExecutor({ api });

    const items = Array.from({ length: 50 }, (_, i) => makeItem(i));
    const summary = await executor.execute({
      actionId: 'toTrash',
      source: 'library',
      items,
      canaryOnly: true,
    });

    expect(moveItemsToTrash).toHaveBeenCalledTimes(1);
    expect(moveItemsToTrash).toHaveBeenCalledWith(['dk-0']);
    expect(summary.canary).toBe(true);
    expect(summary.matchedCount).toBe(50);
    expect(summary.appliedCount).toBe(1);
    expect(summary.failedCount).toBe(0);
    expect(summary.notProcessedCount).toBe(0);
  });

  it('persists checkpoints after chunks and skips already-completed keys on resume', async () => {
    const store = new LibraryIndexStore('tester@example.com', { forceMemory: true });
    const sentBatches: string[][] = [];
    let active = true;
    let stopAfterFirstChunk = true;

    const setArchive = vi.fn(async (dedupKeys: string[]) => {
      sentBatches.push([...dedupKeys]);
      // Simulate user stopping right after the first chunk completes in Run 1
      if (stopAfterFirstChunk && sentBatches.length === 1) {
        active = false;
      }
    });

    const api = makeMockApi({ setArchive });
    const executor = new ActionExecutor({
      api,
      store,
      account: 'tester@example.com',
      settings: { operationSize: 2, maxConcurrentBatchApiReq: 1 },
    });

    const items = Array.from({ length: 6 }, (_, i) => makeItem(i));

    // Run 1: completes first chunk [mk-0, mk-1] then stops
    const run1 = await executor.execute({
      actionId: 'toArchive',
      source: 'library',
      items,
      checkpointId: 'cp-archive-1',
      isActive: () => active,
    });

    expect(run1.stopped).toBe(true);
    expect(run1.appliedCount).toBe(2);
    expect(run1.notProcessedCount).toBe(4);
    expect(sentBatches).toEqual([['dk-0', 'dk-1']]);

    const savedCp = await store.getCheckpoint('cp-archive-1');
    expect(savedCp?.completedKeys).toEqual(['mk-0', 'mk-1']);

    // Run 2: resume with same checkpointId — skips mk-0 and mk-1 completely!
    active = true;
    stopAfterFirstChunk = false;
    sentBatches.length = 0;
    const run2 = await executor.execute({
      actionId: 'toArchive',
      source: 'library',
      items,
      checkpointId: 'cp-archive-1',
      isActive: () => active,
    });

    expect(run2.stopped).toBe(false);
    expect(run2.appliedCount).toBe(4);
    expect(run2.failedCount).toBe(0);
    expect(run2.notProcessedCount).toBe(0);
    expect(sentBatches).toEqual([
      ['dk-2', 'dk-3'],
      ['dk-4', 'dk-5'],
    ]);

    const finalCp = await store.getCheckpoint('cp-archive-1');
    expect(finalCp?.completedKeys).toHaveLength(6);
  });

  it('halts immediately on TaskStoppedError and tracks notProcessedKeys cleanly', async () => {
    let callCount = 0;
    const setFavorite = vi.fn(async () => {
      callCount++;
      if (callCount === 2) {
        throw new TaskStoppedError();
      }
    });

    const api = makeMockApi({ setFavorite });
    const executor = new ActionExecutor({
      api,
      settings: { operationSize: 2, maxConcurrentBatchApiReq: 1 },
    });

    const items = Array.from({ length: 6 }, (_, i) => makeItem(i));
    const summary = await executor.execute({
      actionId: 'toFavorite',
      source: 'library',
      items,
    });

    expect(summary.stopped).toBe(true);
    expect(summary.appliedCount).toBe(2);
    expect(summary.failedCount).toBe(0);
    expect(summary.notProcessedKeys).toEqual(['mk-2', 'mk-3', 'mk-4', 'mk-5']);
  });
});

describe('DateRestorerEngine', () => {
  const samplePayload: DateRestorePayload = {
    targetAccount: 'alice@example.com',
    generatedAt: '2026-01-01T00:00:00Z',
    items: [
      ['dk-0', 'mk-0', 'IMG_0001.jpg', 1_700_000_000, 3600],
      ['dk-1', 'mk-1', 'IMG_0002.jpg', 1_700_000_100, -18000],
      ['dk-2', 'mk-2', 'IMG_0003.jpg', 1_700_000_200, 0],
      ['dk-3', 'mk-3', 'IMG_0004.jpg', 1_700_000_300, 7200],
      ['dk-4', 'mk-4', 'IMG_0005.jpg', 1_700_000_400, 3600],
    ],
  };

  it('blocks mismatched targetAccount and validates row schema', () => {
    const api = makeMockApi();
    const restorer = new DateRestorerEngine({ api, account: 'bob@example.com' });

    expect(() => restorer.validatePayload(samplePayload)).toThrow(/Account mismatch/i);
    expect(() =>
      restorer.validatePayload(samplePayload, 'ALICE@EXAMPLE.COM')
    ).not.toThrow();

    // Reject millisecond timestamp mistake
    expect(() =>
      restorer.validatePayload({
        items: [['dk-0', 'mk-0', 'a.jpg', 1_700_000_000_000, 0]],
      })
    ).toThrow(/milliseconds/i);
  });

  it('testOneItem reads before/after getItemInfo and supports timezone sign flip', async () => {
    let currentTs = 1_600_000_000_000;
    let currentTz = 0;

    const getItemInfo = vi.fn(async (mk: string): Promise<ItemInfo> => ({
      mediaKey: mk,
      timestamp: currentTs,
      timezoneOffset: currentTz,
    }));
    const setItemsTimestamp = vi.fn(
      async (reqs: Array<{ dedupKey: string; timestampSec: number; timezoneSec: number }>) => {
        currentTs = reqs[0].timestampSec * 1000;
        currentTz = reqs[0].timezoneSec * 1000;
      }
    );

    const api = makeMockApi({ getItemInfo, setItemsTimestamp });
    const restorer = new DateRestorerEngine({ api, account: 'alice@example.com' });

    const res = await restorer.testOneItem(samplePayload, true);

    expect(getItemInfo).toHaveBeenCalledTimes(2);
    expect(res.before.timestamp).toBe(1_600_000_000_000);
    expect(res.sent).toEqual({
      dedupKey: 'dk-0',
      timestampSec: 1_700_000_000,
      timezoneSec: -3600,
    });
    expect(res.after.timestamp).toBe(1_700_000_000_000);
    expect(res.after.timezoneOffset).toBe(-3_600_000);
  });

  it('supports resumable runRestore with checkpoint cursor and bisection of rejected rows', async () => {
    const store = new LibraryIndexStore('alice@example.com', { forceMemory: true });
    let active = true;
    const appliedDedupKeys: string[] = [];

    const setItemsTimestamp = vi.fn(
      async (reqs: Array<{ dedupKey: string; timestampSec: number; timezoneSec: number }>) => {
        if (reqs.some((r) => r.dedupKey === 'dk-3')) {
          throw new ApiRequestError('Bad timestamp row', {
            rpcid: 'DaSgWe',
            code: 3,
            retryable: false,
          });
        }
        appliedDedupKeys.push(...reqs.map((r) => r.dedupKey));
        // Stop after first batch of 2 succeeds
        if (appliedDedupKeys.length === 2 && reqs.length === 2) {
          active = false;
        }
      }
    );

    const api = makeMockApi({ setItemsTimestamp });
    const restorer = new DateRestorerEngine({
      api,
      store,
      account: 'alice@example.com',
    });

    // Run 1: applies first 2 items, saves cursor=2, stops
    const r1 = await restorer.runRestore(samplePayload, {
      batchSize: 2,
      keepScreenAwake: false,
      isActive: () => active,
    });

    expect(r1.stopped).toBe(true);
    expect(r1.applied).toBe(2);
    expect(r1.skipped).toBe(0);
    expect(r1.cursorIndex).toBe(2);
    expect(await restorer.getSavedCursor(DEFAULT_DATE_RESTORE_CHECKPOINT_ID)).toBe(2);

    // Run 2: resumes from cursor=2, bisects batch [dk-2, dk-3] isolating dk-3, finishes dk-4
    active = true;
    const r2 = await restorer.runRestore(samplePayload, {
      batchSize: 2,
      keepScreenAwake: false,
      isActive: () => active,
    });

    expect(r2.stopped).toBe(false);
    expect(r2.skipped).toBe(2);
    expect(r2.applied).toBe(2); // dk-2 and dk-4
    expect(r2.failed).toBe(1); // dk-3
    expect(r2.cursorIndex).toBe(5);
    expect(appliedDedupKeys).toEqual(['dk-0', 'dk-1', 'dk-2', 'dk-4']);

    await restorer.resetCheckpoint();
    expect(await restorer.getSavedCursor()).toBe(0);
  });
});

describe('ToolboxCore', () => {
  it('previews 100% locally from IndexedDB without network calls when enriched', async () => {
    const store = new LibraryIndexStore('local@example.com', { forceMemory: true });
    await store.putMediaBatch([
      makeItem(0, { size: 20_000_000, spaceTaken: 20_000_000, takesUpSpace: true, enrichedAt: 100 }),
      makeItem(1, { size: 2_000_000, spaceTaken: 0, takesUpSpace: false, enrichedAt: 100 }),
      makeItem(2, { size: 30_000_000, spaceTaken: 30_000_000, takesUpSpace: true, enrichedAt: 100 }),
    ]);

    const getItemsByTakenDate = vi.fn();
    const getBatchMediaInfo = vi.fn();
    const api = makeMockApi({ getItemsByTakenDate, getBatchMediaInfo });

    const core = new ToolboxCore({
      api,
      store,
      account: 'local@example.com',
      settings: { useLocalIndex: true },
    });

    const preview = await core.preview('library', {
      lowerBoundarySize: '10MB',
      space: 'consuming',
      sortBy: 'size-desc',
    });

    expect(preview.fromLocalIndex).toBe(true);
    expect(getItemsByTakenDate).not.toHaveBeenCalled();
    expect(getBatchMediaInfo).not.toHaveBeenCalled();
    expect(preview.totalCount).toBe(2);
    expect(preview.items.map((i) => i.mediaKey)).toEqual(['mk-2', 'mk-0']);
    expect(preview.totalBytes).toBe(50_000_000);
    expect(preview.consumingCount).toBe(2);
    expect(preview.consumingBytes).toBe(50_000_000);
  });

  it('validates inputs before reading or running Trash/Locked prep', async () => {
    const getTrashItems = vi.fn();
    const restoreFromTrash = vi.fn();
    const api = makeMockApi({ getTrashItems, restoreFromTrash });
    const store = new LibraryIndexStore('val@example.com', { forceMemory: true });
    const core = new ToolboxCore({ api, store, account: 'val@example.com' });

    await expect(
      core.execute({
        source: 'trash',
        filter: {},
        actionId: 'toNewAlbum',
        newTargetAlbumName: '   ',
      })
    ).rejects.toThrow(/newTargetAlbumName/i);

    expect(getTrashItems).not.toHaveBeenCalled();
    expect(restoreFromTrash).not.toHaveBeenCalled();
    expect(core.isBusy).toBe(false);
  });

  it('isolates stopped runs so a stopped run NEVER sends writes when a newer run starts', async () => {
    let resolveDeferredRead!: (value: { items: MediaItem[]; lastItemTimestamp: number }) => void;
    const deferredRead = new Promise<{ items: MediaItem[]; lastItemTimestamp: number }>(
      (resolve) => {
        resolveDeferredRead = resolve;
      }
    );

    const getItemsByTakenDate = vi.fn(() => deferredRead);
    const moveItemsToTrash = vi.fn(async () => undefined);
    const setArchive = vi.fn(async () => undefined);

    const api = makeMockApi({
      getItemsByTakenDate,
      moveItemsToTrash,
      setArchive,
    });
    const store = new LibraryIndexStore('iso@example.com', { forceMemory: true });
    const core = new ToolboxCore({
      api,
      store,
      account: 'iso@example.com',
      settings: { useLocalIndex: false, keepScreenAwake: false },
    });

    // Start Run #1 (suspended waiting on getItemsByTakenDate)
    const run1Promise = core.execute({
      source: 'library',
      filter: {},
      actionId: 'toTrash',
    });

    expect(core.isBusy).toBe(true);

    // Stop Run #1 and immediately start Run #2
    core.stop();
    const run2Summary = await core.execute({
      source: 'library',
      filter: {},
      actionId: 'toArchive',
      preloadedItems: [makeItem(99)],
    });

    expect(run2Summary.stopped).toBe(false);
    expect(run2Summary.appliedCount).toBe(1);
    expect(setArchive).toHaveBeenCalledWith(['dk-99'], true);

    // Now unblock Run #1's stale read — Run #1 must unwind with ZERO trash writes!
    resolveDeferredRead({ items: [makeItem(1), makeItem(2)], lastItemTimestamp: 0 });
    const run1Summary = await run1Promise;

    expect(run1Summary.stopped).toBe(true);
    expect(run1Summary.appliedCount).toBe(0);
    expect(moveItemsToTrash).not.toHaveBeenCalled();
    expect(core.isBusy).toBe(false);
  });

  it('reconciles local IndexedDB index after Trash, Archive, and Favorite mutations', async () => {
    const store = new LibraryIndexStore('sync@example.com', { forceMemory: true });
    await store.putMediaBatch([
      makeItem(0, { isArchived: false, isFavorite: false }),
      makeItem(1, { isArchived: false, isFavorite: false }),
      makeItem(2, { isArchived: false, isFavorite: false }),
    ]);

    const api = makeMockApi();
    const core = new ToolboxCore({
      api,
      store,
      account: 'sync@example.com',
      settings: { useLocalIndex: true, keepScreenAwake: false },
    });

    // Archive mk-0
    await core.execute({
      source: 'library',
      filter: {},
      actionId: 'toArchive',
      selectedMediaKeys: new Set(['mk-0']),
    });
    // Favorite mk-1
    await core.execute({
      source: 'library',
      filter: {},
      actionId: 'toFavorite',
      selectedMediaKeys: new Set(['mk-1']),
    });
    // Trash mk-2
    await core.execute({
      source: 'library',
      filter: {},
      actionId: 'toTrash',
      selectedMediaKeys: new Set(['mk-2']),
    });

    const remaining = await store.getAllMedia();
    expect(remaining.map((i) => i.mediaKey).sort()).toEqual(['mk-0', 'mk-1']);
    const mk0 = remaining.find((i) => i.mediaKey === 'mk-0');
    const mk1 = remaining.find((i) => i.mediaKey === 'mk-1');
    expect(mk0?.isArchived).toBe(true);
    expect(mk1?.isFavorite).toBe(true);
  });

  it('exposes window.gptb, window.gptkApi, and window.gptkCore via attachGlobalApi()', () => {
    const mockWin: Record<string, unknown> = {};
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = mockWin;

    try {
      const api = makeMockApi();
      const store = new LibraryIndexStore('win@example.com', { forceMemory: true });
      const core = new ToolboxCore({ api, store, account: 'win@example.com' });
      core.attachGlobalApi();

      expect(mockWin.gptkApi).toBe(api);
      expect(mockWin.gptkCore).toBe(core);
      const gptb = mockWin.gptb as {
        core: ToolboxCore;
        api: PhotosApiClient;
        store: LibraryIndexStore;
        dateRestorer: DateRestorerEngine;
        version: string;
      };
      expect(gptb.core).toBe(core);
      expect(gptb.api).toBe(api);
      expect(gptb.store).toBe(store);
      expect(gptb.dateRestorer).toBe(core.dateRestorer);
      expect(gptb.version).toBe(TOOLBOX_VERSION);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  });
});
