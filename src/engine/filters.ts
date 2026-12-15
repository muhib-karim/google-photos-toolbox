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

const UNIT_RE = /^(\d+(?:\.\d+)?)\s*([a-zA-Z]*)$/;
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

function parseScaledNumber(
  input: string | undefined,
  units: Readonly<Record<string, number>>
): number {
  if (!isNonEmpty(input)) return NaN;
  const match = UNIT_RE.exec(input.trim());
  if (!match) return NaN;

  const numeric = Number(match[1]);
  const multiplier = units[match[2].toLowerCase()];
  if (!Number.isFinite(numeric) || numeric < 0 || multiplier === undefined) return NaN;

  return Math.round(numeric * multiplier);
}

/**
 * Parses raw byte strings ("1048576") and human-readable size strings
 * ("10MB", "500 KB", "1.5GB", "2 GiB") into integer bytes.
 *
 * SI decimal units (KB/MB/GB/TB) use powers of 1000; IEC binary units
 * (KiB/MiB/GiB/TiB) use powers of 1024. Returns `NaN` on blank or invalid input.
 */
export function parseHumanSize(input?: string): number {
  return parseScaledNumber(input, SIZE_UNIT_MULTIPLIERS);
}

/**
 * Parses duration strings into milliseconds to match `MediaItem.duration` (ms).
 * Bare numeric values are treated as seconds (e.g. `"30"` -> `30000`).
 * Supports explicit suffixes: `ms`, `s`/`sec`, `m`/`min`, `h`/`hr`.
 * Returns `NaN` on blank or invalid input.
 */
export function parseDurationMs(input?: string): number {
  return parseScaledNumber(input, DURATION_UNIT_MULTIPLIERS);
}

function parseFiniteNumber(input?: string, nonNegative = false): number {
  if (!isNonEmpty(input)) return NaN;
  const trimmed = input.trim();
  if (!NUMERIC_RE.test(trimmed)) return NaN;
  const num = Number(trimmed);
  return Number.isFinite(num) && (!nonNegative || num >= 0) ? num : NaN;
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

/**
 * Normalizes a string (comma-separated) or string array into trimmed, non-empty strings.
 */
export function normalizeStringList(value?: string | string[]): string[] {
  if (!value) return [];
  const raw = Array.isArray(value) ? value : value.split(',');
  return raw.map((v) => v?.trim() ?? '').filter(Boolean);
}

function normalizeAlbumKeySet(input: string | string[] | undefined): ReadonlySet<string> | null {
  const keys = normalizeStringList(input);
  return keys.length > 0 ? new Set(keys) : null;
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

function validateRegex(pattern: string | undefined, label: string): string | null {
  if (!isNonEmpty(pattern)) return null;
  try {
    new RegExp(pattern, 'i');
    return null;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return `Invalid ${label} regex: ${reason}`;
  }
}

function validateRange(
  lowRaw: string | undefined,
  highRaw: string | undefined,
  parseLow: (raw: string) => number,
  parseHigh: (raw: string) => number,
  lowLabel: string,
  highLabel: string,
  invertedVerb = 'exceed'
): string | null {
  const hasLow = isNonEmpty(lowRaw);
  const hasHigh = isNonEmpty(highRaw);
  const low = hasLow ? parseLow(lowRaw) : NaN;
  const high = hasHigh ? parseHigh(highRaw) : NaN;
  if (hasLow && !Number.isFinite(low)) return `Invalid ${lowLabel}: "${lowRaw}"`;
  if (hasHigh && !Number.isFinite(high)) return `Invalid ${highLabel}: "${highRaw}"`;
  if (hasLow && hasHigh && low > high) {
    return `${lowLabel[0].toUpperCase()}${lowLabel.slice(1)} cannot ${invertedVerb} ${highLabel}`;
  }
  return null;
}

/**
 * Validates regexes, size bounds, resolution bounds, duration bounds,
 * GPS bounding box (allowing antimeridian crossing where west > east),
 * and date interval. Returns `null` if valid, or a human-readable error message.
 */
export function validateFilter(filter: Filter): string | null {
  const parseNonNeg = (v: string): number => parseFiniteNumber(v, true);

  // 1-4. Regexes, size, resolution, and duration bounds
  const earlyError =
    validateRegex(filter.fileNameRegex, 'file name') ??
    validateRegex(filter.descriptionRegex, 'description') ??
    validateRange(
      filter.lowerBoundarySize,
      filter.higherBoundarySize,
      parseHumanSize,
      parseHumanSize,
      'lower size bound',
      'higher size bound'
    ) ??
    validateRange(
      filter.minWidth,
      filter.maxWidth,
      parseNonNeg,
      parseNonNeg,
      'minimum width',
      'maximum width'
    ) ??
    validateRange(
      filter.minHeight,
      filter.maxHeight,
      parseNonNeg,
      parseNonNeg,
      'minimum height',
      'maximum height'
    ) ??
    validateRange(
      filter.minDuration,
      filter.maxDuration,
      parseDurationMs,
      parseDurationMs,
      'minimum duration',
      'maximum duration'
    );
  if (earlyError) return earlyError;

  // 5. GPS bounding box (west > east is valid and represents an antimeridian crossing)
  const hasSouth = isNonEmpty(filter.boundSouth);
  const hasWest = isNonEmpty(filter.boundWest);
  const hasNorth = isNonEmpty(filter.boundNorth);
  const hasEast = isNonEmpty(filter.boundEast);

  if (hasSouth || hasWest || hasNorth || hasEast) {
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
  return validateRange(
    filter.lowerBoundaryDate,
    filter.higherBoundaryDate,
    (v) => parseDateBoundary(v, false),
    (v) => parseDateBoundary(v, true),
    'lower boundary date',
    'higher boundary date',
    'be after'
  );
}

export interface CompileFilterOptions {
  applyDateFilter?: boolean;
  excludedDedupKeys?: ReadonlySet<string>;
}

function inRange(val: number | undefined, min: number, max: number): boolean {
  return typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max;
}

function matchBool(
  filterVal: string | undefined,
  truthyToken: string,
  actual: boolean | undefined
): boolean {
  if (filterVal === undefined) return true;
  const flag = Boolean(actual);
  return filterVal === truthyToken ? flag : !flag;
}

function parseBounds(low: number, high: number): [boolean, number, number] {
  const hasLow = Number.isFinite(low);
  const hasHigh = Number.isFinite(high);
  return [hasLow || hasHigh, hasLow ? low : -Infinity, hasHigh ? high : Infinity];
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

  // Date, size, resolution, and duration bounds
  const [hasDateFilter, lowerDate, higherDate] = parseBounds(
    applyDateFilter ? parseDateBoundary(filter.lowerBoundaryDate, false) : NaN,
    applyDateFilter ? parseDateBoundary(filter.higherBoundaryDate, true) : NaN
  );
  const useUploadedDate = filter.dateType === 'uploaded';
  const excludeDateInterval = filter.intervalType === 'exclude';

  const [hasSizeFilter, minSize, maxSize] = parseBounds(
    parseHumanSize(filter.lowerBoundarySize),
    parseHumanSize(filter.higherBoundarySize)
  );
  const [hasWidthFilter, minW, maxW] = parseBounds(
    parseFiniteNumber(filter.minWidth, true),
    parseFiniteNumber(filter.maxWidth, true)
  );
  const [hasHeightFilter, minH, maxH] = parseBounds(
    parseFiniteNumber(filter.minHeight, true),
    parseFiniteNumber(filter.maxHeight, true)
  );
  const [hasDurationFilter, minDur, maxDur] = parseBounds(
    parseDurationMs(filter.minDuration),
    parseDurationMs(filter.maxDuration)
  );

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

    if (excludeFavorites && item.isFavorite === true) return false;
    if (excludeShared && item.sourceAlbumIsShared === true) return false;

    if (!matchBool(favorite, 'true', item.isFavorite)) return false;
    if (!matchBool(archived, 'true', item.isArchived)) return false;
    if (!matchBool(owned, 'true', item.isOwned)) return false;
    if (!matchBool(uploadStatus, 'partial', item.isPartialUpload)) return false;

    if (mediaType !== undefined) {
      const isVideo = typeof item.duration === 'number' && item.duration > 0;
      const isLive = Boolean(item.isLivePhoto);
      if (mediaType === 'video') {
        if (!isVideo) return false;
      } else if (mediaType === 'live') {
        if (!isLive) return false;
      } else if (isVideo || isLive) {
        // 'image': neither video nor live photo
        return false;
      }
    }

    // Strict GPTK semantics: unknown (null/undefined) never matches strict quality or space bounds
    if (quality !== undefined && item.isOriginalQuality !== (quality === 'original')) {
      return false;
    }
    if (space !== undefined && item.takesUpSpace !== (space === 'consuming')) {
      return false;
    }

    if (hasDateFilter) {
      const ts = useUploadedDate ? item.creationTimestamp : item.timestamp;
      if (typeof ts !== 'number' || !Number.isFinite(ts)) return false;
      const inInterval = ts >= lowerDate && ts <= higherDate;
      if (excludeDateInterval ? inInterval : !inInterval) return false;
    }

    if (hasSizeFilter && !inRange(item.size, minSize, maxSize)) return false;
    if (hasWidthFilter && !inRange(item.resWidth, minW, maxW)) return false;
    if (hasHeightFilter && !inRange(item.resHeight, minH, maxH)) return false;
    if (hasDurationFilter && !inRange(item.duration, minDur, maxDur)) return false;

    if (needsGeoCoords) {
      const coords = item.geoLocation?.coordinates;
      let validCoords = false;
      let lat = 0;
      let lng = 0;

      if (Array.isArray(coords) && coords.length >= 2) {
        const rawLat = coords[0];
        const rawLng = coords[1];
        if (
          typeof rawLat === 'number' &&
          typeof rawLng === 'number' &&
          Number.isFinite(rawLat) &&
          Number.isFinite(rawLng)
        ) {
          const isE7 =
            Number.isInteger(rawLat) &&
            Number.isInteger(rawLng) &&
            (Math.abs(rawLat) > 1_000 || Math.abs(rawLng) > 1_000);
          lat = isE7 ? rawLat / 1e7 : rawLat;
          lng = isE7 ? rawLng / 1e7 : rawLng;
          if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) {
            validCoords = true;
          }
        }
      }

      if (!matchBool(hasLocation, 'true', validCoords)) return false;

      if (hasGpsBox) {
        if (!validCoords) return false;
        if (lat < south || lat > north) return false;
        if (crossesAntimeridian) {
          if (lng < west && lng > east) return false;
        } else if (lng < west || lng > east) {
          return false;
        }
      }
    }

    if (fileNameRe !== null) {
      const matched = fileNameRe.test(item.fileName ?? '');
      if (fileNameExclude ? matched : !matched) return false;
    }

    if (descRe !== null) {
      const text = item.descriptionFull ?? item.descriptionShort ?? '';
      const matched = descRe.test(text);
      if (descExclude ? matched : !matched) return false;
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

  const finiteOr = (v: number | undefined, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;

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
        const diff = finiteOr(b.size, -1) - finiteOr(a.size, -1);
        return diff !== 0 ? diff : (b.timestamp ?? 0) - (a.timestamp ?? 0);
      });
      break;

    case 'size-asc':
      copy.sort((a, b) => {
        const diff =
          finiteOr(a.size, Number.MAX_SAFE_INTEGER) - finiteOr(b.size, Number.MAX_SAFE_INTEGER);
        return diff !== 0 ? diff : (a.timestamp ?? 0) - (b.timestamp ?? 0);
      });
      break;

    case 'quota-desc':
      copy.sort((a, b) => {
        const qa = getQuotaBytes(a);
        const qb = getQuotaBytes(b);
        return qb !== qa ? qb - qa : finiteOr(b.size, -1) - finiteOr(a.size, -1);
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
