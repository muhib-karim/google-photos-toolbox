import type { Filter, MediaItem, SortMode } from '../types';
import { normalizeGeoCoordinates } from './geo';
import { errorMessage } from './shared';

const SIZE_UNITS: Readonly<Record<string, number>> = {
  '': 1, b: 1, byte: 1, bytes: 1,
  k: 1_000, kb: 1_000, m: 1_000_000, mb: 1_000_000, g: 1_000_000_000, gb: 1_000_000_000, t: 1_000_000_000_000, tb: 1_000_000_000_000,
  kib: 1_024, mib: 1_048_576, gib: 1_073_741_824, tib: 1_099_511_627_776,
};
const DURATION_UNITS: Readonly<Record<string, number>> = {
  '': 1_000, ms: 1, s: 1_000, sec: 1_000, secs: 1_000, m: 60_000, min: 60_000, mins: 60_000, h: 3_600_000, hr: 3_600_000, hrs: 3_600_000,
};
const UNIT_RE = /^(\d+(?:\.\d+)?)\s*([a-zA-Z]*)$/;
const NUMERIC_RE = /^[+-]?\d+(?:\.\d+)?$/;

const isNonEmpty = (v: string | undefined): v is string => typeof v === 'string' && v.trim().length > 0;
const isTruthy = (v: string | undefined): boolean =>
  isNonEmpty(v) && !['false', '0', 'no'].includes(v.trim().toLowerCase());

function parseScaled(input: string | undefined, units: Readonly<Record<string, number>>): number {
  if (!isNonEmpty(input)) return NaN;
  const m = UNIT_RE.exec(input.trim());
  if (!m) return NaN;
  const n = Number(m[1]), mult = units[m[2].toLowerCase()];
  return Number.isFinite(n) && n >= 0 && mult !== undefined ? Math.round(n * mult) : NaN;
}

export const parseHumanSize = (input?: string): number => parseScaled(input, SIZE_UNITS);
export const parseDurationMs = (input?: string): number => parseScaled(input, DURATION_UNITS);

export function parseFiniteNum(input?: string, nonNeg = false): number {
  if (!isNonEmpty(input)) return NaN;
  const t = input.trim();
  if (!NUMERIC_RE.test(t)) return NaN;
  const n = Number(t);
  return Number.isFinite(n) && (!nonNeg || n >= 0) ? n : NaN;
}

export function parseDateBound(input: string | undefined, isUpper: boolean): number {
  if (!isNonEmpty(input)) return NaN;
  const t = input.trim();
  if (/^\d{10,15}$/.test(t)) return Number(t);
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(t) ? `${t}${isUpper ? 'T23:59:59.999Z' : 'T00:00:00.000Z'}` : t);
  return Number.isFinite(ms) ? ms : NaN;
}

export function normalizeStringList(value?: string | string[]): string[] {
  if (!value) return [];
  return (Array.isArray(value) ? value : value.split(',')).map((v) => v?.trim() ?? '').filter(Boolean);
}

export function needsExtendedInfo(f: Filter): boolean {
  return Boolean(
    isNonEmpty(f.lowerBoundarySize) || isNonEmpty(f.higherBoundarySize) ||
    f.quality === 'original' || f.quality === 'storage-saver' ||
    f.space === 'consuming' || f.space === 'non-consuming' ||
    isNonEmpty(f.fileNameRegex) || isNonEmpty(f.descriptionRegex) ||
    f.exactDuplicates === true || isTruthy(f.sortBySize) ||
    (f.sortBy && ['size-desc', 'size-asc', 'quota-desc', 'name-asc'].includes(f.sortBy))
  );
}

function validateRegex(pattern: string | undefined, label: string): string | null {
  if (!isNonEmpty(pattern)) return null;
  try { new RegExp(pattern, 'i'); return null; } catch (err) { return `Invalid ${label} regex: ${errorMessage(err)}`; }
}

function validateRange(
  loRaw: string | undefined, hiRaw: string | undefined,
  parseLo: (v: string) => number, parseHi: (v: string) => number,
  loLabel: string, hiLabel: string, verb = 'exceed'
): string | null {
  const hasLo = isNonEmpty(loRaw), hasHi = isNonEmpty(hiRaw);
  const lo = hasLo ? parseLo(loRaw) : NaN, hi = hasHi ? parseHi(hiRaw) : NaN;
  if (hasLo && !Number.isFinite(lo)) return `Invalid ${loLabel}: "${loRaw}"`;
  if (hasHi && !Number.isFinite(hi)) return `Invalid ${hiLabel}: "${hiRaw}"`;
  return hasLo && hasHi && lo > hi ? `${loLabel[0].toUpperCase()}${loLabel.slice(1)} cannot ${verb} ${hiLabel}` : null;
}

export function validateFilter(f: Filter): string | null {
  const nonNeg = (v: string): number => parseFiniteNum(v, true);
  const err =
    validateRegex(f.fileNameRegex, 'file name') ??
    validateRegex(f.descriptionRegex, 'description') ??
    validateRange(f.lowerBoundarySize, f.higherBoundarySize, parseHumanSize, parseHumanSize, 'lower size bound', 'higher size bound') ??
    validateRange(f.minWidth, f.maxWidth, nonNeg, nonNeg, 'minimum width', 'maximum width') ??
    validateRange(f.minHeight, f.maxHeight, nonNeg, nonNeg, 'minimum height', 'maximum height') ??
    validateRange(f.minDuration, f.maxDuration, parseDurationMs, parseDurationMs, 'minimum duration', 'maximum duration');
  if (err) return err;

  const boxRaw = [f.boundSouth, f.boundWest, f.boundNorth, f.boundEast];
  const boxPresent = boxRaw.map(isNonEmpty);
  if (boxPresent.some(Boolean)) {
    if (!boxPresent.every(Boolean)) return 'GPS bounding box requires all four bounds (south, west, north, east)';
    const [s, w, n, e] = boxRaw.map((v) => parseFiniteNum(v));
    if (![s, w, n, e].every(Number.isFinite)) return 'GPS bounding box coordinates must be finite numbers';
    if (s < -90 || s > 90 || n < -90 || n > 90) return 'GPS latitude bounds must be between -90 and 90';
    if (w < -180 || w > 180 || e < -180 || e > 180) return 'GPS longitude bounds must be between -180 and 180';
    if (s > n) return 'GPS south bound cannot exceed north bound';
  }

  return validateRange(
    f.lowerBoundaryDate, f.higherBoundaryDate,
    (v) => parseDateBound(v, false), (v) => parseDateBound(v, true),
    'lower boundary date', 'higher boundary date', 'be after'
  );
}

export interface CompileFilterOptions { applyDateFilter?: boolean; excludedDedupKeys?: ReadonlySet<string>; }

const inRange = (val: number | undefined, min: number, max: number): boolean =>
  typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max;

const matchBool = (filterVal: string | undefined, truthy: string, actual: boolean | undefined): boolean =>
  filterVal === undefined || (filterVal === truthy ? Boolean(actual) : !actual);

const bounds = (lo: number, hi: number): [boolean, number, number] => [
  Number.isFinite(lo) || Number.isFinite(hi),
  Number.isFinite(lo) ? lo : -Infinity,
  Number.isFinite(hi) ? hi : Infinity,
];

/** Compiles all active filter constraints once into a zero-allocation fused predicate. */
export function compileFilterPredicate(filter: Filter, options?: CompileFilterOptions): (item: MediaItem) => boolean {
  const applyDate = options?.applyDateFilter !== false;
  const excludedDedup = options?.excludedDedupKeys?.size ? options.excludedDedupKeys : null;
  const [hasDate, loDate, hiDate] = bounds(
    applyDate ? parseDateBound(filter.lowerBoundaryDate, false) : NaN,
    applyDate ? parseDateBound(filter.higherBoundaryDate, true) : NaN
  );
  const [hasSize, minSize, maxSize] = bounds(parseHumanSize(filter.lowerBoundarySize), parseHumanSize(filter.higherBoundarySize));
  const [hasW, minW, maxW] = bounds(parseFiniteNum(filter.minWidth, true), parseFiniteNum(filter.maxWidth, true));
  const [hasH, minH, maxH] = bounds(parseFiniteNum(filter.minHeight, true), parseFiniteNum(filter.maxHeight, true));
  const [hasDur, minDur, maxDur] = bounds(parseDurationMs(filter.minDuration), parseDurationMs(filter.maxDuration));

  const useUploaded = filter.dateType === 'uploaded';
  const excludeDate = filter.intervalType === 'exclude';
  const { type: mediaType, quality, space, owned, archived, favorite, uploadStatus, hasLocation } = filter;
  const excludeFav = isTruthy(filter.excludeFavorites);
  const excludeShared = isTruthy(filter.excludeShared);

  const south = parseFiniteNum(filter.boundSouth), west = parseFiniteNum(filter.boundWest);
  const north = parseFiniteNum(filter.boundNorth), east = parseFiniteNum(filter.boundEast);
  const hasGpsBox = Number.isFinite(south) && Number.isFinite(west) && Number.isFinite(north) && Number.isFinite(east);
  const crossesAnti = hasGpsBox && west > east;
  const needsGeo = hasLocation !== undefined || hasGpsBox;

  const fileRe = isNonEmpty(filter.fileNameRegex) ? new RegExp(filter.fileNameRegex, 'i') : null;
  const fileExcl = filter.fileNameMatchType === 'exclude';
  const descRe = isNonEmpty(filter.descriptionRegex) ? new RegExp(filter.descriptionRegex, 'i') : null;
  const descExcl = filter.descriptionMatchType === 'exclude';

  const albIncList = normalizeStringList(filter.albumsInclude);
  const albExcList = normalizeStringList(filter.albumsExclude);
  const albInc = albIncList.length > 0 ? new Set(albIncList) : null;
  const albExc = albExcList.length > 0 ? new Set(albExcList) : null;
  const hasAlb = albInc !== null || albExc !== null;

  if (
    !excludedDedup && !hasDate && !hasSize && !hasW && !hasH && !hasDur &&
    mediaType === undefined && quality === undefined && space === undefined &&
    owned === undefined && archived === undefined && favorite === undefined &&
    !excludeFav && uploadStatus === undefined && !needsGeo && !excludeShared &&
    !fileRe && !descRe && !hasAlb
  ) return () => true;

  return (item: MediaItem): boolean => {
    if (excludedDedup && item.dedupKey && excludedDedup.has(item.dedupKey)) return false;
    if (excludeFav && item.isFavorite === true) return false;
    if (excludeShared && item.sourceAlbumIsShared === true) return false;
    if (!matchBool(favorite, 'true', item.isFavorite)) return false;
    if (!matchBool(archived, 'true', item.isArchived)) return false;
    if (!matchBool(owned, 'true', item.isOwned)) return false;
    if (!matchBool(uploadStatus, 'partial', item.isPartialUpload)) return false;

    if (mediaType !== undefined) {
      const isVid = typeof item.duration === 'number' && item.duration > 0;
      const isLive = Boolean(item.isLivePhoto);
      if (mediaType === 'video' ? !isVid : mediaType === 'live' ? !isLive : isVid || isLive) return false;
    }

    if (quality !== undefined && item.isOriginalQuality !== (quality === 'original')) return false;
    if (space !== undefined && item.takesUpSpace !== (space === 'consuming')) return false;

    if (hasDate) {
      const ts = useUploaded ? item.creationTimestamp : item.timestamp;
      if (typeof ts !== 'number' || !Number.isFinite(ts)) return false;
      const inside = ts >= loDate && ts <= hiDate;
      if (excludeDate ? inside : !inside) return false;
    }

    if (hasSize && !inRange(item.size, minSize, maxSize)) return false;
    if (hasW && !inRange(item.resWidth, minW, maxW)) return false;
    if (hasH && !inRange(item.resHeight, minH, maxH)) return false;
    if (hasDur && !inRange(item.duration, minDur, maxDur)) return false;

    if (needsGeo) {
      const coords = normalizeGeoCoordinates(item.geoLocation?.coordinates);
      if (!matchBool(hasLocation, 'true', coords !== null)) return false;
      if (hasGpsBox) {
        if (!coords) return false;
        const [lat, lng] = coords;
        if (lat < south || lat > north) return false;
        if (crossesAnti ? lng < west && lng > east : lng < west || lng > east) return false;
      }
    }

    if (fileRe && (fileRe.test(item.fileName ?? '') === fileExcl)) return false;
    if (descRe && (descRe.test(item.descriptionFull ?? item.descriptionShort ?? '') === descExcl)) return false;

    if (hasAlb && item.sourceAlbumMediaKey !== undefined) {
      if (albInc && !albInc.has(item.sourceAlbumMediaKey)) return false;
      if (albExc && albExc.has(item.sourceAlbumMediaKey)) return false;
    }
    return true;
  };
}

export function filterMediaSinglePass(items: MediaItem[], filter: Filter, options?: CompileFilterOptions): MediaItem[] {
  const pred = compileFilterPredicate(filter, options);
  const out: MediaItem[] = [];
  for (let i = 0; i < items.length; i++) if (pred(items[i])) out.push(items[i]);
  return out;
}

const finiteOr = (v: number | undefined, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

const quotaBytes = (item: MediaItem): number =>
  item.takesUpSpace === false
    ? 0
    : typeof item.spaceTaken === 'number' && Number.isFinite(item.spaceTaken)
      ? item.spaceTaken
      : item.takesUpSpace === true && typeof item.size === 'number' && Number.isFinite(item.size)
        ? item.size
        : -1;

const SORT_COMPARATORS: Record<SortMode, (a: MediaItem, b: MediaItem) => number> = {
  'date-desc': (a, b) => ((b.timestamp ?? 0) - (a.timestamp ?? 0)) || a.mediaKey.localeCompare(b.mediaKey),
  'date-asc': (a, b) => ((a.timestamp ?? 0) - (b.timestamp ?? 0)) || a.mediaKey.localeCompare(b.mediaKey),
  'size-desc': (a, b) => (finiteOr(b.size, -1) - finiteOr(a.size, -1)) || ((b.timestamp ?? 0) - (a.timestamp ?? 0)),
  'size-asc': (a, b) => (finiteOr(a.size, Number.MAX_SAFE_INTEGER) - finiteOr(b.size, Number.MAX_SAFE_INTEGER)) || ((a.timestamp ?? 0) - (b.timestamp ?? 0)),
  'quota-desc': (a, b) => (quotaBytes(b) - quotaBytes(a)) || (finiteOr(b.size, -1) - finiteOr(a.size, -1)),
  'name-asc': (a, b) => {
    const na = a.fileName ?? '', nb = b.fileName ?? '';
    if (!na && nb) return 1;
    if (!nb && na) return -1;
    return na.localeCompare(nb, undefined, { sensitivity: 'base', numeric: true }) || a.mediaKey.localeCompare(b.mediaKey);
  },
};

export function sortMediaItems(items: MediaItem[], filter: Filter): MediaItem[] {
  const mode: SortMode | null = filter.sortBy ?? (isTruthy(filter.sortBySize) ? 'size-desc' : null);
  const copy = items.slice();
  return mode ? copy.sort(SORT_COMPARATORS[mode]) : copy;
}
