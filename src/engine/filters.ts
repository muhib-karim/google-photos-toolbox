import type { Filter, MediaItem, SortMode } from '../types';

const SIZE_UNIT_MULTIPLIERS: Readonly<Record<string, number>> = {
  '': 1,
  b: 1,
  byte: 1,
  bytes: 1,
  k: 1_000,
  kb: 1_000,
  m: 1_000_000,
  mb: 1_000_000,
  g: 1_000_000_000,
  gb: 1_000_000_000,
  t: 1_000_000_000_000,
  tb: 1_000_000_000_000,
  kib: 1_024,
  mib: 1_048_576,
  gib: 1_073_741_824,
  tib: 1_099_511_627_776,
};

const DURATION_UNIT_MULTIPLIERS: Readonly<Record<string, number>> = {
  '': 1_000, // Bare numbers are seconds, converted to ms to match MediaItem.duration
  ms: 1,
  s: 1_000,
  sec: 1_000,
  secs: 1_000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
};

const SIZE_RE = /^(\d+(?:\.\d+)?)\s*([a-zA-Z]*)$/;
const DURATION_RE = /^(\d+(?:\.\d+)?)\s*([a-zA-Z]*)$/;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const NUMERIC_RE = /^[+-]?\d+(?:\.\d+)?$/;

function isNonEmpty(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isTruthyFlag(value: string | undefined): boolean {
  if (!isNonEmpty(value)) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== 'false' && normalized !== '0' && normalized !== 'no';
}

/**
 * Parses raw byte strings ("1048576") and human-readable size strings
 * ("10MB", "500 KB", "1.5GB", "2 GiB") into integer bytes.
 *
 * SI decimal units (KB/MB/GB/TB) use powers of 1000; IEC binary units
 * (KiB/MiB/GiB/TiB) use powers of 1024. Returns `NaN` on blank or invalid input.
 */
export function parseHumanSize(input?: string): number {
  if (!isNonEmpty(input)) return NaN;
  const trimmed = input.trim();
  const match = SIZE_RE.exec(trimmed);
  if (!match) return NaN;

  const numeric = Number(match[1]);
  if (!Number.isFinite(numeric) || numeric < 0) return NaN;

  const unit = match[2].toLowerCase();
  const multiplier = SIZE_UNIT_MULTIPLIERS[unit];
  if (multiplier === undefined) return NaN;

  return Math.round(numeric * multiplier);
}

/**
 * Parses duration strings into milliseconds to match `MediaItem.duration` (ms).
 * Bare numeric values are treated as seconds (e.g. `"30"` -> `30000`).
 * Supports explicit suffixes: `ms`, `s`/`sec`, `m`/`min`, `h`/`hr`.
 * Returns `NaN` on blank or invalid input.
 */
export function parseDurationMs(input?: string): number {
  if (!isNonEmpty(input)) return NaN;
  const trimmed = input.trim();
  const match = DURATION_RE.exec(trimmed);
  if (!match) return NaN;

  const numeric = Number(match[1]);
  if (!Number.isFinite(numeric) || numeric < 0) return NaN;

  const unit = match[2].toLowerCase();
  const multiplier = DURATION_UNIT_MULTIPLIERS[unit];
  if (multiplier === undefined) return NaN;

  return Math.round(numeric * multiplier);
}

function parseNonNegativeNumber(input?: string): number {
  if (!isNonEmpty(input)) return NaN;
  const trimmed = input.trim();
  if (!NUMERIC_RE.test(trimmed)) return NaN;
  const num = Number(trimmed);
  return Number.isFinite(num) && num >= 0 ? num : NaN;
}

function parseFiniteNumber(input?: string): number {
  if (!isNonEmpty(input)) return NaN;
  const trimmed = input.trim();
  if (!NUMERIC_RE.test(trimmed)) return NaN;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : NaN;
}

function parseDateBoundary(input: string | undefined, isUpperBound: boolean): number {
  if (!isNonEmpty(input)) return NaN;
  const trimmed = input.trim();
  if (/^\d{10,15}$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (DATE_ONLY_RE.test(trimmed)) {
    const ms = Date.parse(isUpperBound ? `${trimmed}T23:59:59.999Z` : `${trimmed}T00:00:00.000Z`);
    return Number.isFinite(ms) ? ms : NaN;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : NaN;
}

function normalizeAlbumKeySet(input: string | string[] | undefined): ReadonlySet<string> | null {
  if (input === undefined) return null;
  const set = new Set<string>();
  if (Array.isArray(input)) {
    for (let i = 0; i < input.length; i++) {
      const key = input[i]?.trim();
      if (key) set.add(key);
    }
  } else if (typeof input === 'string') {
    const key = input.trim();
    if (key) set.add(key);
  }
  return set.size > 0 ? set : null;
}

/**
 * Returns true if evaluating or sorting with `filter` requires extended
 * metadata from `getBatchMediaInfo` (EWgK9e): fileName, size, takesUpSpace,
 * spaceTaken, isOriginalQuality, or descriptionFull.
 */
export function needsExtendedInfo(filter: Filter): boolean {
  if (isNonEmpty(filter.lowerBoundarySize) || isNonEmpty(filter.higherBoundarySize)) {
    return true;
  }
  if (filter.quality === 'original' || filter.quality === 'storage-saver') {
    return true;
  }
  if (filter.space === 'consuming' || filter.space === 'non-consuming') {
    return true;
  }
  if (isNonEmpty(filter.fileNameRegex) || isNonEmpty(filter.descriptionRegex)) {
    return true;
  }
  if (filter.exactDuplicates === true) {
    return true;
  }
  if (isTruthyFlag(filter.sortBySize)) {
    return true;
  }
  if (
    filter.sortBy === 'size-desc' ||
    filter.sortBy === 'size-asc' ||
    filter.sortBy === 'quota-desc' ||
    filter.sortBy === 'name-asc'
  ) {
    return true;
  }
  return false;
}

/**
 * Validates regexes, size bounds, resolution bounds, duration bounds,
 * GPS bounding box (allowing antimeridian crossing where west > east),
 * and date interval. Returns `null` if valid, or a human-readable error message.
 */
export function validateFilter(filter: Filter): string | null {
  // 1. Regexes
  if (isNonEmpty(filter.fileNameRegex)) {
    try {
      new RegExp(filter.fileNameRegex, 'i');
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return `Invalid file name regex: ${reason}`;
    }
  }

  if (isNonEmpty(filter.descriptionRegex)) {
    try {
      new RegExp(filter.descriptionRegex, 'i');
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return `Invalid description regex: ${reason}`;
    }
  }

  // 2. Size bounds
  const hasLowerSize = isNonEmpty(filter.lowerBoundarySize);
  const hasHigherSize = isNonEmpty(filter.higherBoundarySize);
  const lowerSize = hasLowerSize ? parseHumanSize(filter.lowerBoundarySize) : NaN;
  const higherSize = hasHigherSize ? parseHumanSize(filter.higherBoundarySize) : NaN;

  if (hasLowerSize && !Number.isFinite(lowerSize)) {
    return `Invalid lower size bound: "${filter.lowerBoundarySize}"`;
  }
  if (hasHigherSize && !Number.isFinite(higherSize)) {
    return `Invalid higher size bound: "${filter.higherBoundarySize}"`;
  }
  if (hasLowerSize && hasHigherSize && lowerSize > higherSize) {
    return 'Lower size bound cannot exceed higher size bound';
  }

  // 3. Resolution bounds
  const hasMinW = isNonEmpty(filter.minWidth);
  const hasMaxW = isNonEmpty(filter.maxWidth);
  const minW = hasMinW ? parseNonNegativeNumber(filter.minWidth) : NaN;
  const maxW = hasMaxW ? parseNonNegativeNumber(filter.maxWidth) : NaN;
  if (hasMinW && !Number.isFinite(minW)) {
    return `Invalid minimum width: "${filter.minWidth}"`;
  }
  if (hasMaxW && !Number.isFinite(maxW)) {
    return `Invalid maximum width: "${filter.maxWidth}"`;
  }
  if (hasMinW && hasMaxW && minW > maxW) {
    return 'Minimum width cannot exceed maximum width';
  }

  const hasMinH = isNonEmpty(filter.minHeight);
  const hasMaxH = isNonEmpty(filter.maxHeight);
  const minH = hasMinH ? parseNonNegativeNumber(filter.minHeight) : NaN;
  const maxH = hasMaxH ? parseNonNegativeNumber(filter.maxHeight) : NaN;
  if (hasMinH && !Number.isFinite(minH)) {
    return `Invalid minimum height: "${filter.minHeight}"`;
  }
  if (hasMaxH && !Number.isFinite(maxH)) {
    return `Invalid maximum height: "${filter.maxHeight}"`;
  }
  if (hasMinH && hasMaxH && minH > maxH) {
    return 'Minimum height cannot exceed maximum height';
  }

  // 4. Duration bounds
  const hasMinDur = isNonEmpty(filter.minDuration);
  const hasMaxDur = isNonEmpty(filter.maxDuration);
  const minDur = hasMinDur ? parseDurationMs(filter.minDuration) : NaN;
  const maxDur = hasMaxDur ? parseDurationMs(filter.maxDuration) : NaN;
  if (hasMinDur && !Number.isFinite(minDur)) {
    return `Invalid minimum duration: "${filter.minDuration}"`;
  }
  if (hasMaxDur && !Number.isFinite(maxDur)) {
    return `Invalid maximum duration: "${filter.maxDuration}"`;
  }
  if (hasMinDur && hasMaxDur && minDur > maxDur) {
    return 'Minimum duration cannot exceed maximum duration';
  }

  // 5. GPS bounding box (west > east is valid and represents an antimeridian crossing)
  const hasSouth = isNonEmpty(filter.boundSouth);
  const hasWest = isNonEmpty(filter.boundWest);
  const hasNorth = isNonEmpty(filter.boundNorth);
  const hasEast = isNonEmpty(filter.boundEast);
  const anyGpsBound = hasSouth || hasWest || hasNorth || hasEast;

  if (anyGpsBound) {
    if (!(hasSouth && hasWest && hasNorth && hasEast)) {
      return 'GPS bounding box requires all four bounds (south, west, north, east)';
    }
    const south = parseFiniteNumber(filter.boundSouth);
    const west = parseFiniteNumber(filter.boundWest);
    const north = parseFiniteNumber(filter.boundNorth);
    const east = parseFiniteNumber(filter.boundEast);

    if (
      !Number.isFinite(south) ||
      !Number.isFinite(west) ||
      !Number.isFinite(north) ||
      !Number.isFinite(east)
    ) {
      return 'GPS bounding box coordinates must be finite numbers';
    }
    if (south < -90 || south > 90 || north < -90 || north > 90) {
      return 'GPS latitude bounds must be between -90 and 90';
    }
    if (west < -180 || west > 180 || east < -180 || east > 180) {
      return 'GPS longitude bounds must be between -180 and 180';
    }
    if (south > north) {
      return 'GPS south bound cannot exceed north bound';
    }
  }

  // 6. Date interval
  const hasLowerDate = isNonEmpty(filter.lowerBoundaryDate);
  const hasHigherDate = isNonEmpty(filter.higherBoundaryDate);
  const lowerDate = hasLowerDate ? parseDateBoundary(filter.lowerBoundaryDate, false) : NaN;
  const higherDate = hasHigherDate ? parseDateBoundary(filter.higherBoundaryDate, true) : NaN;

  if (hasLowerDate && !Number.isFinite(lowerDate)) {
    return `Invalid lower boundary date: "${filter.lowerBoundaryDate}"`;
  }
  if (hasHigherDate && !Number.isFinite(higherDate)) {
    return `Invalid higher boundary date: "${filter.higherBoundaryDate}"`;
  }
  if (hasLowerDate && hasHigherDate && lowerDate > higherDate) {
    return 'Lower boundary date cannot be after higher boundary date';
  }

  return null;
}

export interface CompileFilterOptions {
  applyDateFilter?: boolean;
  excludedDedupKeys?: ReadonlySet<string>;
}

/**
 * Compiles all active filter constraints ONCE into a single fused predicate function
 * with zero per-item regex compilation, string parsing, or intermediate array allocations.
 *
 * Preserves GPTK edge-case semantics:
 * - Unknown `takesUpSpace`, `isOriginalQuality`, `size`, `resWidth`, `resHeight`, `duration`
 *   never match strict filter bounds.
 * - Antimeridian crossing boxes (`west > east`) match `lng >= west || lng <= east`.
 * - Microdegree GPS coordinates (`|v| > 360`) are converted via `v / 1e7`.
 */
export function compileFilterPredicate(
  filter: Filter,
  options?: CompileFilterOptions
): (item: MediaItem) => boolean {
  const applyDateFilter = options?.applyDateFilter !== false;
  const excludedDedupKeys =
    options?.excludedDedupKeys && options.excludedDedupKeys.size > 0
      ? options.excludedDedupKeys
      : null;

  // Date filter
  const rawLowerDate = applyDateFilter
    ? parseDateBoundary(filter.lowerBoundaryDate, false)
    : NaN;
  const rawHigherDate = applyDateFilter
    ? parseDateBoundary(filter.higherBoundaryDate, true)
    : NaN;
  const hasLowerDate = Number.isFinite(rawLowerDate);
  const hasHigherDate = Number.isFinite(rawHigherDate);
  const hasDateFilter = hasLowerDate || hasHigherDate;
  const useUploadedDate = filter.dateType === 'uploaded';
  const excludeDateInterval = filter.intervalType === 'exclude';

  // Size bounds
  const lowerSize = parseHumanSize(filter.lowerBoundarySize);
  const higherSize = parseHumanSize(filter.higherBoundarySize);
  const hasLowerSize = Number.isFinite(lowerSize);
  const hasHigherSize = Number.isFinite(higherSize);
  const hasSizeFilter = hasLowerSize || hasHigherSize;

  // Resolution bounds
  const minW = parseNonNegativeNumber(filter.minWidth);
  const maxW = parseNonNegativeNumber(filter.maxWidth);
  const hasMinW = Number.isFinite(minW);
  const hasMaxW = Number.isFinite(maxW);
  const hasWidthFilter = hasMinW || hasMaxW;

  const minH = parseNonNegativeNumber(filter.minHeight);
  const maxH = parseNonNegativeNumber(filter.maxHeight);
  const hasMinH = Number.isFinite(minH);
  const hasMaxH = Number.isFinite(maxH);
  const hasHeightFilter = hasMinH || hasMaxH;

  // Duration bounds (ms)
  const minDur = parseDurationMs(filter.minDuration);
  const maxDur = parseDurationMs(filter.maxDuration);
  const hasMinDur = Number.isFinite(minDur);
  const hasMaxDur = Number.isFinite(maxDur);
  const hasDurationFilter = hasMinDur || hasMaxDur;

  // Enum & boolean flags
  const mediaType = filter.type;
  const quality = filter.quality;
  const space = filter.space;
  const owned = filter.owned;
  const archived = filter.archived;
  const favorite = filter.favorite;
  const excludeFavorites = isTruthyFlag(filter.excludeFavorites);
  const uploadStatus = filter.uploadStatus;
  const hasLocation = filter.hasLocation;
  const excludeShared = isTruthyFlag(filter.excludeShared);

  // GPS bounding box
  const south = parseFiniteNumber(filter.boundSouth);
  const west = parseFiniteNumber(filter.boundWest);
  const north = parseFiniteNumber(filter.boundNorth);
  const east = parseFiniteNumber(filter.boundEast);
  const hasGpsBox =
    Number.isFinite(south) &&
    Number.isFinite(west) &&
    Number.isFinite(north) &&
    Number.isFinite(east);
  const crossesAntimeridian = hasGpsBox && west > east;
  const needsGeoCoords = hasLocation !== undefined || hasGpsBox;

  // Pre-compiled regexes
  const fileNameRe = isNonEmpty(filter.fileNameRegex)
    ? new RegExp(filter.fileNameRegex, 'i')
    : null;
  const fileNameExclude = filter.fileNameMatchType === 'exclude';

  const descRe = isNonEmpty(filter.descriptionRegex)
    ? new RegExp(filter.descriptionRegex, 'i')
    : null;
  const descExclude = filter.descriptionMatchType === 'exclude';

  // Album sets (applied when item carries sourceAlbumMediaKey)
  const albumsIncludeSet = normalizeAlbumKeySet(filter.albumsInclude);
  const albumsExcludeSet = normalizeAlbumKeySet(filter.albumsExclude);
  const hasAlbumKeyFilter = albumsIncludeSet !== null || albumsExcludeSet !== null;

  const hasAnyCheck =
    excludedDedupKeys !== null ||
    hasDateFilter ||
    hasSizeFilter ||
    hasWidthFilter ||
    hasHeightFilter ||
    hasDurationFilter ||
    mediaType !== undefined ||
    quality !== undefined ||
    space !== undefined ||
    owned !== undefined ||
    archived !== undefined ||
    favorite !== undefined ||
    excludeFavorites ||
    uploadStatus !== undefined ||
    needsGeoCoords ||
    excludeShared ||
    fileNameRe !== null ||
    descRe !== null ||
    hasAlbumKeyFilter;

  if (!hasAnyCheck) {
    return () => true;
  }

  return (item: MediaItem): boolean => {
    if (excludedDedupKeys !== null && item.dedupKey && excludedDedupKeys.has(item.dedupKey)) {
      return false;
    }

    if (excludeFavorites && item.isFavorite === true) {
      return false;
    }

    if (excludeShared && item.sourceAlbumIsShared === true) {
      return false;
    }

    if (favorite !== undefined) {
      const isFav = Boolean(item.isFavorite);
      if (favorite === 'true' ? !isFav : isFav) return false;
    }

    if (archived !== undefined) {
      const isArch = Boolean(item.isArchived);
      if (archived === 'true' ? !isArch : isArch) return false;
    }

    if (owned !== undefined) {
      const isOwn = Boolean(item.isOwned);
      if (owned === 'true' ? !isOwn : isOwn) return false;
    }

    if (uploadStatus !== undefined) {
      const isPartial = Boolean(item.isPartialUpload);
      if (uploadStatus === 'partial' ? !isPartial : isPartial) return false;
    }

    if (mediaType !== undefined) {
      const isVideo = typeof item.duration === 'number' && item.duration > 0;
      const isLive = Boolean(item.isLivePhoto);
      if (mediaType === 'video') {
        if (!isVideo) return false;
      } else if (mediaType === 'live') {
        if (!isLive) return false;
      } else {
        // 'image': neither video nor live photo
        if (isVideo || isLive) return false;
      }
    }

    // Strict GPTK semantics: unknown (null/undefined) never matches strict quality or space bounds
    if (quality !== undefined) {
      if (quality === 'original') {
        if (item.isOriginalQuality !== true) return false;
      } else {
        if (item.isOriginalQuality !== false) return false;
      }
    }

    if (space !== undefined) {
      if (space === 'consuming') {
        if (item.takesUpSpace !== true) return false;
      } else {
        if (item.takesUpSpace !== false) return false;
      }
    }

    if (hasDateFilter) {
      const ts = useUploadedDate ? item.creationTimestamp : item.timestamp;
      if (typeof ts !== 'number' || !Number.isFinite(ts)) {
        return false;
      }
      const inInterval =
        (!hasLowerDate || ts >= rawLowerDate) && (!hasHigherDate || ts <= rawHigherDate);
      if (excludeDateInterval ? inInterval : !inInterval) {
        return false;
      }
    }

    if (hasSizeFilter) {
      const size = item.size;
      if (typeof size !== 'number' || !Number.isFinite(size)) {
        return false;
      }
      if (hasLowerSize && size < lowerSize) return false;
      if (hasHigherSize && size > higherSize) return false;
    }

    if (hasWidthFilter) {
      const w = item.resWidth;
      if (typeof w !== 'number' || !Number.isFinite(w)) {
        return false;
      }
      if (hasMinW && w < minW) return false;
      if (hasMaxW && w > maxW) return false;
    }

    if (hasHeightFilter) {
      const h = item.resHeight;
      if (typeof h !== 'number' || !Number.isFinite(h)) {
        return false;
      }
      if (hasMinH && h < minH) return false;
      if (hasMaxH && h > maxH) return false;
    }

    if (hasDurationFilter) {
      const dur = item.duration;
      if (typeof dur !== 'number' || !Number.isFinite(dur)) {
        return false;
      }
      if (hasMinDur && dur < minDur) return false;
      if (hasMaxDur && dur > maxDur) return false;
    }

    if (needsGeoCoords) {
      const coords = item.geoLocation?.coordinates;
      const validCoords =
        Array.isArray(coords) &&
        coords.length >= 2 &&
        typeof coords[0] === 'number' &&
        typeof coords[1] === 'number' &&
        Number.isFinite(coords[0]) &&
        Number.isFinite(coords[1]);

      if (hasLocation !== undefined) {
        if (hasLocation === 'true' ? !validCoords : validCoords) {
          return false;
        }
      }

      if (hasGpsBox) {
        if (!validCoords) return false;
        const rawLat = coords[0];
        const rawLng = coords[1];
        const lat = Math.abs(rawLat) > 360 ? rawLat / 1e7 : rawLat;
        const lng = Math.abs(rawLng) > 360 ? rawLng / 1e7 : rawLng;

        if (lat < south || lat > north) return false;
        if (crossesAntimeridian) {
          if (lng < west && lng > east) return false;
        } else {
          if (lng < west || lng > east) return false;
        }
      }
    }

    if (fileNameRe !== null) {
      const matched = fileNameRe.test(item.fileName ?? '');
      if (fileNameExclude ? matched : !matched) {
        return false;
      }
    }

    if (descRe !== null) {
      const text = item.descriptionFull ?? item.descriptionShort ?? '';
      const matched = descRe.test(text);
      if (descExclude ? matched : !matched) {
        return false;
      }
    }

    if (hasAlbumKeyFilter && item.sourceAlbumMediaKey !== undefined) {
      if (albumsIncludeSet !== null && !albumsIncludeSet.has(item.sourceAlbumMediaKey)) {
        return false;
      }
      if (albumsExcludeSet !== null && albumsExcludeSet.has(item.sourceAlbumMediaKey)) {
        return false;
      }
    }

    return true;
  };
}

/**
 * Filters `items` in a single pass using a pre-compiled fused predicate,
 * allocating zero intermediate arrays.
 */
export function filterMediaSinglePass(
  items: MediaItem[],
  filter: Filter,
  options?: CompileFilterOptions
): MediaItem[] {
  const predicate = compileFilterPredicate(filter, options);
  const result: MediaItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (predicate(item)) {
      result.push(item);
    }
  }
  return result;
}

function getQuotaBytes(item: MediaItem): number {
  if (item.takesUpSpace === false) return 0;
  if (typeof item.spaceTaken === 'number' && Number.isFinite(item.spaceTaken)) {
    return item.spaceTaken;
  }
  if (item.takesUpSpace === true && typeof item.size === 'number' && Number.isFinite(item.size)) {
    return item.size;
  }
  return -1;
}

/**
 * Returns a sorted shallow copy of `items` according to `filter.sortBy`
 * or legacy `filter.sortBySize: 'true'`.
 */
export function sortMediaItems(items: MediaItem[], filter: Filter): MediaItem[] {
  const effectiveSort: SortMode | null =
    filter.sortBy ?? (isTruthyFlag(filter.sortBySize) ? 'size-desc' : null);

  const copy = items.slice();
  if (!effectiveSort) {
    return copy;
  }

  switch (effectiveSort) {
    case 'date-desc':
      copy.sort((a, b) => {
        const diff = (b.timestamp ?? 0) - (a.timestamp ?? 0);
        return diff !== 0 ? diff : a.mediaKey.localeCompare(b.mediaKey);
      });
      break;

    case 'date-asc':
      copy.sort((a, b) => {
        const diff = (a.timestamp ?? 0) - (b.timestamp ?? 0);
        return diff !== 0 ? diff : a.mediaKey.localeCompare(b.mediaKey);
      });
      break;

    case 'size-desc':
      copy.sort((a, b) => {
        const sa = typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : -1;
        const sb = typeof b.size === 'number' && Number.isFinite(b.size) ? b.size : -1;
        const diff = sb - sa;
        return diff !== 0 ? diff : (b.timestamp ?? 0) - (a.timestamp ?? 0);
      });
      break;

    case 'size-asc':
      copy.sort((a, b) => {
        const sa =
          typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : Number.MAX_SAFE_INTEGER;
        const sb =
          typeof b.size === 'number' && Number.isFinite(b.size) ? b.size : Number.MAX_SAFE_INTEGER;
        const diff = sa - sb;
        return diff !== 0 ? diff : (a.timestamp ?? 0) - (b.timestamp ?? 0);
      });
      break;

    case 'quota-desc':
      copy.sort((a, b) => {
        const qa = getQuotaBytes(a);
        const qb = getQuotaBytes(b);
        if (qb !== qa) return qb - qa;
        const sa = typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : -1;
        const sb = typeof b.size === 'number' && Number.isFinite(b.size) ? b.size : -1;
        return sb - sa;
      });
      break;

    case 'name-asc':
      copy.sort((a, b) => {
        const na = a.fileName ?? '';
        const nb = b.fileName ?? '';
        if (na.length === 0 && nb.length > 0) return 1;
        if (nb.length === 0 && na.length > 0) return -1;
        const cmp = na.localeCompare(nb, undefined, { sensitivity: 'base', numeric: true });
        return cmp !== 0 ? cmp : a.mediaKey.localeCompare(b.mediaKey);
      });
      break;
  }

  return copy;
}
