import type {
  LibraryHealthDimension,
  LibraryHealthScore,
  MediaItem,
  MonthlyBurnPoint,
  QuotaForecastReport,
  RecipeImpactRecommendation,
  SharedQuotaAuditReport,
  StorageQuota,
} from '../types';
import { filterMediaSinglePass } from './filters';
import { SMART_RECIPES } from './recipes';
import { findExactDuplicates } from './similarity';

const DAYS_PER_MONTH = 30.4375;
const MS_PER_DAY = 86_400_000;
const FIVE_GB_BYTES = 5_000_000_000;
const DEFAULT_MONTHS_WINDOW = 12;
const MAX_VALID_DATE_MS = 8.64e15;

function isValidDateMs(ms: unknown): ms is number {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 && ms <= MAX_VALID_DATE_MS;
}

export interface QuotaForecastOptions {
  nowMs?: number;
  monthsWindow?: number;
  sharedAudit?: SharedQuotaAuditReport;
}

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

function isVideoItem(item: MediaItem): boolean {
  return (
    typeof item.duration === 'number' &&
    Number.isFinite(item.duration) &&
    item.duration > 0 &&
    !item.isLivePhoto
  );
}

function hasValidGps(item: MediaItem): boolean {
  const coords = item.geoLocation?.coordinates;
  return (
    Array.isArray(coords) &&
    coords.length >= 2 &&
    typeof coords[0] === 'number' &&
    typeof coords[1] === 'number' &&
    Number.isFinite(coords[0]) &&
    Number.isFinite(coords[1])
  );
}

function formatUtcYearMonth(year: number, monthIndex0: number): string {
  const date = new Date(Date.UTC(year, monthIndex0, 1));
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function timestampToUtcYearMonth(tsMs: number): string {
  const date = new Date(tsMs);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function dimensionStatus(score: number): 'good' | 'warn' | 'critical' {
  if (score >= 15) return 'good';
  if (score >= 9) return 'warn';
  return 'critical';
}

function scoreToGrade(totalScore: number): 'A' | 'B' | 'C' | 'D' | 'F' {
  if (totalScore >= 90) return 'A';
  if (totalScore >= 80) return 'B';
  if (totalScore >= 70) return 'C';
  if (totalScore >= 55) return 'D';
  return 'F';
}

function computeQuotaRunwayDimension(
  status: QuotaForecastReport['status'],
  daysUntilFull: number | null,
  usedPercent: number
): LibraryHealthDimension {
  let score: number;
  let detail: string;

  if (status === 'no-data') {
    score = 12;
    detail = 'Storage quota data unavailable';
  } else if (status === 'full') {
    score = 0;
    detail = 'Storage quota is full (0 days remaining)';
  } else if (status === 'healthy') {
    if (daysUntilFull === null) {
      if (usedPercent >= 90) {
        score = 10;
        detail = `${usedPercent.toFixed(1)}% used with 0 recent monthly burn`;
      } else if (usedPercent >= 75) {
        score = 15;
        detail = `${usedPercent.toFixed(1)}% used with 0 recent monthly burn`;
      } else {
        score = 20;
        detail = `${usedPercent.toFixed(1)}% used with 0 recent monthly burn`;
      }
    } else if (daysUntilFull >= 730 && usedPercent < 50) {
      score = 20;
      detail = `${daysUntilFull} days runway (${usedPercent.toFixed(1)}% used)`;
    } else if (daysUntilFull >= 365) {
      score = 18;
      detail = `${daysUntilFull} days runway (${usedPercent.toFixed(1)}% used)`;
    } else {
      score = 16;
      detail = `${daysUntilFull} days runway (${usedPercent.toFixed(1)}% used)`;
    }
  } else if (status === 'warning') {
    if (daysUntilFull !== null) {
      const ratio = Math.min(1, Math.max(0, (daysUntilFull - 90) / 180));
      score = Math.round(9 + ratio * 5);
      if (usedPercent >= 85) {
        score = Math.min(score, 10);
      }
      detail = `${daysUntilFull} days runway (${usedPercent.toFixed(1)}% used)`;
    } else {
      score = 11;
      detail = `${usedPercent.toFixed(1)}% quota used`;
    }
  } else {
    // critical
    if (daysUntilFull !== null) {
      score = Math.max(1, Math.min(6, Math.round((daysUntilFull / 90) * 6)));
      detail = `Critical: ${daysUntilFull} days runway (${usedPercent.toFixed(1)}% used)`;
    } else {
      score = 3;
      detail = `Critical: ${usedPercent.toFixed(1)}% quota used`;
    }
  }

  return {
    id: 'quota-runway',
    label: 'Quota Runway',
    score,
    maxScore: 20,
    status: dimensionStatus(score),
    detail,
  };
}

/**
 * Computes deterministic storage quota burn-rate forecasting, 12-month UTC series,
 * dynamic smart-recipe runway impact recommendations, and a 100-point Library Health Score.
 */
export function forecastStorageQuota(
  items: readonly MediaItem[],
  quota?: StorageQuota | null,
  options?: QuotaForecastOptions
): QuotaForecastReport {
  const nowMs = isValidDateMs(options?.nowMs) ? options.nowMs : Date.now();
  const monthsWindow =
    typeof options?.monthsWindow === 'number' && Number.isFinite(options.monthsWindow)
      ? Math.max(1, Math.min(60, Math.floor(options.monthsWindow)))
      : DEFAULT_MONTHS_WINDOW;

  // 1. Build chronological UTC YYYY-MM monthly buckets ending at nowMs.
  const nowDate = new Date(nowMs);
  const nowYear = nowDate.getUTCFullYear();
  const nowMonth = nowDate.getUTCMonth();

  const monthlySeries: MonthlyBurnPoint[] = new Array(monthsWindow);
  const bucketByMonth = new Map<string, MonthlyBurnPoint>();

  for (let i = 0; i < monthsWindow; i++) {
    const offset = monthsWindow - 1 - i;
    const month = formatUtcYearMonth(nowYear, nowMonth - offset);
    const point: MonthlyBurnPoint = {
      month,
      bytes: 0,
      itemCount: 0,
      videoBytes: 0,
      photoBytes: 0,
    };
    monthlySeries[i] = point;
    bucketByMonth.set(month, point);
  }

  // 2. Single pass over items for time-series, all-time span, and health counters.
  let totalConsumingBytes = 0;
  let minConsumingTs: number | null = null;
  let maxConsumingTs: number | null = null;
  let withGpsCount = 0;
  let partialUploadCount = 0;
  let nonOwnedConsumingBytes = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (hasValidGps(item)) {
      withGpsCount++;
    }
    if (item.isPartialUpload === true) {
      partialUploadCount++;
    }

    const bytes = getConsumingBytes(item);
    if (bytes <= 0) continue;

    totalConsumingBytes += bytes;
    if (item.isOwned === false) {
      nonOwnedConsumingBytes += bytes;
    }

    if (isValidDateMs(item.timestamp)) {
      if (minConsumingTs === null || item.timestamp < minConsumingTs) {
        minConsumingTs = item.timestamp;
      }
      if (maxConsumingTs === null || item.timestamp > maxConsumingTs) {
        maxConsumingTs = item.timestamp;
      }

      const monthKey = timestampToUtcYearMonth(item.timestamp);
      const bucket = bucketByMonth.get(monthKey);
      if (bucket) {
        bucket.bytes += bytes;
        bucket.itemCount += 1;
        if (isVideoItem(item)) {
          bucket.videoBytes += bytes;
        } else {
          bucket.photoBytes += bytes;
        }
      }
    }
  }

  // 3. Burn-rate & trend calculation over last 6 months.
  const recentWindow = monthlySeries.slice(-6);
  const recent3 = recentWindow.slice(-3);
  const prior3 = recentWindow.slice(0, Math.max(0, recentWindow.length - 3));

  let recent3Total = 0;
  for (let i = 0; i < recent3.length; i++) {
    recent3Total += recent3[i].bytes;
  }
  let prior3Total = 0;
  for (let i = 0; i < prior3.length; i++) {
    prior3Total += prior3[i].bytes;
  }

  const activeRecentMonths = recentWindow.filter((point) => point.bytes > 0);
  const recent3Avg = recent3.length > 0 ? recent3Total / recent3.length : 0;
  const prior3Avg = prior3.length > 0 ? prior3Total / prior3.length : 0;

  let monthlyBurnBytes = 0;
  if (activeRecentMonths.length === 0) {
    monthlyBurnBytes = 0;
  } else if (recent3Total > 0 && prior3Total > 0) {
    monthlyBurnBytes = Math.round(recent3Avg * 0.6 + prior3Avg * 0.4);
  } else {
    let activeSum = 0;
    for (let i = 0; i < activeRecentMonths.length; i++) {
      activeSum += activeRecentMonths[i].bytes;
    }
    monthlyBurnBytes = Math.round(activeSum / activeRecentMonths.length);
  }

  let allTimeMonthlyBytes = 0;
  if (totalConsumingBytes > 0) {
    if (minConsumingTs !== null && maxConsumingTs !== null) {
      const minD = new Date(minConsumingTs);
      const maxD = new Date(maxConsumingTs);
      const spanMonths = Math.max(
        1,
        (maxD.getUTCFullYear() - minD.getUTCFullYear()) * 12 +
          (maxD.getUTCMonth() - minD.getUTCMonth()) +
          1
      );
      allTimeMonthlyBytes = Math.round(totalConsumingBytes / spanMonths);
    } else {
      allTimeMonthlyBytes = totalConsumingBytes;
    }
  }

  let trendDirection: QuotaForecastReport['trendDirection'];
  if (activeRecentMonths.length < 2) {
    trendDirection = 'insufficient-data';
  } else if (prior3Avg === 0) {
    trendDirection = recent3Avg > 0 ? 'accelerating' : 'steady';
  } else {
    // Compare using exact scaled totals to avoid IEEE 754 drift (e.g., 100 * 1.15 === 114.99999999999999).
    const scaledRecent = recent3Total * prior3.length * 100;
    const scaledPrior = prior3Total * recent3.length;
    if (scaledRecent > scaledPrior * 115) {
      trendDirection = 'accelerating';
    } else if (scaledRecent < scaledPrior * 85) {
      trendDirection = 'decelerating';
    } else {
      trendDirection = 'steady';
    }
  }

  // 4. Fill-date projection & quota status.
  const totalAvailableBytes =
    typeof quota?.totalAvailable === 'number' &&
    Number.isFinite(quota.totalAvailable) &&
    quota.totalAvailable > 0
      ? quota.totalAvailable
      : 0;

  const totalUsedBytes =
    typeof quota?.totalUsed === 'number' &&
    Number.isFinite(quota.totalUsed) &&
    quota.totalUsed >= 0
      ? quota.totalUsed
      : typeof quota?.usedByGPhotos === 'number' &&
          Number.isFinite(quota.usedByGPhotos) &&
          quota.usedByGPhotos >= 0
        ? quota.usedByGPhotos
        : totalConsumingBytes;

  const remainingBytes = Math.max(0, totalAvailableBytes - totalUsedBytes);
  const usedPercent =
    totalAvailableBytes > 0
      ? Math.min(100, Math.max(0, (totalUsedBytes / totalAvailableBytes) * 100))
      : 0;

  let status: QuotaForecastReport['status'];
  let daysUntilFull: number | null;
  let projectedFillDate: string | null;

  if (totalAvailableBytes <= 0) {
    status = 'no-data';
    daysUntilFull = null;
    projectedFillDate = null;
  } else if (remainingBytes <= 0) {
    status = 'full';
    daysUntilFull = 0;
    projectedFillDate = new Date(nowMs).toISOString().slice(0, 10);
  } else if (monthlyBurnBytes <= 0) {
    status = 'healthy';
    daysUntilFull = null;
    projectedFillDate = null;
  } else {
    daysUntilFull = Math.max(
      1,
      Math.round((remainingBytes / monthlyBurnBytes) * DAYS_PER_MONTH)
    );
    const projectedMs = nowMs + daysUntilFull * MS_PER_DAY;
    projectedFillDate = isValidDateMs(projectedMs)
      ? new Date(projectedMs).toISOString().slice(0, 10)
      : null;

    status =
      daysUntilFull <= 90 || usedPercent >= 90
        ? 'critical'
        : daysUntilFull <= 270 || usedPercent >= 75
          ? 'warning'
          : 'healthy';
  }

  // 5. Dynamic Recipe Recommendations (synchronous fast pass; skips visual pixel-hash recipes).
  const mutableItems = items as MediaItem[];
  const exactDupClusters = findExactDuplicates(mutableItems);
  let exactDupCount = 0;
  let exactDupReclaimBytes = 0;
  for (let i = 0; i < exactDupClusters.length; i++) {
    exactDupCount += exactDupClusters[i].duplicates.length;
    exactDupReclaimBytes += exactDupClusters[i].reclaimableBytes;
  }

  const recommendations: RecipeImpactRecommendation[] = [];

  for (let i = 0; i < SMART_RECIPES.length; i++) {
    const recipe = SMART_RECIPES[i];
    // Skip slow visual pixel-hashing recipes (e.g. near-duplicates) in synchronous dashboard mode.
    if (
      recipe.id === 'near-duplicates' ||
      (typeof recipe.filter.similarityThreshold === 'string' &&
        recipe.filter.similarityThreshold.trim().length > 0)
    ) {
      continue;
    }

    let matchedCount = 0;
    let reclaimableBytes = 0;

    if (recipe.filter.exactDuplicates === true) {
      matchedCount = exactDupCount;
      reclaimableBytes = exactDupReclaimBytes;
    } else {
      const matched = filterMediaSinglePass(mutableItems, recipe.filter);
      matchedCount = matched.length;
      for (let j = 0; j < matched.length; j++) {
        reclaimableBytes += getConsumingBytes(matched[j]);
      }
    }

    const extraRunwayMonths =
      monthlyBurnBytes > 0 && reclaimableBytes > 0
        ? Number((reclaimableBytes / monthlyBurnBytes).toFixed(1))
        : null;

    let priority: RecipeImpactRecommendation['priority'];
    if (
      reclaimableBytes >= FIVE_GB_BYTES ||
      (totalUsedBytes > 0 && reclaimableBytes >= totalUsedBytes * 0.1) ||
      (extraRunwayMonths !== null && extraRunwayMonths >= 3)
    ) {
      priority = 'high';
    } else if (reclaimableBytes > 0) {
      priority = 'medium';
    } else {
      priority = 'low';
    }

    recommendations.push({
      recipeId: recipe.id,
      title: recipe.title,
      description: recipe.description,
      matchedCount,
      reclaimableBytes,
      extraRunwayMonths,
      priority,
      suggestedAction: recipe.suggestedAction,
    });
  }

  recommendations.sort((a, b) => {
    if (b.reclaimableBytes !== a.reclaimableBytes) {
      return b.reclaimableBytes - a.reclaimableBytes;
    }
    if (b.matchedCount !== a.matchedCount) {
      return b.matchedCount - a.matchedCount;
    }
    return a.recipeId.localeCompare(b.recipeId);
  });

  // 6. Library Health Score (5 x 20-point dimensions = 0..100).
  const quotaDim = computeQuotaRunwayDimension(status, daysUntilFull, usedPercent);

  let dupScore = 20;
  let dupDetail = 'No exact duplicates detected';
  if (items.length > 0 && exactDupCount > 0) {
    const itemRatio = exactDupCount / items.length;
    const byteRatio = totalConsumingBytes > 0 ? exactDupReclaimBytes / totalConsumingBytes : 0;
    const wasteRatio = Math.max(itemRatio, byteRatio);
    dupScore = Math.max(0, Math.min(19, Math.round(20 * Math.max(0, 1 - wasteRatio / 0.4))));
    dupDetail = `${exactDupCount} exact duplicate item${exactDupCount === 1 ? '' : 's'} detected`;
  }
  const dupDim: LibraryHealthDimension = {
    id: 'duplicate-waste',
    label: 'Duplicate Waste',
    score: dupScore,
    maxScore: 20,
    status: dimensionStatus(dupScore),
    detail: dupDetail,
  };

  let gpsScore = 20;
  let gpsDetail = 'No items to audit';
  if (items.length > 0) {
    const gpsRatio = withGpsCount / items.length;
    gpsScore = Math.max(0, Math.min(20, Math.round(gpsRatio * 20)));
    gpsDetail = `${withGpsCount}/${items.length} items (${Math.round(gpsRatio * 100)}%) have GPS coordinates`;
  }
  const gpsDim: LibraryHealthDimension = {
    id: 'metadata-gps',
    label: 'GPS & Metadata',
    score: gpsScore,
    maxScore: 20,
    status: dimensionStatus(gpsScore),
    detail: gpsDetail,
  };

  let uploadScore = 20;
  let uploadDetail = 'No partial or failed uploads detected';
  if (items.length > 0 && partialUploadCount > 0) {
    const partialRatio = partialUploadCount / items.length;
    uploadScore = Math.max(
      0,
      Math.min(19, Math.round(20 * Math.max(0, 1 - partialRatio / 0.25)))
    );
    uploadDetail = `${partialUploadCount} partial upload${partialUploadCount === 1 ? '' : 's'} detected`;
  }
  const uploadDim: LibraryHealthDimension = {
    id: 'upload-integrity',
    label: 'Upload Integrity',
    score: uploadScore,
    maxScore: 20,
    status: dimensionStatus(uploadScore),
    detail: uploadDetail,
  };

  const sharedRatio = options?.sharedAudit
    ? Math.max(0, options.sharedAudit.percentOfQuotaInShared / 100)
    : totalConsumingBytes > 0
      ? nonOwnedConsumingBytes / totalConsumingBytes
      : 0;

  let sharedScore = 20;
  let sharedDetail = 'No quota consumed by non-owned or shared media';
  if (sharedRatio > 0) {
    sharedScore = Math.max(
      0,
      Math.min(19, Math.round(20 * Math.max(0, 1 - sharedRatio / 0.5)))
    );
    sharedDetail = `${(sharedRatio * 100).toFixed(1)}% of consuming quota is in shared/non-owned media`;
  }
  const sharedDim: LibraryHealthDimension = {
    id: 'shared-hygiene',
    label: 'Shared & Partner Hygiene',
    score: sharedScore,
    maxScore: 20,
    status: dimensionStatus(sharedScore),
    detail: sharedDetail,
  };

  const dimensions: LibraryHealthDimension[] = [
    quotaDim,
    dupDim,
    gpsDim,
    uploadDim,
    sharedDim,
  ];
  const totalScore = Math.max(
    0,
    Math.min(
      100,
      dimensions.reduce((sum, dim) => sum + dim.score, 0)
    )
  );

  const healthScore: LibraryHealthScore = {
    totalScore,
    grade: scoreToGrade(totalScore),
    dimensions,
  };

  return {
    status,
    totalUsedBytes,
    totalAvailableBytes,
    remainingBytes,
    usedPercent,
    monthlyBurnBytes,
    allTimeMonthlyBytes,
    trendDirection,
    daysUntilFull,
    projectedFillDate,
    monthlySeries,
    recommendations,
    healthScore,
  };
}
