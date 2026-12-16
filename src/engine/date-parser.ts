import { daysInUtcMonth, extractBasename, pad2, pad4 } from './shared';

export interface ParsedDate {
  year: number; month: number; day: number;
  hour: number; minute: number; second: number; millisecond: number;
  hasTime: boolean;
  timezoneOffsetMinutes: number | null;
  timestampMs: number;
  pattern: string;
}

const EPOCH_MIN_MS = Date.UTC(2000, 0, 1);
const EPOCH_MAX_MS = Date.UTC(2100, 0, 1);
const EXTENSION_RE = /\.[a-zA-Z][a-zA-Z0-9]{0,5}$/;

const FILENAME_PATTERNS: ReadonlyArray<{ regex: RegExp; label: string; hasTime: boolean; hasTz?: boolean; isEpoch?: boolean }> = [
  { regex: /(?<!\d)((?:19|20)\d{2})-(\d{2})-(\d{2})[T ](\d{2})[:.-](\d{2})(?:[:.-](\d{2})(?:[.,](\d{1,9}))?)?(Z(?![a-zA-Z])|[+-]\d{2}:?\d{2})?(?!\d)/gi, label: 'iso-8601', hasTime: true, hasTz: true },
  { regex: /(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})[_\- ](\d{2})(\d{2})(\d{2})(\d{3})(?!\d)/g, label: 'compact-datetime-ms', hasTime: true },
  { regex: /(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})[_\- T](\d{2})(\d{2})(\d{2})(?!\d)/g, label: 'compact-datetime', hasTime: true },
  { regex: /(?<!\d)((?:19|20)\d{2})[-_.](\d{2})[-_.](\d{2})(?:[-_ .T]| at )(\d{2})[-_.:](\d{2})[-_.:](\d{2})(?:[-_.,](\d{1,3}))?(?!\d)/gi, label: 'separated-datetime', hasTime: true },
  { regex: /(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?!\d)/g, label: 'continuous-14', hasTime: true },
  { regex: /(?<!\d)(\d{13})(?!\d)/g, label: 'epoch-ms-13', hasTime: true, isEpoch: true },
  { regex: /(?<!\d)((?:19|20)\d{2})[-_.](\d{2})[-_.](\d{2})(?!\d)/g, label: 'separated-date', hasTime: false },
  { regex: /(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})(?!\d)/g, label: 'compact-date', hasTime: false },
];

function parseTzMinutes(tz: string | undefined): number | null {
  if (!tz) return null;
  if (tz === 'Z' || tz === 'z') return 0;
  const digits = tz.slice(1).replace(':', '');
  if (digits.length !== 4) return null;
  const h = Number(digits.slice(0, 2)), m = Number(digits.slice(2, 4));
  return h <= 14 && m <= 59 ? (tz[0] === '-' ? -1 : 1) * (h * 60 + m) : null;
}

/** Extracts a calendar-validated date (and optional time/ms/timezone) from common media filenames. */
export function parseDateFromFilename(filename: string): ParsedDate | null {
  if (typeof filename !== 'string' || !filename.trim()) return null;
  const cleaned = extractBasename(filename).replace(EXTENSION_RE, '');

  for (const { regex, label, hasTime, hasTz, isEpoch } of FILENAME_PATTERNS) {
    for (const m of cleaned.matchAll(regex)) {
      if (isEpoch) {
        const ms = Number(m[1]);
        if (Number.isFinite(ms) && ms >= EPOCH_MIN_MS && ms < EPOCH_MAX_MS) {
          const d = new Date(ms);
          return {
            year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
            hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
            millisecond: d.getUTCMilliseconds(), hasTime: true, timezoneOffsetMinutes: 0,
            timestampMs: ms, pattern: label,
          };
        }
        continue;
      }

      const tz = hasTz ? parseTzMinutes(m[8]) : null;
      if (hasTz && m[8] !== undefined && tz === null) continue;

      const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
      const hour = hasTime && m[4] !== undefined ? Number(m[4]) : 0;
      const minute = hasTime && m[5] !== undefined ? Number(m[5]) : 0;
      const second = hasTime && m[6] !== undefined ? Number(m[6]) : 0;
      const millisecond = hasTime && m[7] ? Number(m[7].padEnd(3, '0').slice(0, 3)) : 0;

      if (
        year < 1900 || year > 2100 || month < 1 || month > 12 ||
        day < 1 || day > daysInUtcMonth(year, month) ||
        hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59 ||
        millisecond < 0 || millisecond > 999
      ) continue;

      const wallMs = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
      return {
        year, month, day, hour, minute, second, millisecond, hasTime,
        timezoneOffsetMinutes: tz,
        timestampMs: tz !== null ? wallMs - tz * 60_000 : wallMs,
        pattern: label,
      };
    }
  }
  return null;
}

export function formatParsedDate(p: ParsedDate): string {
  const datePart = `${pad4(p.year)}-${pad2(p.month)}-${pad2(p.day)}`;
  if (!p.hasTime) return datePart;
  const timePart = `${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
  if (p.timezoneOffsetMinutes === null) return `${datePart} ${timePart}`;
  if (p.timezoneOffsetMinutes === 0) return `${datePart} ${timePart}Z`;
  const sign = p.timezoneOffsetMinutes > 0 ? '+' : '-';
  const abs = Math.abs(p.timezoneOffsetMinutes);
  return `${datePart} ${timePart}${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}
