import { PhotosApiClient } from '../api/client';
import { ToolboxCore } from '../engine/core';
import { filterMediaSinglePass } from '../engine/filters';
import {
  clusterByMultiIndexHashing,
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
  totalBytes: number;
  duplicateCount: number;
  quota: StorageQuota;
} {
  const rng = makeRng(0x5074_0b01);
  const now = Date.now();
  const sixYearsMs = 6 * 365 * 24 * 3600 * 1000;
  const items: MediaItem[] = new Array(count);
  let totalBytes = 0;
  let consumingBytes = 0;
  let duplicateCount = 0;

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
    const isVideo = r < 0.12;
    const isLive = !isVideo && r < 0.2;
    const isScreenshot = !isVideo && !isLive && r < 0.34;
    const isArchived = rng() < 0.08;
    const isFavorite = rng() < 0.06;
    const isOwned = rng() > 0.07;
    const takesUpSpace = rng() < 0.68;
    const isOriginalQuality = takesUpSpace ? rng() < 0.72 : rng() < 0.35;
    const isPartialUpload = rng() < 0.004;

    const ts = Math.floor(now - rng() * sixYearsMs);
    const createdTs = ts + Math.floor(rng() * 3600_000);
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
      size = Math.floor((8 + rng() * 115) * 1024 * 1024);
      resWidth = rng() < 0.4 ? 3840 : 1920;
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

    // Assign perceptual hash (and inject near-duplicates & exact duplicates)
    let w0 = (rng() * 0x100000000) >>> 0;
    let w1 = (rng() * 0x100000000) >>> 0;
    let dedupKey = `dk_${i.toString(36)}`;
    if (i < dupClusterCount * 4) {
      const cid = Math.floor(i / 4);
      const member = i % 4;
      w0 = clusterWordA[cid];
      w1 = clusterWordB[cid];
      if (member > 0) {
        // Flip 1..2 bits for realistic near-duplicate burst shot
        w0 ^= 1 << (member * 5);
        if (member === 3) {
          // Make every 4th member share filename+size+resolution as an exact duplicate sample
          const leader = items[cid * 4];
          if (leader) {
            fileName = leader.fileName ?? fileName;
            size = leader.size ?? size;
            resWidth = leader.resWidth ?? resWidth;
            resHeight = leader.resHeight ?? resHeight;
            dedupKey = leader.dedupKey;
          }
        }
        duplicateCount++;
      }
    }

    const hasGeo = rng() < 0.66;
    const loc = hasGeo ? LOCATIONS[Math.floor(rng() * LOCATIONS.length)] : undefined;
    const spaceTaken = takesUpSpace ? size : 0;
    totalBytes += size;
    consumingBytes += spaceTaken;

    items[i] = {
      mediaKey: `AF1QipDemo${i.toString(36).padStart(8, '0')}`,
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
      descriptionFull: i % 11 === 0 ? `Captured in ${loc?.name ?? 'studio'} — demo metadata` : '',
      size,
      takesUpSpace,
      spaceTaken,
      isOriginalQuality,
      enrichedAt: now,
      dHashHex: wordsToHex(new Uint32Array([w0, w1])),
      geoLocation: loc
        ? {
            name: loc.name,
            coordinates: [
              loc.lat + (rng() - 0.5) * 0.12,
              loc.lng + (rng() - 0.5) * 0.12,
            ],
          }
        : undefined,
    };
  }

  // Sort newest first just like Google Photos timeline
  items.sort((a, b) => b.timestamp - a.timestamp);

  const albums: Album[] = ALBUM_TITLES.map((title, idx) => ({
    mediaKey: `ALB_DEMO_${idx}`,
    title,
    itemCount: 35 + ((idx * 97) % 850),
    isShared: title.startsWith('Shared:'),
    creationTimestamp: now - (idx + 1) * 30 * 24 * 3600 * 1000,
  }));

  const quota: StorageQuota = {
    usedByGPhotos: consumingBytes,
    totalUsed: Math.floor(consumingBytes * 1.12),
    totalAvailable: Math.max(Math.floor(consumingBytes * 1.35), 200 * 1024 * 1024 * 1024),
  };

  return { items, albums, totalBytes, duplicateCount, quota };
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
  const version = typeof __GPTB_VERSION__ === 'string' ? __GPTB_VERSION__ : '1.0.0';

  setSessionOverride({
    account: 'demo@photos.sandbox',
    at: 'demo-token',
    'f.sid': '123456',
    bl: 'boq_photosuiserver_demo',
    path: '/',
    pathname: '/',
  });

  const { items, albums, totalBytes, duplicateCount, quota } = generateSyntheticLibrary(50_000);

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
  api.getAlbumPage = async (albumKey) => ({
    mediaKey: albumKey,
    title: albums.find((a) => a.mediaKey === albumKey)?.title ?? 'Demo Album',
    items: items.slice(0, 120),
  });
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
  api.addItemsToAlbum = async () => ({ ok: true });
  api.addItemsToSharedAlbum = async () => ({ ok: true });
  api.removeItemsFromAlbum = async () => ({ ok: true });
  api.removeItemsFromSharedAlbum = async () => ({ ok: true });
  api.setAlbumItemOrder = async () => ({ ok: true });
  api.moveItemsToTrash = async () => ({ ok: true });
  api.restoreFromTrash = async () => ({ ok: true });
  api.setArchive = async () => ({ ok: true });
  api.setFavorite = async () => ({ ok: true });
  api.moveToLockedFolder = async () => ({ ok: true });
  api.removeFromLockedFolder = async () => ({ ok: true });
  api.setItemsTimestamp = async () => ({ ok: true });
  api.setItemGeoData = async () => ({ ok: true });
  api.deleteItemGeoData = async () => ({ ok: true });
  api.getBatchMediaInfo = async (keys) => {
    const byKey = new Map(items.map((it) => [it.mediaKey, it]));
    return keys.map((k) => {
      const it = byKey.get(k);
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
  };

  const core = new ToolboxCore({ api, store });
  core.attachGlobalApi();

  const app = new ToolboxApp(core, {
    version,
    buildTarget: 'demo-50k',
    demoMode: true,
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
          .gptb-panel {
            width: 390px !important;
            max-width: 96vw !important;
            height: 82vh !important;
            border-radius: 22px 22px 0 0 !important;
            position: fixed !important;
            bottom: 0 !important;
            top: auto !important;
            left: 50% !important;
            transform: translateX(-50%) !important;
          }
          .gptb-body-grid { grid-template-columns: 1fr !important; }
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
    const simItems = items.slice(0, simCount);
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
    void simItems;
    void clusterByMultiIndexHashing;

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
