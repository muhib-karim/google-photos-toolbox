import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseDateFromFilename } from '../src/engine/date-parser';
import { planDuplicateMerge } from '../src/engine/duplicate-merger';
import { buildImmichManifest, buildMigrationPreflight, exportMigrationBundle } from '../src/engine/migration-bridge';
import { forecastStorageQuota } from '../src/engine/quota-forecast';
import { auditSharedLibraryQuota, buildSharedAuditCsv } from '../src/engine/shared-audit';
import { clusterByMultiIndexHashing, findExactDuplicates } from '../src/engine/similarity';
import { parseTakeoutInput, reconcileTakeoutAgainstCloud } from '../src/engine/takeout-reconciler';
import {
  computeQuotaBurnFlat,
  computeSpatialBucketHistogram,
  filterGeoBoundingBoxBatch,
  getAccelBackendName,
  hashCanonicalKeysBatch,
  normalizeAndBucketGeoBatch,
  registerWasmBackend,
  type GptbWasmBackend,
} from '../src/engine/wasm-accel';
import { LibraryIndexStore } from '../src/storage/idb-index';
import type { Album, MediaItem, SimilarityCluster, TakeoutEntry } from '../src/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const WASM_PKG_ENTRY = path.join(ROOT, 'rust', 'gptb-wasm', 'pkg-node', 'gptb_wasm.js');

let wasmBackend: GptbWasmBackend | null = null;

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}

function makeMediaItem(i: number, overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    mediaKey: `MK_${i}`,
    dedupKey: `DK_${i}`,
    timestamp: 1_710_000_000_000 - i * 60_000,
    creationTimestamp: 1_710_000_005_000 - i * 60_000,
    resWidth: 4000,
    resHeight: 3000,
    size: 4_000_000 + (i % 7) * 500_000,
    takesUpSpace: true,
    spaceTaken: 4_000_000 + (i % 7) * 500_000,
    isOriginalQuality: true,
    isOwned: true,
    fileName: `PXL_20250412_${i}.jpg`,
    ...overrides,
  };
}

beforeAll(() => {
  if (process.env.GPTB_DISABLE_WASM !== '1' && fs.existsSync(WASM_PKG_ENTRY)) {
    const req = createRequire(import.meta.url);
    wasmBackend = req(WASM_PKG_ENTRY) as GptbWasmBackend;
  }
  if (process.env.GPTB_REQUIRE_WASM === '1') {
    expect(wasmBackend, `Expected compiled WASM at ${WASM_PKG_ENTRY}`).not.toBeNull();
  }
});

afterEach(() => {
  registerWasmBackend(null);
});

describe('Rust/WASM accelerator & pure-TS 100% parity suite', () => {
  it('switches cleanly between pure-ts and rust-wasm backends', () => {
    registerWasmBackend(null);
    expect(getAccelBackendName()).toBe('pure-ts');
    if (wasmBackend) {
      registerWasmBackend(wasmBackend);
      expect(getAccelBackendName()).toBe('rust-wasm');
      registerWasmBackend(null);
      expect(getAccelBackendName()).toBe('pure-ts');
    }
  });

  it('produces identical 64-bit canonical hashes in pure-TS and Rust/WASM', () => {
    const keys = [
      'DK_001',
      'PXL_20250412_0001.jpg',
      'vacaciones-modifié.heic',
      '写真-編集済み.jpg',
      '',
      'DK_001',
    ];

    registerWasmBackend(null);
    const tsHashes = hashCanonicalKeysBatch(keys);
    expect(tsHashes.length).toBe(keys.length * 2);
    expect(tsHashes[0]).toBe(tsHashes[10]);
    expect(tsHashes[1]).toBe(tsHashes[11]);
    expect(tsHashes[0] !== tsHashes[2] || tsHashes[1] !== tsHashes[3]).toBe(true);

    if (wasmBackend) {
      registerWasmBackend(wasmBackend);
      const wasmHashes = hashCanonicalKeysBatch(keys);
      expect(Array.from(wasmHashes)).toEqual(Array.from(tsHashes));
    }
  });

  it('produces 100% identical MIH perceptual clusters (64-bit & 256-bit) in pure-TS and Rust/WASM', async () => {
    const rng = makeRng(0x1337_cafe);
    const n = 500;
    const items = Array.from({ length: n }, (_, i) => makeMediaItem(i));
    const packed64 = new Uint32Array(n * 2);

    for (let i = 0; i < n; i++) {
      if (i < 120) {
        const leader = Math.floor(i / 4) * 4;
        if (i === leader) {
          packed64[i * 2] = (rng() * 0x100000000) >>> 0;
          packed64[i * 2 + 1] = (rng() * 0x100000000) >>> 0;
        } else {
          packed64[i * 2] = packed64[leader * 2] ^ (1 << ((i % 4) * 5));
          packed64[i * 2 + 1] = packed64[leader * 2 + 1];
        }
      } else {
        packed64[i * 2] = (rng() * 0x100000000) >>> 0;
        packed64[i * 2 + 1] = (rng() * 0x100000000) >>> 0;
      }
    }

    registerWasmBackend(null);
    const tsClusters = await clusterByMultiIndexHashing(items, packed64, 2, 64, 0.95);
    expect(tsClusters.length).toBe(30);

    if (wasmBackend) {
      registerWasmBackend(wasmBackend);
      const wasmClusters = await clusterByMultiIndexHashing(items, packed64, 2, 64, 0.95);
      expect(wasmClusters).toEqual(tsClusters);
    }

    // 256-bit dHash test (8 words)
    const packed256 = new Uint32Array(120 * 8);
    for (let i = 0; i < 120; i++) {
      const leader = i < 40 ? Math.floor(i / 2) * 2 : i;
      if (i === leader) {
        for (let w = 0; w < 8; w++) packed256[i * 8 + w] = (rng() * 0x100000000) >>> 0;
      } else {
        for (let w = 0; w < 8; w++) packed256[i * 8 + w] = packed256[leader * 8 + w];
        packed256[i * 8 + 3] ^= 0b101;
      }
    }
    const subItems = items.slice(0, 120);
    registerWasmBackend(null);
    const ts256 = await clusterByMultiIndexHashing(subItems, packed256, 8, 256, 0.98);
    expect(ts256.length).toBe(20);
    if (wasmBackend) {
      registerWasmBackend(wasmBackend);
      const wasm256 = await clusterByMultiIndexHashing(subItems, packed256, 8, 256, 0.98);
      expect(wasm256).toEqual(ts256);
    }
  });

  it('produces 100% identical exact duplicate clusters in pure-TS and Rust/WASM', () => {
    const items: MediaItem[] = [
      makeMediaItem(0, { dedupKey: 'DUP_KEY', fileName: 'a.jpg', size: 1000 }),
      makeMediaItem(1, { dedupKey: 'DUP_KEY', fileName: 'b.jpg', size: 2000 }),
      makeMediaItem(2, { dedupKey: 'DK_2', fileName: 'same.jpg', size: 5000, resWidth: 1920, resHeight: 1080 }),
      makeMediaItem(3, { dedupKey: 'DK_3', fileName: 'same.jpg', size: 5000, resWidth: 1920, resHeight: 1080 }),
      makeMediaItem(4, { dedupKey: 'DK_4', fileName: 'unique.jpg', size: 7000 }),
      makeMediaItem(5, { dedupKey: 'DK_5', fileName: 'same.jpg', size: 5000, resWidth: 1920, resHeight: 1081 }),
    ];

    registerWasmBackend(null);
    const tsExact = findExactDuplicates(items);
    expect(tsExact.length).toBe(2);

    if (wasmBackend) {
      registerWasmBackend(wasmBackend);
      const wasmExact = findExactDuplicates(items);
      expect(wasmExact).toEqual(tsExact);
    }
  });

  it('produces 100% identical E7 GPS normalization, spatial bucketing & antimeridian bbox results', () => {
    const rawCoords = new Float64Array([
      407_127_752, -740_059_728, // NYC E7
      40.7128, -74.006, // NYC decimal (same 0.1 deg cell)
      -338_688_000, 1_512_093_000, // Sydney E7
      0, 0, // Null Island rejected
      5_000, 1_000_000, // Near equator E7
      17.7134, 178.065, // Fiji east of +170
      17.7134, -179.0, // Fiji west of -170
      Number.NaN, 10, // Invalid
    ]);

    registerWasmBackend(null);
    const tsNorm = normalizeAndBucketGeoBatch(rawCoords, 0.1);
    const tsHist = computeSpatialBucketHistogram(rawCoords, 0.1);
    const tsFiji = filterGeoBoundingBoxBatch(rawCoords, -20, 170, 20, -170);

    expect(tsHist.validCount).toBe(6);
    expect(tsHist.buckets[0].count).toBe(2);
    expect(Array.from(tsFiji)).toEqual([5, 6]);

    if (wasmBackend) {
      registerWasmBackend(wasmBackend);
      const wasmNorm = normalizeAndBucketGeoBatch(rawCoords, 0.1);
      const wasmHist = computeSpatialBucketHistogram(rawCoords, 0.1);
      const wasmFiji = filterGeoBoundingBoxBatch(rawCoords, -20, 170, 20, -170);

      expect(wasmNorm.length).toBe(tsNorm.length);
      for (let i = 0; i < tsNorm.length; i++) {
        if (Number.isNaN(tsNorm[i])) {
          expect(Number.isNaN(wasmNorm[i])).toBe(true);
        } else {
          expect(wasmNorm[i]).toBeCloseTo(tsNorm[i], 10);
        }
      }
      expect(wasmHist).toEqual(tsHist);
      expect(Array.from(wasmFiji)).toEqual(Array.from(tsFiji));
    }
  });

  it('produces 100% identical Takeout fuzzy reconciliation across localized -edited suffixes & disambiguation', () => {
    const cloud: MediaItem[] = [
      makeMediaItem(0, { fileName: 'IMG_001.jpg', timestamp: 1_700_000_000_000 }),
      makeMediaItem(1, { fileName: 'photo(1).heic', timestamp: 1_700_100_000_000 }),
      makeMediaItem(2, { fileName: 'vacaciones.png', timestamp: 1_700_200_000_000 }),
      makeMediaItem(3, { fileName: 'DUP.jpg', timestamp: 1_700_000_000_000, creationTimestamp: 1_700_000_010_000 }),
      makeMediaItem(4, { fileName: 'DUP.jpg', timestamp: 1_710_000_000_000, creationTimestamp: 1_710_000_010_000 }),
      makeMediaItem(5, { fileName: 'AMBIG.jpg', timestamp: 1_700_000_000_000, creationTimestamp: 1_700_000_010_000 }),
      makeMediaItem(6, { fileName: 'AMBIG.jpg', timestamp: 1_700_000_020_000, creationTimestamp: 1_700_000_030_000 }),
      makeMediaItem(7, { fileName: 'tokyo.jpg', timestamp: 1_700_500_000_000 }),
    ];

    const entries: TakeoutEntry[] = [
      { fileName: 'Takeout/2023/IMG_001-edited.JPG', timestampMs: 1_699_000_000_000, sourceFormat: 'takeout-sidecars' },
      { fileName: 'photo-bearbeitet(1).heic', timestampMs: 1_699_500_000_000, sourceFormat: 'takeout-sidecars' },
      { fileName: 'vacaciones-modifié.png', timestampMs: 1_700_200_000_000, sourceFormat: 'takeout-sidecars' },
      { fileName: 'DUP.jpg', timestampMs: 1_710_000_000_000, sourceFormat: 'takeout-sidecars' },
      { fileName: 'AMBIG.jpg', timestampMs: 1_700_000_015_000, sourceFormat: 'takeout-sidecars' },
      { fileName: 'tokyo-編集済み.jpg', timestampMs: 1_698_000_000_000, sourceFormat: 'takeout-sidecars' },
      { fileName: 'MISSING.jpg', timestampMs: 1_700_000_000_000, sourceFormat: 'takeout-sidecars' },
    ];

    registerWasmBackend(null);
    const tsReport = reconcileTakeoutAgainstCloud(entries, cloud, 'takeout-sidecars', {
      toleranceSec: 60,
    });
    expect(tsReport.mismatches.length).toBe(3);
    expect(tsReport.matched.length).toBe(2);
    expect(tsReport.ambiguous.length).toBe(1);
    expect(tsReport.unmatched.length).toBe(1);

    if (wasmBackend) {
      registerWasmBackend(wasmBackend);
      const wasmReport = reconcileTakeoutAgainstCloud(entries, cloud, 'takeout-sidecars', {
        toleranceSec: 60,
      });
      expect(wasmReport.mismatches).toEqual(tsReport.mismatches);
      expect(wasmReport.matched).toEqual(tsReport.matched);
      expect(wasmReport.ambiguous).toEqual(tsReport.ambiguous);
      expect(wasmReport.unmatched).toEqual(tsReport.unmatched);
      expect(wasmReport.dateRestorePayload.items).toEqual(tsReport.dateRestorePayload.items);
    }
  });

  it('produces 100% identical quota burn-rate forecasts in pure-TS and Rust/WASM', () => {
    const nowMs = Date.UTC(2025, 5, 15, 12, 0, 0);
    const items: MediaItem[] = [];
    for (let m = 0; m < 12; m++) {
      const ts = Date.UTC(2024, 6 + m, 10, 12, 0, 0);
      items.push(
        makeMediaItem(m * 2, {
          timestamp: ts,
          size: (m + 1) * 50_000_000,
          spaceTaken: (m + 1) * 50_000_000,
          duration: m % 2 === 0 ? 15_000 : undefined,
          geoLocation: m % 3 === 0 ? { coordinates: [407_127_752, -740_059_728] } : undefined,
        }),
        makeMediaItem(m * 2 + 1, {
          timestamp: ts + 3_600_000,
          size: 10_000_000,
          spaceTaken: 10_000_000,
          isOwned: false,
          isPartialUpload: m === 0,
        })
      );
    }
    const quota = { totalAvailable: 15_000_000_000, totalUsed: 8_000_000_000 };

    registerWasmBackend(null);
    const tsReport = forecastStorageQuota(items, quota, { nowMs, monthsWindow: 12 });

    if (wasmBackend) {
      registerWasmBackend(wasmBackend);
      const wasmReport = forecastStorageQuota(items, quota, { nowMs, monthsWindow: 12 });
      expect(wasmReport).toEqual(tsReport);
    }

    // Also test direct flat kernel parity
    const bounds = new Float64Array(7);
    for (let i = 0; i < 7; i++) bounds[i] = Date.UTC(2025, i, 1);
    const tsArr = new Float64Array([Date.UTC(2025, 0, 5), Date.UTC(2025, 4, 10), Date.UTC(2025, 5, 10)]);
    const bytesArr = new Float64Array([1e6, 2e6, 4e6]);
    const flagsArr = new Uint8Array([1 | 8, 8, 2 | 4]);

    registerWasmBackend(null);
    const flatTs = computeQuotaBurnFlat(tsArr, bytesArr, flagsArr, bounds, 1e8, -1);
    if (wasmBackend) {
      registerWasmBackend(wasmBackend);
      const flatWasm = computeQuotaBurnFlat(tsArr, bytesArr, flagsArr, bounds, 1e8, -1);
      expect(Array.from(flatWasm)).toEqual(Array.from(flatTs));
    }
  });
});

describe('Ponytail audit regression tests', () => {
  it('guards CSV formula injection for leading newlines and zero-width/BOM prefixes', () => {
    const items: MediaItem[] = [
      makeMediaItem(0, {
        fileName: '\u200B=CMD|"/C calc"!A0.jpg',
        descriptionFull: '\n=HYPERLINK("http://evil")',
        geoLocation: { coordinates: [40.71, -74.0], name: '\uFEFF+SUM(A1:A2)' },
      }),
    ];
    const albums: Album[] = [{ mediaKey: 'ALB_1', title: '\u200B@RISK', isShared: true }];
    const membership = new Map<string, Set<string>>([['ALB_1', new Set(['MK_0'])]]);

    const csvRes = exportMigrationBundle(items, albums, {
      format: 'portable-csv',
      albumMembership: membership,
    });
    expect(csvRes.content).toContain(`'\u200B=CMD`);
    expect(csvRes.content).toContain(`'\n=HYPERLINK`);
    expect(csvRes.content).toContain(`'\uFEFF+SUM`);
    expect(csvRes.content).toContain(`'\u200B@RISK`);

    const audit = auditSharedLibraryQuota(items, albums, membership);
    const auditCsv = buildSharedAuditCsv(audit);
    expect(auditCsv).toContain(`'\u200B@RISK`);
    expect(auditCsv).toContain(`'\u200B=CMD`);
  });

  it('produces identical preflight stats between single-pass buildImmichManifest and buildMigrationPreflight', () => {
    const items: MediaItem[] = [
      makeMediaItem(0, { descriptionFull: 'sunset', geoLocation: { coordinates: [407_127_752, -740_059_728] } }),
      makeMediaItem(1, { fileName: undefined, size: undefined, enrichedAt: undefined }),
    ];
    const albums: Album[] = [{ mediaKey: 'ALB_1', title: 'Trips', isShared: false }];
    const membership = new Map<string, Set<string>>([['ALB_1', new Set(['MK_0'])]]);

    const standalone = buildMigrationPreflight(items, albums, membership);
    const manifest = buildImmichManifest(items, albums, { albumMembership: membership });
    expect(manifest.stats).toEqual(standalone);
  });

  it('preserves exact albumMembership order in inverted-index planDuplicateMerge', () => {
    const winner = makeMediaItem(0, { mediaKey: 'W0', dedupKey: 'DW0' });
    const loser1 = makeMediaItem(1, { mediaKey: 'L1', dedupKey: 'DL1' });
    const loser2 = makeMediaItem(2, { mediaKey: 'L2', dedupKey: 'DL2' });
    const cluster: SimilarityCluster = {
      clusterId: 1,
      best: winner,
      duplicates: [loser1, loser2],
      all: [winner, loser1, loser2],
      reclaimableBytes: 8_000_000,
    };

    const membership = new Map<string, Set<string>>([
      ['ALB_Z', new Set(['L2'])],
      ['ALB_W', new Set(['W0', 'L1'])], // already held by winner -> must NOT appear
      ['ALB_A', new Set(['DL1', 'L2'])], // matched via dedupKey + mediaKey -> deduplicated once
    ]);
    const albums: Album[] = [
      { mediaKey: 'ALB_Z', title: 'Zeta', isShared: true },
      { mediaKey: 'ALB_W', title: 'Winner', isShared: false },
      { mediaKey: 'ALB_A', title: 'Alpha', isShared: false },
    ];

    const plan = planDuplicateMerge([cluster], { albumMembership: membership, albums });
    expect(plan.clusters).toHaveLength(1);
    expect(plan.clusters[0].missingAlbumKeys).toEqual(['ALB_Z', 'ALB_A']);
    expect(plan.clusters[0].missingAlbumTitles).toEqual(['Zeta', 'Alpha']);
    expect(plan.clusters[0].missingAlbumIsShared).toEqual([true, false]);
  });

  it('prevents stale getAllMedia cache overwrites during concurrent IndexedDB writes and clears cleanly', async () => {
    const dbName = `gptb_race_test_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const store = new LibraryIndexStore('race-acct', { dbName });
    await store.init();
    expect(store.backend).toBe('indexeddb');

    await store.putMediaBatch([makeMediaItem(1)]);

    // Trigger concurrent read + write so an in-flight read cannot overwrite cache after putMediaBatch
    const [readDuringWrite] = await Promise.all([
      store.getAllMedia(),
      store.putMediaBatch([makeMediaItem(2), makeMediaItem(3)]),
    ]);
    expect(readDuringWrite.length).toBeGreaterThanOrEqual(1);

    const afterWrite = await store.getAllMedia();
    expect(afterWrite.map((x) => x.mediaKey).sort()).toEqual(['MK_1', 'MK_2', 'MK_3']);

    // Verify clearAccount attaches txDone before awaiting and wipes all stores without hanging
    await store.setMeta('lastFullSyncAt', 12345);
    await store.clearAccount();
    expect(await store.getAllMedia()).toEqual([]);
    expect(await store.getMeta('lastFullSyncAt')).toBeNull();
    store.close();
  });

  it('validates leap-year calendar dates and parses complex quoted RFC 4180 CSV cleanly', () => {
    expect(parseDateFromFilename('IMG_20240229_120000.jpg')).not.toBeNull();
    expect(parseDateFromFilename('IMG_20230229_120000.jpg')).toBeNull();
    expect(parseDateFromFilename('IMG_20000229_120000.jpg')).not.toBeNull();
    expect(parseDateFromFilename('IMG_19000229_120000.jpg')).toBeNull();

    const csv = [
      'fileName,timestamp,description',
      '"IMG_1.jpg",2024-02-29 10:00:00,"Hello, ""World""\nLine 2"',
      'IMG_2.jpg,2023-02-29 10:00:00,Invalid leap day',
    ].join('\r\n');
    const parsed = parseTakeoutInput(csv);
    expect(parsed.format).toBe('fixer-csv');
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0].description).toBe('Hello, "World"\nLine 2');
    expect(parsed.warnings.length).toBe(1);
  });
});
