import type { Filter, MediaItem, SmartRecipe, StorageAnalysis, StorageQuota } from '../types';
import { normalizeStringList, parseHumanSize, validateFilter } from './filters';
import { getEffectiveItemBytes } from './shared';

export const SMART_RECIPES: SmartRecipe[] = [
  { id: 'space-hogs', title: 'Space Hogs (>10 MB Consuming Quota)', description: 'Find files larger than 10 MB that actively consume Google account storage, sorted by quota impact.', source: 'library', filter: { lowerBoundarySize: '10MB', space: 'consuming', sortBy: 'quota-desc' }, suggestedAction: 'toNewAlbum' },
  { id: 'large-videos', title: 'Large Videos (>50 MB)', description: 'Locate heavy video files over 50 MB so you can review, archive, or reclaim storage quickly.', source: 'library', filter: { type: 'video', lowerBoundarySize: '50MB', sortBy: 'size-desc' }, suggestedAction: 'toNewAlbum' },
  { id: 'screenshots-pngs', title: 'Screenshots & PNGs', description: 'Match screenshots and PNG captures by filename pattern to archive or organize them out of your main feed.', source: 'library', filter: { type: 'image', fileNameRegex: '(screenshot|screen[_\\s-]?shot|\\.png$)', fileNameMatchType: 'include', sortBy: 'date-desc' }, suggestedAction: 'toArchive' },
  { id: 'non-owned-shared', title: 'Non-Owned / Shared Media', description: 'Find photos and videos saved from shared albums or partner sharing that you do not own.', source: 'library', filter: { owned: 'false', sortBy: 'date-desc' }, suggestedAction: 'toNewAlbum' },
  { id: 'near-duplicates', title: 'Near-Duplicate Photos', description: 'Cluster visually similar burst shots and re-saved photos using perceptual hashing.', source: 'library', filter: { type: 'image', similarityThreshold: '0.95', imageHeight: '16' }, suggestedAction: 'toNewAlbum' },
  { id: 'exact-duplicates', title: 'Exact Duplicates', description: 'Detect exact duplicate items sharing identical dimensions, timestamp, and file size.', source: 'library', filter: { exactDuplicates: true, sortBy: 'size-desc' }, suggestedAction: 'toTrash' },
  { id: 'partial-uploads', title: 'Partial / Failed Uploads', description: 'Surface incomplete or interrupted uploads that may be corrupted or missing full data.', source: 'library', filter: { uploadStatus: 'partial', sortBy: 'date-desc' }, suggestedAction: 'toNewAlbum' },
  { id: 'missing-gps', title: 'Missing GPS Location', description: 'Find items with no geographic coordinates so you can batch-tag them with a location.', source: 'library', filter: { hasLocation: 'false', sortBy: 'date-desc' }, suggestedAction: 'setGeoData' },
];

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  let value = bytes, unitIdx = 0;
  while (value >= 1024 && unitIdx < SIZE_UNITS.length - 1) { value /= 1024; unitIdx++; }
  return `${value.toFixed(unitIdx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${SIZE_UNITS[unitIdx]}`;
}

const ENUM_LABELS: ReadonlyArray<readonly [keyof Filter, Readonly<Record<string, string>>]> = [
  ['type', { video: 'videos', image: 'images', live: 'live photos' }],
  ['quality', { original: 'Original quality', 'storage-saver': 'Storage Saver quality' }],
  ['space', { consuming: 'consuming storage quota', 'non-consuming': 'not consuming quota' }],
  ['owned', { true: 'owned by you', false: 'not owned by you' }],
  ['archived', { true: 'archived', false: 'not archived' }],
  ['favorite', { true: 'favorites', false: 'excluding favorites' }],
  ['uploadStatus', { partial: 'partial uploads', full: 'complete uploads' }],
  ['hasLocation', { true: 'with GPS location', false: 'missing GPS location' }],
];

const SORT_LABELS: Readonly<Record<string, string>> = {
  'date-desc': 'newest first', 'date-asc': 'oldest first',
  'size-desc': 'largest first', 'size-asc': 'smallest first',
  'quota-desc': 'highest quota first', 'name-asc': 'filename A–Z',
};

function formatSizeBound(raw: string): string {
  const t = raw.trim();
  const m = /^(\d+(?:\.\d+)?)\s*([a-zA-Z]+)$/.exec(t);
  if (m) return `${m[1]} ${m[2]}`;
  const parsed = parseHumanSize(t);
  return Number.isFinite(parsed) ? formatBytes(parsed) : t;
}

function formatRange(label: string, minRaw: string | undefined, maxRaw: string | undefined, fmt: (v: string) => string): string | null {
  const min = minRaw?.trim(), max = maxRaw?.trim();
  if (min && max) return `${label} ${fmt(min)}–${fmt(max)}`;
  return min ? `${label} >= ${fmt(min)}` : max ? `${label} <= ${fmt(max)}` : null;
}

export function generateFilterDescription(f: Filter): string {
  const err = validateFilter(f);
  if (err) return err.startsWith('Error:') ? err : `Error: ${err}`;

  const parts: string[] = [];
  if (f.searchQuery?.trim()) parts.push(`search "${f.searchQuery.trim()}"`);

  for (const [key, labels] of ENUM_LABELS) {
    const raw = key === 'favorite' && f.favorite === undefined && f.excludeFavorites === 'true' ? 'false' : f[key];
    if (typeof raw === 'string' && labels[raw]) parts.push(labels[raw]);
  }

  if (f.boundSouth?.trim() || f.boundWest?.trim() || f.boundNorth?.trim() || f.boundEast?.trim()) {
    parts.push(`within bounds [${f.boundSouth ?? '*'}, ${f.boundWest ?? '*'} to ${f.boundNorth ?? '*'}, ${f.boundEast ?? '*'}]`);
  }
  if (f.lowerBoundaryDate?.trim() || f.higherBoundaryDate?.trim()) {
    parts.push(`${f.dateType === 'uploaded' ? 'uploaded' : 'taken'} ${f.intervalType === 'exclude' ? 'outside' : 'between'} ${f.lowerBoundaryDate?.trim() || 'start'} and ${f.higherBoundaryDate?.trim() || 'now'}`);
  }

  const sizeDesc = formatRange('size', f.lowerBoundarySize, f.higherBoundarySize, formatSizeBound);
  if (sizeDesc) parts.push(sizeDesc);

  const dims = [
    f.minWidth?.trim() && `W>=${f.minWidth.trim()}`,
    f.maxWidth?.trim() && `W<=${f.maxWidth.trim()}`,
    f.minHeight?.trim() && `H>=${f.minHeight.trim()}`,
    f.maxHeight?.trim() && `H<=${f.maxHeight.trim()}`,
  ].filter(Boolean) as string[];
  if (dims.length > 0) parts.push(`resolution ${dims.join(', ')}`);

  const durDesc = formatRange('duration', f.minDuration, f.maxDuration, (v) => `${v}s`);
  if (durDesc) parts.push(durDesc);

  if (f.fileNameRegex?.trim()) parts.push(`filename ${f.fileNameMatchType === 'exclude' ? 'excluding' : 'matching'} /${f.fileNameRegex.trim()}/`);
  if (f.descriptionRegex?.trim()) parts.push(`description ${f.descriptionMatchType === 'exclude' ? 'excluding' : 'matching'} /${f.descriptionRegex.trim()}/`);

  const inc = normalizeStringList(f.albumsInclude);
  if (inc.length > 0) parts.push(`in ${inc.length} selected album${inc.length === 1 ? '' : 's'}`);
  const exc = normalizeStringList(f.albumsExclude);
  if (exc.length > 0) parts.push(`excluding ${exc.length} album${exc.length === 1 ? '' : 's'}`);

  if (f.excludeShared === 'true') parts.push('excluding shared items');
  if (f.exactDuplicates) parts.push('exact duplicates');
  if (f.similarityThreshold?.trim()) parts.push(`visual similarity >= ${f.similarityThreshold.trim()}`);

  const sortMode = f.sortBy ?? (f.sortBySize === 'true' ? 'size-desc' : undefined);
  if (sortMode) parts.push(`sorted by ${SORT_LABELS[sortMode] ?? sortMode}`);

  return parts.length > 0 ? parts.join(' • ') : 'All items (no filters applied)';
}

/** Computes storage statistics and top 20 largest items in a single O(n) pass. */
export function analyzeStorage(items: MediaItem[], quota?: StorageQuota): StorageAnalysis {
  let enrichedItems = 0, totalSizeBytes = 0, consumingCount = 0, consumingBytes = 0;
  let nonConsumingCount = 0, nonConsumingBytes = 0, originalQualityCount = 0, storageSaverCount = 0;
  let videoCount = 0, videoBytes = 0, imageCount = 0, imageBytes = 0;
  let livePhotoCount = 0, archivedCount = 0, favoriteCount = 0;
  const topLargest: MediaItem[] = [];
  const topSizes: number[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const bytes = getEffectiveItemBytes(item);
    totalSizeBytes += bytes;

    if (item.enrichedAt != null || item.size != null || item.spaceTaken != null || item.takesUpSpace != null || item.isOriginalQuality != null || item.fileName != null) {
      enrichedItems++;
    }

    if (item.takesUpSpace === true) {
      consumingCount++;
      consumingBytes += typeof item.spaceTaken === 'number' && item.spaceTaken > 0 ? item.spaceTaken : bytes;
    } else if (item.takesUpSpace === false) {
      nonConsumingCount++;
      nonConsumingBytes += bytes;
    } else if (typeof item.spaceTaken === 'number' && item.spaceTaken > 0) {
      consumingCount++;
      consumingBytes += item.spaceTaken;
    }

    if (item.isOriginalQuality === true) originalQualityCount++;
    else if (item.isOriginalQuality === false) storageSaverCount++;
    if (item.isLivePhoto) livePhotoCount++;
    if (typeof item.duration === 'number' && item.duration > 0 && !item.isLivePhoto) {
      videoCount++; videoBytes += bytes;
    } else {
      imageCount++; imageBytes += bytes;
    }
    if (item.isArchived) archivedCount++;
    if (item.isFavorite) favoriteCount++;

    if (bytes > 0 && (topSizes.length < 20 || bytes > topSizes[topSizes.length - 1])) {
      let pos = topSizes.length;
      while (pos > 0 && bytes > topSizes[pos - 1]) pos--;
      topLargest.splice(pos, 0, item);
      topSizes.splice(pos, 0, bytes);
      if (topLargest.length > 20) { topLargest.pop(); topSizes.pop(); }
    }
  }

  return {
    totalItems: items.length, enrichedItems, totalSizeBytes, consumingCount, consumingBytes,
    nonConsumingCount, nonConsumingBytes, originalQualityCount, storageSaverCount,
    videoCount, videoBytes, imageCount, imageBytes, livePhotoCount, archivedCount, favoriteCount,
    topLargest, ...(quota ? { quota } : {}),
  };
}
