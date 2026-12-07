import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError, TaskStoppedError } from '../src/api/batchexecute';
import type { DescriptionBatchEntry, PhotosApiClient } from '../src/api/client';
import { DateRestorerEngine } from '../src/engine/date-restorer';
import {
  buildImmichAlbumSyncScript,
  buildImmichManifest,
  buildMigrationPreflight,
  buildPhotoPrismExifToolSidecars,
  exportMigrationBundle,
} from '../src/engine/migration-bridge';
import {
  applyTakeoutReconciliation,
  parseTakeoutInput,
  reconcileTakeoutAgainstCloud,
} from '../src/engine/takeout-reconciler';
import { LibraryIndexStore } from '../src/storage/idb-index';
import type {
  Album,
  ItemInfo,
  MediaItem,
  MigrationFormat,
  TakeoutEntry,
} from '../src/types';

// ---------------------------------------------------------------------------
// Test Fixtures & Mock Builders
// ---------------------------------------------------------------------------

const FIXED_EXPORTED_AT = '2026-06-15T12:00:00.000Z';
const BASE_TS_MS = Date.UTC(2024, 6, 15, 12, 30, 0); // 2024-07-15T12:30:00Z (1721046600s)
const BASE_CREATION_MS = Date.UTC(2024, 6, 15, 13, 0, 0);

function makeItem(index: number, overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    mediaKey: `mk-${index}`,
    dedupKey: `dk-${index}`,
    fileName: `IMG_${String(index).padStart(4, '0')}.jpg`,
    timestamp: BASE_TS_MS + index * 60_000,
    creationTimestamp: BASE_CREATION_MS + index * 60_000,
    timezoneOffset: 7_200_000, // +02:00 in Google Photos ms format
    resWidth: 4032,
    resHeight: 3024,
    size: 3_500_000,
    isOriginalQuality: true,
    takesUpSpace: true,
    isFavorite: false,
    isArchived: false,
    enrichedAt: Date.UTC(2026, 5, 1),
    ...overrides,
  };
}

function makeAlbum(index: number, overrides: Partial<Album> = {}): Album {
  return {
    mediaKey: `alb-${index}`,
    title: `Album ${index}`,
    isShared: false,
    itemCount: 1,
    ...overrides,
  };
}

function makeMockApi(overrides: Partial<Record<keyof PhotosApiClient, unknown>> = {}): PhotosApiClient {
  return {
    getItemInfo: vi.fn(async (mediaKey: string): Promise<ItemInfo> => ({
      mediaKey,
      timestamp: BASE_TS_MS,
      timezoneOffset: 0,
    })),
    setItemsTimestamp: vi.fn(async () => undefined),
    setItemsDescriptionBatch: vi.fn(
      async (entries: Array<{ dedupKey: string; description: string }>): Promise<DescriptionBatchEntry[]> =>
        entries.map((e) => ({
          dedupKey: e.dedupKey,
          rpcid: 'AQNOFd',
          ok: true,
        }))
    ),
    ...overrides,
  } as unknown as PhotosApiClient;
}

// ===========================================================================
// ISTQB TEST SUITE: PILLAR 1 (MIGRATION BRIDGE) & PILLAR 2 (TAKEOUT RECONCILER)
// ===========================================================================

describe('ISTQB Pillar 1: Migration Bridge — Equivalence Partitioning (EP)', () => {
  const albums: Album[] = [
    makeAlbum(1, { title: 'Summer Trip 2024', isShared: false }),
    makeAlbum(2, { title: 'Family Shared', isShared: true }),
  ];

  const items: MediaItem[] = [
    makeItem(1, {
      fileName: 'IMG_20240715_143000.jpg',
      timestamp: BASE_TS_MS,
      creationTimestamp: BASE_CREATION_MS,
      timezoneOffset: 7_200_000, // +02:00
      descriptionFull: 'Sunset over Lisbon, "Alfama" district',
      isFavorite: true,
      isArchived: false,
      geoLocation: { coordinates: [38.7117, -9.1303], name: 'Lisbon, Portugal' },
      duration: undefined,
    }),
    makeItem(2, {
      fileName: 'VID_20240716.mp4',
      timestamp: BASE_TS_MS + 86_400_000,
      creationTimestamp: BASE_CREATION_MS + 86_400_000,
      timezoneOffset: -18_000_000, // -05:00
      descriptionShort: 'Short caption only',
      isFavorite: false,
      isArchived: true,
      geoLocation: { coordinates: [-33.8688, 151.2093], name: 'Sydney' },
      duration: 14_500,
    }),
  ];

  // Album 1 linked by mediaKey, Album 2 linked by dedupKey (dual-key linkage)
  const membership = new Map<string, Set<string>>([
    ['alb-1', new Set(['mk-1', 'dk-2'])],
    ['alb-2', new Set(['dk-1'])],
  ]);

  it('[EP] exports valid deterministic Immich manifest (schemaVersion, dual-key albums, all fields)', () => {
    const res1 = exportMigrationBundle(items, albums, {
      format: 'immich',
      account: 'alice@example.com',
      albumMembership: membership,
      exportedAt: FIXED_EXPORTED_AT,
    });
    const res2 = exportMigrationBundle(items, albums, {
      format: 'immich',
      account: 'alice@example.com',
      albumMembership: membership,
      exportedAt: FIXED_EXPORTED_AT,
    });

    expect(res1.format).toBe('immich');
    expect(res1.mimeType).toBe('application/json;charset=utf-8');
    expect(res1.fileName).toBe('google-photos-immich-manifest-20260615-120000.json');
    expect(res1.assetCount).toBe(2);
    expect(res1.albumCount).toBe(2);
    // Strict determinism
    expect(res1.content).toBe(res2.content);

    const parsed = JSON.parse(res1.content);
    expect(parsed.schemaVersion).toBe('gptb-immich-manifest/1.0');
    expect(parsed.generator).toBe('Google Photos Toolbox');
    expect(parsed.exportedAt).toBe(FIXED_EXPORTED_AT);
    expect(parsed.account).toBe('alice@example.com');
    expect(parsed.stats.enrichedPercent).toBe(100);
    expect(parsed.stats.withAlbumLinkCount).toBe(2);
    expect(parsed.stats.warnings).toEqual([]);

    expect(parsed.albums[0]).toEqual({
      id: 'alb-1',
      albumName: 'Summer Trip 2024',
      isShared: false,
      itemCount: 2,
      assetMediaKeys: ['mk-1', 'mk-2'],
      assetFilenames: ['IMG_20240715_143000.jpg', 'VID_20240716.mp4'],
    });
    expect(parsed.albums[1].assetMediaKeys).toEqual(['mk-1']);

    // Asset 1: linked to both albums, sorted alphabetically
    expect(parsed.assets[0]).toMatchObject({
      mediaKey: 'mk-1',
      dedupKey: 'dk-1',
      fileName: 'IMG_20240715_143000.jpg',
      originalTakenAt: '2024-07-15T12:30:00.000Z',
      timezoneOffsetSec: 7200,
      description: 'Sunset over Lisbon, "Alfama" district',
      isFavorite: true,
      isArchived: false,
      latitude: 38.7117,
      longitude: -9.1303,
      locationName: 'Lisbon, Portugal',
      albums: ['Family Shared', 'Summer Trip 2024'],
    });
    expect(parsed.assets[1]).toMatchObject({
      timezoneOffsetSec: -18000,
      durationMs: 14_500,
      isArchived: true,
      latitude: -33.8688,
      longitude: 151.2093,
      albums: ['Summer Trip 2024'],
    });
  });

  it('[EP] exports PhotoPrism ExifTool sidecar JSON with EXIF formatting, GPS refs, Rating, and XMP Label', () => {
    const res = exportMigrationBundle(items, albums, {
      format: 'photoprism-exiftool',
      albumMembership: membership,
      exportedAt: FIXED_EXPORTED_AT,
    });

    expect(res.format).toBe('photoprism-exiftool');
    expect(res.fileName).toBe('google-photos-exiftool-sidecars-20260615-120000.json');

    const sidecars = JSON.parse(res.content);
    expect(sidecars).toHaveLength(2);

    // Item 1: +02:00 shifts 12:30:00Z -> local wall-clock 14:30:00
    expect(sidecars[0]).toEqual({
      SourceFile: 'IMG_20240715_143000.jpg',
      DateTimeOriginal: '2024:07:15 14:30:00',
      CreateDate: '2024:07:15 15:00:00',
      OffsetTimeOriginal: '+02:00',
      Description: 'Sunset over Lisbon, "Alfama" district',
      ImageDescription: 'Sunset over Lisbon, "Alfama" district',
      'XMP-dc:Description': 'Sunset over Lisbon, "Alfama" district',
      GPSLatitude: 38.7117,
      GPSLatitudeRef: 'N',
      GPSLongitude: 9.1303,
      GPSLongitudeRef: 'W',
      Keywords: ['Family Shared', 'Summer Trip 2024'],
      Rating: 5,
    });

    // Item 2: -05:00 shifts 12:30:00Z -> 07:30:00, Southern/Eastern hemisphere, Archived
    expect(sidecars[1]).toMatchObject({
      SourceFile: 'VID_20240716.mp4',
      DateTimeOriginal: '2024:07:16 07:30:00',
      OffsetTimeOriginal: '-05:00',
      GPSLatitude: 33.8688,
      GPSLatitudeRef: 'S',
      GPSLongitude: 151.2093,
      GPSLongitudeRef: 'E',
      Keywords: ['Summer Trip 2024'],
      'XMP:Label': 'Archived',
    });
    expect(sidecars[1].Rating).toBeUndefined();
  });

  it('[EP] exports portable-json and portable-csv with RFC 4180 quoting', () => {
    const jsonRes = exportMigrationBundle(items, albums, {
      format: 'portable-json',
      account: 'alice@example.com',
      albumMembership: membership,
      exportedAt: FIXED_EXPORTED_AT,
    });
    expect(jsonRes.format).toBe('portable-json');
    expect(jsonRes.mimeType).toBe('application/json;charset=utf-8');
    const portable = JSON.parse(jsonRes.content);
    expect(portable.schemaVersion).toBe('gptb-portable-json/1.0');
    expect(portable.assets).toHaveLength(2);

    const csvRes = exportMigrationBundle(items, albums, {
      format: 'portable-csv',
      account: 'alice@example.com',
      albumMembership: membership,
      exportedAt: FIXED_EXPORTED_AT,
    });
    expect(csvRes.format).toBe('portable-csv');
    expect(csvRes.mimeType).toBe('text/csv;charset=utf-8');
    expect(csvRes.fileName).toBe('google-photos-portable-20260615-120000.csv');

    const lines = csvRes.content.split('\r\n');
    expect(lines).toHaveLength(3); // header + 2 items
    expect(lines[0]).toContain('fileName,originalTakenAt');
    // RFC 4180 doubled quotes around "Alfama"
    expect(lines[1]).toContain('"Sunset over Lisbon, ""Alfama"" district"');
    // Negative numeric latitude/longitude and timezone remain unprefixed numbers
    expect(lines[2]).toContain(',-18000,');
    expect(lines[2]).toContain(',-33.8688,151.2093,');
  });

  it('[EP] rejects unsupported export format cleanly', () => {
    expect(() =>
      exportMigrationBundle(items, albums, {
        format: 'unsupported-format' as MigrationFormat,
      })
    ).toThrow(/Unsupported migration export format/i);
  });

  it('[EP] buildImmichAlbumSyncScript generates valid zero-dep Node 22+ .mjs using env vars & --dry-run', () => {
    const manifest = buildImmichManifest(items, albums, {
      account: 'alice@example.com',
      albumMembership: membership,
      exportedAt: FIXED_EXPORTED_AT,
    });
    const script = buildImmichAlbumSyncScript(manifest);

    // Never hardcodes credentials; reads from process.env
    expect(script).toContain('process.env.IMMICH_URL');
    expect(script).toContain('process.env.IMMICH_API_KEY');
    expect(script).toContain('--dry-run');
    expect(script).toContain('/api/search/metadata');
    expect(script).toContain('/api/albums');
    expect(script).toContain('Summer Trip 2024');
    expect(script).toContain('IMG_20240715_143000.jpg');
    expect(script).not.toMatch(/require\(/);

    // Strip shebang and verify script parses as syntactically valid JavaScript
    const bodyWithoutShebang = script.replace(/^#!.*\n/, '');
    expect(() => new Function(bodyWithoutShebang)).not.toThrow();
  });
});

describe('ISTQB Pillar 1: Migration Bridge — Boundary Value Analysis (BVA)', () => {
  it('[BVA] handles 0 items (enrichedPercent === 0, empty manifest/sidecars, actionable warning)', () => {
    const preflight = buildMigrationPreflight([], []);
    expect(preflight).toEqual({
      totalItems: 0,
      enrichedCount: 0,
      enrichedPercent: 0,
      withFileNameCount: 0,
      withDescriptionCount: 0,
      withGpsCount: 0,
      withAlbumLinkCount: 0,
      albumCount: 0,
      warnings: ['No media items available to export. Sync your library first.'],
    });

    const csv = exportMigrationBundle([], [], {
      format: 'portable-csv',
      exportedAt: FIXED_EXPORTED_AT,
    });
    expect(csv.assetCount).toBe(0);
    expect(csv.content.split('\r\n')).toHaveLength(1); // header only
  });

  it('[BVA] handles 1 item and enrichment warning threshold (<50% warns, >=50% passes)', () => {
    const bareItem = makeItem(1, {
      fileName: undefined,
      size: undefined,
      enrichedAt: undefined,
    });
    const enrichedItem = makeItem(2);

    // 0 of 1 enriched = 0% -> warns EWgK9e + missing filename
    const pSingleBare = buildMigrationPreflight([bareItem], [makeAlbum(1)]);
    expect(pSingleBare.totalItems).toBe(1);
    expect(pSingleBare.enrichedPercent).toBe(0);
    expect(pSingleBare.warnings.some((w) => w.includes('EWgK9e'))).toBe(true);
    expect(pSingleBare.warnings.some((w) => w.includes('album'))).toBe(true);

    // 1 of 3 enriched = 33.3% (< 50%) -> warns EWgK9e
    const pBelow50 = buildMigrationPreflight([enrichedItem, bareItem, bareItem], []);
    expect(pBelow50.enrichedPercent).toBe(33.3);
    expect(pBelow50.warnings.some((w) => w.includes('EWgK9e'))).toBe(true);

    // 1 of 2 enriched = 50.0% (boundary >= 50%) -> NO EWgK9e warning
    const pAt50 = buildMigrationPreflight([enrichedItem, bareItem], []);
    expect(pAt50.enrichedPercent).toBe(50);
    expect(pAt50.warnings.some((w) => w.includes('EWgK9e'))).toBe(false);
  });

  it('[BVA] handles negative, zero, NaN, Infinity, and overflow timestamps without RangeError', () => {
    const edgeItems: MediaItem[] = [
      makeItem(1, { timestamp: 0, creationTimestamp: 0 }),
      makeItem(2, { timestamp: -1, creationTimestamp: -86_400_000 }),
      makeItem(3, { timestamp: Number.NaN, creationTimestamp: Number.POSITIVE_INFINITY }),
      makeItem(4, { timestamp: 1e20, creationTimestamp: -1e20 }),
      makeItem(5, { timestamp: 1, creationTimestamp: 1 }), // 1ms after epoch = valid lower boundary
    ];

    const manifest = buildImmichManifest(edgeItems, [], { exportedAt: FIXED_EXPORTED_AT });
    for (let i = 0; i < 4; i++) {
      expect(manifest.assets[i].timestampMs).toBeNull();
      expect(manifest.assets[i].originalTakenAt).toBeNull();
      expect(manifest.assets[i].creationTime).toBeNull();
    }
    expect(manifest.assets[4].timestampMs).toBe(1);
    expect(manifest.assets[4].originalTakenAt).toBe('1970-01-01T00:00:00.001Z');

    const sidecars = buildPhotoPrismExifToolSidecars(edgeItems, []);
    for (let i = 0; i < 4; i++) {
      expect(sidecars[i].DateTimeOriginal).toBeUndefined();
      expect(sidecars[i].CreateDate).toBeUndefined();
      expect(sidecars[i].OffsetTimeOriginal).toBeUndefined();
    }
    expect(sidecars[4].DateTimeOriginal).toBe('1970:01:01 02:00:00');
  });

  it('[BVA] deterministic filename fallback <mediaKey>.bin, control-char stripping, and leading "-" ExifTool guard', () => {
    const riskyItems: MediaItem[] = [
      makeItem(1, { mediaKey: 'mk-noname', fileName: undefined }),
      makeItem(2, { mediaKey: 'mk-ws', fileName: '   ' }),
      makeItem(3, {
        fileName: '-stay_open\x00\x07.jpg',
        descriptionFull: 'Line 1\nLine 2\x00\x08\x0b\x0c\x1f clean',
      }),
      makeItem(4, { fileName: '--config=evil.jpg' }),
    ];

    const manifest = buildImmichManifest(riskyItems, [], { exportedAt: FIXED_EXPORTED_AT });
    expect(manifest.assets[0].fileName).toBe('mk-noname.bin');
    expect(manifest.assets[1].fileName).toBe('mk-ws.bin');
    expect(manifest.assets[2].fileName).toBe('-stay_open.jpg');
    expect(manifest.assets[2].description).toBe('Line 1\nLine 2 clean');

    const sidecars = buildPhotoPrismExifToolSidecars(riskyItems, []);
    expect(sidecars[0].SourceFile).toBe('mk-noname.bin');
    expect(sidecars[2].SourceFile).toBe('./-stay_open.jpg');
    expect(sidecars[2].Description).toBe('Line 1\nLine 2 clean');
    expect(sidecars[3].SourceFile).toBe('./--config=evil.jpg');
  });

  it('[BVA] CSV formula injection guard prefixes =, +, -, @, \\t, \\r on untrusted text fields only', () => {
    const formulas: MediaItem[] = [
      makeItem(1, {
        fileName: '=CMD|\' /C calc\'!A0.jpg',
        descriptionFull: '+1+1',
        geoLocation: { coordinates: [-90, -180], name: '@SUM(A1:A9)' },
        timezoneOffset: -18_000_000,
      }),
      makeItem(2, {
        fileName: '-1+2.jpg',
        descriptionFull: '\t=HYPERLINK("http://evil")',
        geoLocation: { coordinates: [90, 180], name: '\r=2+2' },
      }),
    ];
    const albums = [makeAlbum(1, { title: '=EVIL_ALBUM()' })];
    const membership = new Map<string, Set<string>>([['alb-1', new Set(['mk-1'])]]);

    const res = exportMigrationBundle(formulas, albums, {
      format: 'portable-csv',
      albumMembership: membership,
      exportedAt: FIXED_EXPORTED_AT,
    });

    // Every formula trigger in untrusted text fields must be prefixed with `'`
    expect(res.content).toContain("'=CMD|' /C calc'!A0.jpg");
    expect(res.content).toContain("'+1+1");
    expect(res.content).toContain("'@SUM(A1:A9)");
    expect(res.content).toContain("'=EVIL_ALBUM()");
    expect(res.content).toContain("'-1+2.jpg");
    expect(res.content).toContain("\t=HYPERLINK");
    expect(res.content).toContain("'\t=HYPERLINK");
    expect(res.content).toContain("\"'\\r=2+2\"".replace('\\r', '\r'));

    // Numeric boundary coordinates (-90, -180) and negative tz (-18000) stay numeric (no `'`)
    expect(res.content).toContain(',-18000,');
    expect(res.content).toContain(',-90,-180,');
    expect(res.content).toContain(',90,180,');
  });
});

// ===========================================================================
// ISTQB PILLAR 2: TAKEOUT RECONCILER — EQUIVALENCE PARTITIONING (EP)
// ===========================================================================

describe('ISTQB Pillar 2: Takeout Reconciler — Equivalence Partitioning (EP) Input Formats', () => {
  it('[EP] Format 1: parses exiftool-json (all date tags, OffsetTimeOriginal, GPS refs/DMS, PersonInImage)', () => {
    const raw = JSON.stringify([
      {
        SourceFile: '/photos/2023/IMG_0001.jpg',
        DateTimeOriginal: '2023:05:15 14:30:00',
        OffsetTimeOriginal: '+02:00',
        ImageDescription: 'Paris cafe',
        GPSLatitude: 48.8566,
        GPSLatitudeRef: 'N',
        GPSLongitude: 2.3522,
        GPSLongitudeRef: 'E',
        PersonInImage: ['Alice', 'Bob'],
      },
      {
        SourceFile: 'clips/VID_0002.mp4',
        DateTimeOriginal: '0000:00:00 00:00:00',
        MediaCreateDate: '2023:06:01 09:00:00-05:00',
        'XMP-dc:Description': 'Beach clip',
        GPSLatitude: "33 deg 52' 7.68\" S",
        GPSLongitude: "151 deg 12' 33.48\" E",
        'XMP:PersonInImage': 'Charlie',
      },
    ]);

    const parsed = parseTakeoutInput(raw);
    expect(parsed.format).toBe('exiftool-json');
    expect(parsed.warnings).toEqual([]);
    expect(parsed.entries).toHaveLength(2);

    expect(parsed.entries[0]).toEqual({
      fileName: 'IMG_0001.jpg',
      sourcePath: '/photos/2023/IMG_0001.jpg',
      timestampMs: Date.UTC(2023, 4, 15, 12, 30, 0),
      timezoneOffsetSec: 7200,
      description: 'Paris cafe',
      latitude: 48.8566,
      longitude: 2.3522,
      people: ['Alice', 'Bob'],
      sourceFormat: 'exiftool-json',
    });

    expect(parsed.entries[1].fileName).toBe('VID_0002.mp4');
    expect(parsed.entries[1].timestampMs).toBe(Date.UTC(2023, 5, 1, 14, 0, 0));
    expect(parsed.entries[1].timezoneOffsetSec).toBe(-18000);
    expect(parsed.entries[1].description).toBe('Beach clip');
    expect(parsed.entries[1].latitude).toBeCloseTo(-33.8688, 3);
    expect(parsed.entries[1].longitude).toBeCloseTo(151.2093, 3);
    expect(parsed.entries[1].people).toEqual(['Charlie']);
  });

  it('[EP] Format 2: parses takeout-sidecars (single object, array, wrapper, geoDataExif (0,0) fallback to geoData)', () => {
    const singleSidecar = JSON.stringify({
      title: 'IMG_1000.jpg',
      description: 'Mountain hike',
      photoTakenTime: { timestamp: '1700000000' },
      geoDataExif: { latitude: 0.0, longitude: 0.0 },
      geoData: { latitude: 46.5197, longitude: 6.6323 },
      people: [{ name: 'Dana' }],
    });

    const pSingle = parseTakeoutInput(singleSidecar);
    expect(pSingle.format).toBe('takeout-sidecars');
    expect(pSingle.entries).toHaveLength(1);
    expect(pSingle.entries[0]).toMatchObject({
      fileName: 'IMG_1000.jpg',
      timestampMs: 1_700_000_000_000,
      description: 'Mountain hike',
      latitude: 46.5197,
      longitude: 6.6323,
      people: ['Dana'],
      sourceFormat: 'takeout-sidecars',
    });

    // Wrapped { sidecars: [...] } with fallback to creationTime and (0,0) sentinel omitted
    const wrapped = JSON.stringify({
      sidecars: [
        {
          title: 'Takeout/2023/IMG_1001.jpg',
          creationTime: { timestamp: '1700001000' },
          geoDataExif: { latitude: 0, longitude: 0 },
          geoData: { latitude: 0, longitude: 0 },
        },
      ],
    });
    const pWrapped = parseTakeoutInput(wrapped);
    expect(pWrapped.format).toBe('takeout-sidecars');
    expect(pWrapped.entries[0].fileName).toBe('IMG_1001.jpg');
    expect(pWrapped.entries[0].timestampMs).toBe(1_700_001_000_000);
    expect(pWrapped.entries[0].latitude).toBeUndefined();
    expect(pWrapped.entries[0].longitude).toBeUndefined();
  });

  it('[EP] Format 3: parses fixer-json ({ account, items|results|files }) with flexible fields', () => {
    const raw = JSON.stringify({
      account: 'user@example.com',
      results: [
        {
          path: 'C:\\Photos\\IMG_2000.jpg',
          correctedTimestamp: '2024-01-10T10:00:00+03:00',
          description: 'Winter morning',
          latitude: 59.3293,
          longitude: 18.0686,
        },
        {
          filename: 'IMG_2001.jpg',
          dateTaken: 1_705_000_000,
          timezoneSec: -14400,
        },
      ],
    });

    const parsed = parseTakeoutInput(raw);
    expect(parsed.format).toBe('fixer-json');
    expect(parsed.account).toBe('user@example.com');
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]).toMatchObject({
      fileName: 'IMG_2000.jpg',
      sourcePath: 'C:\\Photos\\IMG_2000.jpg',
      timestampMs: Date.UTC(2024, 0, 10, 7, 0, 0),
      timezoneOffsetSec: 10800,
      description: 'Winter morning',
      latitude: 59.3293,
      longitude: 18.0686,
    });
    expect(parsed.entries[1]).toMatchObject({
      fileName: 'IMG_2001.jpg',
      timestampMs: 1_705_000_000_000,
      timezoneOffsetSec: -14400,
    });
  });

  it('[EP] Format 4: parses date-restorer-tuples ({ targetAccount, items: [[...]] })', () => {
    const raw = JSON.stringify({
      targetAccount: 'alice@example.com',
      items: [
        ['dk-1', 'mk-1', 'IMG_0001.jpg', 1_700_000_000, 3600, 'exif'],
        ['dk-2', 'mk-2', 'IMG_0002.jpg', 1_700_000_500, -18000],
      ],
    });

    const parsed = parseTakeoutInput(raw);
    expect(parsed.format).toBe('date-restorer-tuples');
    expect(parsed.account).toBe('alice@example.com');
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]).toEqual({
      fileName: 'IMG_0001.jpg',
      mediaKey: 'mk-1',
      dedupKey: 'dk-1',
      timestampMs: 1_700_000_000_000,
      timezoneOffsetSec: 3600,
      sourceFormat: 'date-restorer-tuples',
    });
  });

  it('[EP] Format 5: parses fixer-csv (RFC 4180 quotes, embedded commas/newlines, BOM, flexible headers)', () => {
    const rawCsv = [
      '\uFEFFsource_file,corrected_date,tz_sec,description,lat,lon',
      '"Takeout/IMG_3000.jpg","2024-03-15 18:00:00",7200,"Hello, ""world""\nLine two",35.6762,139.6503',
      'IMG_3001.png,1710500000,-18000,Plain note,0,0',
    ].join('\r\n');

    const parsed = parseTakeoutInput(rawCsv);
    expect(parsed.format).toBe('fixer-csv');
    expect(parsed.warnings).toEqual([]);
    expect(parsed.entries).toHaveLength(2);

    expect(parsed.entries[0]).toEqual({
      fileName: 'IMG_3000.jpg',
      sourcePath: 'Takeout/IMG_3000.jpg',
      timestampMs: Date.UTC(2024, 2, 15, 16, 0, 0),
      timezoneOffsetSec: 7200,
      description: 'Hello, "world"\nLine two',
      latitude: 35.6762,
      longitude: 139.6503,
      sourceFormat: 'fixer-csv',
    });
    // Row 2 has (0,0) GPS sentinel -> omitted
    expect(parsed.entries[1].latitude).toBeUndefined();
    expect(parsed.entries[1].longitude).toBeUndefined();
  });

  it('[EP] throws clear descriptive Error on empty, corrupt, or unrecognized inputs', () => {
    const badInputs = [
      '',
      '   \n\t  ',
      '{broken json',
      '[]',
      '{}',
      '[{"unrelated": 123}]',
      '{"items": [{"unrelated": 123}]}',
      'not valid json and not valid csv',
      'colA,colB\n1,2',
    ];
    for (const input of badInputs) {
      expect(() => parseTakeoutInput(input)).toThrow(Error);
    }
  });
});

// ===========================================================================
// ISTQB PILLAR 2: BOUNDARY VALUE ANALYSIS (BVA) & DECISION TABLE TESTING
// ===========================================================================

describe('ISTQB Pillar 2: Takeout Reconciler — BVA & Decision Table Testing', () => {
  it('[BVA] timestamp tolerance boundary: 59s matched vs 60s mismatch vs 61s mismatch (both signs)', () => {
    const cloud = [
      makeItem(1, { fileName: 't59_pos.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
      makeItem(2, { fileName: 't60_pos.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
      makeItem(3, { fileName: 't61_pos.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
      makeItem(4, { fileName: 't59_neg.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
      makeItem(5, { fileName: 't60_neg.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
      makeItem(6, { fileName: 't61_neg.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
    ];

    const entries: TakeoutEntry[] = [
      { fileName: 't59_pos.jpg', timestampMs: BASE_TS_MS + 59_000, sourceFormat: 'fixer-json' },
      { fileName: 't60_pos.jpg', timestampMs: BASE_TS_MS + 60_000, sourceFormat: 'fixer-json' },
      { fileName: 't61_pos.jpg', timestampMs: BASE_TS_MS + 61_000, sourceFormat: 'fixer-json' },
      { fileName: 't59_neg.jpg', timestampMs: BASE_TS_MS - 59_000, sourceFormat: 'fixer-json' },
      { fileName: 't60_neg.jpg', timestampMs: BASE_TS_MS - 60_000, sourceFormat: 'fixer-json' },
      { fileName: 't61_neg.jpg', timestampMs: BASE_TS_MS - 61_000, sourceFormat: 'fixer-json' },
    ];

    const report = reconcileTakeoutAgainstCloud(entries, cloud, 'fixer-json'); // default toleranceSec=60
    expect(report.matched.map((d) => d.entry.fileName)).toEqual(['t59_pos.jpg', 't59_neg.jpg']);
    expect(report.mismatches.map((d) => d.entry.fileName)).toEqual([
      't60_pos.jpg',
      't61_pos.jpg',
      't60_neg.jpg',
      't61_neg.jpg',
    ]);
    expect(report.mismatches.map((d) => d.deltaSec)).toEqual([60, 61, -60, -61]);
    expect(report.dateRestorePayload.items).toHaveLength(4);
  });

  it('[BVA] GPS boundaries: (0,0) sentinel ignored vs valid (±90, ±180) and out-of-range rejected', () => {
    const raw = JSON.stringify([
      { title: 'sentinel.jpg', photoTakenTime: { timestamp: '1700000000' }, geoData: { latitude: 0, longitude: 0 } },
      { title: 'north_pole_max.jpg', photoTakenTime: { timestamp: '1700000000' }, geoData: { latitude: 90, longitude: 180 } },
      { title: 'south_pole_min.jpg', photoTakenTime: { timestamp: '1700000000' }, geoData: { latitude: -90, longitude: -180 } },
      { title: 'equator_east.jpg', photoTakenTime: { timestamp: '1700000000' }, geoData: { latitude: 0, longitude: 180 } },
      { title: 'invalid_lat.jpg', photoTakenTime: { timestamp: '1700000000' }, geoData: { latitude: 90.001, longitude: 0 } },
      { title: 'invalid_lng.jpg', photoTakenTime: { timestamp: '1700000000' }, geoData: { latitude: 0, longitude: -180.001 } },
    ]);

    const parsed = parseTakeoutInput(raw);
    expect(parsed.entries[0].latitude).toBeUndefined();
    expect(parsed.entries[1]).toMatchObject({ latitude: 90, longitude: 180 });
    expect(parsed.entries[2]).toMatchObject({ latitude: -90, longitude: -180 });
    expect(parsed.entries[3]).toMatchObject({ latitude: 0, longitude: 180 });
    expect(parsed.entries[4].latitude).toBeUndefined();
    expect(parsed.entries[5].longitude).toBeUndefined();
  });

  it('[BVA] localized -edited suffix fallback preserves exact (1)/(2) duplicate indices', () => {
    const cloud = [
      makeItem(1, { fileName: 'IMG_0001.jpg', timestamp: BASE_TS_MS }),
      makeItem(2, { fileName: 'IMG_0001(1).jpg', timestamp: BASE_TS_MS }),
      makeItem(3, { fileName: 'IMG_0002.jpg', timestamp: BASE_TS_MS }),
      makeItem(4, { fileName: 'IMG_0003.jpg', timestamp: BASE_TS_MS }),
    ];

    const entries: TakeoutEntry[] = [
      // Localized edited variants fall back to base name
      { fileName: 'IMG_0001-edited.jpg', timestampMs: BASE_TS_MS - 3600_000, sourceFormat: 'takeout-sidecars' },
      { fileName: 'IMG_0001(1)-bearbeitet.jpg', timestampMs: BASE_TS_MS - 3600_000, sourceFormat: 'takeout-sidecars' },
      { fileName: 'IMG_0002-modifié.jpg', timestampMs: BASE_TS_MS - 3600_000, sourceFormat: 'takeout-sidecars' },
      { fileName: 'IMG_0003-editado.jpg', timestampMs: BASE_TS_MS - 3600_000, sourceFormat: 'takeout-sidecars' },
      // Duplicate index (2) does NOT exist in cloud -> MUST stay unmatched (never strip (2))
      { fileName: 'IMG_0001(2).jpg', timestampMs: BASE_TS_MS - 3600_000, sourceFormat: 'takeout-sidecars' },
    ];

    const report = reconcileTakeoutAgainstCloud(entries, cloud, 'takeout-sidecars');
    expect(report.mismatches).toHaveLength(4);
    expect(report.mismatches[0].cloudItem?.mediaKey).toBe('mk-1');
    expect(report.mismatches[1].cloudItem?.mediaKey).toBe('mk-2');
    expect(report.mismatches[2].cloudItem?.mediaKey).toBe('mk-3');
    expect(report.mismatches[3].cloudItem?.mediaKey).toBe('mk-4');
    expect(report.unmatched).toHaveLength(1);
    expect(report.unmatched[0].entry.fileName).toBe('IMG_0001(2).jpg');
  });

  it('[Decision Table] evaluates full matching, disambiguation, ambiguity, tz-only drift, and metadata gap truth table', () => {
    const day1 = Date.UTC(2023, 3, 10, 10, 0, 0);
    const day2 = Date.UTC(2024, 8, 20, 15, 0, 0);
    const farUpload = Date.UTC(2026, 0, 1, 0, 0, 0);

    const cloud: MediaItem[] = [
      // R1 & R2: exact-key targets
      makeItem(1, { fileName: 'renamed_in_cloud.jpg', timestamp: day1, timezoneOffset: 3_600_000 }),
      makeItem(2, { fileName: 'key_matched_ok.jpg', timestamp: day1, timezoneOffset: 3_600_000 }),
      // R3 & R4: unique filename targets
      makeItem(3, { fileName: 'unique_mismatch.jpg', timestamp: day1, timezoneOffset: 0 }),
      makeItem(4, {
        fileName: 'unique_tz_only.jpg',
        timestamp: day1,
        timezoneOffset: 3_600_000, // +01:00 in ms
        descriptionFull: undefined,
        geoLocation: undefined,
      }),
      // R5: duplicate filename disambiguated via unique creationTimestamp within 24h
      makeItem(5, { fileName: 'DUP_CREATE.jpg', timestamp: farUpload, creationTimestamp: day1 + 3_600_000 }),
      makeItem(6, { fileName: 'DUP_CREATE.jpg', timestamp: farUpload, creationTimestamp: day2 }),
      // R6: duplicate filename disambiguated via unique same UTC calendar day on cloudItem.timestamp
      makeItem(7, { fileName: 'DUP_DAY.jpg', timestamp: day1 + 7_200_000, creationTimestamp: farUpload }),
      makeItem(8, { fileName: 'DUP_DAY.jpg', timestamp: day2, creationTimestamp: farUpload }),
      // R7: duplicate filename AMBIGUOUS (both share creationTimestamp within 24h)
      makeItem(9, { fileName: 'DUP_AMBIG_CREATE.jpg', timestamp: farUpload, creationTimestamp: day1 + 1000 }),
      makeItem(10, { fileName: 'DUP_AMBIG_CREATE.jpg', timestamp: farUpload, creationTimestamp: day1 + 2000 }),
      // R8: duplicate filename AMBIGUOUS (neither matches creationTimestamp or same calendar day)
      makeItem(11, { fileName: 'DUP_AMBIG_NONE.jpg', timestamp: day2, creationTimestamp: farUpload }),
      makeItem(12, { fileName: 'DUP_AMBIG_NONE.jpg', timestamp: day2 + 86_400_000, creationTimestamp: farUpload }),
    ];

    const entries: TakeoutEntry[] = [
      // R1: exact mediaKey + delta >= tol -> mismatch
      { fileName: 'different.jpg', mediaKey: 'mk-1', timestampMs: day1 - 120_000, timezoneOffsetSec: 3600, sourceFormat: 'date-restorer-tuples' },
      // R2: exact dedupKey + delta < tol + matching tz (3600s === 3_600_000ms) -> matched, timezoneOnlyDrift=false
      { fileName: 'different2.jpg', dedupKey: 'dk-2', timestampMs: day1 + 10_000, timezoneOffsetSec: 3600, sourceFormat: 'date-restorer-tuples' },
      // R3: unique filename + delta >= tol -> mismatch
      { fileName: 'UNIQUE_MISMATCH.JPG', timestampMs: day1 - 3600_000, sourceFormat: 'exiftool-json' },
      // R4: tz-only drift (UTC delta = 0, local tz -18000 vs cloud +3600) + missing desc + missing GPS
      {
        fileName: 'unique_tz_only.jpg',
        timestampMs: day1,
        timezoneOffsetSec: -18000,
        description: 'Restored caption',
        latitude: 40.7128,
        longitude: -74.006,
        sourceFormat: 'exiftool-json',
      },
      // R5: disambiguated by creationTimestamp within 24h
      { fileName: 'dup_create.jpg', timestampMs: day1, sourceFormat: 'takeout-sidecars' },
      // R6: disambiguated by same calendar day when cloud timestamp shifted by 2h
      { fileName: 'dup_day.jpg', timestampMs: day1, sourceFormat: 'takeout-sidecars' },
      // R7: ambiguous (2 candidates within 24h creationTimestamp)
      { fileName: 'dup_ambig_create.jpg', timestampMs: day1, sourceFormat: 'takeout-sidecars' },
      // R8: ambiguous (0 candidates match)
      { fileName: 'dup_ambig_none.jpg', timestampMs: day1, sourceFormat: 'takeout-sidecars' },
      // R9: unmatched
      { fileName: 'does_not_exist.jpg', timestampMs: day1, sourceFormat: 'takeout-sidecars' },
    ];

    // Table evaluation A: includeTimezoneOnly = false (default)
    const reportDefault = reconcileTakeoutAgainstCloud(entries, cloud, 'takeout-sidecars', {
      account: 'alice@example.com',
      includeTimezoneOnly: false,
    });

    expect(reportDefault.totalInputEntries).toBe(9);
    expect(reportDefault.mismatches.map((d) => [d.cloudItem?.mediaKey, d.matchConfidence])).toEqual([
      ['mk-1', 'exact-key'],
      ['mk-3', 'exact-filename'],
      ['mk-5', 'disambiguated'],
      ['mk-7', 'disambiguated'],
    ]);
    expect(reportDefault.matched.map((d) => [d.cloudItem?.mediaKey, d.timezoneOnlyDrift])).toEqual([
      ['mk-2', false],
      ['mk-4', true],
    ]);
    expect(reportDefault.ambiguous).toHaveLength(2);
    expect(reportDefault.ambiguous.every((d) => d.matchConfidence === 'none' && Boolean(d.reason))).toBe(true);
    expect(reportDefault.unmatched).toHaveLength(1);
    expect(reportDefault.descriptionBackfillCandidates.map((d) => d.cloudItem?.mediaKey)).toEqual(['mk-4']);
    expect(reportDefault.gpsGapCount).toBe(1);
    expect(reportDefault.dateRestorePayload.targetAccount).toBe('alice@example.com');
    expect(reportDefault.dateRestorePayload.items).toHaveLength(4);
    // Ambiguous items MUST NEVER appear in dateRestorePayload
    const payloadKeys = new Set(reportDefault.dateRestorePayload.items.map((r) => r[1]));
    expect(payloadKeys.has('mk-9')).toBe(false);
    expect(payloadKeys.has('mk-10')).toBe(false);
    expect(payloadKeys.has('mk-11')).toBe(false);
    expect(payloadKeys.has('mk-12')).toBe(false);

    // Table evaluation B: includeTimezoneOnly = true -> mk-4 promoted to mismatch!
    const reportInclTz = reconcileTakeoutAgainstCloud(entries, cloud, 'takeout-sidecars', {
      includeTimezoneOnly: true,
    });
    expect(reportInclTz.mismatches.some((d) => d.cloudItem?.mediaKey === 'mk-4' && d.timezoneOnlyDrift)).toBe(true);
    expect(reportInclTz.dateRestorePayload.items).toHaveLength(5);
    const tzRow = reportInclTz.dateRestorePayload.items.find((r) => r[1] === 'mk-4');
    expect(tzRow?.[4]).toBe(-18000);
  });
});

// ===========================================================================
// ISTQB PILLAR 2: STATE TRANSITION & INTEGRATION TESTING
// ===========================================================================

describe('ISTQB Pillar 2: applyTakeoutReconciliation — State Transitions & Integration', () => {
  it('[State Transition] Canary mode executes testOneItem (1 date, max 1 description), supports flipTimezone, and updates store', async () => {
    const store = new LibraryIndexStore('alice@example.com', { forceMemory: true });
    const cloudItems = [
      makeItem(1, { fileName: 'a.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0, descriptionFull: undefined }),
      makeItem(2, { fileName: 'b.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0, descriptionFull: undefined }),
    ];
    await store.putMediaBatch(cloudItems);

    const entries: TakeoutEntry[] = [
      { fileName: 'a.jpg', timestampMs: BASE_TS_MS - 3_600_000, timezoneOffsetSec: 7200, description: 'Desc A', sourceFormat: 'exiftool-json' },
      { fileName: 'b.jpg', timestampMs: BASE_TS_MS - 7_200_000, timezoneOffsetSec: 7200, description: 'Desc B', sourceFormat: 'exiftool-json' },
    ];
    const report = reconcileTakeoutAgainstCloud(entries, cloudItems, 'exiftool-json', {
      account: 'alice@example.com',
    });

    const setItemsTimestamp = vi.fn(async () => undefined);
    const setItemsDescriptionBatch = vi.fn(
      async (batch: Array<{ dedupKey: string; description: string }>): Promise<DescriptionBatchEntry[]> =>
        batch.map((b) => ({ dedupKey: b.dedupKey, rpcid: 'AQNOFd', ok: true }))
    );
    const api = makeMockApi({ setItemsTimestamp, setItemsDescriptionBatch });
    const dateRestorer = new DateRestorerEngine({ api, store, account: 'alice@example.com' });
    const testOneSpy = vi.spyOn(dateRestorer, 'testOneItem');
    const runRestoreSpy = vi.spyOn(dateRestorer, 'runRestore');

    const res = await applyTakeoutReconciliation(
      report,
      { api, dateRestorer, store },
      {
        canaryOnly: true,
        flipTimezone: true,
        alsoBackfillDescriptions: true,
        account: 'alice@example.com',
      }
    );

    expect(testOneSpy).toHaveBeenCalledTimes(1);
    expect(runRestoreSpy).not.toHaveBeenCalled();
    expect(setItemsTimestamp).toHaveBeenCalledWith([
      {
        dedupKey: 'dk-1',
        timestampSec: Math.round((BASE_TS_MS - 3_600_000) / 1000),
        timezoneSec: -7200, // flipped
      },
    ]);
    expect(setItemsDescriptionBatch).toHaveBeenCalledTimes(1);
    expect(setItemsDescriptionBatch).toHaveBeenCalledWith([
      { dedupKey: 'dk-1', description: 'Desc A' },
    ]);

    expect(res).toMatchObject({
      datesApplied: 1,
      datesFailed: 0,
      datesSkipped: 1,
      descriptionsApplied: 1,
      descriptionsFailed: 0,
      stopped: false,
      canary: true,
    });

    // Verify local store reconciliation updated item 1 and kept item 2 untouched
    const stored = await store.getAllMedia();
    const s1 = stored.find((i) => i.mediaKey === 'mk-1')!;
    const s2 = stored.find((i) => i.mediaKey === 'mk-2')!;
    expect(s1.timestamp).toBe(BASE_TS_MS - 3_600_000);
    expect(s1.timezoneOffset).toBe(-7_200_000);
    expect(s1.descriptionFull).toBe('Desc A');
    expect(s1.size).toBe(3_500_000); // preserved existing enriched field
    expect(s2.timestamp).toBe(BASE_TS_MS);
    expect(s2.descriptionFull).toBeUndefined();
  });

  it('[State Transition] Full batch mode runs recursive bisection, 20x multiplexed descriptions, and selective store reconciliation', async () => {
    const store = new LibraryIndexStore('alice@example.com', { forceMemory: true });
    const count = 25;
    const cloudItems: MediaItem[] = [];
    const entries: TakeoutEntry[] = [];

    for (let i = 1; i <= count; i++) {
      cloudItems.push(
        makeItem(i, {
          fileName: `batch_${i}.jpg`,
          timestamp: BASE_TS_MS,
          timezoneOffset: 0,
          descriptionFull: undefined,
        })
      );
      entries.push({
        fileName: `batch_${i}.jpg`,
        timestampMs: BASE_TS_MS - i * 120_000,
        timezoneOffsetSec: 3600,
        description: `Caption ${i}`,
        sourceFormat: 'fixer-json',
      });
    }
    await store.putMediaBatch(cloudItems);

    const report = reconcileTakeoutAgainstCloud(entries, cloudItems, 'fixer-json', {
      account: 'alice@example.com',
    });

    // Reject dk-3 during DaSgWe so DateRestorerEngine bisects and isolates it
    const setItemsTimestamp = vi.fn(
      async (reqs: Array<{ dedupKey: string; timestampSec: number; timezoneSec: number }>) => {
        if (reqs.some((r) => r.dedupKey === 'dk-3')) {
          throw new ApiRequestError('Bad row dk-3', {
            rpcid: 'DaSgWe',
            code: 3,
            retryable: false,
          });
        }
      }
    );

    // Fail description update for dk-5 while succeeding for all others
    const batchSizes: number[] = [];
    const setItemsDescriptionBatch = vi.fn(
      async (batch: Array<{ dedupKey: string; description: string }>): Promise<DescriptionBatchEntry[]> => {
        batchSizes.push(batch.length);
        return batch.map((b) =>
          b.dedupKey === 'dk-5'
            ? { dedupKey: b.dedupKey, rpcid: 'AQNOFd', ok: false, error: new Error('Rejected') }
            : { dedupKey: b.dedupKey, rpcid: 'AQNOFd', ok: true }
        );
      }
    );

    const api = makeMockApi({ setItemsTimestamp, setItemsDescriptionBatch });
    const dateRestorer = new DateRestorerEngine({ api, store, account: 'alice@example.com' });

    const res = await applyTakeoutReconciliation(
      report,
      { api, dateRestorer, store },
      {
        canaryOnly: false,
        alsoBackfillDescriptions: true,
        keepScreenAwake: false,
        account: 'alice@example.com',
      }
    );

    expect(res).toMatchObject({
      datesApplied: 24,
      datesFailed: 1,
      datesSkipped: 0,
      descriptionsApplied: 24,
      descriptionsFailed: 1,
      stopped: false,
      canary: false,
    });
    // 25 descriptions sent in 20x multiplexed chunks: [20, 5]
    expect(batchSizes).toEqual([20, 5]);

    const stored = await store.getAllMedia();
    // dk-3 failed date restore -> timestamp unchanged, description succeeded -> updated!
    const item3 = stored.find((i) => i.mediaKey === 'mk-3')!;
    expect(item3.timestamp).toBe(BASE_TS_MS);
    expect(item3.descriptionFull).toBe('Caption 3');

    // dk-5 succeeded date restore -> timestamp updated, description failed -> remains undefined!
    const item5 = stored.find((i) => i.mediaKey === 'mk-5')!;
    expect(item5.timestamp).toBe(BASE_TS_MS - 5 * 120_000);
    expect(item5.descriptionFull).toBeUndefined();

    // dk-1 succeeded both
    const item1 = stored.find((i) => i.mediaKey === 'mk-1')!;
    expect(item1.timestamp).toBe(BASE_TS_MS - 120_000);
    expect(item1.timezoneOffset).toBe(3_600_000);
    expect(item1.descriptionFull).toBe('Caption 1');
  });

  it('[State Transition] stops cleanly before start or mid-run during date/description backfill', async () => {
    const cloudItems = Array.from({ length: 25 }, (_, i) =>
      makeItem(i + 1, { fileName: `stop_${i + 1}.jpg`, timestamp: BASE_TS_MS, descriptionFull: undefined })
    );
    // All timestamps match -> 0 date mismatches, 25 description backfill candidates
    const entries: TakeoutEntry[] = cloudItems.map((it, i) => ({
      fileName: it.fileName!,
      timestampMs: BASE_TS_MS,
      description: `Backfill ${i + 1}`,
      sourceFormat: 'takeout-sidecars',
    }));
    const report = reconcileTakeoutAgainstCloud(entries, cloudItems, 'takeout-sidecars');

    // Case A: Stopped immediately before start
    const apiPreStop = makeMockApi();
    const restorerPreStop = new DateRestorerEngine({ api: apiPreStop });
    const preStopRes = await applyTakeoutReconciliation(
      report,
      { api: apiPreStop, dateRestorer: restorerPreStop, isStopped: () => true },
      { alsoBackfillDescriptions: true }
    );
    expect(preStopRes.stopped).toBe(true);
    expect(preStopRes.descriptionsApplied).toBe(0);
    expect(apiPreStop.setItemsDescriptionBatch).not.toHaveBeenCalled();

    // Case B: Stopped after first chunk of 20 descriptions (before remaining 5)
    let stoppedFlag = false;
    const setItemsDescriptionBatch = vi.fn(
      async (batch: Array<{ dedupKey: string; description: string }>): Promise<DescriptionBatchEntry[]> => {
        stoppedFlag = true;
        return batch.map((b) => ({ dedupKey: b.dedupKey, rpcid: 'AQNOFd', ok: true }));
      }
    );
    const apiMidStop = makeMockApi({ setItemsDescriptionBatch });
    const restorerMidStop = new DateRestorerEngine({ api: apiMidStop });

    const midStopRes = await applyTakeoutReconciliation(
      report,
      { api: apiMidStop, dateRestorer: restorerMidStop, isStopped: () => stoppedFlag },
      { alsoBackfillDescriptions: true }
    );

    expect(midStopRes.stopped).toBe(true);
    expect(midStopRes.descriptionsApplied).toBe(20);
    expect(setItemsDescriptionBatch).toHaveBeenCalledTimes(1);

    // Case C: TaskStoppedError thrown mid-batch halts cleanly
    const apiThrowStop = makeMockApi({
      setItemsDescriptionBatch: vi.fn(async () => {
        throw new TaskStoppedError();
      }),
    });
    const restorerThrowStop = new DateRestorerEngine({ api: apiThrowStop });
    const throwStopRes = await applyTakeoutReconciliation(
      report,
      { api: apiThrowStop, dateRestorer: restorerThrowStop },
      { alsoBackfillDescriptions: true }
    );
    expect(throwStopRes.stopped).toBe(true);
    expect(throwStopRes.descriptionsFailed).toBe(0);
  });

  it('[Integration] blocks mismatched account in canary mode before mutating cloud', async () => {
    const cloud = [makeItem(1, { fileName: 'guard.jpg', timestamp: BASE_TS_MS })];
    const entries: TakeoutEntry[] = [
      { fileName: 'guard.jpg', timestampMs: BASE_TS_MS - 3600_000, sourceFormat: 'fixer-json' },
    ];
    const report = reconcileTakeoutAgainstCloud(entries, cloud, 'fixer-json', {
      account: 'alice@example.com',
    });

    const api = makeMockApi();
    const dateRestorer = new DateRestorerEngine({ api, account: 'bob@example.com' });

    await expect(
      applyTakeoutReconciliation(
        report,
        { api, dateRestorer },
        { canaryOnly: true, account: 'bob@example.com' }
      )
    ).rejects.toThrow(/Account mismatch/i);
    expect(api.setItemsTimestamp).not.toHaveBeenCalled();
  });

  it('[Integration] lossless round-trip: Pillar 1 ExifTool export -> Pillar 2 parse & reconcile', () => {
    const originalCloud = [
      makeItem(1, {
        fileName: 'IMG_RT_1.jpg',
        timestamp: BASE_TS_MS,
        timezoneOffset: 7_200_000, // +02:00
        descriptionFull: 'Round-trip description',
        geoLocation: { coordinates: [35.6762, 139.6503] },
      }),
      makeItem(2, {
        fileName: 'IMG_RT_2.jpg',
        timestamp: BASE_TS_MS + 3_600_000,
        timezoneOffset: -18_000_000, // -05:00
        geoLocation: { coordinates: [-33.8688, -70.6693] },
      }),
    ];

    const exported = exportMigrationBundle(originalCloud, [], {
      format: 'photoprism-exiftool',
      exportedAt: FIXED_EXPORTED_AT,
    });
    const parsed = parseTakeoutInput(exported.content);
    expect(parsed.format).toBe('exiftool-json');
    expect(parsed.entries).toHaveLength(2);

    // Against identical cloud: 0 mismatches, 0 tz drift, 0 metadata gaps
    const cleanReport = reconcileTakeoutAgainstCloud(parsed.entries, originalCloud, parsed.format, {
      includeTimezoneOnly: true,
    });
    expect(cleanReport.mismatches).toHaveLength(0);
    expect(cleanReport.matched).toHaveLength(2);
    expect(cleanReport.matched.every((m) => m.timezoneOnlyDrift === false)).toBe(true);
    expect(cleanReport.gpsGapCount).toBe(0);
    expect(cleanReport.descriptionBackfillCandidates).toHaveLength(0);

    // Against corrupted cloud (shifted timestamp + wiped description + wiped GPS): detects every gap
    const driftedCloud = [
      { ...originalCloud[0], timestamp: BASE_TS_MS + 86_400_000, descriptionFull: undefined, geoLocation: undefined },
      originalCloud[1],
    ];
    const driftReport = reconcileTakeoutAgainstCloud(parsed.entries, driftedCloud, parsed.format);
    expect(driftReport.mismatches).toHaveLength(1);
    expect(driftReport.mismatches[0].cloudItem?.mediaKey).toBe('mk-1');
    expect(driftReport.mismatches[0].deltaSec).toBe(-86_400);
    expect(driftReport.descriptionBackfillCandidates).toHaveLength(1);
    expect(driftReport.gpsGapCount).toBe(1);
  });
});

// ===========================================================================
// ISTQB SECURITY AUDIT REGRESSION SUITE (P0-2, P1-1, P1-2, P1-3, P1-4, P1-7)
// ===========================================================================

describe('ISTQB Security Audit Regressions: Migration Bridge & Takeout Reconciler', () => {
  it('[P0-2] parses signed numeric timezone strings as seconds/ms without confusing them with HHMM, while preserving ±HH:MM[:SS], UTC±HH:MM, Z, and ISO ±HHMM', () => {
    const csv = [
      'fileName,timestamp,tz_sec',
      'tz_m14400.jpg,1700000000,-14400',
      'tz_m10800.jpg,1700000000,-10800',
      'tz_m3600.jpg,1700000000,-3600',
      'tz_p3600.jpg,1700000000,+3600',
      'tz_m18000.jpg,1700000000,-18000',
      'tz_m28800.jpg,1700000000,-28800',
      'tz_ms.jpg,1700000000,-14400000',
      'tz_clamp_hi.jpg,1700000000,999999999',
      'tz_clamp_lo.jpg,1700000000,-999999999',
      'tz_colon_pos.jpg,1700000000,+05:30',
      'tz_colon_neg.jpg,1700000000,-04:00',
      'tz_colon_sec.jpg,1700000000,+05:30:15',
      'tz_utc_pos.jpg,1700000000,UTC+05:30',
      'tz_utc_neg.jpg,1700000000,UTC-04:00',
      'tz_z.jpg,1700000000,Z',
      'tz_iso_hhmm.jpg,2025-01-01T12:00:00+0530,',
    ].join('\n');

    const parsed = parseTakeoutInput(csv);
    expect(parsed.format).toBe('fixer-csv');
    expect(parsed.warnings).toEqual([]);
    expect(parsed.entries.map((e) => [e.fileName, e.timezoneOffsetSec])).toEqual([
      ['tz_m14400.jpg', -14400],
      ['tz_m10800.jpg', -10800],
      ['tz_m3600.jpg', -3600],
      ['tz_p3600.jpg', 3600],
      ['tz_m18000.jpg', -18000],
      ['tz_m28800.jpg', -28800],
      ['tz_ms.jpg', -14400],
      ['tz_clamp_hi.jpg', 86400],
      ['tz_clamp_lo.jpg', -86400],
      ['tz_colon_pos.jpg', 19800],
      ['tz_colon_neg.jpg', -14400],
      ['tz_colon_sec.jpg', 19815],
      ['tz_utc_pos.jpg', 19800],
      ['tz_utc_neg.jpg', -14400],
      ['tz_z.jpg', 0],
      ['tz_iso_hhmm.jpg', 19800],
    ]);
    // Verify ISO 2025-01-01T12:00:00+0530 converted to UTC 06:30:00
    expect(parsed.entries[15].timestampMs).toBe(Date.UTC(2025, 0, 1, 6, 30, 0));
  });

  it('[P1-1] deduplicates agreeing many-to-one collisions and downgrades conflicting collisions to ambiguous (same mediaKey and same dedupKey)', () => {
    const cloud: MediaItem[] = [
      makeItem(1, { fileName: 'agree.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
      makeItem(2, { fileName: 'conflict_ts.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
      makeItem(3, { fileName: 'conflict_tz.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
      // Two distinct mediaKeys sharing the same dedupKey
      makeItem(4, { mediaKey: 'mk-4a', dedupKey: 'dk-shared', fileName: 'shared_a.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
      makeItem(5, { mediaKey: 'mk-4b', dedupKey: 'dk-shared', fileName: 'shared_b.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
    ];

    const entries: TakeoutEntry[] = [
      // Agreeing collision on mk-1 (original + -edited sidecar with identical timestamp & tz)
      { fileName: 'agree.jpg', timestampMs: BASE_TS_MS - 3_600_000, timezoneOffsetSec: 3600, sourceFormat: 'takeout-sidecars' },
      { fileName: 'agree-edited.jpg', timestampMs: BASE_TS_MS - 3_600_000, timezoneOffsetSec: 3600, sourceFormat: 'takeout-sidecars' },
      // Conflicting timestamps mapping to mk-2
      { fileName: 'conflict_ts.jpg', timestampMs: BASE_TS_MS - 3_600_000, timezoneOffsetSec: 0, description: 'A', latitude: 10, longitude: 20, sourceFormat: 'takeout-sidecars' },
      { fileName: 'conflict_ts-edited.jpg', timestampMs: BASE_TS_MS - 7_200_000, timezoneOffsetSec: 0, description: 'B', latitude: 10, longitude: 20, sourceFormat: 'takeout-sidecars' },
      // Conflicting timezones (same instant) mapping to mk-3
      { fileName: 'conflict_tz.jpg', timestampMs: BASE_TS_MS - 3_600_000, timezoneOffsetSec: 3600, sourceFormat: 'exiftool-json' },
      { fileName: 'conflict_tz.jpg', mediaKey: 'mk-3', timestampMs: BASE_TS_MS - 3_600_000, timezoneOffsetSec: -18000, sourceFormat: 'exiftool-json' },
      // Agreeing collision across two mediaKeys sharing dk-shared
      { fileName: 'shared_a.jpg', timestampMs: BASE_TS_MS - 1_800_000, timezoneOffsetSec: 0, sourceFormat: 'fixer-json' },
      { fileName: 'shared_b.jpg', timestampMs: BASE_TS_MS - 1_800_000, timezoneOffsetSec: 0, sourceFormat: 'fixer-json' },
    ];

    const report = reconcileTakeoutAgainstCloud(entries, cloud, 'takeout-sidecars');

    // Only 1 row emitted for dk-1 and 1 row for dk-shared; ZERO rows for dk-2 or dk-3
    expect(report.dateRestorePayload.items).toHaveLength(2);
    expect(report.dateRestorePayload.items.map((r) => r[0])).toEqual(['dk-1', 'dk-shared']);
    expect(report.mismatches).toHaveLength(2);
    expect(report.mismatches.map((d) => d.cloudItem?.dedupKey)).toEqual(['dk-1', 'dk-shared']);

    // Deduplicated agreeing extras placed in matched with clear reason
    expect(report.matched).toHaveLength(2);
    expect(report.matched.map((d) => d.entry.fileName)).toEqual(['agree-edited.jpg', 'shared_b.jpg']);
    expect(report.matched.every((d) => d.status === 'matched' && /deduplicated/i.test(d.reason ?? ''))).toBe(true);

    // ALL 4 conflicting entries downgraded to ambiguous with exact reason and excluded from metadata gaps
    expect(report.ambiguous).toHaveLength(4);
    expect(
      report.ambiguous.every(
        (d) =>
          d.status === 'ambiguous' &&
          d.matchConfidence === 'none' &&
          d.reason === 'Multiple Takeout entries map to the same cloud item with conflicting dates'
      )
    ).toBe(true);
    expect(report.descriptionBackfillCandidates).toHaveLength(0);
    expect(report.gpsGapCount).toBe(0);
  });

  it('[P1-2] sanitizes toleranceSec (0s keeps exact matches matched & flags >=1s; NaN/Infinity fall back to 60s)', () => {
    const cloud = [
      makeItem(1, { fileName: 'exact.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
      makeItem(2, { fileName: 'delta1.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
      makeItem(3, { fileName: 'delta59.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
      makeItem(4, { fileName: 'delta60.jpg', timestamp: BASE_TS_MS, timezoneOffset: 0 }),
    ];
    const entries: TakeoutEntry[] = [
      { fileName: 'exact.jpg', timestampMs: BASE_TS_MS, sourceFormat: 'fixer-json' },
      { fileName: 'delta1.jpg', timestampMs: BASE_TS_MS + 1_000, sourceFormat: 'fixer-json' },
      { fileName: 'delta59.jpg', timestampMs: BASE_TS_MS + 59_000, sourceFormat: 'fixer-json' },
      { fileName: 'delta60.jpg', timestampMs: BASE_TS_MS + 60_000, sourceFormat: 'fixer-json' },
    ];

    // toleranceSec = 0 -> 0s matched, >=1s mismatch
    const zeroTol = reconcileTakeoutAgainstCloud(entries, cloud, 'fixer-json', { toleranceSec: 0 });
    expect(zeroTol.matched.map((d) => d.entry.fileName)).toEqual(['exact.jpg']);
    expect(zeroTol.mismatches.map((d) => d.entry.fileName)).toEqual(['delta1.jpg', 'delta59.jpg', 'delta60.jpg']);

    // Negative toleranceSec clamped to 0
    const negTol = reconcileTakeoutAgainstCloud(entries, cloud, 'fixer-json', { toleranceSec: -10 });
    expect(negTol.matched.map((d) => d.entry.fileName)).toEqual(['exact.jpg']);
    expect(negTol.mismatches).toHaveLength(3);

    // NaN / Infinity fall back to 60s (never silently dropping mismatches!)
    for (const badTol of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const rep = reconcileTakeoutAgainstCloud(entries, cloud, 'fixer-json', { toleranceSec: badTol });
      expect(rep.matched.map((d) => d.entry.fileName)).toEqual(['exact.jpg', 'delta1.jpg', 'delta59.jpg']);
      expect(rep.mismatches.map((d) => d.entry.fileName)).toEqual(['delta60.jpg']);
    }
  });

  it('[P1-3] prevents JS comment-breakout injection in buildImmichAlbumSyncScript and path traversal in sanitizeExifSourceFile', () => {
    const manifest = buildImmichManifest(
      [makeItem(1, { fileName: 'safe.jpg' })],
      [makeAlbum(1, { title: 'Holiday' })],
      {
        account: 'alice */ process.exit(99); /*\nconsole.log("pwned")\u2028evil()',
        exportedAt: '2026-06-15T12:00:00.000Z */ throw new Error("pwn") /*\r\nevil2()',
      }
    );
    const script = buildImmichAlbumSyncScript(manifest);

    // Uses single-line // header comments and never emits unescaped block comment breakout
    expect(script).not.toContain('/**');
    expect(script).not.toContain('*/');
    const headerLines = script.split('\n').slice(1, 10);
    expect(headerLines.every((line) => line.startsWith('//'))).toBe(true);
    // Must parse cleanly as valid JavaScript with no injected executable statements outside comments
    const bodyWithoutShebang = script.replace(/^#!.*\n/, '');
    expect(() => new Function(bodyWithoutShebang)).not.toThrow();

    // Path traversal + leading-dash CLI flag injection in ExifTool SourceFile
    const traversalItems: MediaItem[] = [
      makeItem(1, { mediaKey: 'mk-1', fileName: '../../etc/passwd' }),
      makeItem(2, { mediaKey: 'mk-2', fileName: '..\\..\\Windows\\System32\\cmd.exe' }),
      makeItem(3, { mediaKey: 'mk-3', fileName: '../../../-stay_open.jpg' }),
      makeItem(4, { mediaKey: 'mk-4', fileName: '..\\..\\--config=evil.jpg' }),
      makeItem(5, { mediaKey: 'mk-5', fileName: '../../..' }),
      makeItem(6, { mediaKey: 'mk-6', fileName: '.' }),
      makeItem(7, { mediaKey: 'mk-7', fileName: '..' }),
      makeItem(8, { mediaKey: 'mk-8', fileName: 'dir/sub/..' }),
      makeItem(9, { mediaKey: 'mk-9', fileName: '///\\\\' }),
    ];
    const sidecars = buildPhotoPrismExifToolSidecars(traversalItems, []);
    expect(sidecars.map((s) => s.SourceFile)).toEqual([
      'passwd',
      'cmd.exe',
      './-stay_open.jpg',
      './--config=evil.jpg',
      'mk-5.bin',
      'mk-6.bin',
      'mk-7.bin',
      'mk-8.bin',
      'mk-9.bin',
    ]);
  });

  it('[P1-4] honors isActive cancellation in DateRestorerEngine.testOneItem and applyTakeoutReconciliation canary mode', async () => {
    const cloudItems = [
      makeItem(1, { fileName: 'canary1.jpg', timestamp: BASE_TS_MS, descriptionFull: undefined }),
      makeItem(2, { fileName: 'canary2.jpg', timestamp: BASE_TS_MS, descriptionFull: undefined }),
    ];
    const entries: TakeoutEntry[] = [
      { fileName: 'canary1.jpg', timestampMs: BASE_TS_MS - 3_600_000, description: 'C1', sourceFormat: 'fixer-json' },
      { fileName: 'canary2.jpg', timestampMs: BASE_TS_MS - 7_200_000, description: 'C2', sourceFormat: 'fixer-json' },
    ];
    const report = reconcileTakeoutAgainstCloud(entries, cloudItems, 'fixer-json', {
      account: 'alice@example.com',
    });

    // Case 1: testOneItem stops BEFORE getItemInfo when already inactive
    const apiPre = makeMockApi();
    const restorerPre = new DateRestorerEngine({ api: apiPre, account: 'alice@example.com' });
    await expect(
      restorerPre.testOneItem(report.dateRestorePayload, false, () => false)
    ).rejects.toBeInstanceOf(TaskStoppedError);
    expect(apiPre.getItemInfo).not.toHaveBeenCalled();
    expect(apiPre.setItemsTimestamp).not.toHaveBeenCalled();

    // Case 2: applyTakeoutReconciliation canary stops mid-getItemInfo BEFORE setItemsTimestamp
    const store = new LibraryIndexStore('alice@example.com', { forceMemory: true });
    await store.putMediaBatch(cloudItems);
    let stoppedFlag = false;
    const apiMid = makeMockApi({
      getItemInfo: vi.fn(async (mediaKey: string): Promise<ItemInfo> => {
        stoppedFlag = true; // User clicks Stop while pre-read is in flight
        return { mediaKey, timestamp: BASE_TS_MS, timezoneOffset: 0 };
      }),
    });
    const restorerMid = new DateRestorerEngine({ api: apiMid, store, account: 'alice@example.com' });

    const midRes = await applyTakeoutReconciliation(
      report,
      { api: apiMid, dateRestorer: restorerMid, store, isStopped: () => stoppedFlag },
      { canaryOnly: true, alsoBackfillDescriptions: true, account: 'alice@example.com' }
    );

    expect(midRes.stopped).toBe(true);
    expect(midRes.datesApplied).toBe(0);
    expect(midRes.datesFailed).toBe(0);
    expect(midRes.datesSkipped).toBe(2);
    expect(apiMid.getItemInfo).toHaveBeenCalledTimes(1);
    expect(apiMid.setItemsTimestamp).not.toHaveBeenCalled();
    expect(apiMid.setItemsDescriptionBatch).not.toHaveBeenCalled();

    const storedMid = await store.getAllMedia();
    expect(storedMid.find((i) => i.mediaKey === 'mk-1')?.timestamp).toBe(BASE_TS_MS);

    // Case 3: Stopped during post-check getItemInfo -> skips staging store patch & skips Phase 2
    let postStopFlag = false;
    let infoCalls = 0;
    const apiPost = makeMockApi({
      getItemInfo: vi.fn(async (mediaKey: string): Promise<ItemInfo> => {
        infoCalls++;
        if (infoCalls === 2) postStopFlag = true;
        return { mediaKey, timestamp: BASE_TS_MS, timezoneOffset: 0 };
      }),
    });
    const restorerPost = new DateRestorerEngine({ api: apiPost, store, account: 'alice@example.com' });
    const postRes = await applyTakeoutReconciliation(
      report,
      { api: apiPost, dateRestorer: restorerPost, store, isStopped: () => postStopFlag },
      { canaryOnly: true, alsoBackfillDescriptions: true, account: 'alice@example.com' }
    );
    expect(postRes.stopped).toBe(true);
    expect(apiPost.setItemsDescriptionBatch).not.toHaveBeenCalled();
    const storedPost = await store.getAllMedia();
    expect(storedPost.find((i) => i.mediaKey === 'mk-1')?.timestamp).toBe(BASE_TS_MS);
  });

  it('[P1-7] fails closed when setItemsDescriptionBatch returns missing/truncated entries instead of marking them applied', async () => {
    const store = new LibraryIndexStore('alice@example.com', { forceMemory: true });
    const cloudItems = [
      makeItem(1, { fileName: 'd1.jpg', timestamp: BASE_TS_MS, descriptionFull: undefined }),
      makeItem(2, { fileName: 'd2.jpg', timestamp: BASE_TS_MS, descriptionFull: undefined }),
      makeItem(3, { fileName: 'd3.jpg', timestamp: BASE_TS_MS, descriptionFull: undefined }),
    ];
    await store.putMediaBatch(cloudItems);

    const entries: TakeoutEntry[] = [
      { fileName: 'd1.jpg', timestampMs: BASE_TS_MS, description: 'Caption 1', sourceFormat: 'takeout-sidecars' },
      { fileName: 'd2.jpg', timestampMs: BASE_TS_MS, description: 'Caption 2', sourceFormat: 'takeout-sidecars' },
      { fileName: 'd3.jpg', timestampMs: BASE_TS_MS, description: 'Caption 3', sourceFormat: 'takeout-sidecars' },
    ];
    const report = reconcileTakeoutAgainstCloud(entries, cloudItems, 'takeout-sidecars');

    // Return truncated array with ONLY 1 ok:true entry for a 3-item batch (entries 1 & 2 are undefined!)
    const api = makeMockApi({
      setItemsDescriptionBatch: vi.fn(
        async (): Promise<DescriptionBatchEntry[]> => [
          { dedupKey: 'dk-1', rpcid: 'AQNOFd', ok: true },
        ]
      ),
    });
    const dateRestorer = new DateRestorerEngine({ api, store });
    const logs: Array<[string, string]> = [];

    const res = await applyTakeoutReconciliation(
      report,
      { api, dateRestorer, store },
      {
        alsoBackfillDescriptions: true,
        onLog: (lvl, msg) => logs.push([lvl, msg]),
      }
    );

    expect(res.descriptionsApplied).toBe(1);
    expect(res.descriptionsFailed).toBe(2);
    expect(logs.filter(([lvl]) => lvl === 'warn')).toHaveLength(2);

    const stored = await store.getAllMedia();
    expect(stored.find((i) => i.mediaKey === 'mk-1')?.descriptionFull).toBe('Caption 1');
    expect(stored.find((i) => i.mediaKey === 'mk-2')?.descriptionFull).toBeUndefined();
    expect(stored.find((i) => i.mediaKey === 'mk-3')?.descriptionFull).toBeUndefined();
  });

  it('[v2.0.1 Live-Site Regression] preserves real Google Photos E7 fixed-point GPS coordinates (including near-equator) across Migration Bridge and Takeout Reconciler', () => {
    const nycE7 = makeItem(1, {
      fileName: 'NYC_REAL.jpg',
      // Exact E7 integer coordinates from real Google Photos lcxiM fixture (40.7127752, -74.0059728)
      geoLocation: { coordinates: [407127752, -740059728], name: 'New York, NY' },
    });
    const quitoEquatorE7 = makeItem(2, {
      fileName: 'QUITO_EQUATOR.jpg',
      // Near-equator E7: lat=0.000005 deg (50), lng=-78.455 deg (-784550000) — must scale pairwise!
      geoLocation: { coordinates: [50, -784550000], name: 'Mitad del Mundo' },
    });
    const nullIsland = makeItem(3, {
      fileName: 'NULL_ISLAND.jpg',
      geoLocation: { coordinates: [0, 0] },
    });

    const manifest = buildImmichManifest([nycE7, quitoEquatorE7, nullIsland], []);
    expect(manifest.assets[0].latitude).toBeCloseTo(40.7127752, 7);
    expect(manifest.assets[0].longitude).toBeCloseTo(-74.0059728, 7);
    expect(manifest.assets[1].latitude).toBeCloseTo(0.000005, 7);
    expect(manifest.assets[1].longitude).toBeCloseTo(-78.455, 6);
    expect(manifest.assets[2].latitude).toBeNull();
    expect(manifest.assets[2].longitude).toBeNull();

    const sidecars = buildPhotoPrismExifToolSidecars([nycE7, quitoEquatorE7, nullIsland], []);
    expect(sidecars[0].GPSLatitude).toBeCloseTo(40.7127752, 7);
    expect(sidecars[0].GPSLatitudeRef).toBe('N');
    expect(sidecars[0].GPSLongitude).toBeCloseTo(74.0059728, 7);
    expect(sidecars[0].GPSLongitudeRef).toBe('W');
    expect(sidecars[1].GPSLatitude).toBeCloseTo(0.000005, 7);
    expect(sidecars[1].GPSLongitude).toBeCloseTo(78.455, 6);
    expect(sidecars[2].GPSLatitude).toBeUndefined();

    // Takeout Reconciler must recognize real E7 cloud GPS as present (0 false cloudGpsMissing flags!)
    const takeoutEntries: TakeoutEntry[] = [
      {
        fileName: 'NYC_REAL.jpg',
        timestampMs: nycE7.timestamp,
        latitude: 40.7127752,
        longitude: -74.0059728,
        sourceFormat: 'takeout-sidecars',
      },
      {
        fileName: 'QUITO_EQUATOR.jpg',
        timestampMs: quitoEquatorE7.timestamp,
        latitude: 0.000005,
        longitude: -78.455,
        sourceFormat: 'takeout-sidecars',
      },
    ];
    const report = reconcileTakeoutAgainstCloud(takeoutEntries, [nycE7, quitoEquatorE7], 'takeout-sidecars');
    expect(report.gpsGapCount).toBe(0);
    expect(report.matched.every((m) => m.gpsMissingInCloud === false)).toBe(true);
  });
});
