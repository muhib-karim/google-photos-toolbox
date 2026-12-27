import { TaskStoppedError } from '../api/batchexecute';
import type { PhotosApiClient } from '../api/client';
import type { LibraryIndexStore } from '../storage/idb-index';
import type {
  DateRestoreRow, MediaItem, ReconciliationDiffItem,
  TakeoutApplyOptions, TakeoutApplyResult, TakeoutEntry, TakeoutReconcileOptions,
  TakeoutReconciliationReport, TakeoutSourceFormat,
} from '../types';
import type { DateRestorerEngine } from './date-restorer';
import { normalizeGeoCoordinates } from './geo';
import { MAX_VALID_DATE_MS, asTrimmedString, chunkArray, daysInUtcMonth, errorMessage, extractBasename, isRecord, isValidDateMs, normalizeTimezoneSeconds } from './shared';
import { isWasmAccelActive, reconcileTakeoutFilenameWasm } from './wasm-accel';

declare const __GPTB_DISABLE_WASM__: boolean | undefined;

const DAY_MS = 86_400_000;
const DESCRIPTION_BATCH_SIZE = 20;
const TAKEOUT_RECONCILE_CHECKPOINT_ID = 'takeout-reconcile-v1';

export interface ParsedTakeoutInput { format: TakeoutSourceFormat; entries: TakeoutEntry[]; account?: string; warnings: string[]; }
export interface TakeoutApplyDeps { api: PhotosApiClient; dateRestorer: DateRestorerEngine; store?: LibraryIndexStore; isStopped?: () => boolean; }

const validTs = (ms: unknown): ms is number => isValidDateMs(ms, MAX_VALID_DATE_MS);

function parseTzString(raw: string): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const u = s.toUpperCase();
  if (u === 'Z' || u === 'UTC' || u === 'GMT') return 0;
  // Require ':' for ±HH:MM[:SS] so signed seconds like "-14400" are never misread as HHMM.
  const hm = s.match(/^(?:(?:UTC|GMT)\s*)?([+-])(\d{1,2}):(\d{2})(?::(\d{2}))?$/i);
  if (hm) {
    const h = Number(hm[2]), m = Number(hm[3]), sec = hm[4] ? Number(hm[4]) : 0;
    if (h > 14 || m > 59 || sec > 59) return undefined;
    const tot = (hm[1] === '-' ? -1 : 1) * (h * 3600 + m * 60 + sec);
    return tot === 0 ? 0 : tot;
  }
  const utcH = s.match(/^(?:UTC|GMT)\s*([+-])(\d{1,2})$/i);
  if (utcH) {
    const h = Number(utcH[2]);
    return h <= 14 ? (utcH[1] === '-' ? -1 : 1) * h * 3600 || 0 : undefined;
  }
  if (/^[+-]?\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? normalizeTimezoneSeconds(n, true) : undefined;
  }
  return undefined;
}

function parseIsoOffset(raw: string): number | undefined {
  const s = raw.trim();
  if (s === 'Z' || s === 'z') return 0;
  const m = s.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (!m) return undefined;
  const h = Number(m[2]), min = Number(m[3]);
  return h <= 14 && min <= 59 ? ((m[1] === '-' ? -1 : 1) * (h * 3600 + min * 60)) || 0 : undefined;
}

function parseFlexTz(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'number') return Number.isFinite(raw) ? normalizeTimezoneSeconds(raw, true) : undefined;
  return typeof raw === 'string' ? parseTzString(raw) : undefined;
}

function parseFlexDate(raw: unknown, explicitTz?: number): { timestampMs: number; timezoneOffsetSec?: number } | null {
  if (raw === undefined || raw === null) return null;
  const fromEpoch = (n: number) => {
    if (!Number.isFinite(n) || n <= 0) return null;
    const ms = n > 1e11 ? Math.round(n) : Math.round(n * 1000);
    return validTs(ms) ? { timestampMs: ms, timezoneOffsetSec: explicitTz } : null;
  };
  if (typeof raw === 'number') return fromEpoch(raw);
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return fromEpoch(Number(s));

  const m = s.match(/^(\d{4})[:-](\d{2})[:-](\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?\s*(Z|z|[+-]\d{2}:?\d{2})?$/);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const h = m[4] ? Number(m[4]) : 0, min = m[5] ? Number(m[5]) : 0, sec = m[6] ? Number(m[6]) : 0;
    const frac = m[7] ? Number(m[7].padEnd(3, '0').slice(0, 3)) : 0;
    if (y < 1900 || y > 9999 || mo < 1 || mo > 12 || d < 1 || d > daysInUtcMonth(y, mo) || h > 23 || min > 59 || sec > 59) return null;
    const embedded = m[8] !== undefined ? parseIsoOffset(m[8]) : undefined;
    if (m[8] !== undefined && embedded === undefined) return null;
    const tz = embedded ?? explicitTz;
    const wall = Date.UTC(y, mo - 1, d, h, min, sec, frac);
    const ms = tz !== undefined ? wall - tz * 1000 : wall;
    return validTs(ms) ? { timestampMs: ms, timezoneOffsetSec: tz } : null;
  }
  const parsed = Date.parse(s);
  return validTs(parsed) ? { timestampMs: parsed, timezoneOffsetSec: explicitTz } : null;
}

function parseCoord(raw: unknown, refRaw?: unknown): number | undefined {
  let val: number | undefined;
  let ref = typeof refRaw === 'string' ? refRaw.trim().toUpperCase() : '';
  if (typeof raw === 'number') { if (Number.isFinite(raw)) val = raw; }
  else if (typeof raw === 'string') {
    const s = raw.trim();
    const dms = s.match(/^([+-]?\d+(?:\.\d+)?)\s*(?:deg|°)\s*(\d+(?:\.\d+)?)'?\s*(\d+(?:\.\d+)?)?"?\s*([NSEW])?$/i);
    if (dms) {
      const deg = Number(dms[1]);
      val = (deg < 0 ? -1 : 1) * (Math.abs(deg) + Number(dms[2]) / 60 + (dms[3] ? Number(dms[3]) : 0) / 3600);
      if (dms[4]) ref = dms[4].toUpperCase();
    } else {
      const dec = s.match(/^([+-]?\d+(?:\.\d+)?)\s*([NSEW])?$/i);
      if (dec) { val = Number(dec[1]); if (dec[2]) ref = dec[2].toUpperCase(); }
    }
  }
  if (val === undefined || !Number.isFinite(val)) return undefined;
  if (ref.startsWith('S') || ref.startsWith('W')) val = -Math.abs(val);
  else if (ref.startsWith('N') || ref.startsWith('E')) val = Math.abs(val);
  return val === 0 ? 0 : val;
}

const validGps = (lat?: number, lng?: number): [number, number] | undefined =>
  lat !== undefined && lng !== undefined && Number.isFinite(lat) && Number.isFinite(lng) &&
  Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0) ? [lat, lng] : undefined;

function extractPeople(raw: unknown): string[] | undefined {
  if (!raw) return undefined;
  const names = new Set<string>();
  const add = (v: unknown) => { const s = asTrimmedString(v); if (s) names.add(s); };
  if (typeof raw === 'string') add(raw);
  else if (Array.isArray(raw)) for (const e of raw) add(isRecord(e) ? e.name : e);
  return names.size > 0 ? Array.from(names) : undefined;
}

const isSidecar = (o: unknown): boolean =>
  isRecord(o) && typeof o.title === 'string' &&
  ['photoTakenTime', 'creationTime', 'geoDataExif', 'geoData', 'googlePhotosOrigin'].some((k) => isRecord(o[k]));

const isExifTool = (o: unknown): boolean =>
  isRecord(o) && (typeof o.SourceFile === 'string' || (typeof o.FileName === 'string' && [
    'DateTimeOriginal', 'CreateDate', 'MediaCreateDate', 'TrackCreateDate', 'OffsetTimeOriginal',
    'ImageDescription', 'XMP-dc:Description', 'GPSLatitude', 'PersonInImage', 'XMP:PersonInImage',
  ].some((k) => k in o)));

const isFixerObj = (o: unknown): boolean =>
  isRecord(o) &&
  ['fileName', 'filename', 'file_name', 'path', 'sourcePath', 'sourceFile', 'title', 'mediaKey', 'media_key', 'dedupKey', 'dedup_key'].some((k) => k in o) &&
  ['correctedTimestamp', 'timestamp', 'photoTakenTime', 'dateTaken', 'correctedDate', 'date_taken'].some((k) => k in o);

function buildEntry(
  sourceFormat: TakeoutSourceFormat, fileName: string, timestampMs: number,
  opts: { sourcePath?: string; mediaKey?: string; dedupKey?: string; timezoneOffsetSec?: number; description?: string; gps?: [number, number]; people?: string[] }
): TakeoutEntry {
  const e: TakeoutEntry = { fileName, timestampMs, sourceFormat };
  if (opts.sourcePath) e.sourcePath = opts.sourcePath;
  if (opts.mediaKey) e.mediaKey = opts.mediaKey;
  if (opts.dedupKey) e.dedupKey = opts.dedupKey;
  if (opts.timezoneOffsetSec !== undefined) e.timezoneOffsetSec = opts.timezoneOffsetSec;
  if (opts.description) e.description = opts.description;
  if (opts.gps) { e.latitude = opts.gps[0]; e.longitude = opts.gps[1]; }
  if (opts.people) e.people = opts.people;
  return e;
}

const optPath = (s?: string): string | undefined => (s && /[/\\]/.test(s) ? s : undefined);
const skipWarn = (w: string[], msg: string): void => { w.push(`${msg}; skipped.`); };

function parseExifTool(records: unknown[], warnings: string[]): TakeoutEntry[] {
  const entries: TakeoutEntry[] = [];
  records.forEach((rec, i) => {
    if (!isRecord(rec)) { skipWarn(warnings, `ExifTool entry #${i} is not an object`); return; }
    const sourcePath = asTrimmedString(rec.SourceFile);
    const fileName = asTrimmedString(rec.FileName) ? extractBasename(rec.FileName as string) : sourcePath ? extractBasename(sourcePath) : undefined;
    if (!fileName) { skipWarn(warnings, `ExifTool entry #${i} is missing SourceFile/FileName`); return; }
    const tz = parseFlexTz(rec.OffsetTimeOriginal) ?? parseFlexTz(rec.OffsetTimeDigitized) ?? parseFlexTz(rec.OffsetTime);
    const dt = [rec.DateTimeOriginal, rec.CreateDate, rec.MediaCreateDate, rec.TrackCreateDate].reduce<ReturnType<typeof parseFlexDate>>((acc, c) => acc ?? parseFlexDate(c, tz), null);
    if (!dt) { skipWarn(warnings, `ExifTool entry "${fileName}" has no valid timestamp`); return; }
    entries.push(buildEntry('exiftool-json', fileName, dt.timestampMs, {
      sourcePath, timezoneOffsetSec: dt.timezoneOffsetSec,
      description: asTrimmedString(rec.Description) ?? asTrimmedString(rec.ImageDescription) ?? asTrimmedString(rec['XMP-dc:Description']),
      gps: validGps(parseCoord(rec.GPSLatitude, rec.GPSLatitudeRef), parseCoord(rec.GPSLongitude, rec.GPSLongitudeRef)),
      people: extractPeople(rec.PersonInImage ?? rec['XMP:PersonInImage']),
    }));
  });
  return entries;
}

function parseSidecars(records: unknown[], warnings: string[]): TakeoutEntry[] {
  const entries: TakeoutEntry[] = [];
  const readGeo = (b: unknown) => (isRecord(b) ? validGps(parseCoord(b.latitude), parseCoord(b.longitude)) : undefined);
  records.forEach((rec, i) => {
    if (!isRecord(rec)) { skipWarn(warnings, `Takeout sidecar #${i} is not an object`); return; }
    const rawTitle = asTrimmedString(rec.title);
    if (!rawTitle) { skipWarn(warnings, `Takeout sidecar #${i} is missing "title"`); return; }
    const fileName = extractBasename(rawTitle);
    const dt = parseFlexDate(isRecord(rec.photoTakenTime) ? rec.photoTakenTime.timestamp : undefined) ??
      parseFlexDate(isRecord(rec.creationTime) ? rec.creationTime.timestamp : undefined);
    if (!dt) { skipWarn(warnings, `Takeout sidecar "${fileName}" has no valid photoTakenTime/creationTime`); return; }
    entries.push(buildEntry('takeout-sidecars', fileName, dt.timestampMs, {
      sourcePath: optPath(rawTitle),
      description: asTrimmedString(rec.description),
      gps: readGeo(rec.geoDataExif) ?? readGeo(rec.geoData),
      people: extractPeople(rec.people),
    }));
  });
  return entries;
}

function parseTuples(rows: unknown[], warnings: string[]): TakeoutEntry[] {
  const entries: TakeoutEntry[] = [];
  rows.forEach((row, i) => {
    if (!Array.isArray(row) || row.length < 5) { skipWarn(warnings, `Date Restorer tuple #${i} is malformed`); return; }
    const dedupKey = asTrimmedString(row[0]), mediaKey = asTrimmedString(row[1]);
    const rawName = typeof row[2] === 'string' ? row[2].trim() : '';
    if (!dedupKey || !mediaKey) { skipWarn(warnings, `Date Restorer tuple #${i} is missing dedupKey/mediaKey`); return; }
    const dt = parseFlexDate(row[3]);
    if (!dt) { skipWarn(warnings, `Date Restorer tuple #${i} ("${rawName || mediaKey}") has invalid timestamp`); return; }
    entries.push(buildEntry('date-restorer-tuples', rawName ? extractBasename(rawName) : `${mediaKey}.bin`, dt.timestampMs, {
      sourcePath: optPath(rawName), mediaKey, dedupKey, timezoneOffsetSec: parseFlexTz(row[4]),
    }));
  });
  return entries;
}

function parseFixerJson(records: unknown[], warnings: string[]): TakeoutEntry[] {
  const entries: TakeoutEntry[] = [];
  records.forEach((rec, i) => {
    if (!isRecord(rec)) { skipWarn(warnings, `Fixer JSON item #${i} is not an object`); return; }
    const rawPath = asTrimmedString(rec.path) ?? asTrimmedString(rec.sourcePath) ?? asTrimmedString(rec.sourceFile);
    const rawName = asTrimmedString(rec.fileName) ?? asTrimmedString(rec.filename) ?? asTrimmedString(rec.file_name) ?? asTrimmedString(rec.title) ?? rawPath;
    const mediaKey = asTrimmedString(rec.mediaKey ?? rec.media_key), dedupKey = asTrimmedString(rec.dedupKey ?? rec.dedup_key);
    if (!rawName && !mediaKey && !dedupKey) { skipWarn(warnings, `Fixer JSON item #${i} is missing filename and keys`); return; }
    const tz = parseFlexTz(rec.timezoneOffsetSec ?? rec.timezoneSec ?? rec.timezoneOffset ?? rec.timezone_offset ?? rec.tzSec ?? rec.tz_sec);
    const rawTs = rec.correctedTimestamp ?? rec.timestamp ?? rec.photoTakenTime ?? rec.dateTaken ?? rec.correctedDate ?? rec.date_taken;
    const dt = parseFlexDate(isRecord(rawTs) ? rawTs.timestamp : rawTs, tz);
    if (!dt) { skipWarn(warnings, `Fixer JSON item "${rawName ?? mediaKey ?? i}" has invalid timestamp`); return; }
    entries.push(buildEntry('fixer-json', rawName ? extractBasename(rawName) : `${mediaKey ?? dedupKey}.bin`, dt.timestampMs, {
      sourcePath: rawPath ?? optPath(rawName),
      mediaKey, dedupKey, timezoneOffsetSec: dt.timezoneOffsetSec,
      description: asTrimmedString(rec.description ?? rec.caption),
      gps: validGps(parseCoord(rec.latitude ?? rec.lat), parseCoord(rec.longitude ?? rec.lng ?? rec.lon)),
      people: extractPeople(rec.people),
    }));
  });
  return entries;
}

/** RFC 4180 CSV parser supporting quoted commas, escaped quotes, and embedded newlines. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false; }
      else field += ch;
    } else if (ch === '"' && !field) inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\r' || ch === '\n') {
      row.push(field); field = ''; rows.push(row); row = [];
      if (ch === '\r' && text[i + 1] === '\n') i++;
    } else field += ch;
  }
  if (field || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
}

const CSV_COLS = {
  file: new Set(['filename', 'file', 'sourcefile', 'path', 'filepath', 'title', 'name']),
  ts: new Set(['timestamp', 'correctedtimestamp', 'correcteddate', 'datetaken', 'phototakentime', 'datetimeoriginal', 'originaltakenat', 'takenat', 'date', 'datetime']),
  tz: new Set(['timezoneoffset', 'timezoneoffsetsec', 'timezonesec', 'tzsec', 'timezone', 'tz', 'offsettimeoriginal', 'offset']),
  desc: new Set(['description', 'caption', 'imagedescription', 'desc']),
  lat: new Set(['latitude', 'lat', 'gpslatitude']),
  lng: new Set(['longitude', 'lng', 'lon', 'long', 'gpslongitude']),
  mk: new Set(['mediakey']),
  dk: new Set(['dedupkey']),
};

function parseFixerCsv(text: string): ParsedTakeoutInput {
  const rows = parseCsv(text);
  if (rows.length === 0) throw new Error('Takeout CSV input is empty.');
  const hdrs = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
  const col = (s: ReadonlySet<string>) => hdrs.findIndex((h) => s.has(h));
  const cFile = col(CSV_COLS.file), cTs = col(CSV_COLS.ts), cTz = col(CSV_COLS.tz), cDesc = col(CSV_COLS.desc);
  const cLat = col(CSV_COLS.lat), cLng = col(CSV_COLS.lng), cMk = col(CSV_COLS.mk), cDk = col(CSV_COLS.dk);

  if ((cFile === -1 && cMk === -1 && cDk === -1) || cTs === -1) {
    throw new Error('Unrecognized Takeout input: expected valid JSON or CSV with filename and timestamp columns.');
  }

  const warnings: string[] = [], entries: TakeoutEntry[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const rawFile = cFile >= 0 ? (r[cFile] ?? '').trim() : '';
    const mediaKey = cMk >= 0 ? asTrimmedString(r[cMk]) : undefined;
    const dedupKey = cDk >= 0 ? asTrimmedString(r[cDk]) : undefined;
    if (!rawFile && !mediaKey && !dedupKey) { skipWarn(warnings, `CSV row ${i + 1} is missing filename and keys`); continue; }
    const dt = parseFlexDate(r[cTs], cTz >= 0 ? parseFlexTz(r[cTz]) : undefined);
    if (!dt) { skipWarn(warnings, `CSV row ${i + 1} ("${rawFile || mediaKey || dedupKey}") has invalid timestamp`); continue; }
    entries.push(buildEntry('fixer-csv', rawFile ? extractBasename(rawFile) : `${mediaKey ?? dedupKey}.bin`, dt.timestampMs, {
      sourcePath: optPath(rawFile), mediaKey, dedupKey, timezoneOffsetSec: dt.timezoneOffsetSec,
      description: cDesc >= 0 ? asTrimmedString(r[cDesc]) : undefined,
      gps: validGps(cLat >= 0 ? parseCoord(r[cLat]) : undefined, cLng >= 0 ? parseCoord(r[cLng]) : undefined),
    }));
  }
  return { format: 'fixer-csv', entries, warnings };
}

function parseJsonArrayList(list: unknown[], warnings: string[], account?: string, allowEmptyFixer = false, emptyAsTuples = false): ParsedTakeoutInput {
  if (list.length === 0) {
    if (emptyAsTuples) return { format: 'date-restorer-tuples', entries: [], account, warnings };
    if (allowEmptyFixer) return { format: 'fixer-json', entries: [], account, warnings };
    throw new Error('Takeout JSON array is empty; cannot detect format.');
  }
  const first = list[0];
  if (Array.isArray(first)) return { format: 'date-restorer-tuples', entries: parseTuples(list, warnings), account, warnings };
  if (isSidecar(first)) return { format: 'takeout-sidecars', entries: parseSidecars(list, warnings), account, warnings };
  if (isExifTool(first)) return { format: 'exiftool-json', entries: parseExifTool(list, warnings), account, warnings };
  if (list.some(isFixerObj)) return { format: 'fixer-json', entries: parseFixerJson(list, warnings), account, warnings };
  throw new Error('Unrecognized Takeout JSON list structure: elements lack filename/key and timestamp fields.');
}

/** Auto-detects & parses all 5 real-world Takeout / ExifTool / Fixer input formats. */
export function parseTakeoutInput(rawText: string): ParsedTakeoutInput {
  if (typeof rawText !== 'string') throw new Error('Takeout input must be a non-empty string.');
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) throw new Error('Takeout input is empty.');
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return parseFixerCsv(trimmed);

  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch (err) { throw new Error(`Failed to parse Takeout JSON input: ${errorMessage(err)}`, { cause: err }); }
  const warnings: string[] = [];

  if (Array.isArray(parsed)) return parseJsonArrayList(parsed, warnings);
  if (!isRecord(parsed)) throw new Error('Takeout JSON root must be an object or array.');
  if (isSidecar(parsed)) return { format: 'takeout-sidecars', entries: parseSidecars([parsed], warnings), warnings };
  if (Array.isArray(parsed.sidecars)) return { format: 'takeout-sidecars', entries: parseSidecars(parsed.sidecars, warnings), warnings };
  if (Array.isArray(parsed.items)) {
    return parseJsonArrayList(parsed.items, warnings, asTrimmedString(parsed.targetAccount ?? parsed.account), true, parsed.targetAccount !== undefined);
  }
  const wrapped = Array.isArray(parsed.files) ? parsed.files : Array.isArray(parsed.results) ? parsed.results : null;
  if (wrapped) return parseJsonArrayList(wrapped, warnings, asTrimmedString(parsed.account ?? parsed.targetAccount), true);
  if (isExifTool(parsed)) return { format: 'exiftool-json', entries: parseExifTool([parsed], warnings), warnings };
  throw new Error('Unrecognized Takeout JSON object: expected Takeout sidecar, ExifTool JSON, Date Restorer tuples, or Fixer JSON.');
}

const EDITED_SUFFIX_RE = new RegExp(
  `^(.*?)-(?:edited|bearbeitet|modifié|modifie|editado|modificato|bewerkt|redigerad|redigeret|redigert|muokattu|změněno|zmeneno|edytowane|düzenlendi|duzenlendi|szerkesztve|измененный|отредактировано|編集済み|수정됨|已编辑|已編輯)(\\s*\\(\\d+\\))?(\\.[a-z0-9]{1,8})?$`,
  'i'
);

const normName = (raw: string): string => extractBasename(raw).toLowerCase();
const stripEdited = (base: string): string | null => {
  const m = base.match(EDITED_SUFFIX_RE);
  return m?.[1] ? `${m[1]}${m[2] ?? ''}${m[3] ?? ''}` : null;
};
const sameUtcDay = (a: number, b: number): boolean => {
  const da = new Date(a), db = new Date(b);
  return da.getUTCFullYear() === db.getUTCFullYear() && da.getUTCMonth() === db.getUTCMonth() && da.getUTCDate() === db.getUTCDate();
};

/** Reconciles parsed local Takeout/ExifTool entries against the Google Photos cloud index with collision protection. */
export function reconcileTakeoutAgainstCloud(
  entries: readonly TakeoutEntry[], cloudItems: readonly MediaItem[], format: TakeoutSourceFormat, options: TakeoutReconcileOptions = {}
): TakeoutReconciliationReport {
  const toleranceSec = typeof options?.toleranceSec === 'number' && Number.isFinite(options.toleranceSec) ? Math.max(0, options.toleranceSec) : 60;
  const includeTzOnly = Boolean(options.includeTimezoneOnly);

  const byMk = new Map<string, number>(), byDk = new Map<string, number>();
  const m = cloudItems.length, k = entries.length;
  for (let i = 0; i < m; i++) {
    const item = cloudItems[i];
    if (item.mediaKey) byMk.set(item.mediaKey, i);
    if (item.dedupKey) byDk.set(item.dedupKey, i);
  }

  const findKeyIdx = (e: TakeoutEntry): number =>
    (e.mediaKey ? byMk.get(e.mediaKey) : undefined) ?? (e.dedupKey ? byDk.get(e.dedupKey) : undefined) ?? -1;

  interface Resolved {
    kind: 'resolved'; entry: TakeoutEntry; cloudItem: MediaItem; matchConfidence: ReconciliationDiffItem['matchConfidence'];
    localSec: number; targetTzSec: number; deltaSec?: number; timezoneOnlyDrift: boolean;
    descriptionMissingInCloud: boolean; gpsMissingInCloud: boolean; isMismatch: boolean; reason?: string;
  }
  type Outcome = { kind: 'unmatched' | 'ambiguous'; diff: ReconciliationDiffItem } | Resolved;

  const failOutcome = (entry: TakeoutEntry, status: 'unmatched' | 'ambiguous', reason: string): Outcome =>
    ({ kind: status, diff: { entry, matchConfidence: 'none', status, reason } });
  const resolveOutcome = (entry: TakeoutEntry, cloudItem: MediaItem, matchConfidence: ReconciliationDiffItem['matchConfidence']): Outcome => {
    const localSec = Math.round(entry.timestampMs / 1000);
    const hasCloudTs = validTs(cloudItem.timestamp);
    const deltaSec = hasCloudTs ? localSec - Math.round(cloudItem.timestamp / 1000) : undefined;
    const absDelta = deltaSec !== undefined ? Math.abs(deltaSec) : Infinity;
    const hasTsMismatch = absDelta > 0 && absDelta >= toleranceSec;
    const cloudTzSec = typeof cloudItem.timezoneOffset === 'number' && Number.isFinite(cloudItem.timezoneOffset)
      ? normalizeTimezoneSeconds(cloudItem.timezoneOffset, false) : undefined;
    const timezoneOnlyDrift = !hasTsMismatch && entry.timezoneOffsetSec !== undefined && cloudTzSec !== undefined && entry.timezoneOffsetSec !== cloudTzSec;
    return {
      kind: 'resolved', entry, cloudItem, matchConfidence, localSec,
      targetTzSec: entry.timezoneOffsetSec !== undefined ? Math.trunc(entry.timezoneOffsetSec) : (cloudTzSec ?? 0),
      deltaSec, timezoneOnlyDrift,
      descriptionMissingInCloud: Boolean(entry.description?.trim()) && !cloudItem.descriptionFull?.trim(),
      gpsMissingInCloud: entry.latitude != null && entry.longitude != null && !normalizeGeoCoordinates(cloudItem.geoLocation?.coordinates),
      isMismatch: hasTsMismatch || (timezoneOnlyDrift && includeTzOnly),
      reason: !hasCloudTs ? 'Cloud item is missing a valid timestamp.' : timezoneOnlyDrift ? `Timezone offset differs (local ${entry.timezoneOffsetSec}s vs cloud ${cloudTzSec}s).` : undefined,
    };
  };

  let pass1: Outcome[];
  if (!(typeof __GPTB_DISABLE_WASM__ === 'boolean' && __GPTB_DISABLE_WASM__) && isWasmAccelActive() && k > 0 && m > 0) {
    const cloudNames = new Array<string>(m), cloudTsMs = new Float64Array(m), cloudCreationMs = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      const item = cloudItems[i];
      cloudNames[i] = typeof item.fileName === 'string' ? item.fileName : '';
      cloudTsMs[i] = typeof item.timestamp === 'number' ? item.timestamp : Number.NaN;
      cloudCreationMs[i] = typeof item.creationTimestamp === 'number' ? item.creationTimestamp : Number.NaN;
    }
    const entryNames = new Array<string>(k), entryTsMs = new Float64Array(k), prematchedIdx = new Int32Array(k);
    for (let i = 0; i < k; i++) {
      const e = entries[i];
      entryNames[i] = e.fileName; entryTsMs[i] = e.timestampMs; prematchedIdx[i] = findKeyIdx(e);
    }
    const wasmMatches = reconcileTakeoutFilenameWasm(cloudNames, cloudTsMs, cloudCreationMs, entryNames, entryTsMs, prematchedIdx)!;
    pass1 = new Array<Outcome>(k);
    for (let i = 0; i < k; i++) {
      const entry = entries[i], base = i * 3, st = wasmMatches[base], cIdx = wasmMatches[base + 1], aux = wasmMatches[base + 2];
      if (st === 0) pass1[i] = failOutcome(entry, 'unmatched', `No cloud item matched filename "${entry.fileName}".`);
      else if (st === 1) pass1[i] = failOutcome(entry, 'ambiguous', `Ambiguous filename "${entry.fileName}": ${(aux >>> 16) & 0xffff} of ${aux & 0xffff} cloud items share creationTimestamp within 24h.`);
      else if (st === 2) pass1[i] = failOutcome(entry, 'ambiguous', `Ambiguous filename "${entry.fileName}": matched ${aux} cloud items with no unique timestamp disambiguation.`);
      else pass1[i] = resolveOutcome(entry, cloudItems[cIdx], st === 3 ? 'exact-key' : st === 4 ? 'exact-filename' : 'disambiguated');
    }
  } else {
    const byName = new Map<string, MediaItem[]>();
    for (let i = 0; i < m; i++) {
      const item = cloudItems[i];
      if (item.fileName?.trim()) {
        const key = normName(item.fileName);
        let b = byName.get(key);
        if (!b) byName.set(key, (b = []));
        b.push(item);
      }
    }
    pass1 = entries.map((entry): Outcome => {
      const kIdx = findKeyIdx(entry);
      if (kIdx >= 0) return resolveOutcome(entry, cloudItems[kIdx], 'exact-key');
      const n = normName(entry.fileName);
      let cands = n ? byName.get(n) : undefined;
      if (!cands?.length) { const unEdited = stripEdited(n); if (unEdited) cands = byName.get(unEdited); }
      if (!cands?.length) return failOutcome(entry, 'unmatched', `No cloud item matched filename "${entry.fileName}".`);
      if (cands.length === 1) return resolveOutcome(entry, cands[0], 'exact-filename');
      const byCreation = cands.filter((c) => validTs(c.creationTimestamp) && Math.abs(c.creationTimestamp - entry.timestampMs) <= DAY_MS);
      if (byCreation.length === 1) return resolveOutcome(entry, byCreation[0], 'disambiguated');
      if (byCreation.length > 1) return failOutcome(entry, 'ambiguous', `Ambiguous filename "${entry.fileName}": ${byCreation.length} of ${cands.length} cloud items share creationTimestamp within 24h.`);
      const sameDay = cands.filter((c) => validTs(c.timestamp) && sameUtcDay(c.timestamp, entry.timestampMs));
      return sameDay.length === 1
        ? resolveOutcome(entry, sameDay[0], 'disambiguated')
        : failOutcome(entry, 'ambiguous', `Ambiguous filename "${entry.fileName}": matched ${cands.length} cloud items with no unique timestamp disambiguation.`);
    });
  }

  // DSU to detect many-to-one collisions on mediaKey or dedupKey
  const parent = Int32Array.from({ length: entries.length }, (_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) { if (ra < rb) parent[rb] = ra; else parent[ra] = rb; } };

  const firstByMk = new Map<string, number>(), firstByDk = new Map<string, number>();
  pass1.forEach((item, i) => {
    if (item.kind !== 'resolved') return;
    const mk = item.cloudItem.mediaKey, dk = item.cloudItem.dedupKey;
    if (mk) { const p = firstByMk.get(mk); if (p !== undefined) union(p, i); else firstByMk.set(mk, i); }
    if (dk) { const p = firstByDk.get(dk); if (p !== undefined) union(p, i); else firstByDk.set(dk, i); }
  });

  const groups = new Map<number, { firstIdx: number; localSec: number; targetTzSec: number; conflict: boolean }>();
  pass1.forEach((item, i) => {
    if (item.kind !== 'resolved') return;
    const root = find(i), g = groups.get(root);
    if (!g) groups.set(root, { firstIdx: i, localSec: item.localSec, targetTzSec: item.targetTzSec, conflict: false });
    else if (g.localSec !== item.localSec || g.targetTzSec !== item.targetTzSec) g.conflict = true;
  });

  const mismatches: ReconciliationDiffItem[] = [], matched: ReconciliationDiffItem[] = [], ambiguous: ReconciliationDiffItem[] = [], unmatched: ReconciliationDiffItem[] = [];
  const descriptionBackfillCandidates: ReconciliationDiffItem[] = [], restoreRows: DateRestoreRow[] = [];
  const backfilledKeys = new Set<string>(), gpsGapKeys = new Set<string>();
  let gpsGapCount = 0;

  pass1.forEach((item, i) => {
    if (item.kind !== 'resolved') { (item.kind === 'unmatched' ? unmatched : ambiguous).push(item.diff); return; }
    const g = groups.get(find(i))!;
    if (g.conflict) {
      ambiguous.push({ entry: item.entry, cloudItem: item.cloudItem, matchConfidence: 'none', status: 'ambiguous', reason: 'Multiple Takeout entries map to the same cloud item with conflicting dates' });
      return;
    }

    const idKey = item.cloudItem.dedupKey || item.cloudItem.mediaKey;
    const isExtra = i !== g.firstIdx;
    const diff: ReconciliationDiffItem = {
      entry: item.entry, cloudItem: item.cloudItem, matchConfidence: item.matchConfidence,
      status: isExtra ? 'matched' : item.isMismatch ? 'mismatch' : 'matched',
      deltaSec: item.deltaSec, timezoneOnlyDrift: item.timezoneOnlyDrift,
      descriptionMissingInCloud: item.descriptionMissingInCloud, gpsMissingInCloud: item.gpsMissingInCloud,
      ...(isExtra ? { reason: 'Deduplicated: identical target date already staged for this cloud item.' } : item.reason !== undefined ? { reason: item.reason } : {}),
    };

    if (item.descriptionMissingInCloud && !backfilledKeys.has(idKey)) { backfilledKeys.add(idKey); descriptionBackfillCandidates.push(diff); }
    if (item.gpsMissingInCloud && !gpsGapKeys.has(idKey)) { gpsGapKeys.add(idKey); gpsGapCount++; }

    if (!isExtra && item.isMismatch) {
      mismatches.push(diff);
      restoreRows.push([item.cloudItem.dedupKey, item.cloudItem.mediaKey, item.cloudItem.fileName || item.entry.fileName, item.localSec, item.targetTzSec, item.entry.sourceFormat]);
    } else matched.push(diff);
  });

  return {
    format, totalInputEntries: entries.length, mismatches, matched, ambiguous, unmatched,
    descriptionBackfillCandidates, gpsGapCount,
    dateRestorePayload: { targetAccount: asTrimmedString(options.account), generatedAt: new Date().toISOString(), items: restoreRows },
  };
}

/** Applies Takeout date mismatches & optional 20x multiplexed description backfills, reconciling local IndexedDB. */
export async function applyTakeoutReconciliation(
  report: TakeoutReconciliationReport, deps: TakeoutApplyDeps, options: TakeoutApplyOptions = {}
): Promise<TakeoutApplyResult> {
  const startMs = Date.now();
  const canary = Boolean(options.canaryOnly), flipTimezone = Boolean(options.flipTimezone);
  const isStopped = deps.isStopped ?? (() => false);
  let datesApplied = 0, datesFailed = 0, datesSkipped = 0, descriptionsApplied = 0, descriptionsFailed = 0, stopped = false;

  const patches = new Map<string, { base: MediaItem; patch: Partial<Pick<MediaItem, 'timestamp' | 'timezoneOffset' | 'descriptionFull'>> }>();
  const stagePatch = (base: MediaItem, patch: Partial<Pick<MediaItem, 'timestamp' | 'timezoneOffset' | 'descriptionFull'>>) => {
    const prev = patches.get(base.mediaKey);
    patches.set(base.mediaKey, prev ? { base: prev.base, patch: { ...prev.patch, ...patch } } : { base, patch: { ...patch } });
  };

  const payload = report.dateRestorePayload, totalRows = payload.items.length;
  if (isStopped()) {
    return { datesApplied: 0, datesFailed: 0, datesSkipped: totalRows, descriptionsApplied: 0, descriptionsFailed: 0, stopped: true, canary, elapsedMs: Date.now() - startMs };
  }

  if (totalRows > 0) {
    if (canary) {
      deps.dateRestorer.validatePayload(payload, options.account);
      try {
        const res = await deps.dateRestorer.testOneItem(payload, flipTimezone, () => !deps.isStopped?.());
        datesApplied = 1; datesSkipped = Math.max(0, totalRows - 1);
        if (deps.isStopped?.()) stopped = true;
        else if (report.mismatches[0]?.cloudItem) stagePatch(report.mismatches[0].cloudItem, { timestamp: res.sent.timestampSec * 1000, timezoneOffset: res.sent.timezoneSec * 1000 });
        options.onProgress?.({ phase: 'restore', current: 1, total: 1, message: `Canary restored timestamp for ${res.row[2]}`, elapsedMs: Date.now() - startMs });
        options.onLog?.('success', `Takeout canary date restore succeeded for ${res.row[2]}.`);
      } catch (err) {
        if (err instanceof TaskStoppedError || isStopped()) { stopped = true; datesSkipped = totalRows; }
        else { datesFailed = 1; datesSkipped = Math.max(0, totalRows - 1); options.onLog?.('error', `Takeout canary date restore failed: ${errorMessage(err)}`); }
      }
    } else {
      const res = await deps.dateRestorer.runRestore(payload, {
        checkpointId: TAKEOUT_RECONCILE_CHECKPOINT_ID, resume: false, flipTimezone, keepScreenAwake: options.keepScreenAwake,
        account: options.account, isActive: () => !isStopped(), onProgress: options.onProgress, onLog: options.onLog,
      });
      datesApplied = res.applied; datesFailed = res.failed; datesSkipped = res.skipped; stopped = res.stopped;
      if (res.applied > 0) {
        const cp = deps.store ? await deps.store.getCheckpoint(TAKEOUT_RECONCILE_CHECKPOINT_ID) : null;
        const doneSet = cp ? new Set(cp.completedKeys) : null;
        let reconciled = 0;
        for (let i = 0; i < report.mismatches.length; i++) {
          const diff = report.mismatches[i], row = payload.items[i];
          if (!diff?.cloudItem || !row) continue;
          if (doneSet ? !doneSet.has(row[0]) : (res.failed > 0 || res.stopped) && reconciled >= res.applied) continue;
          stagePatch(diff.cloudItem, { timestamp: row[3] * 1000, timezoneOffset: (flipTimezone ? (row[4] === 0 ? 0 : -row[4]) : row[4]) * 1000 });
          reconciled++;
        }
      }
    }
  }

  if (options.alsoBackfillDescriptions && !stopped) {
    if (isStopped()) stopped = true;
    else {
      const valid = report.descriptionBackfillCandidates.filter((i): i is ReconciliationDiffItem & { cloudItem: MediaItem } => Boolean(i.cloudItem && i.entry.description?.trim()));
      const targets = canary ? valid.slice(0, 1) : valid;
      let done = 0;
      for (const chunk of chunkArray(targets, DESCRIPTION_BATCH_SIZE)) {
        if (isStopped()) { stopped = true; break; }
        const batch = chunk.map((c) => ({ dedupKey: c.cloudItem.dedupKey, description: c.entry.description!.trim() }));
        try {
          const results = await deps.api.setItemsDescriptionBatch(batch);
          chunk.forEach((cand, i) => {
            const r = Array.isArray(results) ? results[i] : undefined;
            if (r?.ok === true) { descriptionsApplied++; stagePatch(cand.cloudItem, { descriptionFull: batch[i].description }); }
            else { descriptionsFailed++; options.onLog?.('warn', `Takeout description backfill failed for ${cand.cloudItem.mediaKey}: ${errorMessage(r?.error ?? 'Missing or rejected batch response')}`); }
          });
        } catch (err) {
          if (err instanceof TaskStoppedError || isStopped()) { stopped = true; break; }
          descriptionsFailed += chunk.length;
          options.onLog?.('error', `Takeout description batch failed (${chunk.length} items): ${errorMessage(err)}`);
        }
        done += chunk.length;
        options.onProgress?.({ phase: 'restore', current: Math.min(targets.length, done), total: targets.length, message: `Backfilled ${descriptionsApplied}/${targets.length} descriptions`, elapsedMs: Date.now() - startMs });
      }
    }
  }

  if (deps.store && patches.size > 0) {
    const existing = new Map((await deps.store.getAllMedia()).map((it) => [it.mediaKey, it]));
    await deps.store.putMediaBatch(Array.from(patches, ([mk, { base, patch }]) => ({ ...(existing.get(mk) ?? base), ...patch })));
  }

  return { datesApplied, datesFailed, datesSkipped, descriptionsApplied, descriptionsFailed, stopped, canary, elapsedMs: Date.now() - startMs };
}
