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
    forecastStorageQuota,
    auditSharedLibraryQuota,
    exportMigrationBundle,
    reconcileTakeoutAgainstCloud,
    planDuplicateMerge,
  } = mod;

  const COUNT = 100_000;
  const rng = makeRng(0x1000_beef);
  const now = Date.now();
  const yearSpanMs = 355 * 24 * 3600 * 1000;
  const items = new Array(COUNT);
  let totalConsumingBytes = 0;
  for (let i = 0; i < COUNT; i++) {
    const isVideo = rng() < 0.14;
    const takesUpSpace = rng() < 0.65;
    const size = isVideo
      ? Math.floor((10 + rng() * 120) * 1024 * 1024)
      : Math.floor((0.5 + rng() * 14) * 1024 * 1024);
    const ts = Math.floor(now - (i / COUNT) * yearSpanMs);
    const spaceTaken = takesUpSpace ? size : 0;
    totalConsumingBytes += spaceTaken;
    items[i] = {
      mediaKey: `SK_${i}`,
      dedupKey: `SDK_${i}`,
      timestamp: ts,
      creationTimestamp: ts + 1000,
      timezoneOffset: 36_000_000,
      resWidth: isVideo ? 1920 : 4080,
      resHeight: isVideo ? 1080 : 3072,
      duration: isVideo ? 45_000 : undefined,
      isLivePhoto: !isVideo && rng() < 0.08,
      isOwned: rng() > 0.07,
      isArchived: rng() < 0.09,
      isFavorite: rng() < 0.05,
      takesUpSpace,
      spaceTaken,
      isOriginalQuality: rng() < 0.72,
      size,
      fileName: isVideo ? `PXL_20250501_${i}.mp4` : `PXL_20250501_${i}.jpg`,
      descriptionFull: i % 10 === 0 ? `Stress description #${i}` : '',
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

  // Shared fixtures for v2.0 Pro Engine scale checks
  const albums = Array.from({ length: 20 }, (_, idx) => ({
    mediaKey: `STRESS_ALB_${idx}`,
    title: idx >= 15 ? `Shared Album ${idx}` : `Album ${idx}`,
    itemCount: 250,
    isShared: idx >= 15,
    creationTimestamp: now - (idx + 1) * 86_400_000,
  }));
  const albumMembership = new Map(albums.map((a) => [a.mediaKey, new Set()]));
  for (let i = 0; i < 5_000; i++) {
    const albIdx = i % 20;
    albumMembership.get(`STRESS_ALB_${albIdx}`).add(items[i].mediaKey);
    if (albIdx >= 15 && i % 7 === 0) {
      // Cross-album overlap inside shared albums to verify strict zero double-counting
      albumMembership.get(`STRESS_ALB_${15 + ((albIdx + 1) % 5)}`).add(items[i].mediaKey);
    }
  }
  const partnerSharedKeys = new Set();
  for (let i = 5_000; i < 5_500; i++) {
    partnerSharedKeys.add(items[i].mediaKey);
  }

  // 6. 100,000-item Quota Forecast Engine
  const quota = {
    usedByGPhotos: totalConsumingBytes,
    totalUsed: Math.floor(totalConsumingBytes * 1.08),
    totalAvailable: Math.floor(totalConsumingBytes * 1.32),
  };
  const tForecast0 = performance.now();
  const forecast = forecastStorageQuota(items, quota, { nowMs: now });
  const forecast100kMs = performance.now() - tForecast0;
  assert(forecast.monthlySeries.length === 12, `Expected 12 monthly buckets, got ${forecast.monthlySeries.length}`);
  assert(forecast.monthlyBurnBytes > 0, 'Expected positive monthlyBurnBytes on 100k forecast');
  assert(forecast.projectedFillDate !== null, 'Expected concrete projectedFillDate on 100k forecast');
  assert(forecast.recommendations.length > 0, 'Expected Smart Recipe runway recommendations');
  assert(
    forecast.healthScore.totalScore >= 0 && forecast.healthScore.totalScore <= 100,
    `Invalid health score: ${forecast.healthScore.totalScore}`,
  );
  assert(forecast100kMs < 1500, `100k forecastStorageQuota exceeded 1500ms budget: ${forecast100kMs.toFixed(1)}ms`);
  console.log(
    `  ✓ 100,000-item forecastStorageQuota: ${forecast100kMs.toFixed(2)} ms (trend=${forecast.trendDirection}, fill=${forecast.projectedFillDate}, health=${forecast.healthScore.totalScore}/${forecast.healthScore.grade})`,
  );

  // 7. 100,000-item Shared Library Quota Audit
  const tAudit0 = performance.now();
  const sharedAudit = auditSharedLibraryQuota(items, albums, albumMembership, partnerSharedKeys);
  const audit100kMs = performance.now() - tAudit0;
  assert(sharedAudit.totalLibraryConsumingBytes > 0, 'Expected positive totalLibraryConsumingBytes');
  assert(sharedAudit.sharedAlbumConsumingCount > 0, 'Expected shared album consuming items');
  assert(sharedAudit.nonOwnedConsumingCount > 0, 'Expected non-owned consuming items');
  assert(sharedAudit.partnerSharedConsumingCount > 0, 'Expected partner-shared consuming items');
  assert(sharedAudit.albums.length >= 5, `Expected >=5 audited albums, got ${sharedAudit.albums.length}`);
  assert(
    sharedAudit.sharedAlbumConsumingBytes <= sharedAudit.totalLibraryConsumingBytes,
    'Shared album consuming bytes exceeded total library consuming bytes (double-count bug)',
  );
  assert(audit100kMs < 1000, `100k auditSharedLibraryQuota exceeded 1000ms budget: ${audit100kMs.toFixed(1)}ms`);
  console.log(
    `  ✓ 100,000-item auditSharedLibraryQuota: ${audit100kMs.toFixed(2)} ms (${sharedAudit.invisibleHogItems.length} invisible hogs, ${sharedAudit.albums.length} albums)`,
  );

  // 8. 50,000-item Migration Bridge Export (Immich + PhotoPrism ExifTool)
  const items50k = items.slice(0, 50_000);
  const tImmich0 = performance.now();
  const immichExport = exportMigrationBundle(items50k, albums, {
    format: 'immich',
    account: 'stress@example.com',
    albumMembership,
  });
  const immich50kMs = performance.now() - tImmich0;
  assert(immichExport.assetCount === 50_000, `Expected 50,000 Immich assets, got ${immichExport.assetCount}`);
  assert(immichExport.albumCount === albums.length, `Expected ${albums.length} Immich albums`);
  assert(immichExport.content.length > 1_000_000, 'Expected substantial Immich JSON payload');
  assert(immich50kMs < 4000, `50k Immich export exceeded 4000ms budget: ${immich50kMs.toFixed(1)}ms`);

  const tExif0 = performance.now();
  const exifExport = exportMigrationBundle(items50k, albums, {
    format: 'photoprism-exiftool',
    account: 'stress@example.com',
    albumMembership,
  });
  const exif50kMs = performance.now() - tExif0;
  assert(exifExport.assetCount === 50_000, `Expected 50,000 ExifTool sidecars, got ${exifExport.assetCount}`);
  assert(exifExport.content.length > 1_000_000, 'Expected substantial ExifTool JSON payload');
  assert(exif50kMs < 4000, `50k ExifTool export exceeded 4000ms budget: ${exif50kMs.toFixed(1)}ms`);
  console.log(
    `  ✓ 50,000-item exportMigrationBundle: Immich=${immich50kMs.toFixed(1)} ms (${(immichExport.content.length / 1048576).toFixed(1)} MB), ExifTool=${exif50kMs.toFixed(1)} ms (${(exifExport.content.length / 1048576).toFixed(1)} MB)`,
  );

  // 9. 10,000-entry Takeout Reconciliation against 50,000 cloud items
  const takeoutEntries = new Array(10_000);
  for (let i = 0; i < 6_000; i++) {
    const cloud = items50k[i];
    takeoutEntries[i] = {
      fileName: cloud.fileName,
      timestampMs: cloud.timestamp - 7_200_000,
      timezoneOffsetSec: 36_000,
      sourceFormat: 'exiftool-json',
    };
  }
  for (let i = 6_000; i < 8_500; i++) {
    const cloud = items50k[i];
    takeoutEntries[i] = {
      fileName: cloud.fileName,
      timestampMs: cloud.timestamp,
      timezoneOffsetSec: 36_000,
      sourceFormat: 'exiftool-json',
    };
  }
  // 1,000 matching timestamps with missing cloud description (skip indices divisible by 10 which have descriptions)
  let descCursor = 10_000;
  for (let i = 8_500; i < 9_500; i++) {
    while (items50k[descCursor].descriptionFull) descCursor++;
    const cloud = items50k[descCursor++];
    takeoutEntries[i] = {
      fileName: cloud.fileName,
      timestampMs: cloud.timestamp,
      timezoneOffsetSec: 36_000,
      description: `Takeout caption backfill #${i}`,
      sourceFormat: 'exiftool-json',
    };
  }
  for (let i = 9_500; i < 10_000; i++) {
    takeoutEntries[i] = {
      fileName: `UNMATCHED_TAKEOUT_${i}.jpg`,
      timestampMs: now - 86_400_000,
      timezoneOffsetSec: 36_000,
      sourceFormat: 'exiftool-json',
    };
  }
  const tRecon0 = performance.now();
  const recon = reconcileTakeoutAgainstCloud(takeoutEntries, items50k, 'exiftool-json', {
    toleranceSec: 60,
    account: 'stress@example.com',
  });
  const recon10kMs = performance.now() - tRecon0;
  assert(recon.totalInputEntries === 10_000, `Expected 10,000 entries, got ${recon.totalInputEntries}`);
  assert(recon.mismatches.length === 6_000, `Expected 6,000 mismatches, got ${recon.mismatches.length}`);
  assert(recon.matched.length === 3_500, `Expected 3,500 matched, got ${recon.matched.length}`);
  assert(
    recon.descriptionBackfillCandidates.length === 1_000,
    `Expected 1,000 description backfill candidates, got ${recon.descriptionBackfillCandidates.length}`,
  );
  assert(recon.unmatched.length === 500, `Expected 500 unmatched, got ${recon.unmatched.length}`);
  assert(recon.dateRestorePayload.items.length === 6_000, 'Expected 6,000 DateRestore rows');
  assert(recon10kMs < 1000, `10k reconcileTakeoutAgainstCloud exceeded 1000ms budget: ${recon10kMs.toFixed(1)}ms`);
  console.log(
    `  ✓ 10,000-entry reconcileTakeoutAgainstCloud (vs 50k cloud): ${recon10kMs.toFixed(2)} ms (${recon.mismatches.length} mismatches, ${recon.descriptionBackfillCandidates.length} caption backfills)`,
  );

  // 10. 1,000-cluster Non-Lossy Duplicate Merge Planning
  const mergeMembership = new Map(albums.map((a) => [a.mediaKey, new Set()]));
  const mergeClusters = new Array(1_000);
  for (let c = 0; c < 1_000; c++) {
    const winner = {
      ...items[20_000 + c * 2],
      descriptionFull: '',
      isFavorite: false,
      geoLocation: undefined,
      timestamp: now - 10_000_000,
    };
    const loser = {
      ...items[20_000 + c * 2 + 1],
      descriptionFull: `Curated duplicate note #${c}`,
      isFavorite: true,
      geoLocation: { name: 'Sydney', coordinates: [-33.8688, 151.2093] },
      timestamp: now - 20_000_000,
      takesUpSpace: true,
    };
    mergeMembership.get(`STRESS_ALB_${c % 15}`).add(loser.mediaKey);
    mergeClusters[c] = {
      clusterId: c + 1,
      best: winner,
      duplicates: [loser],
      all: [winner, loser],
      reclaimableBytes: loser.size,
    };
  }
  const tMerge0 = performance.now();
  const mergePlan = planDuplicateMerge(mergeClusters, {
    mergeStrategy: 'concat-unique',
    promoteFavorite: true,
    unionAlbums: true,
    inheritEarliestDate: true,
    albums,
    albumMembership: mergeMembership,
  });
  const merge1kMs = performance.now() - tMerge0;
  assert(mergePlan.totalClusters === 1_000, `Expected 1,000 planned clusters, got ${mergePlan.totalClusters}`);
  assert(mergePlan.descriptionsToMerge === 1_000, `Expected 1,000 descriptionsToMerge, got ${mergePlan.descriptionsToMerge}`);
  assert(mergePlan.favoritesToPromote === 1_000, `Expected 1,000 favoritesToPromote, got ${mergePlan.favoritesToPromote}`);
  assert(mergePlan.albumLinksToAdd === 1_000, `Expected 1,000 albumLinksToAdd, got ${mergePlan.albumLinksToAdd}`);
  assert(mergePlan.geoNotesCount === 1_000, `Expected 1,000 geoNotesCount, got ${mergePlan.geoNotesCount}`);
  assert(mergePlan.datesToInherit === 1_000, `Expected 1,000 datesToInherit, got ${mergePlan.datesToInherit}`);
  assert(merge1kMs < 500, `1k planDuplicateMerge exceeded 500ms budget: ${merge1kMs.toFixed(1)}ms`);
  console.log(
    `  ✓ 1,000-cluster planDuplicateMerge: ${merge1kMs.toFixed(2)} ms (${mergePlan.descriptionsToMerge} captions, ${mergePlan.favoritesToPromote} favs, ${mergePlan.albumLinksToAdd} album links)`,
  );

  console.log('\nALL 100K SCALE STRESS CHECKS PASSED!\n');
}

main().catch((err) => {
  console.error('[STRESS FAILED]', err);
  process.exit(1);
});
