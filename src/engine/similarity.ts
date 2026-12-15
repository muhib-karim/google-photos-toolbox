import type { Filter, LogLevel, MediaItem, ProgressEvent, SimilarityCluster } from '../types';
import type { LibraryIndexStore } from '../storage/idb-index';
import {
  clusterExactDuplicateIndicesWasm,
  clusterMihIndicesWasm,
  unpackPackedClusters,
} from './wasm-accel';

const DEFAULT_SIMILARITY_THRESHOLD = 0.95;
const DEFAULT_IMAGE_HEIGHT = 16;
const DEFAULT_CONCURRENCY = 32;
const HASH_PERSIST_FLUSH_SIZE = 500;

/**
 * Branchless SWAR 32-bit Hamming weight (population count).
 */
export function popcount32(x: number): number {
  let v = x >>> 0;
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  v = (v + (v >>> 4)) & 0x0f0f0f0f;
  return Math.imul(v, 0x01010101) >>> 24;
}

/**
 * Computes the dHash grid dimension (`hashSize x hashSize` bits) from `imageHeight`.
 * Clamped to `[8, 32]` (64..1024 bits) for high precision and fast multi-index hashing.
 */
export function calculateHashSize(imageHeight: number): number {
  if (!Number.isFinite(imageHeight) || imageHeight <= 0) {
    return 8;
  }
  const scaled = Math.floor(imageHeight / 2);
  if (scaled < 8) return 8;
  if (scaled > 32) return 32;
  return scaled;
}

/**
 * Computes the maximum Hamming distance allowed for two `bits`-bit hashes to be
 * considered similar at similarity `threshold` in `[0, 1]`.
 */
export function maxSimilarDistance(bits: number, threshold: number, maxBits?: number): number {
  if (!Number.isFinite(bits) || bits <= 0) return 0;
  const clampedBits = Math.floor(bits);
  const t = Number.isFinite(threshold) ? Math.max(0, Math.min(1, threshold)) : DEFAULT_SIMILARITY_THRESHOLD;
  // +1e-9 compensates for binary floating-point rounding like 100 * (1 - 0.9) = 9.999999999999998
  let dist = Math.floor(clampedBits * (1 - t) + 1e-9);
  if (dist < 0) dist = 0;
  if (dist > clampedBits) dist = clampedBits;
  if (maxBits !== undefined && Number.isFinite(maxBits)) {
    dist = Math.min(dist, Math.max(0, Math.floor(maxBits)));
  }
  return dist;
}

/**
 * Parses `similarityThreshold` and `imageHeight` from a `Filter` with safe defaults.
 * Accepts thresholds in `[0, 1]` as well as percentage values in `(1, 100]`.
 */
export function parseSimilaritySettings(filter: Filter): {
  similarityThreshold: number;
  imageHeight: number;
} {
  let similarityThreshold = DEFAULT_SIMILARITY_THRESHOLD;
  if (typeof filter.similarityThreshold === 'string' && filter.similarityThreshold.trim() !== '') {
    const parsed = Number(filter.similarityThreshold.trim());
    if (Number.isFinite(parsed) && parsed >= 0) {
      if (parsed > 1 && parsed <= 100) {
        similarityThreshold = parsed / 100;
      } else {
        similarityThreshold = Math.max(0, Math.min(1, parsed));
      }
    }
  }

  let imageHeight = DEFAULT_IMAGE_HEIGHT;
  if (typeof filter.imageHeight === 'string' && filter.imageHeight.trim() !== '') {
    const parsed = Number(filter.imageHeight.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      imageHeight = Math.max(8, Math.min(512, Math.round(parsed)));
    }
  }

  return { similarityThreshold, imageHeight };
}

/**
 * Computes a horizontal-gradient perceptual dHash directly from RGBA pixel data
 * into a packed `Uint32Array` with zero `BigInt` or string allocations.
 *
 * When `width === hashSize + 1 && height === hashSize`, operates directly on
 * pixels in a single pass; otherwise box-downsamples into `(hashSize + 1) x hashSize`.
 */
export function computeDHashFromPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  hashSize: number
): Uint32Array {
  const hs = Math.max(1, Math.floor(hashSize));
  const bits = hs * hs;
  const wordsPerHash = Math.ceil(bits / 32);
  const words = new Uint32Array(wordsPerHash);

  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return words;
  }

  const gridW = hs + 1;
  const gridH = hs;

  if (width === gridW && height === gridH) {
    // Fast direct path: already sized (hashSize + 1) x hashSize
    let bitIndex = 0;
    for (let y = 0; y < gridH; y++) {
      let idx = y * gridW * 4;
      let prevLum = 299 * rgba[idx] + 587 * rgba[idx + 1] + 114 * rgba[idx + 2];
      idx += 4;
      for (let x = 0; x < hs; x++) {
        const curLum = 299 * rgba[idx] + 587 * rgba[idx + 1] + 114 * rgba[idx + 2];
        if (prevLum < curLum) {
          words[bitIndex >>> 5] |= 1 << (bitIndex & 31);
        }
        prevLum = curLum;
        idx += 4;
        bitIndex++;
      }
    }
    return words;
  }

  // General path: area-average downsample RGBA into a (gridW x gridH) luminance grid
  const lums = new Float64Array(gridW * gridH);
  const scaleX = width / gridW;
  const scaleY = height / gridH;

  for (let gy = 0; gy < gridH; gy++) {
    const y0 = Math.floor(gy * scaleY);
    const y1 = Math.min(height, Math.max(y0 + 1, Math.ceil((gy + 1) * scaleY)));
    for (let gx = 0; gx < gridW; gx++) {
      const x0 = Math.floor(gx * scaleX);
      const x1 = Math.min(width, Math.max(x0 + 1, Math.ceil((gx + 1) * scaleX)));

      let sum = 0;
      let count = 0;
      for (let py = y0; py < y1; py++) {
        let off = (py * width + x0) * 4;
        for (let px = x0; px < x1; px++) {
          sum += 299 * rgba[off] + 587 * rgba[off + 1] + 114 * rgba[off + 2];
          off += 4;
          count++;
        }
      }
      lums[gy * gridW + gx] = count > 0 ? sum / count : 0;
    }
  }

  let bitIndex = 0;
  for (let y = 0; y < gridH; y++) {
    const rowOff = y * gridW;
    for (let x = 0; x < hs; x++) {
      if (lums[rowOff + x] < lums[rowOff + x + 1]) {
        words[bitIndex >>> 5] |= 1 << (bitIndex & 31);
      }
      bitIndex++;
    }
  }

  return words;
}

/**
 * Serializes packed `Uint32Array` hash words into a fixed-length lowercase hex string
 * (8 hex characters per 32-bit word).
 */
export function wordsToHex(words: Uint32Array): string {
  let out = '';
  for (let i = 0; i < words.length; i++) {
    out += (words[i] >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}

/**
 * Deserializes a hex string back into a `Uint32Array` of `wordsPerHash` 32-bit words.
 */
export function hexToWords(hex: string, wordsPerHash: number): Uint32Array {
  const words = new Uint32Array(wordsPerHash);
  const clean = hex.trim();
  for (let i = 0; i < wordsPerHash; i++) {
    const slice = clean.slice(i * 8, i * 8 + 8);
    if (slice.length === 0) break;
    const parsed = parseInt(slice, 16);
    words[i] = Number.isFinite(parsed) ? parsed >>> 0 : 0;
  }
  return words;
}

/**
 * Ranks items inside a duplicate cluster with the **Best** item to keep FIRST:
 * Favorite > Higher Resolution > Original Quality > Larger Size > Earlier Capture Timestamp.
 */
export function compareItemQuality(a: MediaItem, b: MediaItem): number {
  const favA = a.isFavorite ? 1 : 0;
  const favB = b.isFavorite ? 1 : 0;
  if (favA !== favB) return favB - favA;

  const pxA =
    typeof a.resWidth === 'number' && typeof a.resHeight === 'number' && a.resWidth > 0 && a.resHeight > 0
      ? a.resWidth * a.resHeight
      : 0;
  const pxB =
    typeof b.resWidth === 'number' && typeof b.resHeight === 'number' && b.resWidth > 0 && b.resHeight > 0
      ? b.resWidth * b.resHeight
      : 0;
  if (pxA !== pxB) return pxB - pxA;

  const origA = a.isOriginalQuality === true ? 2 : a.isOriginalQuality === false ? 0 : 1;
  const origB = b.isOriginalQuality === true ? 2 : b.isOriginalQuality === false ? 0 : 1;
  if (origA !== origB) return origB - origA;

  const sizeA = typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : -1;
  const sizeB = typeof b.size === 'number' && Number.isFinite(b.size) ? b.size : -1;
  if (sizeA !== sizeB) return sizeB - sizeA;

  const tsA =
    typeof a.timestamp === 'number' && Number.isFinite(a.timestamp)
      ? a.timestamp
      : Number.MAX_SAFE_INTEGER;
  const tsB =
    typeof b.timestamp === 'number' && Number.isFinite(b.timestamp)
      ? b.timestamp
      : Number.MAX_SAFE_INTEGER;
  if (tsA !== tsB) return tsA - tsB;

  if (a.mediaKey < b.mediaKey) return -1;
  if (a.mediaKey > b.mediaKey) return 1;
  return 0;
}

function getReclaimableItemBytes(item: MediaItem): number {
  if (item.takesUpSpace === false) return 0;
  if (typeof item.spaceTaken === 'number' && Number.isFinite(item.spaceTaken) && item.spaceTaken > 0) {
    return item.spaceTaken;
  }
  if (typeof item.size === 'number' && Number.isFinite(item.size) && item.size > 0) {
    return item.size;
  }
  return 0;
}

function initDsu(n: number): { parent: Int32Array; size: Uint32Array } {
  const parent = new Int32Array(n);
  const size = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    parent[i] = i;
    size[i] = 1;
  }
  return { parent, size };
}

function dsuFind(parent: Int32Array, x: number): number {
  let root = x;
  while (parent[root] !== root) {
    root = parent[root];
  }
  let curr = x;
  while (parent[curr] !== root) {
    const next = parent[curr];
    parent[curr] = root;
    curr = next;
  }
  return root;
}

function dsuUnion(parent: Int32Array, size: Uint32Array, a: number, b: number): void {
  const ra = dsuFind(parent, a);
  const rb = dsuFind(parent, b);
  if (ra === rb) return;
  if (size[ra] < size[rb]) {
    parent[ra] = rb;
    size[rb] += size[ra];
  } else {
    parent[rb] = ra;
    size[ra] += size[rb];
  }
}

function buildClustersFromGroups(groups: MediaItem[][]): SimilarityCluster[] {
  const rawClusters: Array<{
    sorted: MediaItem[];
    reclaimableBytes: number;
  }> = [];

  for (let g = 0; g < groups.length; g++) {
    const members = groups[g];
    if (members.length < 2) continue;

    const sorted = members.slice().sort(compareItemQuality);
    let reclaimableBytes = 0;
    for (let i = 1; i < sorted.length; i++) {
      reclaimableBytes += getReclaimableItemBytes(sorted[i]);
    }
    rawClusters.push({ sorted, reclaimableBytes });
  }

  // Rank clusters by reclaimable bytes descending, then member count descending, then best mediaKey
  rawClusters.sort((a, b) => {
    if (b.reclaimableBytes !== a.reclaimableBytes) {
      return b.reclaimableBytes - a.reclaimableBytes;
    }
    if (b.sorted.length !== a.sorted.length) {
      return b.sorted.length - a.sorted.length;
    }
    const ka = a.sorted[0].mediaKey;
    const kb = b.sorted[0].mediaKey;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });

  const clusters: SimilarityCluster[] = new Array(rawClusters.length);
  for (let i = 0; i < rawClusters.length; i++) {
    const clusterId = i + 1;
    const { sorted, reclaimableBytes } = rawClusters[i];
    const annotated: MediaItem[] = new Array(sorted.length);
    for (let j = 0; j < sorted.length; j++) {
      annotated[j] = {
        ...sorted[j],
        clusterId,
        isDuplicate: j > 0,
      };
    }
    clusters[i] = {
      clusterId,
      best: annotated[0],
      duplicates: annotated.slice(1),
      all: annotated,
      reclaimableBytes,
    };
  }

  return clusters;
}

function collectDsuClusters(
  items: MediaItem[],
  parent: Int32Array,
  size: Uint32Array
): SimilarityCluster[] {
  const componentMap = new Map<number, MediaItem[]>();
  for (let i = 0; i < items.length; i++) {
    const root = dsuFind(parent, i);
    // Skip singletons completely: avoids ~95k+ wasted Map entries & 1-element arrays on 100k libraries.
    if (size[root] < 2) continue;
    let list = componentMap.get(root);
    if (!list) {
      list = [];
      componentMap.set(root, list);
    }
    list.push(items[i]);
  }
  return componentMap.size > 0 ? buildClustersFromGroups(Array.from(componentMap.values())) : [];
}

function clustersFromPackedIndices(items: MediaItem[], flat: Int32Array): SimilarityCluster[] {
  if (flat.length === 0) return [];
  const indexGroups = unpackPackedClusters(flat);
  const itemGroups = new Array<MediaItem[]>(indexGroups.length);
  for (let g = 0; g < indexGroups.length; g++) {
    const idxs = indexGroups[g];
    const members = new Array<MediaItem>(idxs.length);
    for (let k = 0; k < idxs.length; k++) {
      members[k] = items[idxs[k]];
    }
    itemGroups[g] = members;
  }
  return buildClustersFromGroups(itemGroups);
}

function extractBitSlice(
  packedWords: Uint32Array,
  baseWord: number,
  startBit: number,
  bitLen: number
): number {
  const wordIdx = startBit >>> 5;
  const bitOff = startBit & 31;
  const mask = bitLen === 32 ? 0xffffffff : (1 << bitLen) - 1;
  const low = packedWords[baseWord + wordIdx] >>> bitOff;
  if (bitOff + bitLen <= 32) {
    return (low & mask) >>> 0;
  }
  const high = packedWords[baseWord + wordIdx + 1] << (32 - bitOff);
  return ((low | high) & mask) >>> 0;
}

function hammingWithinLimit(
  packedWords: Uint32Array,
  offA: number,
  offB: number,
  wordsPerHash: number,
  lastWordMask: number,
  maxDist: number
): boolean {
  let dist = 0;
  const lastIdx = wordsPerHash - 1;
  for (let w = 0; w < lastIdx; w++) {
    dist += popcount32(packedWords[offA + w] ^ packedWords[offB + w]);
    if (dist > maxDist) return false;
  }
  dist += popcount32((packedWords[offA + lastIdx] ^ packedWords[offB + lastIdx]) & lastWordMask);
  return dist <= maxDist;
}

interface ArrayBucketTable {
  kind: 'array';
  startBit: number;
  bitLen: number;
  heads: Int32Array;
  counts: Int32Array;
  next: Int32Array;
}

interface MapBucketTable {
  kind: 'map';
  startBit: number;
  bitLen: number;
  heads: Map<number, number>;
  counts: Map<number, number>;
  next: Int32Array;
}

type MihTable = ArrayBucketTable | MapBucketTable;

function yieldMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface ClusterMihOptions {
  isActive?: () => boolean;
  onProgress?: (done: number, total: number) => void;
}

/**
 * Exact perceptual hash clustering via Pigeonhole Multi-Index Hashing (MIH) +
 * SWAR popcount + Disjoint-Set Union (connected components).
 *
 * Guarantees mathematically identical clusters to O(n^2) brute-force comparison.
 * Automatically falls back to a tight linear scan when the bucket hit fraction
 * exceeds 0.5 (or for tiny inputs / ultra-loose thresholds).
 */
export async function clusterByMultiIndexHashing(
  items: MediaItem[],
  packedWords: Uint32Array,
  wordsPerHash: number,
  bits: number,
  threshold: number,
  options?: ClusterMihOptions
): Promise<SimilarityCluster[]> {
  const n = items.length;
  if (n < 2) {
    options?.onProgress?.(n, n);
    return [];
  }

  const isActive = options?.isActive ?? (() => true);
  const maxDist = maxSimilarDistance(bits, threshold);

  // Trivial case: every pair is within maxDist
  if (maxDist >= bits) {
    options?.onProgress?.(n, n);
    return buildClustersFromGroups([items]);
  }

  // Optional Rust/WASM fast path (native i32.popcnt + flat Vec buckets)
  if (isActive()) {
    const wasmFlat = clusterMihIndicesWasm(packedWords, wordsPerHash, bits, maxDist);
    if (wasmFlat !== null) {
      options?.onProgress?.(n, n);
      return clustersFromPackedIndices(items, wasmFlat);
    }
  }

  const tailBits = bits & 31;
  const lastWordMask = tailBits === 0 ? 0xffffffff : ((1 << tailBits) - 1) >>> 0;

  const { parent, size } = initDsu(n);

  const numTables = maxDist + 1;
  const baseBlockLen = Math.floor(bits / numTables);

  let useLinearScan = n <= 64 || baseBlockLen < 4;
  const tables: MihTable[] = [];

  if (!useLinearScan) {
    const extraBits = bits % numTables;
    let cursorBit = 0;
    let totalExpectedPairChecks = 0;

    for (let t = 0; t < numTables; t++) {
      const rawLen = baseBlockLen + (t < extraBits ? 1 : 0);
      const bitLen = Math.min(32, rawLen);
      const startBit = cursorBit;
      cursorBit += bitLen;

      if (bitLen <= 16) {
        const size = 1 << bitLen;
        const heads = new Int32Array(size).fill(-1);
        const counts = new Int32Array(size);
        const next = new Int32Array(n);

        for (let i = 0; i < n; i++) {
          const key = extractBitSlice(packedWords, i * wordsPerHash, startBit, bitLen);
          next[i] = heads[key];
          heads[key] = i;
          totalExpectedPairChecks += counts[key];
          counts[key]++;
        }

        tables.push({ kind: 'array', startBit, bitLen, heads, counts, next });
      } else {
        const heads = new Map<number, number>();
        const counts = new Map<number, number>();
        const next = new Int32Array(n);

        for (let i = 0; i < n; i++) {
          const key = extractBitSlice(packedWords, i * wordsPerHash, startBit, bitLen);
          const prevHead = heads.get(key);
          next[i] = prevHead !== undefined ? prevHead : -1;
          heads.set(key, i);
          const prevCount = counts.get(key) ?? 0;
          totalExpectedPairChecks += prevCount;
          counts.set(key, prevCount + 1);
        }

        tables.push({ kind: 'map', startBit, bitLen, heads, counts, next });
      }
    }

    const totalPossiblePairs = (n * (n - 1)) / 2;
    const bucketHitFraction =
      totalPossiblePairs > 0 ? totalExpectedPairChecks / totalPossiblePairs : 0;

    if (bucketHitFraction > 0.5) {
      useLinearScan = true;
    }
  }

  let lastYieldAt = Date.now();

  const scanLinearFrom = (i: number, offI: number): void => {
    for (let j = i + 1; j < n; j++) {
      if (dsuFind(parent, i) === dsuFind(parent, j)) continue;
      if (
        hammingWithinLimit(
          packedWords,
          offI,
          j * wordsPerHash,
          wordsPerHash,
          lastWordMask,
          maxDist
        )
      ) {
        dsuUnion(parent, size, i, j);
      }
    }
  };

  if (useLinearScan) {
    for (let i = 0; i < n; i++) {
      if ((i & 255) === 0) {
        if (!isActive()) break;
        options?.onProgress?.(i, n);
        if (Date.now() - lastYieldAt > 16) {
          await yieldMacrotask();
          lastYieldAt = Date.now();
        }
      }

      scanLinearFrom(i, i * wordsPerHash);
    }
  } else {
    const checkedBy = new Int32Array(n).fill(-1);
    const cachedKeys = new Uint32Array(tables.length);

    for (let i = 0; i < n; i++) {
      if ((i & 511) === 0) {
        if (!isActive()) break;
        options?.onProgress?.(i, n);
        if (Date.now() - lastYieldAt > 16) {
          await yieldMacrotask();
          lastYieldAt = Date.now();
        }
      }

      const offI = i * wordsPerHash;
      const remaining = n - i - 1;
      if (remaining <= 0) break;

      // Estimate per-item bucket hit fraction & cache bit slices to avoid duplicate extraction
      let estimatedHits = 0;
      for (let t = 0; t < tables.length; t++) {
        const tbl = tables[t];
        const key = extractBitSlice(packedWords, offI, tbl.startBit, tbl.bitLen);
        cachedKeys[t] = key;
        const cnt = tbl.kind === 'array' ? tbl.counts[key] : (tbl.counts.get(key) ?? 0);
        if (cnt > 1) {
          estimatedHits += cnt - 1;
        }
      }

      if (estimatedHits > remaining * 0.5 && remaining > 64) {
        scanLinearFrom(i, offI);
        continue;
      }

      for (let t = 0; t < tables.length; t++) {
        const tbl = tables[t];
        const key = cachedKeys[t];
        let j = tbl.kind === 'array' ? tbl.heads[key] : (tbl.heads.get(key) ?? -1);

        while (j !== -1) {
          if (j > i && checkedBy[j] !== i) {
            checkedBy[j] = i;
            if (dsuFind(parent, i) !== dsuFind(parent, j)) {
              if (
                hammingWithinLimit(
                  packedWords,
                  offI,
                  j * wordsPerHash,
                  wordsPerHash,
                  lastWordMask,
                  maxDist
                )
              ) {
                dsuUnion(parent, size, i, j);
              }
            }
          }
          j = tbl.next[j];
        }
      }
    }
  }

  options?.onProgress?.(n, n);

  return collectDsuClusters(items, parent, size);
}

/**
 * Finds exact duplicates matching by `dedupKey` OR by `(fileName + size + resWidth + resHeight)`
 * when `size > 0`. Groups connected duplicates into quality-ranked clusters.
 */
export function findExactDuplicates(items: MediaItem[]): SimilarityCluster[] {
  const n = items.length;
  if (n < 2) return [];

  const wasmFlat = clusterExactDuplicateIndicesWasm(items);
  if (wasmFlat !== null) {
    return clustersFromPackedIndices(items, wasmFlat);
  }

  const { parent, size } = initDsu(n);

  const byDedupKey = new Map<string, number>();
  const bySignature = new Map<string, number>();

  for (let i = 0; i < n; i++) {
    const item = items[i];

    if (typeof item.dedupKey === 'string' && item.dedupKey.length > 0) {
      const firstIdx = byDedupKey.get(item.dedupKey);
      if (firstIdx !== undefined) {
        dsuUnion(parent, size, firstIdx, i);
      } else {
        byDedupKey.set(item.dedupKey, i);
      }
    }

    if (
      typeof item.size === 'number' &&
      Number.isFinite(item.size) &&
      item.size > 0 &&
      typeof item.fileName === 'string' &&
      item.fileName.length > 0
    ) {
      const sig = `${item.fileName}\0${item.size}\0${item.resWidth ?? ''}\0${item.resHeight ?? ''}`;
      const firstIdx = bySignature.get(sig);
      if (firstIdx !== undefined) {
        dsuUnion(parent, size, firstIdx, i);
      } else {
        bySignature.set(sig, i);
      }
    }
  }

  return collectDsuClusters(items, parent, size);
}

function rasterizeToRgba(
  source: CanvasImageSource,
  w: number,
  h: number
): { rgba: Uint8ClampedArray; width: number; height: number } | null {
  let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;
  if (typeof OffscreenCanvas === 'function') {
    ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Failed to acquire OffscreenCanvas 2D context');
    }
  } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Failed to acquire HTMLCanvasElement 2D context');
    }
  } else {
    return null;
  }

  ctx.drawImage(source, 0, 0, w, h);
  return { rgba: ctx.getImageData(0, 0, w, h).data, width: w, height: h };
}

async function defaultDecodeBlobToRgba(
  blob: Blob,
  targetWidth: number,
  targetHeight: number
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number }> {
  // Primary path: createImageBitmap + OffscreenCanvas/canvas (Desktop, Chrome Android, Firefox, Workers)
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    try {
      const decoded = rasterizeToRgba(bitmap, targetWidth, targetHeight);
      if (decoded) return decoded;
    } finally {
      if (typeof bitmap.close === 'function') {
        bitmap.close();
      }
    }
  }

  // Fallback path for older Safari / DOM environments without createImageBitmap
  if (
    typeof document !== 'undefined' &&
    typeof Image === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to decode thumbnail image'));
        el.src = objectUrl;
      });
      const decoded = rasterizeToRgba(img, targetWidth, targetHeight);
      if (decoded) return decoded;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  throw new Error('No supported image decoding backend available (createImageBitmap / canvas)');
}

export interface FindSimilarOptions {
  store?: LibraryIndexStore;
  concurrency?: number;
  isActive?: () => boolean;
  onProgress?: (e: ProgressEvent) => void;
  onLog?: (level: LogLevel, msg: string) => void;
  /** Optional custom fetch implementation (useful for unit tests) */
  fetchImpl?: typeof fetch;
  /** Optional custom image decoder (useful for headless/Node tests) */
  decodeImageToRgba?: (
    blob: Blob,
    targetWidth: number,
    targetHeight: number
  ) => Promise<{ rgba: Uint8ClampedArray; width: number; height: number }>;
}

/**
 * End-to-end streaming perceptual similarity & duplicate finder.
 *
 * 1. If `filter.exactDuplicates` is true, runs `findExactDuplicates` immediately with zero network traffic.
 * 2. Otherwise checks `store.getHashBatch(dedupKeys)` first so cached items skip network completely.
 * 3. Streams uncached thumbnails (`item.thumb + "=w" + (hashSize+1) + "-h" + hashSize + "-no"`)
 *    with bounded concurrency, decodes into RGBA, computes packed Uint32Array dHash, discards the blob
 *    immediately (O(1) peak memory per worker), and persists new hashes to IndexedDB.
 * 4. Runs exact Pigeonhole Multi-Index Hashing (`clusterByMultiIndexHashing`).
 */
export async function findSimilarItems(
  items: MediaItem[],
  filter: Filter,
  options?: FindSimilarOptions
): Promise<{ clusters: SimilarityCluster[]; flattened: MediaItem[] }> {
  const startTime = Date.now();
  const isActive = options?.isActive ?? (() => true);
  const emitProgress = (current: number, total: number, message: string): void => {
    if (!options?.onProgress) return;
    const elapsedMs = Math.max(0, Date.now() - startTime);
    const itemsPerSec = elapsedMs > 0 ? Math.round((current * 1000) / elapsedMs) : undefined;
    options.onProgress({ phase: 'similarity', current, total, message, elapsedMs, itemsPerSec });
  };

  if (items.length < 2) {
    return { clusters: [], flattened: [] };
  }

  if (filter.exactDuplicates === true) {
    const clusters = findExactDuplicates(items);
    const flattened = clusters.flatMap((c) => c.all);
    emitProgress(items.length, items.length, `Found ${clusters.length} exact duplicate clusters`);
    return { clusters, flattened };
  }

  const { similarityThreshold, imageHeight } = parseSimilaritySettings(filter);
  const hashSize = calculateHashSize(imageHeight);
  const bits = hashSize * hashSize;
  const wordsPerHash = Math.ceil(bits / 32);
  const expectedHexLen = wordsPerHash * 8;
  const targetWidth = hashSize + 1;
  const targetHeight = hashSize;

  // Step 1: Check persistent hash cache FIRST to skip network for previously hashed items
  let cachedHashes = new Map<string, string>();
  if (options?.store) {
    const dedupKeys: string[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].dedupKey) {
        dedupKeys.push(items[i].dedupKey);
      }
    }
    cachedHashes = await options.store.getHashBatch(dedupKeys);
  }

  const hashHexByIndex = new Array<string | undefined>(items.length);
  const uncachedIndices: number[] = [];
  let cachedHitCount = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const inlineHex =
      typeof item.dHashHex === 'string' && item.dHashHex.length === expectedHexLen
        ? item.dHashHex
        : undefined;
    const storedHex = item.dedupKey ? cachedHashes.get(item.dedupKey) : undefined;
    const validStoredHex =
      storedHex !== undefined && storedHex.length === expectedHexLen ? storedHex : undefined;

    const resolved = inlineHex ?? validStoredHex;
    if (resolved !== undefined) {
      hashHexByIndex[i] = resolved;
      cachedHitCount++;
    } else if (typeof item.thumb === 'string' && item.thumb.length > 0) {
      uncachedIndices.push(i);
    } else {
      options?.onLog?.('debug', `Skipping similarity hash for ${item.mediaKey}: missing thumb URL`);
    }
  }

  options?.onLog?.(
    'info',
    `Similarity scan: ${cachedHitCount} cached hashes, ${uncachedIndices.length} to fetch (${hashSize}x${hashSize} dHash)`
  );

  // Step 2: Stream uncached thumbnails with bounded concurrency and O(1) blob memory
  if (uncachedIndices.length > 0 && isActive()) {
    const fetchFn = options?.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw new Error('Global fetch is unavailable for thumbnail similarity hashing');
    }
    const decodeFn = options?.decodeImageToRgba ?? defaultDecodeBlobToRgba;
    const concurrency = Math.max(
      1,
      Math.min(uncachedIndices.length, Math.floor(options?.concurrency ?? DEFAULT_CONCURRENCY))
    );

    let cursor = 0;
    let processed = cachedHitCount;
    const pendingPersist: Array<{ dedupKey: string; hashHex: string }> = [];
    const seenDedupToPersist = new Set<string>();

    const flushHashes = async (): Promise<void> => {
      if (!options?.store || pendingPersist.length === 0) return;
      const batch = pendingPersist.splice(0, pendingPersist.length);
      await options.store.putHashBatch(batch);
    };

    const worker = async (): Promise<void> => {
      while (isActive()) {
        const slot = cursor++;
        if (slot >= uncachedIndices.length) break;

        const itemIdx = uncachedIndices[slot];
        const item = items[itemIdx];
        const url = `${item.thumb}=w${targetWidth}-h${targetHeight}-no`;

        try {
          const response = await fetchFn(url, { credentials: 'include' });
          if (!response.ok) {
            options?.onLog?.(
              'warn',
              `Thumbnail fetch HTTP ${response.status} for ${item.mediaKey}; skipping`
            );
            processed++;
            continue;
          }

          const blob = await response.blob();
          const { rgba, width, height } = await decodeFn(blob, targetWidth, targetHeight);
          const words = computeDHashFromPixels(rgba, width, height, hashSize);
          const hex = wordsToHex(words);
          hashHexByIndex[itemIdx] = hex;

          if (options?.store && item.dedupKey && !seenDedupToPersist.has(item.dedupKey)) {
            seenDedupToPersist.add(item.dedupKey);
            pendingPersist.push({ dedupKey: item.dedupKey, hashHex: hex });
            if (pendingPersist.length >= HASH_PERSIST_FLUSH_SIZE) {
              await flushHashes();
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          options?.onLog?.('warn', `Failed hashing ${item.mediaKey}: ${msg}`);
        }

        processed++;
        if ((processed & 15) === 0 || processed === items.length) {
          emitProgress(processed, items.length, `Hashed ${processed}/${items.length} thumbnails`);
        }
      }
    };

    const workers: Array<Promise<void>> = [];
    for (let w = 0; w < concurrency; w++) {
      workers.push(worker());
    }
    await Promise.all(workers);
    await flushHashes();
  }

  // Step 3: Pack all hashed items into contiguous Uint32Array for cache-friendly MIH
  const hashedItems: MediaItem[] = [];
  const hashedHexes: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const hex = hashHexByIndex[i];
    if (hex !== undefined) {
      const item = items[i];
      hashedItems.push(item.dHashHex === hex ? item : { ...item, dHashHex: hex });
      hashedHexes.push(hex);
    }
  }

  if (hashedItems.length < 2 || !isActive()) {
    return { clusters: [], flattened: [] };
  }

  const packedWords = new Uint32Array(hashedItems.length * wordsPerHash);
  for (let i = 0; i < hashedHexes.length; i++) {
    const words = hexToWords(hashedHexes[i], wordsPerHash);
    packedWords.set(words, i * wordsPerHash);
  }

  const clusters = await clusterByMultiIndexHashing(
    hashedItems,
    packedWords,
    wordsPerHash,
    bits,
    similarityThreshold,
    {
      isActive,
      onProgress: (done, total) => {
        emitProgress(done, total, `Clustering ${done}/${total} hashed items`);
      },
    }
  );

  const flattened = clusters.flatMap((c) => c.all);
  return { clusters, flattened };
}
