import type {
  BurstGroup, BurstRoiTriageReport, BurstTriageOptions, MediaItem, StorageRoiBucket, StorageRoiBucketId,
} from '../types';
import { escapeCsvCell, getConsumingBytes, getEffectiveItemBytes, getReclaimableItemBytes, isValidDateMs } from './shared';
import { compareItemQuality } from './similarity';

const FIFTY_MB = 50 * 1024 * 1024;
const TEN_MB = 10 * 1024 * 1024;
const SCREENSHOT_RE = /(screenshot|screen[_\s-]?shot|\.png$)/i;

const camPrefix = (fn?: string): string => fn?.match(/^([A-Za-z]+)[_-]/)?.[1]?.toLowerCase() ?? '';

/** Detects rapid-fire camera bursts and ranks 6 Storage ROI triage buckets + Pareto top-100 impact. */
export function analyzeBurstsAndStorageRoi(items: readonly MediaItem[], options?: BurstTriageOptions): BurstRoiTriageReport {
  const startMs = Date.now();
  const windowMs = Math.max(1, Math.min(60, Math.round(options?.burstWindowSec ?? 5))) * 1000;
  const minBurst = Math.max(2, Math.min(20, Math.round(options?.minBurstSize ?? 3)));
  const sameCam = options?.requireSameCameraPrefix === true;
  const protectFav = options?.excludeFavoritesFromDiscard !== false;

  const photos: MediaItem[] = [];
  const videos4k: MediaItem[] = [], largeOrig: MediaItem[] = [], screenshots: MediaItem[] = [], nonOwned: MediaItem[] = [], partials: MediaItem[] = [];
  let vBytes = 0, oBytes = 0, sBytes = 0, nBytes = 0, pBytes = 0, totalConsumingBytes = 0;

  // Track top-100 consuming items via periodic partial sort (O(n) amortized)
  const top100: number[] = [];
  let minTop100 = 0;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const isVid = typeof it.duration === 'number' && it.duration > 0;
    const isPureVid = isVid && !it.isLivePhoto;
    if (!isVid && isValidDateMs(it.timestamp)) photos.push(it);

    const cons = getConsumingBytes(it);
    if (cons <= 0) continue;
    totalConsumingBytes += cons;

    if (top100.length < 100 || cons > minTop100) {
      top100.push(cons);
      if (top100.length >= 250) {
        top100.sort((a, b) => b - a);
        top100.length = 100;
        minTop100 = top100[99];
      }
    }

    const eff = getEffectiveItemBytes(it);
    if (isPureVid && eff >= FIFTY_MB) { videos4k.push(it); vBytes += cons; }
    else if (!isPureVid && it.isOriginalQuality === true && it.isFavorite !== true && eff >= TEN_MB) { largeOrig.push(it); oBytes += cons; }
    if (!isPureVid && SCREENSHOT_RE.test(it.fileName ?? '')) { screenshots.push(it); sBytes += cons; }
    if (it.isOwned === false) { nonOwned.push(it); nBytes += cons; }
    if (it.isPartialUpload === true) { partials.push(it); pBytes += cons; }
  }

  top100.sort((a, b) => b - a);
  if (top100.length > 100) top100.length = 100;
  let paretoTop100Bytes = 0;
  for (let i = 0; i < top100.length; i++) paretoTop100Bytes += top100[i];

  photos.sort((a, b) => (a.timestamp - b.timestamp) || (a.mediaKey < b.mediaKey ? -1 : a.mediaKey > b.mediaKey ? 1 : 0));

  const burstGroupsRaw: Array<Omit<BurstGroup, 'groupId'>> = [];
  let runStart = 0;
  const flushRun = (start: number, endExclusive: number) => {
    if (endExclusive - start < minBurst) return;
    const slice = photos.slice(start, endExclusive);
    const startTs = slice[0].timestamp, endTs = slice[slice.length - 1].timestamp;
    const sorted = slice.slice().sort(compareItemQuality);
    const discardCandidates = sorted.slice(1).filter((m) => !(protectFav && m.isFavorite === true));
    let reclaimableBytes = 0;
    for (const d of discardCandidates) reclaimableBytes += getReclaimableItemBytes(d);
    burstGroupsRaw.push({
      startTimestamp: startTs,
      endTimestamp: endTs,
      spanSec: Number(((endTs - startTs) / 1000).toFixed(1)),
      keeper: sorted[0],
      discardCandidates,
      all: sorted,
      reclaimableBytes,
    });
  };

  for (let i = 1; i < photos.length; i++) {
    const prev = photos[i - 1], cur = photos[i];
    if (cur.timestamp - prev.timestamp > windowMs || (sameCam && camPrefix(cur.fileName) !== camPrefix(prev.fileName))) {
      flushRun(runStart, i);
      runStart = i;
    }
  }
  flushRun(runStart, photos.length);

  burstGroupsRaw.sort((a, b) => (b.reclaimableBytes - a.reclaimableBytes) || (b.all.length - a.all.length) || (a.startTimestamp - b.startTimestamp));
  const burstGroups: BurstGroup[] = burstGroupsRaw.map((g, idx) => ({ groupId: idx + 1, ...g }));

  const burstSeen = new Set<string>(), burstItems: MediaItem[] = [];
  let totalBurstReclaimBytes = 0;
  for (const g of burstGroups) {
    for (const d of g.discardCandidates) {
      if (burstSeen.has(d.mediaKey)) continue;
      burstSeen.add(d.mediaKey);
      burstItems.push(d);
      totalBurstReclaimBytes += getReclaimableItemBytes(d);
    }
  }

  const mkBucket = (
    id: StorageRoiBucketId, label: string, description: string, list: MediaItem[], reclaimableBytes: number, suggestedAction: StorageRoiBucket['suggestedAction']
  ): StorageRoiBucket => ({
    id, label, description, items: list, itemCount: list.length, reclaimableBytes,
    bytesPerItem: list.length > 0 ? Math.round(reclaimableBytes / list.length) : 0, suggestedAction,
  });

  const roiBuckets = [
    mkBucket('burst-extras', 'Burst Shot Extras', 'Redundant shots inside rapid-fire camera bursts (best frame preserved).', burstItems, totalBurstReclaimBytes, 'toTrash'),
    mkBucket('heavy-videos-4k', 'Heavy Videos (>=50 MB)', 'Consuming video files >= 50 MB delivering highest MB-per-item savings.', videos4k, vBytes, 'toNewAlbum'),
    mkBucket('unfavorited-large-originals', 'Unfavorited Large Originals (>=10 MB)', 'Unstarred Original-quality images >= 10 MB ideal for Storage Saver or cleanup.', largeOrig, oBytes, 'toNewAlbum'),
    mkBucket('screenshots-consuming', 'Consuming Screenshots & PNGs', 'Screenshots and PNGs taking up account quota.', screenshots, sBytes, 'toArchive'),
    mkBucket('non-owned-hogs', 'Non-Owned Saved Media', 'Saved shared-album / partner items silently consuming your quota.', nonOwned, nBytes, 'toNewAlbum'),
    mkBucket('partial-uploads', 'Partial / Interrupted Uploads', 'Incomplete uploads consuming storage without full fidelity.', partials, pBytes, 'toTrash'),
  ].sort((a, b) => (b.bytesPerItem - a.bytesPerItem) || (b.reclaimableBytes - a.reclaimableBytes) || a.id.localeCompare(b.id));

  return {
    totalItems: items.length,
    totalConsumingBytes,
    burstGroups,
    totalBurstDiscardCount: burstItems.length,
    totalBurstReclaimBytes,
    roiBuckets,
    paretoTop100Bytes,
    paretoTop100Percent: totalConsumingBytes > 0 ? Number(((paretoTop100Bytes / totalConsumingBytes) * 100).toFixed(1)) : 0,
    elapsedMs: Math.max(0, Date.now() - startMs),
  };
}

export function buildBurstRoiCsv(report: BurstRoiTriageReport): string {
  const safe = (v: unknown) => escapeCsvCell(v, true);
  const lines = ['recordType,idOrGroup,label,itemCount,reclaimableBytes,bytesPerItem,suggestedAction'];
  for (const b of report.roiBuckets) {
    lines.push(['roi-bucket', b.id, b.label, b.itemCount, b.reclaimableBytes, b.bytesPerItem, b.suggestedAction].map(safe).join(','));
  }
  for (const g of report.burstGroups) {
    lines.push(['burst-group', `burst-${g.groupId}`, `${g.keeper.fileName ?? g.keeper.mediaKey} (+${g.discardCandidates.length})`, g.all.length, g.reclaimableBytes, g.discardCandidates.length > 0 ? Math.round(g.reclaimableBytes / g.discardCandidates.length) : 0, 'toTrash'].map(safe).join(','));
  }
  return lines.join('\r\n');
}
