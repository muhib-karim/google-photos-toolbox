import type { MediaItem } from '../types';

const DAYS_PER_MONTH = 30.4375;
const MAX_VALID_DATE_MS = 8.64e15;
const UTF8_ENCODER = new TextEncoder();

/**
 * Contract matching the `wasm-pack` exports of `rust/gptb-wasm`.
 * Designed to stay 100% CSP / Trusted-Types safe (zero `eval`, zero `new Function`,
 * zero Node built-ins) so browser bundles remain lightweight and CWS/AMO compliant.
 */
export interface GptbWasmBackend {
  cluster_mih_u32(
    packedWords: Uint32Array,
    wordsPerHash: number,
    bits: number,
    maxDist: number
  ): Int32Array;
  hash_canonical_keys(bytes: Uint8Array, offs: Uint32Array): Uint32Array;
  cluster_exact_duplicates_flat(
    dedupBytes: Uint8Array,
    dedupOffs: Uint32Array,
    nameBytes: Uint8Array,
    nameOffs: Uint32Array,
    sizes: Float64Array,
    widths: Int32Array,
    heights: Int32Array
  ): Int32Array;
  normalize_and_bucket_geo(rawCoords: Float64Array, cellSizeDeg: number): Float64Array;
  spatial_bucket_counts(rawCoords: Float64Array, cellSizeDeg: number): Int32Array;
  filter_geo_bbox(
    rawCoords: Float64Array,
    south: number,
    west: number,
    north: number,
    east: number
  ): Uint32Array;
  reconcile_takeout_fuzzy(
    cloudNameBytes: Uint8Array,
    cloudNameOffs: Uint32Array,
    cloudTsMs: Float64Array,
    cloudCreationMs: Float64Array,
    entryNameBytes: Uint8Array,
    entryNameOffs: Uint32Array,
    entryTsMs: Float64Array,
    prematchedIdx: Int32Array
  ): Int32Array;
  forecast_quota_burn_flat(
    timestampsMs: Float64Array,
    consumingBytes: Float64Array,
    flags: Uint8Array,
    monthBoundsMs: Float64Array,
    totalAvailable: number,
    totalUsedOverride: number
  ): Float64Array;
}

export interface SpatialBucketEntry {
  cellLat: number;
  cellLng: number;
  count: number;
}

export interface SpatialBucketHistogram {
  validCount: number;
  buckets: SpatialBucketEntry[];
}

export interface PackedUtf8Buffer {
  bytes: Uint8Array;
  offs: Uint32Array;
}

let activeBackend: GptbWasmBackend | null = null;

/**
 * Registers (or clears with `null`) an instantiated `gptb-wasm` module.
 * When `null`, all accelerated operations transparently run the 100%-parity pure-TS fallback.
 */
export function registerWasmBackend(backend: GptbWasmBackend | null): void {
  activeBackend = backend;
}

export function getWasmBackend(): GptbWasmBackend | null {
  return activeBackend;
}

export function isWasmAccelActive(): boolean {
  return activeBackend !== null;
}

export function getAccelBackendName(): 'rust-wasm' | 'pure-ts' {
  return activeBackend !== null ? 'rust-wasm' : 'pure-ts';
}

/**
 * Packs an array of strings into a contiguous UTF-8 `Uint8Array` + `(n + 1)` offset table
 * using a fast ASCII direct-write loop and zero-copy `TextEncoder.encodeInto` for non-ASCII.
 */
export function packUtf8Strings(strings: readonly string[]): PackedUtf8Buffer {
  const n = strings.length;
  const offs = new Uint32Array(n + 1);
  if (n === 0) {
    return { bytes: new Uint8Array(0), offs };
  }

  let totalChars = 0;
  for (let i = 0; i < n; i++) {
    totalChars += strings[i].length;
  }

  let buf = new Uint8Array(Math.max(64, totalChars + 32));
  let pos = 0;

  const ensureCapacity = (needed: number): void => {
    if (pos + needed <= buf.length) return;
    let nextLen = buf.length * 2;
    while (nextLen < pos + needed) {
      nextLen *= 2;
    }
    const grown = new Uint8Array(nextLen);
    grown.set(buf.subarray(0, pos), 0);
    buf = grown;
  };

  for (let i = 0; i < n; i++) {
    offs[i] = pos;
    const s = strings[i];
    const len = s.length;
    if (len === 0) continue;

    ensureCapacity(len * 3);
    let asciiOk = true;
    const startPos = pos;
    for (let j = 0; j < len; j++) {
      const code = s.charCodeAt(j);
      if (code >= 0x80) {
        asciiOk = false;
        pos = startPos + j;
        const encoded = UTF8_ENCODER.encodeInto(s.slice(j), buf.subarray(pos));
        pos += encoded.written;
        break;
      }
      buf[pos++] = code;
    }
    if (asciiOk) {
      // pos already advanced by len
    }
  }
  offs[n] = pos;

  return { bytes: buf.subarray(0, pos), offs };
}

/**
 * Unpacks Rust/WASM flat cluster output `[len, i0, i1, ...]` into index groups.
 */
export function unpackPackedClusters(flat: Int32Array): number[][] {
  const groups: number[][] = [];
  let pos = 0;
  while (pos < flat.length) {
    const sz = flat[pos++];
    if (sz < 2 || pos + sz > flat.length) break;
    const group = new Array<number>(sz);
    for (let k = 0; k < sz; k++) {
      group[k] = flat[pos + k];
    }
    groups.push(group);
    pos += sz;
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Kernel 1A & 1B: MIH & Exact Duplicate Clustering + Canonical 64-bit Hashing
// ---------------------------------------------------------------------------

/**
 * Runs exact Pigeonhole MIH clustering in Rust/WASM if loaded, returning packed
 * `[len, idx0, idx1, ...]`, or `null` when running in pure-TS mode.
 */
export function clusterMihIndicesWasm(
  packedWords: Uint32Array,
  wordsPerHash: number,
  bits: number,
  maxDist: number
): Int32Array | null {
  if (!activeBackend) return null;
  return activeBackend.cluster_mih_u32(packedWords, wordsPerHash, bits, maxDist);
}

/**
 * Runs exact duplicate clustering in Rust/WASM if loaded, returning packed
 * `[len, idx0, idx1, ...]`, or `null` when running in pure-TS mode.
 */
export function clusterExactDuplicateIndicesWasm(items: readonly MediaItem[]): Int32Array | null {
  if (!activeBackend) return null;
  const n = items.length;
  if (n < 2) return new Int32Array(0);

  const dedups = new Array<string>(n);
  const names = new Array<string>(n);
  const sizes = new Float64Array(n);
  const widths = new Int32Array(n);
  const heights = new Int32Array(n);

  for (let i = 0; i < n; i++) {
    const item = items[i];
    dedups[i] = typeof item.dedupKey === 'string' ? item.dedupKey : '';
    names[i] = typeof item.fileName === 'string' ? item.fileName : '';
    sizes[i] = typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : 0;
    widths[i] =
      typeof item.resWidth === 'number' && Number.isFinite(item.resWidth)
        ? item.resWidth | 0
        : -1;
    heights[i] =
      typeof item.resHeight === 'number' && Number.isFinite(item.resHeight)
        ? item.resHeight | 0
        : -1;
  }

  const packedDedup = packUtf8Strings(dedups);
  const packedNames = packUtf8Strings(names);
  return activeBackend.cluster_exact_duplicates_flat(
    packedDedup.bytes,
    packedDedup.offs,
    packedNames.bytes,
    packedNames.offs,
    sizes,
    widths,
    heights
  );
}

const FNV_OFFSET_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x00000100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const FMIX_C1 = 0xff51afd7ed558ccdn;
const FMIX_C2 = 0xc4ceb9fe1a85ec53n;

/**
 * Computes deterministic 64-bit canonical FNV-1a + Murmur3-fmix64 hashes
 * (2 `u32` words `[lo, hi]` per key) with 100% parity between Rust/WASM and pure TS.
 */
export function hashCanonicalKeysBatch(keys: readonly string[]): Uint32Array {
  const n = keys.length;
  if (n === 0) return new Uint32Array(0);
  const packed = packUtf8Strings(keys);

  if (activeBackend) {
    return activeBackend.hash_canonical_keys(packed.bytes, packed.offs);
  }

  const out = new Uint32Array(n * 2);
  const { bytes, offs } = packed;
  for (let i = 0; i < n; i++) {
    const s = offs[i];
    const e = offs[i + 1];
    let h = FNV_OFFSET_64;
    for (let p = s; p < e; p++) {
      h ^= BigInt(bytes[p]);
      h = (h * FNV_PRIME_64) & MASK_64;
    }
    h ^= h >> 33n;
    h = (h * FMIX_C1) & MASK_64;
    h ^= h >> 33n;
    h = (h * FMIX_C2) & MASK_64;
    h ^= h >> 33n;
    out[i * 2] = Number(h & 0xffffffffn) >>> 0;
    out[i * 2 + 1] = Number((h >> 32n) & 0xffffffffn) >>> 0;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Kernel 2: E7 GPS Pairwise Normalization & Spatial Bucketing
// ---------------------------------------------------------------------------

/**
 * Normalizes a flat `[rawLat0, rawLng0, ...]` array of E7 or decimal WGS84 coordinates
 * and computes spatial grid cell indices `(floor(lat / cellSize), floor(lng / cellSize))`.
 * Returns `4 * n` floats `[lat, lng, cellLat, cellLng]` (`NaN` for invalid/Null Island).
 */
export function normalizeAndBucketGeoBatch(
  rawCoords: Float64Array,
  cellSizeDeg = 0.1
): Float64Array {
  if (activeBackend) {
    return activeBackend.normalize_and_bucket_geo(rawCoords, cellSizeDeg);
  }

  const n = Math.floor(rawCoords.length / 2);
  const cell = Number.isFinite(cellSizeDeg) && cellSizeDeg > 0 ? cellSizeDeg : 0.1;
  const out = new Float64Array(n * 4);
  out.fill(Number.NaN);

  for (let i = 0; i < n; i++) {
    const rawLat = rawCoords[i * 2];
    const rawLng = rawCoords[i * 2 + 1];
    if (!Number.isFinite(rawLat) || !Number.isFinite(rawLng)) continue;
    const isE7 =
      Number.isInteger(rawLat) &&
      Number.isInteger(rawLng) &&
      (Math.abs(rawLat) > 1_000 || Math.abs(rawLng) > 1_000);
    const lat = isE7 ? rawLat / 1e7 : rawLat;
    const lng = isE7 ? rawLng / 1e7 : rawLng;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    if (lat === 0 && lng === 0) continue;

    const base = i * 4;
    out[base] = lat;
    out[base + 1] = lng;
    out[base + 2] = Math.floor(lat / cell);
    out[base + 3] = Math.floor(lng / cell);
  }

  return out;
}

/**
 * Computes a spatial grid histogram sorted by count descending (tie-break by cellLat, cellLng).
 */
export function computeSpatialBucketHistogram(
  rawCoords: Float64Array,
  cellSizeDeg = 0.1
): SpatialBucketHistogram {
  if (activeBackend) {
    const flat = activeBackend.spatial_bucket_counts(rawCoords, cellSizeDeg);
    const validCount = flat.length > 0 ? flat[0] : 0;
    const uniqueCount = flat.length > 1 ? flat[1] : 0;
    const buckets = new Array<SpatialBucketEntry>(uniqueCount);
    for (let i = 0; i < uniqueCount; i++) {
      const base = 2 + i * 3;
      buckets[i] = {
        cellLat: flat[base],
        cellLng: flat[base + 1],
        count: flat[base + 2],
      };
    }
    return { validCount, buckets };
  }

  const n = Math.floor(rawCoords.length / 2);
  const cell = Number.isFinite(cellSizeDeg) && cellSizeDeg > 0 ? cellSizeDeg : 0.1;
  const counts = new Map<number, number>();
  const BIAS = 0x1000000;
  const STRIDE = 0x2000000;
  let validCount = 0;

  for (let i = 0; i < n; i++) {
    const rawLat = rawCoords[i * 2];
    const rawLng = rawCoords[i * 2 + 1];
    if (!Number.isFinite(rawLat) || !Number.isFinite(rawLng)) continue;
    const isE7 =
      Number.isInteger(rawLat) &&
      Number.isInteger(rawLng) &&
      (Math.abs(rawLat) > 1_000 || Math.abs(rawLng) > 1_000);
    const lat = isE7 ? rawLat / 1e7 : rawLat;
    const lng = isE7 ? rawLng / 1e7 : rawLng;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    if (lat === 0 && lng === 0) continue;

    validCount++;
    const cellLat = Math.floor(lat / cell) | 0;
    const cellLng = Math.floor(lng / cell) | 0;
    const key = (cellLat + BIAS) * STRIDE + (cellLng + BIAS);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const buckets: SpatialBucketEntry[] = new Array(counts.size);
  let idx = 0;
  for (const [key, count] of counts.entries()) {
    const rawLng = key % STRIDE;
    const cellLng = rawLng - BIAS;
    const cellLat = Math.floor(key / STRIDE) - BIAS;
    buckets[idx++] = { cellLat, cellLng, count };
  }
  buckets.sort(
    (a, b) => b.count - a.count || a.cellLat - b.cellLat || a.cellLng - b.cellLng
  );
  return { validCount, buckets };
}

/**
 * Filters raw E7/decimal GPS coordinate pairs against a bounding box (supports antimeridian).
 */
export function filterGeoBoundingBoxBatch(
  rawCoords: Float64Array,
  south: number,
  west: number,
  north: number,
  east: number
): Uint32Array {
  if (activeBackend) {
    return activeBackend.filter_geo_bbox(rawCoords, south, west, north, east);
  }

  const n = Math.floor(rawCoords.length / 2);
  const crossesAntimeridian = west > east;
  const hits: number[] = [];

  for (let i = 0; i < n; i++) {
    const rawLat = rawCoords[i * 2];
    const rawLng = rawCoords[i * 2 + 1];
    if (!Number.isFinite(rawLat) || !Number.isFinite(rawLng)) continue;
    const isE7 =
      Number.isInteger(rawLat) &&
      Number.isInteger(rawLng) &&
      (Math.abs(rawLat) > 1_000 || Math.abs(rawLng) > 1_000);
    const lat = isE7 ? rawLat / 1e7 : rawLat;
    const lng = isE7 ? rawLng / 1e7 : rawLng;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    if (lat === 0 && lng === 0) continue;

    if (lat < south || lat > north) continue;
    if (crossesAntimeridian) {
      if (lng < west && lng > east) continue;
    } else if (lng < west || lng > east) {
      continue;
    }
    hits.push(i);
  }

  return Uint32Array.from(hits);
}

// ---------------------------------------------------------------------------
// Kernel 3: Takeout Fuzzy Filename & Timestamp Reconciliation
// ---------------------------------------------------------------------------

/**
 * Calls the Rust/WASM batch Takeout fuzzy filename & timestamp matcher when active,
 * or returns `null` so `reconcileTakeoutAgainstCloud` executes its pure-TS fallback.
 */
export function reconcileTakeoutFilenameWasm(
  cloudNames: readonly string[],
  cloudTsMs: Float64Array,
  cloudCreationMs: Float64Array,
  entryNames: readonly string[],
  entryTsMs: Float64Array,
  prematchedIdx: Int32Array
): Int32Array | null {
  if (!activeBackend) return null;
  const packedCloud = packUtf8Strings(cloudNames);
  const packedEntries = packUtf8Strings(entryNames);
  return activeBackend.reconcile_takeout_fuzzy(
    packedCloud.bytes,
    packedCloud.offs,
    cloudTsMs,
    cloudCreationMs,
    packedEntries.bytes,
    packedEntries.offs,
    entryTsMs,
    prematchedIdx
  );
}

// ---------------------------------------------------------------------------
// Kernel 4: Quota Burn-Rate Forecasting & Monthly UTC Bucketing (100k+)
// ---------------------------------------------------------------------------

function findMonthBucketPureTs(monthBoundsMs: Float64Array, m: number, ts: number): number {
  if (ts < monthBoundsMs[0] || ts >= monthBoundsMs[m]) return -1;
  let lo = 0;
  let hi = m;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (monthBoundsMs[mid] <= ts) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Computes monthly UTC burn-rate buckets, 6-month trend, runway days, and health
 * counters from flat columnar arrays — executing in Rust/WASM when loaded or 100%
 * bit-for-bit identical pure TS fallback otherwise.
 */
export function computeQuotaBurnFlat(
  timestampsMs: Float64Array,
  consumingBytes: Float64Array,
  flags: Uint8Array,
  monthBoundsMs: Float64Array,
  totalAvailable: number,
  totalUsedOverride: number
): Float64Array {
  if (activeBackend) {
    return activeBackend.forecast_quota_burn_flat(
      timestampsMs,
      consumingBytes,
      flags,
      monthBoundsMs,
      totalAvailable,
      totalUsedOverride
    );
  }

  const n = timestampsMs.length;
  const m = Math.max(0, monthBoundsMs.length - 1);
  if (consumingBytes.length !== n || flags.length !== n || m === 0) {
    return new Float64Array(0);
  }

  const bucketBytes = new Float64Array(m);
  const bucketCount = new Float64Array(m);
  const bucketVideo = new Float64Array(m);
  const bucketPhoto = new Float64Array(m);

  let totalConsumingBytes = 0;
  let minConsumingTs = Number.NaN;
  let maxConsumingTs = Number.NaN;
  let withGpsCount = 0;
  let partialUploadCount = 0;
  let nonOwnedConsumingBytes = 0;

  const winStart = monthBoundsMs[0];
  const winEnd = monthBoundsMs[m];

  for (let i = 0; i < n; i++) {
    const fl = flags[i];
    if ((fl & 8) !== 0) withGpsCount++;
    if ((fl & 4) !== 0) partialUploadCount++;

    const bytes = consumingBytes[i];
    if (!Number.isFinite(bytes) || bytes <= 0) continue;

    totalConsumingBytes += bytes;
    if ((fl & 2) !== 0) nonOwnedConsumingBytes += bytes;

    const ts = timestampsMs[i];
    if (Number.isFinite(ts) && ts > 0 && ts <= MAX_VALID_DATE_MS) {
      if (Number.isNaN(minConsumingTs) || ts < minConsumingTs) minConsumingTs = ts;
      if (Number.isNaN(maxConsumingTs) || ts > maxConsumingTs) maxConsumingTs = ts;

      if (ts >= winStart && ts < winEnd) {
        const b = findMonthBucketPureTs(monthBoundsMs, m, ts);
        if (b >= 0) {
          bucketBytes[b] += bytes;
          bucketCount[b] += 1;
          if ((fl & 1) !== 0) {
            bucketVideo[b] += bytes;
          } else {
            bucketPhoto[b] += bytes;
          }
        }
      }
    }
  }

  const recentStart = Math.max(0, m - 6);
  const recentLen = m - recentStart;
  const split = Math.max(0, recentLen - 3);
  const priorLen = split;
  const recent3Len = recentLen - split;

  let prior3Total = 0;
  for (let i = recentStart; i < recentStart + priorLen; i++) {
    prior3Total += bucketBytes[i];
  }
  let recent3Total = 0;
  for (let i = recentStart + priorLen; i < m; i++) {
    recent3Total += bucketBytes[i];
  }

  let activeCount = 0;
  let activeSum = 0;
  for (let i = recentStart; i < m; i++) {
    if (bucketBytes[i] > 0) {
      activeCount++;
      activeSum += bucketBytes[i];
    }
  }

  const recent3Avg = recent3Len > 0 ? recent3Total / recent3Len : 0;
  const prior3Avg = priorLen > 0 ? prior3Total / priorLen : 0;

  let monthlyBurnBytes = 0;
  if (activeCount === 0) {
    monthlyBurnBytes = 0;
  } else if (recent3Total > 0 && prior3Total > 0) {
    monthlyBurnBytes = Math.round(recent3Avg * 0.6 + prior3Avg * 0.4);
  } else {
    monthlyBurnBytes = Math.round(activeSum / activeCount);
  }

  let trendCode = 0;
  if (activeCount < 2) {
    trendCode = 0;
  } else if (prior3Avg === 0) {
    trendCode = recent3Avg > 0 ? 2 : 1;
  } else {
    const scaledRecent = recent3Total * priorLen * 100;
    const scaledPrior = prior3Total * recent3Len;
    if (scaledRecent > scaledPrior * 115) {
      trendCode = 2;
    } else if (scaledRecent < scaledPrior * 85) {
      trendCode = 3;
    } else {
      trendCode = 1;
    }
  }

  const avail = Number.isFinite(totalAvailable) && totalAvailable > 0 ? totalAvailable : 0;
  const used =
    Number.isFinite(totalUsedOverride) && totalUsedOverride >= 0
      ? totalUsedOverride
      : totalConsumingBytes;
  const remaining = Math.max(0, avail - used);
  const usedPercent = avail > 0 ? Math.min(100, Math.max(0, (used / avail) * 100)) : 0;

  let statusCode = 0;
  let daysUntilFull = -1;
  if (avail <= 0) {
    statusCode = 0;
    daysUntilFull = -1;
  } else if (remaining <= 0) {
    statusCode = 1;
    daysUntilFull = 0;
  } else if (monthlyBurnBytes <= 0) {
    statusCode = 2;
    daysUntilFull = -1;
  } else {
    daysUntilFull = Math.max(1, Math.round((remaining / monthlyBurnBytes) * DAYS_PER_MONTH));
    statusCode =
      daysUntilFull <= 90 || usedPercent >= 90
        ? 4
        : daysUntilFull <= 270 || usedPercent >= 75
          ? 3
          : 2;
  }

  const out = new Float64Array(14 + m * 4);
  out[0] = totalConsumingBytes;
  out[1] = minConsumingTs;
  out[2] = maxConsumingTs;
  out[3] = withGpsCount;
  out[4] = partialUploadCount;
  out[5] = nonOwnedConsumingBytes;
  out[6] = monthlyBurnBytes;
  out[7] = trendCode;
  out[8] = statusCode;
  out[9] = daysUntilFull;
  out[10] = used;
  out[11] = remaining;
  out[12] = usedPercent;
  out[13] = m;

  for (let b = 0; b < m; b++) {
    const base = 14 + b * 4;
    out[base] = bucketBytes[b];
    out[base + 1] = bucketCount[b];
    out[base + 2] = bucketVideo[b];
    out[base + 3] = bucketPhoto[b];
  }

  return out;
}
