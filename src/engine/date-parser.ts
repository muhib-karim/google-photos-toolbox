export interface ParsedDate {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
  hasTime: boolean;
  /** Timezone offset in minutes east of UTC (e.g. +120 for +02:00, 0 for Z/UTC), or null if unspecified */
  timezoneOffsetMinutes: number | null;
  /** Epoch milliseconds corresponding to the parsed date/time */
  timestampMs: number;
  /** Diagnostic label of the matched filename pattern */
  pattern: string;
}

const MIN_YEAR = 1900;
const MAX_YEAR = 2100;
const EPOCH_MIN_MS = Date.UTC(2000, 0, 1, 0, 0, 0, 0); // 946684800000
const EPOCH_MAX_MS = Date.UTC(2100, 0, 1, 0, 0, 0, 0); // 4102444800000

const EXTENSION_RE = /\.[a-zA-Z][a-zA-Z0-9]{0,5}$/;

// Pattern 1: ISO-8601 full datetime with optional fractional seconds & optional timezone
const RE_ISO8601 =
  /(?<!\d)((?:19|20)\d{2})-(\d{2})-(\d{2})[T ](\d{2})[:.-](\d{2})(?:[:.-](\d{2})(?:[.,](\d{1,9}))?)?(Z(?![a-zA-Z])|[+-]\d{2}:?\d{2})?(?!\d)/gi;

// Pattern 2: Pixel / subsecond compact (PXL_YYYYMMDD_HHMMSSmmm, YYYYMMDD_HHMMSSmmm)
const RE_COMPACT_MS =
  /(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})[_\- ](\d{2})(\d{2})(\d{2})(\d{3})(?!\d)/g;

// Pattern 3: Compact date + time with separator (YYYYMMDD_HHMMSS, Screenshot_YYYYMMDD-HHMMSS)
const RE_COMPACT_DT =
  /(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})[_\- T](\d{2})(\d{2})(\d{2})(?!\d)/g;

// Pattern 4: Separated date + time (YYYY-MM-DD-HH-MM-SS, YYYY_MM_DD_HH_MM_SS, macOS "at", optional ms)
const RE_SEPARATED_DT =
  /(?<!\d)((?:19|20)\d{2})[-_.](\d{2})[-_.](\d{2})(?:[-_ .T]| at )(\d{2})[-_.:](\d{2})[-_.:](\d{2})(?:[-_.,](\d{1,3}))?(?!\d)/gi;

// Pattern 5: 14-digit continuous (YYYYMMDDHHMMSS)
const RE_CONTINUOUS_14 =
  /(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?!\d)/g;

// Pattern 6: 13-digit epoch ms timestamp in [2000..2100)
const RE_EPOCH_13 = /(?<!\d)(\d{13})(?!\d)/g;

// Pattern 7: Separated date only (YYYY-MM-DD, YYYY_MM_DD, YYYY.MM.DD)
const RE_SEPARATED_DATE = /(?<!\d)((?:19|20)\d{2})[-_.](\d{2})[-_.](\d{2})(?!\d)/g;

// Pattern 8: Compact 8-digit date (IMG-YYYYMMDD-WAxxxx, YYYYMMDD)
const RE_COMPACT_DATE = /(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})(?!\d)/g;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function isValidComponents(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  millisecond: number
): boolean {
  if (year < MIN_YEAR || year > MAX_YEAR) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  if (hour < 0 || hour > 23) return false;
  if (minute < 0 || minute > 59) return false;
  if (second < 0 || second > 59) return false;
  if (millisecond < 0 || millisecond > 999) return false;
  return true;
}

function parseTimezoneOffset(tz: string | undefined): number | null {
  if (!tz) return null;
  if (tz === 'Z' || tz === 'z') return 0;
  const sign = tz[0] === '-' ? -1 : 1;
  const digits = tz.slice(1).replace(':', '');
  if (digits.length !== 4) return null;
  const hours = Number(digits.slice(0, 2));
  const minutes = Number(digits.slice(2, 4));
  if (hours > 14 || minutes > 59) return null;
  return sign * (hours * 60 + minutes);
}

function parseFractionalMs(frac: string | undefined): number {
  if (frac === undefined || frac.length === 0) return 0;
  return Number(frac.padEnd(3, '0').slice(0, 3));
}

function buildParsedDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  millisecond: number,
  hasTime: boolean,
  timezoneOffsetMinutes: number | null,
  pattern: string
): ParsedDate | null {
  if (!isValidComponents(year, month, day, hour, minute, second, millisecond)) {
    return null;
  }

  const utcWallMs = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  const timestampMs =
    timezoneOffsetMinutes !== null ? utcWallMs - timezoneOffsetMinutes * 60_000 : utcWallMs;

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    millisecond,
    hasTime,
    timezoneOffsetMinutes,
    timestampMs,
    pattern,
  };
}

function stripPathAndExtension(filename: string): string {
  const lastSlash = Math.max(filename.lastIndexOf('/'), filename.lastIndexOf('\\'));
  const base = lastSlash >= 0 ? filename.slice(lastSlash + 1) : filename;
  return base.replace(EXTENSION_RE, '');
}

/**
 * Extracts a calendar-validated date (and optional time/ms/timezone) from common
 * camera, smartphone, messenger, screenshot, and ISO-8601 filenames.
 *
 * Explicitly checks presence of time capture groups rather than truthiness so
 * midnight/zero values (e.g. `2023-05-15-00-30-45`, `00:00:45`) parse accurately.
 */
export function parseDateFromFilename(filename: string): ParsedDate | null {
  if (typeof filename !== 'string' || filename.trim().length === 0) {
    return null;
  }

  const cleaned = stripPathAndExtension(filename.trim());

  // 1. ISO-8601 datetime
  RE_ISO8601.lastIndex = 0;
  for (const m of cleaned.matchAll(RE_ISO8601)) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hour = m[4] !== undefined ? Number(m[4]) : 0;
    const minute = m[5] !== undefined ? Number(m[5]) : 0;
    const second = m[6] !== undefined ? Number(m[6]) : 0;
    const ms = parseFractionalMs(m[7]);
    const tz = parseTimezoneOffset(m[8]);
    if (m[8] !== undefined && tz === null) continue;
    const parsed = buildParsedDate(year, month, day, hour, minute, second, ms, true, tz, 'iso-8601');
    if (parsed) return parsed;
  }

  // 2. Pixel / subsecond compact (PXL_YYYYMMDD_HHMMSSmmm)
  RE_COMPACT_MS.lastIndex = 0;
  for (const m of cleaned.matchAll(RE_COMPACT_MS)) {
    const parsed = buildParsedDate(
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6]),
      Number(m[7]),
      true,
      null,
      'compact-datetime-ms'
    );
    if (parsed) return parsed;
  }

  // 3. Compact date + time (YYYYMMDD_HHMMSS, Screenshot_YYYYMMDD-HHMMSS)
  RE_COMPACT_DT.lastIndex = 0;
  for (const m of cleaned.matchAll(RE_COMPACT_DT)) {
    const parsed = buildParsedDate(
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6]),
      0,
      true,
      null,
      'compact-datetime'
    );
    if (parsed) return parsed;
  }

  // 4. Separated date + time (YYYY-MM-DD-HH-MM-SS, YYYY_MM_DD_HH_MM_SS, etc.)
  RE_SEPARATED_DT.lastIndex = 0;
  for (const m of cleaned.matchAll(RE_SEPARATED_DT)) {
    const hour = m[4] !== undefined ? Number(m[4]) : 0;
    const minute = m[5] !== undefined ? Number(m[5]) : 0;
    const second = m[6] !== undefined ? Number(m[6]) : 0;
    const ms = parseFractionalMs(m[7]);
    const parsed = buildParsedDate(
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
      hour,
      minute,
      second,
      ms,
      true,
      null,
      'separated-datetime'
    );
    if (parsed) return parsed;
  }

  // 5. Continuous 14-digit datetime (YYYYMMDDHHMMSS)
  RE_CONTINUOUS_14.lastIndex = 0;
  for (const m of cleaned.matchAll(RE_CONTINUOUS_14)) {
    const parsed = buildParsedDate(
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6]),
      0,
      true,
      null,
      'continuous-14'
    );
    if (parsed) return parsed;
  }

  // 6. 13-digit epoch milliseconds in [2000..2100)
  RE_EPOCH_13.lastIndex = 0;
  for (const m of cleaned.matchAll(RE_EPOCH_13)) {
    const ms = Number(m[1]);
    if (Number.isFinite(ms) && ms >= EPOCH_MIN_MS && ms < EPOCH_MAX_MS) {
      const d = new Date(ms);
      return {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth() + 1,
        day: d.getUTCDate(),
        hour: d.getUTCHours(),
        minute: d.getUTCMinutes(),
        second: d.getUTCSeconds(),
        millisecond: d.getUTCMilliseconds(),
        hasTime: true,
        timezoneOffsetMinutes: 0,
        timestampMs: ms,
        pattern: 'epoch-ms-13',
      };
    }
  }

  // 7. Separated date only (YYYY_MM_DD, YYYY-MM-DD, YYYY.MM.DD)
  RE_SEPARATED_DATE.lastIndex = 0;
  for (const m of cleaned.matchAll(RE_SEPARATED_DATE)) {
    const parsed = buildParsedDate(
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
      0,
      0,
      0,
      0,
      false,
      null,
      'separated-date'
    );
    if (parsed) return parsed;
  }

  // 8. Compact 8-digit date (IMG-YYYYMMDD-WAxxxx, YYYYMMDD)
  RE_COMPACT_DATE.lastIndex = 0;
  for (const m of cleaned.matchAll(RE_COMPACT_DATE)) {
    const parsed = buildParsedDate(
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
      0,
      0,
      0,
      0,
      false,
      null,
      'compact-date'
    );
    if (parsed) return parsed;
  }

  return null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

/**
 * Formats a `ParsedDate` into a canonical human-readable ISO-style string:
 * - Date only: `YYYY-MM-DD`
 * - Date + time: `YYYY-MM-DD HH:mm:ss` (with `Z` or `±HH:MM` suffix when timezone is known)
 */
export function formatParsedDate(parsed: ParsedDate): string {
  const datePart = `${pad4(parsed.year)}-${pad2(parsed.month)}-${pad2(parsed.day)}`;
  if (!parsed.hasTime) {
    return datePart;
  }

  const timePart = `${pad2(parsed.hour)}:${pad2(parsed.minute)}:${pad2(parsed.second)}`;
  if (parsed.timezoneOffsetMinutes === null) {
    return `${datePart} ${timePart}`;
  }
  if (parsed.timezoneOffsetMinutes === 0) {
    return `${datePart} ${timePart}Z`;
  }

  const sign = parsed.timezoneOffsetMinutes > 0 ? '+' : '-';
  const absMins = Math.abs(parsed.timezoneOffsetMinutes);
  const tzH = pad2(Math.floor(absMins / 60));
  const tzM = pad2(absMins % 60);
  return `${datePart} ${timePart}${sign}${tzH}:${tzM}`;
}
