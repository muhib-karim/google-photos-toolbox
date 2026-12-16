import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { PhotosApiClient } from '../src/api/client';
import { analyzeBurstsAndStorageRoi, buildBurstRoiCsv } from '../src/engine/burst-triage';
import { ColumnarMediaIndex } from '../src/engine/columnar-index';
import { ToolboxCore, TOOLBOX_VERSION } from '../src/engine/core';
import { filterMediaSinglePass } from '../src/engine/filters';
import { exportMigrationBundle } from '../src/engine/migration-bridge';
import { buildAccountSnapshot, buildMultiAccountDiffCsv, diffAccountLibraries, parseAccountSnapshot } from '../src/engine/multi-account-diff';
import { BUILTIN_PLAYBOOKS, executePlaybook, parsePlaybookJson, serializePlaybook, simulatePlaybook, validatePlaybook } from '../src/engine/playbooks';
import { analyzeStorage } from '../src/engine/recipes';
import { clusterByMultiIndexHashing, maxSimilarDistance, popcount32, wordsToHex } from '../src/engine/similarity';
import { ComputeWorkerPool } from '../src/engine/worker-pool';
import { LibraryIndexStore } from '../src/storage/idb-index';
import type { AutomationPlaybook, Filter, MediaItem } from '../src/types';

function makeRng(seed: number) {
  let s = seed >>> 0;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 0x100000000; };
}

function makeRichItems(count: number, seed = 0x9988_7766): MediaItem[] {
  const rng = makeRng(seed);
  const base = 1_750_000_000_000;
  const exts = ['jpg', 'png', 'mp4', 'heic', 'tar.gz', 'JPG'];
  const prefixes = ['PXL_', 'IMG_', 'Screenshot_', 'DSC_', 'VID_'];
  return Array.from({ length: count }, (_, i) => {
    const r = rng();
    const isVid = r < 0.2;
    const isLive = !isVid && r < 0.35;
    const size = i % 19 === 0 ? undefined : i % 23 === 0 ? NaN : Math.floor((0.2 + rng() * 90) * 1024 * 1024);
    const takesUpSpace = i % 17 === 0 ? null : rng() < 0.65;
    const spaceTaken = i % 13 === 0 ? undefined : takesUpSpace ? (Number.isFinite(size) ? size : 1024) : 0;
    const ts = i % 29 === 0 ? NaN : base - Math.floor(rng() * 180) * 86_400_000;
    const hasGeo = rng() < 0.6;
    const isE7 = rng() < 0.5;
    const lat = i % 31 === 0 ? 0 : (rng() - 0.5) * 170;
    const lng = i % 31 === 0 ? 0 : (rng() - 0.5) * 350;
    return {
      mediaKey: `MK_${i}`,
      dedupKey: `DK_${i % (count - 5)}`,
      timestamp: ts,
      creationTimestamp: Number.isFinite(ts) ? ts + 5000 : NaN,
      resWidth: i % 21 === 0 ? undefined : isVid ? 1920 : rng() < 0.5 ? 4080 : 1440,
      resHeight: i % 21 === 0 ? undefined : isVid ? 1080 : 3072,
      duration: isVid ? Math.floor((3 + rng() * 300) * 1000) : i % 37 === 0 ? Infinity : undefined,
      isLivePhoto: isLive,
      isOwned: i % 15 === 0 ? undefined : rng() < 0.85,
      isArchived: i % 11 === 0 ? undefined : rng() < 0.2,
      isFavorite: i % 12 === 0 ? undefined : rng() < 0.15,
      isPartialUpload: rng() < 0.05,
      takesUpSpace,
      spaceTaken,
      isOriginalQuality: i % 14 === 0 ? null : rng() < 0.7,
      size,
      fileName: i % 25 === 0 ? undefined : `${prefixes[i % prefixes.length]}${i}.${exts[i % exts.length]}`,
      descriptionFull: i % 4 === 0 ? `Note vacation ${i}` : undefined,
      geoLocation: hasGeo ? { coordinates: isE7 ? [Math.round(lat * 1e7), Math.round(lng * 1e7)] : [lat, lng], name: 'Loc' } : undefined,
      sourceAlbumMediaKey: i % 3 === 0 ? `ALB_${i % 5}` : undefined,
      sourceAlbumIsShared: rng() < 0.2,
      enrichedAt: i % 19 === 0 ? undefined : base,
    };
  });
}

describe('v3.0 100x Core Engines + Pro Expansion Pillars', () => {
  it('ColumnarMediaIndex matches filterMediaSinglePass across 150 randomized queries, edge cases & analyzeStorage', () => {
    for (const edgeLen of [0, 1, 31, 32, 33, 255, 256, 257, 513]) {
      const sub = makeRichItems(edgeLen, 0x100 + edgeLen);
      const col = ColumnarMediaIndex.build(sub);
      const fast = col.analyzeStorageFast({ totalAvailable: 500e9, totalUsed: 200e9, usedByGPhotos: 150e9 });
      const ref = analyzeStorage(sub, { totalAvailable: 500e9, totalUsed: 200e9, usedByGPhotos: 150e9 });
      expect(fast).toEqual(ref);
      expect(col.queryItems({ type: 'image', space: 'consuming' }).map((i) => i.mediaKey))
        .toEqual(filterMediaSinglePass(sub, { type: 'image', space: 'consuming' }).map((i) => i.mediaKey));
    }

    const items = makeRichItems(600);
    const index = ColumnarMediaIndex.build(items);
    const rng = makeRng(0xabc123);
    const pick = <T>(arr: T[]): T | undefined => (rng() < 0.35 ? arr[Math.floor(rng() * arr.length)] : undefined);
    const baseMs = 1_750_000_000_000;

    for (let q = 0; q < 150; q++) {
      const hasBox = rng() < 0.2;
      const filter: Filter = {
        type: pick(['image', 'video', 'live']),
        quality: pick(['original', 'storage-saver']),
        space: pick(['consuming', 'non-consuming']),
        owned: pick(['true', 'false']),
        archived: pick(['true', 'false']),
        favorite: pick(['true', 'false']),
        excludeFavorites: rng() < 0.1 ? 'true' : undefined,
        excludeShared: rng() < 0.15 ? 'true' : undefined,
        uploadStatus: pick(['full', 'partial']),
        hasLocation: pick(['true', 'false']),
        dateType: pick(['taken', 'uploaded']),
        intervalType: pick(['include', 'exclude']),
        lowerBoundaryDate: rng() < 0.25 ? String(baseMs - 120 * 86_400_000) : undefined,
        higherBoundaryDate: rng() < 0.25 ? String(baseMs - 20 * 86_400_000) : undefined,
        lowerBoundarySize: rng() < 0.2 ? '2MB' : undefined,
        higherBoundarySize: rng() < 0.2 ? '60MB' : undefined,
        minWidth: rng() < 0.2 ? '1500' : undefined,
        maxWidth: rng() < 0.15 ? '4100' : undefined,
        minHeight: rng() < 0.15 ? '1000' : undefined,
        minDuration: rng() < 0.15 ? '10s' : undefined,
        fileNameRegex: pick(['^PXL_.*\\.jpg$', '^(PXL_|IMG_).*\\.(jpg|png)$', '\\.tar\\.gz$', 'Screenshot']),
        fileNameMatchType: rng() < 0.2 ? 'exclude' : 'include',
        descriptionRegex: rng() < 0.15 ? 'vacation' : undefined,
        descriptionMatchType: rng() < 0.2 ? 'exclude' : 'include',
        albumsInclude: rng() < 0.15 ? ['ALB_0', 'ALB_2'] : undefined,
        albumsExclude: rng() < 0.15 ? ['ALB_1'] : undefined,
        ...(hasBox ? (rng() < 0.5
          ? { boundSouth: '-40', boundWest: '-50', boundNorth: '45', boundEast: '60' }
          : { boundSouth: '-50', boundWest: '140', boundNorth: '50', boundEast: '-130' }) : {}),
      };
      const opts = {
        applyDateFilter: rng() > 0.1,
        excludedDedupKeys: rng() < 0.2 ? new Set(['DK_1', 'DK_5', 'DK_9']) : undefined,
      };
      const got = index.queryItems(filter, opts).map((i) => i.mediaKey);
      const exp = filterMediaSinglePass(items, filter, opts).map((i) => i.mediaKey);
      expect(got).toEqual(exp);
      expect(index.queryCount(filter, opts)).toBe(exp.length);
    }

    // High-cardinality (>256 prefixes / >128 extensions) cap safety check
    const manyNames: MediaItem[] = Array.from({ length: 300 }, (_, i) => ({
      mediaKey: `HC_${i}`, dedupKey: `HD_${i}`, timestamp: 1_700_000_000_000, creationTimestamp: 1_700_000_000_000,
      fileName: `P${String(i).padStart(3, '0')}_file.e${i}`,
    }));
    const hcIdx = ColumnarMediaIndex.build(manyNames);
    expect(hcIdx.queryItems({ fileNameRegex: '^P299_.*\\.e299$' }).map((x) => x.mediaKey)).toEqual(['HC_299']);
  });

  it('fast 64-bit MIH (maxDist 0..3 & skewed identical buckets) matches O(n^2) connected components identically', async () => {
    const bruteComponents = (items: MediaItem[], packed: Uint32Array, maxDist: number): string[][] => {
      const n = items.length;
      const adj: number[][] = Array.from({ length: n }, () => []);
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const d = popcount32(packed[i * 2] ^ packed[j * 2]) + popcount32(packed[i * 2 + 1] ^ packed[j * 2 + 1]);
          if (d <= maxDist) { adj[i].push(j); adj[j].push(i); }
        }
      }
      const vis = new Uint8Array(n);
      const groups: string[][] = [];
      for (let i = 0; i < n; i++) {
        if (vis[i]) continue;
        const q = [i]; vis[i] = 1;
        const comp: string[] = [];
        while (q.length) {
          const u = q.pop()!;
          comp.push(items[u].mediaKey);
          for (const v of adj[u]) if (!vis[v]) { vis[v] = 1; q.push(v); }
        }
        if (comp.length >= 2) groups.push(comp.sort());
      }
      return groups.sort((a, b) => a[0].localeCompare(b[0]));
    };

    const n = 220;
    const rng = makeRng(0x5150);
    const items = makeRichItems(n);
    const packed = new Uint32Array(n * 2);
    for (let i = 0; i < n; i++) {
      if (i < 60) {
        const base = Math.floor(i / 4) * 4;
        if (i === base) { packed[i * 2] = (rng() * 0x100000000) >>> 0; packed[i * 2 + 1] = (rng() * 0x100000000) >>> 0; }
        else { packed[i * 2] = packed[base * 2] ^ ((i % 4 === 1 ? 0 : 1) << (i % 4)); packed[i * 2 + 1] = packed[base * 2 + 1]; }
      } else if (i < 160) {
        packed[i * 2] = 0x12345678; packed[i * 2 + 1] = 0x9abcdef0;
      } else {
        packed[i * 2] = (rng() * 0x100000000) >>> 0; packed[i * 2 + 1] = (rng() * 0x100000000) >>> 0;
      }
    }

    for (const thresh of [1.0, 0.985, 0.969, 0.95]) {
      const maxD = maxSimilarDistance(64, thresh);
      const clusters = await clusterByMultiIndexHashing(items, packed, 2, 64, thresh);
      const got = clusters.map((c) => c.all.map((m) => m.mediaKey).sort()).sort((a, b) => a[0].localeCompare(b[0]));
      expect(got).toEqual(bruteComponents(items, packed, maxD));
    }
  });

  it('Chunked IndexedDB v2 handles 5,000 multi-chunk writes, swap-deletes, cold reopen, accounts & v1 legacy migration', async () => {
    const dbName = `gptb_v2_chunk_${Date.now()}`;
    const storeA = new LibraryIndexStore('acctA@example.com', { dbName });
    const storeB = new LibraryIndexStore('acctB@example.com', { dbName });
    await storeA.init();
    await storeB.init();

    const itemsA = makeRichItems(5_000, 0xaa11).map((it, i) => ({ ...it, mediaKey: `A_${i}`, dedupKey: `DA_${i}`, timestamp: 1_700_000_000_000 + i }));
    await storeA.putMediaBatch(itemsA);
    await storeB.putMediaBatch([{ ...itemsA[0], mediaKey: 'B_0', dedupKey: 'DB_0' }]);
    await storeA.putHashBatch(Array.from({ length: 4_500 }, (_, i) => ({ dedupKey: `DA_${i}`, hashHex: wordsToHex(new Uint32Array([i, i ^ 0xff])) })));

    const col1 = await storeA.getColumnarIndex();
    expect(col1.length).toBe(5_000);
    expect(await storeA.getColumnarIndex()).toBe(col1);

    await storeA.deleteMediaKeys(['A_0', 'A_2048', 'A_4999']);
    const col2 = await storeA.getColumnarIndex();
    expect(col2).not.toBe(col1);
    expect(col2.length).toBe(4_997);

    storeA.close();
    storeB.close();

    const reopened = new LibraryIndexStore('acctA@example.com', { dbName });
    await reopened.init();
    expect(await reopened.getAllMedia()).toHaveLength(4_997);
    expect((await reopened.getHashBatch(['DA_0', 'DA_4499'])).size).toBe(2);
    expect(await reopened.listIndexedAccounts()).toEqual(['acctA@example.com', 'acctB@example.com']);
    await reopened.clearAccount();
    expect(await reopened.getAllMedia()).toHaveLength(0);
    reopened.close();
  });

  it('ComputeWorkerPool handles Node fallback, Transferable Worker mock, and CSP SecurityError without throwing', async () => {
    const pool = new ComputeWorkerPool();
    const u0 = new Uint32Array([0x1111, 0x1111, 0xaaaa]);
    const u1 = new Uint32Array([0x2222, 0x2223, 0xbbbb]);
    const fallbackRes = await pool.runMih64({ n: 3, u0, u1, maxDist: 3 }, () => new Int32Array([0, 0, 2]));
    expect(fallbackRes.usedWorker).toBe(false);
    expect(Array.from(fallbackRes.parent)).toEqual([0, 0, 2]);
    expect(pool.getStats().mode).toBe('main-thread');

    const g = globalThis as unknown as Record<string, unknown>;
    const prevWorker = g.Worker, prevBlob = g.Blob, prevUrl = g.URL;
    try {
      let terminated = false;
      class MockWorker {
        onmessage: ((ev: MessageEvent) => void) | null = null;
        onerror: ((ev: ErrorEvent) => void) | null = null;
        postMessage(msg: { id: number }) {
          queueMicrotask(() => this.onmessage?.({ data: { id: msg.id, ok: true, parent: new Int32Array([0, 0, 2]) } } as MessageEvent));
        }
        terminate() { terminated = true; }
      }
      g.Worker = MockWorker;
      g.Blob = class { constructor(public parts: unknown[]) {} };
      g.URL = { createObjectURL: () => 'blob:mock-worker', revokeObjectURL: () => undefined };

      const wPool = new ComputeWorkerPool({ forceWorker: true });
      const res = await wPool.runMih64({ n: 3, u0, u1, maxDist: 3 }, () => new Int32Array(3));
      expect(res.usedWorker).toBe(true);
      expect(wPool.getStats().jobsOffloaded).toBe(1);
      wPool.terminate();
      expect(terminated).toBe(true);

      g.Worker = class { constructor() { throw new DOMException('CSP blocked', 'SecurityError'); } };
      const cspPool = new ComputeWorkerPool({ forceWorker: true });
      const cspRes = await cspPool.runMih64({ n: 3, u0, u1, maxDist: 3 }, () => new Int32Array([0, 0, 2]));
      expect(cspRes.usedWorker).toBe(false);
      expect(cspPool.getStats().fallbackReason).toContain('CSP blocked');
    } finally {
      g.Worker = prevWorker; g.Blob = prevBlob; g.URL = prevUrl;
    }
  });

  it('Multi-Account Diff matches 3 tiers, detects quality & metadata gaps, parses Immich manifests, and guards CSV formulas', () => {
    const pri: MediaItem[] = [
      { mediaKey: 'P1', dedupKey: 'DK_1', timestamp: 1_700_000_000_000, creationTimestamp: 1_700_000_000_000, fileName: '=CMD|calc.jpg', size: 2_000_000, takesUpSpace: true, resWidth: 1000, resHeight: 1000 },
      { mediaKey: 'P2', dedupKey: 'DK_P2', timestamp: 1_700_000_010_000, creationTimestamp: 1_700_000_010_000, dHashHex: '0000111122223333', fileName: 'hash.jpg', size: 4_000_000, takesUpSpace: true, isFavorite: true },
      { mediaKey: 'P3', dedupKey: 'DK_P3', timestamp: 1_700_000_020_000, creationTimestamp: 1_700_000_020_000, fileName: 'same_name.png', size: 1_500_000, takesUpSpace: false },
      { mediaKey: 'P4', dedupKey: 'DK_P4', timestamp: 1_700_000_030_000, creationTimestamp: 1_700_000_030_000, fileName: 'only_primary.jpg', size: 1_000_000 },
    ];
    const sec: MediaItem[] = [
      { mediaKey: 'S1', dedupKey: 'DK_1', timestamp: 1_700_000_000_000, creationTimestamp: 1_700_000_000_000, fileName: 'dup.jpg', size: 2_000_000, resWidth: 4000, resHeight: 3000, isFavorite: true, descriptionFull: 'Sunset', geoLocation: { coordinates: [-33.8, 151.2] } },
      { mediaKey: 'S2', dedupKey: 'DK_S2', timestamp: 1_700_000_010_000, creationTimestamp: 1_700_000_010_000, dHashHex: '0000111122223333', fileName: 'hash_copy.jpg', size: 3_000_000, takesUpSpace: true },
      { mediaKey: 'S3', dedupKey: 'DK_S3', timestamp: 1_700_000_021_000, creationTimestamp: 1_700_000_021_000, fileName: 'SAME_NAME.PNG', size: 1_500_000, takesUpSpace: true },
      { mediaKey: 'S4', dedupKey: 'DK_S4', timestamp: 1_700_000_040_000, creationTimestamp: 1_700_000_040_000, fileName: 'only_secondary.jpg', size: 900_000 },
    ];

    const snap = buildAccountSnapshot(sec, 'backup@gmail.com');
    const parsedSnap = parseAccountSnapshot(JSON.stringify(snap));
    expect(parsedSnap.account).toBe('backup@gmail.com');
    expect(parsedSnap.items).toHaveLength(4);

    const immichJson = exportMigrationBundle(sec, [], { format: 'immich', account: 'immich@test' }).content;
    expect(parseAccountSnapshot(immichJson).items).toHaveLength(4);
    expect(() => parseAccountSnapshot('{bad json')).toThrow();

    const diff = diffAccountLibraries(pri, parsedSnap.items, { primaryAccount: 'main@gmail.com', secondaryAccount: parsedSnap.account });
    expect(diff.inBoth).toHaveLength(3);
    expect(diff.onlyInPrimary.map((x) => x.mediaKey)).toEqual(['P4']);
    expect(diff.onlyInSecondary.map((x) => x.mediaKey)).toEqual(['S4']);
    const p1Match = diff.inBoth.find((m) => m.primary.mediaKey === 'P1')!;
    expect(p1Match.matchConfidence).toBe('dedup-key');
    expect(p1Match.betterCopy).toBe('secondary');
    expect(p1Match.metadataGaps).toEqual(['caption', 'gps', 'favorite', 'resolution']);
    expect(diff.betterInSecondaryCount).toBe(1);
    expect(buildMultiAccountDiffCsv(diff)).toContain("'=CMD|calc.jpg");
  });

  it('Burst & Storage ROI Triage ranks buckets by bytes/item, protects favorites, and computes Pareto top-100', () => {
    const baseTs = 1_700_000_000_000;
    const items: MediaItem[] = [
      { mediaKey: 'B1', dedupKey: 'DB1', timestamp: baseTs, creationTimestamp: baseTs, fileName: 'PXL_1.jpg', size: 4_000_000, resWidth: 4000, resHeight: 3000, takesUpSpace: true, isOriginalQuality: true },
      { mediaKey: 'B2', dedupKey: 'DB2', timestamp: baseTs + 1500, creationTimestamp: baseTs, fileName: '=PXL_2.jpg', size: 3_500_000, resWidth: 2000, resHeight: 1500, takesUpSpace: true, isOriginalQuality: true, isFavorite: true },
      { mediaKey: 'B3', dedupKey: 'DB3', timestamp: baseTs + 3000, creationTimestamp: baseTs, fileName: 'PXL_3.jpg', size: 3_000_000, resWidth: 2000, resHeight: 1500, takesUpSpace: true, isOriginalQuality: true },
      { mediaKey: 'VID', dedupKey: 'DV', timestamp: baseTs + 60_000, creationTimestamp: baseTs, fileName: '=4K.mp4', size: 120_000_000, duration: 40_000, takesUpSpace: true },
      { mediaKey: 'SCR', dedupKey: 'DS', timestamp: baseTs + 120_000, creationTimestamp: baseTs, fileName: 'Screenshot_1.png', size: 2_000_000, takesUpSpace: true },
    ];
    const rep = analyzeBurstsAndStorageRoi(items, { burstWindowSec: 5, minBurstSize: 3, excludeFavoritesFromDiscard: true });
    expect(rep.burstGroups).toHaveLength(1);
    expect(rep.burstGroups[0].keeper.mediaKey).toBe('B2');
    expect(rep.burstGroups[0].discardCandidates.map((x) => x.mediaKey)).toEqual(['B1', 'B3']);
    expect(rep.roiBuckets[0].id).toBe('heavy-videos-4k');
    expect(rep.paretoTop100Percent).toBe(100);
    expect(buildBurstRoiCsv(rep)).toContain("'=PXL_2.jpg (+2)");
  });

  it('Automation Playbooks validate, simulate on columnar index, execute with stop isolation, and persist custom playbooks in ToolboxCore', async () => {
    expect(TOOLBOX_VERSION).toBe('3.0.0');
    for (const pb of BUILTIN_PLAYBOOKS) expect(validatePlaybook(pb)).toBeNull();
    const bad: AutomationPlaybook = { ...BUILTIN_PLAYBOOKS[0], steps: [] };
    expect(validatePlaybook(bad)).toContain('at least one step');
    expect(parsePlaybookJson(serializePlaybook(BUILTIN_PLAYBOOKS[0])).id).toBe(BUILTIN_PLAYBOOKS[0].id);

    const store = new LibraryIndexStore('core-v3@example.com', { forceMemory: true });
    const items = makeRichItems(120, 0x3344);
    await store.putMediaBatch(items);

    const api = new PhotosApiClient();
    api.createAlbum = async (name) => `ALB_${name}`;
    api.addItemsToAlbum = async () => ({ ok: true });
    api.setArchive = async () => ({ ok: true });
    api.getBatchMediaInfo = async (keys) => keys.map((k) => ({ mediaKey: k, fileName: `${k}.png`, size: 1_000_000 }));

    const core = new ToolboxCore({ account: 'core-v3@example.com', api, store });
    const custom: AutomationPlaybook = {
      schemaVersion: 'gptb-playbook/1.0', id: 'custom-test', name: 'Custom Test', description: 'Archive screenshots',
      steps: [
        { id: 's1', label: 'Archive PNGs', source: 'library', filter: { type: 'image', fileNameRegex: '\\.png$' }, actionId: 'toArchive', enabled: true },
        { id: 's2', label: 'Disabled step', source: 'library', filter: { favorite: 'true' }, actionId: 'toTrash', enabled: false },
      ],
    };
    const saved = await core.saveCustomPlaybook(custom);
    expect(saved.some((p) => p.id === 'custom-test')).toBe(true);
    const sim = await core.simulatePlaybook(custom);
    expect(sim.steps[1].matchedCount).toBe(0);
    expect(sim.destructiveSteps).toBe(0);
    const directSim = simulatePlaybook(BUILTIN_PLAYBOOKS[0], items);
    expect(directSim.steps.length).toBe(BUILTIN_PLAYBOOKS[0].steps.length);

    const res = await core.executePlaybook(custom, { canaryOnly: true });
    expect(res.canary).toBe(true);
    expect(res.stepsExecuted).toBe(1);

    const stoppableRes = await executePlaybook(BUILTIN_PLAYBOOKS[0], { execute: async (o) => core.execute({ ...o, preloadedItems: items.slice(0, 2) }) }, { isStopped: () => true });
    expect(stoppableRes.stopped).toBe(true);
    expect(stoppableRes.stepsExecuted).toBe(0);

    await core.deleteCustomPlaybook('custom-test');
    expect((await core.getPlaybooks()).some((p) => p.id === 'custom-test')).toBe(false);
    await store.clearAccount();
    store.close();
  });
});
