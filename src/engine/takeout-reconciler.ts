import { TaskStoppedError } from '../api/batchexecute';
import type { PhotosApiClient } from '../api/client';
import type { LibraryIndexStore } from '../storage/idb-index';
import type {
  DateRestorePayload,
  DateRestoreRow,
  MediaItem,
  ReconciliationDiffItem,
  TakeoutApplyOptions,
  TakeoutApplyResult,
  TakeoutEntry,
  TakeoutReconcileOptions,
  TakeoutReconciliationReport,
  TakeoutSourceFormat,
} from '../types';
import type { DateRestorerEngine } from './date-restorer';
import { errorMessage } from './executor';
import { normalizeGeoCoordinates } from './geo';
import { isWasmAccelActive, reconcileTakeoutFilenameWasm } from './wasm-accel';

const DAY_MS = 86_400_000;
const MAX_VALID_DATE_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
const DESCRIPTION_BATCH_SIZE = 20;
const TAKEOUT_RECONCILE_CHECKPOINT_ID = 'takeout-reconcile-v1';

export interface ParsedTakeoutInput {
  format: TakeoutSourceFormat;
  entries: TakeoutEntry[];
  account?: string;
  warnings: string[];
}

export interface TakeoutApplyDeps {
  api: PhotosApiClient;
  dateRestorer: DateRestorerEngine;
  store?: LibraryIndexStore;
  isStopped?: () => boolean;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function extractBasename(pathOrName: string): string {
  const trimmed = pathOrName.trim();
  const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
}

function isValidTimestampMs(ms: number | undefined): ms is number {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 && ms <= MAX_VALID_DATE_MS;
}

function normalizeTimezoneSeconds(rawOffset: number | undefined): number {
  if (typeof rawOffset !== 'number' || !Number.isFinite(rawOffset)) return 0;
  const sec =
    Math.abs(rawOffset) > 86_400 ? Math.round(rawOffset / 1000) : Math.round(rawOffset);
  if (Math.abs(sec) > 86_400) return 0;
  return sec === 0 ? 0 : sec;
}

function parseTimezoneOffsetString(raw: string): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const upper = s.toUpperCase();
  if (upper === 'Z' || upper === 'UTC' || upper === 'GMT') return 0;

  // Match ±HH:MM or ±HH:MM:SS ONLY when an explicit ':' separator is present
  // (optionally prefixed with UTC/GMT) so signed integers like "-14400" or "-10800"
  // are never misinterpreted as HHMM offsets.
  const tzMatch = s.match(/^(?:(?:UTC|GMT)\s*)?([+-])(\d{1,2}):(\d{2})(?::(\d{2}))?$/i);
  if (tzMatch) {
    const sign = tzMatch[1] === '-' ? -1 : 1;
    const hours = Number(tzMatch[2]);
    const mins = Number(tzMatch[3]);
    const secs = tzMatch[4] ? Number(tzMatch[4]) : 0;
    if (hours > 14 || mins > 59 || secs > 59) return undefined;
    const total = sign * (hours * 3600 + mins * 60 + secs);
    return total === 0 ? 0 : total;
  }

  // Explicit UTC/GMT integer hour offsets (e.g. "UTC+5", "GMT-4")
  const utcHourMatch = s.match(/^(?:UTC|GMT)\s*([+-])(\d{1,2})$/i);
  if (utcHourMatch) {
    const sign = utcHourMatch[1] === '-' ? -1 : 1;
    const hours = Number(utcHourMatch[2]);
    if (hours > 14) return undefined;
    const total = sign * hours * 3600;
    return total === 0 ? 0 : total;
  }

  // Pure signed numeric strings are ALWAYS parsed as numeric seconds (or ms if |n| > 86_400),
  // normalized via / 1000 and clamped to [-86_400, 86_400].
  if (/^[+-]?\d+(?:\.\d+)?$/.test(s)) {
    const num = Number(s);
    if (!Number.isFinite(num)) return undefined;
    const sec = Math.abs(num) > 86_400 ? Math.round(num / 1000) : Math.round(num);
    const clamped = Math.max(-86_400, Math.min(86_400, sec));
    return clamped === 0 ? 0 : clamped;
  }
  return undefined;
}

function parseIsoEmbeddedOffset(raw: string): number | undefined {
  const s = raw.trim();
  if (s === 'Z' || s === 'z') return 0;
  const isoMatch = s.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (!isoMatch) return undefined;
  const sign = isoMatch[1] === '-' ? -1 : 1;
  const hours = Number(isoMatch[2]);
  const mins = Number(isoMatch[3]);
  if (hours > 14 || mins > 59) return undefined;
  const total = sign * (hours * 3600 + mins * 60);
  return total === 0 ? 0 : total;
}

function parseFlexibleTimezoneSec(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return undefined;
    const sec = Math.abs(raw) > 86_400 ? Math.round(raw / 1000) : Math.round(raw);
    const clamped = Math.max(-86_400, Math.min(86_400, sec));
    return clamped === 0 ? 0 : clamped;
  }
  if (typeof raw === 'string') {
    return parseTimezoneOffsetString(raw);
  }
  return undefined;
}

const DAYS_PER_MONTH_NON_LEAP = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function daysInUtcMonth(year: number, month: number): number {
  if (month === 2) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  }
  return DAYS_PER_MONTH_NON_LEAP[month] ?? 0;
}

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): boolean {
  if (year < 1900 || year > 9999) return false;
  if (month < 1 || month > 12) return false;
  const maxDay = daysInUtcMonth(year, month);
  if (day < 1 || day > maxDay) return false;
  if (hour < 0 || hour > 23) return false;
  if (minute < 0 || minute > 59) return false;
  if (second < 0 || second > 59) return false;
  return true;
}

interface ParsedDateTimeResult {
  timestampMs: number;
  timezoneOffsetSec?: number;
}

/**
 * Parses EXIF (`YYYY:MM:DD HH:MM:SS[±HH:MM|Z]`), ISO-8601, or Unix epoch (sec/ms)
 * timestamps, returning validated epoch milliseconds and optional UTC offset seconds.
 */
function parseFlexibleDateTime(
  raw: unknown,
  explicitOffsetSec?: number
): ParsedDateTimeResult | null {
  if (raw === undefined || raw === null) return null;

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const ms = raw > 1e11 ? Math.round(raw) : Math.round(raw * 1000);
    if (!isValidTimestampMs(ms)) return null;
    return { timestampMs: ms, timezoneOffsetSec: explicitOffsetSec };
  }

  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Numeric string (Unix seconds or milliseconds)
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) return null;
    const ms = num > 1e11 ? Math.round(num) : Math.round(num * 1000);
    if (!isValidTimestampMs(ms)) return null;
    return { timestampMs: ms, timezoneOffsetSec: explicitOffsetSec };
  }

  // EXIF or ISO datetime: YYYY[:|-]MM[:|-]DD[T| ]HH:MM:SS[.fff][Z|±HH:MM|±HHMM]
  const dtMatch = trimmed.match(
    /^(\d{4})[:-](\d{2})[:-](\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?\s*(Z|z|[+-]\d{2}:?\d{2})?$/
  );
  if (dtMatch) {
    const year = Number(dtMatch[1]);
    const month = Number(dtMatch[2]);
    const day = Number(dtMatch[3]);
    const hour = dtMatch[4] !== undefined ? Number(dtMatch[4]) : 0;
    const minute = dtMatch[5] !== undefined ? Number(dtMatch[5]) : 0;
    const second = dtMatch[6] !== undefined ? Number(dtMatch[6]) : 0;
    const msFrac = dtMatch[7] !== undefined ? Number(dtMatch[7].padEnd(3, '0').slice(0, 3)) : 0;

    if (!isValidCalendarDate(year, month, day, hour, minute, second)) {
      return null;
    }

    const embeddedOffset =
      dtMatch[8] !== undefined ? parseIsoEmbeddedOffset(dtMatch[8]) : undefined;
    if (dtMatch[8] !== undefined && embeddedOffset === undefined) {
      return null;
    }

    const effectiveOffset = embeddedOffset ?? explicitOffsetSec;
    const wallUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, msFrac);
    const timestampMs =
      effectiveOffset !== undefined ? wallUtcMs - effectiveOffset * 1000 : wallUtcMs;
    if (!isValidTimestampMs(timestampMs)) return null;

    return {
      timestampMs,
      timezoneOffsetSec: effectiveOffset,
    };
  }

  // Fallback to native Date.parse for RFC 2822 / other valid date strings
  const parsedMs = Date.parse(trimmed);
  if (!isValidTimestampMs(parsedMs)) return null;
  return { timestampMs: parsedMs, timezoneOffsetSec: explicitOffsetSec };
}

function parseCoordinateValue(raw: unknown, refRaw?: unknown): number | undefined {
  let val: number | undefined;
  let refDir = typeof refRaw === 'string' ? refRaw.trim().toUpperCase() : '';

  if (typeof raw === 'number') {
    if (Number.isFinite(raw)) val = raw;
  } else if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return undefined;

    // DMS format from ExifTool e.g. `37 deg 46' 29.64" N`
    const dms = s.match(
      /^([+-]?\d+(?:\.\d+)?)\s*(?:deg|°)\s*(\d+(?:\.\d+)?)'?\s*(\d+(?:\.\d+)?)?"?\s*([NSEW])?$/i
    );
    if (dms) {
      const deg = Number(dms[1]);
      const min = Number(dms[2]);
      const sec = dms[3] ? Number(dms[3]) : 0;
      const sign = deg < 0 ? -1 : 1;
      val = sign * (Math.abs(deg) + min / 60 + sec / 3600);
      if (dms[4]) refDir = dms[4].toUpperCase();
    } else {
      const dec = s.match(/^([+-]?\d+(?:\.\d+)?)\s*([NSEW])?$/i);
      if (dec) {
        val = Number(dec[1]);
        if (dec[2]) refDir = dec[2].toUpperCase();
      }
    }
  }

  if (val === undefined || !Number.isFinite(val)) return undefined;
  if (refDir.startsWith('S') || refDir.startsWith('W')) {
    val = -Math.abs(val);
  } else if (refDir.startsWith('N') || refDir.startsWith('E')) {
    val = Math.abs(val);
  }
  return val === 0 ? 0 : val;
}

function validateGpsPair(
  lat: number | undefined,
  lng: number | undefined
): [number, number] | undefined {
  if (lat === undefined || lng === undefined) return undefined;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return undefined;
  // Ignore Google Takeout (0, 0) Null Island sentinel coordinates
  if (lat === 0 && lng === 0) return undefined;
  return [lat, lng];
}

function extractPeopleNames(raw: unknown): string[] | undefined {
  if (!raw) return undefined;
  const names = new Set<string>();
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) names.add(trimmed);
  } else if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (trimmed) names.add(trimmed);
      } else if (isRecord(entry)) {
        const name = asTrimmedString(entry.name);
        if (name) names.add(name);
      }
    }
  }
  return names.size > 0 ? Array.from(names) : undefined;
}

function isTakeoutSidecarObject(obj: unknown): boolean {
  if (!isRecord(obj)) return false;
  if (typeof obj.title !== 'string') return false;
  return (
    isRecord(obj.photoTakenTime) ||
    isRecord(obj.creationTime) ||
    isRecord(obj.geoDataExif) ||
    isRecord(obj.geoData) ||
    isRecord(obj.googlePhotosOrigin)
  );
}

function isExifToolObject(obj: unknown): boolean {
  if (!isRecord(obj)) return false;
  const hasFile = typeof obj.SourceFile === 'string' || typeof obj.FileName === 'string';
  const hasExifTag =
    'DateTimeOriginal' in obj ||
    'CreateDate' in obj ||
    'MediaCreateDate' in obj ||
    'TrackCreateDate' in obj ||
    'OffsetTimeOriginal' in obj ||
    'ImageDescription' in obj ||
    'XMP-dc:Description' in obj ||
    'GPSLatitude' in obj ||
    'PersonInImage' in obj ||
    'XMP:PersonInImage' in obj;
  return hasFile && (hasExifTag || typeof obj.SourceFile === 'string');
}

function isFixerJsonObject(obj: unknown): boolean {
  if (!isRecord(obj)) return false;
  const hasIdentity =
    'fileName' in obj ||
    'filename' in obj ||
    'file_name' in obj ||
    'path' in obj ||
    'sourcePath' in obj ||
    'sourceFile' in obj ||
    'title' in obj ||
    'mediaKey' in obj ||
    'media_key' in obj ||
    'dedupKey' in obj ||
    'dedup_key' in obj;
  const hasDate =
    'correctedTimestamp' in obj ||
    'timestamp' in obj ||
    'photoTakenTime' in obj ||
    'dateTaken' in obj ||
    'correctedDate' in obj ||
    'date_taken' in obj;
  return hasIdentity && hasDate;
}

function parseExifToolEntries(records: unknown[], warnings: string[]): TakeoutEntry[] {
  const entries: TakeoutEntry[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!isRecord(rec)) {
      warnings.push(`ExifTool entry #${i} is not an object; skipped.`);
      continue;
    }

    const sourcePath = asTrimmedString(rec.SourceFile);
    const explicitFileName = asTrimmedString(rec.FileName);
    const fileName = explicitFileName
      ? extractBasename(explicitFileName)
      : sourcePath
        ? extractBasename(sourcePath)
        : undefined;

    if (!fileName) {
      warnings.push(`ExifTool entry #${i} is missing SourceFile/FileName; skipped.`);
      continue;
    }

    const explicitOffset =
      parseFlexibleTimezoneSec(rec.OffsetTimeOriginal) ??
      parseFlexibleTimezoneSec(rec.OffsetTimeDigitized) ??
      parseFlexibleTimezoneSec(rec.OffsetTime);

    const candidateDates = [
      rec.DateTimeOriginal,
      rec.CreateDate,
      rec.MediaCreateDate,
      rec.TrackCreateDate,
    ];
    let parsedDt: ParsedDateTimeResult | null = null;
    for (const candidate of candidateDates) {
      parsedDt = parseFlexibleDateTime(candidate, explicitOffset);
      if (parsedDt) break;
    }

    if (!parsedDt) {
      warnings.push(`ExifTool entry "${fileName}" has no valid timestamp; skipped.`);
      continue;
    }

    const description =
      asTrimmedString(rec.Description) ??
      asTrimmedString(rec.ImageDescription) ??
      asTrimmedString(rec['XMP-dc:Description']);

    const lat = parseCoordinateValue(rec.GPSLatitude, rec.GPSLatitudeRef);
    const lng = parseCoordinateValue(rec.GPSLongitude, rec.GPSLongitudeRef);
    const gps = validateGpsPair(lat, lng);

    const people = extractPeopleNames(rec.PersonInImage ?? rec['XMP:PersonInImage']);

    const entry: TakeoutEntry = {
      fileName,
      timestampMs: parsedDt.timestampMs,
      sourceFormat: 'exiftool-json',
    };
    if (sourcePath) entry.sourcePath = sourcePath;
    if (parsedDt.timezoneOffsetSec !== undefined) {
      entry.timezoneOffsetSec = parsedDt.timezoneOffsetSec;
    }
    if (description) entry.description = description;
    if (gps) {
      entry.latitude = gps[0];
      entry.longitude = gps[1];
    }
    if (people) entry.people = people;
    entries.push(entry);
  }
  return entries;
}

function parseTakeoutSidecarEntries(records: unknown[], warnings: string[]): TakeoutEntry[] {
  const entries: TakeoutEntry[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!isRecord(rec)) {
      warnings.push(`Takeout sidecar #${i} is not an object; skipped.`);
      continue;
    }

    const rawTitle = asTrimmedString(rec.title);
    if (!rawTitle) {
      warnings.push(`Takeout sidecar #${i} is missing "title"; skipped.`);
      continue;
    }
    const fileName = extractBasename(rawTitle);

    const takenTs = isRecord(rec.photoTakenTime) ? rec.photoTakenTime.timestamp : undefined;
    const creationTs = isRecord(rec.creationTime) ? rec.creationTime.timestamp : undefined;
    const parsedDt =
      parseFlexibleDateTime(takenTs) ?? parseFlexibleDateTime(creationTs);

    if (!parsedDt) {
      warnings.push(`Takeout sidecar "${fileName}" has no valid photoTakenTime/creationTime; skipped.`);
      continue;
    }

    const description = asTrimmedString(rec.description);

    // Prefer geoDataExif, falling back to geoData, ignoring (0, 0) sentinel coordinates
    const readGeoBlock = (block: unknown): [number, number] | undefined => {
      if (!isRecord(block)) return undefined;
      const lat = parseCoordinateValue(block.latitude);
      const lng = parseCoordinateValue(block.longitude);
      return validateGpsPair(lat, lng);
    };
    const gps = readGeoBlock(rec.geoDataExif) ?? readGeoBlock(rec.geoData);
    const people = extractPeopleNames(rec.people);

    const entry: TakeoutEntry = {
      fileName,
      timestampMs: parsedDt.timestampMs,
      sourceFormat: 'takeout-sidecars',
    };
    if (rawTitle.includes('/') || rawTitle.includes('\\')) {
      entry.sourcePath = rawTitle;
    }
    if (description) entry.description = description;
    if (gps) {
      entry.latitude = gps[0];
      entry.longitude = gps[1];
    }
    if (people) entry.people = people;
    entries.push(entry);
  }
  return entries;
}

function parseDateRestorerTuples(rows: unknown[], warnings: string[]): TakeoutEntry[] {
  const entries: TakeoutEntry[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!Array.isArray(row) || row.length < 5) {
      warnings.push(`Date Restorer tuple #${i} is malformed; skipped.`);
      continue;
    }

    const dedupKey = asTrimmedString(row[0]);
    const mediaKey = asTrimmedString(row[1]);
    const rawName = typeof row[2] === 'string' ? row[2].trim() : '';
    const rawTs = row[3];
    const rawTz = row[4];

    if (!dedupKey || !mediaKey) {
      warnings.push(`Date Restorer tuple #${i} is missing dedupKey/mediaKey; skipped.`);
      continue;
    }

    const parsedDt = parseFlexibleDateTime(rawTs);
    if (!parsedDt) {
      warnings.push(`Date Restorer tuple #${i} ("${rawName || mediaKey}") has invalid timestamp; skipped.`);
      continue;
    }

    const tzSec = parseFlexibleTimezoneSec(rawTz);
    const entry: TakeoutEntry = {
      fileName: rawName ? extractBasename(rawName) : `${mediaKey}.bin`,
      mediaKey,
      dedupKey,
      timestampMs: parsedDt.timestampMs,
      sourceFormat: 'date-restorer-tuples',
    };
    if (rawName.includes('/') || rawName.includes('\\')) {
      entry.sourcePath = rawName;
    }
    if (tzSec !== undefined) {
      entry.timezoneOffsetSec = tzSec;
    }
    entries.push(entry);
  }
  return entries;
}

function parseFixerJsonEntries(records: unknown[], warnings: string[]): TakeoutEntry[] {
  const entries: TakeoutEntry[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!isRecord(rec)) {
      warnings.push(`Fixer JSON item #${i} is not an object; skipped.`);
      continue;
    }

    const rawPath =
      asTrimmedString(rec.path) ??
      asTrimmedString(rec.sourcePath) ??
      asTrimmedString(rec.sourceFile);
    const rawName =
      asTrimmedString(rec.fileName) ??
      asTrimmedString(rec.filename) ??
      asTrimmedString(rec.file_name) ??
      asTrimmedString(rec.title) ??
      rawPath;

    const mediaKey = asTrimmedString(rec.mediaKey ?? rec.media_key);
    const dedupKey = asTrimmedString(rec.dedupKey ?? rec.dedup_key);

    if (!rawName && !mediaKey && !dedupKey) {
      warnings.push(`Fixer JSON item #${i} is missing filename and keys; skipped.`);
      continue;
    }

    const explicitTz =
      parseFlexibleTimezoneSec(rec.timezoneOffsetSec) ??
      parseFlexibleTimezoneSec(rec.timezoneSec) ??
      parseFlexibleTimezoneSec(rec.timezoneOffset) ??
      parseFlexibleTimezoneSec(rec.timezone_offset) ??
      parseFlexibleTimezoneSec(rec.tzSec) ??
      parseFlexibleTimezoneSec(rec.tz_sec);

    const rawTs =
      rec.correctedTimestamp ??
      rec.timestamp ??
      rec.photoTakenTime ??
      rec.dateTaken ??
      rec.correctedDate ??
      rec.date_taken;

    const unwrappedTs = isRecord(rawTs) ? rawTs.timestamp : rawTs;
    const parsedDt = parseFlexibleDateTime(unwrappedTs, explicitTz);
    if (!parsedDt) {
      warnings.push(`Fixer JSON item "${rawName ?? mediaKey ?? i}" has invalid timestamp; skipped.`);
      continue;
    }

    const description = asTrimmedString(rec.description ?? rec.caption);
    const lat = parseCoordinateValue(rec.latitude ?? rec.lat);
    const lng = parseCoordinateValue(rec.longitude ?? rec.lng ?? rec.lon);
    const gps = validateGpsPair(lat, lng);
    const people = extractPeopleNames(rec.people);

    const fileName = rawName ? extractBasename(rawName) : `${mediaKey ?? dedupKey}.bin`;
    const entry: TakeoutEntry = {
      fileName,
      timestampMs: parsedDt.timestampMs,
      sourceFormat: 'fixer-json',
    };
    if (rawPath) entry.sourcePath = rawPath;
    else if (rawName && (rawName.includes('/') || rawName.includes('\\'))) {
      entry.sourcePath = rawName;
    }
    if (mediaKey) entry.mediaKey = mediaKey;
    if (dedupKey) entry.dedupKey = dedupKey;
    if (parsedDt.timezoneOffsetSec !== undefined) {
      entry.timezoneOffsetSec = parsedDt.timezoneOffsetSec;
    }
    if (description) entry.description = description;
    if (gps) {
      entry.latitude = gps[0];
      entry.longitude = gps[1];
    }
    if (people) entry.people = people;
    entries.push(entry);
  }
  return entries;
}

/**
 * RFC 4180 compliant CSV parser supporting quoted commas, escaped quotes (`""`),
 * embedded newlines within quoted fields, and CRLF/LF/CR line endings.
 */
function parseRfc4180Csv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  const len = text.length;
  let i = 0;

  while (i < len) {
    if (text.charCodeAt(i) === 34) {
      // Quoted field: slice spans between escaped "" pairs to avoid char-by-char concat
      i++;
      let field = '';
      let spanStart = i;
      while (i < len) {
        if (text.charCodeAt(i) === 34) {
          if (i + 1 < len && text.charCodeAt(i + 1) === 34) {
            field += text.slice(spanStart, i + 1);
            i += 2;
            spanStart = i;
          } else {
            field += text.slice(spanStart, i);
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      // Consume any trailing chars until delimiter/newline
      const tailStart = i;
      while (i < len) {
        const c = text.charCodeAt(i);
        if (c === 44 || c === 13 || c === 10) break;
        i++;
      }
      if (i > tailStart) field += text.slice(tailStart, i);
      row.push(field);
    } else {
      // Unquoted field: single zero-copy slice
      const start = i;
      while (i < len) {
        const c = text.charCodeAt(i);
        if (c === 44 || c === 13 || c === 10) break;
        i++;
      }
      row.push(text.slice(start, i));
    }

    if (i < len) {
      const delim = text.charCodeAt(i);
      if (delim === 44) {
        i++;
        if (i === len) {
          row.push('');
        }
      } else if (delim === 13) {
        rows.push(row);
        row = [];
        i += i + 1 < len && text.charCodeAt(i + 1) === 10 ? 2 : 1;
      } else if (delim === 10) {
        rows.push(row);
        row = [];
        i++;
      }
    }
  }

  if (row.length > 0) {
    rows.push(row);
  }

  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
}

function normalizeHeaderKey(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

const CSV_FILENAME_HEADERS = new Set([
  'filename',
  'file',
  'sourcefile',
  'path',
  'filepath',
  'title',
  'name',
]);
const CSV_TIMESTAMP_HEADERS = new Set([
  'timestamp',
  'correctedtimestamp',
  'correcteddate',
  'datetaken',
  'phototakentime',
  'datetimeoriginal',
  'originaltakenat',
  'takenat',
  'date',
  'datetime',
]);
const CSV_TIMEZONE_HEADERS = new Set([
  'timezoneoffset',
  'timezoneoffsetsec',
  'timezonesec',
  'tzsec',
  'timezone',
  'tz',
  'offsettimeoriginal',
  'offset',
]);
const CSV_DESCRIPTION_HEADERS = new Set([
  'description',
  'caption',
  'imagedescription',
  'desc',
]);
const CSV_LAT_HEADERS = new Set(['latitude', 'lat', 'gpslatitude']);
const CSV_LNG_HEADERS = new Set(['longitude', 'lng', 'lon', 'long', 'gpslongitude']);
const CSV_MEDIA_KEY_HEADERS = new Set(['mediakey']);
const CSV_DEDUP_KEY_HEADERS = new Set(['dedupkey']);

function parseFixerCsv(text: string): ParsedTakeoutInput {
  const rows = parseRfc4180Csv(text);
  if (rows.length === 0) {
    throw new Error('Takeout CSV input is empty.');
  }

  const headers = rows[0].map(normalizeHeaderKey);
  const findCol = (aliases: ReadonlySet<string>): number =>
    headers.findIndex((h) => aliases.has(h));

  const fileCol = findCol(CSV_FILENAME_HEADERS);
  const tsCol = findCol(CSV_TIMESTAMP_HEADERS);
  const tzCol = findCol(CSV_TIMEZONE_HEADERS);
  const descCol = findCol(CSV_DESCRIPTION_HEADERS);
  const latCol = findCol(CSV_LAT_HEADERS);
  const lngCol = findCol(CSV_LNG_HEADERS);
  const mediaKeyCol = findCol(CSV_MEDIA_KEY_HEADERS);
  const dedupKeyCol = findCol(CSV_DEDUP_KEY_HEADERS);

  if ((fileCol === -1 && mediaKeyCol === -1 && dedupKeyCol === -1) || tsCol === -1) {
    throw new Error(
      'Unrecognized Takeout input: expected valid JSON or CSV with filename and timestamp columns.'
    );
  }

  const warnings: string[] = [];
  const entries: TakeoutEntry[] = [];

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const rawFile = fileCol >= 0 ? (r[fileCol] ?? '').trim() : '';
    const mediaKey = mediaKeyCol >= 0 ? asTrimmedString(r[mediaKeyCol]) : undefined;
    const dedupKey = dedupKeyCol >= 0 ? asTrimmedString(r[dedupKeyCol]) : undefined;

    if (!rawFile && !mediaKey && !dedupKey) {
      warnings.push(`CSV row ${i + 1} is missing filename and keys; skipped.`);
      continue;
    }

    const explicitTz = tzCol >= 0 ? parseFlexibleTimezoneSec(r[tzCol]) : undefined;
    const parsedDt = parseFlexibleDateTime(r[tsCol], explicitTz);
    if (!parsedDt) {
      warnings.push(`CSV row ${i + 1} ("${rawFile || mediaKey || dedupKey}") has invalid timestamp; skipped.`);
      continue;
    }

    const description = descCol >= 0 ? asTrimmedString(r[descCol]) : undefined;
    const lat = latCol >= 0 ? parseCoordinateValue(r[latCol]) : undefined;
    const lng = lngCol >= 0 ? parseCoordinateValue(r[lngCol]) : undefined;
    const gps = validateGpsPair(lat, lng);

    const entry: TakeoutEntry = {
      fileName: rawFile ? extractBasename(rawFile) : `${mediaKey ?? dedupKey}.bin`,
      timestampMs: parsedDt.timestampMs,
      sourceFormat: 'fixer-csv',
    };
    if (rawFile.includes('/') || rawFile.includes('\\')) {
      entry.sourcePath = rawFile;
    }
    if (mediaKey) entry.mediaKey = mediaKey;
    if (dedupKey) entry.dedupKey = dedupKey;
    if (parsedDt.timezoneOffsetSec !== undefined) {
      entry.timezoneOffsetSec = parsedDt.timezoneOffsetSec;
    }
    if (description) entry.description = description;
    if (gps) {
      entry.latitude = gps[0];
      entry.longitude = gps[1];
    }
    entries.push(entry);
  }

  return {
    format: 'fixer-csv',
    entries,
    warnings,
  };
}

/**
 * Auto-detects and parses all 5 real-world Takeout / metadata input formats:
 * `exiftool-json`, `takeout-sidecars`, `fixer-json`, `date-restorer-tuples`, and `fixer-csv`.
 */
export function parseTakeoutInput(rawText: string): ParsedTakeoutInput {
  if (typeof rawText !== 'string') {
    throw new Error('Takeout input must be a non-empty string.');
  }
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (trimmed.length === 0) {
    throw new Error('Takeout input is empty.');
  }

  const warnings: string[] = [];

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err: unknown) {
      throw new Error(`Failed to parse Takeout JSON input: ${errorMessage(err)}`);
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        throw new Error('Takeout JSON array is empty; cannot detect format.');
      }
      const first = parsed[0];
      if (Array.isArray(first)) {
        return {
          format: 'date-restorer-tuples',
          entries: parseDateRestorerTuples(parsed, warnings),
          warnings,
        };
      }
      if (isTakeoutSidecarObject(first)) {
        return {
          format: 'takeout-sidecars',
          entries: parseTakeoutSidecarEntries(parsed, warnings),
          warnings,
        };
      }
      if (isExifToolObject(first)) {
        return {
          format: 'exiftool-json',
          entries: parseExifToolEntries(parsed, warnings),
          warnings,
        };
      }
      if (parsed.some(isFixerJsonObject)) {
        return {
          format: 'fixer-json',
          entries: parseFixerJsonEntries(parsed, warnings),
          warnings,
        };
      }
      throw new Error('Unrecognized Takeout JSON array structure.');
    }

    if (isRecord(parsed)) {
      // 1. Single Google Takeout sidecar object
      if (isTakeoutSidecarObject(parsed)) {
        return {
          format: 'takeout-sidecars',
          entries: parseTakeoutSidecarEntries([parsed], warnings),
          warnings,
        };
      }

      // 2. Wrapped Takeout sidecars `{ sidecars: [...] }`
      if (Array.isArray(parsed.sidecars)) {
        return {
          format: 'takeout-sidecars',
          entries: parseTakeoutSidecarEntries(parsed.sidecars, warnings),
          warnings,
        };
      }

      // 3. Date Restorer tuple payload `{ targetAccount?, items: [[...]] }`
      if (Array.isArray(parsed.items)) {
        const account = asTrimmedString(parsed.targetAccount ?? parsed.account);
        if (parsed.items.length > 0 && Array.isArray(parsed.items[0])) {
          return {
            format: 'date-restorer-tuples',
            entries: parseDateRestorerTuples(parsed.items, warnings),
            account,
            warnings,
          };
        }
        if (parsed.items.length > 0 && isTakeoutSidecarObject(parsed.items[0])) {
          return {
            format: 'takeout-sidecars',
            entries: parseTakeoutSidecarEntries(parsed.items, warnings),
            account,
            warnings,
          };
        }
        if (parsed.items.length > 0 && isExifToolObject(parsed.items[0])) {
          return {
            format: 'exiftool-json',
            entries: parseExifToolEntries(parsed.items, warnings),
            account,
            warnings,
          };
        }
        // Fixer JSON `{ account?, items: [...] }` (or empty date-restorer if targetAccount present)
        if (parsed.items.length === 0 && parsed.targetAccount !== undefined) {
          return {
            format: 'date-restorer-tuples',
            entries: [],
            account,
            warnings,
          };
        }
        if (parsed.items.length > 0 && !parsed.items.some(isFixerJsonObject)) {
          throw new Error(
            'Unrecognized Takeout JSON "items" structure: elements lack filename/key and timestamp fields.'
          );
        }
        return {
          format: 'fixer-json',
          entries: parseFixerJsonEntries(parsed.items, warnings),
          account,
          warnings,
        };
      }

      // 4. Wrapped `{ files: [...] }` or `{ results: [...] }`
      const wrappedList = Array.isArray(parsed.files)
        ? parsed.files
        : Array.isArray(parsed.results)
          ? parsed.results
          : null;
      if (wrappedList) {
        const account = asTrimmedString(parsed.account ?? parsed.targetAccount);
        if (wrappedList.length > 0 && isTakeoutSidecarObject(wrappedList[0])) {
          return {
            format: 'takeout-sidecars',
            entries: parseTakeoutSidecarEntries(wrappedList, warnings),
            account,
            warnings,
          };
        }
        if (wrappedList.length > 0 && isExifToolObject(wrappedList[0])) {
          return {
            format: 'exiftool-json',
            entries: parseExifToolEntries(wrappedList, warnings),
            account,
            warnings,
          };
        }
        if (wrappedList.length > 0 && !wrappedList.some(isFixerJsonObject)) {
          throw new Error(
            'Unrecognized Takeout JSON list structure: elements lack filename/key and timestamp fields.'
          );
        }
        return {
          format: 'fixer-json',
          entries: parseFixerJsonEntries(wrappedList, warnings),
          account,
          warnings,
        };
      }

      // 5. Single ExifTool object
      if (isExifToolObject(parsed)) {
        return {
          format: 'exiftool-json',
          entries: parseExifToolEntries([parsed], warnings),
          warnings,
        };
      }

      throw new Error(
        'Unrecognized Takeout JSON object: expected Takeout sidecar, ExifTool JSON, Date Restorer tuples, or Fixer JSON.'
      );
    }

    throw new Error('Takeout JSON root must be an object or array.');
  }

  return parseFixerCsv(trimmed);
}

// ===========================================================================
// Filename Normalization & Reconciliation
// ===========================================================================

const LOCALIZED_EDITED_SUFFIXES = [
  'edited',
  'bearbeitet',
  'modifié',
  'modifie',
  'editado',
  'modificato',
  'bewerkt',
  'redigerad',
  'redigeret',
  'redigert',
  'muokattu',
  'změněno',
  'zmeneno',
  'edytowane',
  'düzenlendi',
  'duzenlendi',
  'szerkesztve',
  'измененный',
  'отредактировано',
  '編集済み',
  '수정됨',
  '已编辑',
  '已編輯',
];

const EDITED_SUFFIX_ALT = LOCALIZED_EDITED_SUFFIXES.join('|');
// Matches `stem-edited.ext`, `stem(1)-edited.ext`, or `stem-edited(1).ext`
// while preserving any `(N)` duplicate suffix verbatim.
const EDITED_SUFFIX_RE = new RegExp(
  `^(.*?)-(?:${EDITED_SUFFIX_ALT})(\\s*\\(\\d+\\))?(\\.[a-z0-9]{1,8})?$`,
  'i'
);

function normalizeExactFileName(raw: string): string {
  return extractBasename(raw).toLowerCase();
}

function stripLocalizedEditedSuffix(normalizedBase: string): string | null {
  const match = normalizedBase.match(EDITED_SUFFIX_RE);
  if (!match) return null;
  const stem = match[1];
  if (!stem) return null;
  const dupIdx = match[2] ?? '';
  const ext = match[3] ?? '';
  return `${stem}${dupIdx}${ext}`;
}

function isSameUtcCalendarDay(msA: number, msB: number): boolean {
  return Math.floor(msA / DAY_MS) === Math.floor(msB / DAY_MS);
}

function hasValidCloudGps(item: MediaItem): boolean {
  return normalizeGeoCoordinates(item.geoLocation?.coordinates) !== null;
}

/**
 * Reconciles parsed local Takeout / ExifTool / Fixer metadata entries against
 * the Google Photos cloud library index using strict collision-safe matching.
 */
export function reconcileTakeoutAgainstCloud(
  entries: readonly TakeoutEntry[],
  cloudItems: readonly MediaItem[],
  format: TakeoutSourceFormat,
  options: TakeoutReconcileOptions = {}
): TakeoutReconciliationReport {
  const toleranceSec =
    typeof options?.toleranceSec === 'number' && Number.isFinite(options.toleranceSec)
      ? Math.max(0, options.toleranceSec)
      : 60;
  const includeTimezoneOnly = Boolean(options.includeTimezoneOnly);

  const byMediaKeyIdx = new Map<string, number>();
  const byDedupKeyIdx = new Map<string, number>();
  const useWasm = isWasmAccelActive() && entries.length > 0 && cloudItems.length > 0;
  const byExactFileName = useWasm ? null : new Map<string, MediaItem[]>();

  for (let i = 0; i < cloudItems.length; i++) {
    const item = cloudItems[i];
    if (item.mediaKey) byMediaKeyIdx.set(item.mediaKey, i);
    if (item.dedupKey) byDedupKeyIdx.set(item.dedupKey, i);

    if (byExactFileName && typeof item.fileName === 'string' && item.fileName.trim().length > 0) {
      const norm = normalizeExactFileName(item.fileName);
      let bucket = byExactFileName.get(norm);
      if (!bucket) {
        bucket = [];
        byExactFileName.set(norm, bucket);
      }
      bucket.push(item);
    }
  }

  let wasmMatches: Int32Array | null = null;
  if (useWasm) {
    const m = cloudItems.length;
    const k = entries.length;
    const cloudNames = new Array<string>(m);
    const cloudTsMs = new Float64Array(m);
    const cloudCreationMs = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      const c = cloudItems[i];
      cloudNames[i] = typeof c.fileName === 'string' ? c.fileName : '';
      cloudTsMs[i] = typeof c.timestamp === 'number' ? c.timestamp : Number.NaN;
      cloudCreationMs[i] =
        typeof c.creationTimestamp === 'number' ? c.creationTimestamp : Number.NaN;
    }

    const entryNames = new Array<string>(k);
    const entryTsMs = new Float64Array(k);
    const prematchedIdx = new Int32Array(k);
    for (let i = 0; i < k; i++) {
      const e = entries[i];
      entryNames[i] = e.fileName;
      entryTsMs[i] = e.timestampMs;
      let pre = -1;
      if (e.mediaKey) {
        const idx = byMediaKeyIdx.get(e.mediaKey);
        if (idx !== undefined) pre = idx;
      }
      if (pre < 0 && e.dedupKey) {
        const idx = byDedupKeyIdx.get(e.dedupKey);
        if (idx !== undefined) pre = idx;
      }
      prematchedIdx[i] = pre;
    }

    wasmMatches = reconcileTakeoutFilenameWasm(
      cloudNames,
      cloudTsMs,
      cloudCreationMs,
      entryNames,
      entryTsMs,
      prematchedIdx
    );
  }

  interface ResolvedCandidate {
    kind: 'resolved';
    entry: TakeoutEntry;
    cloudItem: MediaItem;
    matchConfidence: ReconciliationDiffItem['matchConfidence'];
    localSec: number;
    targetTzSec: number;
    deltaSec?: number;
    timezoneOnlyDrift: boolean;
    descriptionMissingInCloud: boolean;
    gpsMissingInCloud: boolean;
    isMismatch: boolean;
    reason?: string;
  }
  type Pass1Outcome =
    | { kind: 'unmatched'; diff: ReconciliationDiffItem }
    | { kind: 'ambiguous'; diff: ReconciliationDiffItem }
    | ResolvedCandidate;

  const pass1: Pass1Outcome[] = new Array(entries.length);

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];

    let cloudItem: MediaItem | undefined;
    let matchConfidence: ReconciliationDiffItem['matchConfidence'] = 'none';

    if (wasmMatches !== null) {
      const base = i * 3;
      const st = wasmMatches[base];
      const cIdx = wasmMatches[base + 1];
      const aux = wasmMatches[base + 2];

      if (st === 0) {
        pass1[i] = {
          kind: 'unmatched',
          diff: {
            entry,
            matchConfidence: 'none',
            status: 'unmatched',
            reason: `No cloud item matched filename "${entry.fileName}".`,
          },
        };
        continue;
      }
      if (st === 1) {
        const creationCount = (aux >>> 16) & 0xffff;
        const totalCandidates = aux & 0xffff;
        pass1[i] = {
          kind: 'ambiguous',
          diff: {
            entry,
            matchConfidence: 'none',
            status: 'ambiguous',
            reason: `Ambiguous filename "${entry.fileName}": ${creationCount} of ${totalCandidates} cloud items share creationTimestamp within 24h.`,
          },
        };
        continue;
      }
      if (st === 2) {
        pass1[i] = {
          kind: 'ambiguous',
          diff: {
            entry,
            matchConfidence: 'none',
            status: 'ambiguous',
            reason: `Ambiguous filename "${entry.fileName}": matched ${aux} cloud items with no unique timestamp disambiguation.`,
          },
        };
        continue;
      }

      cloudItem = cloudItems[cIdx];
      matchConfidence =
        st === 3 ? 'exact-key' : st === 4 ? 'exact-filename' : 'disambiguated';
    } else {
      // Tier 1: Exact mediaKey or dedupKey match
      if (entry.mediaKey) {
        const idx = byMediaKeyIdx.get(entry.mediaKey);
        if (idx !== undefined) {
          cloudItem = cloudItems[idx];
          matchConfidence = 'exact-key';
        }
      }
      if (!cloudItem && entry.dedupKey) {
        const idx = byDedupKeyIdx.get(entry.dedupKey);
        if (idx !== undefined) {
          cloudItem = cloudItems[idx];
          matchConfidence = 'exact-key';
        }
      }

      // Tier 2 & 3: Normalized filename match (exact first, then localized `-edited` fallback)
      if (!cloudItem) {
        const normName = normalizeExactFileName(entry.fileName);
        let candidates = normName && byExactFileName ? byExactFileName.get(normName) : undefined;
        if ((!candidates || candidates.length === 0) && byExactFileName) {
          const unEdited = stripLocalizedEditedSuffix(normName);
          if (unEdited) {
            candidates = byExactFileName.get(unEdited);
          }
        }

        if (!candidates || candidates.length === 0) {
          pass1[i] = {
            kind: 'unmatched',
            diff: {
              entry,
              matchConfidence: 'none',
              status: 'unmatched',
              reason: `No cloud item matched filename "${entry.fileName}".`,
            },
          };
          continue;
        }

        if (candidates.length === 1) {
          cloudItem = candidates[0];
          matchConfidence = 'exact-filename';
        } else {
          // Multi-candidate disambiguation (zero intermediate array allocations):
          // 1) Exactly 1 candidate with creationTimestamp within 24h of entry.timestampMs
          let creationCount = 0;
          let creationMatch: MediaItem | undefined;
          for (let c = 0; c < candidates.length; c++) {
            const cand = candidates[c];
            if (
              isValidTimestampMs(cand.creationTimestamp) &&
              Math.abs(cand.creationTimestamp - entry.timestampMs) <= DAY_MS
            ) {
              creationCount++;
              creationMatch = cand;
            }
          }

          if (creationCount === 1 && creationMatch) {
            cloudItem = creationMatch;
            matchConfidence = 'disambiguated';
          } else if (creationCount > 1) {
            pass1[i] = {
              kind: 'ambiguous',
              diff: {
                entry,
                matchConfidence: 'none',
                status: 'ambiguous',
                reason: `Ambiguous filename "${entry.fileName}": ${creationCount} of ${candidates.length} cloud items share creationTimestamp within 24h.`,
              },
            };
            continue;
          } else {
            // 2) Fallback: exactly 1 candidate whose cloud timestamp is on the same UTC calendar day
            let sameDayCount = 0;
            let sameDayMatch: MediaItem | undefined;
            for (let c = 0; c < candidates.length; c++) {
              const cand = candidates[c];
              if (
                isValidTimestampMs(cand.timestamp) &&
                isSameUtcCalendarDay(cand.timestamp, entry.timestampMs)
              ) {
                sameDayCount++;
                sameDayMatch = cand;
                if (sameDayCount > 1) break;
              }
            }
            if (sameDayCount === 1 && sameDayMatch) {
              cloudItem = sameDayMatch;
              matchConfidence = 'disambiguated';
            } else {
              pass1[i] = {
                kind: 'ambiguous',
                diff: {
                  entry,
                  matchConfidence: 'none',
                  status: 'ambiguous',
                  reason: `Ambiguous filename "${entry.fileName}": matched ${candidates.length} cloud items with no unique timestamp disambiguation.`,
                },
              };
              continue;
            }
          }
        }
      }
    }

    // Compute timestamp, timezone, description, and GPS diffs against matched cloudItem
    const localSec = Math.round(entry.timestampMs / 1000);
    const hasCloudTs = isValidTimestampMs(cloudItem.timestamp);
    const cloudSec = hasCloudTs ? Math.round(cloudItem.timestamp / 1000) : null;
    const deltaSec = cloudSec !== null ? localSec - cloudSec : undefined;
    const absDeltaSec = deltaSec !== undefined ? Math.abs(deltaSec) : Number.POSITIVE_INFINITY;

    const hasTimestampMismatch = absDeltaSec > 0 && absDeltaSec >= toleranceSec;

    const cloudTzAvailable =
      typeof cloudItem.timezoneOffset === 'number' && Number.isFinite(cloudItem.timezoneOffset);
    const cloudTzSec = cloudTzAvailable
      ? normalizeTimezoneSeconds(cloudItem.timezoneOffset)
      : undefined;

    const timezoneOnlyDrift =
      !hasTimestampMismatch &&
      entry.timezoneOffsetSec !== undefined &&
      cloudTzSec !== undefined &&
      entry.timezoneOffsetSec !== cloudTzSec;

    const descriptionMissingInCloud =
      Boolean(entry.description?.trim()) && !cloudItem.descriptionFull?.trim();
    const gpsMissingInCloud =
      entry.latitude != null && entry.longitude != null && !hasValidCloudGps(cloudItem);

    const isMismatch = hasTimestampMismatch || (timezoneOnlyDrift && includeTimezoneOnly);
    const targetTzSec =
      entry.timezoneOffsetSec !== undefined
        ? Math.trunc(entry.timezoneOffsetSec)
        : (cloudTzSec ?? 0);

    let reason: string | undefined;
    if (!hasCloudTs) {
      reason = 'Cloud item is missing a valid timestamp.';
    } else if (timezoneOnlyDrift) {
      reason = `Timezone offset differs (local ${entry.timezoneOffsetSec}s vs cloud ${cloudTzSec}s).`;
    }

    pass1[i] = {
      kind: 'resolved',
      entry,
      cloudItem,
      matchConfidence,
      localSec,
      targetTzSec,
      deltaSec,
      timezoneOnlyDrift,
      descriptionMissingInCloud,
      gpsMissingInCloud,
      isMismatch,
      reason,
    };
  }

  // Detect many-to-one input collisions where >= 2 input entries resolve to the
  // same cloudItem.mediaKey or cloudItem.dedupKey.
  const parent = new Int32Array(entries.length);
  for (let i = 0; i < entries.length; i++) parent[i] = i;
  const findRoot = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const unionIdx = (a: number, b: number): void => {
    const ra = findRoot(a);
    const rb = findRoot(b);
    if (ra !== rb) {
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  };

  const firstIdxByMediaKey = new Map<string, number>();
  const firstIdxByDedupKey = new Map<string, number>();
  for (let i = 0; i < pass1.length; i++) {
    const item = pass1[i];
    if (item.kind !== 'resolved') continue;
    const mk = item.cloudItem.mediaKey;
    const dk = item.cloudItem.dedupKey;
    if (mk) {
      const prev = firstIdxByMediaKey.get(mk);
      if (prev !== undefined) unionIdx(prev, i);
      else firstIdxByMediaKey.set(mk, i);
    }
    if (dk) {
      const prev = firstIdxByDedupKey.get(dk);
      if (prev !== undefined) unionIdx(prev, i);
      else firstIdxByDedupKey.set(dk, i);
    }
  }

  interface CollisionGroupState {
    firstIndex: number;
    localSec: number;
    targetTzSec: number;
    hasConflict: boolean;
  }
  const groupStateByRoot = new Map<number, CollisionGroupState>();
  for (let i = 0; i < pass1.length; i++) {
    const item = pass1[i];
    if (item.kind !== 'resolved') continue;
    const root = findRoot(i);
    const existing = groupStateByRoot.get(root);
    if (!existing) {
      groupStateByRoot.set(root, {
        firstIndex: i,
        localSec: item.localSec,
        targetTzSec: item.targetTzSec,
        hasConflict: false,
      });
    } else if (
      existing.localSec !== item.localSec ||
      existing.targetTzSec !== item.targetTzSec
    ) {
      existing.hasConflict = true;
    }
  }

  const mismatches: ReconciliationDiffItem[] = [];
  const matched: ReconciliationDiffItem[] = [];
  const ambiguous: ReconciliationDiffItem[] = [];
  const unmatched: ReconciliationDiffItem[] = [];
  const descriptionBackfillCandidates: ReconciliationDiffItem[] = [];
  const restoreRows: DateRestoreRow[] = [];
  const backfilledTargetKeys = new Set<string>();
  const gpsGapTargetKeys = new Set<string>();
  let gpsGapCount = 0;

  for (let i = 0; i < pass1.length; i++) {
    const item = pass1[i];
    if (item.kind === 'unmatched') {
      unmatched.push(item.diff);
      continue;
    }
    if (item.kind === 'ambiguous') {
      ambiguous.push(item.diff);
      continue;
    }

    const root = findRoot(i);
    const groupState = groupStateByRoot.get(root)!;

    if (groupState.hasConflict) {
      ambiguous.push({
        entry: item.entry,
        cloudItem: item.cloudItem,
        matchConfidence: 'none',
        status: 'ambiguous',
        reason: 'Multiple Takeout entries map to the same cloud item with conflicting dates',
      });
      continue;
    }

    const isDeduplicatedExtra = i !== groupState.firstIndex;
    const targetIdentityKey = item.cloudItem.dedupKey || item.cloudItem.mediaKey;

    if (isDeduplicatedExtra) {
      const dedupDiff: ReconciliationDiffItem = {
        entry: item.entry,
        cloudItem: item.cloudItem,
        matchConfidence: item.matchConfidence,
        status: 'matched',
        deltaSec: item.deltaSec,
        timezoneOnlyDrift: item.timezoneOnlyDrift,
        descriptionMissingInCloud: item.descriptionMissingInCloud,
        gpsMissingInCloud: item.gpsMissingInCloud,
        reason: 'Deduplicated: identical target date already staged for this cloud item.',
      };
      matched.push(dedupDiff);
      if (item.descriptionMissingInCloud && !backfilledTargetKeys.has(targetIdentityKey)) {
        backfilledTargetKeys.add(targetIdentityKey);
        descriptionBackfillCandidates.push(dedupDiff);
      }
      if (item.gpsMissingInCloud && !gpsGapTargetKeys.has(targetIdentityKey)) {
        gpsGapTargetKeys.add(targetIdentityKey);
        gpsGapCount++;
      }
      continue;
    }

    const diffItem: ReconciliationDiffItem = {
      entry: item.entry,
      cloudItem: item.cloudItem,
      matchConfidence: item.matchConfidence,
      status: item.isMismatch ? 'mismatch' : 'matched',
      deltaSec: item.deltaSec,
      timezoneOnlyDrift: item.timezoneOnlyDrift,
      descriptionMissingInCloud: item.descriptionMissingInCloud,
      gpsMissingInCloud: item.gpsMissingInCloud,
    };
    if (item.reason !== undefined) {
      diffItem.reason = item.reason;
    }

    if (item.descriptionMissingInCloud && !backfilledTargetKeys.has(targetIdentityKey)) {
      backfilledTargetKeys.add(targetIdentityKey);
      descriptionBackfillCandidates.push(diffItem);
    }
    if (item.gpsMissingInCloud && !gpsGapTargetKeys.has(targetIdentityKey)) {
      gpsGapTargetKeys.add(targetIdentityKey);
      gpsGapCount++;
    }

    if (item.isMismatch) {
      mismatches.push(diffItem);
      restoreRows.push([
        item.cloudItem.dedupKey,
        item.cloudItem.mediaKey,
        item.cloudItem.fileName || item.entry.fileName,
        item.localSec,
        item.targetTzSec,
        item.entry.sourceFormat,
      ]);
    } else {
      matched.push(diffItem);
    }
  }

  const dateRestorePayload: DateRestorePayload = {
    targetAccount: asTrimmedString(options.account),
    generatedAt: new Date().toISOString(),
    items: restoreRows,
  };

  return {
    format,
    totalInputEntries: entries.length,
    mismatches,
    matched,
    ambiguous,
    unmatched,
    descriptionBackfillCandidates,
    gpsGapCount,
    dateRestorePayload,
  };
}

/**
 * Applies a Takeout reconciliation report via `DateRestorerEngine` (canary or
 * full batch), optionally backfills missing descriptions via 20x multiplexed
 * `setItemsDescriptionBatch`, and reconciles updated metadata into `store`.
 */
export async function applyTakeoutReconciliation(
  report: TakeoutReconciliationReport,
  deps: TakeoutApplyDeps,
  options: TakeoutApplyOptions = {}
): Promise<TakeoutApplyResult> {
  const startMs = Date.now();
  const canary = Boolean(options.canaryOnly);
  const flipTimezone = Boolean(options.flipTimezone);
  const alsoBackfillDescriptions = Boolean(options.alsoBackfillDescriptions);
  const isStopped = deps.isStopped ?? (() => false);
  const isActive = (): boolean => !isStopped();

  let datesApplied = 0;
  let datesFailed = 0;
  let datesSkipped = 0;
  let descriptionsApplied = 0;
  let descriptionsFailed = 0;
  let stopped = false;

  // Track per-mediaKey delta patches so local store reconciliation only
  // overwrites fields that were actually updated during this run.
  interface StorePatchEntry {
    base: MediaItem;
    patch: Partial<Pick<MediaItem, 'timestamp' | 'timezoneOffset' | 'descriptionFull'>>;
  }
  const patchedByMediaKey = new Map<string, StorePatchEntry>();

  const stageStorePatch = (
    baseItem: MediaItem,
    patch: Partial<Pick<MediaItem, 'timestamp' | 'timezoneOffset' | 'descriptionFull'>>
  ): void => {
    const existing = patchedByMediaKey.get(baseItem.mediaKey);
    if (existing) {
      existing.patch = { ...existing.patch, ...patch };
    } else {
      patchedByMediaKey.set(baseItem.mediaKey, { base: baseItem, patch: { ...patch } });
    }
  };

  const payload = report.dateRestorePayload;
  const totalDateRows = payload.items.length;

  if (isStopped()) {
    return {
      datesApplied: 0,
      datesFailed: 0,
      datesSkipped: totalDateRows,
      descriptionsApplied: 0,
      descriptionsFailed: 0,
      stopped: true,
      canary,
      elapsedMs: Date.now() - startMs,
    };
  }

  // Phase 1: Timestamp restoration via DateRestorerEngine
  if (totalDateRows > 0) {
    if (canary) {
      // Run payload & account validation up front so account mismatches fail fast
      deps.dateRestorer.validatePayload(payload, options.account);
      try {
        const canaryRes = await deps.dateRestorer.testOneItem(
          payload,
          flipTimezone,
          () => !deps.isStopped?.()
        );
        datesApplied = 1;
        datesSkipped = Math.max(0, totalDateRows - 1);

        if (deps.isStopped?.()) {
          stopped = true;
        } else {
          const firstCloud = report.mismatches[0]?.cloudItem;
          if (firstCloud) {
            stageStorePatch(firstCloud, {
              timestamp: canaryRes.sent.timestampSec * 1000,
              timezoneOffset: canaryRes.sent.timezoneSec * 1000,
            });
          }
        }

        options.onProgress?.({
          phase: 'restore',
          current: 1,
          total: 1,
          message: `Canary restored timestamp for ${canaryRes.row[2]}`,
          elapsedMs: Date.now() - startMs,
        });
        options.onLog?.(
          'success',
          `Takeout canary date restore succeeded for ${canaryRes.row[2]}.`
        );
      } catch (err: unknown) {
        if (err instanceof TaskStoppedError || isStopped()) {
          stopped = true;
          datesSkipped = totalDateRows;
        } else {
          datesFailed = 1;
          datesSkipped = Math.max(0, totalDateRows - 1);
          options.onLog?.(
            'error',
            `Takeout canary date restore failed: ${errorMessage(err)}`
          );
        }
      }
    } else {
      const restoreRes = await deps.dateRestorer.runRestore(payload, {
        checkpointId: TAKEOUT_RECONCILE_CHECKPOINT_ID,
        resume: false,
        flipTimezone,
        keepScreenAwake: options.keepScreenAwake,
        account: options.account,
        isActive,
        onProgress: options.onProgress,
        onLog: options.onLog,
      });

      datesApplied = restoreRes.applied;
      datesFailed = restoreRes.failed;
      datesSkipped = restoreRes.skipped;
      stopped = restoreRes.stopped;

      if (restoreRes.applied > 0) {
        const checkpoint = deps.store
          ? await deps.store.getCheckpoint(TAKEOUT_RECONCILE_CHECKPOINT_ID)
          : null;
        const completedSet = checkpoint ? new Set(checkpoint.completedKeys) : null;

        let reconciledCount = 0;
        for (let i = 0; i < report.mismatches.length; i++) {
          const diff = report.mismatches[i];
          const row = payload.items[i];
          if (!diff?.cloudItem || !row) continue;

          if (completedSet) {
            if (!completedSet.has(row[0])) continue;
          } else if (restoreRes.failed > 0 || restoreRes.stopped) {
            if (reconciledCount >= restoreRes.applied) break;
          }

          const sentTzSec = flipTimezone ? (row[4] === 0 ? 0 : -row[4]) : row[4];
          stageStorePatch(diff.cloudItem, {
            timestamp: row[3] * 1000,
            timezoneOffset: sentTzSec * 1000,
          });
          reconciledCount++;
        }
      }
    }
  }

  // Phase 2: Optional 20x multiplexed description backfill
  if (alsoBackfillDescriptions && !stopped) {
    if (isStopped()) {
      stopped = true;
    } else {
      const validCandidates = report.descriptionBackfillCandidates.filter(
        (item): item is ReconciliationDiffItem & { cloudItem: MediaItem } =>
          item.cloudItem !== undefined && Boolean(item.entry.description?.trim())
      );
      const targets = canary ? validCandidates.slice(0, 1) : validCandidates;

      for (let offset = 0; offset < targets.length; offset += DESCRIPTION_BATCH_SIZE) {
        if (isStopped()) {
          stopped = true;
          break;
        }

        const chunk = targets.slice(offset, offset + DESCRIPTION_BATCH_SIZE);
        const batchInput = chunk.map((c) => ({
          dedupKey: c.cloudItem.dedupKey,
          description: c.entry.description!.trim(),
        }));

        try {
          const results = await deps.api.setItemsDescriptionBatch(batchInput);
          for (let i = 0; i < chunk.length; i++) {
            const candidate = chunk[i];
            const res = Array.isArray(results) ? results[i] : undefined;
            if (res?.ok === true) {
              descriptionsApplied++;
              stageStorePatch(candidate.cloudItem, {
                descriptionFull: batchInput[i].description,
              });
            } else {
              descriptionsFailed++;
              options.onLog?.(
                'warn',
                `Takeout description backfill failed for ${candidate.cloudItem.mediaKey}: ${errorMessage(res?.error ?? 'Missing or rejected batch response')}`
              );
            }
          }
        } catch (err: unknown) {
          if (err instanceof TaskStoppedError || isStopped()) {
            stopped = true;
            break;
          }
          descriptionsFailed += chunk.length;
          options.onLog?.(
            'error',
            `Takeout description batch failed (${chunk.length} items): ${errorMessage(err)}`
          );
        }

        options.onProgress?.({
          phase: 'restore',
          current: Math.min(targets.length, offset + chunk.length),
          total: targets.length,
          message: `Backfilled ${descriptionsApplied}/${targets.length} descriptions`,
          elapsedMs: Date.now() - startMs,
        });
      }
    }
  }

  // Phase 3: Reconcile updated timestamps & descriptions back into local store
  if (deps.store && patchedByMediaKey.size > 0) {
    const existingItems = await deps.store.getAllMedia();
    const existingByKey = new Map<string, MediaItem>(
      existingItems.map((it) => [it.mediaKey, it])
    );

    const toPersist: MediaItem[] = [];
    for (const [mediaKey, entry] of patchedByMediaKey) {
      const stored = existingByKey.get(mediaKey);
      toPersist.push({
        ...(stored ?? entry.base),
        ...entry.patch,
      });
    }
    await deps.store.putMediaBatch(toPersist);
  }

  return {
    datesApplied,
    datesFailed,
    datesSkipped,
    descriptionsApplied,
    descriptionsFailed,
    stopped,
    canary,
    elapsedMs: Date.now() - startMs,
  };
}
