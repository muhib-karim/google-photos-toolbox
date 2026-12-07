import { describe, expect, it } from 'vitest';
import type { Filter, MediaItem } from '../src/types';
import {
  compileFilterPredicate,
  filterMediaSinglePass,
  needsExtendedInfo,
  parseDurationMs,
  parseHumanSize,
  sortMediaItems,
  validateFilter,
} from '../src/engine/filters';

function makeItem(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    mediaKey: 'mk_default',
    dedupKey: 'dk_default',
    timestamp: Date.parse('2024-06-15T12:00:00Z'),
    creationTimestamp: Date.parse('2024-06-16T08:00:00Z'),
    ...overrides,
  };
}

describe('parseHumanSize', () => {
  it('parses raw bytes and zero cleanly', () => {
    expect(parseHumanSize('1048576')).toBe(1048576);
    expect(parseHumanSize('0')).toBe(0);
    expect(parseHumanSize(' 512 B ')).toBe(512);
    expect(parseHumanSize('100 bytes')).toBe(100);
  });

  it('parses SI decimal and IEC binary units', () => {
    expect(parseHumanSize('500 KB')).toBe(500_000);
    expect(parseHumanSize('10MB')).toBe(10_000_000);
    expect(parseHumanSize('1.5GB')).toBe(1_500_000_000);
    expect(parseHumanSize('2TB')).toBe(2_000_000_000_000);

    expect(parseHumanSize('1 KiB')).toBe(1_024);
    expect(parseHumanSize('1.5 MiB')).toBe(Math.round(1.5 * 1_048_576));
    expect(parseHumanSize('2 GiB')).toBe(2 * 1_073_741_824);
    expect(parseHumanSize('1 TiB')).toBe(1_099_511_627_776);
  });

  it('handles case-insensitivity and returns NaN on blank or invalid inputs', () => {
    expect(parseHumanSize('10mb')).toBe(10_000_000);
    expect(parseHumanSize('2 gib')).toBe(2 * 1_073_741_824);
    expect(Number.isNaN(parseHumanSize(undefined))).toBe(true);
    expect(Number.isNaN(parseHumanSize(''))).toBe(true);
    expect(Number.isNaN(parseHumanSize('   '))).toBe(true);
    expect(Number.isNaN(parseHumanSize('-10MB'))).toBe(true);
    expect(Number.isNaN(parseHumanSize('10XB'))).toBe(true);
    expect(Number.isNaN(parseHumanSize('abc'))).toBe(true);
  });
});

describe('parseDurationMs', () => {
  it('parses bare seconds and explicit duration units', () => {
    expect(parseDurationMs('10')).toBe(10_000);
    expect(parseDurationMs('1.5')).toBe(1_500);
    expect(parseDurationMs('500ms')).toBe(500);
    expect(parseDurationMs('30s')).toBe(30_000);
    expect(parseDurationMs('2m')).toBe(120_000);
    expect(parseDurationMs('1.5h')).toBe(5_400_000);
    expect(Number.isNaN(parseDurationMs(''))).toBe(true);
    expect(Number.isNaN(parseDurationMs('-5s'))).toBe(true);
  });
});

describe('needsExtendedInfo', () => {
  it('returns false for timeline-only filters', () => {
    expect(needsExtendedInfo({})).toBe(false);
    expect(
      needsExtendedInfo({
        type: 'video',
        favorite: 'true',
        archived: 'false',
        minWidth: '1920',
        maxHeight: '1080',
        minDuration: '10',
        hasLocation: 'true',
        lowerBoundaryDate: '2024-01-01',
        sortBy: 'date-desc',
      })
    ).toBe(false);
  });

  it('returns true whenever extended metadata fields are required', () => {
    expect(needsExtendedInfo({ lowerBoundarySize: '5MB' })).toBe(true);
    expect(needsExtendedInfo({ higherBoundarySize: '100MB' })).toBe(true);
    expect(needsExtendedInfo({ quality: 'original' })).toBe(true);
    expect(needsExtendedInfo({ space: 'consuming' })).toBe(true);
    expect(needsExtendedInfo({ fileNameRegex: '^PXL_' })).toBe(true);
    expect(needsExtendedInfo({ descriptionRegex: 'holiday' })).toBe(true);
    expect(needsExtendedInfo({ exactDuplicates: true })).toBe(true);
    expect(needsExtendedInfo({ sortBySize: 'true' })).toBe(true);
    expect(needsExtendedInfo({ sortBy: 'size-desc' })).toBe(true);
    expect(needsExtendedInfo({ sortBy: 'size-asc' })).toBe(true);
    expect(needsExtendedInfo({ sortBy: 'quota-desc' })).toBe(true);
    expect(needsExtendedInfo({ sortBy: 'name-asc' })).toBe(true);
  });
});

describe('validateFilter', () => {
  it('returns null for valid filters including antimeridian GPS box', () => {
    expect(validateFilter({})).toBeNull();
    expect(
      validateFilter({
        lowerBoundarySize: '500KB',
        higherBoundarySize: '2 GiB',
        minWidth: '640',
        maxWidth: '4096',
        minHeight: '480',
        maxHeight: '2160',
        minDuration: '5',
        maxDuration: '5m',
        fileNameRegex: '^IMG_\\d+',
        descriptionRegex: 'trip|vacation',
        lowerBoundaryDate: '2023-01-01',
        higherBoundaryDate: '2024-12-31',
        boundSouth: '-20',
        boundNorth: '20',
        boundWest: '170',
        boundEast: '-170', // Antimeridian crossing: west > east is valid!
      })
    ).toBeNull();
  });

  it('rejects invalid regexes, bounds, GPS boxes, and inverted intervals', () => {
    expect(validateFilter({ fileNameRegex: '[unclosed' })).toMatch(/file name regex/i);
    expect(validateFilter({ descriptionRegex: '(bad' })).toMatch(/description regex/i);

    expect(validateFilter({ lowerBoundarySize: 'not-a-size' })).toMatch(/lower size/i);
    expect(validateFilter({ lowerBoundarySize: '20MB', higherBoundarySize: '10MB' })).toMatch(
      /lower size/i
    );

    expect(validateFilter({ minWidth: '-10' })).toMatch(/minimum width/i);
    expect(validateFilter({ minWidth: '2000', maxWidth: '1000' })).toMatch(/minimum width/i);
    expect(validateFilter({ minHeight: '2000', maxHeight: '1000' })).toMatch(/minimum height/i);

    expect(validateFilter({ minDuration: 'bad' })).toMatch(/minimum duration/i);
    expect(validateFilter({ minDuration: '2m', maxDuration: '30s' })).toMatch(/minimum duration/i);

    expect(validateFilter({ boundSouth: '10', boundNorth: '20' })).toMatch(/all four bounds/i);
    expect(validateFilter({ boundSouth: '30', boundNorth: '10', boundWest: '0', boundEast: '10' })).toMatch(
      /south bound/i
    );
    expect(validateFilter({ boundSouth: '-95', boundNorth: '10', boundWest: '0', boundEast: '10' })).toMatch(
      /latitude/i
    );
    expect(validateFilter({ boundSouth: '0', boundNorth: '10', boundWest: '-200', boundEast: '10' })).toMatch(
      /longitude/i
    );

    expect(validateFilter({ lowerBoundaryDate: 'not-a-date' })).toMatch(/lower boundary date/i);
    expect(
      validateFilter({ lowerBoundaryDate: '2024-06-01', higherBoundaryDate: '2024-01-01' })
    ).toMatch(/after higher boundary/i);
  });
});

describe('compileFilterPredicate & filterMediaSinglePass', () => {
  it('enforces strict GPTK unknown-field semantics (unknown never matches strict bounds)', () => {
    const unknownItem = makeItem({
      mediaKey: 'unknown',
      takesUpSpace: null,
      isOriginalQuality: undefined,
      size: undefined,
      resWidth: undefined,
      resHeight: undefined,
      duration: undefined,
    });
    const knownConsuming = makeItem({
      mediaKey: 'known',
      takesUpSpace: true,
      isOriginalQuality: true,
      size: 5_000_000,
      resWidth: 4000,
      resHeight: 3000,
      duration: 15_000,
    });
    const knownFree = makeItem({
      mediaKey: 'free',
      takesUpSpace: false,
      isOriginalQuality: false,
      size: 500_000,
      resWidth: 1280,
      resHeight: 720,
      duration: 5_000,
    });

    const items = [unknownItem, knownConsuming, knownFree];

    expect(filterMediaSinglePass(items, { space: 'consuming' }).map((i) => i.mediaKey)).toEqual([
      'known',
    ]);
    expect(filterMediaSinglePass(items, { space: 'non-consuming' }).map((i) => i.mediaKey)).toEqual(
      ['free']
    );
    expect(filterMediaSinglePass(items, { quality: 'original' }).map((i) => i.mediaKey)).toEqual([
      'known',
    ]);
    expect(
      filterMediaSinglePass(items, { quality: 'storage-saver' }).map((i) => i.mediaKey)
    ).toEqual(['free']);
    expect(
      filterMediaSinglePass(items, { lowerBoundarySize: '0', higherBoundarySize: '100MB' }).map(
        (i) => i.mediaKey
      )
    ).toEqual(['known', 'free']);
    expect(filterMediaSinglePass(items, { minWidth: '0' }).map((i) => i.mediaKey)).toEqual([
      'known',
      'free',
    ]);
    expect(filterMediaSinglePass(items, { maxHeight: '5000' }).map((i) => i.mediaKey)).toEqual([
      'known',
      'free',
    ]);
    expect(filterMediaSinglePass(items, { minDuration: '0' }).map((i) => i.mediaKey)).toEqual([
      'known',
      'free',
    ]);
  });

  it('handles GPS microdegree-to-decimal conversion and antimeridian crossing boxes', () => {
    const fijiWest = makeItem({
      mediaKey: 'fiji-west',
      // +177.45 deg in microdegrees
      geoLocation: { coordinates: [-177500000, 1774500000] },
    });
    const samoaEast = makeItem({
      mediaKey: 'samoa-east',
      // -171.75 deg in decimal degrees
      geoLocation: { coordinates: [-13.83, -171.75] },
    });
    const london = makeItem({
      mediaKey: 'london',
      geoLocation: { coordinates: [51.5074, -0.1278] },
    });
    const sydney = makeItem({
      mediaKey: 'sydney',
      geoLocation: { coordinates: [-33.8688, 151.2093] },
    });
    const noGps = makeItem({ mediaKey: 'no-gps' });

    const all = [fijiWest, samoaEast, london, sydney, noGps];

    // Antimeridian crossing: south=-25, north=0, west=170, east=-165
    const antimeridianFilter: Filter = {
      boundSouth: '-25',
      boundNorth: '0',
      boundWest: '170',
      boundEast: '-165',
    };
    expect(filterMediaSinglePass(all, antimeridianFilter).map((i) => i.mediaKey)).toEqual([
      'fiji-west',
      'samoa-east',
    ]);

    // Standard box around London
    expect(
      filterMediaSinglePass(all, {
        boundSouth: '50',
        boundNorth: '53',
        boundWest: '-2',
        boundEast: '2',
      }).map((i) => i.mediaKey)
    ).toEqual(['london']);

    // hasLocation checks
    expect(filterMediaSinglePass(all, { hasLocation: 'true' })).toHaveLength(4);
    expect(filterMediaSinglePass(all, { hasLocation: 'false' }).map((i) => i.mediaKey)).toEqual([
      'no-gps',
    ]);
  });

  it('filters media types, dates (taken/uploaded, include/exclude), regexes, and exclusions', () => {
    const img = makeItem({
      mediaKey: 'img1',
      dedupKey: 'dk1',
      timestamp: Date.parse('2024-03-10T10:00:00Z'),
      creationTimestamp: Date.parse('2024-03-11T10:00:00Z'),
      fileName: 'PXL_20240310_100000.jpg',
      descriptionFull: 'Sunset at the beach',
      isFavorite: true,
      isOwned: true,
      isArchived: false,
      sourceAlbumMediaKey: 'alb1',
      sourceAlbumIsShared: false,
    });
    const vid = makeItem({
      mediaKey: 'vid1',
      dedupKey: 'dk2',
      timestamp: Date.parse('2024-05-20T15:00:00Z'),
      creationTimestamp: Date.parse('2024-05-25T15:00:00Z'),
      duration: 95_000,
      fileName: 'VID_20240520.mp4',
      descriptionShort: 'Concert clip',
      isFavorite: false,
      isOwned: true,
      isArchived: true,
      sourceAlbumMediaKey: 'alb2',
      sourceAlbumIsShared: true,
    });
    const live = makeItem({
      mediaKey: 'live1',
      dedupKey: 'dk3',
      timestamp: Date.parse('2024-07-01T09:00:00Z'),
      creationTimestamp: Date.parse('2024-07-02T09:00:00Z'),
      isLivePhoto: true,
      livePhotoDuration: 2_000,
      fileName: 'IMG_20240701.HEIC',
      isPartialUpload: true,
      isOwned: false,
    });

    const all = [img, vid, live];

    expect(filterMediaSinglePass(all, { type: 'image' }).map((i) => i.mediaKey)).toEqual(['img1']);
    expect(filterMediaSinglePass(all, { type: 'video' }).map((i) => i.mediaKey)).toEqual(['vid1']);
    expect(filterMediaSinglePass(all, { type: 'live' }).map((i) => i.mediaKey)).toEqual(['live1']);

    // Date include & exclude & applyDateFilter: false
    expect(
      filterMediaSinglePass(all, {
        lowerBoundaryDate: '2024-05-01',
        higherBoundaryDate: '2024-05-31',
      }).map((i) => i.mediaKey)
    ).toEqual(['vid1']);

    expect(
      filterMediaSinglePass(all, {
        lowerBoundaryDate: '2024-05-01',
        higherBoundaryDate: '2024-05-31',
        intervalType: 'exclude',
      }).map((i) => i.mediaKey)
    ).toEqual(['img1', 'live1']);

    expect(
      filterMediaSinglePass(
        all,
        { lowerBoundaryDate: '2024-05-01', higherBoundaryDate: '2024-05-31' },
        { applyDateFilter: false }
      )
    ).toHaveLength(3);

    expect(
      filterMediaSinglePass(all, {
        dateType: 'uploaded',
        lowerBoundaryDate: '2024-05-24',
        higherBoundaryDate: '2024-05-26',
      }).map((i) => i.mediaKey)
    ).toEqual(['vid1']);

    // Regex include & exclude
    expect(
      filterMediaSinglePass(all, { fileNameRegex: '\\.mp4$', fileNameMatchType: 'include' }).map(
        (i) => i.mediaKey
      )
    ).toEqual(['vid1']);
    expect(
      filterMediaSinglePass(all, { fileNameRegex: '\\.mp4$', fileNameMatchType: 'exclude' }).map(
        (i) => i.mediaKey
      )
    ).toEqual(['img1', 'live1']);
    expect(
      filterMediaSinglePass(all, { descriptionRegex: 'concert' }).map((i) => i.mediaKey)
    ).toEqual(['vid1']);

    // Booleans & exclusions
    expect(filterMediaSinglePass(all, { excludeFavorites: 'true' }).map((i) => i.mediaKey)).toEqual(
      ['vid1', 'live1']
    );
    expect(filterMediaSinglePass(all, { excludeShared: 'true' }).map((i) => i.mediaKey)).toEqual([
      'img1',
      'live1',
    ]);
    expect(filterMediaSinglePass(all, { uploadStatus: 'partial' }).map((i) => i.mediaKey)).toEqual([
      'live1',
    ]);
    expect(filterMediaSinglePass(all, { archived: 'true' }).map((i) => i.mediaKey)).toEqual([
      'vid1',
    ]);
    expect(filterMediaSinglePass(all, { owned: 'false' }).map((i) => i.mediaKey)).toEqual([
      'live1',
    ]);
    expect(
      filterMediaSinglePass(all, {}, { excludedDedupKeys: new Set(['dk1', 'dk3']) }).map(
        (i) => i.mediaKey
      )
    ).toEqual(['vid1']);
  });

  it('compiles empty filter to fast identity predicate and runs cleanly over 10,000 items', () => {
    const pred = compileFilterPredicate({});
    expect(pred(makeItem())).toBe(true);

    const bulk: MediaItem[] = [];
    for (let i = 0; i < 10_000; i++) {
      bulk.push(
        makeItem({
          mediaKey: `k${i}`,
          dedupKey: `d${i}`,
          size: i * 1_000,
          resWidth: i % 2 === 0 ? 1920 : 640,
          takesUpSpace: i % 3 === 0,
        })
      );
    }

    const matched = filterMediaSinglePass(bulk, {
      lowerBoundarySize: '5MB',
      minWidth: '1000',
      space: 'consuming',
    });
    // i >= 5000 AND i % 2 === 0 AND i % 3 === 0 -> multiples of 6 in [5000..9999]
    // First multiple of 6 >= 5000 is 5004 (834*6), last is 9996 (1666*6) -> 833 items
    expect(matched).toHaveLength(833);
  });
});

describe('sortMediaItems', () => {
  it('supports all sortBy modes and legacy sortBySize without mutating input', () => {
    const a = makeItem({
      mediaKey: 'a',
      timestamp: 1000,
      size: 200,
      takesUpSpace: true,
      spaceTaken: 200,
      fileName: 'zebra.jpg',
    });
    const b = makeItem({
      mediaKey: 'b',
      timestamp: 3000,
      size: 5000,
      takesUpSpace: false,
      spaceTaken: 0,
      fileName: 'alpha.jpg',
    });
    const c = makeItem({
      mediaKey: 'c',
      timestamp: 2000,
      size: 1000,
      takesUpSpace: true,
      spaceTaken: 1000,
      fileName: 'IMG_2.jpg',
    });
    const d = makeItem({
      mediaKey: 'd',
      timestamp: 1500,
      size: undefined,
      fileName: undefined,
    });

    const input = [a, b, c, d];
    expect(sortMediaItems(input, { sortBy: 'date-desc' }).map((i) => i.mediaKey)).toEqual([
      'b',
      'c',
      'd',
      'a',
    ]);
    expect(sortMediaItems(input, { sortBy: 'date-asc' }).map((i) => i.mediaKey)).toEqual([
      'a',
      'd',
      'c',
      'b',
    ]);
    expect(sortMediaItems(input, { sortBy: 'size-desc' }).map((i) => i.mediaKey)).toEqual([
      'b',
      'c',
      'a',
      'd',
    ]);
    expect(sortMediaItems(input, { sortBySize: 'true' }).map((i) => i.mediaKey)).toEqual([
      'b',
      'c',
      'a',
      'd',
    ]);
    expect(sortMediaItems(input, { sortBy: 'size-asc' }).map((i) => i.mediaKey)).toEqual([
      'a',
      'c',
      'b',
      'd',
    ]);
    expect(sortMediaItems(input, { sortBy: 'quota-desc' }).map((i) => i.mediaKey)).toEqual([
      'c',
      'a',
      'b',
      'd',
    ]);
    expect(sortMediaItems(input, { sortBy: 'name-asc' }).map((i) => i.mediaKey)).toEqual([
      'b',
      'c',
      'a',
      'd',
    ]);
    // Input array was not mutated
    expect(input.map((i) => i.mediaKey)).toEqual(['a', 'b', 'c', 'd']);
  });
});
