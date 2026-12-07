import { PhotosApiClient } from '../api/client';
import { ToolboxCore } from '../engine/core';
import { filterMediaSinglePass } from '../engine/filters';
import {
  maxSimilarDistance,
  popcount32,
  wordsToHex,
} from '../engine/similarity';
import { setSessionOverride } from '../env/session';
import { LibraryIndexStore } from '../storage/idb-index';
import type { Album, Filter, MediaItem, StorageQuota } from '../types';
import { ToolboxApp } from '../ui/app';
import { RingLog } from '../ui/ring-log';

declare const __GPTB_VERSION__: string | undefined;

// Fast deterministic xorshift32 PRNG for reproducible 50,000-item showcase libraries
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

const LOCATIONS: ReadonlyArray<{ name: string; lat: number; lng: number }> = [
  { name: 'Sydney, Australia', lat: -33.8688, lng: 151.2093 },
  { name: 'Melbourne, Australia', lat: -37.8136, lng: 144.9631 },
  { name: 'Tokyo, Japan', lat: 35.6762, lng: 139.6503 },
  { name: 'Kyoto, Japan', lat: 35.0116, lng: 135.7681 },
  { name: 'Dhaka, Bangladesh', lat: 23.8103, lng: 90.4125 },
  { name: 'San Francisco, USA', lat: 37.7749, lng: -122.4194 },
  { name: 'London, UK', lat: 51.5074, lng: -0.1278 },
  { name: 'Paris, France', lat: 48.8566, lng: 2.3522 },
  { name: 'Queenstown, New Zealand', lat: -45.0312, lng: 168.6626 },
  { name: 'Singapore', lat: 1.3521, lng: 103.8198 },
];

const ALBUM_TITLES = [
  'Sydney Harbour & Coast',
  'Japan Autumn Trip',
  'Family Celebrations',
  'Screenshots Archive',
  '4K Drone Footage',
  'Work Whiteboards',
  'Street Photography',
  'Food & Coffee',
  'Pets & Wildlife',
  'Receipts & Documents',
  'Concert Nights',
  'Road Trip Great Ocean Road',
  'Night Sky & Astro',
  'Home Renovation',
  'Design Inspiration',
  'Shared: Weekend Hike',
  'Shared: Conference 2025',
  'Shared: Family Reunion',
  'Shared: Beach Day',
  'Shared: Ski Trip',
];

function generateSyntheticLibrary(count = 50_000): {
  items: MediaItem[];
  albums: Album[];
  albumMembership: Map<string, Set<string>>;
  totalBytes: number;
  duplicateCount: number;
  quota: StorageQuota;
} {
  const rng = makeRng(0x5074_0b01);
  const now = Date.now();
  const nowDate = new Date(now);
  const nowYear = nowDate.getUTCFullYear();
  const nowMonth = nowDate.getUTCMonth();

  // Build 12 calendar-month UTC windows with a realistic accelerating video burn-rate
  const monthWeights = [0.58, 0.62, 0.66, 0.70, 0.74, 0.78, 0.84, 0.90, 0.96, 1.26, 1.42, 1.58];
  const totalMonthWeight = monthWeights.reduce((acc, w) => acc + w, 0);
  const cumulativeMonthWeights: number[] = [];
  const monthWindows: Array<{ start: number; end: number; videoRate: number; fourKRate: number }> = [];
  let accW = 0;
  for (let m = 0; m < 12; m++) {
    accW += monthWeights[m] / totalMonthWeight;
    cumulativeMonthWeights.push(accW);
    const offset = 11 - m;
    const start = Date.UTC(nowYear, nowMonth - offset, 1);
    const nextStart = Date.UTC(nowYear, nowMonth - offset + 1, 1);
    const end = offset === 0 ? Math.max(start, now - 60_000) : nextStart - 1000;
    monthWindows.push({
      start,
      end,
      videoRate: 0.11 + (m / 11) * 0.12,
      fourKRate: m >= 9 ? 0.56 : 0.38,
    });
  }
  const twelveMonthsStart = monthWindows[0].start;
  const olderSpanMs = 5 * 365 * 24 * 3600 * 1000;

  const items: MediaItem[] = new Array(count);
  let totalBytes = 0;
  let consumingBytes = 0;
  let duplicateCount = 0;

  // Deterministic album membership across all 20 albums (~3,100 items, incl. shared quota hogs)
  const albumMembership = new Map<string, Set<string>>();
  for (let a = 0; a < ALBUM_TITLES.length; a++) {
    albumMembership.set(`ALB_DEMO_${a}`, new Set<string>());
  }

  // Pre-seed 400 burst-shot duplicate bases so similarity & exact duplicate filters showcase real clusters
  const dupClusterCount = 400;
  const clusterWordA = new Uint32Array(dupClusterCount);
  const clusterWordB = new Uint32Array(dupClusterCount);
  for (let c = 0; c < dupClusterCount; c++) {
    clusterWordA[c] = (rng() * 0x100000000) >>> 0;
    clusterWordB[c] = (rng() * 0x100000000) >>> 0;
  }

  for (let i = 0; i < count; i++) {
    const r = rng();
    const inRecentYear = rng() < 0.36;
    let ts: number;
    let videoRate = 0.11;
    let fourKRate = 0.36;
    if (inRecentYear) {
      const pick = rng();
      let m = 11;
      for (let k = 0; k < 12; k++) {
        if (pick <= cumulativeMonthWeights[k]) {
          m = k;
          break;
        }
      }
      const win = monthWindows[m];
      ts = Math.floor(win.start + rng() * Math.max(1, win.end - win.start));
      videoRate = win.videoRate;
      fourKRate = win.fourKRate;
    } else {
      ts = Math.floor(twelveMonthsStart - 1000 - rng() * olderSpanMs);
    }

    let isVideo = r < videoRate;
    const isLive = !isVideo && r < videoRate + 0.08;
    const isScreenshot = !isVideo && !isLive && r < videoRate + 0.22;
    const isArchived = rng() < 0.08;
    let isFavorite = rng() < 0.06;
    let isOwned = rng() > 0.07;
    let takesUpSpace = inRecentYear ? rng() < 0.82 : rng() < 0.58;
    let isOriginalQuality = takesUpSpace ? rng() < 0.74 : rng() < 0.35;
    const isPartialUpload = rng() < 0.004;

    let createdTs = ts + Math.floor(rng() * 3600_000);
    const dateObj = new Date(ts);
    const y = dateObj.getUTCFullYear();
    const mo = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
    const da = String(dateObj.getUTCDate()).padStart(2, '0');
    const hh = String(dateObj.getUTCHours()).padStart(2, '0');
    const mm = String(dateObj.getUTCMinutes()).padStart(2, '0');
    const ss = String(dateObj.getUTCSeconds()).padStart(2, '0');

    let fileName: string;
    let size: number;
    let resWidth: number;
    let resHeight: number;
    let duration: number | undefined;

    if (isVideo) {
      fileName = `PXL_${y}${mo}${da}_${hh}${mm}${ss}.mp4`;
      size = Math.floor((10 + rng() * 115) * 1024 * 1024);
      resWidth = rng() < fourKRate ? 3840 : 1920;
      resHeight = resWidth === 3840 ? 2160 : 1080;
      duration = Math.floor((4 + rng() * 210) * 1000);
    } else if (isScreenshot) {
      fileName = `Screenshot_${y}-${mo}-${da}-${hh}-${mm}-${ss}.png`;
      size = Math.floor((220 + rng() * 2600) * 1024);
      resWidth = 1440;
      resHeight = 3088;
    } else {
      const prefix = rng() < 0.5 ? 'PXL' : 'IMG';
      const ext = rng() < 0.15 ? 'heic' : 'jpg';
      fileName = `${prefix}_${y}${mo}${da}_${hh}${mm}${ss}.${ext}`;
      size = Math.floor((1.1 + rng() * 14.5) * 1024 * 1024);
      resWidth = rng() < 0.65 ? 4080 : 3024;
      resHeight = rng() < 0.65 ? 3072 : 4032;
    }

    const hasGeo = rng() < 0.66;
    const loc = hasGeo ? LOCATIONS[Math.floor(rng() * LOCATIONS.length)] : undefined;
    let geoLocation = loc
      ? {
          name: loc.name,
          coordinates: [
            loc.lat + (rng() - 0.5) * 0.12,
            loc.lng + (rng() - 0.5) * 0.12,
          ] as [number, number],
        }
      : undefined;
    let descriptionFull = i % 11 === 0 ? `Captured in ${loc?.name ?? 'studio'} — demo metadata` : '';

    // Assign perceptual hash (and inject near-duplicates & exact duplicates with rich merge metadata)
    let w0 = (rng() * 0x100000000) >>> 0;
    let w1 = (rng() * 0x100000000) >>> 0;
    let dedupKey = `dk_${i.toString(36)}`;
    const mediaKey = `AF1QipDemo${i.toString(36).padStart(8, '0')}`;

    if (i < dupClusterCount * 4) {
      const cid = Math.floor(i / 4);
      const member = i % 4;
      w0 = clusterWordA[cid];
      w1 = clusterWordB[cid];

      if (member === 0) {
        if (cid === 0) {
          // Flagship 148 MB 4K video duplicate so Canary cluster #1 always shows full metadata union
          isVideo = true;
          fileName = `PXL_${y}${mo}${da}_${hh}${mm}${ss}_HARBOUR_4K.mp4`;
          size = 148 * 1024 * 1024;
          resWidth = 3840;
          resHeight = 2160;
          duration = 142_000;
          takesUpSpace = true;
          isOriginalQuality = true;
          isFavorite = false;
          descriptionFull = '';
          geoLocation = undefined;
        } else if (cid < 60) {
          // Tier 1 (60 pairs): leader is guaranteed winner with empty caption & missing album
          takesUpSpace = true;
          isOriginalQuality = true;
          isFavorite = false;
          descriptionFull = '';
          if (cid % 2 === 0) geoLocation = undefined;
        } else if (cid < 110) {
          // Tier 2 (50 pairs): leader carries caption & album, while exact dup carries Favorite
          takesUpSpace = true;
          isOriginalQuality = true;
          isFavorite = false;
          descriptionFull = `Family archive memory in ${loc?.name ?? 'Tokyo, Japan'} — preserved caption #${cid}`;
          albumMembership.get(`ALB_DEMO_${cid % 15}`)?.add(mediaKey);
        } else if (cid < 155) {
          // Tier 3 (45 pairs): leader has empty description & isFavorite=false; dup carries desc + favorite + album
          takesUpSpace = true;
          isOriginalQuality = true;
          isFavorite = false;
          descriptionFull = '';
        }
      } else {
        // Flip 1..2 bits for realistic near-duplicate burst shot
        w0 ^= 1 << (member * 5);
        if (member === 3) {
          const leader = items[cid * 4];
          if (leader) {
            fileName = leader.fileName ?? fileName;
            size = leader.size ?? size;
            resWidth = leader.resWidth ?? resWidth;
            resHeight = leader.resHeight ?? resHeight;
            duration = leader.duration;
            ts = leader.timestamp;
            createdTs = leader.creationTimestamp;
            takesUpSpace = leader.takesUpSpace ?? true;
            isOriginalQuality = leader.isOriginalQuality ?? true;
            dedupKey = `dk_dup_${cid.toString(36)}`;

            if (cid === 0) {
              isFavorite = false;
              descriptionFull = '4K aerial sunset over Sydney Harbour — annotated master caption';
              geoLocation = { name: 'Sydney, Australia', coordinates: [-33.8688, 151.2093] };
              albumMembership.get('ALB_DEMO_4')?.add(mediaKey);
            } else if (cid < 60) {
              // Loser carries rich caption, album membership, and GPS for winner metadata union
              isFavorite = false;
              const fallbackLoc = LOCATIONS[cid % LOCATIONS.length];
              descriptionFull = `Captured in ${fallbackLoc.name} — curated album caption #${cid}`;
              geoLocation = { name: fallbackLoc.name, coordinates: [fallbackLoc.lat, fallbackLoc.lng] };
              albumMembership.get(`ALB_DEMO_${cid % 15}`)?.add(mediaKey);
            } else if (cid < 110) {
              // Favorited copy ranks winner in compareItemQuality & inherits leader's caption + album
              isFavorite = true;
              descriptionFull = '';
            } else if (cid < 155) {
              isFavorite = true;
              const fallbackLoc = LOCATIONS[cid % LOCATIONS.length];
              descriptionFull = `Starred duplicate from ${fallbackLoc.name} — shared album note #${cid}`;
              albumMembership.get(`ALB_DEMO_${cid % 15}`)?.add(mediaKey);
            }
          }
        }
        duplicateCount++;
      }
    } else if (i < dupClusterCount * 4 + 2_950) {
      // Assign ~2,950 non-duplicate items deterministically across the 20 albums
      const rel = i - dupClusterCount * 4;
      if (rel < 1_650) {
        // Private albums ALB_DEMO_0..14 (~110 items each)
        albumMembership.get(`ALB_DEMO_${rel % 15}`)?.add(mediaKey);
      } else {
        // Shared albums ALB_DEMO_15..19 (~260 items each, with cross-album overlap & non-owned quota hogs)
        const sharedRel = rel - 1_650;
        const primaryShared = 15 + (sharedRel % 5);
        albumMembership.get(`ALB_DEMO_${primaryShared}`)?.add(mediaKey);
        if (sharedRel % 14 === 0) {
          const secondaryShared = 15 + ((sharedRel + 1) % 5);
          albumMembership.get(`ALB_DEMO_${secondaryShared}`)?.add(mediaKey);
        }
        // Make shared albums showcase realistic quota hogs (consuming + non-owned original quality)
        if (sharedRel % 10 < 8) {
          takesUpSpace = true;
          isOriginalQuality = sharedRel % 4 !== 0;
        }
        if (sharedRel % 10 < 4) {
          isOwned = false;
        }
      }
    }

    const spaceTaken = takesUpSpace ? size : 0;
    totalBytes += size;
    consumingBytes += spaceTaken;

    items[i] = {
      mediaKey,
      dedupKey,
      timestamp: ts,
      creationTimestamp: createdTs,
      timezoneOffset: 36_000_000,
      resWidth,
      resHeight,
      duration,
      isLivePhoto: isLive,
      livePhotoDuration: isLive ? 1800 : undefined,
      isArchived,
      isFavorite,
      isOwned,
      isPartialUpload,
      fileName,
      descriptionFull,
      size,
      takesUpSpace,
      spaceTaken,
      isOriginalQuality,
      enrichedAt: now,
      dHashHex: wordsToHex(new Uint32Array([w0, w1])),
      geoLocation,
    };
  }

  // Sort newest first just like Google Photos timeline
  items.sort((a, b) => b.timestamp - a.timestamp);

  const albums: Album[] = ALBUM_TITLES.map((title, idx) => {
    const albumKey = `ALB_DEMO_${idx}`;
    return {
      mediaKey: albumKey,
      title,
      itemCount: albumMembership.get(albumKey)?.size ?? 0,
      isShared: title.startsWith('Shared:'),
      creationTimestamp: now - (idx + 1) * 30 * 24 * 3600 * 1000,
    };
  });

  const quota: StorageQuota = {
    usedByGPhotos: consumingBytes,
    totalUsed: Math.floor(consumingBytes * 1.09),
    totalAvailable: Math.max(Math.floor(consumingBytes * 1.28), 200 * 1024 * 1024 * 1024),
  };

  return { items, albums, albumMembership, totalBytes, duplicateCount, quota };
}

function formatExifWallTime(tsMs: number, tzOffsetSec: number): string {
  const d = new Date(tsMs + tzOffsetSec * 1000);
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${y}:${mo}:${da} ${hh}:${mm}:${ss}`;
}

function buildSampleTakeoutJson(items: readonly MediaItem[]): string {
  const nameCounts = new Map<string, number>();
  for (let i = 0; i < items.length; i++) {
    const fn = items[i].fileName?.trim().toLowerCase();
    if (fn) nameCounts.set(fn, (nameCounts.get(fn) ?? 0) + 1);
  }

  const picked: MediaItem[] = [];
  let missingDescItem: MediaItem | undefined;
  for (let i = 0; i < items.length && (picked.length < 10 || !missingDescItem); i++) {
    const it = items[i];
    const fn = it.fileName?.trim();
    if (!fn || (nameCounts.get(fn.toLowerCase()) ?? 0) !== 1) continue;
    if (!Number.isFinite(it.timestamp) || it.timestamp <= 0) continue;
    if (!missingDescItem && (!it.descriptionFull || it.descriptionFull.trim().length === 0) && picked.length >= 10) {
      missingDescItem = it;
      continue;
    }
    if (picked.length < 10) {
      picked.push(it);
    }
  }

  const tzSec = 36_000; // +10:00 matching synthetic timezoneOffset (36_000_000 ms)
  const shiftDeltasSec = [
    -3 * 3600,
    -2 * 86_400,
    -14 * 86_400,
    -45 * 86_400,
    -90 * 86_400,
    -180 * 86_400,
    -240 * 86_400,
    -365 * 86_400,
  ];

  const entries: Array<Record<string, unknown>> = [];

  // 8 entries with shifted DateTimeOriginal mismatches
  for (let k = 0; k < 8 && k < picked.length; k++) {
    const it = picked[k];
    const correctedMs = it.timestamp + shiftDeltasSec[k] * 1000;
    const year = new Date(correctedMs).getUTCFullYear();
    const record: Record<string, unknown> = {
      SourceFile: `Takeout/Google Photos/Photos from ${year}/${it.fileName}`,
      FileName: it.fileName,
      DateTimeOriginal: formatExifWallTime(correctedMs, tzSec),
      OffsetTimeOriginal: '+10:00',
    };
    if (!it.geoLocation) {
      record.GPSLatitude = -33.8688;
      record.GPSLongitude = 151.2093;
    }
    entries.push(record);
  }

  // 2 entries already matching cloud timestamps
  for (let k = 8; k < 10 && k < picked.length; k++) {
    const it = picked[k];
    const year = new Date(it.timestamp).getUTCFullYear();
    entries.push({
      SourceFile: `Takeout/Google Photos/Photos from ${year}/${it.fileName}`,
      FileName: it.fileName,
      DateTimeOriginal: formatExifWallTime(it.timestamp, tzSec),
      OffsetTimeOriginal: '+10:00',
    });
  }

  // 1 entry matching timestamp with missing cloud description (backfill candidate)
  if (missingDescItem) {
    const year = new Date(missingDescItem.timestamp).getUTCFullYear();
    entries.push({
      SourceFile: `Takeout/Google Photos/Photos from ${year}/${missingDescItem.fileName}`,
      FileName: missingDescItem.fileName,
      DateTimeOriginal: formatExifWallTime(missingDescItem.timestamp, tzSec),
      OffsetTimeOriginal: '+10:00',
      ImageDescription: 'Restored EXIF caption from Takeout sidecar — Sydney Harbour twilight',
    });
  }

  // 1 unmatched local-only file
  entries.push({
    SourceFile: 'Takeout/Google Photos/Photos from 2019/IMG_20190814_UNMATCHED_TAKEOUT.jpg',
    FileName: 'IMG_20190814_UNMATCHED_TAKEOUT.jpg',
    DateTimeOriginal: '2019:08:14 18:42:10',
    OffsetTimeOriginal: '+10:00',
    ImageDescription: 'Local Takeout file not present in Google Photos cloud library',
  });

  return JSON.stringify(entries, null, 2);
}

/**
 * Legacy multi-pass filter mirroring GPTK v3.3.1 (separate array scan + object clone per filter)
 * used for transparent in-browser head-to-head benchmarking on the visitor's own CPU.
 */
function legacyGptkMultiPassFilter(items: MediaItem[], filter: Filter): MediaItem[] {
  let out = items.map((x) => ({ ...x }));
  if (filter.owned === 'true') out = out.filter((i) => i.isOwned !== false);
  if (filter.archived === 'false') out = out.filter((i) => i.isArchived !== true);
  if (filter.type === 'image') out = out.filter((i) => !i.duration && !i.isLivePhoto);
  if (filter.hasLocation === 'true') out = out.filter((i) => Boolean(i.geoLocation?.coordinates?.length));
  if (filter.minWidth) {
    const mw = Number(filter.minWidth);
    out = out.filter((i) => typeof i.resWidth === 'number' && i.resWidth >= mw);
  }
  if (filter.space === 'consuming') out = out.filter((i) => i.takesUpSpace === true);
  if (filter.quality === 'original') out = out.filter((i) => i.isOriginalQuality === true);
  if (filter.lowerBoundarySize) {
    const lo = Number(filter.lowerBoundarySize);
    out = out.filter((i) => typeof i.size === 'number' && i.size >= lo);
  }
  if (filter.fileNameRegex) {
    const re = new RegExp(filter.fileNameRegex);
    out = out.filter((i) => re.test(i.fileName ?? ''));
  }
  return out;
}

/**
 * O(n^2) brute-force leader clustering for live in-browser comparison against MIH.
 */
function bruteForceCluster64(words: Uint32Array, count: number, maxDist: number): number {
  const leaders: number[] = [];
  const counts: number[] = [];
  for (let i = 0; i < count; i++) {
    const a0 = words[i * 2];
    const a1 = words[i * 2 + 1];
    let matched = -1;
    for (let g = 0; g < leaders.length; g++) {
      const li = leaders[g];
      const d = popcount32(a0 ^ words[li * 2]) + popcount32(a1 ^ words[li * 2 + 1]);
      if (d <= maxDist) {
        matched = g;
        break;
      }
    }
    if (matched !== -1) {
      counts[matched]++;
    } else {
      leaders.push(i);
      counts.push(1);
    }
  }
  let multi = 0;
  for (let g = 0; g < counts.length; g++) {
    if (counts[g] > 1) multi++;
  }
  return multi;
}

async function initDemo(): Promise<void> {
  const version = typeof __GPTB_VERSION__ === 'string' ? __GPTB_VERSION__ : '2.0.1';

  setSessionOverride({
    account: 'demo@photos.sandbox',
    at: 'demo-token',
    'f.sid': '123456',
    bl: 'boq_photosuiserver_demo',
    path: '/',
    pathname: '/',
  });

  const { items, albums, albumMembership, totalBytes, duplicateCount, quota } =
    generateSyntheticLibrary(50_000);
  const sampleTakeoutJson = buildSampleTakeoutJson(items);
  const byMediaKey = new Map(items.map((it) => [it.mediaKey, it]));

  const store = new LibraryIndexStore('demo@photos.sandbox', { forceMemory: true });
  await store.init();
  await store.putMediaBatch(items);
  await store.putAlbums(albums);
  await store.setMeta('lastFullSyncAt', Date.now());
  await store.setMeta('lastDeltaSyncAt', Date.now());

  // Mock PhotosApiClient backed by our synthetic dataset so every action works harmlessly in sandbox
  const api = new PhotosApiClient();
  api.getAlbums = async () => ({ items: albums });
  api.getStorageQuota = async () => quota;
  api.getAlbumPage = async (albumKey) => {
    const memberKeys = albumMembership.get(albumKey);
    const albumItems = memberKeys
      ? Array.from(memberKeys)
          .map((k) => byMediaKey.get(k))
          .filter((it): it is MediaItem => it !== undefined)
      : items.slice(0, 120);
    return {
      mediaKey: albumKey,
      title: albums.find((a) => a.mediaKey === albumKey)?.title ?? 'Demo Album',
      items: albumItems,
    };
  };
  api.getTrashItems = async () => ({ items: items.slice(0, 35) });
  api.getFavoriteItems = async () => ({ items: items.filter((i) => i.isFavorite).slice(0, 500) });
  api.search = async (q) => {
    const lower = q.toLowerCase();
    return {
      items: items.filter(
        (i) =>
          (i.fileName ?? '').toLowerCase().includes(lower) ||
          (i.geoLocation?.name ?? '').toLowerCase().includes(lower),
      ),
    };
  };
  api.getSharedLinks = async () => ({ items: [{ mediaKey: 'SL_1', linkId: 'ALB_DEMO_15', itemCount: 120 }] });
  api.createAlbum = async (name) => `ALB_NEW_${name.replace(/\W+/g, '_')}`;
  const okStub = async () => ({ ok: true });
  const stubMethods = [
    'addItemsToAlbum', 'addItemsToSharedAlbum', 'removeItemsFromAlbum', 'removeItemsFromSharedAlbum',
    'setAlbumItemOrder', 'moveItemsToTrash', 'restoreFromTrash', 'setArchive', 'setFavorite',
    'moveToLockedFolder', 'removeFromLockedFolder', 'setItemGeoData', 'deleteItemGeoData',
  ] as const satisfies ReadonlyArray<keyof PhotosApiClient>;
  for (const method of stubMethods) {
    (api as unknown as Record<string, () => Promise<{ ok: boolean }>>)[method] = okStub;
  }
  const byDedupKey = new Map(items.map((it) => [it.dedupKey, it]));
  api.getItemInfo = async (mediaKey) => {
    const it = byMediaKey.get(mediaKey);
    return {
      mediaKey,
      dedupKey: it?.dedupKey,
      timestamp: it?.timestamp,
      timezoneOffset: it?.timezoneOffset,
      creationTimestamp: it?.creationTimestamp,
      resWidth: it?.resWidth,
      resHeight: it?.resHeight,
      descriptionFull: it?.descriptionFull,
    };
  };
  api.getItemInfoExt = async (mediaKey) => {
    const it = byMediaKey.get(mediaKey);
    return {
      mediaKey,
      dedupKey: it?.dedupKey,
      fileName: it?.fileName,
      descriptionFull: it?.descriptionFull,
      timestamp: it?.timestamp,
      timezoneOffset: it?.timezoneOffset,
      creationTimestamp: it?.creationTimestamp,
      size: it?.size,
      takesUpSpace: it?.takesUpSpace,
      spaceTaken: it?.spaceTaken,
      isOriginalQuality: it?.isOriginalQuality,
      source: [null, null],
    };
  };
  api.getPartnerSharedMedia = async () => ({
    items: items
      .filter((i) => i.isOwned === false)
      .slice(0, 120)
      .map((i) => ({ ...i, isLivePhoto: Boolean(i.isLivePhoto) })),
  });
  api.setItemsTimestamp = async (entries) => {
    for (const e of entries) {
      const it = byDedupKey.get(e.dedupKey);
      if (it) {
        it.timestamp = e.timestampSec * 1000;
        it.timezoneOffset = e.timezoneSec;
      }
    }
    return { ok: true };
  };
  api.setItemDescription = async () => ({ ok: true });
  api.setItemsDescriptionBatch = async (entries) =>
    entries.map((e) => ({ dedupKey: e.dedupKey, rpcid: 'AQNOFd', ok: true }));
  api.getBatchMediaInfo = async (keys) =>
    keys.map((k) => {
      const it = byMediaKey.get(k);
      return {
        mediaKey: k,
        fileName: it?.fileName,
        descriptionFull: it?.descriptionFull,
        timestamp: it?.timestamp,
        creationTimestamp: it?.creationTimestamp,
        timezoneOffset: it?.timezoneOffset,
        size: it?.size,
        takesUpSpace: it?.takesUpSpace ?? null,
        spaceTaken: it?.spaceTaken,
        isOriginalQuality: it?.isOriginalQuality ?? null,
      };
    });

  const core = new ToolboxCore({
    api,
    store,
    albumMembershipProvider: async () => albumMembership,
  });
  core.attachGlobalApi();

  const app = new ToolboxApp(core, {
    version,
    buildTarget: 'demo-50k',
    demoMode: true,
    sampleTakeoutProvider: () => sampleTakeoutJson,
  });
  app.mount(document.body);

  let mobileStyleEl: HTMLStyleElement | null = null;
  function setMobilePreview(enabled: boolean): void {
    const shadow = app.shadowRoot;
    if (!shadow) return;
    if (enabled) {
      if (!mobileStyleEl) {
        mobileStyleEl = document.createElement('style');
        mobileStyleEl.textContent = `
          .gptb-backdrop { align-items: flex-end !important; padding: 0 !important; }
          .gptb-drawer {
            width: 390px !important;
            max-width: 96vw !important;
            height: 86vh !important;
            border-radius: 22px 22px 0 0 !important;
          }
          .gptb-body { flex-direction: column !important; }
          .gptb-sidebar {
            width: 100% !important;
            flex-direction: row !important;
            overflow-x: auto !important;
            border-right: none !important;
            border-bottom: 1px solid var(--gptb-border) !important;
            padding: 8px !important;
          }
        `;
      }
      if (!mobileStyleEl.parentNode) shadow.appendChild(mobileStyleEl);
    } else if (mobileStyleEl?.parentNode) {
      mobileStyleEl.parentNode.removeChild(mobileStyleEl);
    }
  }

  function runBenchmark() {
    const totalStart = performance.now();

    // 1. 50,000-item multi-filter (8 predicates)
    const benchFilter: Filter = {
      owned: 'true',
      archived: 'false',
      type: 'image',
      hasLocation: 'true',
      minWidth: '3000',
      space: 'consuming',
      quality: 'original',
      lowerBoundarySize: String(5 * 1024 * 1024),
      fileNameRegex: '^PXL_.*\\.jpg$',
      fileNameMatchType: 'include',
    };

    const t0 = performance.now();
    const legacyOut = legacyGptkMultiPassFilter(items, benchFilter);
    const legacyMs = performance.now() - t0;

    const t1 = performance.now();
    const gptbOut = filterMediaSinglePass(items, benchFilter);
    const gptbMs = performance.now() - t1;

    // 2. MIH vs Brute-force 64-bit dHash clustering on 4,000 hashes
    const simCount = 4_000;
    const packed = new Uint32Array(simCount * 2);
    const rngSim = makeRng(9911);
    for (let i = 0; i < simCount; i++) {
      if (i < 600) {
        const base = Math.floor(i / 3) * 3;
        if (i === base) {
          packed[i * 2] = (rngSim() * 0x100000000) >>> 0;
          packed[i * 2 + 1] = (rngSim() * 0x100000000) >>> 0;
        } else {
          packed[i * 2] = packed[base * 2] ^ (1 << ((i % 3) * 7));
          packed[i * 2 + 1] = packed[base * 2 + 1];
        }
      } else {
        packed[i * 2] = (rngSim() * 0x100000000) >>> 0;
        packed[i * 2 + 1] = (rngSim() * 0x100000000) >>> 0;
      }
    }
    const threshold = 0.93;
    const maxDist = maxSimilarDistance(64, threshold);

    const tb0 = performance.now();
    const bruteClusters = bruteForceCluster64(packed, simCount, maxDist);
    const bruteMs = performance.now() - tb0;

    // Synchronous MIH check via fast inline pigeonhole mirror of clusterByMultiIndexHashing
    const tm0 = performance.now();
    const chunkCount = maxDist + 1;
    const buckets: Array<Map<number, number[]>> = Array.from({ length: chunkCount }, () => new Map());
    const bounds: number[] = [];
    for (let c = 0; c <= chunkCount; c++) bounds.push(Math.floor((c * 64) / chunkCount));
    const leaders: number[] = [];
    const counts: number[] = [];
    const checkedBy = new Int32Array(simCount).fill(-1);
    const keys = new Int32Array(chunkCount);
    const readChunk = (idx: number, start: number, end: number): number => {
      const len = end - start;
      const w = start >>> 5;
      const sh = start & 31;
      let val = packed[idx * 2 + w] >>> sh;
      if (sh + len > 32) val |= packed[idx * 2 + w + 1] << (32 - sh);
      return len === 32 ? val >>> 0 : (val & ((1 << len) - 1)) >>> 0;
    };
    for (let i = 0; i < simCount; i++) {
      let match = -1;
      for (let c = 0; c < chunkCount; c++) {
        const k = readChunk(i, bounds[c], bounds[c + 1]);
        keys[c] = k;
        const cand = buckets[c].get(k);
        if (!cand) continue;
        for (let j = 0; j < cand.length; j++) {
          const g = cand[j];
          if (match !== -1 && g >= match) break;
          if (checkedBy[g] === i) continue;
          checkedBy[g] = i;
          const li = leaders[g];
          const d =
            popcount32(packed[i * 2] ^ packed[li * 2]) +
            popcount32(packed[i * 2 + 1] ^ packed[li * 2 + 1]);
          if (d <= maxDist) {
            match = g;
            break;
          }
        }
      }
      if (match !== -1) {
        counts[match]++;
      } else {
        const g = leaders.length;
        leaders.push(i);
        counts.push(1);
        for (let c = 0; c < chunkCount; c++) {
          const list = buckets[c].get(keys[c]);
          if (list) list.push(g);
          else buckets[c].set(keys[c], [g]);
        }
      }
    }
    let mihClusters = 0;
    for (let g = 0; g < counts.length; g++) if (counts[g] > 1) mihClusters++;
    const mihMs = performance.now() - tm0;

    // 3. RingLog vs naive DOM append (10,000 log lines)
    const logCount = 10_000;
    const scratch = document.createElement('div');
    scratch.style.cssText = 'position:fixed;left:-9999px;top:0;width:300px;height:120px;overflow:auto;';
    document.body.appendChild(scratch);
    const tl0 = performance.now();
    for (let i = 0; i < logCount; i++) {
      const d = document.createElement('div');
      d.textContent = `[12:00:00] Processed item ${i}`;
      scratch.appendChild(d);
    }
    const naiveNodes = scratch.childNodes.length;
    const naiveMs = performance.now() - tl0;
    scratch.remove();

    const ring = new RingLog(200);
    const tr0 = performance.now();
    for (let i = 0; i < logCount; i++) {
      ring.push('info', `Processed item ${i}`);
    }
    const retainedNodes = ring.entries().length;
    const ringMs = performance.now() - tr0;

    return {
      filter: {
        gptbMs: Math.max(0.05, gptbMs),
        legacyMs: Math.max(0.05, legacyMs),
        speedup: legacyMs / Math.max(0.05, gptbMs),
        matched: gptbOut.length,
        parity: gptbOut.length === legacyOut.length,
      },
      similarity: {
        mihMs: Math.max(0.05, mihMs),
        bruteMs: Math.max(0.05, bruteMs),
        speedup: bruteMs / Math.max(0.05, mihMs),
        clusters: mihClusters,
        exactParity: mihClusters === bruteClusters,
      },
      ringLog: {
        ringMs: Math.max(0.05, ringMs),
        naiveMs: Math.max(0.05, naiveMs),
        speedup: naiveMs / Math.max(0.05, ringMs),
        retainedNodes,
        naiveNodes,
      },
      totalElapsedMs: performance.now() - totalStart,
    };
  }

  (window as unknown as Record<string, unknown>).GPTB_DEMO = {
    open: () => app.open(),
    close: () => app.close(),
    toggle: () => app.toggle(),
    setMobilePreview,
    runBenchmark,
    sampleTakeoutJson,
    core,
    app,
  };

  window.dispatchEvent(
    new CustomEvent('gptb:demo-ready', {
      detail: {
        itemCount: items.length,
        albumCount: albums.length,
        totalGb: (totalBytes / (1024 * 1024 * 1024)).toFixed(1),
        duplicateCount,
      },
    }),
  );
}

if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void initDemo(), { once: true });
  } else {
    void initDemo();
  }
}
