import type {
  Filter,
  MediaItem,
  SmartRecipe,
  StorageAnalysis,
  StorageQuota,
} from '../types';
import { parseHumanSize, validateFilter } from './filters';

/**
 * Curated one-click cleanup and organization recipes for Google Photos.
 */
export const SMART_RECIPES: SmartRecipe[] = [
  {
    id: 'space-hogs',
    title: 'Space Hogs (>10 MB Consuming Quota)',
    description:
      'Find files larger than 10 MB that actively consume Google account storage, sorted by quota impact.',
    source: 'library',
    filter: {
      lowerBoundarySize: '10MB',
      space: 'consuming',
      sortBy: 'quota-desc',
    },
    suggestedAction: 'toNewAlbum',
  },
  {
    id: 'large-videos',
    title: 'Large Videos (>50 MB)',
    description:
      'Locate heavy video files over 50 MB so you can review, archive, or reclaim storage quickly.',
    source: 'library',
    filter: {
      type: 'video',
      lowerBoundarySize: '50MB',
      sortBy: 'size-desc',
    },
    suggestedAction: 'toNewAlbum',
  },
  {
    id: 'screenshots-pngs',
    title: 'Screenshots & PNGs',
    description:
      'Match screenshots and PNG captures by filename pattern to archive or organize them out of your main feed.',
    source: 'library',
    filter: {
      type: 'image',
      fileNameRegex: '(screenshot|screen[_\\s-]?shot|\\.png$)',
      fileNameMatchType: 'include',
      sortBy: 'date-desc',
    },
    suggestedAction: 'toArchive',
  },
  {
    id: 'non-owned-shared',
    title: 'Non-Owned / Shared Media',
    description:
      'Find photos and videos saved from shared albums or partner sharing that you do not own.',
    source: 'library',
    filter: {
      owned: 'false',
      sortBy: 'date-desc',
    },
    suggestedAction: 'toNewAlbum',
  },
  {
    id: 'near-duplicates',
    title: 'Near-Duplicate Photos',
    description:
      'Cluster visually similar burst shots and re-saved photos using perceptual hashing.',
    source: 'library',
    filter: {
      type: 'image',
      similarityThreshold: '0.95',
      imageHeight: '16',
    },
    suggestedAction: 'toNewAlbum',
  },
  {
    id: 'exact-duplicates',
    title: 'Exact Duplicates',
    description:
      'Detect exact duplicate items sharing identical dimensions, timestamp, and file size.',
    source: 'library',
    filter: {
      exactDuplicates: true,
      sortBy: 'size-desc',
    },
    suggestedAction: 'toTrash',
  },
  {
    id: 'partial-uploads',
    title: 'Partial / Failed Uploads',
    description:
      'Surface incomplete or interrupted uploads that may be corrupted or missing full data.',
    source: 'library',
    filter: {
      uploadStatus: 'partial',
      sortBy: 'date-desc',
    },
    suggestedAction: 'toNewAlbum',
  },
  {
    id: 'missing-gps',
    title: 'Missing GPS Location',
    description:
      'Find items with no geographic coordinates so you can batch-tag them with a location.',
    source: 'library',
    filter: {
      hasLocation: 'false',
      sortBy: 'date-desc',
    },
    suggestedAction: 'setGeoData',
  },
];

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/**
 * Formats a byte count into a concise human-readable string (e.g. `12.4 MB`).
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < SIZE_UNITS.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  const decimals = unitIdx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${SIZE_UNITS[unitIdx]}`;
}

function normalizeStringList(value: string | string[] | undefined): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.map((v) => v.trim()).filter(Boolean);
  }
  return value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

function formatSizeBoundary(raw: string): string {
  const parsed = parseHumanSize(raw);
  if (parsed != null && Number.isFinite(parsed)) {
    return formatBytes(parsed);
  }
  return raw;
}

/**
 * Generates a concise human-readable summary of a `Filter` configuration.
 * Calls `validateFilter(filter)` first and returns `Error: ...` if invalid.
 */
export function generateFilterDescription(filter: Filter): string {
  const validationError = validateFilter(filter);
  if (validationError) {
    return validationError.startsWith('Error:')
      ? validationError
      : `Error: ${validationError}`;
  }

  const parts: string[] = [];

  if (filter.searchQuery?.trim()) {
    parts.push(`search "${filter.searchQuery.trim()}"`);
  }

  if (filter.type === 'video') {
    parts.push('videos');
  } else if (filter.type === 'image') {
    parts.push('images');
  } else if (filter.type === 'live') {
    parts.push('live photos');
  }

  if (filter.quality === 'original') {
    parts.push('Original quality');
  } else if (filter.quality === 'storage-saver') {
    parts.push('Storage Saver quality');
  }

  if (filter.space === 'consuming') {
    parts.push('consuming storage quota');
  } else if (filter.space === 'non-consuming') {
    parts.push('not consuming quota');
  }

  if (filter.owned === 'true') {
    parts.push('owned by you');
  } else if (filter.owned === 'false') {
    parts.push('not owned by you');
  }

  if (filter.archived === 'true') {
    parts.push('archived');
  } else if (filter.archived === 'false') {
    parts.push('not archived');
  }

  if (filter.favorite === 'true') {
    parts.push('favorites');
  } else if (filter.favorite === 'false' || filter.excludeFavorites === 'true') {
    parts.push('excluding favorites');
  }

  if (filter.uploadStatus === 'partial') {
    parts.push('partial uploads');
  } else if (filter.uploadStatus === 'full') {
    parts.push('complete uploads');
  }

  if (filter.hasLocation === 'true') {
    parts.push('with GPS location');
  } else if (filter.hasLocation === 'false') {
    parts.push('missing GPS location');
  }

  if (
    filter.boundSouth?.trim() ||
    filter.boundWest?.trim() ||
    filter.boundNorth?.trim() ||
    filter.boundEast?.trim()
  ) {
    parts.push(
      `within bounds [${filter.boundSouth ?? '*'}, ${filter.boundWest ?? '*'} to ${filter.boundNorth ?? '*'}, ${filter.boundEast ?? '*'}]`
    );
  }

  if (filter.lowerBoundaryDate?.trim() || filter.higherBoundaryDate?.trim()) {
    const dateKind = filter.dateType === 'uploaded' ? 'uploaded' : 'taken';
    const mode = filter.intervalType === 'exclude' ? 'outside' : 'between';
    const low = filter.lowerBoundaryDate?.trim() || 'start';
    const high = filter.higherBoundaryDate?.trim() || 'now';
    parts.push(`${dateKind} ${mode} ${low} and ${high}`);
  }

  if (filter.lowerBoundarySize?.trim() && filter.higherBoundarySize?.trim()) {
    parts.push(
      `size ${formatSizeBoundary(filter.lowerBoundarySize)}–${formatSizeBoundary(filter.higherBoundarySize)}`
    );
  } else if (filter.lowerBoundarySize?.trim()) {
    parts.push(`size >= ${formatSizeBoundary(filter.lowerBoundarySize)}`);
  } else if (filter.higherBoundarySize?.trim()) {
    parts.push(`size <= ${formatSizeBoundary(filter.higherBoundarySize)}`);
  }

  const dimParts: string[] = [];
  if (filter.minWidth?.trim()) dimParts.push(`W>=${filter.minWidth.trim()}`);
  if (filter.maxWidth?.trim()) dimParts.push(`W<=${filter.maxWidth.trim()}`);
  if (filter.minHeight?.trim()) dimParts.push(`H>=${filter.minHeight.trim()}`);
  if (filter.maxHeight?.trim()) dimParts.push(`H<=${filter.maxHeight.trim()}`);
  if (dimParts.length > 0) {
    parts.push(`resolution ${dimParts.join(', ')}`);
  }

  if (filter.minDuration?.trim() && filter.maxDuration?.trim()) {
    parts.push(`duration ${filter.minDuration.trim()}s–${filter.maxDuration.trim()}s`);
  } else if (filter.minDuration?.trim()) {
    parts.push(`duration >= ${filter.minDuration.trim()}s`);
  } else if (filter.maxDuration?.trim()) {
    parts.push(`duration <= ${filter.maxDuration.trim()}s`);
  }

  if (filter.fileNameRegex?.trim()) {
    const verb = filter.fileNameMatchType === 'exclude' ? 'excluding' : 'matching';
    parts.push(`filename ${verb} /${filter.fileNameRegex.trim()}/`);
  }

  if (filter.descriptionRegex?.trim()) {
    const verb = filter.descriptionMatchType === 'exclude' ? 'excluding' : 'matching';
    parts.push(`description ${verb} /${filter.descriptionRegex.trim()}/`);
  }

  const albumsInclude = normalizeStringList(filter.albumsInclude);
  if (albumsInclude.length > 0) {
    parts.push(`in ${albumsInclude.length} selected album${albumsInclude.length === 1 ? '' : 's'}`);
  }

  const albumsExclude = normalizeStringList(filter.albumsExclude);
  if (albumsExclude.length > 0) {
    parts.push(
      `excluding ${albumsExclude.length} album${albumsExclude.length === 1 ? '' : 's'}`
    );
  }

  if (filter.excludeShared === 'true') {
    parts.push('excluding shared items');
  }

  if (filter.exactDuplicates) {
    parts.push('exact duplicates');
  }

  if (filter.similarityThreshold?.trim()) {
    parts.push(`visual similarity >= ${filter.similarityThreshold.trim()}`);
  }

  const sortMode =
    filter.sortBy ?? (filter.sortBySize === 'true' ? 'size-desc' : undefined);
  if (sortMode) {
    const sortLabels: Record<string, string> = {
      'date-desc': 'newest first',
      'date-asc': 'oldest first',
      'size-desc': 'largest first',
      'size-asc': 'smallest first',
      'quota-desc': 'highest quota first',
      'name-asc': 'filename A–Z',
    };
    parts.push(`sorted by ${sortLabels[sortMode] ?? sortMode}`);
  }

  if (parts.length === 0) {
    return 'All items (no filters applied)';
  }

  return parts.join(' • ');
}

const TOP_LARGEST_LIMIT = 20;

function getItemEffectiveBytes(item: MediaItem): number {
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

/**
 * Computes storage statistics and top 20 largest items in a single O(n) pass.
 */
export function analyzeStorage(
  items: MediaItem[],
  quota?: StorageQuota
): StorageAnalysis {
  let enrichedItems = 0;
  let totalSizeBytes = 0;
  let consumingCount = 0;
  let consumingBytes = 0;
  let nonConsumingCount = 0;
  let nonConsumingBytes = 0;
  let originalQualityCount = 0;
  let storageSaverCount = 0;
  let videoCount = 0;
  let videoBytes = 0;
  let imageCount = 0;
  let imageBytes = 0;
  let livePhotoCount = 0;
  let archivedCount = 0;
  let favoriteCount = 0;

  // Bounded insertion-sorted top-K buffer (K = 20 => O(1) work per item).
  const topLargest: MediaItem[] = [];
  const topSizes: number[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const bytes = getItemEffectiveBytes(item);
    totalSizeBytes += bytes;

    if (
      item.enrichedAt != null ||
      item.size != null ||
      item.spaceTaken != null ||
      item.takesUpSpace != null ||
      item.isOriginalQuality != null ||
      item.fileName != null
    ) {
      enrichedItems++;
    }

    if (item.takesUpSpace === true) {
      consumingCount++;
      const quotaBytes =
        typeof item.spaceTaken === 'number' && item.spaceTaken > 0
          ? item.spaceTaken
          : bytes;
      consumingBytes += quotaBytes;
    } else if (item.takesUpSpace === false) {
      nonConsumingCount++;
      nonConsumingBytes += bytes;
    } else if (typeof item.spaceTaken === 'number' && item.spaceTaken > 0) {
      consumingCount++;
      consumingBytes += item.spaceTaken;
    }

    if (item.isOriginalQuality === true) {
      originalQualityCount++;
    } else if (item.isOriginalQuality === false) {
      storageSaverCount++;
    }

    if (item.isLivePhoto) {
      livePhotoCount++;
    }

    const isVideo =
      typeof item.duration === 'number' && item.duration > 0 && !item.isLivePhoto;
    if (isVideo) {
      videoCount++;
      videoBytes += bytes;
    } else {
      imageCount++;
      imageBytes += bytes;
    }

    if (item.isArchived) {
      archivedCount++;
    }
    if (item.isFavorite) {
      favoriteCount++;
    }

    if (bytes > 0) {
      const len = topSizes.length;
      if (len < TOP_LARGEST_LIMIT || bytes > topSizes[len - 1]) {
        // Insert in descending order.
        let pos = len;
        while (pos > 0 && bytes > topSizes[pos - 1]) {
          pos--;
        }
        topLargest.splice(pos, 0, item);
        topSizes.splice(pos, 0, bytes);
        if (topLargest.length > TOP_LARGEST_LIMIT) {
          topLargest.pop();
          topSizes.pop();
        }
      }
    }
  }

  return {
    totalItems: items.length,
    enrichedItems,
    totalSizeBytes,
    consumingCount,
    consumingBytes,
    nonConsumingCount,
    nonConsumingBytes,
    originalQualityCount,
    storageSaverCount,
    videoCount,
    videoBytes,
    imageCount,
    imageBytes,
    livePhotoCount,
    archivedCount,
    favoriteCount,
    topLargest,
    ...(quota ? { quota } : {}),
  };
}
