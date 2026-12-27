import type { Filter, LogLevel, MediaItem, ProgressEvent, SimilarityCluster } from '../types';
import type { LibraryIndexStore } from '../storage/idb-index';
import { errorMessage, getReclaimableItemBytes, runPool } from './shared';
import { clusterExactDuplicateIndicesWasm, clusterMihIndicesWasm, unpackPackedClusters } from './wasm-accel';
import { getDefaultWorkerPool } from './worker-pool';

declare const __GPTB_DISABLE_WASM__: boolean | undefined;

const DEFAULT_THRESHOLD = 0.95;
const HASH_PERSIST_FLUSH_SIZE = 500;

/** Branchless SWAR 32-bit population count. */
export function popcount32(x: number): number {
  let v = x >>> 0;
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

export function calculateHashSize(imageHeight: number): number {
  if (!Number.isFinite(imageHeight) || imageHeight <= 0) return 8;
  return Math.max(8, Math.min(32, Math.floor(imageHeight / 2)));
}

export function maxSimilarDistance(bits: number, threshold: number, maxBits?: number): number {
  if (!Number.isFinite(bits) || bits <= 0) return 0;
  const clamped = Math.floor(bits);
  const t = Number.isFinite(threshold) ? Math.max(0, Math.min(1, threshold)) : DEFAULT_THRESHOLD;
  let dist = Math.max(0, Math.min(clamped, Math.floor(clamped * (1 - t) + 1e-9)));
  if (maxBits !== undefined && Number.isFinite(maxBits)) dist = Math.min(dist, Math.max(0, Math.floor(maxBits)));
  return dist;
}

export function parseSimilaritySettings(filter: Filter): { similarityThreshold: number; imageHeight: number } {
  let similarityThreshold = DEFAULT_THRESHOLD;
  if (typeof filter.similarityThreshold === 'string' && filter.similarityThreshold.trim()) {
    const p = Number(filter.similarityThreshold.trim());
    if (Number.isFinite(p) && p >= 0) similarityThreshold = p > 1 && p <= 100 ? p / 100 : Math.min(1, p);
  }
  let imageHeight = 16;
  if (typeof filter.imageHeight === 'string' && filter.imageHeight.trim()) {
    const p = Number(filter.imageHeight.trim());
    if (Number.isFinite(p) && p > 0) imageHeight = Math.max(8, Math.min(512, Math.round(p)));
  }
  return { similarityThreshold, imageHeight };
}

/** Computes a packed Uint32Array horizontal-gradient perceptual dHash from RGBA pixels. */
export function computeDHashFromPixels(rgba: Uint8ClampedArray, width: number, height: number, hashSize: number): Uint32Array {
  const hs = Math.max(1, Math.floor(hashSize));
  const words = new Uint32Array(Math.ceil((hs * hs) / 32));
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return words;

  const gridW = hs + 1, gridH = hs;
  let bitIdx = 0;

  if (width === gridW && height === gridH) {
    for (let y = 0; y < gridH; y++) {
      let off = y * gridW * 4;
      let prev = 299 * rgba[off] + 587 * rgba[off + 1] + 114 * rgba[off + 2];
      off += 4;
      for (let x = 0; x < hs; x++) {
        const cur = 299 * rgba[off] + 587 * rgba[off + 1] + 114 * rgba[off + 2];
        if (prev < cur) words[bitIdx >>> 5] |= 1 << (bitIdx & 31);
        prev = cur; off += 4; bitIdx++;
      }
    }
    return words;
  }

  const lums = new Float64Array(gridW * gridH);
  const scaleX = width / gridW, scaleY = height / gridH;
  for (let gy = 0; gy < gridH; gy++) {
    const y0 = Math.floor(gy * scaleY), y1 = Math.min(height, Math.max(y0 + 1, Math.ceil((gy + 1) * scaleY)));
    for (let gx = 0; gx < gridW; gx++) {
      const x0 = Math.floor(gx * scaleX), x1 = Math.min(width, Math.max(x0 + 1, Math.ceil((gx + 1) * scaleX)));
      let sum = 0, cnt = 0;
      for (let py = y0; py < y1; py++) {
        let off = (py * width + x0) * 4;
        for (let px = x0; px < x1; px++) { sum += 299 * rgba[off] + 587 * rgba[off + 1] + 114 * rgba[off + 2]; off += 4; cnt++; }
      }
      lums[gy * gridW + gx] = cnt > 0 ? sum / cnt : 0;
    }
  }
  for (let y = 0; y < gridH; y++) {
    const row = y * gridW;
    for (let x = 0; x < hs; x++, bitIdx++) {
      if (lums[row + x] < lums[row + x + 1]) words[bitIdx >>> 5] |= 1 << (bitIdx & 31);
    }
  }
  return words;
}

export function wordsToHex(words: Uint32Array): string {
  let out = '';
  for (let i = 0; i < words.length; i++) out += (words[i] >>> 0).toString(16).padStart(8, '0');
  return out;
}

export function hexToWords(hex: string, wordsPerHash: number): Uint32Array {
  const words = new Uint32Array(wordsPerHash);
  const clean = hex.trim();
  for (let i = 0; i < wordsPerHash; i++) {
    const slice = clean.slice(i * 8, i * 8 + 8);
    if (!slice) break;
    const n = parseInt(slice, 16);
    words[i] = Number.isFinite(n) ? n >>> 0 : 0;
  }
  return words;
}

/** Ranks best keeper first: Favorite > Resolution > Original Quality > Size > Earlier Timestamp > Key. */
export function compareItemQuality(a: MediaItem, b: MediaItem): number {
  const favDiff = (b.isFavorite ? 1 : 0) - (a.isFavorite ? 1 : 0);
  if (favDiff !== 0) return favDiff;
  const px = (i: MediaItem) => (typeof i.resWidth === 'number' && typeof i.resHeight === 'number' && i.resWidth > 0 && i.resHeight > 0 ? i.resWidth * i.resHeight : 0);
  const pxDiff = px(b) - px(a);
  if (pxDiff !== 0) return pxDiff;
  const orig = (i: MediaItem) => (i.isOriginalQuality === true ? 2 : i.isOriginalQuality === false ? 0 : 1);
  if (orig(a) !== orig(b)) return orig(b) - orig(a);
  const sz = (i: MediaItem) => (typeof i.size === 'number' && Number.isFinite(i.size) ? i.size : -1);
  if (sz(a) !== sz(b)) return sz(b) - sz(a);
  const ts = (i: MediaItem) => (typeof i.timestamp === 'number' && Number.isFinite(i.timestamp) ? i.timestamp : Number.MAX_SAFE_INTEGER);
  if (ts(a) !== ts(b)) return ts(a) - ts(b);
  return a.mediaKey < b.mediaKey ? -1 : a.mediaKey > b.mediaKey ? 1 : 0;
}

function initDsu(n: number): { parent: Int32Array; rank: Uint8Array } {
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  return { parent, rank: new Uint8Array(n) };
}

function dsuFind(parent: Int32Array, x: number): number {
  let root = x;
  while (parent[root] !== root) root = parent[root];
  while (parent[x] !== root) { const next = parent[x]; parent[x] = root; x = next; }
  return root;
}

function dsuUnion(parent: Int32Array, rank: Uint8Array, a: number, b: number): void {
  const ra = dsuFind(parent, a), rb = dsuFind(parent, b);
  if (ra === rb) return;
  if (rank[ra] < rank[rb]) parent[ra] = rb;
  else { parent[rb] = ra; if (rank[ra] === rank[rb]) rank[ra]++; }
}

function buildClusters(groups: MediaItem[][]): SimilarityCluster[] {
  const raw: Array<{ sorted: MediaItem[]; reclaimableBytes: number }> = [];
  for (const members of groups) {
    if (members.length < 2) continue;
    const sorted = members.slice().sort(compareItemQuality);
    let reclaimableBytes = 0;
    for (let i = 1; i < sorted.length; i++) reclaimableBytes += getReclaimableItemBytes(sorted[i]);
    raw.push({ sorted, reclaimableBytes });
  }
  raw.sort((a, b) =>
    (b.reclaimableBytes - a.reclaimableBytes) ||
    (b.sorted.length - a.sorted.length) ||
    (a.sorted[0].mediaKey < b.sorted[0].mediaKey ? -1 : a.sorted[0].mediaKey > b.sorted[0].mediaKey ? 1 : 0)
  );
  return raw.map(({ sorted, reclaimableBytes }, idx) => {
    const clusterId = idx + 1;
    const all = sorted.map((item, j) => ({ ...item, clusterId, isDuplicate: j > 0 }));
    return { clusterId, best: all[0], duplicates: all.slice(1), all, reclaimableBytes };
  });
}

function collectDsuClusters(items: MediaItem[], parent: Int32Array): SimilarityCluster[] {
  const n = items.length;
  const counts = new Int32Array(n);
  const roots = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const r = dsuFind(parent, i);
    roots[i] = r;
    counts[r]++;
  }
  const map = new Map<number, MediaItem[]>();
  for (let i = 0; i < n; i++) {
    const r = roots[i];
    if (counts[r] < 2) continue;
    let list = map.get(r);
    if (!list) map.set(r, (list = []));
    list.push(items[i]);
  }
  return buildClusters(Array.from(map.values()));
}

function clustersFromPackedIndices(items: MediaItem[], flat: Int32Array): SimilarityCluster[] {
  if (flat.length === 0) return [];
  return buildClusters(unpackPackedClusters(flat).map((idxs) => idxs.map((idx) => items[idx])));
}

function extractBitSlice(words: Uint32Array, base: number, startBit: number, bitLen: number): number {
  const wIdx = startBit >>> 5, bOff = startBit & 31;
  const mask = bitLen === 32 ? 0xffffffff : (1 << bitLen) - 1;
  const lo = words[base + wIdx] >>> bOff;
  return (bOff + bitLen <= 32 ? lo & mask : (lo | (words[base + wIdx + 1] << (32 - bOff))) & mask) >>> 0;
}

function hammingWithinLimit(words: Uint32Array, a: number, b: number, wph: number, lastMask: number, maxDist: number): boolean {
  let dist = 0;
  const last = wph - 1;
  for (let w = 0; w < last; w++) {
    dist += popcount32(words[a + w] ^ words[b + w]);
    if (dist > maxDist) return false;
  }
  return dist + popcount32((words[a + last] ^ words[b + last]) & lastMask) <= maxDist;
}

const S_H0 = new Int32Array(65536).fill(-1);
const S_H1 = new Int32Array(65536).fill(-1);
const S_H2 = new Int32Array(65536).fill(-1);
const S_H3 = new Int32Array(65536).fill(-1);
const S_C0 = new Int32Array(65536);
const S_C1 = new Int32Array(65536);
const S_C2 = new Int32Array(65536);
const S_C3 = new Int32Array(65536);

/** Online 4x16-bit typed-array MIH kernel on unique 64-bit hashes (reused L2 scratch tables, zero closures). */
function runOnline4x16Mih64(m: number, u0: Uint32Array, u1: Uint32Array): Int32Array {
  const { parent, rank } = initDsu(m);
  const n0 = new Int32Array(m), n1 = new Int32Array(m), n2 = new Int32Array(m), n3 = new Int32Array(m);
  const seen = new Int32Array(m).fill(-1);

  try {
    for (let u = 0; u < m; u++) {
      const a0 = u0[u], a1 = u1[u];
      const k0 = a0 & 0xffff, k1 = a0 >>> 16, k2 = a1 & 0xffff, k3 = a1 >>> 16;
      if (S_C0[k0] + S_C1[k1] + S_C2[k2] + S_C3[k3] > (u >>> 1) && u > 128) {
        for (let j = 0; j < u; j++) {
          if (dsuFind(parent, u) === dsuFind(parent, j)) continue;
          const d0 = popcount32(a0 ^ u0[j]);
          if (d0 <= 3 && d0 + popcount32(a1 ^ u1[j]) <= 3) dsuUnion(parent, rank, u, j);
        }
      } else {
        for (let t = 0; t < 4; t++) {
          let j = t === 0 ? S_H0[k0] : t === 1 ? S_H1[k1] : t === 2 ? S_H2[k2] : S_H3[k3];
          const nextArr = t === 0 ? n0 : t === 1 ? n1 : t === 2 ? n2 : n3;
          while (j !== -1) {
            if (seen[j] !== u) {
              seen[j] = u;
              let x = (a0 ^ u0[j]) >>> 0;
              x -= (x >>> 1) & 0x55555555;
              x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
              const d0 = Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
              if (d0 <= 3) {
                let y = (a1 ^ u1[j]) >>> 0;
                y -= (y >>> 1) & 0x55555555;
                y = (y & 0x33333333) + ((y >>> 2) & 0x33333333);
                if (d0 + (Math.imul((y + (y >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24) <= 3) dsuUnion(parent, rank, u, j);
              }
            }
            j = nextArr[j];
          }
        }
      }
      n0[u] = S_H0[k0]; S_H0[k0] = u; S_C0[k0]++;
      n1[u] = S_H1[k1]; S_H1[k1] = u; S_C1[k1]++;
      n2[u] = S_H2[k2]; S_H2[k2] = u; S_C2[k2]++;
      n3[u] = S_H3[k3]; S_H3[k3] = u; S_C3[k3]++;
    }
  } finally {
    if (m <= 24576) {
      for (let u = 0; u < m; u++) {
        const a0 = u0[u], a1 = u1[u];
        const k0 = a0 & 0xffff, k1 = a0 >>> 16, k2 = a1 & 0xffff, k3 = a1 >>> 16;
        S_H0[k0] = -1; S_C0[k0] = 0;
        S_H1[k1] = -1; S_C1[k1] = 0;
        S_H2[k2] = -1; S_C2[k2] = 0;
        S_H3[k3] = -1; S_C3[k3] = 0;
      }
    } else {
      S_H0.fill(-1); S_H1.fill(-1); S_H2.fill(-1); S_H3.fill(-1);
      S_C0.fill(0); S_C1.fill(0); S_C2.fill(0); S_C3.fill(0);
    }
  }
  return parent;
}

/** Flat open-addressed MIH kernel for 64-bit hashes with maxDist 1 or 2. */
function runOpenAddrMih64(m: number, u0: Uint32Array, u1: Uint32Array, maxDist: 1 | 2): Int32Array {
  const { parent, rank } = initDsu(m);
  let cap = 16;
  while (cap < m * 2) cap <<= 1;
  const mask = cap - 1, tCount = maxDist + 1;
  const heads = Array.from({ length: tCount }, () => new Int32Array(cap).fill(-1));
  const keysArr = Array.from({ length: tCount }, () => new Uint32Array(cap));
  const next = new Int32Array(m * tCount);
  const seen = new Int32Array(m).fill(-1);

  for (let u = 0; u < m; u++) {
    const a0 = u0[u], a1 = u1[u];
    const kList = maxDist === 1
      ? [a0 >>> 0, a1 >>> 0]
      : [a0 & 0x1fffff, ((a0 >>> 21) | (a1 << 11)) & 0x1fffff, a1 >>> 10];
    for (let t = 0; t < tCount; t++) {
      const key = kList[t];
      const th = heads[t], tk = keysArr[t];
      let slot = Math.imul(key ^ 0x9e3779b9, 0x85ebca6b) & mask;
      while (th[slot] !== -1 && tk[slot] !== key) slot = (slot + 1) & mask;
      let j = th[slot];
      while (j !== -1) {
        if (seen[j] !== u) {
          seen[j] = u;
          const d0 = popcount32(a0 ^ u0[j]);
          if (d0 <= maxDist && d0 + popcount32(a1 ^ u1[j]) <= maxDist) dsuUnion(parent, rank, u, j);
        }
        j = next[j * tCount + t];
      }
      tk[slot] = key;
      next[u * tCount + t] = th[slot];
      th[slot] = u;
    }
  }
  return parent;
}

type MihTable =
  | { kind: 'array'; startBit: number; bitLen: number; heads: Int32Array; counts: Int32Array; next: Int32Array }
  | { kind: 'map'; startBit: number; bitLen: number; heads: Map<number, number>; counts: Map<number, number>; next: Int32Array };

export interface ClusterMihOptions { isActive?: () => boolean; onProgress?: (done: number, total: number) => void; useWorker?: boolean; }

/** Exact Pigeonhole Multi-Index Hashing (MIH) + SWAR popcount + DSU clustering. */
export async function clusterByMultiIndexHashing(
  items: MediaItem[], packedWords: Uint32Array, wordsPerHash: number,
  bits: number, threshold: number, options?: ClusterMihOptions
): Promise<SimilarityCluster[]> {
  const n = items.length;
  if (n < 2) { options?.onProgress?.(n, n); return []; }
  const isActive = options?.isActive ?? (() => true);
  const maxDist = maxSimilarDistance(bits, threshold);
  if (maxDist >= bits) { options?.onProgress?.(n, n); return buildClusters([items]); }

  if (!(typeof __GPTB_DISABLE_WASM__ === 'boolean' && __GPTB_DISABLE_WASM__) && isActive()) {
    const wasmFlat = clusterMihIndicesWasm(packedWords, wordsPerHash, bits, maxDist);
    if (wasmFlat !== null) { options?.onProgress?.(n, n); return clustersFromPackedIndices(items, wasmFlat); }
  }

  const { parent, rank } = initDsu(n);

  // Fast 64-bit specialization: lossless exact-hash collapse + typed-array online MIH for maxDist <= 3
  if (wordsPerHash === 2 && bits === 64 && maxDist <= 3) {
    let cap = 16;
    while (cap < n * 2) cap <<= 1;
    const mask = cap - 1;
    const htIdx = new Int32Array(cap).fill(-1);
    const u0 = new Uint32Array(n), u1 = new Uint32Array(n), uRep = new Int32Array(n);
    let m = 0;

    for (let i = 0; i < n; i++) {
      const a0 = packedWords[i * 2], a1 = packedWords[i * 2 + 1];
      let slot = (Math.imul(a0 ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(a1, 0xc2b2ae35)) & mask;
      let ui: number;
      while ((ui = htIdx[slot]) !== -1) {
        if (u0[ui] === a0 && u1[ui] === a1) { dsuUnion(parent, rank, uRep[ui], i); break; }
        slot = (slot + 1) & mask;
      }
      if (ui === -1) { htIdx[slot] = m; u0[m] = a0; u1[m] = a1; uRep[m] = i; m++; }
    }

    if (maxDist > 0 && m >= 2 && isActive()) {
      const u0Slice = u0.subarray(0, m), u1Slice = u1.subarray(0, m);
      const runLocal = (): Int32Array =>
        maxDist === 3 ? runOnline4x16Mih64(m, u0Slice, u1Slice) : runOpenAddrMih64(m, u0Slice, u1Slice, maxDist as 1 | 2);
      const mParent = options?.useWorker && m >= 2048
        ? (await getDefaultWorkerPool().runMih64({ n: m, u0: u0Slice, u1: u1Slice, maxDist }, runLocal)).parent
        : runLocal();
      for (let u = 0; u < m; u++) if (mParent[u] !== u) dsuUnion(parent, rank, uRep[u], uRep[dsuFind(mParent, u)]);
    }

    options?.onProgress?.(n, n);
    return collectDsuClusters(items, parent);
  }

  const lastMask = (bits & 31) === 0 ? 0xffffffff : ((1 << (bits & 31)) - 1) >>> 0;
  const numTables = maxDist + 1;
  const baseLen = Math.floor(bits / numTables);
  let useLinear = n <= 64 || baseLen < 4;
  const tables: MihTable[] = [];

  if (!useLinear) {
    const extra = bits % numTables;
    let cursorBit = 0, expectedChecks = 0;
    for (let t = 0; t < numTables; t++) {
      const bitLen = Math.min(32, baseLen + (t < extra ? 1 : 0));
      const startBit = cursorBit;
      cursorBit += bitLen;
      const next = new Int32Array(n);
      if (bitLen <= 16) {
        const heads = new Int32Array(1 << bitLen).fill(-1);
        const counts = new Int32Array(1 << bitLen);
        for (let i = 0; i < n; i++) {
          const key = extractBitSlice(packedWords, i * wordsPerHash, startBit, bitLen);
          next[i] = heads[key]; heads[key] = i; expectedChecks += counts[key]++;
        }
        tables.push({ kind: 'array', startBit, bitLen, heads, counts, next });
      } else {
        const heads = new Map<number, number>(), counts = new Map<number, number>();
        for (let i = 0; i < n; i++) {
          const key = extractBitSlice(packedWords, i * wordsPerHash, startBit, bitLen);
          next[i] = heads.get(key) ?? -1; heads.set(key, i);
          const prev = counts.get(key) ?? 0; expectedChecks += prev; counts.set(key, prev + 1);
        }
        tables.push({ kind: 'map', startBit, bitLen, heads, counts, next });
      }
    }
    if (expectedChecks / ((n * (n - 1)) / 2) > 0.5) useLinear = true;
  }

  let lastYield = Date.now();
  const maybeYield = async (i: number, mask: number): Promise<boolean> => {
    if ((i & mask) !== 0) return true;
    if (!isActive()) return false;
    options?.onProgress?.(i, n);
    if (Date.now() - lastYield > 16) { await new Promise((r) => setTimeout(r, 0)); lastYield = Date.now(); }
    return true;
  };

  const scanLinear = (i: number, offI: number): void => {
    for (let j = i + 1; j < n; j++) {
      if (dsuFind(parent, i) !== dsuFind(parent, j) && hammingWithinLimit(packedWords, offI, j * wordsPerHash, wordsPerHash, lastMask, maxDist)) {
        dsuUnion(parent, rank, i, j);
      }
    }
  };

  if (useLinear) {
    for (let i = 0; i < n; i++) {
      if (!(await maybeYield(i, 255))) break;
      scanLinear(i, i * wordsPerHash);
    }
  } else {
    const checkedBy = new Int32Array(n).fill(-1);
    for (let i = 0; i < n; i++) {
      if (!(await maybeYield(i, 511))) break;
      const offI = i * wordsPerHash, remaining = n - i - 1;
      if (remaining <= 0) break;

      let estHits = 0;
      for (let t = 0; t < tables.length; t++) {
        const tbl = tables[t];
        const key = extractBitSlice(packedWords, offI, tbl.startBit, tbl.bitLen);
        const cnt = tbl.kind === 'array' ? tbl.counts[key] : (tbl.counts.get(key) ?? 0);
        if (cnt > 1) estHits += cnt - 1;
      }
      if (estHits > remaining * 0.5 && remaining > 64) { scanLinear(i, offI); continue; }

      for (let t = 0; t < tables.length; t++) {
        const tbl = tables[t];
        const key = extractBitSlice(packedWords, offI, tbl.startBit, tbl.bitLen);
        let j = tbl.kind === 'array' ? tbl.heads[key] : (tbl.heads.get(key) ?? -1);
        while (j !== -1) {
          if (j > i && checkedBy[j] !== i) {
            checkedBy[j] = i;
            if (dsuFind(parent, i) !== dsuFind(parent, j) && hammingWithinLimit(packedWords, offI, j * wordsPerHash, wordsPerHash, lastMask, maxDist)) {
              dsuUnion(parent, rank, i, j);
            }
          }
          j = tbl.next[j];
        }
      }
    }
  }

  options?.onProgress?.(n, n);
  return collectDsuClusters(items, parent);
}

/** Finds exact duplicates by dedupKey or (fileName + size + dimensions). */
export function findExactDuplicates(items: MediaItem[]): SimilarityCluster[] {
  if (items.length < 2) return [];
  if (!(typeof __GPTB_DISABLE_WASM__ === 'boolean' && __GPTB_DISABLE_WASM__)) {
    const wasmFlat = clusterExactDuplicateIndicesWasm(items);
    if (wasmFlat !== null) return clustersFromPackedIndices(items, wasmFlat);
  }
  const { parent, rank } = initDsu(items.length);
  const byDedup = new Map<string, number>(), bySig = new Map<string, number>();
  const link = (map: Map<string, number>, key: string, i: number) => {
    const first = map.get(key);
    if (first !== undefined) dsuUnion(parent, rank, first, i);
    else map.set(key, i);
  };
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.dedupKey) link(byDedup, it.dedupKey, i);
    if (typeof it.size === 'number' && Number.isFinite(it.size) && it.size > 0 && it.fileName) {
      link(bySig, `${it.fileName}\0${it.size}\0${it.resWidth ?? ''}\0${it.resHeight ?? ''}`, i);
    }
  }
  return collectDsuClusters(items, parent);
}

function rasterizeToRgba(src: CanvasImageSource, w: number, h: number): { rgba: Uint8ClampedArray; width: number; height: number } | null {
  let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
  if (typeof OffscreenCanvas === 'function') {
    const offCtx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
    if (!offCtx) throw new Error('Failed to acquire OffscreenCanvas 2D context');
    ctx = offCtx;
  } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const domCtx = c.getContext('2d', { willReadFrequently: true });
    if (!domCtx) throw new Error('Failed to acquire HTMLCanvasElement 2D context');
    ctx = domCtx;
  } else return null;
  ctx.drawImage(src, 0, 0, w, h);
  return { rgba: ctx.getImageData(0, 0, w, h).data, width: w, height: h };
}

async function defaultDecodeBlob(blob: Blob, w: number, h: number): Promise<{ rgba: Uint8ClampedArray; width: number; height: number }> {
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob);
    try { const res = rasterizeToRgba(bmp, w, h); if (res) return res; }
    finally { bmp.close?.(); }
  }
  if (typeof document !== 'undefined' && typeof Image === 'function' && typeof URL?.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('Failed to decode thumbnail image')); i.src = url;
      });
      const res = rasterizeToRgba(img, w, h);
      if (res) return res;
    } finally { URL.revokeObjectURL(url); }
  }
  throw new Error('No supported image decoding backend available (createImageBitmap / canvas)');
}

export interface FindSimilarOptions {
  store?: LibraryIndexStore; concurrency?: number; isActive?: () => boolean; useWorker?: boolean;
  onProgress?: (e: ProgressEvent) => void; onLog?: (level: LogLevel, msg: string) => void;
  fetchImpl?: typeof fetch;
  decodeImageToRgba?: (blob: Blob, w: number, h: number) => Promise<{ rgba: Uint8ClampedArray; width: number; height: number }>;
}

export async function findSimilarItems(
  items: MediaItem[], filter: Filter, options?: FindSimilarOptions
): Promise<{ clusters: SimilarityCluster[]; flattened: MediaItem[] }> {
  const startTime = Date.now();
  const isActive = options?.isActive ?? (() => true);
  const emitProgress = (current: number, total: number, message: string): void => {
    if (!options?.onProgress) return;
    const elapsedMs = Math.max(0, Date.now() - startTime);
    options.onProgress({ phase: 'similarity', current, total, message, elapsedMs, itemsPerSec: elapsedMs > 0 ? Math.round((current * 1000) / elapsedMs) : undefined });
  };

  if (items.length < 2) return { clusters: [], flattened: [] };
  if (filter.exactDuplicates === true) {
    const clusters = findExactDuplicates(items);
    emitProgress(items.length, items.length, `Found ${clusters.length} exact duplicate clusters`);
    return { clusters, flattened: clusters.flatMap((c) => c.all) };
  }

  const { similarityThreshold, imageHeight } = parseSimilaritySettings(filter);
  const hashSize = calculateHashSize(imageHeight);
  const bits = hashSize * hashSize, wph = Math.ceil(bits / 32), expectedHexLen = wph * 8;
  const cachedHashes = options?.store ? await options.store.getHashBatch(items.map((i) => i.dedupKey).filter(Boolean)) : new Map<string, string>();

  const hashHexByIndex = new Array<string | undefined>(items.length);
  const uncached: number[] = [];
  let cachedHits = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const inline = typeof item.dHashHex === 'string' && item.dHashHex.length === expectedHexLen ? item.dHashHex : undefined;
    const stored = item.dedupKey ? cachedHashes.get(item.dedupKey) : undefined;
    const resolved = inline ?? (stored?.length === expectedHexLen ? stored : undefined);
    if (resolved) { hashHexByIndex[i] = resolved; cachedHits++; }
    else if (item.thumb) uncached.push(i);
    else options?.onLog?.('debug', `Skipping similarity hash for ${item.mediaKey}: missing thumb URL`);
  }

  options?.onLog?.('info', `Similarity scan: ${cachedHits} cached hashes, ${uncached.length} to fetch (${hashSize}x${hashSize} dHash)`);

  if (uncached.length > 0 && isActive()) {
    const fetchFn = options?.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') throw new Error('Global fetch is unavailable for thumbnail similarity hashing');
    const decodeFn = options?.decodeImageToRgba ?? defaultDecodeBlob;
    let processed = cachedHits;
    const pendingPersist: Array<{ dedupKey: string; hashHex: string }> = [];
    const seenDedup = new Set<string>();
    const flush = async () => { if (options?.store && pendingPersist.length > 0) await options.store.putHashBatch(pendingPersist.splice(0)); };

    await runPool(uncached, options?.concurrency ?? 32, async (itemIdx) => {
      const item = items[itemIdx];
      try {
        const res = await fetchFn(`${item.thumb}=w${hashSize + 1}-h${hashSize}-no`, { credentials: 'include' });
        if (!res.ok) {
          options?.onLog?.('warn', `Thumbnail fetch HTTP ${res.status} for ${item.mediaKey}; skipping`);
        } else {
          const { rgba, width, height } = await decodeFn(await res.blob(), hashSize + 1, hashSize);
          const hex = wordsToHex(computeDHashFromPixels(rgba, width, height, hashSize));
          hashHexByIndex[itemIdx] = hex;
          if (options?.store && item.dedupKey && !seenDedup.has(item.dedupKey)) {
            seenDedup.add(item.dedupKey);
            pendingPersist.push({ dedupKey: item.dedupKey, hashHex: hex });
            if (pendingPersist.length >= HASH_PERSIST_FLUSH_SIZE) await flush();
          }
        }
      } catch (err) {
        options?.onLog?.('warn', `Failed hashing ${item.mediaKey}: ${errorMessage(err)}`);
      }
      processed++;
      if ((processed & 15) === 0 || processed === items.length) emitProgress(processed, items.length, `Hashed ${processed}/${items.length} thumbnails`);
    }, isActive);
    await flush();
  }

  const hashedItems: MediaItem[] = [], hashedHexes: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const hex = hashHexByIndex[i];
    if (hex !== undefined) {
      hashedItems.push(items[i].dHashHex === hex ? items[i] : { ...items[i], dHashHex: hex });
      hashedHexes.push(hex);
    }
  }
  if (hashedItems.length < 2 || !isActive()) return { clusters: [], flattened: [] };

  const packed = new Uint32Array(hashedItems.length * wph);
  for (let i = 0; i < hashedHexes.length; i++) packed.set(hexToWords(hashedHexes[i], wph), i * wph);

  const clusters = await clusterByMultiIndexHashing(hashedItems, packed, wph, bits, similarityThreshold, {
    isActive,
    useWorker: options?.useWorker,
    onProgress: (done, total) => emitProgress(done, total, `Clustering ${done}/${total} hashed items`),
  });
  return { clusters, flattened: clusters.flatMap((c) => c.all) };
}
