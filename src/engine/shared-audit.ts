import type {
  Album,
  MediaItem,
  SharedAlbumQuotaRow,
  SharedQuotaAuditReport,
} from '../types';

const TOP_OFFENDERS_LIMIT = 5;
const STORAGE_SAVER_RECLAIM_FACTOR = 0.6;
const FORMULA_INJECTION_RE = /^[=+\-@\t\r\n]/;
const LEADING_WS_FORMULA_RE = /^[\s\u200B-\u200D\uFEFF]*[=+\-@]/;

const SHARED_AUDIT_CSV_HEADERS = [
  'recordType',
  'key',
  'dedupKey',
  'titleOrFileName',
  'isShared',
  'isOwned',
  'isOriginalQuality',
  'itemCount',
  'consumingCount',
  'consumingBytes',
  'nonOwnedConsumingBytes',
  'estimatedReclaimBytes',
  'timestampISO',
] as const;

function getConsumingBytes(item: MediaItem): number {
  if (item.takesUpSpace !== true) return 0;
  if (typeof item.size === 'number' && Number.isFinite(item.size) && item.size > 0) {
    return item.size;
  }
  if (
    typeof item.spaceTaken === 'number' &&
    Number.isFinite(item.spaceTaken) &&
    item.spaceTaken > 0
  ) {
    return item.spaceTaken;
  }
  return 0;
}

function compareByConsumingBytesDesc(a: MediaItem, b: MediaItem): number {
  const diff = getConsumingBytes(b) - getConsumingBytes(a);
  if (diff !== 0) return diff;
  return a.mediaKey.localeCompare(b.mediaKey);
}

function formatIsoTimestamp(ms: number | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

function escapeSafeCsvCell(value: unknown): string {
  if (value === undefined || value === null) return '';
  let str = String(value);
  if (
    typeof value === 'string' &&
    (FORMULA_INJECTION_RE.test(str) || LEADING_WS_FORMULA_RE.test(str))
  ) {
    str = `'${str}`;
  }
  if (
    str.includes(',') ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r')
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Audits quota impact across shared albums, non-owned saved media, and partner-shared
 * items with strict deduplication so an item in multiple shared albums is never double-counted.
 */
export function auditSharedLibraryQuota(
  items: readonly MediaItem[],
  albums: readonly Album[],
  albumMembership?: ReadonlyMap<string, ReadonlySet<string>>,
  partnerSharedKeys?: ReadonlySet<string>
): SharedQuotaAuditReport {
  const byMediaKey = new Map<string, MediaItem>();
  const byDedupKey = new Map<string, MediaItem>();
  const fallbackBySourceAlbum = new Map<string, MediaItem[]>();

  let totalLibraryConsumingBytes = 0;
  let nonOwnedConsumingCount = 0;
  let nonOwnedConsumingBytes = 0;
  let partnerSharedConsumingCount = 0;
  let partnerSharedConsumingBytes = 0;

  const invisibleHogMap = new Map<string, MediaItem>();

  // Single-pass index + library-wide non-owned & partner-shared accounting.
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.mediaKey) {
      byMediaKey.set(item.mediaKey, item);
    }
    if (item.dedupKey && !byDedupKey.has(item.dedupKey)) {
      byDedupKey.set(item.dedupKey, item);
    }
    if (!albumMembership && item.sourceAlbumMediaKey) {
      let bucket = fallbackBySourceAlbum.get(item.sourceAlbumMediaKey);
      if (!bucket) {
        bucket = [];
        fallbackBySourceAlbum.set(item.sourceAlbumMediaKey, bucket);
      }
      bucket.push(item);
    }

    if (item.takesUpSpace !== true) continue;

    const bytes = getConsumingBytes(item);
    totalLibraryConsumingBytes += bytes;

    if (item.isOwned === false) {
      nonOwnedConsumingCount++;
      nonOwnedConsumingBytes += bytes;
      invisibleHogMap.set(item.mediaKey, item);
    }

    if (
      partnerSharedKeys &&
      ((item.mediaKey && partnerSharedKeys.has(item.mediaKey)) ||
        (item.dedupKey && partnerSharedKeys.has(item.dedupKey)))
    ) {
      partnerSharedConsumingCount++;
      partnerSharedConsumingBytes += bytes;
      invisibleHogMap.set(item.mediaKey, item);
    }
  }

  // Per-shared-album breakdown with strict per-album and cross-album deduplication.
  const sharedAlbumConsumingMap = new Map<string, MediaItem>();
  const albumRows: SharedAlbumQuotaRow[] = [];
  const seenAlbumKeys = new Set<string>();

  const processAlbum = (
    albumKey: string,
    title: string,
    isShared: boolean,
    fallbackItemCount: number | undefined
  ): void => {
    const uniqueItems = new Map<string, MediaItem>();
    const memberSet = albumMembership?.get(albumKey);

    if (memberSet) {
      for (const key of memberSet) {
        const resolved = byMediaKey.get(key) ?? byDedupKey.get(key);
        if (resolved) {
          uniqueItems.set(resolved.mediaKey, resolved);
        }
      }
    } else if (!albumMembership) {
      const linked = fallbackBySourceAlbum.get(albumKey);
      if (linked) {
        for (let i = 0; i < linked.length; i++) {
          uniqueItems.set(linked[i].mediaKey, linked[i]);
        }
      }
    }

    const consumingItems: MediaItem[] = [];
    let consumingCount = 0;
    let consumingBytes = 0;
    let albumNonOwnedCount = 0;
    let albumNonOwnedBytes = 0;
    let originalQualityConsumingBytes = 0;

    for (const item of uniqueItems.values()) {
      if (item.takesUpSpace !== true) continue;
      const bytes = getConsumingBytes(item);
      consumingCount++;
      consumingBytes += bytes;
      consumingItems.push(item);

      if (item.isOwned === false) {
        albumNonOwnedCount++;
        albumNonOwnedBytes += bytes;
      }
      if (item.isOriginalQuality === true) {
        originalQualityConsumingBytes += bytes;
      }
    }

    if (!isShared && albumNonOwnedCount === 0) {
      return;
    }

    consumingItems.sort(compareByConsumingBytesDesc);
    const topOffenders = consumingItems.slice(0, TOP_OFFENDERS_LIMIT);

    if (isShared) {
      for (let i = 0; i < consumingItems.length; i++) {
        const item = consumingItems[i];
        sharedAlbumConsumingMap.set(item.mediaKey, item);
        invisibleHogMap.set(item.mediaKey, item);
      }
    }

    const totalItems =
      uniqueItems.size > 0
        ? uniqueItems.size
        : memberSet
          ? 0
          : Math.max(0, fallbackItemCount ?? 0);

    albumRows.push({
      albumKey,
      title,
      isShared,
      totalItems,
      consumingCount,
      consumingBytes,
      nonOwnedConsumingCount: albumNonOwnedCount,
      nonOwnedConsumingBytes: albumNonOwnedBytes,
      originalQualityConsumingBytes,
      topOffenders,
    });
  };

  for (let i = 0; i < albums.length; i++) {
    const album = albums[i];
    if (!album.mediaKey || seenAlbumKeys.has(album.mediaKey)) continue;
    seenAlbumKeys.add(album.mediaKey);
    processAlbum(
      album.mediaKey,
      album.title?.trim() || album.mediaKey,
      album.isShared === true,
      album.itemCount
    );
  }

  // Also check any album keys present only in albumMembership that contain non-owned consuming items.
  if (albumMembership) {
    for (const albumKey of albumMembership.keys()) {
      if (seenAlbumKeys.has(albumKey)) continue;
      seenAlbumKeys.add(albumKey);
      processAlbum(albumKey, albumKey, false, undefined);
    }
  }

  albumRows.sort((a, b) => {
    if (b.consumingBytes !== a.consumingBytes) {
      return b.consumingBytes - a.consumingBytes;
    }
    if (b.consumingCount !== a.consumingCount) {
      return b.consumingCount - a.consumingCount;
    }
    return a.albumKey.localeCompare(b.albumKey);
  });

  // Deduplicated grand totals across all shared albums & invisible quota hogs.
  let sharedAlbumConsumingBytes = 0;
  for (const item of sharedAlbumConsumingMap.values()) {
    sharedAlbumConsumingBytes += getConsumingBytes(item);
  }

  const invisibleHogItems = Array.from(invisibleHogMap.values()).sort(
    compareByConsumingBytesDesc
  );

  let invisibleHogBytes = 0;
  let originalQualityHogBytes = 0;
  for (let i = 0; i < invisibleHogItems.length; i++) {
    const item = invisibleHogItems[i];
    const bytes = getConsumingBytes(item);
    invisibleHogBytes += bytes;
    if (item.isOriginalQuality === true) {
      originalQualityHogBytes += bytes;
    }
  }

  const estimatedStorageSaverReclaimBytes = Math.round(
    originalQualityHogBytes * STORAGE_SAVER_RECLAIM_FACTOR
  );
  const percentOfQuotaInShared =
    totalLibraryConsumingBytes > 0
      ? Number(((invisibleHogBytes / totalLibraryConsumingBytes) * 100).toFixed(1))
      : 0;

  return {
    totalLibraryConsumingBytes,
    sharedAlbumConsumingCount: sharedAlbumConsumingMap.size,
    sharedAlbumConsumingBytes,
    nonOwnedConsumingCount,
    nonOwnedConsumingBytes,
    partnerSharedConsumingCount,
    partnerSharedConsumingBytes,
    estimatedStorageSaverReclaimBytes,
    percentOfQuotaInShared,
    albums: albumRows,
    invisibleHogItems,
  };
}

/**
 * Serializes a {@link SharedQuotaAuditReport} into an RFC 4180 compliant CSV with
 * spreadsheet formula-injection neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`).
 */
export function buildSharedAuditCsv(report: SharedQuotaAuditReport): string {
  const lines: string[] = [SHARED_AUDIT_CSV_HEADERS.join(',')];

  for (let i = 0; i < report.albums.length; i++) {
    const album = report.albums[i];
    const row = [
      'album',
      album.albumKey,
      '',
      album.title,
      album.isShared,
      '',
      '',
      album.totalItems,
      album.consumingCount,
      album.consumingBytes,
      album.nonOwnedConsumingBytes,
      Math.round(album.originalQualityConsumingBytes * STORAGE_SAVER_RECLAIM_FACTOR),
      '',
    ];
    lines.push(row.map(escapeSafeCsvCell).join(','));
  }

  for (let i = 0; i < report.invisibleHogItems.length; i++) {
    const item = report.invisibleHogItems[i];
    const bytes = getConsumingBytes(item);
    const nonOwnedBytes = item.isOwned === false ? bytes : 0;
    const reclaimBytes =
      item.isOriginalQuality === true
        ? Math.round(bytes * STORAGE_SAVER_RECLAIM_FACTOR)
        : 0;
    const row = [
      'item',
      item.mediaKey,
      item.dedupKey,
      item.fileName ?? '',
      '',
      item.isOwned ?? '',
      item.isOriginalQuality ?? '',
      1,
      1,
      bytes,
      nonOwnedBytes,
      reclaimBytes,
      formatIsoTimestamp(item.timestamp),
    ];
    lines.push(row.map(escapeSafeCsvCell).join(','));
  }

  return lines.join('\r\n');
}
