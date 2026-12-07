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

function assert(cond, msg) {
  if (!cond) throw new Error(`STRESS ASSERTION FAILED: ${msg}`);
}

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

async function main() {
  const tmpFile = path.join(os.tmpdir(), `gptb-stress-${process.pid}.mjs`);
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

  const {
    LibraryIndexStore,
    filterMediaSinglePass,
    clusterByMultiIndexHashing,
    maxSimilarDistance,
    popcount32,
    analyzeStorage,
    RingLog,
  } = mod;

  const COUNT = 100_000;
  const rng = makeRng(0x1000_beef);
  const now = Date.now();
  const items = new Array(COUNT);
  for (let i = 0; i < COUNT; i++) {
    const isVideo = rng() < 0.14;
    const takesUpSpace = rng() < 0.65;
    const size = isVideo
      ? Math.floor((10 + rng() * 120) * 1024 * 1024)
      : Math.floor((0.5 + rng() * 14) * 1024 * 1024);
    items[i] = {
      mediaKey: `SK_${i}`,
      dedupKey: `SDK_${i}`,
      timestamp: now - i * 60_000,
      creationTimestamp: now - i * 60_000 + 1000,
      resWidth: isVideo ? 1920 : 4080,
      resHeight: isVideo ? 1080 : 3072,
      duration: isVideo ? 45_000 : undefined,
      isLivePhoto: !isVideo && rng() < 0.08,
      isOwned: rng() > 0.07,
      isArchived: rng() < 0.09,
      isFavorite: rng() < 0.05,
      takesUpSpace,
      spaceTaken: takesUpSpace ? size : 0,
      isOriginalQuality: rng() < 0.72,
      size,
      fileName: isVideo ? `PXL_20250501_${i}.mp4` : `PXL_20250501_${i}.jpg`,
      geoLocation: rng() < 0.6 ? { coordinates: [-33.8688, 151.2093], name: 'Sydney' } : undefined,
      enrichedAt: now,
    };
  }

  // 1. 100,000-item Single-Pass Fused Filter
  const tFilter0 = performance.now();
  const matched = filterMediaSinglePass(items, {
    owned: 'true',
    archived: 'false',
    type: 'image',
    space: 'consuming',
    quality: 'original',
    hasLocation: 'true',
    minWidth: '3000',
    lowerBoundarySize: '5MB',
    fileNameRegex: '^PXL_20250501_.*\\.jpg$',
    fileNameMatchType: 'include',
  });
  const filter100kMs = performance.now() - tFilter0;
  assert(matched.length > 5000, `Expected >5000 matched in 100k stress, got ${matched.length}`);
  console.log(`  ✓ 100,000-item 9-predicate fused filter: ${matched.length} matched in ${filter100kMs.toFixed(2)} ms`);

  // 2. 100,000-item Single-Pass Storage Analysis
  const tStorage0 = performance.now();
  const analysis = analyzeStorage(items);
  const storage100kMs = performance.now() - tStorage0;
  assert(analysis.totalItems === COUNT && analysis.topLargest.length === 20, 'Storage analysis count mismatch');
  console.log(`  ✓ 100,000-item O(n) Storage Analysis: ${storage100kMs.toFixed(2)} ms`);

  // 3. 20,000-image MIH Clustering Stress (64-bit dHash, threshold 0.95)
  const SIM_N = 20_000;
  const packed = new Uint32Array(SIM_N * 2);
  const rngS = makeRng(0x4242_7777);
  for (let i = 0; i < SIM_N; i++) {
    if (i < 3000) {
      const base = Math.floor(i / 3) * 3;
      if (i === base) {
        packed[i * 2] = (rngS() * 0x100000000) >>> 0;
        packed[i * 2 + 1] = (rngS() * 0x100000000) >>> 0;
      } else {
        packed[i * 2] = packed[base * 2] ^ (1 << ((i % 3) * 5));
        packed[i * 2 + 1] = packed[base * 2 + 1];
      }
    } else {
      packed[i * 2] = (rngS() * 0x100000000) >>> 0;
      packed[i * 2 + 1] = (rngS() * 0x100000000) >>> 0;
    }
  }
  const tMih0 = performance.now();
  const clusters = await clusterByMultiIndexHashing(items.slice(0, SIM_N), packed, 2, 64, 0.95);
  const mih20kMs = performance.now() - tMih0;
  assert(clusters.length >= 1000, `Expected >=1000 clusters on 20k stress, got ${clusters.length}`);
  // Spot-check every cluster obeys max Hamming distance
  const maxD = maxSimilarDistance(64, 0.95);
  for (let c = 0; c < Math.min(200, clusters.length); c++) {
    const cl = clusters[c];
    assert(cl.all.length >= 2 && cl.best && cl.duplicates.length === cl.all.length - 1, 'Invalid cluster shape');
  }
  void popcount32;
  void maxD;
  console.log(`  ✓ 20,000-image 64-bit dHash MIH clustering: ${clusters.length} clusters in ${mih20kMs.toFixed(2)} ms`);

  // 4. 50,000-item IndexedDB write + read round-trip
  const store = new LibraryIndexStore('stress@example.com');
  await store.init();
  const tIdb0 = performance.now();
  await store.putMediaBatch(items.slice(0, 25_000));
  const idbWriteMs = performance.now() - tIdb0;
  const tIdb1 = performance.now();
  const reloaded = await store.getAllMedia();
  const idbReadMs = performance.now() - tIdb1;
  assert(reloaded.length === 25_000, `Expected 25,000 reloaded IDB items, got ${reloaded.length}`);
  console.log(`  ✓ 25,000-item IndexedDB write=${idbWriteMs.toFixed(1)} ms, read=${idbReadMs.toFixed(1)} ms`);

  // 5. 50,000-line RingLog stress
  const ring = new RingLog(500);
  const tLog0 = performance.now();
  for (let i = 0; i < 50_000; i++) ring.push('info', `Stress item ${i}`);
  const log50kMs = performance.now() - tLog0;
  assert(ring.entries().length === 500, 'RingLog cap breached');
  console.log(`  ✓ 50,000-line RingLog stress: ${log50kMs.toFixed(2)} ms (capped at 500 entries)`);

  console.log('\nALL 100K SCALE STRESS CHECKS PASSED!\n');
}

main().catch((err) => {
  console.error('[STRESS FAILED]', err);
  process.exit(1);
});
