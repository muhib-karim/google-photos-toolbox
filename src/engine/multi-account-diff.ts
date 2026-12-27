import type {
  AccountSnapshot, Album, MediaItem, MultiAccountDiffOptions, MultiAccountDiffReport,
  MultiAccountMatch, MultiAccountMatchConfidence, MultiAccountMetadataGap,
} from '../types';
import { normalizeGeoCoordinates } from './geo';
import { escapeCsvCell, getReclaimableItemBytes, isRecord, isValidDateMs } from './shared';
import { compareItemQuality } from './similarity';

const hasDesc = (i: MediaItem): boolean =>
  Boolean((typeof i.descriptionFull === 'string' && i.descriptionFull.trim()) || (typeof i.descriptionShort === 'string' && i.descriptionShort.trim()));

const pixelArea = (i: MediaItem): number =>
  typeof i.resWidth === 'number' && typeof i.resHeight === 'number' && i.resWidth > 0 && i.resHeight > 0 ? i.resWidth * i.resHeight : 0;

/** Builds a portable, zero-credential AccountSnapshot JSON object for cross-account diffing. */
export function buildAccountSnapshot(items: readonly MediaItem[], account: string, albums?: readonly Album[]): AccountSnapshot {
  return {
    schemaVersion: 'gptb-account-snapshot/1.0',
    account: account || 'default',
    exportedAt: new Date().toISOString(),
    itemCount: items.length,
    albumCount: albums?.length ?? 0,
    items: items.map((i) => ({ ...i })),
    ...(albums ? { albums: albums.map((a) => ({ ...a })) } : {}),
  };
}

/** Parses AccountSnapshot v1, Immich manifest, or raw MediaItem[] JSON into normalized MediaItem[]. */
export function parseAccountSnapshot(rawText: string): { account: string; items: MediaItem[]; albums?: Album[] } {
  const trimmed = rawText.trim();
  if (!trimmed) throw new Error('Account snapshot input is empty.');
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch (err) { throw new Error(`Invalid snapshot JSON: ${err instanceof Error ? err.message : String(err)}`, { cause: err }); }

  if (Array.isArray(parsed)) {
    return { account: 'imported-account', items: parsed.filter((x): x is MediaItem => isRecord(x) && typeof x.mediaKey === 'string') };
  }
  if (!isRecord(parsed)) throw new Error('Snapshot JSON must be an object or MediaItem array.');

  if (parsed.schemaVersion === 'gptb-immich-manifest/1.0' && Array.isArray(parsed.assets)) {
    const account = typeof parsed.account === 'string' && parsed.account ? parsed.account : 'immich-export';
    const items: MediaItem[] = [];
    for (const a of parsed.assets) {
      if (!isRecord(a) || typeof a.mediaKey !== 'string') continue;
      items.push({
        mediaKey: a.mediaKey,
        dedupKey: typeof a.dedupKey === 'string' ? a.dedupKey : a.mediaKey,
        fileName: typeof a.fileName === 'string' ? a.fileName : undefined,
        timestamp: typeof a.timestampMs === 'number' ? a.timestampMs : 0,
        creationTimestamp: typeof a.creationTime === 'string' ? Date.parse(a.creationTime) || 0 : 0,
        timezoneOffset: typeof a.timezoneOffsetSec === 'number' ? a.timezoneOffsetSec * 1000 : undefined,
        descriptionFull: typeof a.description === 'string' ? a.description : undefined,
        isFavorite: Boolean(a.isFavorite),
        isArchived: Boolean(a.isArchived),
        size: typeof a.sizeBytes === 'number' ? a.sizeBytes : undefined,
        takesUpSpace: typeof a.takesUpSpace === 'boolean' ? a.takesUpSpace : null,
        isOriginalQuality: typeof a.isOriginalQuality === 'boolean' ? a.isOriginalQuality : null,
        resWidth: typeof a.resWidth === 'number' ? a.resWidth : undefined,
        resHeight: typeof a.resHeight === 'number' ? a.resHeight : undefined,
        duration: typeof a.durationMs === 'number' ? a.durationMs : undefined,
        geoLocation: typeof a.latitude === 'number' && typeof a.longitude === 'number'
          ? { coordinates: [a.latitude, a.longitude], name: typeof a.locationName === 'string' ? a.locationName : undefined }
          : undefined,
      });
    }
    return { account, items };
  }

  if (!Array.isArray(parsed.items)) throw new Error('Account snapshot is missing an items array.');
  const account = typeof parsed.account === 'string' && parsed.account.trim() ? parsed.account.trim() : 'secondary-account';
  const items = parsed.items.filter((x): x is MediaItem => isRecord(x) && typeof x.mediaKey === 'string');
  const albums = Array.isArray(parsed.albums) ? (parsed.albums.filter((x): x is Album => isRecord(x) && typeof x.mediaKey === 'string')) : undefined;
  return { account, items, albums };
}

/**
 * 3-tier O(P + S) cross-account library diff:
 * 1) Exact dedupKey -> 2) Exact 64-bit/256-bit dHashHex -> 3) Normalized filename + size/timestamp.
 */
export function diffAccountLibraries(
  primaryItems: readonly MediaItem[],
  secondaryItems: readonly MediaItem[],
  options?: MultiAccountDiffOptions
): MultiAccountDiffReport {
  const startMs = Date.now();
  const tolMs = Math.max(0, (options?.timestampToleranceSec ?? 2) * 1000);
  const pLen = primaryItems.length, sLen = secondaryItems.length;

  const byDedup = new Map<string, number[]>(), byHash = new Map<string, number[]>(), byFile = new Map<string, number[]>();
  const pushIdx = (m: Map<string, number[]>, k: string | undefined, idx: number) => {
    const clean = k?.trim();
    if (!clean) return;
    let arr = m.get(clean);
    if (!arr) m.set(clean, (arr = []));
    arr.push(idx);
  };

  for (let s = 0; s < sLen; s++) {
    const it = secondaryItems[s];
    pushIdx(byDedup, it.dedupKey, s);
    if (it.dHashHex) pushIdx(byHash, it.dHashHex.trim().toLowerCase(), s);
    if (it.fileName) pushIdx(byFile, it.fileName.trim().toLowerCase(), s);
  }

  const matchedSec = new Uint8Array(sLen);
  const matchedPri = new Int32Array(pLen).fill(-1);
  const matchConf = new Array<MultiAccountMatchConfidence | null>(pLen).fill(null);

  for (let p = 0; p < pLen; p++) {
    const dk = primaryItems[p].dedupKey?.trim();
    if (!dk) continue;
    for (const s of byDedup.get(dk) ?? []) {
      if (!matchedSec[s]) { matchedSec[s] = 1; matchedPri[p] = s; matchConf[p] = 'dedup-key'; break; }
    }
  }
  for (let p = 0; p < pLen; p++) {
    if (matchedPri[p] !== -1) continue;
    const h = primaryItems[p].dHashHex?.trim().toLowerCase();
    if (!h) continue;
    for (const s of byHash.get(h) ?? []) {
      if (!matchedSec[s]) { matchedSec[s] = 1; matchedPri[p] = s; matchConf[p] = 'perceptual-hash'; break; }
    }
  }
  for (let p = 0; p < pLen; p++) {
    if (matchedPri[p] !== -1) continue;
    const pri = primaryItems[p];
    const fn = pri.fileName?.trim().toLowerCase();
    if (!fn) continue;
    for (const s of byFile.get(fn) ?? []) {
      if (matchedSec[s]) continue;
      const sec = secondaryItems[s];
      const sameSize = typeof pri.size === 'number' && pri.size > 0 && pri.size === sec.size;
      const closeTs = isValidDateMs(pri.timestamp) && isValidDateMs(sec.timestamp) && Math.abs(pri.timestamp - sec.timestamp) <= tolMs;
      if (sameSize || closeTs) { matchedSec[s] = 1; matchedPri[p] = s; matchConf[p] = 'filename-meta'; break; }
    }
  }

  const inBoth: MultiAccountMatch[] = [];
  const onlyInPrimary: MediaItem[] = [];
  let duplicateWasteBytes = 0, betterInSecondaryCount = 0, metadataGapCount = 0;

  for (let p = 0; p < pLen; p++) {
    const pri = primaryItems[p], si = matchedPri[p];
    if (si === -1) { onlyInPrimary.push(pri); continue; }
    const sec = secondaryItems[si];
    const cmp = compareItemQuality(pri, sec);
    const betterCopy: MultiAccountMatch['betterCopy'] = cmp < 0 ? 'primary' : cmp > 0 ? 'secondary' : 'tie';
    if (betterCopy === 'secondary') betterInSecondaryCount++;

    const metadataGaps: MultiAccountMetadataGap[] = [];
    if (!hasDesc(pri) && hasDesc(sec)) metadataGaps.push('caption');
    if (!normalizeGeoCoordinates(pri.geoLocation?.coordinates) && normalizeGeoCoordinates(sec.geoLocation?.coordinates)) metadataGaps.push('gps');
    if (pri.isFavorite !== true && sec.isFavorite === true) metadataGaps.push('favorite');
    if (pixelArea(sec) > pixelArea(pri)) metadataGaps.push('resolution');
    if (metadataGaps.length > 0) metadataGapCount++;

    const reclaimableDuplicateBytes = betterCopy === 'secondary' ? getReclaimableItemBytes(pri) : getReclaimableItemBytes(sec);
    duplicateWasteBytes += reclaimableDuplicateBytes;
    inBoth.push({ primary: pri, secondary: sec, matchConfidence: matchConf[p]!, betterCopy, reclaimableDuplicateBytes, metadataGaps });
  }

  const onlyInSecondary: MediaItem[] = [];
  for (let s = 0; s < sLen; s++) if (!matchedSec[s]) onlyInSecondary.push(secondaryItems[s]);

  inBoth.sort((a, b) => (b.reclaimableDuplicateBytes - a.reclaimableDuplicateBytes) || a.primary.mediaKey.localeCompare(b.primary.mediaKey));
  onlyInPrimary.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
  onlyInSecondary.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));

  return {
    primaryAccount: options?.primaryAccount || 'primary',
    secondaryAccount: options?.secondaryAccount || 'secondary',
    primaryCount: pLen,
    secondaryCount: sLen,
    onlyInPrimary,
    onlyInSecondary,
    inBoth,
    duplicateWasteBytes,
    betterInSecondaryCount,
    metadataGapCount,
    elapsedMs: Math.max(0, Date.now() - startMs),
  };
}

export function buildMultiAccountDiffCsv(report: MultiAccountDiffReport): string {
  const safe = (v: unknown) => escapeCsvCell(v, true);
  const lines = ['status,matchConfidence,betterCopy,reclaimableBytes,metadataGaps,primaryKey,primaryFile,secondaryKey,secondaryFile'];
  for (const m of report.inBoth) {
    lines.push(['in-both', m.matchConfidence, m.betterCopy, m.reclaimableDuplicateBytes, m.metadataGaps.join(';'), m.primary.mediaKey, m.primary.fileName ?? '', m.secondary.mediaKey, m.secondary.fileName ?? ''].map(safe).join(','));
  }
  for (const it of report.onlyInPrimary) lines.push(['only-primary', '', '', 0, '', it.mediaKey, it.fileName ?? '', '', ''].map(safe).join(','));
  for (const it of report.onlyInSecondary) lines.push(['only-secondary', '', '', 0, '', '', '', it.mediaKey, it.fileName ?? ''].map(safe).join(','));
  return lines.join('\r\n');
}
