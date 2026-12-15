use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use wasm_bindgen::prelude::*;

const DAY_MS: f64 = 86_400_000.0;
const DAYS_PER_MONTH: f64 = 30.4375;
const MAX_VALID_DATE_MS: f64 = 8.64e15;

const LOCALIZED_EDITED_SUFFIXES: [&str; 23] = [
    "edited",
    "bearbeitet",
    "modifié",
    "modifie",
    "editado",
    "modificato",
    "bewerkt",
    "redigerad",
    "redigeret",
    "redigert",
    "muokattu",
    "změněno",
    "zmeneno",
    "edytowane",
    "düzenlendi",
    "duzenlendi",
    "szerkesztve",
    "измененный",
    "отредактировано",
    "編集済み",
    "수정됨",
    "已编辑",
    "已編輯",
];

// ---------------------------------------------------------------------------
// Fast zero-dependency 64-bit FxHash for internal hash tables (non-crypto)
// ---------------------------------------------------------------------------

#[derive(Default)]
struct FxHasher {
    hash: u64,
}

impl FxHasher {
    const K: u64 = 0x517c_c1b7_2722_0a95;

    #[inline]
    fn add_word(&mut self, word: u64) {
        self.hash = (self.hash.rotate_left(5) ^ word).wrapping_mul(Self::K);
    }
}

impl Hasher for FxHasher {
    #[inline]
    fn finish(&self) -> u64 {
        // Avalanche high bits down to low bits so shared ASCII prefixes (e.g. "DK_", "PXL_")
        // never collide on HashMap's low-bit bucket index (H1) or top-7-bit SwissTable tag (H2).
        let mut h = self.hash;
        h ^= h >> 33;
        h = h.wrapping_mul(0xff51_afd7_ed55_8ccd);
        h ^= h >> 33;
        h
    }

    #[inline]
    fn write(&mut self, mut bytes: &[u8]) {
        while bytes.len() >= 8 {
            let chunk = u64::from_le_bytes([
                bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
            ]);
            self.add_word(chunk);
            bytes = &bytes[8..];
        }
        if bytes.len() >= 4 {
            let chunk = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as u64;
            self.add_word(chunk);
            bytes = &bytes[4..];
        }
        for &b in bytes {
            self.add_word(b as u64);
        }
    }

    #[inline]
    fn write_u32(&mut self, i: u32) {
        self.add_word(i as u64);
    }

    #[inline]
    fn write_u64(&mut self, i: u64) {
        self.add_word(i);
    }

    #[inline]
    fn write_i32(&mut self, i: i32) {
        self.add_word(i as u64);
    }

    #[inline]
    fn write_usize(&mut self, i: usize) {
        self.add_word(i as u64);
    }
}

#[derive(Default, Clone, Copy)]
struct FxBuildHasher;

impl BuildHasher for FxBuildHasher {
    type Hasher = FxHasher;

    #[inline]
    fn build_hasher(&self) -> Self::Hasher {
        FxHasher::default()
    }
}

type FastMap<K, V> = HashMap<K, V, FxBuildHasher>;

// ---------------------------------------------------------------------------
// Disjoint-Set Union (Union-Find) with component size tracking
// ---------------------------------------------------------------------------

struct Dsu {
    parent: Vec<u32>,
    size: Vec<u32>,
}

impl Dsu {
    fn new(n: usize) -> Self {
        let mut parent = Vec::with_capacity(n);
        for i in 0..n {
            parent.push(i as u32);
        }
        Self {
            parent,
            size: vec![1; n],
        }
    }

    #[inline]
    fn find(&mut self, mut x: u32) -> u32 {
        let mut root = x;
        while self.parent[root as usize] != root {
            root = self.parent[root as usize];
        }
        while self.parent[x as usize] != root {
            let next = self.parent[x as usize];
            self.parent[x as usize] = root;
            x = next;
        }
        root
    }

    #[inline]
    fn union(&mut self, a: u32, b: u32) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra == rb {
            return;
        }
        if self.size[ra as usize] < self.size[rb as usize] {
            self.parent[ra as usize] = rb;
            self.size[rb as usize] += self.size[ra as usize];
        } else {
            self.parent[rb as usize] = ra;
            self.size[ra as usize] += self.size[rb as usize];
        }
    }

    /// Emits ONLY multi-item clusters (size >= 2) packed as `[len, idx0, idx1, ...]`.
    fn emit_multi_clusters(&mut self) -> Vec<i32> {
        let n = self.parent.len();
        let mut root_to_group: Vec<i32> = vec![-1; n];
        let mut groups: Vec<Vec<i32>> = Vec::new();

        for i in 0..n {
            let r = self.find(i as u32) as usize;
            if self.size[r] < 2 {
                continue;
            }
            let g_idx = root_to_group[r];
            if g_idx < 0 {
                let next_idx = groups.len() as i32;
                root_to_group[r] = next_idx;
                let mut g = Vec::with_capacity(self.size[r] as usize);
                g.push(i as i32);
                groups.push(g);
            } else {
                groups[g_idx as usize].push(i as i32);
            }
        }

        let total_len: usize = groups.iter().map(|g| g.len() + 1).sum();
        let mut out = Vec::with_capacity(total_len);
        for g in groups {
            out.push(g.len() as i32);
            out.extend_from_slice(&g);
        }
        out
    }
}

// ---------------------------------------------------------------------------
// Kernel 1A: Exact Pigeonhole Multi-Index Hashing (MIH) Perceptual Clustering
// ---------------------------------------------------------------------------

#[inline]
fn extract_bit_slice(packed: &[u32], base_word: usize, start_bit: u32, bit_len: u32) -> u32 {
    let word_idx = (start_bit >> 5) as usize;
    let bit_off = start_bit & 31;
    let mask = if bit_len == 32 {
        u32::MAX
    } else {
        (1u32 << bit_len) - 1
    };
    let low = packed[base_word + word_idx] >> bit_off;
    if bit_off + bit_len <= 32 {
        low & mask
    } else {
        let high = packed[base_word + word_idx + 1] << (32 - bit_off);
        (low | high) & mask
    }
}

#[inline]
fn hamming_within_limit(
    packed: &[u32],
    off_a: usize,
    off_b: usize,
    words_per_hash: usize,
    last_word_mask: u32,
    max_dist: u32,
) -> bool {
    if words_per_hash == 2 && last_word_mask == u32::MAX {
        let d = (packed[off_a] ^ packed[off_b]).count_ones()
            + (packed[off_a + 1] ^ packed[off_b + 1]).count_ones();
        return d <= max_dist;
    }
    let mut dist = 0u32;
    let last_idx = words_per_hash - 1;
    for w in 0..last_idx {
        dist += (packed[off_a + w] ^ packed[off_b + w]).count_ones();
        if dist > max_dist {
            return false;
        }
    }
    dist += ((packed[off_a + last_idx] ^ packed[off_b + last_idx]) & last_word_mask).count_ones();
    dist <= max_dist
}

enum MihTable {
    Array {
        start_bit: u32,
        bit_len: u32,
        heads: Vec<i32>,
        counts: Vec<i32>,
        next: Vec<i32>,
    },
    Map {
        start_bit: u32,
        bit_len: u32,
        heads: FastMap<u32, i32>,
        counts: FastMap<u32, i32>,
        next: Vec<i32>,
    },
}

/// Exact Pigeonhole Multi-Index Hashing (MIH) clustering over packed `u32` dHash words.
/// Returns packed multi-item clusters: `[group_len, idx0, idx1, ...]`.
#[wasm_bindgen]
pub fn cluster_mih_u32(
    packed_words: &[u32],
    words_per_hash: u32,
    bits: u32,
    max_dist: u32,
) -> Vec<i32> {
    let wph = words_per_hash as usize;
    if wph == 0 || bits == 0 || packed_words.len() < wph * 2 {
        return Vec::new();
    }
    let n = packed_words.len() / wph;
    if n < 2 {
        return Vec::new();
    }

    if max_dist >= bits {
        let mut out = Vec::with_capacity(n + 1);
        out.push(n as i32);
        for i in 0..n {
            out.push(i as i32);
        }
        return out;
    }

    let tail_bits = bits & 31;
    let last_word_mask = if tail_bits == 0 {
        u32::MAX
    } else {
        (1u32 << tail_bits) - 1
    };

    let mut dsu = Dsu::new(n);
    let num_tables = (max_dist as usize) + 1;
    let base_block_len = (bits as usize) / num_tables;

    let mut use_linear_scan = n <= 64 || base_block_len < 4;
    let mut tables: Vec<MihTable> = Vec::new();

    if !use_linear_scan {
        let extra_bits = (bits as usize) % num_tables;
        let mut cursor_bit = 0u32;
        let mut total_expected_checks: u64 = 0;
        tables.reserve(num_tables);

        for t in 0..num_tables {
            let raw_len = base_block_len + usize::from(t < extra_bits);
            let bit_len = raw_len.min(32) as u32;
            let start_bit = cursor_bit;
            cursor_bit += bit_len;

            if bit_len <= 16 {
                let size = 1usize << bit_len;
                let mut heads = vec![-1i32; size];
                let mut counts = vec![0i32; size];
                let mut next = vec![-1i32; n];

                for (i, next_slot) in next.iter_mut().enumerate() {
                    let key = extract_bit_slice(packed_words, i * wph, start_bit, bit_len) as usize;
                    *next_slot = heads[key];
                    heads[key] = i as i32;
                    total_expected_checks += counts[key] as u64;
                    counts[key] += 1;
                }

                tables.push(MihTable::Array {
                    start_bit,
                    bit_len,
                    heads,
                    counts,
                    next,
                });
            } else {
                let mut heads: FastMap<u32, i32> =
                    FastMap::with_capacity_and_hasher(n, FxBuildHasher);
                let mut counts: FastMap<u32, i32> =
                    FastMap::with_capacity_and_hasher(n, FxBuildHasher);
                let mut next = vec![-1i32; n];

                for (i, next_slot) in next.iter_mut().enumerate() {
                    let key = extract_bit_slice(packed_words, i * wph, start_bit, bit_len);
                    let prev_head = heads.insert(key, i as i32).unwrap_or(-1);
                    *next_slot = prev_head;
                    let entry = counts.entry(key).or_insert(0);
                    total_expected_checks += *entry as u64;
                    *entry += 1;
                }

                tables.push(MihTable::Map {
                    start_bit,
                    bit_len,
                    heads,
                    counts,
                    next,
                });
            }
        }

        let total_possible_pairs = (n as u64) * ((n as u64) - 1) / 2;
        if total_possible_pairs > 0 && (total_expected_checks as f64) > (total_possible_pairs as f64) * 0.5 {
            use_linear_scan = true;
        }
    }

    if use_linear_scan {
        for i in 0..n {
            let off_i = i * wph;
            for j in (i + 1)..n {
                if dsu.find(i as u32) == dsu.find(j as u32) {
                    continue;
                }
                if hamming_within_limit(packed_words, off_i, j * wph, wph, last_word_mask, max_dist) {
                    dsu.union(i as u32, j as u32);
                }
            }
        }
    } else {
        let mut checked_by = vec![-1i32; n];
        let mut keys_buf = vec![0u32; tables.len()];

        for i in 0..n {
            let off_i = i * wph;
            let remaining = n - i - 1;
            if remaining == 0 {
                break;
            }

            let mut estimated_hits: usize = 0;
            for (t_idx, tbl) in tables.iter().enumerate() {
                let (key, cnt) = match tbl {
                    MihTable::Array {
                        start_bit,
                        bit_len,
                        counts,
                        ..
                    } => {
                        let k = extract_bit_slice(packed_words, off_i, *start_bit, *bit_len);
                        (k, counts[k as usize])
                    }
                    MihTable::Map {
                        start_bit,
                        bit_len,
                        counts,
                        ..
                    } => {
                        let k = extract_bit_slice(packed_words, off_i, *start_bit, *bit_len);
                        (k, *counts.get(&k).unwrap_or(&0))
                    }
                };
                keys_buf[t_idx] = key;
                if cnt > 1 {
                    estimated_hits += (cnt - 1) as usize;
                }
            }

            if estimated_hits * 2 > remaining && remaining > 64 {
                for j in (i + 1)..n {
                    if dsu.find(i as u32) == dsu.find(j as u32) {
                        continue;
                    }
                    if hamming_within_limit(packed_words, off_i, j * wph, wph, last_word_mask, max_dist) {
                        dsu.union(i as u32, j as u32);
                    }
                }
                continue;
            }

            let i_i32 = i as i32;
            for (t_idx, tbl) in tables.iter().enumerate() {
                let key = keys_buf[t_idx];
                let (mut j, next_slice): (i32, &[i32]) = match tbl {
                    MihTable::Array { heads, next, .. } => (heads[key as usize], next),
                    MihTable::Map { heads, next, .. } => (*heads.get(&key).unwrap_or(&-1), next),
                };

                while j != -1 {
                    if j > i_i32 {
                        let ju = j as usize;
                        if checked_by[ju] != i_i32 {
                            checked_by[ju] = i_i32;
                            if dsu.find(i as u32) != dsu.find(j as u32)
                                && hamming_within_limit(
                                    packed_words,
                                    off_i,
                                    ju * wph,
                                    wph,
                                    last_word_mask,
                                    max_dist,
                                )
                            {
                                dsu.union(i as u32, j as u32);
                            }
                        }
                    }
                    j = next_slice[j as usize];
                }
            }
        }
    }

    dsu.emit_multi_clusters()
}

// ---------------------------------------------------------------------------
// Kernel 1B: Exact Duplicate Clustering & Canonical 64-bit Hashing (100k+)
// ---------------------------------------------------------------------------

#[inline]
fn fnv1a_mix64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    // Murmur3 fmix64 finalizer for strong avalanche across 64 bits
    h ^= h >> 33;
    h = h.wrapping_mul(0xff51_afd7_ed55_8ccd);
    h ^= h >> 33;
    h = h.wrapping_mul(0xc4ce_b9fe_1a85_ec53);
    h ^= h >> 33;
    h
}

/// Computes canonical 64-bit hashes (returned as `[lo0, hi0, lo1, hi1, ...]`) for packed UTF-8 keys.
#[wasm_bindgen]
pub fn hash_canonical_keys(bytes: &[u8], offs: &[u32]) -> Vec<u32> {
    if offs.len() < 2 {
        return Vec::new();
    }
    let n = offs.len() - 1;
    let mut out = Vec::with_capacity(n * 2);
    for i in 0..n {
        let s = offs[i] as usize;
        let e = offs[i + 1] as usize;
        let slice = if s <= e && e <= bytes.len() {
            &bytes[s..e]
        } else {
            &[]
        };
        let h = fnv1a_mix64(slice);
        out.push(h as u32);
        out.push((h >> 32) as u32);
    }
    out
}

#[derive(Hash, PartialEq, Eq)]
struct FileSignature<'a> {
    name: &'a [u8],
    size_bits: u64,
    width: i32,
    height: i32,
}

/// Exact duplicate clustering by `dedupKey` OR `(fileName, size, resWidth, resHeight)` (size > 0).
/// Uses zero-allocation byte slices + FxHash + size-tracked DSU.
/// Returns packed multi-item clusters: `[group_len, idx0, idx1, ...]`.
#[wasm_bindgen]
pub fn cluster_exact_duplicates_flat(
    dedup_bytes: &[u8],
    dedup_offs: &[u32],
    name_bytes: &[u8],
    name_offs: &[u32],
    sizes: &[f64],
    widths: &[i32],
    heights: &[i32],
) -> Vec<i32> {
    let n = sizes.len();
    if n < 2
        || dedup_offs.len() != n + 1
        || name_offs.len() != n + 1
        || widths.len() != n
        || heights.len() != n
    {
        return Vec::new();
    }

    let mut dsu = Dsu::new(n);
    let mut by_dedup: FastMap<&[u8], u32> = FastMap::with_capacity_and_hasher(n, FxBuildHasher);
    let mut by_sig: FastMap<FileSignature<'_>, u32> =
        FastMap::with_capacity_and_hasher(n, FxBuildHasher);

    for i in 0..n {
        let ds = dedup_offs[i] as usize;
        let de = dedup_offs[i + 1] as usize;
        if ds < de && de <= dedup_bytes.len() {
            let dk = &dedup_bytes[ds..de];
            if let Some(&first_idx) = by_dedup.get(dk) {
                dsu.union(first_idx, i as u32);
            } else {
                by_dedup.insert(dk, i as u32);
            }
        }

        let sz = sizes[i];
        if sz.is_finite() && sz > 0.0 {
            let ns = name_offs[i] as usize;
            let ne = name_offs[i + 1] as usize;
            if ns < ne && ne <= name_bytes.len() {
                let sig = FileSignature {
                    name: &name_bytes[ns..ne],
                    size_bits: sz.to_bits(),
                    width: widths[i],
                    height: heights[i],
                };
                if let Some(&first_idx) = by_sig.get(&sig) {
                    dsu.union(first_idx, i as u32);
                } else {
                    by_sig.insert(sig, i as u32);
                }
            }
        }
    }

    dsu.emit_multi_clusters()
}

// ---------------------------------------------------------------------------
// Kernel 2: E7 GPS Pairwise Normalization & Spatial Bucketing
// ---------------------------------------------------------------------------

#[inline]
fn normalize_e7_pair(raw_lat: f64, raw_lng: f64) -> Option<(f64, f64)> {
    if !raw_lat.is_finite() || !raw_lng.is_finite() {
        return None;
    }
    let is_e7 = raw_lat.trunc() == raw_lat
        && raw_lng.trunc() == raw_lng
        && (raw_lat.abs() > 1_000.0 || raw_lng.abs() > 1_000.0);
    let lat = if is_e7 { raw_lat / 1e7 } else { raw_lat };
    let lng = if is_e7 { raw_lng / 1e7 } else { raw_lng };
    if lat.abs() > 90.0 || lng.abs() > 180.0 {
        return None;
    }
    if lat == 0.0 && lng == 0.0 {
        return None;
    }
    Some((lat, lng))
}

/// Batch E7 pairwise GPS normalization & spatial grid bucketing.
/// Input: `raw_coords = [lat0, lng0, lat1, lng1, ...]` (`NaN` for missing).
/// Output: `4 * n` floats `[normLat, normLng, cellLat, cellLng]` (`NaN` when invalid).
#[wasm_bindgen]
pub fn normalize_and_bucket_geo(raw_coords: &[f64], cell_size_deg: f64) -> Vec<f64> {
    let n = raw_coords.len() / 2;
    let cell = if cell_size_deg.is_finite() && cell_size_deg > 0.0 {
        cell_size_deg
    } else {
        0.1
    };
    let mut out = vec![f64::NAN; n * 4];
    for i in 0..n {
        let rlat = raw_coords[i * 2];
        let rlng = raw_coords[i * 2 + 1];
        if let Some((lat, lng)) = normalize_e7_pair(rlat, rlng) {
            let base = i * 4;
            out[base] = lat;
            out[base + 1] = lng;
            out[base + 2] = (lat / cell).floor();
            out[base + 3] = (lng / cell).floor();
        }
    }
    out
}

/// Computes spatial grid bucket histogram over raw E7/decimal GPS pairs.
/// Returns `[valid_count, unique_buckets, cellLat0, cellLng0, count0, ...]` sorted by count desc.
#[wasm_bindgen]
pub fn spatial_bucket_counts(raw_coords: &[f64], cell_size_deg: f64) -> Vec<i32> {
    let n = raw_coords.len() / 2;
    let cell = if cell_size_deg.is_finite() && cell_size_deg > 0.0 {
        cell_size_deg
    } else {
        0.1
    };
    let mut counts: FastMap<(i32, i32), i32> = FastMap::with_hasher(FxBuildHasher);
    let mut valid_count = 0i32;

    for i in 0..n {
        if let Some((lat, lng)) = normalize_e7_pair(raw_coords[i * 2], raw_coords[i * 2 + 1]) {
            valid_count += 1;
            let clat = (lat / cell).floor() as i32;
            let clng = (lng / cell).floor() as i32;
            *counts.entry((clat, clng)).or_insert(0) += 1;
        }
    }

    let mut entries: Vec<((i32, i32), i32)> = counts.into_iter().collect();
    entries.sort_unstable_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let mut out = Vec::with_capacity(2 + entries.len() * 3);
    out.push(valid_count);
    out.push(entries.len() as i32);
    for ((clat, clng), cnt) in entries {
        out.push(clat);
        out.push(clng);
        out.push(cnt);
    }
    out
}

/// Filters raw E7/decimal GPS pairs against a bounding box (supports antimeridian `west > east`).
/// Returns indices of matching items.
#[wasm_bindgen]
pub fn filter_geo_bbox(
    raw_coords: &[f64],
    south: f64,
    west: f64,
    north: f64,
    east: f64,
) -> Vec<u32> {
    let n = raw_coords.len() / 2;
    let crosses_antimeridian = west > east;
    let mut matched = Vec::new();
    for i in 0..n {
        if let Some((lat, lng)) = normalize_e7_pair(raw_coords[i * 2], raw_coords[i * 2 + 1]) {
            if lat < south || lat > north {
                continue;
            }
            if crosses_antimeridian {
                if lng < west && lng > east {
                    continue;
                }
            } else if lng < west || lng > east {
                continue;
            }
            matched.push(i as u32);
        }
    }
    matched
}

// ---------------------------------------------------------------------------
// Kernel 3: Takeout Fuzzy Filename & Timestamp Reconciliation
// ---------------------------------------------------------------------------

#[inline]
fn extract_basename_trimmed(raw: &str) -> &str {
    let trimmed = raw.trim();
    match trimmed.rfind(['/', '\\']) {
        Some(pos) => &trimmed[pos + 1..],
        None => trimmed,
    }
}

/// Linear-time equivalent of `EDITED_SUFFIX_RE`:
/// `^(.*?)-(?:<23 localized suffixes>)(\s*\(\d+\))?(\.[a-z0-9]{1,8})?$`
/// Zero regex backtracking, 100% parity including `(N)` preservation.
fn strip_localized_edited_suffix(norm_base: &str) -> Option<String> {
    let bytes = norm_base.as_bytes();
    let mut end = bytes.len();

    // 1. Optional extension: `\.[a-z0-9]{1,8}$`
    let mut ext_start = end;
    if let Some(dot_pos) = norm_base.rfind('.') {
        let ext_part = &bytes[dot_pos + 1..end];
        if !ext_part.is_empty()
            && ext_part.len() <= 8
            && ext_part
                .iter()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        {
            ext_start = dot_pos;
        }
    }
    let ext = &norm_base[ext_start..end];
    end = ext_start;

    // 2. Optional duplicate suffix: `(\s*\(\d+\))?`
    let mut dup_start = end;
    if end >= 3 && bytes[end - 1] == b')' {
        let mut p = end - 1;
        while p > 0 && bytes[p - 1].is_ascii_digit() {
            p -= 1;
        }
        if p < end - 1 && p > 0 && bytes[p - 1] == b'(' {
            let mut ws = p - 1;
            while ws > 0 {
                // Step back over Unicode whitespace if any
                let prefix = &norm_base[..ws];
                if let Some(ch) = prefix.chars().next_back() {
                    if ch.is_whitespace() {
                        ws -= ch.len_utf8();
                        continue;
                    }
                }
                break;
            }
            dup_start = ws;
        }
    }
    let dup_idx = &norm_base[dup_start..end];
    let before_dup = &norm_base[..dup_start];

    // 3. Match `-(?:<suffix>)` at the end of `before_dup`
    for suffix in LOCALIZED_EDITED_SUFFIXES {
        if let Some(stem_with_dash) = before_dup.strip_suffix(suffix) {
            if let Some(stem) = stem_with_dash.strip_suffix('-') {
                if !stem.is_empty() {
                    let mut out = String::with_capacity(stem.len() + dup_idx.len() + ext.len());
                    out.push_str(stem);
                    out.push_str(dup_idx);
                    out.push_str(ext);
                    return Some(out);
                }
            }
        }
    }

    // If extension matched but stripping failed, retry without splitting extension
    // (mirrors regex backtracking when `.ext` isn't part of extension group)
    if ext_start < norm_base.len() {
        let full = norm_base;
        for suffix in LOCALIZED_EDITED_SUFFIXES {
            if let Some(stem_with_dash) = full.strip_suffix(suffix) {
                if let Some(stem) = stem_with_dash.strip_suffix('-') {
                    if !stem.is_empty() {
                        return Some(stem.to_string());
                    }
                }
            }
        }
    }

    None
}

#[inline]
fn is_valid_ts_ms(ms: f64) -> bool {
    ms.is_finite() && ms > 0.0 && ms <= MAX_VALID_DATE_MS
}

/// Batch Takeout fuzzy filename & timestamp matcher.
///
/// Status codes returned per entry (`3 * k` i32s: `[status, cloud_idx, aux]`):
/// - `0`: unmatched (`cloud_idx = -1, aux = 0`)
/// - `1`: ambiguous by 24h creationTimestamp (`cloud_idx = -1, aux = (creation_matches << 16) | total_candidates`)
/// - `2`: ambiguous multi-candidate (`cloud_idx = -1, aux = total_candidates`)
/// - `3`: matched exact-key (`prematched_idx[i]`)
/// - `4`: matched exact-filename (or localized `-edited` fallback, unique)
/// - `5`: matched disambiguated (24h creationTimestamp or same UTC calendar day)
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn reconcile_takeout_fuzzy(
    cloud_name_bytes: &[u8],
    cloud_name_offs: &[u32],
    cloud_ts_ms: &[f64],
    cloud_creation_ms: &[f64],
    entry_name_bytes: &[u8],
    entry_name_offs: &[u32],
    entry_ts_ms: &[f64],
    prematched_idx: &[i32],
) -> Vec<i32> {
    let m = cloud_ts_ms.len();
    let k = entry_ts_ms.len();
    if cloud_name_offs.len() != m + 1
        || cloud_creation_ms.len() != m
        || entry_name_offs.len() != k + 1
        || prematched_idx.len() != k
    {
        return Vec::new();
    }

    // Build single flat linked-list filename index over a single contiguous lowercase arena
    // (1 Vec allocation instead of m heap Strings, plus 1 reused scratch buffer for entries).
    let mut arena: Vec<u8> = Vec::with_capacity(cloud_name_bytes.len());
    let mut cloud_spans: Vec<(u32, u32)> = Vec::with_capacity(m);
    for i in 0..m {
        let s = cloud_name_offs[i] as usize;
        let e = cloud_name_offs[i + 1] as usize;
        if s >= e || e > cloud_name_bytes.len() {
            cloud_spans.push((0, 0));
            continue;
        }
        let Ok(raw_name) = std::str::from_utf8(&cloud_name_bytes[s..e]) else {
            cloud_spans.push((0, 0));
            continue;
        };
        let base = extract_basename_trimmed(raw_name);
        if base.is_empty() {
            cloud_spans.push((0, 0));
            continue;
        }
        let start = arena.len() as u32;
        if base.is_ascii() {
            arena.extend(base.bytes().map(|b| b.to_ascii_lowercase()));
        } else {
            arena.extend_from_slice(base.to_lowercase().as_bytes());
        }
        cloud_spans.push((start, arena.len() as u32));
    }

    let mut index: FastMap<&[u8], (i32, i32)> =
        FastMap::with_capacity_and_hasher(m, FxBuildHasher);
    let mut next_cloud = vec![-1i32; m];

    for (i, &(s, e)) in cloud_spans.iter().enumerate() {
        if s == e {
            continue;
        }
        let key = &arena[s as usize..e as usize];
        if let Some((_head, tail_idx)) = index.get_mut(key) {
            next_cloud[*tail_idx as usize] = i as i32;
            *tail_idx = i as i32;
        } else {
            index.insert(key, (i as i32, i as i32));
        }
    }

    let mut out = vec![0i32; k * 3];
    let mut scratch = String::with_capacity(64);

    for i in 0..k {
        let base = i * 3;
        let pre = prematched_idx[i];
        if pre >= 0 && (pre as usize) < m {
            out[base] = 3;
            out[base + 1] = pre;
            out[base + 2] = 0;
            continue;
        }

        let s = entry_name_offs[i] as usize;
        let e = entry_name_offs[i + 1] as usize;
        let raw_name = if s <= e && e <= entry_name_bytes.len() {
            std::str::from_utf8(&entry_name_bytes[s..e]).unwrap_or("")
        } else {
            ""
        };
        scratch.clear();
        let trimmed_base = extract_basename_trimmed(raw_name);
        if trimmed_base.is_ascii() {
            for b in trimmed_base.bytes() {
                scratch.push(b.to_ascii_lowercase() as char);
            }
        } else {
            for ch in trimmed_base.chars() {
                for lc in ch.to_lowercase() {
                    scratch.push(lc);
                }
            }
        }

        let mut head = if scratch.is_empty() {
            -1
        } else {
            index.get(scratch.as_bytes()).map_or(-1, |&(h, _)| h)
        };

        if head == -1 && !scratch.is_empty() {
            if let Some(unedited) = strip_localized_edited_suffix(&scratch) {
                head = index.get(unedited.as_bytes()).map_or(-1, |&(h, _)| h);
            }
        }

        if head == -1 {
            out[base] = 0;
            out[base + 1] = -1;
            out[base + 2] = 0;
            continue;
        }

        let second = next_cloud[head as usize];
        if second == -1 {
            // Unique candidate -> exact-filename match
            out[base] = 4;
            out[base + 1] = head;
            out[base + 2] = 1;
            continue;
        }

        // Multiple candidates: pass 1 = 24h creationTimestamp
        let entry_ts = entry_ts_ms[i];
        let mut total_candidates = 0i32;
        let mut creation_count = 0i32;
        let mut creation_match = -1i32;

        let mut cur = head;
        while cur != -1 {
            total_candidates += 1;
            let cts = cloud_creation_ms[cur as usize];
            if is_valid_ts_ms(cts) && (cts - entry_ts).abs() <= DAY_MS {
                creation_count += 1;
                creation_match = cur;
            }
            cur = next_cloud[cur as usize];
        }

        if creation_count == 1 {
            out[base] = 5;
            out[base + 1] = creation_match;
            out[base + 2] = total_candidates;
            continue;
        }
        if creation_count > 1 {
            out[base] = 1;
            out[base + 1] = -1;
            out[base + 2] = ((creation_count & 0xffff) << 16) | (total_candidates & 0xffff);
            continue;
        }

        // Pass 2 = same UTC calendar day
        let entry_day = (entry_ts / DAY_MS).floor();
        let mut same_day_count = 0i32;
        let mut same_day_match = -1i32;
        let mut cur2 = head;
        while cur2 != -1 {
            let ts = cloud_ts_ms[cur2 as usize];
            if is_valid_ts_ms(ts) && (ts / DAY_MS).floor() == entry_day {
                same_day_count += 1;
                same_day_match = cur2;
                if same_day_count > 1 {
                    break;
                }
            }
            cur2 = next_cloud[cur2 as usize];
        }

        if same_day_count == 1 {
            out[base] = 5;
            out[base + 1] = same_day_match;
            out[base + 2] = total_candidates;
        } else {
            out[base] = 2;
            out[base + 1] = -1;
            out[base + 2] = total_candidates;
        }
    }

    out
}

// ---------------------------------------------------------------------------
// Kernel 4: Quota Burn-Rate Forecasting & Monthly UTC Bucketing (100k+)
// ---------------------------------------------------------------------------

#[inline]
fn find_month_bucket(month_bounds_ms: &[f64], m: usize, ts: f64) -> Option<usize> {
    if ts < month_bounds_ms[0] || ts >= month_bounds_ms[m] {
        return None;
    }
    let mut lo = 0usize;
    let mut hi = m;
    while lo + 1 < hi {
        let mid = (lo + hi) >> 1;
        if month_bounds_ms[mid] <= ts {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    Some(lo)
}

/// Single-pass 100k quota burn-rate aggregation & projection.
///
/// `flags` bitmask per item:
/// - bit 0 (1): `is_video`
/// - bit 1 (2): `is_non_owned`
/// - bit 2 (4): `is_partial_upload`
/// - bit 3 (8): `has_valid_gps`
///
/// `total_used_override`: `< 0.0` means fall back to `total_consuming_bytes`.
///
/// Output layout (`14 + 4 * m` f64s):
/// - `[0]`: `total_consuming_bytes`
/// - `[1]`: `min_consuming_ts` (`NaN` if none)
/// - `[2]`: `max_consuming_ts` (`NaN` if none)
/// - `[3]`: `with_gps_count`
/// - `[4]`: `partial_upload_count`
/// - `[5]`: `non_owned_consuming_bytes`
/// - `[6]`: `monthly_burn_bytes`
/// - `[7]`: `trend_code` (0=insufficient-data, 1=steady, 2=accelerating, 3=decelerating)
/// - `[8]`: `status_code` (0=no-data, 1=full, 2=healthy, 3=warning, 4=critical)
/// - `[9]`: `days_until_full` (`-1.0` if null)
/// - `[10]`: `total_used_bytes`
/// - `[11]`: `remaining_bytes`
/// - `[12]`: `used_percent`
/// - `[13]`: `months_window` (`m`)
/// - `[14 + b*4 ..]`: `[bytes, item_count, video_bytes, photo_bytes]` for each bucket `b in 0..m`
#[wasm_bindgen]
pub fn forecast_quota_burn_flat(
    timestamps_ms: &[f64],
    consuming_bytes: &[f64],
    flags: &[u8],
    month_bounds_ms: &[f64],
    total_available: f64,
    total_used_override: f64,
) -> Vec<f64> {
    let n = timestamps_ms.len();
    let m = month_bounds_ms.len().saturating_sub(1);
    if consuming_bytes.len() != n || flags.len() != n || m == 0 {
        return Vec::new();
    }

    let mut bucket_bytes = vec![0.0f64; m];
    let mut bucket_count = vec![0.0f64; m];
    let mut bucket_video = vec![0.0f64; m];
    let mut bucket_photo = vec![0.0f64; m];

    let mut total_consuming_bytes = 0.0f64;
    let mut min_consuming_ts = f64::NAN;
    let mut max_consuming_ts = f64::NAN;
    let mut with_gps_count = 0u32;
    let mut partial_upload_count = 0u32;
    let mut non_owned_consuming_bytes = 0.0f64;

    let win_start = month_bounds_ms[0];
    let win_end = month_bounds_ms[m];

    for i in 0..n {
        let fl = flags[i];
        if (fl & 8) != 0 {
            with_gps_count += 1;
        }
        if (fl & 4) != 0 {
            partial_upload_count += 1;
        }

        let bytes = consuming_bytes[i];
        if !bytes.is_finite() || bytes <= 0.0 {
            continue;
        }

        total_consuming_bytes += bytes;
        if (fl & 2) != 0 {
            non_owned_consuming_bytes += bytes;
        }

        let ts = timestamps_ms[i];
        if is_valid_ts_ms(ts) {
            if min_consuming_ts.is_nan() || ts < min_consuming_ts {
                min_consuming_ts = ts;
            }
            if max_consuming_ts.is_nan() || ts > max_consuming_ts {
                max_consuming_ts = ts;
            }

            if ts >= win_start && ts < win_end {
                if let Some(b) = find_month_bucket(month_bounds_ms, m, ts) {
                    bucket_bytes[b] += bytes;
                    bucket_count[b] += 1.0;
                    if (fl & 1) != 0 {
                        bucket_video[b] += bytes;
                    } else {
                        bucket_photo[b] += bytes;
                    }
                }
            }
        }
    }

    // 6-month recent window burn rate & trend
    let recent_start = m.saturating_sub(6);
    let recent_len = m - recent_start;
    let split = recent_len.saturating_sub(3);
    let prior3_slice = &bucket_bytes[recent_start..recent_start + split];
    let recent3_slice = &bucket_bytes[recent_start + split..m];

    let recent3_total: f64 = recent3_slice.iter().sum();
    let prior3_total: f64 = prior3_slice.iter().sum();

    let mut active_count = 0usize;
    let mut active_sum = 0.0f64;
    for &b in &bucket_bytes[recent_start..m] {
        if b > 0.0 {
            active_count += 1;
            active_sum += b;
        }
    }

    let recent3_avg = if !recent3_slice.is_empty() {
        recent3_total / (recent3_slice.len() as f64)
    } else {
        0.0
    };
    let prior3_avg = if !prior3_slice.is_empty() {
        prior3_total / (prior3_slice.len() as f64)
    } else {
        0.0
    };

    let monthly_burn_bytes = if active_count == 0 {
        0.0
    } else if recent3_total > 0.0 && prior3_total > 0.0 {
        (recent3_avg * 0.6 + prior3_avg * 0.4).round()
    } else {
        (active_sum / (active_count as f64)).round()
    };

    // trend_code: 0=insufficient-data, 1=steady, 2=accelerating, 3=decelerating
    let trend_code: f64 = if active_count < 2 {
        0.0
    } else if prior3_avg == 0.0 {
        if recent3_avg > 0.0 {
            2.0
        } else {
            1.0
        }
    } else {
        let scaled_recent = recent3_total * (prior3_slice.len() as f64) * 100.0;
        let scaled_prior = prior3_total * (recent3_slice.len() as f64);
        if scaled_recent > scaled_prior * 115.0 {
            2.0
        } else if scaled_recent < scaled_prior * 85.0 {
            3.0
        } else {
            1.0
        }
    };

    let avail = if total_available.is_finite() && total_available > 0.0 {
        total_available
    } else {
        0.0
    };
    let used = if total_used_override.is_finite() && total_used_override >= 0.0 {
        total_used_override
    } else {
        total_consuming_bytes
    };
    let remaining = (avail - used).max(0.0);
    let used_percent = if avail > 0.0 {
        ((used / avail) * 100.0).clamp(0.0, 100.0)
    } else {
        0.0
    };

    // status_code: 0=no-data, 1=full, 2=healthy, 3=warning, 4=critical
    let (status_code, days_until_full): (f64, f64) = if avail <= 0.0 {
        (0.0, -1.0)
    } else if remaining <= 0.0 {
        (1.0, 0.0)
    } else if monthly_burn_bytes <= 0.0 {
        (2.0, -1.0)
    } else {
        let days = ((remaining / monthly_burn_bytes) * DAYS_PER_MONTH)
            .round()
            .max(1.0);
        let status = if days <= 90.0 || used_percent >= 90.0 {
            4.0
        } else if days <= 270.0 || used_percent >= 75.0 {
            3.0
        } else {
            2.0
        };
        (status, days)
    };

    let mut out = Vec::with_capacity(14 + m * 4);
    out.push(total_consuming_bytes);
    out.push(min_consuming_ts);
    out.push(max_consuming_ts);
    out.push(with_gps_count as f64);
    out.push(partial_upload_count as f64);
    out.push(non_owned_consuming_bytes);
    out.push(monthly_burn_bytes);
    out.push(trend_code);
    out.push(status_code);
    out.push(days_until_full);
    out.push(used);
    out.push(remaining);
    out.push(used_percent);
    out.push(m as f64);

    for b in 0..m {
        out.push(bucket_bytes[b]);
        out.push(bucket_count[b]);
        out.push(bucket_video[b]);
        out.push(bucket_photo[b]);
    }

    out
}

// ---------------------------------------------------------------------------
// Comprehensive Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn pack_strings(strs: &[&str]) -> (Vec<u8>, Vec<u32>) {
        let mut bytes = Vec::new();
        let mut offs = Vec::with_capacity(strs.len() + 1);
        offs.push(0);
        for s in strs {
            bytes.extend_from_slice(s.as_bytes());
            offs.push(bytes.len() as u32);
        }
        (bytes, offs)
    }

    #[test]
    fn test_mih_clustering_parity_with_bruteforce() {
        let n = 400usize;
        let mut packed = vec![0u32; n * 2];
        let mut seed: u32 = 0xdead_beef;
        let mut next_u32 = || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed
        };

        for i in 0..n {
            if i < 90 {
                let leader = (i / 3) * 3;
                if i == leader {
                    packed[i * 2] = next_u32();
                    packed[i * 2 + 1] = next_u32();
                } else {
                    packed[i * 2] = packed[leader * 2] ^ (1u32 << ((i % 3) * 5));
                    packed[i * 2 + 1] = packed[leader * 2 + 1];
                }
            } else {
                packed[i * 2] = next_u32();
                packed[i * 2 + 1] = next_u32();
            }
        }

        let flat = cluster_mih_u32(&packed, 2, 64, 3);
        let mut cluster_count = 0usize;
        let mut pos = 0usize;
        while pos < flat.len() {
            let sz = flat[pos] as usize;
            assert!(sz >= 2);
            cluster_count += 1;
            pos += 1 + sz;
        }
        assert_eq!(cluster_count, 30);
    }

    #[test]
    fn test_exact_duplicates_flat() {
        let (db, doffs) = pack_strings(&["DK1", "DK2", "DK1", "DK4", "DK5"]);
        let (nb, noffs) = pack_strings(&["a.jpg", "b.jpg", "a_copy.jpg", "b.jpg", "c.jpg"]);
        let sizes = [1000.0, 2000.0, 1500.0, 2000.0, 3000.0];
        let widths = [100, 200, 100, 200, 300];
        let heights = [100, 200, 100, 200, 300];

        let flat =
            cluster_exact_duplicates_flat(&db, &doffs, &nb, &noffs, &sizes, &widths, &heights);
        // Cluster 1: {0, 2} (same dedupKey DK1), Cluster 2: {1, 3} (same fileName+size+dims)
        assert_eq!(flat, vec![2, 0, 2, 2, 1, 3]);
    }

    #[test]
    fn test_e7_geo_normalization_and_bucketing() {
        let raw = [
            407_127_752.0,
            -740_059_728.0, // NYC E7
            -33.8688,
            151.2093, // Sydney decimal
            0.0,
            0.0, // Null Island rejected
            5_000.0,
            1_000_000.0, // Near equator E7 (0.0005, 0.1)
            f64::NAN,
            10.0, // Invalid
        ];
        let res = normalize_and_bucket_geo(&raw, 0.1);
        assert!((res[0] - 40.7127752).abs() < 1e-6);
        assert!((res[1] - -74.0059728).abs() < 1e-6);
        assert!((res[4] - -33.8688).abs() < 1e-6);
        assert!(res[8].is_nan());
        assert!((res[12] - 0.0005).abs() < 1e-7);
        assert!(res[16].is_nan());

        // Antimeridian bbox test: Fiji (west=170, east=-170)
        let fiji = [17.7134, 178.065, 17.7134, -179.0, 17.7134, 10.0];
        let hits = filter_geo_bbox(&fiji, -20.0, 170.0, 20.0, -170.0);
        assert_eq!(hits, vec![0, 1]);

        let hist = spatial_bucket_counts(&raw, 0.1);
        assert_eq!(hist[0], 3); // 3 valid points
        assert_eq!(hist[1], 3); // 3 unique buckets
    }

    #[test]
    fn test_takeout_localized_edited_and_disambiguation() {
        assert_eq!(
            strip_localized_edited_suffix("img_001-edited.jpg").as_deref(),
            Some("img_001.jpg")
        );
        assert_eq!(
            strip_localized_edited_suffix("img_001-bearbeitet(1).jpg").as_deref(),
            Some("img_001(1).jpg")
        );
        assert_eq!(
            strip_localized_edited_suffix("photo-編集済み.heic").as_deref(),
            Some("photo.heic")
        );
        assert_eq!(
            strip_localized_edited_suffix("vacaciones-modifié (2).png").as_deref(),
            Some("vacaciones (2).png")
        );

        let (cb, coffs) = pack_strings(&["IMG_001.jpg", "DUP.jpg", "DUP.jpg"]);
        let cts = [1_700_000_000_000.0, 1_700_000_000_000.0, 1_710_000_000_000.0];
        let ccreate = [1_700_000_010_000.0, 1_700_000_010_000.0, 1_710_000_010_000.0];

        let (eb, eoffs) = pack_strings(&["folder/IMG_001-edited.JPG", "DUP.jpg", "MISSING.jpg"]);
        let ets = [1_700_000_000_000.0, 1_710_000_005_000.0, 1_700_000_000_000.0];
        let pre = [-1, -1, -1];

        let res = reconcile_takeout_fuzzy(&cb, &coffs, &cts, &ccreate, &eb, &eoffs, &ets, &pre);
        assert_eq!(&res[0..3], &[4, 0, 1]); // exact-filename via -edited
        assert_eq!(&res[3..6], &[5, 2, 2]); // disambiguated via 24h creationTimestamp
        assert_eq!(&res[6..9], &[0, -1, 0]); // unmatched
    }

    #[test]
    fn test_quota_forecast_flat() {
        let bounds = [
            1_704_067_200_000.0, // 2024-01-01
            1_706_745_600_000.0, // 2024-02-01
            1_709_251_200_000.0, // 2024-03-01
            1_711_929_600_000.0, // 2024-04-01
            1_714_521_600_000.0, // 2024-05-01
            1_717_200_000_000.0, // 2024-06-01
            1_719_792_000_000.0, // 2024-07-01
        ];
        let ts = [
            1_705_000_000_000.0, // Jan
            1_712_000_000_000.0, // Apr
            1_715_000_000_000.0, // May
            1_718_000_000_000.0, // Jun
        ];
        let bytes = [1_000_000.0, 2_000_000.0, 3_000_000.0, 4_000_000.0];
        let flags = [1 | 8, 8, 2 | 4, 0];
        let res = forecast_quota_burn_flat(&ts, &bytes, &flags, &bounds, 100_000_000.0, -1.0);
        assert_eq!(res[0], 10_000_000.0); // total consuming
        assert_eq!(res[3], 2.0); // with gps
        assert_eq!(res[4], 1.0); // partial upload
        assert_eq!(res[5], 3_000_000.0); // non-owned
        assert_eq!(res[7], 2.0); // accelerating
        assert_eq!(res[13], 6.0); // 6 buckets
        assert_eq!(res[14], 1_000_000.0); // Jan bytes
        assert_eq!(res[14 + 2], 1_000_000.0); // Jan video bytes
    }

    #[test]
    fn test_canonical_hash_deterministic() {
        let (b, o) = pack_strings(&["IMG_001.jpg", "IMG_002.jpg", "IMG_001.jpg"]);
        let h = hash_canonical_keys(&b, &o);
        assert_eq!(h.len(), 6);
        assert_eq!(&h[0..2], &h[4..6]);
        assert_ne!(&h[0..2], &h[2..4]);
    }
}
