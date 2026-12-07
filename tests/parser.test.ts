import { describe, expect, it } from 'vitest';
import parser, { parseRpcResponse } from '../src/api/parser';
import type {
  AlbumItemsPage,
  AlbumsPage,
  BulkMediaInfo,
  DownloadTokenCheck,
  ItemInfo,
  ItemInfoExt,
  LibraryGenericPage,
  LibraryTimelinePage,
  LinksPage,
  LockedFolderPage,
  MediaItem,
  PartnerSharedItemsPage,
  RemoteMatch,
  StorageQuota,
  TrashPage,
} from '../src/types';

import EWgK9e from './fixtures/parser/EWgK9e.json';
import EzkLib from './fixtures/parser/EzkLib.json';
import EzwWhf from './fixtures/parser/EzwWhf.json';
import F2A0H from './fixtures/parser/F2A0H.json';
import VrseUb from './fixtures/parser/VrseUb.json';
import VrseUbShort from './fixtures/parser/VrseUb_short.json';
import Z5xsfc from './fixtures/parser/Z5xsfc.json';
import dnv2s from './fixtures/parser/dnv2s.json';
import dnv2sPending from './fixtures/parser/dnv2s_pending.json';
import e9T5je from './fixtures/parser/e9T5je.json';
import fDcn4b from './fixtures/parser/fDcn4b.json';
import lcxiM from './fixtures/parser/lcxiM.json';
import nMFwOc from './fixtures/parser/nMFwOc.json';
import snAcKc from './fixtures/parser/snAcKc.json';
import swbisb from './fixtures/parser/swbisb.json';
import zy0IHe from './fixtures/parser/zy0IHe.json';

function expectMediaItemCore(item: MediaItem): void {
  expect(item.mediaKey).toBeTypeOf('string');
  expect(item.mediaKey.length).toBeGreaterThan(0);
  expect(item.dedupKey).toBeTypeOf('string');
  expect(item.timestamp).toBeTypeOf('number');
}

describe('parseRpcResponse dispatch and guards', () => {
  it('exports default parser identical to named parseRpcResponse', () => {
    expect(parser).toBe(parseRpcResponse);
  });

  it('returns null for unknown rpcid', () => {
    expect(parseRpcResponse([1, 2, 3], 'nonExistentRpc')).toBeNull();
  });

  it('returns null for empty, nullish, or non-array payloads', () => {
    expect(parseRpcResponse([], 'lcxiM')).toBeNull();
    expect(parseRpcResponse(null, 'lcxiM')).toBeNull();
    expect(parseRpcResponse(undefined, 'lcxiM')).toBeNull();
    expect(parseRpcResponse('raw-string', 'lcxiM')).toBeNull();
    expect(parseRpcResponse(42, 'EzwWhf')).toBeNull();
    expect(parseRpcResponse({ a: 1 }, 'EWgK9e')).toBeNull();
  });
});

describe('lcxiM — libraryTimelinePage fixture', () => {
  const result = parseRpcResponse(lcxiM, 'lcxiM') as LibraryTimelinePage;

  it('parses page metadata and 500 items', () => {
    expect(result).toBeDefined();
    expect(result.items).toBeInstanceOf(Array);
    expect(result.items).toHaveLength(500);
    expect(result.nextPageId).toBeTypeOf('string');
    expect(result.lastItemTimestamp).toBeTypeOf('number');
    expect(Number.isNaN(result.lastItemTimestamp)).toBe(false);
  });

  it('parses core fields and unique mediaKeys across all items', () => {
    const keys = new Set<string>();
    for (const item of result.items!) {
      expectMediaItemCore(item);
      expect(item.creationTimestamp).toBeTypeOf('number');
      expect(typeof item.isLivePhoto).toBe('boolean');
      expect(typeof item.isOwned).toBe('boolean');
      keys.add(item.mediaKey);
    }
    expect(keys.size).toBe(500);
  });

  it('preserves descending timestamp ordering', () => {
    const timestamps = result.items!.map((item) => item.timestamp);
    for (let i = 1; i < timestamps.length; i++) {
      expect(timestamps[i]).toBeLessThanOrEqual(timestamps[i - 1]!);
    }
  });

  it('parses thumbnails, resolution, geoLocation, duration, and short description', () => {
    const first = result.items![0]!;
    expect(first.thumb).toBeTypeOf('string');
    expect(first.resWidth).toBeGreaterThan(0);
    expect(first.resHeight).toBeGreaterThan(0);

    const withGeo = result.items!.find((i) => Array.isArray(i.geoLocation?.coordinates) && i.geoLocation.coordinates.length === 2);
    expect(withGeo).toBeDefined();
    expect(withGeo!.geoLocation!.coordinates![0]).toBeTypeOf('number');
    expect(withGeo!.geoLocation!.coordinates![1]).toBeTypeOf('number');
    expect(withGeo!.geoLocation!.name).toBeTypeOf('string');

    const withoutGeo = result.items!.find((i) => !i.geoLocation?.coordinates || i.geoLocation.coordinates.length === 0);
    expect(withoutGeo).toBeDefined();

    const video = result.items!.find((i) => typeof i.duration === 'number' && i.duration > 0);
    expect(video).toBeDefined();

    const described = result.items!.find((i) => typeof i.descriptionShort === 'string' && i.descriptionShort.length > 0);
    expect(described).toBeDefined();
  });
});

describe('EzkLib — libraryGenericPage fixture', () => {
  const result = parseRpcResponse(EzkLib, 'EzkLib') as LibraryGenericPage;

  it('parses 100 unique items and nextPageId', () => {
    expect(result.items).toHaveLength(100);
    expect(result.nextPageId).toBeTypeOf('string');
    for (const item of result.items!) {
      expectMediaItemCore(item);
    }
    expect(new Set(result.items!.map((i) => i.mediaKey)).size).toBe(100);
  });
});

describe('nMFwOc — lockedFolderPage fixture', () => {
  const result = parseRpcResponse(nMFwOc, 'nMFwOc') as LockedFolderPage;

  it('parses 17 locked folder items and null nextPageId', () => {
    expect(result.items).toHaveLength(17);
    expect(result.nextPageId).toBeNull();
    for (const item of result.items!) {
      expectMediaItemCore(item);
      expect(item.creationTimestamp).toBeTypeOf('number');
    }
  });
});

describe('F2A0H — linksPage fixture', () => {
  const result = parseRpcResponse(F2A0H, 'F2A0H') as LinksPage;

  it('parses 25 shared links with nextPageId and itemCount', () => {
    expect(result.items).toHaveLength(25);
    expect(result.nextPageId).toBeTypeOf('string');
    for (const link of result.items!) {
      expect(link.mediaKey).toBeTypeOf('string');
      expect(link.linkId === null || typeof link.linkId === 'string').toBe(true);
    }
    expect(result.items!.some((l) => typeof l.linkId === 'string')).toBe(true);
    expect(result.items!.some((l) => typeof l.itemCount === 'number')).toBe(true);
  });
});

describe('Z5xsfc — albumsPage fixture', () => {
  const result = parseRpcResponse(Z5xsfc, 'Z5xsfc') as AlbumsPage;

  it('parses 57 albums with metadata, shared flag, timestamps, and authKey', () => {
    expect(result.items).toHaveLength(57);
    expect(result.nextPageId).toBeTypeOf('string');
    for (const album of result.items!) {
      expect(album.mediaKey).toBeTypeOf('string');
      expect(album.mediaKey.length).toBeGreaterThan(0);
      expect(typeof album.isShared).toBe('boolean');
    }
    expect(result.items!.some((a) => typeof a.title === 'string')).toBe(true);
    expect(result.items!.some((a) => typeof a.itemCount === 'number' && a.itemCount >= 0)).toBe(true);
    expect(result.items!.some((a) => typeof a.creationTimestamp === 'number')).toBe(true);
    expect(result.items!.some((a) => typeof a.authKey === 'string' && a.authKey.length > 0)).toBe(true);
  });
});

describe('snAcKc — albumItemsPage fixture', () => {
  const result = parseRpcResponse(snAcKc, 'snAcKc') as AlbumItemsPage;

  it('parses 3 album items, header metadata, owner, and timestamps', () => {
    expect(result.items).toHaveLength(3);
    for (const item of result.items!) {
      expectMediaItemCore(item);
    }
    expect(result.mediaKey).toBeTypeOf('string');
    expect(result.title).toBeTypeOf('string');
    expect(result.owner?.actorId).toBeTypeOf('string');
    expect(result.startTimestamp).toBeDefined();
    expect(result.endTimestamp).toBeDefined();
    expect(result.newestOperationTimestamp).toBeTypeOf('number');
    expect(result.itemCount).toBe(3);
  });
});

describe('e9T5je — partnerSharedItemsPage fixture', () => {
  const result = parseRpcResponse(e9T5je, 'e9T5je') as PartnerSharedItemsPage;

  it('parses 164 partner items, members, actorId, and saved flags', () => {
    expect(result.items).toHaveLength(164);
    expect(result.nextPageId).toBeTypeOf('string');
    expect(result.partnerActorId).toBeTypeOf('string');
    expect(result.members?.length).toBeGreaterThan(0);
    expect(result.members![0]!.actorId).toBeTypeOf('string');

    for (const item of result.items!) {
      expect(item.mediaKey).toBeTypeOf('string');
      expect(item.dedupKey).toBeTypeOf('string');
      expect(item.timestamp).toBeTypeOf('number');
      expect(item.creationTimestamp).toBeTypeOf('number');
      expect(typeof item.isLivePhoto).toBe('boolean');
    }
    expect(result.items!.some((i) => typeof i.saved === 'boolean')).toBe(true);
  });
});

describe('zy0IHe — trashPage fixture', () => {
  const result = parseRpcResponse(zy0IHe, 'zy0IHe') as TrashPage;

  it('parses 17 unique trash items with undefined nextPageId', () => {
    expect(result.items).toHaveLength(17);
    expect(result.nextPageId).toBeUndefined();
    for (const item of result.items!) {
      expectMediaItemCore(item);
      expect(item.creationTimestamp).toBeTypeOf('number');
    }
    const first = result.items![0]!;
    expect(first.thumb).toBeTypeOf('string');
    expect(first.resWidth).toBeTypeOf('number');
    expect(first.resHeight).toBeTypeOf('number');
    expect(new Set(result.items!.map((i) => i.mediaKey)).size).toBe(17);
  });
});

describe('VrseUb and VrseUb_short — dynamic extObj lookup fixtures', () => {
  const full = parseRpcResponse(VrseUb, 'VrseUb') as ItemInfo;
  const short = parseRpcResponse(VrseUbShort, 'VrseUb') as ItemInfo;

  it('parses VrseUb (extObj at index 15) with all fields', () => {
    expect(full.mediaKey).toBe('AF1Qip2mTIZGakCgGqW-3V0rvMUJ6FAqKuPZZmupWZRs');
    expect(full.dedupKey).toBe('qMF1xbKBxkHJhzLPoPlvv8sPPydb');
    expect(full.resWidth).toBe(1440);
    expect(full.resHeight).toBe(1080);
    expect(full.timestamp).toBe(1576201641000);
    expect(full.creationTimestamp).toBe(1769777938628);
    expect(full.isPartialUpload).toBe(false);
    expect(full.takesUpSpace).toBe(false);
    expect(full.isOriginalQuality).toBe(true);
    expect(full.isFavorite).toBe(false);
    expect(full.savedToYourPhotos).toBe(true);
    expect(full.duration).toBe(2084);
    expect(full.isLivePhoto).toBe(false);
    expect(full.downloadUrl).toBe('https://anon-google-url.example.com/ANON_595');
  });

  it('parses VrseUb_short (extObj at index 9) identically for extension fields', () => {
    expect(short.mediaKey).toBe(full.mediaKey);
    expect(short.dedupKey).toBe(full.dedupKey);
    expect(short.takesUpSpace).toBe(false);
    expect(short.isOriginalQuality).toBe(true);
    expect(short.isFavorite).toBe(false);
    expect(short.duration).toBe(2084);
    expect(short.savedToYourPhotos).toBe(true);
  });

  it('finds extObj dynamically regardless of position and known key', () => {
    const trashPayload = [
      ['MK_TRASH', ['thumb', 800, 600], 1000, 'DK_TRASH', 0, 2000, { '225032867': [999999] }],
    ];
    const parsed = parseRpcResponse(trashPayload, 'VrseUb') as ItemInfo;
    expect(parsed.trashTimestamp).toBe(999999);
    expect(parsed.takesUpSpace).toBeNull();
    expect(parsed.isOriginalQuality).toBeNull();
    expect(parsed.savedToYourPhotos).toBe(false);
  });
});

describe('fDcn4b — itemInfoExt fixture', () => {
  const result = parseRpcResponse(fDcn4b, 'fDcn4b') as ItemInfoExt;

  it('parses extended item info, source tuple, geo, owner, and albums', () => {
    expect(result.mediaKey).toBe('AF1Qip2mTIZGakCgGqW-3V0rvMUJ6FAqKuPZZmupWZRs');
    expect(result.dedupKey).toBe('qMF1xbKBxkHJhzLPoPlvv8sPPydb');
    expect(result.fileName).toBe('file_286.mov');
    expect(result.resWidth).toBe(1440);
    expect(result.resHeight).toBe(1080);
    expect(result.size).toBe(908786);
    expect(result.timestamp).toBe(1576201641000);
    expect(result.timezoneOffset).toBe(-18000000);
    expect(result.source).toHaveLength(2);
    expect(result.geoLocation?.coordinates).toEqual([407696000, -739964000]);
    expect(result.geoLocation?.name).toBe('TestUser5');
    expect(result.owner?.actorId).toBeTypeOf('string');
    expect(result.takesUpSpace === null || typeof result.takesUpSpace === 'boolean').toBe(true);
    expect(result.isOriginalQuality === null || typeof result.isOriginalQuality === 'boolean').toBe(true);
    expect(typeof result.savedToYourPhotos).toBe('boolean');
    expect(result.albums).toBeInstanceOf(Array);
    expect(result.albums!.length).toBeGreaterThan(0);
  });
});

describe('EWgK9e — bulkMediaInfo fixture', () => {
  const result = parseRpcResponse(EWgK9e, 'EWgK9e') as BulkMediaInfo[];

  it('parses 16 unique bulk info items', () => {
    expect(result).toHaveLength(16);
    expect(new Set(result.map((i) => i.mediaKey)).size).toBe(16);
    expect(result[0]!.fileName).toBe('file_164.mp4');
    expect(result[0]!.size).toBe(39680079);
    expect(result[0]!.takesUpSpace).toBe(false);
    expect(result[0]!.isOriginalQuality).toBe(true);
  });
});

describe('dnv2s and dnv2s_pending — downloadTokenCheck fixtures', () => {
  it('parses completed download token', () => {
    const result = parseRpcResponse(dnv2s, 'dnv2s') as DownloadTokenCheck;
    expect(result.fileName).toBe('file_0.zip');
    expect(result.downloadUrl).toBe('https://doc-export.googleusercontent.com/download/ANON_1');
    expect(result.downloadSize).toBe(8295635);
    expect(result.unzippedSize).toBe(8293971);
  });

  it('returns undefined fields for pending download token', () => {
    const result = parseRpcResponse(dnv2sPending, 'dnv2s') as DownloadTokenCheck;
    expect(result.fileName).toBeUndefined();
    expect(result.downloadUrl).toBeUndefined();
    expect(result.downloadSize).toBeUndefined();
    expect(result.unzippedSize).toBeUndefined();
  });
});

describe('EzwWhf — storageQuota fixture', () => {
  const result = parseRpcResponse(EzwWhf, 'EzwWhf') as StorageQuota;

  it('parses storage quota numbers accurately', () => {
    expect(result.totalUsed).toBe(5217349942);
    expect(result.totalAvailable).toBe(16106127360);
    expect(result.usedByGPhotos).toBe(133544244);
    expect(result.totalAvailable!).toBeGreaterThanOrEqual(result.totalUsed!);
    expect(result.usedByGPhotos!).toBeLessThanOrEqual(result.totalUsed!);
  });
});

describe('swbisb — remoteMatches fixture', () => {
  const result = parseRpcResponse(swbisb, 'swbisb') as RemoteMatch[];

  it('parses 4 remote matches with hash, mediaKey, thumb, and timestamps', () => {
    expect(result).toHaveLength(4);
    for (const match of result) {
      expect(match.hash).toBeTypeOf('string');
      expect(match.mediaKey).toBeTypeOf('string');
      expect(match.thumb).toBeTypeOf('string');
      expect(match.resWidth).toBeTypeOf('number');
      expect(match.resHeight).toBeTypeOf('number');
      expect(match.timestamp).toBeTypeOf('number');
      expect(match.dedupKey).toBeTypeOf('string');
    }
  });
});

describe('explicit null-flag semantics for takesUpSpace and isOriginalQuality', () => {
  it('preserves null vs boolean flags in EWgK9e', () => {
    const rows = [
      ['k-null', [null, null, '', 'a.jpg', null, null, 0, 0, 0, 100, [null, null, null]]],
      ['k-consuming-saver', [null, null, '', 'b.jpg', null, null, 0, 0, 0, 200, [1, 150, 1]]],
      ['k-free-orig', [null, null, '', 'c.jpg', null, null, 0, 0, 0, 300, [2, 0, 2]]],
      ['k-missing-block', [null, null, '', 'd.jpg', null, null, 0, 0, 0, 400]],
    ];
    const parsed = parseRpcResponse(rows, 'EWgK9e') as BulkMediaInfo[];
    expect(parsed[0]!.takesUpSpace).toBeNull();
    expect(parsed[0]!.isOriginalQuality).toBeNull();

    expect(parsed[1]!.takesUpSpace).toBe(true);
    expect(parsed[1]!.spaceTaken).toBe(150);
    expect(parsed[1]!.isOriginalQuality).toBe(false);

    expect(parsed[2]!.takesUpSpace).toBe(false);
    expect(parsed[2]!.spaceTaken).toBe(0);
    expect(parsed[2]!.isOriginalQuality).toBe(true);

    expect(parsed[3]!.takesUpSpace).toBeNull();
    expect(parsed[3]!.isOriginalQuality).toBeNull();
  });

  it('preserves null vs boolean flags in fDcn4b', () => {
    const rootNull: unknown[] = new Array(32).fill(null);
    rootNull[0] = 'mk1';
    rootNull[30] = [null, null, null];
    const pNull = parseRpcResponse([rootNull], 'fDcn4b') as ItemInfoExt;
    expect(pNull.takesUpSpace).toBeNull();
    expect(pNull.isOriginalQuality).toBeNull();

    const rootKnown: unknown[] = new Array(32).fill(null);
    rootKnown[0] = 'mk2';
    rootKnown[30] = [1, 4096, 2];
    const pKnown = parseRpcResponse([rootKnown], 'fDcn4b') as ItemInfoExt;
    expect(pKnown.takesUpSpace).toBe(true);
    expect(pKnown.spaceTaken).toBe(4096);
    expect(pKnown.isOriginalQuality).toBe(true);
  });

  it('preserves null vs boolean flags in VrseUb', () => {
    const payloadNull = [['mk1', null, 1, 'dk1', 0, 2, { '318563170': [[null, null, null]] }]];
    const pNull = parseRpcResponse(payloadNull, 'VrseUb') as ItemInfo;
    expect(pNull.takesUpSpace).toBeNull();
    expect(pNull.isOriginalQuality).toBeNull();

    const payloadTrue = [['mk2', null, 1, 'dk2', 0, 2, { '318563170': [[1, 900, 2]] }]];
    const pTrue = parseRpcResponse(payloadTrue, 'VrseUb') as ItemInfo;
    expect(pTrue.takesUpSpace).toBe(true);
    expect(pTrue.spaceTaken).toBe(900);
    expect(pTrue.isOriginalQuality).toBe(true);
  });
});

describe('malformed and sparse inputs resilience', () => {
  it('safely parses malformed items without throwing across all 14 read RPCs', () => {
    const sparse = [null, undefined, [], [null], [123, 'bad', {}]];
    const readRpcs = [
      'lcxiM',
      'nMFwOc',
      'EzkLib',
      'F2A0H',
      'Z5xsfc',
      'snAcKc',
      'e9T5je',
      'zy0IHe',
      'VrseUb',
      'fDcn4b',
      'EWgK9e',
      'dnv2s',
      'EzwWhf',
      'swbisb',
    ];
    for (const rpcid of readRpcs) {
      expect(() => parseRpcResponse(sparse, rpcid)).not.toThrow();
    }
  });

  it('handles non-array permissions / flags safely in lcxiM and fDcn4b', () => {
    const badLcxiM = [[['mk1', null, 100, 'dk1', 0, 200, null, ['not-an-array', [27]]]]];
    const timeline = parseRpcResponse(badLcxiM, 'lcxiM') as LibraryTimelinePage;
    expect(timeline.items![0]!.isOwned).toBe(false);

    const badFdcn4b = [['mk1', null, null, null, null, null, null, null, null, null, null, null, 'not-array']];
    const ext = parseRpcResponse([badFdcn4b], 'fDcn4b') as ItemInfoExt;
    expect(ext.savedToYourPhotos).toBe(false);
    expect(ext.source).toEqual([null, null]);
  });
});
