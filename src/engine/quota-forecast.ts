import type {
  LibraryHealthDimension, MediaItem, MonthlyBurnPoint, QuotaForecastReport,
  RecipeImpactRecommendation, SharedQuotaAuditReport, StorageQuota,
} from '../types';
import { compileFilterPredicate } from './filters';
import { normalizeGeoCoordinates } from './geo';
import { SMART_RECIPES } from './recipes';
import { getConsumingBytes, isValidDateMs, pad2 } from './shared';
import { findExactDuplicates } from './similarity';
import { computeQuotaBurnFlatWasm, isWasmAccelActive } from './wasm-accel';

declare const __GPTB_DISABLE_WASM__: boolean | undefined;

const DAYS_PER_MONTH = 30.4375;
const MS_PER_DAY = 86_400_000;
const FIVE_GB = 5_000_000_000;
const TREND_BY_CODE: readonly QuotaForecastReport['trendDirection'][] = ['insufficient-data', 'steady', 'accelerating', 'decelerating'];
const isVideoItem = (item: MediaItem): boolean =>
  typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0 && !item.isLivePhoto;

function findMonthBucketIndex(monthBounds: Float64Array, m: number, tsMs: number): number {
  if (tsMs < monthBounds[0] || tsMs >= monthBounds[m]) return -1;
  let lo = 0, hi = m;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (monthBounds[mid] <= tsMs) lo = mid;
    else hi = mid;
  }
  return lo;
}

export interface QuotaForecastOptions { nowMs?: number; monthsWindow?: number; sharedAudit?: SharedQuotaAuditReport; }

const dimStatus = (score: number): LibraryHealthDimension['status'] => (score >= 15 ? 'good' : score >= 9 ? 'warn' : 'critical');
const makeDim = (id: LibraryHealthDimension['id'], label: string, score: number, detail: string): LibraryHealthDimension =>
  ({ id, label, score, maxScore: 20, status: dimStatus(score), detail });

function quotaRunwayDim(status: QuotaForecastReport['status'], days: number | null, pct: number): LibraryHealthDimension {
  if (status === 'no-data') return makeDim('quota-runway', 'Quota Runway', 12, 'Storage quota data unavailable');
  if (status === 'full') return makeDim('quota-runway', 'Quota Runway', 0, 'Storage quota is full (0 days remaining)');
  const p = pct.toFixed(1);
  if (status === 'healthy') {
    if (days === null) return makeDim('quota-runway', 'Quota Runway', pct >= 90 ? 10 : pct >= 75 ? 15 : 20, `${p}% used with 0 recent monthly burn`);
    return makeDim('quota-runway', 'Quota Runway', days >= 730 && pct < 50 ? 20 : days >= 365 ? 18 : 16, `${days} days runway (${p}% used)`);
  }
  if (status === 'warning') {
    if (days === null) return makeDim('quota-runway', 'Quota Runway', 11, `${p}% quota used`);
    let score = Math.round(9 + Math.min(1, Math.max(0, (days - 90) / 180)) * 5);
    if (pct >= 85) score = Math.min(score, 10);
    return makeDim('quota-runway', 'Quota Runway', score, `${days} days runway (${p}% used)`);
  }
  return days !== null
    ? makeDim('quota-runway', 'Quota Runway', Math.max(1, Math.min(6, Math.round((days / 90) * 6))), `Critical: ${days} days runway (${p}% used)`)
    : makeDim('quota-runway', 'Quota Runway', 3, `Critical: ${p}% quota used`);
}

/** Deterministic storage burn-rate forecasting, 12m UTC series, recipe runway impact & Library Health Score. */
export function forecastStorageQuota(
  items: readonly MediaItem[], quota?: StorageQuota | null, options?: QuotaForecastOptions
): QuotaForecastReport {
  const nowMs = isValidDateMs(options?.nowMs) ? options.nowMs : Date.now();
  const monthsWindow = typeof options?.monthsWindow === 'number' && Number.isFinite(options.monthsWindow)
    ? Math.max(1, Math.min(60, Math.floor(options.monthsWindow))) : 12;

  const nowD = new Date(nowMs);
  const endYear = nowD.getUTCFullYear(), endMonth = nowD.getUTCMonth();
  const startMonthTotal = endYear * 12 + endMonth - (monthsWindow - 1);
  const startYear = Math.floor(startMonthTotal / 12), startMonth = ((startMonthTotal % 12) + 12) % 12;
  const monthBounds = new Float64Array(monthsWindow + 1);
  for (let i = 0; i <= monthsWindow; i++) monthBounds[i] = Date.UTC(startYear, startMonth + i, 1);
  const monthlySeries: MonthlyBurnPoint[] = [];
  for (let i = 0; i < monthsWindow; i++) {
    const d = new Date(monthBounds[i]);
    monthlySeries.push({ month: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`, bytes: 0, itemCount: 0, videoBytes: 0, photoBytes: 0 });
  }

  const evalRecipes = SMART_RECIPES.filter((r) => r.id !== 'near-duplicates' && !r.filter.similarityThreshold?.trim());
  const predEntries = evalRecipes.map((r, idx) => (r.filter.exactDuplicates ? null : { idx, pred: compileFilterPredicate(r.filter) })).filter((e): e is { idx: number; pred: (item: MediaItem) => boolean } => e !== null);
  const recCounts = new Int32Array(evalRecipes.length);
  const recBytes = new Float64Array(evalRecipes.length);

  const posNum = (v: number | undefined, min: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : null);
  const totalAvailableBytes = posNum(quota?.totalAvailable, 1) ?? 0;
  const totalUsedOverride = posNum(quota?.totalUsed, 0) ?? posNum(quota?.usedByGPhotos, 0) ?? -1;

  let totalConsuming = 0, minTs: number | null = null, maxTs: number | null = null;
  let withGps = 0, partialUploads = 0, nonOwnedConsuming = 0;
  let monthlyBurnBytes = 0, trendDirection: QuotaForecastReport['trendDirection'];
  const accumRecipes = (item: MediaItem, bytes: number): void => {
    for (let p = 0; p < predEntries.length; p++) {
      const entry = predEntries[p];
      if (entry.pred(item)) { recCounts[entry.idx]++; recBytes[entry.idx] += bytes; }
    }
  };

  if (!(typeof __GPTB_DISABLE_WASM__ === 'boolean' && __GPTB_DISABLE_WASM__) && isWasmAccelActive()) {
    const nItems = items.length;
    const timestampsMs = new Float64Array(nItems), consumingBytesArr = new Float64Array(nItems), flags = new Uint8Array(nItems);
    for (let i = 0; i < nItems; i++) {
      const item = items[i], bytes = getConsumingBytes(item);
      accumRecipes(item, bytes);
      flags[i] = (isVideoItem(item) ? 1 : 0) | (item.isOwned === false ? 2 : 0) | (item.isPartialUpload === true ? 4 : 0) | (normalizeGeoCoordinates(item.geoLocation?.coordinates) !== null ? 8 : 0);
      consumingBytesArr[i] = bytes;
      timestampsMs[i] = typeof item.timestamp === 'number' ? item.timestamp : Number.NaN;
    }
    const flat = computeQuotaBurnFlatWasm(timestampsMs, consumingBytesArr, flags, monthBounds, totalAvailableBytes, totalUsedOverride)!;
    totalConsuming = flat[0];
    minTs = Number.isNaN(flat[1]) ? null : flat[1];
    maxTs = Number.isNaN(flat[2]) ? null : flat[2];
    withGps = flat[3];
    partialUploads = flat[4];
    nonOwnedConsuming = flat[5];
    monthlyBurnBytes = flat[6];
    trendDirection = TREND_BY_CODE[flat[7] | 0] ?? 'insufficient-data';
    for (let b = 0; b < monthsWindow; b++) {
      const base = 14 + b * 4, pt = monthlySeries[b];
      pt.bytes = flat[base]; pt.itemCount = flat[base + 1]; pt.videoBytes = flat[base + 2]; pt.photoBytes = flat[base + 3];
    }
  } else {
    const windowStartMs = monthBounds[0], windowEndMs = monthBounds[monthsWindow];
    for (let i = 0; i < items.length; i++) {
      const item = items[i], bytes = getConsumingBytes(item);
      accumRecipes(item, bytes);
      if (normalizeGeoCoordinates(item.geoLocation?.coordinates)) withGps++;
      if (item.isPartialUpload === true) partialUploads++;
      if (bytes <= 0) continue;
      totalConsuming += bytes;
      if (item.isOwned === false) nonOwnedConsuming += bytes;
      const ts = item.timestamp;
      if (isValidDateMs(ts)) {
        if (minTs === null || ts < minTs) minTs = ts;
        if (maxTs === null || ts > maxTs) maxTs = ts;
        if (ts >= windowStartMs && ts < windowEndMs) {
          const idx = findMonthBucketIndex(monthBounds, monthsWindow, ts);
          if (idx >= 0) {
            const bucket = monthlySeries[idx];
            bucket.bytes += bytes; bucket.itemCount++;
            if (isVideoItem(item)) bucket.videoBytes += bytes; else bucket.photoBytes += bytes;
          }
        }
      }
    }

    const recent6 = monthlySeries.slice(-6);
    const recent3 = recent6.slice(-3);
    const prior3 = recent6.slice(0, Math.max(0, recent6.length - 3));
    const recent3Sum = recent3.reduce((s, p) => s + p.bytes, 0);
    const prior3Sum = prior3.reduce((s, p) => s + p.bytes, 0);
    const activeRecent = recent6.filter((p) => p.bytes > 0);
    const recent3Avg = recent3.length ? recent3Sum / recent3.length : 0;
    const prior3Avg = prior3.length ? prior3Sum / prior3.length : 0;

    monthlyBurnBytes = activeRecent.length === 0 ? 0
      : recent3Sum > 0 && prior3Sum > 0 ? Math.round(recent3Avg * 0.6 + prior3Avg * 0.4)
        : Math.round(activeRecent.reduce((s, p) => s + p.bytes, 0) / activeRecent.length);

    if (activeRecent.length < 2) trendDirection = 'insufficient-data';
    else if (prior3Avg === 0) trendDirection = recent3Avg > 0 ? 'accelerating' : 'steady';
    else {
      const sRecent = recent3Sum * prior3.length * 100, sPrior = prior3Sum * recent3.length;
      trendDirection = sRecent > sPrior * 115 ? 'accelerating' : sRecent < sPrior * 85 ? 'decelerating' : 'steady';
    }
  }

  const totalUsedBytes = totalUsedOverride >= 0 ? totalUsedOverride : totalConsuming;
  const remainingBytes = Math.max(0, totalAvailableBytes - totalUsedBytes);
  const usedPercent = totalAvailableBytes > 0 ? Math.min(100, Math.max(0, (totalUsedBytes / totalAvailableBytes) * 100)) : 0;
  let status: QuotaForecastReport['status'], daysUntilFull: number | null = null;
  if (totalAvailableBytes <= 0) status = 'no-data';
  else if (remainingBytes <= 0) { status = 'full'; daysUntilFull = 0; }
  else if (monthlyBurnBytes <= 0) status = 'healthy';
  else {
    daysUntilFull = Math.max(1, Math.round((remainingBytes / monthlyBurnBytes) * DAYS_PER_MONTH));
    status = daysUntilFull <= 90 || usedPercent >= 90 ? 'critical' : daysUntilFull <= 270 || usedPercent >= 75 ? 'warning' : 'healthy';
  }

  let allTimeMonthlyBytes = 0;
  if (totalConsuming > 0) {
    if (minTs !== null && maxTs !== null) {
      const a = new Date(minTs), b = new Date(maxTs);
      allTimeMonthlyBytes = Math.round(totalConsuming / Math.max(1, (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth()) + 1));
    } else allTimeMonthlyBytes = totalConsuming;
  }

  const projectedFillDate: string | null =
    status === 'full' ? new Date(nowMs).toISOString().slice(0, 10)
      : daysUntilFull !== null
        ? (isValidDateMs(nowMs + daysUntilFull * MS_PER_DAY) ? new Date(nowMs + daysUntilFull * MS_PER_DAY).toISOString().slice(0, 10) : null)
        : null;

  const mutableItems = items as MediaItem[];
  const dupClusters = findExactDuplicates(mutableItems);
  const exactDupCount = dupClusters.reduce((s, c) => s + c.duplicates.length, 0);
  const exactDupReclaim = dupClusters.reduce((s, c) => s + c.reclaimableBytes, 0);

  const recommendations: RecipeImpactRecommendation[] = evalRecipes
    .map((r, idx) => {
      const matchedCount = r.filter.exactDuplicates ? exactDupCount : recCounts[idx];
      const reclaimableBytes = r.filter.exactDuplicates ? exactDupReclaim : recBytes[idx];
      const extraRunwayMonths = monthlyBurnBytes > 0 && reclaimableBytes > 0 ? Number((reclaimableBytes / monthlyBurnBytes).toFixed(1)) : null;
      const priority: RecipeImpactRecommendation['priority'] =
        reclaimableBytes >= FIVE_GB || (totalUsedBytes > 0 && reclaimableBytes >= totalUsedBytes * 0.1) || (extraRunwayMonths !== null && extraRunwayMonths >= 3)
          ? 'high' : reclaimableBytes > 0 ? 'medium' : 'low';
      return { recipeId: r.id, title: r.title, description: r.description, matchedCount, reclaimableBytes, extraRunwayMonths, priority, suggestedAction: r.suggestedAction };
    })
    .sort((a, b) => (b.reclaimableBytes - a.reclaimableBytes) || (b.matchedCount - a.matchedCount) || a.recipeId.localeCompare(b.recipeId));

  const n = items.length;
  const penalty = (ratio: number, maxRatio: number) => Math.max(0, Math.min(19, Math.round(20 * Math.max(0, 1 - ratio / maxRatio))));
  const sharedRatio = options?.sharedAudit ? Math.max(0, options.sharedAudit.percentOfQuotaInShared / 100) : totalConsuming > 0 ? nonOwnedConsuming / totalConsuming : 0;

  const dimensions: LibraryHealthDimension[] = [
    quotaRunwayDim(status, daysUntilFull, usedPercent),
    n > 0 && exactDupCount > 0
      ? makeDim('duplicate-waste', 'Duplicate Waste', penalty(Math.max(exactDupCount / n, totalConsuming > 0 ? exactDupReclaim / totalConsuming : 0), 0.4), `${exactDupCount} exact duplicate item${exactDupCount === 1 ? '' : 's'} detected`)
      : makeDim('duplicate-waste', 'Duplicate Waste', 20, 'No exact duplicates detected'),
    n > 0
      ? makeDim('metadata-gps', 'GPS & Metadata', Math.max(0, Math.min(20, Math.round((withGps / n) * 20))), `${withGps}/${n} items (${Math.round((withGps / n) * 100)}%) have GPS coordinates`)
      : makeDim('metadata-gps', 'GPS & Metadata', 20, 'No items to audit'),
    n > 0 && partialUploads > 0
      ? makeDim('upload-integrity', 'Upload Integrity', penalty(partialUploads / n, 0.25), `${partialUploads} partial upload${partialUploads === 1 ? '' : 's'} detected`)
      : makeDim('upload-integrity', 'Upload Integrity', 20, 'No partial or failed uploads detected'),
    sharedRatio > 0
      ? makeDim('shared-hygiene', 'Shared & Partner Hygiene', penalty(sharedRatio, 0.5), `${(sharedRatio * 100).toFixed(1)}% of consuming quota is in shared/non-owned media`)
      : makeDim('shared-hygiene', 'Shared & Partner Hygiene', 20, 'No quota consumed by non-owned or shared media'),
  ];

  const totalScore = Math.max(0, Math.min(100, dimensions.reduce((s, d) => s + d.score, 0)));
  const grade = totalScore >= 90 ? 'A' : totalScore >= 80 ? 'B' : totalScore >= 70 ? 'C' : totalScore >= 55 ? 'D' : 'F';

  return {
    status, totalUsedBytes, totalAvailableBytes, remainingBytes, usedPercent,
    monthlyBurnBytes, allTimeMonthlyBytes, trendDirection, daysUntilFull, projectedFillDate,
    monthlySeries, recommendations, healthScore: { totalScore, grade, dimensions },
  };
}
