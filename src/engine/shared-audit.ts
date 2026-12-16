import type { Album, MediaItem, SharedAlbumQuotaRow, SharedQuotaAuditReport } from '../types';
import { escapeCsvCell, formatIsoTimestamp, getConsumingBytes } from './shared';

const RECLAIM_FACTOR = 0.6;
const CSV_HEADERS = [
  'recordType', 'key', 'dedupKey', 'titleOrFileName', 'isShared', 'isOwned', 'isOriginalQuality',
  'itemCount', 'consumingCount', 'consumingBytes', 'nonOwnedConsumingBytes', 'estimatedReclaimBytes', 'timestampISO',
] as const;

const byBytesDesc = (a: MediaItem, b: MediaItem): number =>
  (getConsumingBytes(b) - getConsumingBytes(a)) || a.mediaKey.localeCompare(b.mediaKey);

/** Audits quota impact across shared albums, non-owned saves & partner-shared items with strict cross-album deduplication. */
export function auditSharedLibraryQuota(
  items: readonly MediaItem[], albums: readonly Album[],
  albumMembership?: ReadonlyMap<string, ReadonlySet<string>>, partnerSharedKeys?: ReadonlySet<string>
): SharedQuotaAuditReport {
  const byMedia = new Map<string, MediaItem>(), byDedup = new Map<string, MediaItem>();
  const fallbackByAlbum = new Map<string, MediaItem[]>(), hogMap = new Map<string, MediaItem>();
  let totalLibConsuming = 0, nonOwnedCount = 0, nonOwnedBytes = 0, partnerCount = 0, partnerBytes = 0;

  for (const item of items) {
    if (item.mediaKey) byMedia.set(item.mediaKey, item);
    if (item.dedupKey && !byDedup.has(item.dedupKey)) byDedup.set(item.dedupKey, item);
    if (!albumMembership && item.sourceAlbumMediaKey) {
      let b = fallbackByAlbum.get(item.sourceAlbumMediaKey);
      if (!b) fallbackByAlbum.set(item.sourceAlbumMediaKey, (b = []));
      b.push(item);
    }
    if (item.takesUpSpace !== true) continue;
    const bytes = getConsumingBytes(item);
    totalLibConsuming += bytes;
    if (item.isOwned === false) { nonOwnedCount++; nonOwnedBytes += bytes; hogMap.set(item.mediaKey, item); }
    if (partnerSharedKeys && ((item.mediaKey && partnerSharedKeys.has(item.mediaKey)) || (item.dedupKey && partnerSharedKeys.has(item.dedupKey)))) {
      partnerCount++; partnerBytes += bytes; hogMap.set(item.mediaKey, item);
    }
  }

  const sharedConsumingMap = new Map<string, MediaItem>();
  const albumRows: SharedAlbumQuotaRow[] = [];
  const seenAlbums = new Set<string>();

  const processAlbum = (albumKey: string, title: string, isShared: boolean, fallbackCount?: number): void => {
    const unique = new Map<string, MediaItem>();
    const memberSet = albumMembership?.get(albumKey);
    if (memberSet) {
      for (const k of memberSet) { const it = byMedia.get(k) ?? byDedup.get(k); if (it) unique.set(it.mediaKey, it); }
    } else if (!albumMembership) {
      for (const it of fallbackByAlbum.get(albumKey) ?? []) unique.set(it.mediaKey, it);
    }

    const consuming: MediaItem[] = [];
    let consumingBytes = 0, nonOwnedCnt = 0, nonOwnedB = 0, origBytes = 0;
    for (const item of unique.values()) {
      if (item.takesUpSpace !== true) continue;
      const b = getConsumingBytes(item);
      consuming.push(item); consumingBytes += b;
      if (item.isOwned === false) { nonOwnedCnt++; nonOwnedB += b; }
      if (item.isOriginalQuality === true) origBytes += b;
    }
    if (!isShared && nonOwnedCnt === 0) return;

    consuming.sort(byBytesDesc);
    if (isShared) for (const it of consuming) { sharedConsumingMap.set(it.mediaKey, it); hogMap.set(it.mediaKey, it); }

    albumRows.push({
      albumKey, title, isShared,
      totalItems: unique.size > 0 ? unique.size : memberSet ? 0 : Math.max(0, fallbackCount ?? 0),
      consumingCount: consuming.length, consumingBytes,
      nonOwnedConsumingCount: nonOwnedCnt, nonOwnedConsumingBytes: nonOwnedB,
      originalQualityConsumingBytes: origBytes, topOffenders: consuming.slice(0, 5),
    });
  };

  for (const a of albums) {
    if (!a.mediaKey || seenAlbums.has(a.mediaKey)) continue;
    seenAlbums.add(a.mediaKey);
    processAlbum(a.mediaKey, a.title?.trim() || a.mediaKey, a.isShared === true, a.itemCount);
  }
  if (albumMembership) {
    for (const ak of albumMembership.keys()) {
      if (!seenAlbums.has(ak)) { seenAlbums.add(ak); processAlbum(ak, ak, false); }
    }
  }

  albumRows.sort((a, b) => (b.consumingBytes - a.consumingBytes) || (b.consumingCount - a.consumingCount) || a.albumKey.localeCompare(b.albumKey));
  let sharedAlbumConsumingBytes = 0;
  for (const it of sharedConsumingMap.values()) sharedAlbumConsumingBytes += getConsumingBytes(it);

  const invisibleHogItems = Array.from(hogMap.values()).sort(byBytesDesc);
  let hogBytes = 0, origHogBytes = 0;
  for (const it of invisibleHogItems) {
    const b = getConsumingBytes(it);
    hogBytes += b;
    if (it.isOriginalQuality === true) origHogBytes += b;
  }

  return {
    totalLibraryConsumingBytes: totalLibConsuming,
    sharedAlbumConsumingCount: sharedConsumingMap.size,
    sharedAlbumConsumingBytes,
    nonOwnedConsumingCount: nonOwnedCount,
    nonOwnedConsumingBytes: nonOwnedBytes,
    partnerSharedConsumingCount: partnerCount,
    partnerSharedConsumingBytes: partnerBytes,
    estimatedStorageSaverReclaimBytes: Math.round(origHogBytes * RECLAIM_FACTOR),
    percentOfQuotaInShared: totalLibConsuming > 0 ? Number(((hogBytes / totalLibConsuming) * 100).toFixed(1)) : 0,
    albums: albumRows,
    invisibleHogItems,
  };
}

/** Serializes SharedQuotaAuditReport into RFC 4180 formula-safe CSV. */
export function buildSharedAuditCsv(report: SharedQuotaAuditReport): string {
  const safe = (v: unknown) => escapeCsvCell(v, typeof v === 'string');
  const lines = [CSV_HEADERS.join(',')];
  for (const a of report.albums) {
    lines.push(['album', a.albumKey, '', a.title, a.isShared, '', '', a.totalItems, a.consumingCount, a.consumingBytes, a.nonOwnedConsumingBytes, Math.round(a.originalQualityConsumingBytes * RECLAIM_FACTOR), ''].map(safe).join(','));
  }
  for (const it of report.invisibleHogItems) {
    const b = getConsumingBytes(it);
    lines.push(['item', it.mediaKey, it.dedupKey, it.fileName ?? '', '', it.isOwned ?? '', it.isOriginalQuality ?? '', 1, 1, b, it.isOwned === false ? b : 0, it.isOriginalQuality === true ? Math.round(b * RECLAIM_FACTOR) : 0, formatIsoTimestamp(it.timestamp)].map(safe).join(','));
  }
  return lines.join('\r\n');
}
