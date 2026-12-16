import type { MediaItem } from '../types';

export const MAX_VALID_DATE_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
export const ECMA_MAX_DATE_MS = 8.64e15;
const FORMULA_PREFIXES = new Set(['=', '+', '-', '@', '\t', '\r', '\n']);
const LEADING_WS_AND_ZW_RE = /^[\s\u200B-\u200D\uFEFF]+/;
const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/; // eslint-disable-line no-control-regex
const CONTROL_NL_RE = /[\x00-\x08\x0a-\x1f]/; // eslint-disable-line no-control-regex

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

export const pad2 = (n: number): string => String(n).padStart(2, '0');
export const pad4 = (n: number): string => String(n).padStart(4, '0');

export const asTrimmedString = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t.length > 0 ? t : undefined;
};

export const extractBasename = (pathOrName: string): string => {
  const s = pathOrName.trim();
  const idx = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return idx >= 0 ? s.slice(idx + 1) : s;
};

export function stripControlChars(input: string, stripNewlines = false): string {
  const re = stripNewlines ? CONTROL_NL_RE : CONTROL_RE;
  if (!re.test(input)) return input;
  return input.replace(new RegExp(re.source, 'g'), '');
}

export function daysInUtcMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return DAYS_IN_MONTH[month] ?? 0;
}

export const isValidDateMs = (ms: unknown, maxMs = ECMA_MAX_DATE_MS): ms is number =>
  typeof ms === 'number' && Number.isFinite(ms) && ms > 0 && ms <= maxMs;

export function normalizeTimezoneSeconds(rawOffset: number | undefined, clamp = true): number {
  if (typeof rawOffset !== 'number' || !Number.isFinite(rawOffset)) return 0;
  const sec = Math.abs(rawOffset) > 86_400 ? Math.round(rawOffset / 1000) : Math.round(rawOffset);
  const out = clamp ? Math.max(-86_400, Math.min(86_400, sec)) : Math.abs(sec) > 86_400 ? 0 : sec;
  return out === 0 ? 0 : out;
}

export function formatIsoTimestamp(ms?: number, maxMs = ECMA_MAX_DATE_MS): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || Math.abs(ms) > maxMs) return '';
  try {
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  } catch {
    return '';
  }
}

export function escapeCsvCell(value: unknown, guardFormula = false): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (guardFormula && str.length > 0) {
    const trimmed = str.replace(LEADING_WS_AND_ZW_RE, '');
    if (FORMULA_PREFIXES.has(str[0]) || (trimmed.length > 0 && FORMULA_PREFIXES.has(trimmed[0]))) {
      str = `'${str}`;
    }
  }
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export const getEffectiveItemBytes = (item: MediaItem): number =>
  typeof item.size === 'number' && Number.isFinite(item.size) && item.size > 0
    ? item.size
    : typeof item.spaceTaken === 'number' && Number.isFinite(item.spaceTaken) && item.spaceTaken > 0
      ? item.spaceTaken
      : 0;

export const getConsumingBytes = (item: MediaItem): number =>
  item.takesUpSpace === true ? getEffectiveItemBytes(item) : 0;

export const getReclaimableItemBytes = (item: MediaItem): number => {
  if (item.takesUpSpace === false) return 0;
  if (typeof item.spaceTaken === 'number' && Number.isFinite(item.spaceTaken) && item.spaceTaken > 0) {
    return item.spaceTaken;
  }
  return typeof item.size === 'number' && Number.isFinite(item.size) && item.size > 0 ? item.size : 0;
};

export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const step = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += step) out.push(items.slice(i, i + step));
  return out;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export async function sleepInterruptible(ms: number, isActive?: () => boolean): Promise<boolean> {
  if (ms <= 0) return isActive ? isActive() : true;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (isActive && !isActive()) return false;
    await sleep(Math.min(50, Math.max(0, end - Date.now())));
  }
  return isActive ? isActive() : true;
}

export async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  isActive: () => boolean = () => true
): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  const count = Math.max(1, Math.min(items.length, Math.floor(concurrency)));
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (isActive()) {
        const idx = next++;
        if (idx >= items.length) break;
        await worker(items[idx], idx);
      }
    })
  );
}
