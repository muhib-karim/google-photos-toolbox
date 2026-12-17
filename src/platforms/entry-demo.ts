import { PhotosApiClient } from '../api/client';
import { ColumnarMediaIndex } from '../engine/columnar-index';
import { ToolboxCore } from '../engine/core';
import { buildAccountSnapshot } from '../engine/multi-account-diff';
import { pad2, pad4 } from '../engine/shared';
import { maxSimilarDistance, popcount32, wordsToHex } from '../engine/similarity';
import { ComputeWorkerPool } from '../engine/worker-pool';
import { setSessionOverride } from '../env/session';
import { LibraryIndexStore } from '../storage/idb-index';
import type { Album, Filter, MediaItem, StorageQuota } from '../types';
import { ToolboxApp } from '../ui/app';
import { RingLog } from '../ui/ring-log';

declare const __GPTB_VERSION__: string | undefined;

const makeRng = (seed: number) => {
  let s = seed >>> 0;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 0x100000000; };
};

const LOCATIONS: ReadonlyArray<readonly [string, number, number]> = [
  ['Sydney, Australia', -33.8688, 151.2093], ['Melbourne, Australia', -37.8136, 144.9631],
  ['Tokyo, Japan', 35.6762, 139.6503], ['Kyoto, Japan', 35.0116, 135.7681],
  ['Dhaka, Bangladesh', 23.8103, 90.4125], ['San Francisco, USA', 37.7749, -122.4194],
  ['London, UK', 51.5074, -0.1278], ['Paris, France', 48.8566, 2.3522],
  ['Queenstown, New Zealand', -45.0312, 168.6626], ['Singapore', 1.3521, 103.8198],
];

const ALBUM_TITLES = [
  'Sydney Harbour & Coast', 'Japan Autumn Trip', 'Family Celebrations', 'Screenshots Archive', '4K Drone Footage',
  'Work Whiteboards', 'Street Photography', 'Food & Coffee', 'Pets & Wildlife', 'Receipts & Documents',
  'Concert Nights', 'Road Trip Great Ocean Road', 'Night Sky & Astro', 'Home Renovation', 'Design Inspiration',
  'Shared: Weekend Hike', 'Shared: Conference 2025', 'Shared: Family Reunion', 'Shared: Beach Day', 'Shared: Ski Trip',
];

function generateSyntheticLibrary(count = 50_000) {
  const rng = makeRng(0x5074_0b01), now = Date.now(), nowDate = new Date(now);
  const nowYear = nowDate.getUTCFullYear(), nowMonth = nowDate.getUTCMonth();

  const monthWeights = [0.58, 0.62, 0.66, 0.70, 0.74, 0.78, 0.84, 0.90, 0.96, 1.26, 1.42, 1.58];
  const totalW = monthWeights.reduce((a, w) => a + w, 0);
  const cumW: number[] = [];
  const windows: Array<{ start: number; end: number; videoRate: number; fourKRate: number }> = [];
  let accW = 0;
  for (let m = 0; m < 12; m++) {
    accW += monthWeights[m] / totalW;
    cumW.push(accW);
    const off = 11 - m, start = Date.UTC(nowYear, nowMonth - off, 1), nextStart = Date.UTC(nowYear, nowMonth - off + 1, 1);
    windows.push({ start, end: off === 0 ? Math.max(start, now - 60_000) : nextStart - 1000, videoRate: 0.11 + (m / 11) * 0.12, fourKRate: m >= 9 ? 0.56 : 0.38 });
  }
  const twelveMonthsStart = windows[0].start, olderSpanMs = 5 * 365 * 86_400_000;

  const items: MediaItem[] = new Array(count);
  let totalBytes = 0, consumingBytes = 0, duplicateCount = 0;
  const albumMembership = new Map(ALBUM_TITLES.map((_, a) => [`ALB_DEMO_${a}`, new Set<string>()]));

  const dupClusters = 400, cWordA = new Uint32Array(dupClusters), cWordB = new Uint32Array(dupClusters);
  for (let c = 0; c < dupClusters; c++) { cWordA[c] = (rng() * 0x100000000) >>> 0; cWordB[c] = (rng() * 0x100000000) >>> 0; }

  for (let i = 0; i < count; i++) {
    const r = rng(), inRecent = rng() < 0.36;
    let ts: number, videoRate = 0.11, fourKRate = 0.36;
    if (inRecent) {
      const pick = rng();
      const m = Math.max(0, cumW.findIndex((w) => pick <= w));
      const win = windows[m === -1 ? 11 : m];
      ts = Math.floor(win.start + rng() * Math.max(1, win.end - win.start));
      videoRate = win.videoRate; fourKRate = win.fourKRate;
    } else ts = Math.floor(twelveMonthsStart - 1000 - rng() * olderSpanMs);

    let isVideo = r < videoRate;
    const isLive = !isVideo && r < videoRate + 0.08;
    const isShot = !isVideo && !isLive && r < videoRate + 0.22;
    const isArchived = rng() < 0.08, isPartialUpload = rng() < 0.004;
    let isFavorite = rng() < 0.06, isOwned = rng() > 0.07;
    let takesUpSpace = inRecent ? rng() < 0.82 : rng() < 0.58;
    let isOriginalQuality = takesUpSpace ? rng() < 0.74 : rng() < 0.35;
    let createdTs = ts + Math.floor(rng() * 3600_000);

    const d = new Date(ts);
    const stamp = `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}_${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`;
    const shotStamp = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}-${pad2(d.getUTCHours())}-${pad2(d.getUTCMinutes())}-${pad2(d.getUTCSeconds())}`;

    let fileName: string, size: number, resWidth: number, resHeight: number, duration: number | undefined;
    if (isVideo) {
      fileName = `PXL_${stamp}.mp4`; size = Math.floor((10 + rng() * 115) * 1048576);
      resWidth = rng() < fourKRate ? 3840 : 1920; resHeight = resWidth === 3840 ? 2160 : 1080;
      duration = Math.floor((4 + rng() * 210) * 1000);
    } else if (isShot) {
      fileName = `Screenshot_${shotStamp}.png`; size = Math.floor((220 + rng() * 2600) * 1024); resWidth = 1440; resHeight = 3088;
    } else {
      fileName = `${rng() < 0.5 ? 'PXL' : 'IMG'}_${stamp}.${rng() < 0.15 ? 'heic' : 'jpg'}`;
      size = Math.floor((1.1 + rng() * 14.5) * 1048576);
      resWidth = rng() < 0.65 ? 4080 : 3024; resHeight = rng() < 0.65 ? 3072 : 4032;
    }

    const loc = rng() < 0.66 ? LOCATIONS[Math.floor(rng() * LOCATIONS.length)] : undefined;
    let geoLocation = loc ? { name: loc[0], coordinates: [loc[1] + (rng() - 0.5) * 0.12, loc[2] + (rng() - 0.5) * 0.12] as [number, number] } : undefined;
    let descriptionFull = i % 11 === 0 ? `Captured in ${loc?.[0] ?? 'studio'} — demo metadata` : '';
    let w0 = (rng() * 0x100000000) >>> 0, w1 = (rng() * 0x100000000) >>> 0;
    let dedupKey = `dk_${i.toString(36)}`;
    const mediaKey = `AF1QipDemo${i.toString(36).padStart(8, '0')}`;

    if (i < dupClusters * 4) {
      const cid = Math.floor(i / 4), member = i % 4;
      w0 = cWordA[cid]; w1 = cWordB[cid];
      if (member === 0) {
        if (cid === 0) {
          isVideo = true; fileName = `PXL_${stamp}_HARBOUR_4K.mp4`; size = 148 * 1048576;
          resWidth = 3840; resHeight = 2160; duration = 142_000;
          takesUpSpace = isOriginalQuality = true; isFavorite = false; descriptionFull = ''; geoLocation = undefined;
        } else if (cid < 155) {
          takesUpSpace = isOriginalQuality = true; isFavorite = false;
          if (cid < 60) { descriptionFull = ''; if (cid % 2 === 0) geoLocation = undefined; }
          else if (cid < 110) { descriptionFull = `Family archive memory in ${loc?.[0] ?? 'Tokyo, Japan'} — preserved caption #${cid}`; albumMembership.get(`ALB_DEMO_${cid % 15}`)?.add(mediaKey); }
          else descriptionFull = '';
        }
      } else {
        w0 ^= 1 << (member * 5);
        if (member === 3) {
          const leader = items[cid * 4];
          if (leader) {
            fileName = leader.fileName ?? fileName; size = leader.size ?? size;
            resWidth = leader.resWidth ?? resWidth; resHeight = leader.resHeight ?? resHeight;
            duration = leader.duration; ts = leader.timestamp; createdTs = leader.creationTimestamp;
            takesUpSpace = leader.takesUpSpace ?? true; isOriginalQuality = leader.isOriginalQuality ?? true;
            dedupKey = `dk_dup_${cid.toString(36)}`;
            const fl = LOCATIONS[cid % LOCATIONS.length];
            if (cid === 0) {
              isFavorite = false; descriptionFull = '4K aerial sunset over Sydney Harbour — annotated master caption';
              geoLocation = { name: 'Sydney, Australia', coordinates: [-33.8688, 151.2093] }; albumMembership.get('ALB_DEMO_4')?.add(mediaKey);
            } else if (cid < 60) {
              isFavorite = false; descriptionFull = `Captured in ${fl[0]} — curated album caption #${cid}`;
              geoLocation = { name: fl[0], coordinates: [fl[1], fl[2]] }; albumMembership.get(`ALB_DEMO_${cid % 15}`)?.add(mediaKey);
            } else if (cid < 110) { isFavorite = true; descriptionFull = ''; }
            else if (cid < 155) {
              isFavorite = true; descriptionFull = `Starred duplicate from ${fl[0]} — shared album note #${cid}`;
              albumMembership.get(`ALB_DEMO_${cid % 15}`)?.add(mediaKey);
            }
          }
        }
        duplicateCount++;
      }
    } else if (i < dupClusters * 4 + 2_950) {
      const rel = i - dupClusters * 4;
      if (rel < 1_650) albumMembership.get(`ALB_DEMO_${rel % 15}`)?.add(mediaKey);
      else {
        const sr = rel - 1_650;
        albumMembership.get(`ALB_DEMO_${15 + (sr % 5)}`)?.add(mediaKey);
        if (sr % 14 === 0) albumMembership.get(`ALB_DEMO_${15 + ((sr + 1) % 5)}`)?.add(mediaKey);
        if (sr % 10 < 8) { takesUpSpace = true; isOriginalQuality = sr % 4 !== 0; }
        if (sr % 10 < 4) isOwned = false;
      }
    } else if (i < dupClusters * 4 + 3_190) {
      const relB = i - (dupClusters * 4 + 2_950), bGroup = Math.floor(relB / 4), bMember = relB % 4;
      isVideo = false;
      ts = now - (30 + bGroup) * 86_400_000 + bGroup * 10_000 + bMember * 1_200;
      createdTs = ts + 3_000;
      fileName = `PXL_${stamp}_BURST_${bGroup}_${bMember}.jpg`;
      size = (4 + (bGroup % 6)) * 1048576;
      takesUpSpace = true; isOriginalQuality = true;
      isFavorite = bMember === 0 && bGroup % 5 === 0;
      resWidth = bMember === 0 ? 4080 : 3024;
      resHeight = bMember === 0 ? 3072 : 4032;
    }

    const spaceTaken = takesUpSpace ? size : 0;
    totalBytes += size; consumingBytes += spaceTaken;
    items[i] = {
      mediaKey, dedupKey, timestamp: ts, creationTimestamp: createdTs, timezoneOffset: 36_000_000,
      resWidth, resHeight, duration, isLivePhoto: isLive, livePhotoDuration: isLive ? 1800 : undefined,
      isArchived, isFavorite, isOwned, isPartialUpload, fileName, descriptionFull, size,
      takesUpSpace, spaceTaken, isOriginalQuality, enrichedAt: now,
      dHashHex: wordsToHex(new Uint32Array([w0, w1])), geoLocation,
    };
  }

  items.sort((a, b) => b.timestamp - a.timestamp);
  const albums: Album[] = ALBUM_TITLES.map((title, idx) => ({
    mediaKey: `ALB_DEMO_${idx}`, title, itemCount: albumMembership.get(`ALB_DEMO_${idx}`)?.size ?? 0,
    isShared: title.startsWith('Shared:'), creationTimestamp: now - (idx + 1) * 30 * 86_400_000,
  }));
  const quota: StorageQuota = { usedByGPhotos: consumingBytes, totalUsed: Math.floor(consumingBytes * 1.09), totalAvailable: Math.max(Math.floor(consumingBytes * 1.28), 200 * 1073741824) };
  return { items, albums, albumMembership, totalBytes, duplicateCount, quota };
}

function formatExifWallTime(tsMs: number, tzSec: number): string {
  const d = new Date(tsMs + tzSec * 1000);
  return `${pad4(d.getUTCFullYear())}:${pad2(d.getUTCMonth() + 1)}:${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

function buildSampleTakeoutJson(items: readonly MediaItem[]): string {
  const counts = new Map<string, number>();
  for (const it of items) { const fn = it.fileName?.trim().toLowerCase(); if (fn) counts.set(fn, (counts.get(fn) ?? 0) + 1); }

  const picked: MediaItem[] = [];
  let missingDesc: MediaItem | undefined;
  for (const it of items) {
    if (picked.length >= 10 && missingDesc) break;
    const fn = it.fileName?.trim();
    if (!fn || counts.get(fn.toLowerCase()) !== 1 || !Number.isFinite(it.timestamp) || it.timestamp <= 0) continue;
    if (picked.length < 10) picked.push(it);
    else if (!missingDesc && !it.descriptionFull?.trim()) missingDesc = it;
  }

  const tzSec = 36_000;
  const shifts = [-10800, -172800, -1209600, -3888000, -7776000, -15552000, -20736000, -31536000];
  const makeRec = (it: MediaItem, ms: number, extra?: Record<string, unknown>) => ({
    SourceFile: `Takeout/Google Photos/Photos from ${new Date(ms).getUTCFullYear()}/${it.fileName}`,
    FileName: it.fileName, DateTimeOriginal: formatExifWallTime(ms, tzSec), OffsetTimeOriginal: '+10:00', ...extra,
  });

  const entries: Array<Record<string, unknown>> = [
    ...picked.slice(0, 8).map((it, k) => makeRec(it, it.timestamp + shifts[k] * 1000, it.geoLocation ? undefined : { GPSLatitude: -33.8688, GPSLongitude: 151.2093 })),
    ...picked.slice(8, 10).map((it) => makeRec(it, it.timestamp)),
    ...(missingDesc ? [makeRec(missingDesc, missingDesc.timestamp, { ImageDescription: 'Restored EXIF caption from Takeout sidecar — Sydney Harbour twilight' })] : []),
    { SourceFile: 'Takeout/Google Photos/Photos from 2019/IMG_20190814_UNMATCHED_TAKEOUT.jpg', FileName: 'IMG_20190814_UNMATCHED_TAKEOUT.jpg', DateTimeOriginal: '2019:08:14 18:42:10', OffsetTimeOriginal: '+10:00', ImageDescription: 'Local Takeout file not present in Google Photos cloud library' },
  ];
  return JSON.stringify(entries, null, 2);
}

function buildSampleSecondarySnapshot(items: readonly MediaItem[]): string {
  const overlap = items.slice(4850, 5850).map((it, idx) => ({
    ...it,
    mediaKey: `AF1QipSecOverlap${idx.toString(36).padStart(6, '0')}`,
    ...(idx % 5 === 0 ? { resWidth: 6000, resHeight: 4000, isFavorite: true, descriptionFull: `Secondary archive caption #${idx}` } : {}),
  }));
  const uniqueOnly: MediaItem[] = Array.from({ length: 240 }, (_, k) => ({
    mediaKey: `AF1QipSecOnly${k.toString(36).padStart(6, '0')}`,
    dedupKey: `dk_sec_only_${k.toString(36)}`,
    timestamp: Date.now() - (k + 5) * 86_400_000,
    creationTimestamp: Date.now() - (k + 5) * 86_400_000 + 2_000,
    fileName: `SEC_ONLY_${k}.jpg`,
    size: (3 + (k % 8)) * 1048576,
    resWidth: 4080, resHeight: 3072,
    takesUpSpace: true, isOriginalQuality: true,
  }));
  return JSON.stringify(buildAccountSnapshot([...overlap, ...uniqueOnly], 'secondary-archive@gmail.com'));
}

function legacyGptkMultiPassFilter(items: MediaItem[], f: Filter): MediaItem[] {
  let out = items.map((x) => ({ ...x }));
  if (f.owned === 'true') out = out.filter((i) => i.isOwned !== false);
  if (f.archived === 'false') out = out.filter((i) => i.isArchived !== true);
  if (f.type === 'image') out = out.filter((i) => !i.duration && !i.isLivePhoto);
  if (f.hasLocation === 'true') out = out.filter((i) => Boolean(i.geoLocation?.coordinates?.length));
  if (f.minWidth) { const mw = Number(f.minWidth); out = out.filter((i) => typeof i.resWidth === 'number' && i.resWidth >= mw); }
  if (f.space === 'consuming') out = out.filter((i) => i.takesUpSpace === true);
  if (f.quality === 'original') out = out.filter((i) => i.isOriginalQuality === true);
  if (f.lowerBoundarySize) { const lo = Number(f.lowerBoundarySize); out = out.filter((i) => typeof i.size === 'number' && i.size >= lo); }
  if (f.fileNameRegex) { const re = new RegExp(f.fileNameRegex); out = out.filter((i) => re.test(i.fileName ?? '')); }
  return out;
}

function bruteForceCluster64(words: Uint32Array, count: number, maxDist: number): number {
  const leaders: number[] = [], counts: number[] = [];
  for (let i = 0; i < count; i++) {
    const a0 = words[i * 2], a1 = words[i * 2 + 1];
    let matched = -1;
    for (let g = 0; g < leaders.length; g++) {
      const li = leaders[g];
      if (popcount32(a0 ^ words[li * 2]) + popcount32(a1 ^ words[li * 2 + 1]) <= maxDist) { matched = g; break; }
    }
    if (matched !== -1) counts[matched]++; else { leaders.push(i); counts.push(1); }
  }
  return counts.filter((c) => c > 1).length;
}

function mihCluster64Sync(packed: Uint32Array, count: number, maxDist: number): number {
  const chunks = maxDist + 1;
  const starts = Array.from({ length: chunks }, (_, c) => Math.floor((c * 64) / chunks));
  const lens = starts.map((s, c) => (c + 1 < chunks ? starts[c + 1] : 64) - s);
  const bucketSizes = lens.map((l) => 1 << l);
  const heads = bucketSizes.map((sz) => new Int32Array(sz).fill(-1));
  const nexts = Array.from({ length: chunks }, () => new Int32Array(count));
  const leaders = new Int32Array(count), counts = new Int32Array(count), checkedBy = new Int32Array(count).fill(-1), keys = new Int32Array(chunks);
  let leaderCount = 0;

  for (let i = 0; i < count; i++) {
    const a0 = packed[i * 2], a1 = packed[i * 2 + 1];
    let match = -1;
    for (let c = 0; c < chunks; c++) {
      const s = starts[c], len = lens[c], w = s >>> 5, sh = s & 31;
      let val = packed[i * 2 + w] >>> sh;
      if (sh + len > 32) val |= packed[i * 2 + w + 1] << (32 - sh);
      const k = (val & (bucketSizes[c] - 1)) >>> 0;
      keys[c] = k;
      let g = heads[c][k];
      while (g !== -1) {
        if ((match === -1 || g < match) && checkedBy[g] !== i) {
          checkedBy[g] = i;
          const li = leaders[g];
          const d0 = popcount32(a0 ^ packed[li * 2]);
          if (d0 <= maxDist && d0 + popcount32(a1 ^ packed[li * 2 + 1]) <= maxDist) match = g;
        }
        g = nexts[c][g];
      }
    }
    if (match !== -1) counts[match]++;
    else {
      const g = leaderCount++;
      leaders[g] = i; counts[g] = 1;
      for (let c = 0; c < chunks; c++) { const k = keys[c]; nexts[c][g] = heads[c][k]; heads[c][k] = g; }
    }
  }
  let multi = 0;
  for (let g = 0; g < leaderCount; g++) if (counts[g] > 1) multi++;
  return multi;
}

async function initDemo(): Promise<void> {
  const version = typeof __GPTB_VERSION__ === 'string' ? __GPTB_VERSION__ : '3.0.0';
  setSessionOverride({ account: 'demo@photos.sandbox', at: 'demo-token', 'f.sid': '123456', bl: 'boq_photosuiserver_demo', path: '/', pathname: '/' });

  const { items, albums, albumMembership, totalBytes, duplicateCount, quota } = generateSyntheticLibrary(50_000);
  const columnarIndex = ColumnarMediaIndex.build(items);
  const sampleTakeoutJson = buildSampleTakeoutJson(items);
  const sampleSecondarySnapshot = buildSampleSecondarySnapshot(items);
  const byMk = new Map(items.map((it) => [it.mediaKey, it]));
  const byDk = new Map(items.map((it) => [it.dedupKey, it]));

  const store = new LibraryIndexStore('demo@photos.sandbox', { forceMemory: true });
  await store.init();
  await store.putMediaBatch(items);
  await store.putAlbums(albums);
  await store.setMeta('lastFullSyncAt', Date.now());
  await store.setMeta('lastDeltaSyncAt', Date.now());

  const api = new PhotosApiClient();
  const okStub = async () => ({ ok: true });
  for (const m of ['addItemsToAlbum', 'addItemsToSharedAlbum', 'removeItemsFromAlbum', 'removeItemsFromSharedAlbum', 'setAlbumItemOrder', 'moveItemsToTrash', 'restoreFromTrash', 'setArchive', 'setFavorite', 'moveToLockedFolder', 'removeFromLockedFolder', 'setItemGeoData', 'deleteItemGeoData', 'setItemDescription'] as const satisfies ReadonlyArray<keyof PhotosApiClient>) {
    (api as unknown as Record<string, () => Promise<{ ok: boolean }>>)[m] = okStub;
  }
  api.getAlbums = async () => ({ items: albums });
  api.getStorageQuota = async () => quota;
  api.getAlbumPage = async (k) => {
    const m = albumMembership.get(k);
    return { mediaKey: k, title: albums.find((a) => a.mediaKey === k)?.title ?? 'Demo Album', items: m ? Array.from(m).map((mk) => byMk.get(mk)).filter((x): x is MediaItem => x !== undefined) : items.slice(0, 120) };
  };
  api.getTrashItems = async () => ({ items: items.slice(0, 35) });
  api.getFavoriteItems = async () => ({ items: items.filter((i) => i.isFavorite).slice(0, 500) });
  api.search = async (q) => { const l = q.toLowerCase(); return { items: items.filter((i) => (i.fileName ?? '').toLowerCase().includes(l) || (i.geoLocation?.name ?? '').toLowerCase().includes(l)) }; };
  api.getSharedLinks = async () => ({ items: [{ mediaKey: 'SL_1', linkId: 'ALB_DEMO_15', itemCount: 120 }] });
  api.createAlbum = async (name) => `ALB_NEW_${name.replace(/\W+/g, '_')}`;
  api.getItemInfo = async (mk) => { const it = byMk.get(mk); return { mediaKey: mk, dedupKey: it?.dedupKey, timestamp: it?.timestamp, timezoneOffset: it?.timezoneOffset, creationTimestamp: it?.creationTimestamp, resWidth: it?.resWidth, resHeight: it?.resHeight, descriptionFull: it?.descriptionFull }; };
  api.getItemInfoExt = async (mk) => { const it = byMk.get(mk); return { mediaKey: mk, dedupKey: it?.dedupKey, fileName: it?.fileName, descriptionFull: it?.descriptionFull, timestamp: it?.timestamp, timezoneOffset: it?.timezoneOffset, creationTimestamp: it?.creationTimestamp, size: it?.size, takesUpSpace: it?.takesUpSpace, spaceTaken: it?.spaceTaken, isOriginalQuality: it?.isOriginalQuality, source: [null, null] }; };
  api.getPartnerSharedMedia = async () => ({ items: items.filter((i) => i.isOwned === false).slice(0, 120).map((i) => ({ ...i, isLivePhoto: Boolean(i.isLivePhoto) })) });
  api.setItemsTimestamp = async (entries) => {
    for (const e of entries) { const it = byDk.get(e.dedupKey); if (it) { it.timestamp = e.timestampSec * 1000; it.timezoneOffset = e.timezoneSec; } }
    return { ok: true };
  };
  api.setItemsDescriptionBatch = async (entries) => entries.map((e) => ({ dedupKey: e.dedupKey, rpcid: 'AQNOFd', ok: true }));
  api.getBatchMediaInfo = async (keys) => keys.map((k) => { const it = byMk.get(k); return { mediaKey: k, fileName: it?.fileName, descriptionFull: it?.descriptionFull, timestamp: it?.timestamp, creationTimestamp: it?.creationTimestamp, timezoneOffset: it?.timezoneOffset, size: it?.size, takesUpSpace: it?.takesUpSpace ?? null, spaceTaken: it?.spaceTaken, isOriginalQuality: it?.isOriginalQuality ?? null }; });

  const core = new ToolboxCore({ api, store, albumMembershipProvider: async () => albumMembership });
  core.attachGlobalApi();
  const app = new ToolboxApp(core, {
    version, buildTarget: 'demo-50k', demoMode: true,
    sampleTakeoutProvider: () => sampleTakeoutJson,
    sampleSecondaryAccountProvider: () => sampleSecondarySnapshot,
  });
  app.mount(document.body);

  let mobileStyleEl: HTMLStyleElement | null = null;
  const setMobilePreview = (enabled: boolean) => {
    const shadow = app.shadowRoot;
    if (!shadow) return;
    if (enabled) {
      if (!mobileStyleEl) {
        mobileStyleEl = document.createElement('style');
        mobileStyleEl.textContent = `.gptb-backdrop{align-items:flex-end!important;padding:0!important}.gptb-drawer{width:min(390px,96vw)!important;max-width:96vw!important;height:86vh!important;border-radius:22px 22px 0 0!important}.gptb-header{padding:10px 14px!important;flex-wrap:wrap!important}.gptb-status-pill{display:none!important}.gptb-body{flex-direction:column!important}.gptb-sidebar{width:100%!important;flex-direction:row!important;overflow-x:auto!important;overflow-y:hidden!important;border-inline-end:none!important;border-bottom:1px solid var(--gptb-border)!important;padding:8px 10px!important}.gptb-nav-btn{width:auto!important;flex-shrink:0!important;white-space:nowrap!important}.gptb-scroll-area{padding:14px!important;overflow-x:hidden!important}.gptb-grid-2,.gptb-grid-3,.gptb-grid-4,.gptb-grid-5,.gptb-preview-grid,.gptb-action-grid{grid-template-columns:minmax(0,1fr)!important}.gptb-health-row{grid-template-columns:minmax(0,1fr) auto!important;gap:6px!important}.gptb-health-bar{grid-column:1/-1!important;order:3!important}.gptb-banner>.gptb-row{flex-wrap:wrap!important}.gptb-footer-bar{padding:10px 14px!important;flex-wrap:wrap!important}.gptb-drawer *{min-width:0;overflow-wrap:anywhere}`;
      }
      if (!mobileStyleEl.parentNode) shadow.appendChild(mobileStyleEl);
    } else mobileStyleEl?.parentNode?.removeChild(mobileStyleEl);
  };

  function runBenchmark() {
    const totalStart = performance.now();
    const benchFilter: Filter = { owned: 'true', archived: 'false', type: 'image', hasLocation: 'true', minWidth: '3000', space: 'consuming', quality: 'original', lowerBoundarySize: String(5 * 1048576), fileNameRegex: '^PXL_.*\\.jpg$', fileNameMatchType: 'include' };

    legacyGptkMultiPassFilter(items.slice(0, 1000), benchFilter);
    columnarIndex.queryItems(benchFilter);
    const t0 = performance.now(), legacyOut = legacyGptkMultiPassFilter(items, benchFilter), legacyMs = performance.now() - t0;
    const t1 = performance.now(), gptbOut = columnarIndex.queryItems(benchFilter), gptbMs = performance.now() - t1;

    const simCount = 4_000, packed = new Uint32Array(simCount * 2), rngSim = makeRng(9911);
    for (let i = 0; i < simCount; i++) {
      if (i < 600 && i % 3 !== 0) { const base = Math.floor(i / 3) * 3; packed[i * 2] = packed[base * 2] ^ (1 << ((i % 3) * 7)); packed[i * 2 + 1] = packed[base * 2 + 1]; }
      else { packed[i * 2] = (rngSim() * 0x100000000) >>> 0; packed[i * 2 + 1] = (rngSim() * 0x100000000) >>> 0; }
    }
    const maxDist = maxSimilarDistance(64, 0.93);
    mihCluster64Sync(packed.subarray(0, 512), 256, maxDist);
    const tb0 = performance.now(), bruteClusters = bruteForceCluster64(packed, simCount, maxDist), bruteMs = performance.now() - tb0;
    const tm0 = performance.now(), mihClusters = mihCluster64Sync(packed, simCount, maxDist), mihMs = performance.now() - tm0;

    const logCount = 10_000, scratch = document.createElement('div');
    scratch.style.cssText = 'position:fixed;left:-9999px;top:0;width:300px;height:120px;overflow:auto;';
    document.body.appendChild(scratch);
    const tl0 = performance.now();
    for (let i = 0; i < logCount; i++) { const d = document.createElement('div'); d.textContent = `[12:00:00] Processed item ${i}`; scratch.appendChild(d); }
    const naiveNodes = scratch.childNodes.length, naiveMs = performance.now() - tl0;
    scratch.remove();

    const ring = new RingLog(200), tr0 = performance.now();
    for (let i = 0; i < logCount; i++) ring.push('info', `Processed item ${i}`);
    const retainedNodes = ring.entries().length, ringMs = performance.now() - tr0;

    return {
      filter: { gptbMs: Math.max(0.05, gptbMs), legacyMs: Math.max(0.05, legacyMs), speedup: legacyMs / Math.max(0.05, gptbMs), matched: gptbOut.length, parity: gptbOut.length === legacyOut.length },
      similarity: { mihMs: Math.max(0.05, mihMs), bruteMs: Math.max(0.05, bruteMs), speedup: bruteMs / Math.max(0.05, mihMs), clusters: mihClusters, exactParity: mihClusters === bruteClusters },
      ringLog: { ringMs: Math.max(0.05, ringMs), naiveMs: Math.max(0.05, naiveMs), speedup: naiveMs / Math.max(0.05, ringMs), retainedNodes, naiveNodes },
      totalElapsedMs: performance.now() - totalStart,
    };
  }

  async function testWorkerPool() {
    const pool = new ComputeWorkerPool();
    const n = 256, u0 = new Uint32Array(n), u1 = new Uint32Array(n);
    for (let i = 0; i < n; i++) { u0[i] = i < 4 ? 0xdead0000 ^ (1 << i) : (i * 2654435761) >>> 0; u1[i] = 0xbeef0001; }
    try {
      const res = await pool.runMih64({ n, u0, u1, maxDist: 3 }, () => new Int32Array(n));
      return { usedWorker: res.usedWorker, stats: pool.getStats(), len: res.parent.length };
    } finally {
      pool.terminate();
    }
  }

  (window as unknown as Record<string, unknown>).GPTB_DEMO = {
    open: () => app.open(), close: () => app.close(), toggle: () => app.toggle(),
    setMobilePreview, runBenchmark, testWorkerPool, sampleTakeoutJson, sampleSecondarySnapshot, core, app,
  };
  window.dispatchEvent(new CustomEvent('gptb:demo-ready', {
    detail: { itemCount: items.length, albumCount: albums.length, totalGb: (totalBytes / 1073741824).toFixed(1), duplicateCount },
  }));
}

if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void initDemo(), { once: true });
  else void initDemo();
}
