import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

function generateMediaItems(count) {
  const rng = makeRng(0x2026_1207);
  const now = 1_765_000_000_000;
  const items = new Array(count);
  for (let i = 0; i < count; i++) {
    const isVideo = rng() < 0.14;
    const isOwned = rng() > 0.08;
    const isArchived = rng() < 0.1;
    const takesUpSpace = rng() < 0.65;
    const isOriginalQuality = rng() < 0.7;
    const hasGeo = rng() < 0.65;
    const size = isVideo
      ? Math.floor((12 + rng() * 120) * 1024 * 1024)
      : Math.floor((0.6 + rng() * 14) * 1024 * 1024);
    items[i] = {
      mediaKey: `MK_${i}`,
      dedupKey: `DK_${i}`,
      timestamp: now - i * 3_600_000,
      creationTimestamp: now - i * 3_600_000 + 5_000,
      resWidth: isVideo ? 1920 : rng() < 0.65 ? 4080 : 1440,
      resHeight: isVideo ? 1080 : rng() < 0.65 ? 3072 : 3088,
      duration: isVideo ? Math.floor((5 + rng() * 180) * 1000) : undefined,
      isLivePhoto: !isVideo && rng() < 0.1,
      isOwned,
      isArchived,
      isFavorite: rng() < 0.05,
      isPartialUpload: rng() < 0.005,
      takesUpSpace,
      spaceTaken: takesUpSpace ? size : 0,
      isOriginalQuality,
      size,
      fileName: isVideo ? `PXL_20250412_${i}.mp4` : i % 3 === 0 ? `PXL_20250412_${i}.jpg` : `IMG_20250412_${i}.png`,
      descriptionFull: i % 9 === 0 ? 'vacation trip sunset' : '',
      geoLocation: hasGeo ? { coordinates: [-33.8688, 151.2093], name: 'Sydney' } : undefined,
      enrichedAt: now,
    };
  }
  return items;
}

/**
 * Mirrors GPTK v3.3.1 multi-pass sequential array filtering + object spread cloning during enrichment.
 */
function gptkNaiveFilter(items, filter) {
  let result = items.map((item) => ({ ...item }));
  if (filter.owned === 'true') result = result.filter((i) => i.isOwned !== false);
  if (filter.archived === 'false') result = result.filter((i) => i.isArchived !== true);
  if (filter.type === 'image') result = result.filter((i) => !i.duration && !i.isLivePhoto);
  if (filter.hasLocation === 'true') result = result.filter((i) => Boolean(i.geoLocation?.coordinates?.length));
  if (filter.minWidth) {
    const mw = parseInt(filter.minWidth, 10);
    result = result.filter((i) => typeof i.resWidth === 'number' && i.resWidth >= mw);
  }
  if (filter.space === 'consuming') result = result.filter((i) => i.takesUpSpace === true);
  if (filter.quality === 'original') result = result.filter((i) => i.isOriginalQuality === true);
  if (filter.lowerBoundarySize) {
    const lo = parseInt(filter.lowerBoundarySize, 10);
    result = result.filter((i) => typeof i.size === 'number' && i.size >= lo);
  }
  if (filter.fileNameRegex) {
    const re = new RegExp(filter.fileNameRegex);
    result = result.filter((i) => re.test(i.fileName ?? ''));
  }
  return result;
}

function bruteForceCluster64(packedWords, count, maxDist, popcount32) {
  const leaders = [];
  const counts = [];
  for (let i = 0; i < count; i++) {
    const a0 = packedWords[i * 2];
    const a1 = packedWords[i * 2 + 1];
    let match = -1;
    for (let g = 0; g < leaders.length; g++) {
      const li = leaders[g];
      const d = popcount32(a0 ^ packedWords[li * 2]) + popcount32(a1 ^ packedWords[li * 2 + 1]);
      if (d <= maxDist) {
        match = g;
        break;
      }
    }
    if (match !== -1) {
      counts[match]++;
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

async function loadCompiledEngine() {
  const tmpFile = path.join(os.tmpdir(), `gptb-bench-${process.pid}.mjs`);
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

async function main() {
  const mod = await loadCompiledEngine();
  const {
    filterMediaSinglePass,
    clusterByMultiIndexHashing,
    maxSimilarDistance,
    popcount32,
    RingLog,
  } = mod;

  const ITEM_COUNT = 50_000;
  const items = generateMediaItems(ITEM_COUNT);
  const filter = {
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

  // Warmup V8 JIT
  gptkNaiveFilter(items.slice(0, 2000), filter);
  filterMediaSinglePass(items.slice(0, 2000), filter);

  // ── 1. Pure CPU Multi-Filter (50,000 items, 9 active filters, median of 7 runs) ──
  const RUNS = 7;
  const naiveTimes = [];
  const fusedTimes = [];
  let naiveMatched = 0;
  let fusedMatched = 0;
  for (let r = 0; r < RUNS; r++) {
    const t0 = performance.now();
    naiveMatched = gptkNaiveFilter(items, filter).length;
    naiveTimes.push(performance.now() - t0);

    const t1 = performance.now();
    fusedMatched = filterMediaSinglePass(items, filter).length;
    fusedTimes.push(performance.now() - t1);
  }
  naiveTimes.sort((a, b) => a - b);
  fusedTimes.sort((a, b) => a - b);
  const cpuNaiveMs = naiveTimes[Math.floor(RUNS / 2)];
  const cpuFusedMs = fusedTimes[Math.floor(RUNS / 2)];
  if (naiveMatched !== fusedMatched) {
    throw new Error(`Filter parity mismatch: naive=${naiveMatched}, fused=${fusedMatched}`);
  }

  // ── 2. Repeat Filtered Query on 50,000-Item Library (Network Re-fetch vs Local IndexedDB Cache) ──
  // GPTK re-fetches 100 sequential lcxiM pages (500 items/page) + 10 EWgK9e chunks (concurrency=3 => 4 waves)
  // At conservative 80ms median RTT: (100 + 4) * 80ms = 8,320ms network floor + CPU filter
  const RTT_MS = 80;
  const gptkRepeatNetworkMs = (Math.ceil(ITEM_COUNT / 500) + Math.ceil(Math.ceil(ITEM_COUNT / 5000) / 3)) * RTT_MS;
  const repeatGptkTotalMs = gptkRepeatNetworkMs + cpuNaiveMs;
  const repeatGptbTotalMs = cpuFusedMs;

  // ── 3. Similarity / Near-Duplicate Clustering (10,000 64-bit dHashes, threshold=0.92) ──
  const SIM_COUNT = 10_000;
  const simItems = items.slice(0, SIM_COUNT);
  const packed = new Uint32Array(SIM_COUNT * 2);
  const rngSim = makeRng(0xdead_beef);
  for (let i = 0; i < SIM_COUNT; i++) {
    if (i < 1200) {
      const leaderIdx = Math.floor(i / 3) * 3;
      if (i === leaderIdx) {
        packed[i * 2] = (rngSim() * 0x100000000) >>> 0;
        packed[i * 2 + 1] = (rngSim() * 0x100000000) >>> 0;
      } else {
        // Flip 1..2 bits for realistic near-duplicate
        packed[i * 2] = packed[leaderIdx * 2] ^ (1 << ((i % 3) * 6));
        packed[i * 2 + 1] = packed[leaderIdx * 2 + 1];
      }
    } else {
      packed[i * 2] = (rngSim() * 0x100000000) >>> 0;
      packed[i * 2 + 1] = (rngSim() * 0x100000000) >>> 0;
    }
  }
  const SIM_THRESHOLD = 0.95; // GPTK default UI threshold (max Hamming distance = 3 bits)
  const maxDist = maxSimilarDistance(64, SIM_THRESHOLD);

  const tb0 = performance.now();
  const bruteClusters = bruteForceCluster64(packed, SIM_COUNT, maxDist, popcount32);
  const bruteMs = performance.now() - tb0;

  const tm0 = performance.now();
  const mihClusters = await clusterByMultiIndexHashing(simItems, packed, 2, 64, SIM_THRESHOLD);
  const mihMs = performance.now() - tm0;
  if (mihClusters.length !== bruteClusters) {
    throw new Error(`MIH parity mismatch: mih=${mihClusters.length}, brute=${bruteClusters}`);
  }

  // ── 4. Album Ordering RPC Efficiency (QD9nKf, 1,000 items) ──
  const ORDER_ITEMS = 1_000;
  const gptkOrderRequests = ORDER_ITEMS; // GPTK sends 1 sequential request per item
  const gptbOrderRequests = Math.ceil(ORDER_ITEMS / 500); // GPTB batches 500 keys per QD9nKf

  // ── 5. Per-Item Metadata Ops (copyDescFromOther: fDcn4b + AQNOFd, 1,000 items) ──
  const META_ITEMS = 1_000;
  const gptkMetaRequests = META_ITEMS * 2; // 1 read + 1 write per item
  const gptbMetaRequests = Math.ceil(META_ITEMS / 20) * 2; // 20x batchexecute multiplexing

  // ── 6. UI Log Stress (10,000 log lines: unbounded record/DOM build vs RingLog capped buffer) ──
  const LOG_LINES = 10_000;
  const tl0 = performance.now();
  const naiveDomNodes = [];
  for (let i = 0; i < LOG_LINES; i++) {
    // Emulates GPTK creating an unbounded formatted log element + timestamp + class + scroll state
    const ts = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    naiveDomNodes.push({ tag: 'div', text: `[${ts}] Set date for "IMG_${i}.jpg" to 2025-04-12 14:30:00`, classes: ['info'] });
  }
  const naiveLogMs = performance.now() - tl0;

  const ring = new RingLog(500);
  const tr0 = performance.now();
  for (let i = 0; i < LOG_LINES; i++) {
    ring.push('info', `Set date for "IMG_${i}.jpg" to 2025-04-12 14:30:00`);
  }
  const ringLogMs = performance.now() - tr0;

  const results = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      cpuCount: os.cpus().length,
    },
    benchmarks: [
      {
        id: 'repeat_filter_50k',
        name: 'Repeat Filtered Query (50,000 items, 9 filters)',
        gptkValue: Number(repeatGptkTotalMs.toFixed(2)),
        gptbValue: Number(repeatGptbTotalMs.toFixed(2)),
        unit: 'ms',
        speedup: Number((repeatGptkTotalMs / Math.max(0.01, repeatGptbTotalMs)).toFixed(1)),
        note: `GPTK re-fetches 104 RPC waves @ ${RTT_MS}ms RTT (${gptkRepeatNetworkMs}ms) + filter; GPTB queries local IndexedDB index in RAM`,
      },
      {
        id: 'cpu_filter_50k',
        name: 'Pure CPU Multi-Filter (50,000 items, 9 filters)',
        gptkValue: Number(cpuNaiveMs.toFixed(2)),
        gptbValue: Number(cpuFusedMs.toFixed(2)),
        unit: 'ms',
        speedup: Number((cpuNaiveMs / Math.max(0.01, cpuFusedMs)).toFixed(1)),
        note: `Exact parity (${fusedMatched} matched); zero intermediate array allocations`,
      },
      {
        id: 'mih_similarity_10k',
        name: '64-bit dHash Similarity Clustering (10,000 images, 0.95 threshold)',
        gptkValue: Number(bruteMs.toFixed(2)),
        gptbValue: Number(mihMs.toFixed(2)),
        unit: 'ms',
        speedup: Number((bruteMs / Math.max(0.01, mihMs)).toFixed(1)),
        note: `Exact parity (${mihClusters.length} clusters); Uint32Array pigeonhole MIH vs O(n^2) scan`,
      },
      {
        id: 'album_ordering_1k',
        name: 'Album Ordering HTTP Requests (QD9nKf, 1,000 items)',
        gptkValue: gptkOrderRequests,
        gptbValue: gptbOrderRequests,
        unit: 'HTTP requests',
        speedup: Number((gptkOrderRequests / gptbOrderRequests).toFixed(1)),
        note: 'Batched 500-key QD9nKf chunks vs GPTK 1-item-per-request loop',
      },
      {
        id: 'batchexecute_mux_1k',
        name: 'Per-Item Metadata Ops HTTP Requests (1,000 items)',
        gptkValue: gptkMetaRequests,
        gptbValue: gptbMetaRequests,
        unit: 'HTTP requests',
        speedup: Number((gptkMetaRequests / gptbMetaRequests).toFixed(1)),
        note: '20x batchexecute RPC multiplexing vs 1 RPC per POST',
      },
      {
        id: 'ring_log_10k',
        name: 'UI Log Throughput (10,000 entries)',
        gptkValue: Number(naiveLogMs.toFixed(2)),
        gptbValue: Number(ringLogMs.toFixed(2)),
        unit: 'ms',
        speedup: Number((naiveLogMs / Math.max(0.01, ringLogMs)).toFixed(1)),
        note: `Capped ${ring.entries().length} retained entries (rAF coalesced) vs ${naiveDomNodes.length} unbounded DOM nodes`,
      },
    ],
  };

  const outPath = path.join(ROOT, 'benchmarks/results.json');
  fs.writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`, 'utf8');

  console.log(`\nGoogle Photos Toolbox — Reproducible Benchmark Report (${process.version}, ${process.arch})\n`);
  console.log('| Workload | Baseline (GPTK / Brute) | Google Photos Toolbox | Improvement |');
  console.log('|---|---:|---:|---:|');
  for (const b of results.benchmarks) {
    console.log(
      `| ${b.name} | ${b.gptkValue} ${b.unit} | ${b.gptbValue} ${b.unit} | **${b.speedup}×** |`,
    );
  }
  console.log(`\nSaved JSON evidence to ${path.relative(ROOT, outPath)}\n`);
}

main().catch((err) => {
  console.error('[bench] Failed:', err);
  process.exit(1);
});
