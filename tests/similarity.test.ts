import { describe, expect, it } from 'vitest';
import type { MediaItem, SimilarityCluster } from '../src/types';
import { LibraryIndexStore } from '../src/storage/idb-index';
import {
  calculateHashSize,
  clusterByMultiIndexHashing,
  compareItemQuality,
  computeDHashFromPixels,
  findExactDuplicates,
  findSimilarItems,
  hexToWords,
  maxSimilarDistance,
  parseSimilaritySettings,
  popcount32,
  wordsToHex,
} from '../src/engine/similarity';

/** Deterministic xorshift32 PRNG for reproducible tests */
function createRng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

function refPopcount32(x: number): number {
  let v = x >>> 0;
  let count = 0;
  while (v !== 0) {
    count += v & 1;
    v >>>= 1;
  }
  return count;
}

function makeItem(idx: number, overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    mediaKey: `mk_${String(idx).padStart(4, '0')}`,
    dedupKey: `dk_${String(idx).padStart(4, '0')}`,
    timestamp: 1_700_000_000_000 + idx * 1000,
    creationTimestamp: 1_700_000_000_000 + idx * 1000,
    resWidth: 1920,
    resHeight: 1080,
    size: 1_000_000 + (idx % 50) * 10_000,
    takesUpSpace: true,
    ...overrides,
  };
}

/** O(n^2) brute-force reference connected-components clustering */
function bruteForceCluster(
  items: MediaItem[],
  packedWords: Uint32Array,
  wordsPerHash: number,
  bits: number,
  threshold: number
): string[][] {
  const n = items.length;
  const maxDist = maxSimilarDistance(bits, threshold);
  const tailBits = bits & 31;
  const lastMask = tailBits === 0 ? 0xffffffff : ((1 << tailBits) - 1) >>> 0;

  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < n; i++) {
    const offI = i * wordsPerHash;
    for (let j = i + 1; j < n; j++) {
      const offJ = j * wordsPerHash;
      let dist = 0;
      for (let w = 0; w < wordsPerHash - 1; w++) {
        dist += refPopcount32(packedWords[offI + w] ^ packedWords[offJ + w]);
      }
      dist += refPopcount32(
        (packedWords[offI + wordsPerHash - 1] ^ packedWords[offJ + wordsPerHash - 1]) & lastMask
      );
      if (dist <= maxDist) {
        union(i, j);
      }
    }
  }

  const groups = new Map<number, string[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const list = groups.get(r) ?? [];
    list.push(items[i].mediaKey);
    groups.set(r, list);
  }

  return Array.from(groups.values())
    .filter((g) => g.length >= 2)
    .map((g) => g.sort())
    .sort((a, b) => a[0].localeCompare(b[0]));
}

function normalizeClusters(clusters: SimilarityCluster[]): string[][] {
  return clusters
    .map((c) => c.all.map((item) => item.mediaKey).sort())
    .sort((a, b) => a[0].localeCompare(b[0]));
}

function makeGradientRgba(width: number, height: number, reverse = false): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const val = Math.round(((reverse ? width - 1 - x : x) / Math.max(1, width - 1)) * 255);
      const off = (y * width + x) * 4;
      buf[off] = val;
      buf[off + 1] = val;
      buf[off + 2] = val;
      buf[off + 3] = 255;
    }
  }
  return buf;
}

describe('bit math, settings, and dHash helpers', () => {
  it('popcount32 matches bit-by-bit reference across edge cases and 1,000 random values', () => {
    const edgeCases = [
      0,
      1,
      2,
      3,
      0x55555555,
      0xaaaaaaaa,
      0x7fffffff,
      0x80000000,
      0xffffffff,
      -1,
      -2147483648,
    ];
    for (const v of edgeCases) {
      expect(popcount32(v)).toBe(refPopcount32(v));
    }

    const rng = createRng(1337);
    for (let i = 0; i < 1000; i++) {
      const v = rng();
      expect(popcount32(v)).toBe(refPopcount32(v));
    }
  });

  it('calculates hash sizes, max distances (with IEEE-754 precision), and settings cleanly', () => {
    expect(calculateHashSize(8)).toBe(8);
    expect(calculateHashSize(16)).toBe(8);
    expect(calculateHashSize(32)).toBe(16);
    expect(calculateHashSize(64)).toBe(32);
    expect(calculateHashSize(200)).toBe(32);

    expect(maxSimilarDistance(64, 1.0)).toBe(0);
    expect(maxSimilarDistance(64, 0.95)).toBe(3);
    expect(maxSimilarDistance(100, 0.9)).toBe(10);
    expect(maxSimilarDistance(64, 0.5, 8)).toBe(8);

    expect(parseSimilaritySettings({})).toEqual({
      similarityThreshold: 0.95,
      imageHeight: 16,
    });
    expect(parseSimilaritySettings({ similarityThreshold: '0.92', imageHeight: '32' })).toEqual({
      similarityThreshold: 0.92,
      imageHeight: 32,
    });
    expect(parseSimilaritySettings({ similarityThreshold: '90' })).toEqual({
      similarityThreshold: 0.9,
      imageHeight: 16,
    });
  });

  it('computes dHash directly into Uint32Array and round-trips hex without precision loss', () => {
    // Brightening left-to-right gradient -> all bits = 1
    const grad = makeGradientRgba(9, 8, false);
    const words = computeDHashFromPixels(grad, 9, 8, 8);
    expect(words).toBeInstanceOf(Uint32Array);
    expect(words.length).toBe(2);
    expect(words[0]).toBe(0xffffffff);
    expect(words[1]).toBe(0xffffffff);

    // Darkening left-to-right gradient -> all bits = 0
    const revGrad = makeGradientRgba(9, 8, true);
    const revWords = computeDHashFromPixels(revGrad, 9, 8, 8);
    expect(revWords[0]).toBe(0);
    expect(revWords[1]).toBe(0);

    // Downsampled arbitrary resolution produces identical dHash for smooth gradient
    const largeGrad = makeGradientRgba(90, 80, false);
    const downsampled = computeDHashFromPixels(largeGrad, 90, 80, 8);
    expect(downsampled[0]).toBe(0xffffffff);
    expect(downsampled[1]).toBe(0xffffffff);

    // Multi-word 256-bit (hashSize = 16 -> 8 Uint32 words) round-trip
    const large256 = makeGradientRgba(17, 16, false);
    const w256 = computeDHashFromPixels(large256, 17, 16, 16);
    expect(w256.length).toBe(8);
    const hex = wordsToHex(w256);
    expect(hex).toHaveLength(64);
    expect(Array.from(hexToWords(hex, 8))).toEqual(Array.from(w256));
  });
});

describe('compareItemQuality', () => {
  it('ranks Favorite > Higher Resolution > Original Quality > Larger Size > Earlier Timestamp', () => {
    const favLowRes = makeItem(1, {
      isFavorite: true,
      resWidth: 640,
      resHeight: 480,
      isOriginalQuality: false,
      size: 100,
      timestamp: 9_000,
    });
    const highRes = makeItem(2, {
      isFavorite: false,
      resWidth: 4000,
      resHeight: 3000,
      isOriginalQuality: false,
      size: 100,
      timestamp: 9_000,
    });
    const medResOrig = makeItem(3, {
      isFavorite: false,
      resWidth: 1920,
      resHeight: 1080,
      isOriginalQuality: true,
      size: 100,
      timestamp: 9_000,
    });
    const medResSaverLarge = makeItem(4, {
      isFavorite: false,
      resWidth: 1920,
      resHeight: 1080,
      isOriginalQuality: false,
      size: 5_000_000,
      timestamp: 9_000,
    });
    const medResSaverSmallEarly = makeItem(5, {
      isFavorite: false,
      resWidth: 1920,
      resHeight: 1080,
      isOriginalQuality: false,
      size: 1_000_000,
      timestamp: 1_000,
    });
    const medResSaverSmallLate = makeItem(6, {
      isFavorite: false,
      resWidth: 1920,
      resHeight: 1080,
      isOriginalQuality: false,
      size: 1_000_000,
      timestamp: 5_000,
    });

    const shuffled = [
      medResSaverSmallLate,
      medResOrig,
      medResSaverSmallEarly,
      favLowRes,
      medResSaverLarge,
      highRes,
    ];
    shuffled.sort(compareItemQuality);
    expect(shuffled.map((i) => i.mediaKey)).toEqual([
      favLowRes.mediaKey,
      highRes.mediaKey,
      medResOrig.mediaKey,
      medResSaverLarge.mediaKey,
      medResSaverSmallEarly.mediaKey,
      medResSaverSmallLate.mediaKey,
    ]);
  });
});

describe('clusterByMultiIndexHashing exactness vs brute-force O(n^2)', () => {
  it('produces EXACT identical clusters to O(n^2) brute-force on 1,200 randomized & clustered 64-bit hashes', async () => {
    const rng = createRng(424242);
    const items: MediaItem[] = [];
    const hashList: Array<[number, number]> = [];

    // 1,000 random background items
    for (let i = 0; i < 1000; i++) {
      items.push(
        makeItem(items.length, {
          isFavorite: i % 100 === 0,
          resWidth: i % 2 === 0 ? 4000 : 1920,
          resHeight: i % 2 === 0 ? 3000 : 1080,
          size: 500_000 + (rng() % 5_000_000),
        })
      );
      hashList.push([rng(), rng()]);
    }

    // 45 planted clusters (2..6 items each) with 0..3 random bit flips (including cross-word)
    for (let c = 0; c < 45; c++) {
      const baseW0 = rng();
      const baseW1 = rng();
      const clusterSize = 2 + (c % 5);

      for (let m = 0; m < clusterSize; m++) {
        let w0 = baseW0;
        let w1 = baseW1;
        // Flip 0..3 bits (for m > 0)
        const flips = m === 0 ? 0 : 1 + (rng() % 3);
        for (let f = 0; f < flips; f++) {
          const bitPos = rng() % 64;
          if (bitPos < 32) {
            w0 = (w0 ^ (1 << bitPos)) >>> 0;
          } else {
            w1 = (w1 ^ (1 << (bitPos - 32))) >>> 0;
          }
        }
        items.push(
          makeItem(items.length, {
            isFavorite: m === clusterSize - 1 && c % 3 === 0,
            resWidth: 1000 + m * 500,
            resHeight: 1000 + m * 500,
            isOriginalQuality: m === 0,
            size: 1_000_000 * (m + 1),
          })
        );
        hashList.push([w0, w1]);
      }
    }

    expect(items.length).toBeGreaterThanOrEqual(1150);

    const packedWords = new Uint32Array(items.length * 2);
    for (let i = 0; i < items.length; i++) {
      packedWords[i * 2] = hashList[i][0];
      packedWords[i * 2 + 1] = hashList[i][1];
    }

    // Test at threshold 0.95 (maxDist = 3 -> 4 tables of 16 bits)
    const mihClusters = await clusterByMultiIndexHashing(items, packedWords, 2, 64, 0.95);
    const refGroups = bruteForceCluster(items, packedWords, 2, 64, 0.95);

    expect(mihClusters.length).toBeGreaterThanOrEqual(45);
    expect(normalizeClusters(mihClusters)).toEqual(refGroups);

    // Verify quality ranking, clusterId, isDuplicate, and reclaimableBytes on every cluster
    for (let i = 0; i < mihClusters.length; i++) {
      const c = mihClusters[i];
      expect(c.clusterId).toBe(i + 1);
      expect(c.best.isDuplicate).toBe(false);
      expect(c.best.clusterId).toBe(c.clusterId);
      expect(c.duplicates.length).toBe(c.all.length - 1);
      let expectedReclaimable = 0;
      for (const d of c.duplicates) {
        expect(d.isDuplicate).toBe(true);
        expect(d.clusterId).toBe(c.clusterId);
        expect(compareItemQuality(c.best, d)).toBeLessThanOrEqual(0);
        expectedReclaimable += d.size ?? 0;
      }
      expect(c.reclaimableBytes).toBe(expectedReclaimable);
    }

    // Also test at threshold 0.90 (maxDist = 6 -> 7 cross-word tables of 9..10 bits!)
    const mih90 = await clusterByMultiIndexHashing(items, packedWords, 2, 64, 0.9);
    const ref90 = bruteForceCluster(items, packedWords, 2, 64, 0.9);
    expect(normalizeClusters(mih90)).toEqual(ref90);
  });

  it('matches brute-force on multi-word 256-bit hashes, non-aligned 100-bit hashes, and high-hit-fraction fallback', async () => {
    const rng = createRng(9001);

    // 1. Multi-word 256-bit (8 words per hash) with Map-backed >16-bit tables
    const n256 = 200;
    const items256: MediaItem[] = [];
    const packed256 = new Uint32Array(n256 * 8);
    for (let i = 0; i < n256; i++) {
      items256.push(makeItem(i));
      for (let w = 0; w < 8; w++) packed256[i * 8 + w] = rng();
    }
    // Plant 10 pairs differing by 2 bits across words 0..7
    for (let p = 0; p < 10; p++) {
      const src = p * 2;
      const dst = src + 1;
      for (let w = 0; w < 8; w++) packed256[dst * 8 + w] = packed256[src * 8 + w];
      packed256[dst * 8 + 3] = (packed256[dst * 8 + 3] ^ 0x00000100) >>> 0;
      packed256[dst * 8 + 7] = (packed256[dst * 8 + 7] ^ 0x80000000) >>> 0;
    }

    const mih256 = await clusterByMultiIndexHashing(items256, packed256, 8, 256, 0.99);
    const ref256 = bruteForceCluster(items256, packed256, 8, 256, 0.99);
    expect(normalizeClusters(mih256)).toEqual(ref256);
    expect(mih256.length).toBe(10);

    // 2. Non-32-bit-aligned 100-bit hashes (4 words, tail 4 bits, plus garbage padding in upper bits!)
    const n100 = 120;
    const items100: MediaItem[] = [];
    const packed100 = new Uint32Array(n100 * 4);
    for (let i = 0; i < n100; i++) {
      items100.push(makeItem(i));
      packed100[i * 4] = rng();
      packed100[i * 4 + 1] = rng();
      packed100[i * 4 + 2] = rng();
      packed100[i * 4 + 3] = rng(); // Upper 28 bits are padding beyond bit 100
    }
    // Make pair (0, 1) match on all 100 bits but differ ONLY in ignored padding bits!
    packed100[4] = packed100[0];
    packed100[5] = packed100[1];
    packed100[6] = packed100[2];
    packed100[7] = (packed100[3] ^ 0xfffffff0) >>> 0;

    const mih100 = await clusterByMultiIndexHashing(items100, packed100, 4, 100, 0.98);
    const ref100 = bruteForceCluster(items100, packed100, 4, 100, 0.98);
    expect(normalizeClusters(mih100)).toEqual(ref100);
    expect(mih100.some((c) => c.all.map((x) => x.mediaKey).includes('mk_0000'))).toBe(true);

    // 3. High bucket hit fraction (> 0.5) linear-scan fallback (all items share prefix bits)
    const nDense = 150;
    const itemsDense: MediaItem[] = [];
    const packedDense = new Uint32Array(nDense * 2);
    for (let i = 0; i < nDense; i++) {
      itemsDense.push(makeItem(i));
      packedDense[i * 2] = 0x12345678; // Identical first 32 bits -> bucket hit fraction > 0.5!
      packedDense[i * 2 + 1] = i < 10 ? 0x00000001 : rng();
    }
    const mihDense = await clusterByMultiIndexHashing(itemsDense, packedDense, 2, 64, 0.95);
    const refDense = bruteForceCluster(itemsDense, packedDense, 2, 64, 0.95);
    expect(normalizeClusters(mihDense)).toEqual(refDense);
  });
});

describe('findExactDuplicates', () => {
  it('groups by dedupKey or (fileName + size + resWidth + resHeight) when size > 0, and ranks best first', () => {
    const a = makeItem(1, {
      dedupKey: 'same_dedup',
      fileName: 'IMG_001.jpg',
      size: 2_000_000,
      resWidth: 4000,
      resHeight: 3000,
      isFavorite: false,
    });
    const b = makeItem(2, {
      dedupKey: 'same_dedup',
      fileName: 'IMG_001_copy.jpg',
      size: 2_000_000,
      resWidth: 4000,
      resHeight: 3000,
      isFavorite: true,
    });
    const c = makeItem(3, {
      dedupKey: 'unique_dedup_3',
      fileName: 'IMG_001_copy.jpg', // Matches b by fileName+size+res -> transitive merge!
      size: 2_000_000,
      resWidth: 4000,
      resHeight: 3000,
    });
    const zeroSize1 = makeItem(4, {
      dedupKey: 'z1',
      fileName: 'empty.jpg',
      size: 0,
      resWidth: 100,
      resHeight: 100,
    });
    const zeroSize2 = makeItem(5, {
      dedupKey: 'z2',
      fileName: 'empty.jpg',
      size: 0,
      resWidth: 100,
      resHeight: 100,
    });
    const diffRes = makeItem(6, {
      dedupKey: 'u6',
      fileName: 'IMG_001.jpg',
      size: 2_000_000,
      resWidth: 1920,
      resHeight: 1080,
    });

    const clusters = findExactDuplicates([a, b, c, zeroSize1, zeroSize2, diffRes]);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].best.mediaKey).toBe(b.mediaKey);
    expect(clusters[0].all.map((i) => i.mediaKey).sort()).toEqual([
      a.mediaKey,
      b.mediaKey,
      c.mediaKey,
    ]);
    expect(clusters[0].reclaimableBytes).toBe(4_000_000);
  });
});

describe('findSimilarItems streaming pipeline & IndexedDB hash cache', () => {
  it('skips network for cached hashes, streams bounded thumbnails, and persists newly computed hashes', async () => {
    const store = new LibraryIndexStore('sim-test', { forceMemory: true });
    await store.init();

    const gradRgba = makeGradientRgba(9, 8, false);
    const revRgba = makeGradientRgba(9, 8, true);
    const gradHex = wordsToHex(computeDHashFromPixels(gradRgba, 9, 8, 8));

    // Pre-cache item 1's hash in store
    await store.putHashBatch([{ dedupKey: 'dk_cached', hashHex: gradHex }]);

    const itemCached = makeItem(1, {
      dedupKey: 'dk_cached',
      thumb: 'https://photos.example/thumb1',
      isFavorite: true,
      size: 3_000_000,
    });
    const itemFetchSimilar = makeItem(2, {
      dedupKey: 'dk_fetch_sim',
      thumb: 'https://photos.example/thumb2',
      size: 2_000_000,
    });
    const itemFetchDifferent = makeItem(3, {
      dedupKey: 'dk_fetch_diff',
      thumb: 'https://photos.example/thumb3',
      size: 1_500_000,
    });

    const fetchedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchedUrls.push(url);
      const tag = url.includes('thumb2') ? 'grad' : 'rev';
      return new Response(tag, { status: 200 });
    };

    const mockDecode = async (blob: Blob, targetWidth: number, targetHeight: number) => {
      const text = await blob.text();
      return {
        rgba: text === 'grad' ? gradRgba : revRgba,
        width: targetWidth,
        height: targetHeight,
      };
    };

    const res1 = await findSimilarItems(
      [itemCached, itemFetchSimilar, itemFetchDifferent],
      { similarityThreshold: '0.95', imageHeight: '16' },
      { store, concurrency: 2, fetchImpl: mockFetch, decodeImageToRgba: mockDecode }
    );

    // Cached item skipped network completely; uncached items used exact =w9-h8-no suffix
    expect(fetchedUrls.sort()).toEqual([
      'https://photos.example/thumb2=w9-h8-no',
      'https://photos.example/thumb3=w9-h8-no',
    ]);
    expect(res1.clusters).toHaveLength(1);
    expect(res1.clusters[0].best.mediaKey).toBe(itemCached.mediaKey);
    expect(res1.clusters[0].duplicates.map((d) => d.mediaKey)).toEqual([itemFetchSimilar.mediaKey]);
    expect(res1.flattened).toHaveLength(2);

    // Second run: all hashes are now cached in store -> ZERO network requests!
    fetchedUrls.length = 0;
    const res2 = await findSimilarItems(
      [itemCached, itemFetchSimilar, itemFetchDifferent],
      { similarityThreshold: '0.95', imageHeight: '16' },
      { store, concurrency: 2, fetchImpl: mockFetch, decodeImageToRgba: mockDecode }
    );
    expect(fetchedUrls).toHaveLength(0);
    expect(res2.clusters).toHaveLength(1);

    // Exact duplicates shortcut also makes zero network calls
    const resExact = await findSimilarItems(
      [
        makeItem(10, { dedupKey: 'dup_x', size: 1000 }),
        makeItem(11, { dedupKey: 'dup_x', size: 500 }),
      ],
      { exactDuplicates: true },
      { fetchImpl: mockFetch }
    );
    expect(fetchedUrls).toHaveLength(0);
    expect(resExact.clusters).toHaveLength(1);
    expect(resExact.flattened).toHaveLength(2);
  });
});
