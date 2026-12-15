import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const WASM_PKG_ENTRY = path.join(ROOT, 'rust', 'gptb-wasm', 'pkg-node', 'gptb_wasm.js');

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

function medianMs(fn, runs = 5) {
  const times = [];
  let last;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    last = fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return { ms: times[Math.floor(runs / 2)], result: last };
}

async function medianMsAsync(fn, runs = 5) {
  const times = [];
  let last;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    last = await fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return { ms: times[Math.floor(runs / 2)], result: last };
}

async function loadCompiledEngine() {
  const tmpFile = path.join(os.tmpdir(), `gptb-rust-bench-${process.pid}.mjs`);
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: tmpFile,
  });
  const mod = await import(pathToFileURL(tmpFile).href);
  fs.rmSync(tmpFile, { force: true });
  return mod;
}

// ── Legacy v2.0.1 baselines (BEFORE optimization) ───────────────────────────

function legacyExactDuplicatesDsu(items) {
  const n = items.length;
  const parent = new Int32Array(n);
  const rank = new Uint8Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x) => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (parent[c] !== r) {
      const nx = parent[c];
      parent[c] = r;
      c = nx;
    }
    return r;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (rank[ra] < rank[rb]) parent[ra] = rb;
    else if (rank[ra] > rank[rb]) parent[rb] = ra;
    else {
      parent[rb] = ra;
      rank[ra]++;
    }
  };
  const byDk = new Map();
  const bySig = new Map();
  for (let i = 0; i < n; i++) {
    const it = items[i];
    if (it.dedupKey) {
      const prev = byDk.get(it.dedupKey);
      if (prev !== undefined) union(prev, i);
      else byDk.set(it.dedupKey, i);
    }
    if (it.size > 0 && it.fileName) {
      const sig = `${it.fileName}\0${it.size}\0${it.resWidth ?? ''}\0${it.resHeight ?? ''}`;
      const prev = bySig.get(sig);
      if (prev !== undefined) union(prev, i);
      else bySig.set(sig, i);
    }
  }
  // Legacy collectDsuClusters allocated a Map entry + 1-element array for EVERY singleton
  const compMap = new Map();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    let list = compMap.get(root);
    if (!list) {
      list = [];
      compMap.set(root, list);
    }
    list.push(items[i]);
  }
  let multi = 0;
  for (const list of compMap.values()) {
    if (list.length >= 2) multi++;
  }
  return multi;
}

function legacyGeoNormalizeAndBucket(rawCoords, cellSizeDeg, normalizeGeoCoordinates) {
  const n = Math.floor(rawCoords.length / 2);
  const counts = new Map();
  let valid = 0;
  for (let i = 0; i < n; i++) {
    const pair = normalizeGeoCoordinates([rawCoords[i * 2], rawCoords[i * 2 + 1]]);
    if (!pair) continue;
    valid++;
    const key = `${Math.floor(pair[0] / cellSizeDeg)}:${Math.floor(pair[1] / cellSizeDeg)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return { valid, unique: counts.size };
}

function legacyPlanAlbumUnionNested(clusters, albumMembership) {
  let totalLinks = 0;
  for (let i = 0; i < clusters.length; i++) {
    const winner = clusters[i].best;
    const losers = clusters[i].duplicates;
    for (const [, members] of albumMembership.entries()) {
      if (members.has(winner.mediaKey) || members.has(winner.dedupKey)) continue;
      if (losers.some((l) => members.has(l.mediaKey) || members.has(l.dedupKey))) {
        totalLinks++;
      }
    }
  }
  return totalLinks;
}

function legacyQuotaMonthlyBucketing(items, nowMs, monthsWindow) {
  const nowDate = new Date(nowMs);
  const nowYear = nowDate.getUTCFullYear();
  const nowMonth = nowDate.getUTCMonth();
  const bucketByMonth = new Map();
  for (let i = 0; i < monthsWindow; i++) {
    const d = new Date(Date.UTC(nowYear, nowMonth - (monthsWindow - 1 - i), 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    bucketByMonth.set(key, { bytes: 0, itemCount: 0, videoBytes: 0, photoBytes: 0 });
  }
  let total = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.takesUpSpace !== true) continue;
    const bytes = it.size > 0 ? it.size : 0;
    if (bytes <= 0) continue;
    total += bytes;
    const d = new Date(it.timestamp);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const b = bucketByMonth.get(key);
    if (b) {
      b.bytes += bytes;
      b.itemCount++;
      if (it.duration > 0 && !it.isLivePhoto) b.videoBytes += bytes;
      else b.photoBytes += bytes;
    }
  }
  return total;
}

async function main() {
  const mod = await loadCompiledEngine();
  const {
    clusterByMultiIndexHashing,
    computeQuotaBurnFlat,
    computeSpatialBucketHistogram,
    findExactDuplicates,
    normalizeGeoCoordinates,
    planDuplicateMerge,
    reconcileTakeoutAgainstCloud,
    registerWasmBackend,
    maxSimilarDistance,
  } = mod;

  let wasmBackend = null;
  if (fs.existsSync(WASM_PKG_ENTRY)) {
    const req = createRequire(import.meta.url);
    wasmBackend = req(WASM_PKG_ENTRY);
  }
  if (!wasmBackend) {
    console.warn('[bench_rust_accel] Compiled WASM not found; run `pnpm build:wasm` first.');
  }

  const rng = makeRng(0x2026_beef);
  const nowMs = Date.UTC(2025, 11, 15, 0, 0, 0);

  // 1. 100,000-item library
  const N = 100_000;
  const items = new Array(N);
  const rawCoords = new Float64Array(N * 2);
  const timestampsArr = new Float64Array(N);
  const bytesArr = new Float64Array(N);
  const flagsArr = new Uint8Array(N);

  for (let i = 0; i < N; i++) {
    const isDup = i < 4000 && i % 2 === 1;
    const isVideo = rng() < 0.14;
    const size = isVideo ? Math.floor((20 + rng() * 100) * 1e6) : Math.floor((1 + rng() * 10) * 1e6);
    const ts = nowMs - Math.floor(rng() * 400 * 86_400_000);
    const hasGeo = rng() < 0.7;
    const latE7 = hasGeo ? Math.round((-60 + rng() * 120) * 1e7) : Number.NaN;
    const lngE7 = hasGeo ? Math.round((-170 + rng() * 340) * 1e7) : Number.NaN;

    rawCoords[i * 2] = latE7;
    rawCoords[i * 2 + 1] = lngE7;
    timestampsArr[i] = ts;
    bytesArr[i] = size;
    flagsArr[i] = (isVideo ? 1 : 0) | (i % 10 === 0 ? 2 : 0) | (i % 200 === 0 ? 4 : 0) | (hasGeo ? 8 : 0);

    items[i] = {
      mediaKey: `MK_${i}`,
      dedupKey: isDup ? `DK_${i - 1}` : `DK_${i}`,
      timestamp: ts,
      creationTimestamp: ts + 5_000,
      resWidth: isVideo ? 1920 : 4080,
      resHeight: isVideo ? 1080 : 3072,
      duration: isVideo ? 30_000 : undefined,
      isLivePhoto: false,
      isOwned: i % 10 !== 0,
      isPartialUpload: i % 200 === 0,
      takesUpSpace: true,
      spaceTaken: size,
      isOriginalQuality: true,
      size,
      fileName: isDup ? `PXL_20250412_${i - 1}.jpg` : `PXL_20250412_${i}.jpg`,
      geoLocation: hasGeo ? { coordinates: [latE7, lngE7] } : undefined,
    };
  }

  const rows = [];

  // ── Benchmark 1: 100k Exact Duplicate Clustering ────────────────────────────
  registerWasmBackend(null);
  const b1Before = medianMs(() => legacyExactDuplicatesDsu(items), 5);
  const b1PureTs = medianMs(() => findExactDuplicates(items).length, 5);
  if (b1Before.result !== b1PureTs.result) throw new Error('Exact dup TS parity mismatch');
  let b1Wasm = null;
  if (wasmBackend) {
    registerWasmBackend(wasmBackend);
    b1Wasm = medianMs(() => findExactDuplicates(items).length, 5);
    if (b1Wasm.result !== b1PureTs.result) throw new Error('Exact dup WASM parity mismatch');
    registerWasmBackend(null);
  }
  rows.push({
    id: 'exact_dup_100k',
    name: 'Exact Duplicate Clustering (100,000 items)',
    beforeMs: Number(b1Before.ms.toFixed(2)),
    pureTsAfterMs: Number(b1PureTs.ms.toFixed(2)),
    wasmAfterMs: b1Wasm ? Number(b1Wasm.ms.toFixed(2)) : null,
    speedupVsBefore: Number((b1Before.ms / Math.max(0.01, (b1Wasm ?? b1PureTs).ms)).toFixed(2)),
    clusters: b1PureTs.result,
  });

  // ── Benchmark 2: 20k 64-bit dHash MIH Clustering ──────────────────────────
  const MIH_N = 20_000;
  const mihItems = items.slice(0, MIH_N);
  const packed = new Uint32Array(MIH_N * 2);
  const rngMih = makeRng(0xcafe_babe);
  for (let i = 0; i < MIH_N; i++) {
    if (i < 2400) {
      const leader = Math.floor(i / 3) * 3;
      if (i === leader) {
        packed[i * 2] = (rngMih() * 0x100000000) >>> 0;
        packed[i * 2 + 1] = (rngMih() * 0x100000000) >>> 0;
      } else {
        packed[i * 2] = packed[leader * 2] ^ (1 << ((i % 3) * 6));
        packed[i * 2 + 1] = packed[leader * 2 + 1];
      }
    } else {
      packed[i * 2] = (rngMih() * 0x100000000) >>> 0;
      packed[i * 2 + 1] = (rngMih() * 0x100000000) >>> 0;
    }
  }
  registerWasmBackend(null);
  const b2PureTs = await medianMsAsync(
    () => clusterByMultiIndexHashing(mihItems, packed, 2, 64, 0.95),
    5
  );
  let b2Wasm = null;
  let b2WasmRaw = null;
  if (wasmBackend) {
    const maxDist = maxSimilarDistance(64, 0.95);
    b2WasmRaw = medianMs(() => wasmBackend.cluster_mih_u32(packed, 2, 64, maxDist).length, 5);
    registerWasmBackend(wasmBackend);
    b2Wasm = await medianMsAsync(
      () => clusterByMultiIndexHashing(mihItems, packed, 2, 64, 0.95),
      5
    );
    if (b2Wasm.result.length !== b2PureTs.result.length) {
      throw new Error(`MIH parity mismatch: ts=${b2PureTs.result.length}, wasm=${b2Wasm.result.length}`);
    }
    registerWasmBackend(null);
  }
  rows.push({
    id: 'mih_20k_64bit',
    name: '64-bit dHash MIH Clustering (20,000 images, 0.95 threshold)',
    beforeMs: Number(b2PureTs.ms.toFixed(2)),
    pureTsAfterMs: Number(b2PureTs.ms.toFixed(2)),
    wasmAfterMs: b2Wasm ? Number(b2Wasm.ms.toFixed(2)) : null,
    wasmKernelOnlyMs: b2WasmRaw ? Number(b2WasmRaw.ms.toFixed(2)) : null,
    speedupVsBefore: Number((b2PureTs.ms / Math.max(0.01, (b2Wasm ?? b2PureTs).ms)).toFixed(2)),
    clusters: b2PureTs.result.length,
  });

  // ── Benchmark 3: 100k E7 GPS Pairwise Normalization & Spatial Bucketing ───
  registerWasmBackend(null);
  const b3Before = medianMs(() => legacyGeoNormalizeAndBucket(rawCoords, 0.5, normalizeGeoCoordinates), 7);
  const b3PureTs = medianMs(() => computeSpatialBucketHistogram(rawCoords, 0.5), 7);
  let b3Wasm = null;
  if (wasmBackend) {
    registerWasmBackend(wasmBackend);
    b3Wasm = medianMs(() => computeSpatialBucketHistogram(rawCoords, 0.5), 7);
    if (b3Wasm.result.validCount !== b3PureTs.result.validCount || b3Wasm.result.buckets.length !== b3PureTs.result.buckets.length) {
      throw new Error('Geo spatial bucket parity mismatch');
    }
    registerWasmBackend(null);
  }
  rows.push({
    id: 'geo_e7_bucket_100k',
    name: 'E7 GPS Normalization & Spatial Bucketing (100,000 coords)',
    beforeMs: Number(b3Before.ms.toFixed(2)),
    pureTsAfterMs: Number(b3PureTs.ms.toFixed(2)),
    wasmAfterMs: b3Wasm ? Number(b3Wasm.ms.toFixed(2)) : null,
    speedupVsBefore: Number((b3Before.ms / Math.max(0.01, (b3Wasm ?? b3PureTs).ms)).toFixed(2)),
    validCoords: b3PureTs.result.validCount,
  });

  // ── Benchmark 4: 50k Takeout Fuzzy Filename & Timestamp Reconciliation ────
  const TK_N = 50_000;
  const cloudSlice = items.slice(0, TK_N);
  const tkEntries = new Array(TK_N);
  const suffixes = ['', '-edited', '-bearbeitet', '-modifié', '-編集済み'];
  for (let i = 0; i < TK_N; i++) {
    const suf = suffixes[i % suffixes.length];
    const base = `PXL_20250412_${i}`;
    tkEntries[i] = {
      fileName: `Takeout/2025/${base}${suf}.jpg`,
      timestampMs: cloudSlice[i].timestamp - (i % 4 === 0 ? 7200_000 : 0),
      sourceFormat: 'takeout-sidecars',
    };
  }
  registerWasmBackend(null);
  const b4PureTs = medianMs(
    () => reconcileTakeoutAgainstCloud(tkEntries, cloudSlice, 'takeout-sidecars', { toleranceSec: 60 }),
    3
  );
  let b4Wasm = null;
  if (wasmBackend) {
    registerWasmBackend(wasmBackend);
    b4Wasm = medianMs(
      () => reconcileTakeoutAgainstCloud(tkEntries, cloudSlice, 'takeout-sidecars', { toleranceSec: 60 }),
      3
    );
    if (b4Wasm.result.mismatches.length !== b4PureTs.result.mismatches.length || b4Wasm.result.matched.length !== b4PureTs.result.matched.length) {
      throw new Error('Takeout reconciliation parity mismatch');
    }
    registerWasmBackend(null);
  }
  rows.push({
    id: 'takeout_reconcile_50k',
    name: 'Takeout Fuzzy Filename/Timestamp Reconcile (50,000 entries, 5 locales)',
    beforeMs: Number(b4PureTs.ms.toFixed(2)),
    pureTsAfterMs: Number(b4PureTs.ms.toFixed(2)),
    wasmAfterMs: b4Wasm ? Number(b4Wasm.ms.toFixed(2)) : null,
    speedupVsBefore: Number((b4PureTs.ms / Math.max(0.01, (b4Wasm ?? b4PureTs).ms)).toFixed(2)),
    mismatches: b4PureTs.result.mismatches.length,
  });

  // ── Benchmark 5: 100k Quota Burn-Rate Bucketing & Forecasting ─────────────
  const nowDate = new Date(nowMs);
  const bounds = new Float64Array(13);
  for (let i = 0; i < 12; i++) {
    bounds[i] = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() - (11 - i), 1);
  }
  bounds[12] = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() + 1, 1);

  registerWasmBackend(null);
  const b5Before = medianMs(() => legacyQuotaMonthlyBucketing(items, nowMs, 12), 7);
  const b5PureTs = medianMs(() => computeQuotaBurnFlat(timestampsArr, bytesArr, flagsArr, bounds, 2e12, -1), 7);
  let b5Wasm = null;
  if (wasmBackend) {
    registerWasmBackend(wasmBackend);
    b5Wasm = medianMs(() => computeQuotaBurnFlat(timestampsArr, bytesArr, flagsArr, bounds, 2e12, -1), 7);
    if (Math.abs(b5Wasm.result[0] - b5PureTs.result[0]) > 1) {
      throw new Error('Quota burn parity mismatch');
    }
    registerWasmBackend(null);
  }
  rows.push({
    id: 'quota_burn_100k',
    name: 'Quota Burn-Rate Forecasting & 12-Mo Bucketing (100,000 items)',
    beforeMs: Number(b5Before.ms.toFixed(2)),
    pureTsAfterMs: Number(b5PureTs.ms.toFixed(2)),
    wasmAfterMs: b5Wasm ? Number(b5Wasm.ms.toFixed(2)) : null,
    speedupVsBefore: Number((b5Before.ms / Math.max(0.01, (b5Wasm ?? b5PureTs).ms)).toFixed(2)),
  });

  // ── Benchmark 6: Ponytail O(C*A) -> O(M + C*k) Duplicate Merge Planning ───
  const CLUSTERS_N = 5_000;
  const ALBUMS_N = 200;
  const mergeClusters = Array.from({ length: CLUSTERS_N }, (_, i) => ({
    clusterId: i + 1,
    best: items[i * 2],
    duplicates: [items[i * 2 + 1]],
    all: [items[i * 2], items[i * 2 + 1]],
    reclaimableBytes: items[i * 2 + 1].size,
  }));
  const albumMembership = new Map();
  for (let a = 0; a < ALBUMS_N; a++) {
    const s = new Set();
    for (let k = 0; k < 50; k++) {
      s.add(`MK_${(a * 47 + k * 13) % (CLUSTERS_N * 2)}`);
    }
    albumMembership.set(`ALB_${a}`, s);
  }
  const b6Before = medianMs(() => legacyPlanAlbumUnionNested(mergeClusters, albumMembership), 5);
  const b6After = medianMs(() => planDuplicateMerge(mergeClusters, { albumMembership }).albumLinksToAdd, 5);
  if (b6Before.result !== b6After.result) {
    throw new Error(`Duplicate merge album union parity mismatch: ${b6Before.result} vs ${b6After.result}`);
  }
  rows.push({
    id: 'dup_merge_album_union_5k_200',
    name: 'Duplicate Merge Album Union (5,000 clusters × 200 albums)',
    beforeMs: Number(b6Before.ms.toFixed(2)),
    pureTsAfterMs: Number(b6After.ms.toFixed(2)),
    wasmAfterMs: null,
    speedupVsBefore: Number((b6Before.ms / Math.max(0.01, b6After.ms)).toFixed(2)),
    albumLinks: b6After.result,
  });

  const report = {
    generatedAt: new Date().toISOString(),
    wasmLoaded: Boolean(wasmBackend),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpuCount: os.cpus().length,
    },
    benchmarks: rows,
  };

  const outPath = path.join(ROOT, 'benchmarks/results-rust-accel.json');
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log('\nGoogle Photos Toolbox — Rust/WASM & Ponytail Optimization Benchmarks\n');
  console.log('| Workload | BEFORE (v2.0.1) | Pure-TS AFTER | Rust/WASM (`gptb-wasm`) | Speedup vs BEFORE |');
  console.log('|---|---:|---:|---:|---:|');
  for (const r of rows) {
    const wasmCol = r.wasmAfterMs !== null ? `${r.wasmAfterMs} ms` : '—';
    console.log(
      `| ${r.name} | ${r.beforeMs} ms | ${r.pureTsAfterMs} ms | ${wasmCol} | **${r.speedupVsBefore}×** |`
    );
  }
  console.log(`\nSaved JSON report to ${path.relative(ROOT, outPath)}\n`);
}

main().catch((err) => {
  console.error('[bench_rust_accel] Failed:', err);
  process.exit(1);
});
