import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DescriptionBatchEntry, PhotosApiClient } from '../src/api/client';
import { ToolboxCore } from '../src/engine/core';
import { LibraryIndexStore } from '../src/storage/idb-index';
import type {
  Album,
  AlbumItemsPage,
  AlbumsPage,
  ItemInfo,
  MediaItem,
  PartnerSharedItemsPage,
  SimilarityCluster,
  StorageQuota,
} from '../src/types';

// ---------------------------------------------------------------------------
// Deterministic Fixtures, IndexedDB Lifecycle & Deferred Controls
// ---------------------------------------------------------------------------

let dbCounter = 0;
const openStores: LibraryIndexStore[] = [];

function uniqueDbName(prefix: string): string {
  dbCounter++;
  return `gptb_istqb_${prefix}_${Date.now()}_${dbCounter}`;
}

async function createIndexedDbStore(account = 'alice@example.com'): Promise<LibraryIndexStore> {
  const store = new LibraryIndexStore(account, { dbName: uniqueDbName('core') });
  await store.init();
  expect(store.backend).toBe('indexeddb');
  openStores.push(store);
  return store;
}

function utcMonthTs(monthsAgo: number, day = 1, hour = 12): number {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, day, hour, 0, 0);
}

const FIXED_BASE_MS = Date.UTC(2024, 6, 15, 12, 0, 0); // 2024-07-15T12:00:00Z

function makeItem(id: string | number, overrides: Partial<MediaItem> = {}): MediaItem {
  const key = String(id);
  return {
    mediaKey: `mk_${key}`,
    dedupKey: `dk_${key}`,
    fileName: `IMG_${key}.jpg`,
    timestamp: FIXED_BASE_MS,
    creationTimestamp: FIXED_BASE_MS + 60_000,
    timezoneOffset: 0,
    resWidth: 4032,
    resHeight: 3024,
    size: 4_000_000,
    spaceTaken: 4_000_000,
    takesUpSpace: true,
    isOriginalQuality: true,
    isOwned: true,
    isArchived: false,
    isFavorite: false,
    isPartialUpload: false,
    geoLocation: { coordinates: [37.7749, -122.4194], name: 'San Francisco' },
    enrichedAt: FIXED_BASE_MS + 120_000,
    ...overrides,
  };
}

function makeAlbum(id: string | number, overrides: Partial<Album> = {}): Album {
  const key = String(id);
  return {
    mediaKey: `alb_${key}`,
    title: `Album ${key}`,
    isShared: false,
    itemCount: 0,
    ...overrides,
  };
}

function createDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface MockApiSpies {
  getStorageQuota: ReturnType<typeof vi.fn<() => Promise<StorageQuota>>>;
  getAlbums: ReturnType<typeof vi.fn<(pageId?: string | null) => Promise<AlbumsPage>>>;
  getAlbumPage: ReturnType<
    typeof vi.fn<
      (albumKey: string, pageId?: string | null, authKey?: string | null) => Promise<AlbumItemsPage>
    >
  >;
  getPartnerSharedMedia: ReturnType<
    typeof vi.fn<
      (actorId: string, gaiaId: string, pageId?: string | null) => Promise<PartnerSharedItemsPage>
    >
  >;
  getItemInfo: ReturnType<typeof vi.fn<(mediaKey: string) => Promise<ItemInfo>>>;
  setItemsTimestamp: ReturnType<
    typeof vi.fn<
      (items: Array<{ dedupKey: string; timestampSec: number; timezoneSec: number }>) => Promise<unknown>
    >
  >;
  setItemsDescriptionBatch: ReturnType<
    typeof vi.fn<
      (entries: Array<{ dedupKey: string; description: string }>) => Promise<DescriptionBatchEntry[]>
    >
  >;
  setItemDescription: ReturnType<
    typeof vi.fn<(dedupKey: string, description: string) => Promise<unknown>>
  >;
  setFavorite: ReturnType<typeof vi.fn<(dedupKeys: string[], action?: boolean) => Promise<unknown>>>;
  addItemsToAlbum: ReturnType<
    typeof vi.fn<(mediaKeys: string[], albumKey?: string | null) => Promise<unknown>>
  >;
  addItemsToSharedAlbum: ReturnType<
    typeof vi.fn<(mediaKeys: string[], albumKey?: string | null) => Promise<unknown>>
  >;
  moveItemsToTrash: ReturnType<typeof vi.fn<(dedupKeys: string[]) => Promise<unknown>>>;
}

function createMockApi(
  overrides: Partial<MockApiSpies> = {}
): { api: PhotosApiClient; spies: MockApiSpies } {
  const spies: MockApiSpies = {
    getStorageQuota: vi.fn(async (): Promise<StorageQuota> => ({
      totalUsed: 10_000_000_000,
      totalAvailable: 15_000_000_000,
      usedByGPhotos: 9_000_000_000,
    })),
    getAlbums: vi.fn(async (): Promise<AlbumsPage> => ({ items: [] })),
    getAlbumPage: vi.fn(async (): Promise<AlbumItemsPage> => ({ items: [] })),
    getPartnerSharedMedia: vi.fn(async (): Promise<PartnerSharedItemsPage> => ({ items: [] })),
    getItemInfo: vi.fn(async (mediaKey: string): Promise<ItemInfo> => ({
      mediaKey,
      timestamp: FIXED_BASE_MS,
      timezoneOffset: 0,
    })),
    setItemsTimestamp: vi.fn(async () => undefined),
    setItemsDescriptionBatch: vi.fn(
      async (entries: Array<{ dedupKey: string; description: string }>): Promise<DescriptionBatchEntry[]> =>
        entries.map((entry) => ({
          dedupKey: entry.dedupKey,
          rpcid: 'AQNOFd',
          ok: true,
        }))
    ),
    setItemDescription: vi.fn(async () => undefined),
    setFavorite: vi.fn(async () => undefined),
    addItemsToAlbum: vi.fn(async () => undefined),
    addItemsToSharedAlbum: vi.fn(async () => undefined),
    moveItemsToTrash: vi.fn(async () => undefined),
    ...overrides,
  };
  return { api: spies as unknown as PhotosApiClient, spies };
}

afterEach(() => {
  while (openStores.length > 0) {
    openStores.pop()?.close();
  }
  vi.restoreAllMocks();
});

// ===========================================================================
// 1. core.getQuotaForecast(true)
// ===========================================================================

describe('ISTQB Integration — 1. core.getQuotaForecast()', () => {
  it('[Use Case] computes 12-month UTC series, projected fill date, dynamic recipes with extraRunwayMonths, and 5-dimension LibraryHealthScore from IndexedDB + quota + albumMembershipProvider', async () => {
    const store = await createIndexedDbStore('forecast@example.com');

    // Seed 6 recent months with accelerating burn so monthlyBurnBytes > 0 and runway is finite:
    // Prior 3 months (monthsAgo 5, 4, 3): 100 MB each; Recent 3 months (monthsAgo 2, 1, 0): 400 MB each
    // Includes space-hogs (>10 MB), large-videos (>50 MB), exact duplicates, partial upload, missing GPS, and shared album media.
    const MB = 1_000_000;
    const items: MediaItem[] = [
      // Prior 3 months (3..5 months ago)
      makeItem('m5', { timestamp: utcMonthTs(5), size: 100 * MB, spaceTaken: 100 * MB }),
      makeItem('m4', { timestamp: utcMonthTs(4), size: 100 * MB, spaceTaken: 100 * MB }),
      makeItem('m3', {
        timestamp: utcMonthTs(3),
        size: 100 * MB,
        spaceTaken: 100 * MB,
        isPartialUpload: true,
        geoLocation: undefined,
      }),
      // Recent 3 months (0..2 months ago)
      makeItem('m2_vid', {
        timestamp: utcMonthTs(2),
        fileName: 'VID_4K_TRIP.mp4',
        duration: 180_000,
        size: 400 * MB,
        spaceTaken: 400 * MB,
      }),
      // Exact duplicate pair in month 1 (200 MB x 2 = 400 MB)
      makeItem('m1_dup_a', {
        timestamp: utcMonthTs(1),
        fileName: 'IMG_EXACT_PAIR.jpg',
        resWidth: 4032,
        resHeight: 3024,
        size: 200 * MB,
        spaceTaken: 200 * MB,
        isOriginalQuality: true,
      }),
      makeItem('m1_dup_b', {
        timestamp: utcMonthTs(1) + 5_000,
        fileName: 'IMG_EXACT_PAIR.jpg',
        resWidth: 4032,
        resHeight: 3024,
        size: 200 * MB,
        spaceTaken: 200 * MB,
        isOriginalQuality: false,
      }),
      // Current month (month 0): shared album non-owned hog (400 MB)
      makeItem('m0_shared', {
        timestamp: utcMonthTs(0),
        fileName: 'SHARED_CONCERT.mp4',
        duration: 90_000,
        size: 400 * MB,
        spaceTaken: 400 * MB,
        isOwned: false,
        geoLocation: undefined,
      }),
    ];

    const albums: Album[] = [
      makeAlbum('shared_1', { title: 'Family Shared', isShared: true, itemCount: 1 }),
      makeAlbum('priv_1', { title: 'Private', isShared: false, itemCount: 1 }),
    ];

    await store.putMediaBatch(items);
    await store.putAlbums(albums);

    const { api, spies } = createMockApi({
      getStorageQuota: vi.fn(async (): Promise<StorageQuota> => ({
        totalUsed: 13_600 * MB, // 13.6 GB used of 15 GB => 1.4 GB remaining (~90.7% used -> critical)
        totalAvailable: 15_000 * MB,
        usedByGPhotos: 13_000 * MB,
      })),
    });

    const membershipProvider = vi.fn(async () => new Map<string, Set<string>>([
      ['alb_shared_1', new Set(['mk_m0_shared', 'mk_m2_vid'])],
    ]));

    const core = new ToolboxCore({
      account: 'forecast@example.com',
      api,
      store,
      albumMembershipProvider: membershipProvider,
    });

    const report = await core.getQuotaForecast(true);

    expect(spies.getStorageQuota).toHaveBeenCalledTimes(1);
    expect(membershipProvider).toHaveBeenCalledTimes(1);

    // 12-month chronological UTC series
    expect(report.monthlySeries).toHaveLength(12);
    for (let i = 1; i < report.monthlySeries.length; i++) {
      expect(report.monthlySeries[i].month > report.monthlySeries[i - 1].month).toBe(true);
    }
    expect(report.monthlySeries[11].bytes).toBe(400 * MB);
    expect(report.monthlySeries[11].videoBytes).toBe(400 * MB);
    expect(report.monthlySeries[10].photoBytes).toBe(400 * MB);

    // Weighted burn rate: 0.6 * 400MB + 0.4 * 100MB = 280MB/mo
    expect(report.monthlyBurnBytes).toBe(280 * MB);
    expect(report.trendDirection).toBe('accelerating');
    expect(report.status).toBe('critical');
    expect(report.daysUntilFull).toBeGreaterThan(0);
    expect(report.projectedFillDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // Dynamic recommended recipes (skips near-duplicates, ranked descending by reclaimableBytes)
    expect(report.recommendations.some((r) => r.recipeId === 'near-duplicates')).toBe(false);
    const spaceHogs = report.recommendations.find((r) => r.recipeId === 'space-hogs');
    const largeVideos = report.recommendations.find((r) => r.recipeId === 'large-videos');
    const exactDups = report.recommendations.find((r) => r.recipeId === 'exact-duplicates');

    expect(spaceHogs?.matchedCount).toBe(7);
    expect(spaceHogs?.reclaimableBytes).toBe(1_500 * MB);
    expect(spaceHogs?.extraRunwayMonths).toBe(Number(((1_500 * MB) / (280 * MB)).toFixed(1)));
    expect(spaceHogs?.priority).toBe('high');

    expect(largeVideos?.matchedCount).toBe(2);
    expect(largeVideos?.reclaimableBytes).toBe(800 * MB);
    expect(largeVideos?.extraRunwayMonths).toBe(Number(((800 * MB) / (280 * MB)).toFixed(1)));

    expect(exactDups?.matchedCount).toBe(1);
    expect(exactDups?.reclaimableBytes).toBe(200 * MB);
    expect(exactDups?.extraRunwayMonths).toBe(Number(((200 * MB) / (280 * MB)).toFixed(1)));

    // 5-dimension LibraryHealthScore
    expect(report.healthScore.dimensions).toHaveLength(5);
    const dimMap = new Map(report.healthScore.dimensions.map((d) => [d.id, d]));
    expect(Array.from(dimMap.keys())).toEqual([
      'quota-runway',
      'duplicate-waste',
      'metadata-gps',
      'upload-integrity',
      'shared-hygiene',
    ]);
    // albumMembershipProvider flagged 800MB of 1500MB (53.3%) in shared albums => shared-hygiene === 0
    expect(dimMap.get('shared-hygiene')?.score).toBe(0);
    expect(dimMap.get('duplicate-waste')?.score).toBeLessThan(20);
    expect(dimMap.get('upload-integrity')?.score).toBeLessThan(20);
    expect(dimMap.get('metadata-gps')?.score).toBeLessThan(20);
    const dimSum = report.healthScore.dimensions.reduce((acc, d) => acc + d.score, 0);
    expect(report.healthScore.totalScore).toBe(dimSum);
    expect(['A', 'B', 'C', 'D', 'F']).toContain(report.healthScore.grade);
  });

  it('[Fault Injection] gracefully degrades to status="no-data" when api.getStorageQuota() rejects, and skips RPC when includeQuota=false', async () => {
    const store = await createIndexedDbStore('quota-fail@example.com');
    await store.putMediaBatch([
      makeItem('q1', { timestamp: utcMonthTs(0), size: 50_000_000, spaceTaken: 50_000_000 }),
    ]);

    const { api, spies } = createMockApi({
      getStorageQuota: vi.fn(async () => {
        throw new Error('EzwWhf HTTP 503 Service Unavailable');
      }),
    });

    const core = new ToolboxCore({ account: 'quota-fail@example.com', api, store });

    const fallbackReport = await core.getQuotaForecast(true);
    expect(spies.getStorageQuota).toHaveBeenCalledTimes(1);
    expect(fallbackReport.status).toBe('no-data');
    expect(fallbackReport.totalAvailableBytes).toBe(0);
    expect(fallbackReport.daysUntilFull).toBeNull();
    expect(fallbackReport.projectedFillDate).toBeNull();
    expect(fallbackReport.monthlySeries).toHaveLength(12);
    expect(fallbackReport.monthlySeries[11].bytes).toBe(50_000_000);
    expect(
      fallbackReport.healthScore.dimensions.find((d) => d.id === 'quota-runway')?.score
    ).toBe(12);

    // Calling with includeQuota = false must not invoke api.getStorageQuota
    spies.getStorageQuota.mockClear();
    const offlineReport = await core.getQuotaForecast(false);
    expect(spies.getStorageQuota).not.toHaveBeenCalled();
    expect(offlineReport.status).toBe('no-data');
  });
});

// ===========================================================================
// 2. core.getMigrationPreflight() & core.exportMigration()
// ===========================================================================

describe('ISTQB Integration — 2. core.getMigrationPreflight() & core.exportMigration()', () => {
  it('[EP / Use Case] exports all 4 formats (immich + immichSyncScript, photoprism-exiftool, portable-json, portable-csv) with albumMembershipProvider', async () => {
    const store = await createIndexedDbStore('migrate@example.com');
    const items: MediaItem[] = [
      makeItem('mig1', {
        fileName: 'IMG_LISBON.jpg',
        timestamp: Date.UTC(2024, 6, 15, 12, 30, 0),
        timezoneOffset: 7_200_000, // +02:00
        descriptionFull: '=HYPERLINK("https://evil.test","Click"), sunset',
        isFavorite: true,
        isArchived: false,
        geoLocation: { coordinates: [38.7117, -9.1303], name: 'Lisbon' },
      }),
      makeItem('mig2', {
        fileName: '-leading-dash-clip.mp4',
        timestamp: Date.UTC(2024, 6, 16, 18, 0, 0),
        timezoneOffset: -18_000_000, // -05:00
        descriptionFull: 'Ocean waves',
        isFavorite: false,
        isArchived: true,
        duration: 12_500,
        geoLocation: { coordinates: [-33.8688, 151.2093], name: 'Sydney' },
      }),
    ];
    const albums: Album[] = [
      makeAlbum('trip', { title: 'Europe 2024', isShared: false, itemCount: 1 }),
      makeAlbum('shared', { title: 'Family Clips', isShared: true, itemCount: 1 }),
    ];
    await store.putMediaBatch(items);
    await store.putAlbums(albums);

    const { api } = createMockApi();
    const core = new ToolboxCore({
      account: 'migrate@example.com',
      api,
      store,
      // Dual-key linkage: mig1 by mediaKey, mig2 by dedupKey
      albumMembershipProvider: async () =>
        new Map<string, Set<string>>([
          ['alb_trip', new Set(['mk_mig1'])],
          ['alb_shared', new Set(['dk_mig2'])],
        ]),
    });

    const exportedAt = '2026-06-15T12:00:00.000Z';

    // Format 1: Immich + companion sync script
    const immichRes = await core.exportMigration({ format: 'immich', exportedAt });
    expect(immichRes.format).toBe('immich');
    expect(immichRes.assetCount).toBe(2);
    expect(immichRes.albumCount).toBe(2);
    expect(immichRes.preflight.withAlbumLinkCount).toBe(2);
    const manifest = JSON.parse(immichRes.content) as {
      schemaVersion: string;
      account: string;
      albums: Array<{ albumName: string; assetFilenames: string[] }>;
      assets: Array<{ mediaKey: string; albums: string[] }>;
    };
    expect(manifest.schemaVersion).toBe('gptb-immich-manifest/1.0');
    expect(manifest.account).toBe('migrate@example.com');
    expect(manifest.assets.find((a) => a.mediaKey === 'mk_mig1')?.albums).toEqual(['Europe 2024']);
    expect(manifest.assets.find((a) => a.mediaKey === 'mk_mig2')?.albums).toEqual(['Family Clips']);
    expect(immichRes.immichSyncScript).toBeDefined();
    expect(immichRes.immichSyncScript).toContain('#!/usr/bin/env node');
    expect(immichRes.immichSyncScript).toContain('IMMICH_URL');
    expect(immichRes.immichSyncScript).toContain('IMMICH_API_KEY');
    expect(immichRes.immichSyncScript).toContain('--dry-run');
    expect(immichRes.immichSyncScript).toContain('Europe 2024');
    expect(immichRes.immichSyncScript).toContain('IMG_LISBON.jpg');

    // Format 2: PhotoPrism / ExifTool JSON sidecars
    const exifRes = await core.exportMigration({ format: 'photoprism-exiftool', exportedAt });
    expect(exifRes.immichSyncScript).toBeUndefined();
    const sidecars = JSON.parse(exifRes.content) as Array<Record<string, unknown>>;
    expect(sidecars).toHaveLength(2);
    expect(sidecars[0]).toMatchObject({
      SourceFile: 'IMG_LISBON.jpg',
      DateTimeOriginal: '2024:07:15 14:30:00',
      OffsetTimeOriginal: '+02:00',
      GPSLatitude: 38.7117,
      GPSLatitudeRef: 'N',
      GPSLongitude: 9.1303,
      GPSLongitudeRef: 'W',
      Keywords: ['Europe 2024'],
      Rating: 5,
    });
    // Leading '-' filename guarded against ExifTool CLI flag injection
    expect(sidecars[1]).toMatchObject({
      SourceFile: './-leading-dash-clip.mp4',
      GPSLatitude: 33.8688,
      GPSLatitudeRef: 'S',
      GPSLongitude: 151.2093,
      GPSLongitudeRef: 'E',
      Keywords: ['Family Clips'],
      'XMP:Label': 'Archived',
    });

    // Format 3: Portable JSON
    const jsonRes = await core.exportMigration({ format: 'portable-json', exportedAt });
    expect(jsonRes.immichSyncScript).toBeUndefined();
    const portable = JSON.parse(jsonRes.content) as { schemaVersion: string; assets: unknown[] };
    expect(portable.schemaVersion).toBe('gptb-portable-json/1.0');
    expect(portable.assets).toHaveLength(2);

    // Format 4: Portable CSV with OWASP formula neutralization
    const csvRes = await core.exportMigration({ format: 'portable-csv', exportedAt });
    expect(csvRes.immichSyncScript).toBeUndefined();
    expect(csvRes.mimeType).toBe('text/csv;charset=utf-8');
    expect(csvRes.content).toContain(`"'=HYPERLINK(""https://evil.test"",""Click""), sunset"`);
    expect(csvRes.content).toContain('Europe 2024');
    expect(csvRes.content).toContain('Family Clips');
  });

  it('[Integration] resolves multi-page album membership via api.getAlbumPage pagination when albumMembershipProvider is not set', async () => {
    const store = await createIndexedDbStore('album-pages@example.com');
    const items = [
      makeItem('p1', { fileName: 'A1.jpg' }),
      makeItem('p2', { fileName: 'A2.jpg' }),
      makeItem('p3', { fileName: 'A3.jpg' }),
      makeItem('p4', { fileName: 'B1.jpg' }),
    ];
    const albums = [
      makeAlbum('a1', { title: 'Paginated Album', isShared: false, itemCount: 3 }),
      makeAlbum('a2', { title: 'Single Page Album', isShared: true, itemCount: 1 }),
    ];
    await store.putMediaBatch(items);
    await store.putAlbums(albums);

    const { api, spies } = createMockApi({
      getAlbumPage: vi.fn(async (albumKey: string, pageId?: string | null): Promise<AlbumItemsPage> => {
        if (albumKey === 'alb_a1' && !pageId) {
          return { items: [items[0], items[1]], nextPageId: 'cursor_page_2' };
        }
        if (albumKey === 'alb_a1' && pageId === 'cursor_page_2') {
          return { items: [items[2]] };
        }
        if (albumKey === 'alb_a2' && !pageId) {
          return { items: [items[3]] };
        }
        return { items: [] };
      }),
    });

    const core = new ToolboxCore({ account: 'album-pages@example.com', api, store });

    const { preflight, albumMembership } = await core.getMigrationPreflight({
      includeAlbumMembership: true,
    });

    expect(spies.getAlbumPage).toHaveBeenCalledTimes(3);
    expect(spies.getAlbumPage).toHaveBeenCalledWith('alb_a1', null, null);
    expect(spies.getAlbumPage).toHaveBeenCalledWith('alb_a1', 'cursor_page_2', null);
    expect(spies.getAlbumPage).toHaveBeenCalledWith('alb_a2', null, null);

    expect(preflight.totalItems).toBe(4);
    expect(preflight.withAlbumLinkCount).toBe(4);
    expect(preflight.warnings).toHaveLength(0);
    expect(albumMembership?.get('alb_a1')?.has('mk_p1')).toBe(true);
    expect(albumMembership?.get('alb_a1')?.has('mk_p3')).toBe(true);
    expect(albumMembership?.get('alb_a2')?.has('mk_p4')).toBe(true);

    // Export using paginated album resolution
    const exported = await core.exportMigration({
      format: 'immich',
      includeAlbumMembership: true,
      exportedAt: '2026-06-15T12:00:00.000Z',
    });
    const manifest = JSON.parse(exported.content) as {
      albums: Array<{ id: string; assetFilenames: string[] }>;
    };
    expect(manifest.albums.find((a) => a.id === 'alb_a1')?.assetFilenames).toEqual([
      'A1.jpg',
      'A2.jpg',
      'A3.jpg',
    ]);
    expect(exported.immichSyncScript).toContain('A3.jpg');
  });

  it('[BVA] generates actionable preflight warnings for empty index, <50% enrichment, missing filenames, and unlinked albums', async () => {
    const store = await createIndexedDbStore('preflight-warn@example.com');
    const { api } = createMockApi();
    const core = new ToolboxCore({ account: 'preflight-warn@example.com', api, store });

    // Empty library
    const emptyRes = await core.getMigrationPreflight();
    expect(emptyRes.preflight.totalItems).toBe(0);
    expect(emptyRes.preflight.warnings.some((w) => w.includes('No media items available'))).toBe(true);

    // Low enrichment (1/3 = 33.3% < 50%), 2 missing filenames, 1 unlinked album
    await store.putMediaBatch([
      makeItem('enr1', { fileName: 'REAL.jpg', size: 1_000_000, enrichedAt: FIXED_BASE_MS }),
      makeItem('raw2', { fileName: undefined, size: undefined, enrichedAt: undefined }),
      makeItem('raw3', { fileName: undefined, size: undefined, enrichedAt: undefined }),
    ]);
    await store.putAlbums([makeAlbum('unlinked', { title: 'Unscanned Album', itemCount: 2 })]);

    const warnRes = await core.getMigrationPreflight({ includeAlbumMembership: false });
    expect(warnRes.preflight.enrichedPercent).toBe(33.3);
    expect(warnRes.preflight.withFileNameCount).toBe(1);
    expect(warnRes.preflight.withAlbumLinkCount).toBe(0);
    expect(warnRes.preflight.warnings).toHaveLength(3);
    expect(warnRes.preflight.warnings[0]).toContain('Only 33.3%');
    expect(warnRes.preflight.warnings[1]).toContain('2 items lack original filenames');
    expect(warnRes.preflight.warnings[2]).toContain('Found 1 album, but 0 items have album links');
  });
});

// ===========================================================================
// 3. core.reconcileTakeout() & core.applyTakeoutReconciliation()
// ===========================================================================

describe('ISTQB Integration — 3. core.reconcileTakeout() & core.applyTakeoutReconciliation()', () => {
  it('[Use Case / State Transition] exiftool -json round-trip: diffs mismatches/matched/ambiguous/unmatched, applies Canary then full batch + description backfill, and updates IndexedDB', async () => {
    const store = await createIndexedDbStore('takeout@example.com');
    const wrongCloudTs = Date.UTC(2025, 0, 1, 0, 0, 0);
    const targetTs1 = Date.UTC(2022, 6, 4, 15, 0, 0); // 2022-07-04 17:00:00+02:00
    const targetTs2 = Date.UTC(2022, 6, 5, 10, 0, 0); // 2022-07-05 10:00:00Z
    const targetTs3 = Date.UTC(2022, 6, 6, 18, 0, 0); // 2022-07-06 18:00:00Z
    const matchedTs = Date.UTC(2023, 3, 10, 8, 0, 0);

    await store.putMediaBatch([
      makeItem('m1', {
        fileName: 'IMG_0001.jpg',
        timestamp: wrongCloudTs,
        timezoneOffset: 0,
        descriptionFull: '',
        geoLocation: undefined,
      }),
      makeItem('m2', {
        fileName: 'IMG_0002.jpg',
        timestamp: wrongCloudTs,
        timezoneOffset: 0,
        descriptionFull: '',
      }),
      makeItem('m3', {
        fileName: 'IMG_0003.jpg',
        timestamp: wrongCloudTs,
        timezoneOffset: 0,
        descriptionFull: 'Existing cloud caption',
      }),
      makeItem('matched', {
        fileName: 'IMG_MATCHED.jpg',
        timestamp: matchedTs + 20_000, // 20s delta < 60s default tolerance => matched
        timezoneOffset: 0,
        descriptionFull: '',
      }),
      // Two ambiguous items with same filename & far-apart timestamps neither matching entry
      makeItem('ambig1', {
        fileName: 'IMG_COLLISION.jpg',
        timestamp: Date.UTC(2019, 0, 1),
        creationTimestamp: Date.UTC(2019, 0, 1),
      }),
      makeItem('ambig2', {
        fileName: 'IMG_COLLISION.jpg',
        timestamp: Date.UTC(2020, 0, 1),
        creationTimestamp: Date.UTC(2020, 0, 1),
      }),
    ]);

    const exiftoolJson = JSON.stringify([
      {
        // Localized -edited filename matches IMG_0001.jpg
        SourceFile: '/takeout/Photos/IMG_0001-edited.jpg',
        DateTimeOriginal: '2022:07:04 17:00:00',
        OffsetTimeOriginal: '+02:00',
        ImageDescription: 'Fireworks over the bay',
        GPSLatitude: 37.8199,
        GPSLatitudeRef: 'N',
        GPSLongitude: 122.4783,
        GPSLongitudeRef: 'W',
      },
      {
        SourceFile: '/takeout/Photos/IMG_0002.jpg',
        DateTimeOriginal: '2022:07:05 10:00:00',
        OffsetTimeOriginal: '+00:00',
        Description: 'Morning coffee on deck',
      },
      {
        SourceFile: '/takeout/Photos/IMG_0003.jpg',
        DateTimeOriginal: '2022:07:06 18:00:00',
        OffsetTimeOriginal: '+00:00',
        Description: 'Should NOT overwrite existing cloud caption',
      },
      {
        SourceFile: '/takeout/Photos/IMG_MATCHED.jpg',
        DateTimeOriginal: '2023:04:10 08:00:00',
        OffsetTimeOriginal: '+00:00',
        Description: 'Backfill caption on already-matched date',
      },
      {
        SourceFile: '/takeout/Photos/IMG_COLLISION.jpg',
        DateTimeOriginal: '2021:05:05 12:00:00',
        OffsetTimeOriginal: '+00:00',
      },
      {
        SourceFile: '/takeout/Photos/IMG_GHOST_404.jpg',
        DateTimeOriginal: '2021:06:06 12:00:00',
        OffsetTimeOriginal: '+00:00',
      },
    ]);

    const { api, spies } = createMockApi();
    const core = new ToolboxCore({ account: 'takeout@example.com', api, store });

    const { report, warnings } = await core.reconcileTakeout(exiftoolJson);
    expect(warnings).toHaveLength(0);
    expect(report.format).toBe('exiftool-json');
    expect(report.totalInputEntries).toBe(6);
    expect(report.mismatches).toHaveLength(3);
    expect(report.matched).toHaveLength(1);
    expect(report.ambiguous).toHaveLength(1);
    expect(report.unmatched).toHaveLength(1);
    expect(report.descriptionBackfillCandidates).toHaveLength(3); // m1, m2, matched
    expect(report.gpsGapCount).toBe(1); // m1 missing GPS

    // Phase A: Canary Mode (updates ONLY 1 date + 1 description via 20x mux batch API)
    const canaryRes = await core.applyTakeoutReconciliation(report, {
      canaryOnly: true,
      alsoBackfillDescriptions: true,
    });
    expect(canaryRes.canary).toBe(true);
    expect(canaryRes.datesApplied).toBe(1);
    expect(canaryRes.datesSkipped).toBe(2);
    expect(canaryRes.descriptionsApplied).toBe(1);
    expect(canaryRes.datesFailed).toBe(0);
    expect(canaryRes.descriptionsFailed).toBe(0);
    expect(canaryRes.stopped).toBe(false);
    expect(core.isBusy).toBe(false);

    expect(spies.getItemInfo).toHaveBeenCalledTimes(2);
    expect(spies.setItemsTimestamp).toHaveBeenCalledTimes(1);
    expect(spies.setItemsTimestamp).toHaveBeenCalledWith([
      { dedupKey: 'dk_m1', timestampSec: Math.round(targetTs1 / 1000), timezoneSec: 7200 },
    ]);
    expect(spies.setItemsDescriptionBatch).toHaveBeenCalledTimes(1);
    expect(spies.setItemsDescriptionBatch).toHaveBeenCalledWith([
      { dedupKey: 'dk_m1', description: 'Fireworks over the bay' },
    ]);

    // Verify IndexedDB updated ONLY m1 after canary
    const afterCanary = new Map((await store.getAllMedia()).map((m) => [m.mediaKey, m]));
    expect(afterCanary.get('mk_m1')?.timestamp).toBe(targetTs1);
    expect(afterCanary.get('mk_m1')?.timezoneOffset).toBe(7_200_000);
    expect(afterCanary.get('mk_m1')?.descriptionFull).toBe('Fireworks over the bay');
    expect(afterCanary.get('mk_m2')?.timestamp).toBe(wrongCloudTs);
    expect(afterCanary.get('mk_m2')?.descriptionFull).toBe('');
    expect(afterCanary.get('mk_m3')?.timestamp).toBe(wrongCloudTs);

    // Phase B: Full batch + description backfill
    spies.setItemsTimestamp.mockClear();
    spies.setItemsDescriptionBatch.mockClear();

    const fullRes = await core.applyTakeoutReconciliation(report, {
      canaryOnly: false,
      alsoBackfillDescriptions: true,
    });
    expect(fullRes.canary).toBe(false);
    expect(fullRes.datesApplied).toBe(3);
    expect(fullRes.datesFailed).toBe(0);
    expect(fullRes.descriptionsApplied).toBe(3);
    expect(fullRes.descriptionsFailed).toBe(0);
    expect(fullRes.stopped).toBe(false);
    expect(core.isBusy).toBe(false);

    // Verify IndexedDB reflects ALL updated cloud timestamps & descriptions
    const afterFull = new Map((await store.getAllMedia()).map((m) => [m.mediaKey, m]));
    expect(afterFull.get('mk_m1')?.timestamp).toBe(targetTs1);
    expect(afterFull.get('mk_m2')?.timestamp).toBe(targetTs2);
    expect(afterFull.get('mk_m2')?.descriptionFull).toBe('Morning coffee on deck');
    expect(afterFull.get('mk_m3')?.timestamp).toBe(targetTs3);
    expect(afterFull.get('mk_m3')?.descriptionFull).toBe('Existing cloud caption');
    expect(afterFull.get('mk_matched')?.descriptionFull).toBe('Backfill caption on already-matched date');
    expect(afterFull.get('mk_ambig1')?.timestamp).toBe(Date.UTC(2019, 0, 1));
    expect(afterFull.get('mk_ambig2')?.timestamp).toBe(Date.UTC(2020, 0, 1));

    // Phase C: Re-reconciling against updated IndexedDB confirms zero remaining mismatches/backfills
    const recheck = await core.reconcileTakeout(exiftoolJson);
    expect(recheck.report.mismatches).toHaveLength(0);
    expect(recheck.report.matched).toHaveLength(4);
    expect(recheck.report.descriptionBackfillCandidates).toHaveLength(0);
    expect(recheck.report.ambiguous).toHaveLength(1);
    expect(recheck.report.unmatched).toHaveLength(1);
  });

  it('[Integration / BVA] parses google-takeout-metadata-fixer CSV (25 items) and executes 20x multiplexed description batching (20 + 5) into IndexedDB', async () => {
    const store = await createIndexedDbStore('fixer-csv@example.com');
    const oldTs = Date.UTC(2025, 0, 1, 0, 0, 0);
    const items: MediaItem[] = [];
    const csvLines = ['fileName,correctedTimestamp,timezoneOffset,description'];

    for (let i = 1; i <= 25; i++) {
      const fileName = `PXL_FIX_${String(i).padStart(2, '0')}.jpg`;
      items.push(
        makeItem(`csv_${i}`, {
          fileName,
          timestamp: oldTs,
          timezoneOffset: 0,
          descriptionFull: '',
        })
      );
      const day = String(i).padStart(2, '0');
      csvLines.push(
        `${fileName},2023-08-${day}T10:00:00Z,+00:00,"Trip ""Day ${i}"", coast"`
      );
    }
    await store.putMediaBatch(items);

    const { api, spies } = createMockApi();
    const core = new ToolboxCore({ account: 'fixer-csv@example.com', api, store });

    const { report } = await core.reconcileTakeout(csvLines.join('\r\n'));
    expect(report.format).toBe('fixer-csv');
    expect(report.mismatches).toHaveLength(25);
    expect(report.descriptionBackfillCandidates).toHaveLength(25);

    const applyRes = await core.applyTakeoutReconciliation(report, {
      alsoBackfillDescriptions: true,
    });
    expect(applyRes.datesApplied).toBe(25);
    expect(applyRes.descriptionsApplied).toBe(25);
    expect(applyRes.stopped).toBe(false);
    expect(core.isBusy).toBe(false);

    // Verify 20x multiplexed description chunks: [20, 5]
    expect(spies.setItemsDescriptionBatch).toHaveBeenCalledTimes(2);
    expect(spies.setItemsDescriptionBatch.mock.calls[0][0]).toHaveLength(20);
    expect(spies.setItemsDescriptionBatch.mock.calls[1][0]).toHaveLength(5);

    // Verify IndexedDB persistence of RFC 4180 unescaped descriptions & timestamps
    const storedMap = new Map((await store.getAllMedia()).map((m) => [m.mediaKey, m]));
    expect(storedMap.get('mk_csv_1')?.timestamp).toBe(Date.UTC(2023, 7, 1, 10, 0, 0));
    expect(storedMap.get('mk_csv_1')?.descriptionFull).toBe('Trip "Day 1", coast');
    expect(storedMap.get('mk_csv_25')?.timestamp).toBe(Date.UTC(2023, 7, 25, 10, 0, 0));
    expect(storedMap.get('mk_csv_25')?.descriptionFull).toBe('Trip "Day 25", coast');
  });

  it('[State Transition] cooperative core.stop() mid-run halts Takeout apply between batches, reconciles completed items, and resets core.isBusy === false', async () => {
    const store = await createIndexedDbStore('stop-takeout@example.com');
    const oldTs = Date.UTC(2025, 0, 1, 0, 0, 0);
    const targetBaseSec = Math.floor(Date.UTC(2021, 5, 1, 12, 0, 0) / 1000);

    // 55 items => DateRestorerEngine splits into 2 batches (50 + 5)
    const items: MediaItem[] = [];
    const csvLines = ['fileName,correctedTimestamp,description'];
    for (let i = 1; i <= 55; i++) {
      const fileName = `STOP_${String(i).padStart(3, '0')}.jpg`;
      items.push(makeItem(`st_${i}`, { fileName, timestamp: oldTs, descriptionFull: '' }));
      csvLines.push(`${fileName},${targetBaseSec + i * 60},Caption ${i}`);
    }
    await store.putMediaBatch(items);

    const { api, spies } = createMockApi();
    const core = new ToolboxCore({ account: 'stop-takeout@example.com', api, store });
    spies.setItemsTimestamp.mockImplementation(async () => {
      expect(core.isBusy).toBe(true);
      // Cooperatively stop mid-run during batch 1 of 2
      core.stop();
    });
    const { report } = await core.reconcileTakeout(csvLines.join('\n'));
    expect(report.mismatches).toHaveLength(55);

    const res = await core.applyTakeoutReconciliation(report, {
      alsoBackfillDescriptions: true,
    });

    expect(res.stopped).toBe(true);
    expect(res.datesApplied).toBe(50);
    expect(res.descriptionsApplied).toBe(0);
    expect(spies.setItemsTimestamp).toHaveBeenCalledTimes(1); // Batch 2 (5 items) never sent
    expect(spies.setItemsDescriptionBatch).not.toHaveBeenCalled();
    expect(core.isBusy).toBe(false);

    const storedMap = new Map((await store.getAllMedia()).map((m) => [m.mediaKey, m]));
    expect(storedMap.get('mk_st_1')?.timestamp).toBe((targetBaseSec + 60) * 1000);
    expect(storedMap.get('mk_st_50')?.timestamp).toBe((targetBaseSec + 50 * 60) * 1000);
    // Unprocessed batch 2 items remain untouched
    expect(storedMap.get('mk_st_51')?.timestamp).toBe(oldTs);
    expect(storedMap.get('mk_st_55')?.timestamp).toBe(oldTs);
  });
});

// ===========================================================================
// 4. core.planDuplicateMerge() & core.executeDuplicateMerge()
// ===========================================================================

describe('ISTQB Integration — 4. core.planDuplicateMerge() & core.executeDuplicateMerge()', () => {
  it('[Safety Invariant] detects exact duplicates from IndexedDB and enforces NON-LOSSY invariant when Cluster 1 album write fails while Cluster 2 succeeds', async () => {
    const store = await createIndexedDbStore('merge-safe@example.com');

    // Cluster 1 (8 MB reclaimable => deterministically ranked #1)
    const c1Win = makeItem('c1_win', {
      fileName: 'IMG_DUP_C1.jpg',
      size: 8_000_000,
      spaceTaken: 8_000_000,
      isOriginalQuality: true,
      timestamp: FIXED_BASE_MS,
      descriptionFull: '',
    });
    const c1Lose = makeItem('c1_lose', {
      fileName: 'IMG_DUP_C1.jpg',
      size: 8_000_000,
      spaceTaken: 8_000_000,
      isOriginalQuality: false,
      timestamp: FIXED_BASE_MS + 10_000,
      descriptionFull: 'Cluster 1 precious caption',
    });

    // Cluster 2 (4 MB reclaimable => deterministically ranked #2)
    const c2Win = makeItem('c2_win', {
      fileName: 'IMG_DUP_C2.jpg',
      size: 4_000_000,
      spaceTaken: 4_000_000,
      isOriginalQuality: true,
      timestamp: FIXED_BASE_MS + 60_000,
      descriptionFull: '',
    });
    const c2Lose = makeItem('c2_lose', {
      fileName: 'IMG_DUP_C2.jpg',
      size: 4_000_000,
      spaceTaken: 4_000_000,
      isOriginalQuality: false,
      timestamp: FIXED_BASE_MS + 70_000,
      descriptionFull: 'Cluster 2 beach memory',
    });

    const uniqueItem = makeItem('unique', {
      fileName: 'IMG_UNIQUE.jpg',
      size: 2_500_000,
      spaceTaken: 2_500_000,
    });

    await store.putMediaBatch([c1Win, c1Lose, c2Win, c2Lose, uniqueItem]);
    await store.putAlbums([
      makeAlbum('shared', { title: 'Shared Family', isShared: true }),
      makeAlbum('priv', { title: 'Private Trip', isShared: false }),
    ]);

    const { api, spies } = createMockApi({
      // Inject fault ONLY on Cluster 1's shared album link write
      addItemsToSharedAlbum: vi.fn(async () => {
        throw new Error('500 Shared album write rejected');
      }),
    });

    const core = new ToolboxCore({
      account: 'merge-safe@example.com',
      api,
      store,
      albumMembershipProvider: async () =>
        new Map<string, Set<string>>([
          ['alb_shared', new Set(['mk_c1_lose'])],
          ['alb_priv', new Set(['mk_c2_lose'])],
        ]),
    });

    // Auto-detect exact duplicates directly from IndexedDB
    const plan = await core.planDuplicateMerge(undefined, { includeAlbumMembership: true });
    expect(plan.totalClusters).toBe(2);
    expect(plan.totalLosers).toBe(2);
    expect(plan.descriptionsToMerge).toBe(2);
    expect(plan.albumLinksToAdd).toBe(2);
    expect(plan.clusters[0].winner.mediaKey).toBe('mk_c1_win');
    expect(plan.clusters[1].winner.mediaKey).toBe('mk_c2_win');

    const result = await core.executeDuplicateMerge(plan, { trashLosers: true });
    expect(result.processedClusters).toBe(2);
    expect(result.failedClusters).toBe(1);
    expect(result.trashedLosers).toBe(1);
    expect(result.sparedLosers).toBe(1);
    expect(core.isBusy).toBe(false);

    // Cluster 1 loser SPARED; Cluster 2 loser TRASHED
    expect(result.outcomes[0].metadataOk).toBe(false);
    expect(result.outcomes[0].sparedLoserKeys).toEqual(['mk_c1_lose']);
    expect(result.outcomes[0].trashedLoserKeys).toEqual([]);

    expect(result.outcomes[1].metadataOk).toBe(true);
    expect(result.outcomes[1].trashedLoserKeys).toEqual(['mk_c2_lose']);
    expect(result.outcomes[1].sparedLoserKeys).toEqual([]);

    // moveItemsToTrash NEVER receives Cluster 1's loser dedupKey
    expect(spies.moveItemsToTrash).toHaveBeenCalledTimes(1);
    expect(spies.moveItemsToTrash).toHaveBeenCalledWith(['dk_c2_lose']);

    // Verify IndexedDB state reflects the strict non-lossy invariant
    const remaining = new Map((await store.getAllMedia()).map((m) => [m.mediaKey, m]));
    expect(remaining.has('mk_c1_win')).toBe(true);
    expect(remaining.has('mk_c1_lose')).toBe(true); // SPARED in IndexedDB!
    expect(remaining.has('mk_c2_win')).toBe(true);
    expect(remaining.get('mk_c2_win')?.descriptionFull).toBe('Cluster 2 beach memory');
    expect(remaining.has('mk_c2_lose')).toBe(false); // REMOVED from IndexedDB!
    expect(remaining.has('mk_unique')).toBe(true);
  });

  it('[Use Case] unions loser description (concat-unique) + favorite promotion + private & shared album links onto winner and persists into IndexedDB', async () => {
    const store = await createIndexedDbStore('merge-union@example.com');
    const winner = makeItem('u_win', {
      fileName: 'IMG_UNION.jpg',
      size: 6_000_000,
      resWidth: 4032,
      resHeight: 3024,
      isFavorite: false,
      descriptionFull: 'Original winner note',
    });
    const loser = makeItem('u_lose', {
      fileName: 'IMG_UNION_COPY.jpg',
      size: 3_000_000,
      resWidth: 2048,
      resHeight: 1536,
      isFavorite: true,
      descriptionFull: 'Extra context from duplicate',
    });
    await store.putMediaBatch([winner, loser]);
    await store.putAlbums([
      makeAlbum('p', { title: 'Work', isShared: false }),
      makeAlbum('s', { title: 'Shared Team', isShared: true }),
    ]);

    const { api, spies } = createMockApi();
    const core = new ToolboxCore({
      account: 'merge-union@example.com',
      api,
      store,
      albumMembershipProvider: async () =>
        new Map<string, Set<string>>([
          ['alb_p', new Set(['mk_u_lose'])],
          ['alb_s', new Set(['dk_u_lose'])],
        ]),
    });

    const cluster: SimilarityCluster = {
      clusterId: 1,
      best: winner,
      duplicates: [loser],
      all: [winner, loser],
      reclaimableBytes: 3_000_000,
    };

    const plan = await core.planDuplicateMerge([cluster], {
      mergeStrategy: 'concat-unique',
      promoteFavorite: true,
      unionAlbums: true,
      includeAlbumMembership: true,
    });
    expect(plan.descriptionsToMerge).toBe(1);
    expect(plan.favoritesToPromote).toBe(1);
    expect(plan.albumLinksToAdd).toBe(2);

    const res = await core.executeDuplicateMerge(plan, { trashLosers: true });
    expect(res.failedClusters).toBe(0);
    expect(res.descriptionsUpdated).toBe(1);
    expect(res.favoritesPromoted).toBe(1);
    expect(res.albumLinksAdded).toBe(2);
    expect(res.trashedLosers).toBe(1);

    expect(spies.setItemsDescriptionBatch).toHaveBeenCalledWith([
      {
        dedupKey: 'dk_u_win',
        description: 'Original winner note\nExtra context from duplicate',
      },
    ]);
    expect(spies.setFavorite).toHaveBeenCalledWith(['dk_u_win'], true);
    expect(spies.addItemsToAlbum).toHaveBeenCalledWith(['mk_u_win'], 'alb_p');
    expect(spies.addItemsToSharedAlbum).toHaveBeenCalledWith(['mk_u_win'], 'alb_s');
    expect(spies.moveItemsToTrash).toHaveBeenCalledWith(['dk_u_lose']);

    const stored = new Map((await store.getAllMedia()).map((m) => [m.mediaKey, m]));
    expect(stored.has('mk_u_lose')).toBe(false);
    expect(stored.get('mk_u_win')?.isFavorite).toBe(true);
    expect(stored.get('mk_u_win')?.descriptionFull).toBe(
      'Original winner note\nExtra context from duplicate'
    );
  });

  it('[State Transition] Canary mode processes only Cluster 1, and core.stop() cooperatively cancels mid-merge with zero trashed losers', async () => {
    const store = await createIndexedDbStore('merge-canary-stop@example.com');
    const items = [
      makeItem('k1_w', { fileName: 'K1.jpg', size: 9_000_000, isOriginalQuality: true, descriptionFull: '' }),
      makeItem('k1_l', { fileName: 'K1.jpg', size: 9_000_000, isOriginalQuality: false, descriptionFull: 'K1 note' }),
      makeItem('k2_w', { fileName: 'K2.jpg', size: 5_000_000, isOriginalQuality: true, descriptionFull: '' }),
      makeItem('k2_l', { fileName: 'K2.jpg', size: 5_000_000, isOriginalQuality: false, descriptionFull: 'K2 note' }),
    ];
    await store.putMediaBatch(items);

    const { api, spies } = createMockApi();
    const core = new ToolboxCore({ account: 'merge-canary-stop@example.com', api, store });
    const plan = await core.planDuplicateMerge();
    expect(plan.totalClusters).toBe(2);

    // Part A: Canary mode executes ONLY Cluster 1
    const canaryRes = await core.executeDuplicateMerge(plan, {
      canaryOnly: true,
      trashLosers: true,
    });
    expect(canaryRes.canary).toBe(true);
    expect(canaryRes.processedClusters).toBe(1);
    expect(canaryRes.trashedLosers).toBe(1);
    expect(spies.moveItemsToTrash).toHaveBeenCalledWith(['dk_k1_l']);
    expect(core.isBusy).toBe(false);

    const afterCanary = new Map((await store.getAllMedia()).map((m) => [m.mediaKey, m]));
    expect(afterCanary.has('mk_k1_l')).toBe(false);
    expect(afterCanary.has('mk_k2_l')).toBe(true); // Cluster 2 untouched

    // Part B: Cooperative core.stop() on fresh 2-cluster store spares all losers
    const store2 = await createIndexedDbStore('merge-stop@example.com');
    await store2.putMediaBatch(items);

    const { api: api2, spies: spies2 } = createMockApi();
    const core2 = new ToolboxCore({ account: 'merge-stop@example.com', api: api2, store: store2 });
    spies2.setItemsDescriptionBatch.mockImplementation(
      async (entries: Array<{ dedupKey: string; description: string }>): Promise<DescriptionBatchEntry[]> => {
        expect(core2.isBusy).toBe(true);
        core2.stop();
        return entries.map((e) => ({ dedupKey: e.dedupKey, rpcid: 'AQNOFd', ok: true }));
      }
    );
    const plan2 = await core2.planDuplicateMerge();
    const stopRes = await core2.executeDuplicateMerge(plan2, { trashLosers: true });

    expect(stopRes.stopped).toBe(true);
    expect(stopRes.processedClusters).toBe(1);
    expect(stopRes.trashedLosers).toBe(0);
    expect(stopRes.sparedLosers).toBe(1);
    expect(spies2.moveItemsToTrash).not.toHaveBeenCalled();
    expect(core2.isBusy).toBe(false);

    // All 4 items (both losers) preserved in IndexedDB
    expect(await store2.getAllMedia()).toHaveLength(4);
  });
});

// ===========================================================================
// 5. core.auditSharedQuota()
// ===========================================================================

describe('ISTQB Integration — 5. core.auditSharedQuota()', () => {
  it('[Integration / Use Case] paginates shared-only albums & partner-shared media, deduplicates cross-source overlap, and ranks albums descending', async () => {
    const store = await createIndexedDbStore('shared-audit@example.com');
    const MB = 1_000_000;

    // 6 items testing every overlap permutation:
    const overlapBothAlbums = makeItem('ov_alb', {
      size: 100 * MB,
      spaceTaken: 100 * MB,
      takesUpSpace: true,
      isOriginalQuality: true,
      isOwned: true,
    });
    const nonOwnedInBig = makeItem('non_own', {
      size: 50 * MB,
      spaceTaken: 50 * MB,
      takesUpSpace: true,
      isOriginalQuality: true,
      isOwned: false,
    });
    const partnerAndSmallAlbum = makeItem('p_and_alb', {
      size: 40 * MB,
      spaceTaken: 40 * MB,
      takesUpSpace: true,
      isOriginalQuality: true,
      isOwned: true,
    });
    const partnerOnly = makeItem('p_only', {
      size: 30 * MB,
      spaceTaken: 30 * MB,
      takesUpSpace: true,
      isOriginalQuality: false,
      isOwned: true,
    });
    const nonConsumingShared = makeItem('free_shared', {
      size: 200 * MB,
      spaceTaken: 0,
      takesUpSpace: false,
      isOriginalQuality: false,
      isOwned: false,
    });
    const privateOwned = makeItem('priv_own', {
      size: 80 * MB,
      spaceTaken: 80 * MB,
      takesUpSpace: true,
      isOriginalQuality: true,
      isOwned: true,
    });

    await store.putMediaBatch([
      overlapBothAlbums,
      nonOwnedInBig,
      partnerAndSmallAlbum,
      partnerOnly,
      nonConsumingShared,
      privateOwned,
    ]);
    await store.putAlbums([
      makeAlbum('shared_small', { title: 'Weekend Shared', isShared: true, itemCount: 2 }),
      makeAlbum('shared_big', { title: 'Family 4K Shared', isShared: true, itemCount: 3 }),
      makeAlbum('private_vault', { title: 'Private Vault', isShared: false, itemCount: 1 }),
    ]);

    const { api, spies } = createMockApi({
      getAlbumPage: vi.fn(async (albumKey: string, pageId?: string | null): Promise<AlbumItemsPage> => {
        if (albumKey === 'alb_shared_big' && !pageId) {
          return { items: [overlapBothAlbums, nonOwnedInBig], nextPageId: 'big_p2' };
        }
        if (albumKey === 'alb_shared_big' && pageId === 'big_p2') {
          return { items: [nonConsumingShared] };
        }
        if (albumKey === 'alb_shared_small' && !pageId) {
          return { items: [overlapBothAlbums, partnerAndSmallAlbum] };
        }
        return { items: [] };
      }),
      getPartnerSharedMedia: vi.fn(
        async (_actorId: string, _gaiaId: string, pageId?: string | null): Promise<PartnerSharedItemsPage> => {
          if (!pageId) {
            return {
              items: [{ ...partnerAndSmallAlbum, isLivePhoto: false }],
              nextPageId: 'partner_p2',
            };
          }
          return { items: [{ ...partnerOnly, isLivePhoto: false }] };
        }
      ),
    });

    const core = new ToolboxCore({ account: 'shared-audit@example.com', api, store });
    const report = await core.auditSharedQuota({
      includeAlbumMembership: true,
      partnerActorId: 'actor_42',
      gaiaId: 'gaia_99',
    });

    // Only shared albums queried (alb_private_vault skipped by sharedOnly: true)
    const queriedAlbumKeys = spies.getAlbumPage.mock.calls.map((c) => c[0]);
    expect(queriedAlbumKeys).not.toContain('alb_private_vault');
    expect(spies.getAlbumPage).toHaveBeenCalledWith('alb_shared_big', null, null);
    expect(spies.getAlbumPage).toHaveBeenCalledWith('alb_shared_big', 'big_p2', null);
    expect(spies.getAlbumPage).toHaveBeenCalledWith('alb_shared_small', null, null);

    // Multi-page partner pagination verified
    expect(spies.getPartnerSharedMedia).toHaveBeenCalledTimes(2);
    expect(spies.getPartnerSharedMedia).toHaveBeenNthCalledWith(1, 'actor_42', 'gaia_99', null);
    expect(spies.getPartnerSharedMedia).toHaveBeenNthCalledWith(2, 'actor_42', 'gaia_99', 'partner_p2');

    // Per-album ranking descending by consumingBytes (150 MB > 140 MB); private excluded
    expect(report.albums.map((a) => a.albumKey)).toEqual(['alb_shared_big', 'alb_shared_small']);
    expect(report.albums[0].consumingBytes).toBe(150 * MB);
    expect(report.albums[1].consumingBytes).toBe(140 * MB);

    // Strict cross-album & cross-source deduplication:
    // Total library consuming = 100 + 50 + 40 + 30 + 80 = 300 MB
    // Shared album unique consuming = ov_alb(100) + non_own(50) + p_and_alb(40) = 190 MB (NOT 290 MB!)
    // Partner shared consuming = p_and_alb(40) + p_only(30) = 70 MB
    // Invisible hogs union = ov_alb(100) + non_own(50) + p_and_alb(40) + p_only(30) = 220 MB (4 items)
    // Original-quality hog bytes = 100 + 50 + 40 = 190 MB -> 60% Storage Saver reclaim = 114 MB
    expect(report.totalLibraryConsumingBytes).toBe(300 * MB);
    expect(report.sharedAlbumConsumingCount).toBe(3);
    expect(report.sharedAlbumConsumingBytes).toBe(190 * MB);
    expect(report.nonOwnedConsumingCount).toBe(1);
    expect(report.nonOwnedConsumingBytes).toBe(50 * MB);
    expect(report.partnerSharedConsumingCount).toBe(2);
    expect(report.partnerSharedConsumingBytes).toBe(70 * MB);
    expect(report.invisibleHogItems.map((i) => i.mediaKey)).toEqual([
      'mk_ov_alb',
      'mk_non_own',
      'mk_p_and_alb',
      'mk_p_only',
    ]);
    expect(report.estimatedStorageSaverReclaimBytes).toBe(Math.round(190 * MB * 0.6));
    expect(report.percentOfQuotaInShared).toBe(Number(((220 / 300) * 100).toFixed(1)));
  });

  it('[Fault Injection] gracefully falls back when api.getPartnerSharedMedia() throws without aborting shared-album audit', async () => {
    const store = await createIndexedDbStore('partner-fail@example.com');
    const sharedItem = makeItem('sh1', {
      size: 60_000_000,
      spaceTaken: 60_000_000,
      takesUpSpace: true,
      isOwned: false,
    });
    await store.putMediaBatch([sharedItem]);
    await store.putAlbums([makeAlbum('sh_alb', { title: 'Shared Only', isShared: true })]);

    const { api, spies } = createMockApi({
      getAlbumPage: vi.fn(async (): Promise<AlbumItemsPage> => ({ items: [sharedItem] })),
      getPartnerSharedMedia: vi.fn(async () => {
        throw new Error('Partner sharing disabled on account');
      }),
    });

    const core = new ToolboxCore({ account: 'partner-fail@example.com', api, store });
    const report = await core.auditSharedQuota({
      includeAlbumMembership: true,
      partnerActorId: 'actor_err',
      gaiaId: 'gaia_err',
    });

    expect(spies.getPartnerSharedMedia).toHaveBeenCalledTimes(1);
    expect(report.partnerSharedConsumingCount).toBe(0);
    expect(report.partnerSharedConsumingBytes).toBe(0);
    expect(report.sharedAlbumConsumingCount).toBe(1);
    expect(report.sharedAlbumConsumingBytes).toBe(60_000_000);
    expect(report.nonOwnedConsumingBytes).toBe(60_000_000);
    expect(report.invisibleHogItems).toHaveLength(1);
  });
});

// ===========================================================================
// 6. Concurrency State-Transition Guard
// ===========================================================================

describe('ISTQB State Transition — 6. Concurrency Run-Isolation Guard', () => {
  it('[State Transition] prevents simultaneous mutating Pro jobs (applyTakeoutReconciliation <-> executeDuplicateMerge) in both orders and releases lock cleanly', async () => {
    const store = await createIndexedDbStore('concurrency@example.com');
    const oldTs = Date.UTC(2025, 0, 1);

    await store.putMediaBatch([
      makeItem('c_win', {
        fileName: 'IMG_RACE.jpg',
        timestamp: oldTs,
        size: 5_000_000,
        isOriginalQuality: true,
        descriptionFull: '',
      }),
      makeItem('c_lose', {
        fileName: 'IMG_RACE.jpg',
        timestamp: oldTs + 5_000,
        size: 5_000_000,
        isOriginalQuality: false,
        descriptionFull: 'Duplicate caption',
      }),
    ]);

    const tsGate = createDeferred<void>();
    const descGate = createDeferred<void>();
    let holdTs = true;
    let holdDesc = false;

    const { api } = createMockApi({
      setItemsTimestamp: vi.fn(async () => {
        if (holdTs) await tsGate.promise;
      }),
      setItemsDescriptionBatch: vi.fn(
        async (entries: Array<{ dedupKey: string; description: string }>): Promise<DescriptionBatchEntry[]> => {
          if (holdDesc) await descGate.promise;
          return entries.map((e) => ({ dedupKey: e.dedupKey, rpcid: 'AQNOFd', ok: true }));
        }
      ),
    });

    const core = new ToolboxCore({ account: 'concurrency@example.com', api, store });
    const { report } = await core.reconcileTakeout(
      JSON.stringify([{ mediaKey: 'mk_c_win', timestamp: Date.UTC(2022, 1, 1) }])
    );
    const plan = await core.planDuplicateMerge();

    // Direction 1: applyTakeoutReconciliation in flight -> blocks executeDuplicateMerge
    const takeoutPromise = core.applyTakeoutReconciliation(report);
    await Promise.resolve();
    expect(core.isBusy).toBe(true);

    await expect(core.executeDuplicateMerge(plan)).rejects.toThrow(
      /Another task is already running/
    );
    expect(core.isBusy).toBe(true);

    tsGate.resolve();
    const takeoutRes = await takeoutPromise;
    expect(takeoutRes.datesApplied).toBe(1);
    expect(core.isBusy).toBe(false);

    // Direction 2: executeDuplicateMerge in flight -> blocks applyTakeoutReconciliation
    holdTs = false;
    holdDesc = true;
    const mergePromise = core.executeDuplicateMerge(plan, { trashLosers: false });
    await Promise.resolve();
    expect(core.isBusy).toBe(true);

    await expect(core.applyTakeoutReconciliation(report)).rejects.toThrow(
      /Another task is already running/
    );
    expect(core.isBusy).toBe(true);

    descGate.resolve();
    const mergeRes = await mergePromise;
    expect(mergeRes.processedClusters).toBe(1);
    expect(core.isBusy).toBe(false);

    // Subsequent job succeeds after clean lock release
    holdDesc = false;
    const followUp = await core.executeDuplicateMerge(plan, { trashLosers: false });
    expect(followUp.processedClusters).toBe(1);
    expect(core.isBusy).toBe(false);
  });

  it('[Fault Injection] releases run-isolation lock cleanly on error in both applyTakeoutReconciliation and executeDuplicateMerge', async () => {
    const store = await createIndexedDbStore('lock-release@example.com');
    await store.putMediaBatch([
      makeItem('e_win', {
        fileName: 'IMG_ERR.jpg',
        timestamp: Date.UTC(2025, 0, 1),
        size: 5_000_000,
        isOriginalQuality: true,
        descriptionFull: '',
      }),
      makeItem('e_lose', {
        fileName: 'IMG_ERR.jpg',
        timestamp: Date.UTC(2025, 0, 1) + 5_000,
        size: 5_000_000,
        isOriginalQuality: false,
        descriptionFull: 'Caption to trigger store write',
      }),
    ]);

    const { api, spies } = createMockApi();
    const core = new ToolboxCore({ account: 'alice@example.com', api, store });

    // Error Case A: Account mismatch throws inside applyTakeoutReconciliation
    const { report } = await core.reconcileTakeout(
      JSON.stringify({
        account: 'different-account@example.com',
        items: [{ mediaKey: 'mk_e_win', timestamp: Date.UTC(2022, 0, 1) }],
      })
    );
    await expect(core.applyTakeoutReconciliation(report)).rejects.toThrow(/Account mismatch/);
    expect(core.isBusy).toBe(false);
    expect(spies.setItemsTimestamp).not.toHaveBeenCalled();

    // Error Case B: IndexedDB persistence throws inside executeDuplicateMerge
    const plan = await core.planDuplicateMerge();
    const putSpy = vi
      .spyOn(store, 'putMediaBatch')
      .mockRejectedValueOnce(new Error('IDB QuotaExceededError'));

    await expect(core.executeDuplicateMerge(plan, { trashLosers: false })).rejects.toThrow(
      /QuotaExceededError/
    );
    expect(core.isBusy).toBe(false);
    putSpy.mockRestore();

    // Recovery check: lock was released so a new mutating job immediately succeeds
    const recovery = await core.executeDuplicateMerge(plan, { trashLosers: false });
    expect(recovery.processedClusters).toBe(1);
    expect(recovery.descriptionsUpdated).toBe(1);
    expect(core.isBusy).toBe(false);
  });
});
