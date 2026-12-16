import 'fake-indexeddb/auto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');

function assert(cond, msg) { if (!cond) throw new Error(`500K STRESS FAILED: ${msg}`); }

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

async function main() {
  const outArg = process.argv.find((a) => a.startsWith('--out='));
  const outPath = outArg ? path.resolve(ROOT, outArg.slice('--out='.length)) : path.join(ROOT, 'benchmarks/stress-500k.json');

  const tmpFile = path.join(os.tmpdir(), `gptb-stress500k-${process.pid}.mjs`);
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/index.ts')], bundle: true, format: 'esm', platform: 'node', target: 'node20', outfile: tmpFile,
  });
  const mod = await import(pathToFileURL(tmpFile).href);
  fs.rmSync(tmpFile, { force: true });

  const {
    ColumnarMediaIndex, LibraryIndexStore, filterMediaSinglePass, clusterByMultiIndexHashing,
    analyzeStorage, forecastStorageQuota, auditSharedLibraryQuota,
    analyzeBurstsAndStorageRoi, diffAccountLibraries, BUILTIN_PLAYBOOKS, simulatePlaybook, RingLog,
  } = mod;

  const COUNT = 500_000;
  const rng = makeRng(0x500_cafe);
  const now = Date.now();
  const yearSpanMs = 355 * 24 * 3600 * 1000;
  const items = new Array(COUNT);
  let totalConsumingBytes = 0;

  for (let i = 0; i < COUNT; i++) {
    const isVideo = rng() < 0.14;
    const takesUpSpace = rng() < 0.65;
    const size = isVideo ? Math.floor((10 + rng() * 120) * 1048576) : Math.floor((0.5 + rng() * 14) * 1048576);
    const ts = i < 2000
      ? Math.floor(now - Math.floor(i / 4) * 90_000 - (i % 4) * 1200)
      : Math.floor(now - (i / COUNT) * yearSpanMs);
    const spaceTaken = takesUpSpace ? size : 0;
    totalConsumingBytes += spaceTaken;
    items[i] = {
      mediaKey: `K500_${i}`, dedupKey: `D500_${i}`, timestamp: ts, creationTimestamp: ts + 1000, timezoneOffset: 36_000_000,
      resWidth: isVideo ? 1920 : 4080, resHeight: isVideo ? 1080 : 3072, duration: isVideo ? 45_000 : undefined,
      isLivePhoto: !isVideo && rng() < 0.08, isOwned: rng() > 0.07, isArchived: rng() < 0.09, isFavorite: rng() < 0.05,
      takesUpSpace, spaceTaken, isOriginalQuality: rng() < 0.72, size,
      fileName: isVideo ? `PXL_20250501_${i}.mp4` : `PXL_20250501_${i}.jpg`,
      descriptionFull: i % 10 === 0 ? `Note ${i}` : '',
      geoLocation: rng() < 0.6 ? { coordinates: [-33.8688, 151.2093], name: 'Sydney' } : undefined,
      enrichedAt: now,
    };
  }

  const filter = {
    owned: 'true', archived: 'false', type: 'image', space: 'consuming', quality: 'original',
    hasLocation: 'true', minWidth: '3000', lowerBoundarySize: '5MB',
    fileNameRegex: '^PXL_20250501_.*\\.jpg$', fileNameMatchType: 'include',
  };

  const tBuild0 = performance.now();
  const colIdx = ColumnarMediaIndex.build(items);
  const colBuildMs = performance.now() - tBuild0;

  ColumnarMediaIndex.build(items.slice(0, 1000)).queryItems(filter);
  const tQuery0 = performance.now();
  const colMatched = colIdx.queryItems(filter);
  const colQueryMs = performance.now() - tQuery0;

  const tRef0 = performance.now();
  const refMatched = filterMediaSinglePass(items, filter);
  const singlePassMs = performance.now() - tRef0;
  assert(colMatched.length === refMatched.length && colMatched.length > 25_000, `500k filter mismatch: col=${colMatched.length}, ref=${refMatched.length}`);

  const tStoreAna0 = performance.now();
  const fastAna = colIdx.analyzeStorageFast();
  const fastStorageMs = performance.now() - tStoreAna0;
  const refAna = analyzeStorage(items);
  assert(fastAna.totalItems === COUNT && fastAna.consumingBytes === refAna.consumingBytes, '500k analyzeStorageFast mismatch');

  // 100,000-image 64-bit MIH clustering
  const SIM_N = 100_000;
  const packed = new Uint32Array(SIM_N * 2);
  const rngS = makeRng(0x100_9876);
  for (let i = 0; i < SIM_N; i++) {
    if (i < 12_000) {
      const base = Math.floor(i / 3) * 3;
      if (i === base) { packed[i * 2] = (rngS() * 0x100000000) >>> 0; packed[i * 2 + 1] = (rngS() * 0x100000000) >>> 0; }
      else { packed[i * 2] = packed[base * 2] ^ (1 << ((i % 3) * 5)); packed[i * 2 + 1] = packed[base * 2 + 1]; }
    } else { packed[i * 2] = (rngS() * 0x100000000) >>> 0; packed[i * 2 + 1] = (rngS() * 0x100000000) >>> 0; }
  }
  const tMih0 = performance.now();
  const clusters = await clusterByMultiIndexHashing(items.slice(0, SIM_N), packed, 2, 64, 0.95);
  const mih100kMs = performance.now() - tMih0;
  assert(clusters.length >= 4000, `Expected >=4000 clusters on 100k MIH, got ${clusters.length}`);

  // 100,000-item Chunked IndexedDB v2 write + cold reopen read
  const idbDb = `stress500k_${Date.now()}`;
  const st1 = new LibraryIndexStore('stress500k@example.com', { dbName: idbDb });
  await st1.init();
  const tIdbW = performance.now();
  await st1.putMediaBatch(items.slice(0, 100_000));
  const idbWrite100kMs = performance.now() - tIdbW;
  st1.close();
  const st2 = new LibraryIndexStore('stress500k@example.com', { dbName: idbDb });
  const tIdbR = performance.now();
  const idbLoaded = await st2.getAllMedia();
  const idbRead100kMs = performance.now() - tIdbR;
  st2.close();
  assert(idbLoaded.length === 100_000, `Expected 100,000 IDB items, got ${idbLoaded.length}`);

  // 500,000-item Quota Forecast & Shared Audit
  const quota = { usedByGPhotos: totalConsumingBytes, totalUsed: Math.floor(totalConsumingBytes * 1.05), totalAvailable: Math.floor(totalConsumingBytes * 1.3) };
  const tFore0 = performance.now();
  const forecast = forecastStorageQuota(items, quota, { nowMs: now });
  const forecast500kMs = performance.now() - tFore0;
  assert(forecast.monthlySeries.length === 12 && forecast.monthlyBurnBytes > 0, '500k forecast failed');

  const albums = Array.from({ length: 20 }, (_, k) => ({ mediaKey: `A_${k}`, title: `Album ${k}`, isShared: k >= 15, itemCount: 250 }));
  const membership = new Map(albums.map((a, k) => [a.mediaKey, new Set(items.slice(k * 200, (k + 1) * 200).map((x) => x.mediaKey))]));
  const tAud0 = performance.now();
  const audit = auditSharedLibraryQuota(items, albums, membership);
  const audit500kMs = performance.now() - tAud0;
  assert(audit.totalLibraryConsumingBytes > 0 && audit.albums.length >= 5, '500k shared audit failed');

  // 500,000-item Burst & ROI Triage
  const tBurst0 = performance.now();
  const burst = analyzeBurstsAndStorageRoi(items);
  const burst500kMs = performance.now() - tBurst0;
  assert(burst.burstGroups.length >= 400 && burst.roiBuckets.length === 6, '500k burst triage failed');

  // 250k vs 250k Multi-Account Diff
  const tDiff0 = performance.now();
  const diff = diffAccountLibraries(items.slice(0, 250_000), items.slice(200_000, 450_000));
  const diff250kMs = performance.now() - tDiff0;
  assert(diff.inBoth.length === 50_000, `Expected 50,000 overlap, got ${diff.inBoth.length}`);

  // 500,000-item 4-Playbook Simulation
  const tPlay0 = performance.now();
  let playTotal = 0;
  for (const pb of BUILTIN_PLAYBOOKS) playTotal += simulatePlaybook(pb, items, { columnarIndex: colIdx }).totalMatchedAcrossSteps;
  const playbooks500kMs = performance.now() - tPlay0;
  assert(playTotal > 0, '500k playbook sim returned 0');

  // 100,000-line RingLog
  const ring = new RingLog(500);
  const tLog0 = performance.now();
  for (let i = 0; i < 100_000; i++) ring.push('info', `Stress ${i}`);
  const log100kMs = performance.now() - tLog0;
  assert(ring.entries().length === 500, 'RingLog cap breached');

  const summary = {
    generatedAt: new Date().toISOString(),
    environment: { node: process.version, arch: process.arch, cpuCount: os.cpus().length },
    itemCount: COUNT,
    metrics: {
      colBuildMs: Number(colBuildMs.toFixed(2)),
      colQueryMs: Number(colQueryMs.toFixed(2)),
      singlePassMs: Number(singlePassMs.toFixed(2)),
      colMatchedCount: colMatched.length,
      fastStorageMs: Number(fastStorageMs.toFixed(2)),
      mih100kMs: Number(mih100kMs.toFixed(2)),
      mih100kClusters: clusters.length,
      idbWrite100kMs: Number(idbWrite100kMs.toFixed(1)),
      idbRead100kMs: Number(idbRead100kMs.toFixed(1)),
      forecast500kMs: Number(forecast500kMs.toFixed(2)),
      audit500kMs: Number(audit500kMs.toFixed(2)),
      burst500kMs: Number(burst500kMs.toFixed(2)),
      burstGroups: burst.burstGroups.length,
      diff250kMs: Number(diff250kMs.toFixed(2)),
      playbooks500kMs: Number(playbooks500kMs.toFixed(2)),
      log100kMs: Number(log100kMs.toFixed(2)),
    },
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  console.log('\n500,000-PHOTO STRESS METRICS:', JSON.stringify(summary.metrics, null, 2));
  console.log('\nALL 500K SCALE STRESS CHECKS PASSED!\n');
}

main().catch((err) => { console.error('[500K STRESS FAILED]', err); process.exit(1); });
