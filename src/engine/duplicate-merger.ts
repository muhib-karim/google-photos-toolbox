import type { PhotosApiClient } from '../api/client';
import type { LibraryIndexStore } from '../storage/idb-index';
import type {
  DuplicateClusterMergePlan, DuplicateMergeClusterOutcome, DuplicateMergeOptions,
  DuplicateMergePlan, DuplicateMergeResult, DuplicateMergeStrategy,
  GeoLocation, LogLevel, MediaItem, ProgressEvent, SimilarityCluster,
} from '../types';
import { normalizeGeoCoordinates } from './geo';
import { chunkArray, errorMessage, getReclaimableItemBytes, isValidDateMs, normalizeTimezoneSeconds } from './shared';

const MIN_EARLIEST_DATE_DELTA_MS = 60_000;
const TRASH_BATCH_SIZE = 500;

export interface DuplicateMergeDeps {
  api: PhotosApiClient; store?: LibraryIndexStore; isStopped?: () => boolean;
  onProgress?: (ev: ProgressEvent) => void; onLog?: (lvl: LogLevel, msg: string) => void;
}

const getDesc = (i: MediaItem): string => (typeof i.descriptionFull === 'string' ? i.descriptionFull.trim() : typeof i.descriptionShort === 'string' ? i.descriptionShort.trim() : '');

function buildInvertedAlbumMembership(membership?: ReadonlyMap<string, ReadonlySet<string>>): { albumKeys: string[]; itemKeyToAlbumIndices: Map<string, number[]> } | null {
  if (!membership?.size) return null;
  const albumKeys: string[] = [], itemKeyToAlbumIndices = new Map<string, number[]>();
  for (const [albumKey, members] of membership) {
    if (!members?.size) continue;
    const albumIdx = albumKeys.push(albumKey) - 1;
    for (const mk of members) {
      let list = itemKeyToAlbumIndices.get(mk);
      if (!list) itemKeyToAlbumIndices.set(mk, (list = []));
      list.push(albumIdx);
    }
  }
  return albumKeys.length > 0 ? { albumKeys, itemKeyToAlbumIndices } : null;
}

function planMergedDescription(winner: MediaItem, losers: readonly MediaItem[], strategy: DuplicateMergeStrategy): string | undefined {
  const wDesc = getDesc(winner);
  if (strategy === 'fill-missing') {
    if (wDesc) return undefined;
    let best = '';
    for (const l of losers) { const c = getDesc(l); if (c.length > best.length) best = c; }
    return best || undefined;
  }
  const parts: string[] = [], lower: string[] = [];
  if (wDesc) { parts.push(wDesc); lower.push(wDesc.toLowerCase()); }
  for (const l of losers) {
    const c = getDesc(l);
    if (!c) continue;
    const lc = c.toLowerCase();
    if (!lower.some((e) => e.includes(lc))) { parts.push(c); lower.push(lc); }
  }
  const joined = parts.join('\n');
  return parts.length > 0 && joined !== wDesc ? joined : undefined;
}

/** Pure, deterministic dry-run planner for non-lossy duplicate merges with metadata union. */
export function planDuplicateMerge(clusters: readonly SimilarityCluster[], options?: DuplicateMergeOptions): DuplicateMergePlan {
  const strategy: DuplicateMergeStrategy = options?.mergeStrategy ?? 'fill-missing';
  const allowFav = options?.promoteFavorite !== false;
  const allowAlbums = options?.unionAlbums !== false;
  const allowDate = options?.inheritEarliestDate === true;
  const membership = options?.albumMembership;

  const titleByKey = new Map<string, string>(), sharedByKey = new Map<string, boolean>();
  for (const a of options?.albums ?? []) {
    if (a.mediaKey) { titleByKey.set(a.mediaKey, a.title?.trim() || a.mediaKey); sharedByKey.set(a.mediaKey, a.isShared === true); }
  }
  const hasCatalog = sharedByKey.size > 0;

  const invertedAlbums = allowAlbums ? buildInvertedAlbumMembership(membership) : null;
  const albumCount = invertedAlbums ? invertedAlbums.albumKeys.length : 0;
  const winnerAlbumStamp = albumCount > 0 ? new Int32Array(albumCount) : null;
  const loserAlbumStamp = albumCount > 0 ? new Int32Array(albumCount) : null;

  const planned: DuplicateClusterMergePlan[] = [];
  let totalLosers = 0, totalReclaim = 0, descriptionsToMerge = 0, favoritesToPromote = 0, albumLinksToAdd = 0, geoNotesCount = 0, datesToInherit = 0;

  for (let cIdx = 0; cIdx < clusters.length; cIdx++) {
    const cluster = clusters[cIdx];
    const winner = cluster?.best, losers = cluster?.duplicates;
    if (!winner || !Array.isArray(losers) || losers.length === 0) continue;

    const notes: string[] = [];
    const computedReclaim = losers.reduce((sum, l) => sum + getReclaimableItemBytes(l), 0);
    const reclaimableBytes = computedReclaim > 0 ? computedReclaim : Number.isFinite(cluster.reclaimableBytes) && cluster.reclaimableBytes > 0 ? cluster.reclaimableBytes : 0;

    const plannedDescription = planMergedDescription(winner, losers, strategy);
    if (plannedDescription !== undefined) {
      descriptionsToMerge++;
      notes.push(strategy === 'concat-unique' ? 'Union unique duplicate caption(s) onto winner' : 'Fill empty winner caption from longest duplicate description');
    }

    const promoteFavorite = allowFav && winner.isFavorite !== true && losers.some((l) => l.isFavorite === true);
    if (promoteFavorite) { favoritesToPromote++; notes.push('Promote winner to Favorite (inherited from duplicate)'); }

    const missingAlbumKeys: string[] = [], missingAlbumTitles: string[] = [], missingAlbumIsShared: boolean[] = [];
    if (invertedAlbums && winnerAlbumStamp && loserAlbumStamp) {
      const stamp = cIdx + 1, { albumKeys, itemKeyToAlbumIndices } = invertedAlbums;
      const foundIndices: number[] = [];
      const markKey = (key: string | undefined, collect?: number[]): void => {
        const idxs = key ? itemKeyToAlbumIndices.get(key) : undefined;
        if (!idxs) return;
        for (let k = 0; k < idxs.length; k++) {
          const aIdx = idxs[k];
          if (!collect) winnerAlbumStamp[aIdx] = stamp;
          else if (winnerAlbumStamp[aIdx] !== stamp && loserAlbumStamp[aIdx] !== stamp) { loserAlbumStamp[aIdx] = stamp; collect.push(aIdx); }
        }
      };
      markKey(winner.mediaKey); markKey(winner.dedupKey);
      for (let j = 0; j < losers.length; j++) { markKey(losers[j].mediaKey, foundIndices); markKey(losers[j].dedupKey, foundIndices); }
      if (foundIndices.length > 1) foundIndices.sort((a, b) => a - b);
      for (let f = 0; f < foundIndices.length; f++) {
        const ak = albumKeys[foundIndices[f]];
        missingAlbumKeys.push(ak);
        missingAlbumTitles.push(titleByKey.get(ak) ?? ak);
        if (hasCatalog) missingAlbumIsShared.push(sharedByKey.get(ak) === true);
      }
      if (missingAlbumKeys.length > 0) {
        albumLinksToAdd += missingAlbumKeys.length;
        notes.push(`Link winner into ${missingAlbumKeys.length} album${missingAlbumKeys.length === 1 ? '' : 's'} held by duplicates`);
      }
    }

    let inheritedGeo: GeoLocation | undefined;
    if (!normalizeGeoCoordinates(winner.geoLocation?.coordinates)) {
      const donor = losers.find((l) => normalizeGeoCoordinates(l.geoLocation?.coordinates) !== null);
      if (donor?.geoLocation) {
        const norm = normalizeGeoCoordinates(donor.geoLocation.coordinates);
        inheritedGeo = { ...donor.geoLocation, coordinates: norm ? [...norm] : undefined };
        geoNotesCount++;
        notes.push('GPS coordinates preserved in Migration Bridge export (Google Photos setItemGeoData requires a Google Maps Place ID and cannot write raw lat/lng directly).');
      }
    }

    let inheritedTimestampMs: number | undefined, inheritedTimezoneOffsetSec: number | undefined;
    if (allowDate) {
      let earliest: MediaItem | undefined;
      for (const l of losers) if (isValidDateMs(l.timestamp) && (!earliest || l.timestamp < earliest.timestamp)) earliest = l;
      if (earliest && isValidDateMs(earliest.timestamp) && (!isValidDateMs(winner.timestamp) || winner.timestamp - earliest.timestamp >= MIN_EARLIEST_DATE_DELTA_MS)) {
        inheritedTimestampMs = earliest.timestamp;
        inheritedTimezoneOffsetSec = normalizeTimezoneSeconds(earliest.timezoneOffset ?? winner.timezoneOffset);
        datesToInherit++;
        notes.push(`Inherit earlier capture timestamp (${new Date(earliest.timestamp).toISOString()}) from duplicate`);
      }
    }

    totalLosers += losers.length;
    totalReclaim += reclaimableBytes;
    planned.push({
      clusterId: cluster.clusterId, winner, losers: [...losers], reclaimableBytes, promoteFavorite,
      missingAlbumKeys, missingAlbumTitles, notes,
      ...(plannedDescription !== undefined ? { plannedDescription } : {}),
      ...(hasCatalog ? { missingAlbumIsShared } : {}),
      ...(inheritedGeo ? { inheritedGeo } : {}),
      ...(inheritedTimestampMs !== undefined ? { inheritedTimestampMs, inheritedTimezoneOffsetSec } : {}),
    });
  }

  return { clusters: planned, totalClusters: planned.length, totalLosers, reclaimableBytes: totalReclaim, descriptionsToMerge, favoritesToPromote, albumLinksToAdd, geoNotesCount, datesToInherit };
}

/** Executes a DuplicateMergePlan strictly winner-first: losers are NEVER trashed if any metadata upgrade fails or shares a kept winner dedupKey. */
export async function executeDuplicateMerge(
  plan: DuplicateMergePlan, deps: DuplicateMergeDeps, options?: DuplicateMergeOptions
): Promise<DuplicateMergeResult> {
  const startMs = Date.now();
  const canary = options?.canaryOnly === true, trashLosers = options?.trashLosers === true;
  const targets = canary ? plan.clusters.slice(0, 1) : plan.clusters;
  const sharedByKey = new Map((options?.albums ?? []).filter((a) => a.mediaKey).map((a) => [a.mediaKey, a.isShared === true]));
  const winnerDedupKeys = new Set(plan.clusters.map((c) => c?.winner?.dedupKey).filter((k): k is string => Boolean(k)));
  const isStopped = (): boolean => deps.isStopped?.() === true;

  let processedClusters = 0, metadataUpgradedWinners = 0, albumLinksAdded = 0, favoritesPromoted = 0;
  let descriptionsUpdated = 0, datesInherited = 0, trashedLosers = 0, failedClusters = 0, stopped = false;
  const outcomes: DuplicateMergeClusterOutcome[] = [];
  const upgradedWinners: MediaItem[] = [];
  const trashCandidates: Array<{ loser: MediaItem; outcome: DuplicateMergeClusterOutcome }> = [];

  for (const cluster of targets) {
    if (isStopped()) { stopped = true; break; }
    processedClusters++;
    const outcome: DuplicateMergeClusterOutcome = { clusterId: cluster.clusterId, winnerKey: cluster.winner.mediaKey, metadataOk: true, metadataErrors: [], trashedLoserKeys: [], sparedLoserKeys: [] };
    const updatedWinner: MediaItem = { ...cluster.winner };
    let upgraded = false;

    const runStep = async (stopLabel: string, errPrefix: string, fn: () => Promise<void>): Promise<void> => {
      if (stopped) return;
      if (isStopped()) { stopped = true; outcome.metadataOk = false; outcome.metadataErrors.push(`Stopped before ${stopLabel}`); return; }
      try { await fn(); } catch (err) { outcome.metadataOk = false; outcome.metadataErrors.push(`${errPrefix}: ${errorMessage(err)}`); }
    };

    if (cluster.plannedDescription !== undefined) {
      await runStep('description update', 'Description update failed', async () => {
        if (typeof deps.api.setItemsDescriptionBatch === 'function') {
          const res = await deps.api.setItemsDescriptionBatch([{ dedupKey: cluster.winner.dedupKey, description: cluster.plannedDescription! }]);
          if (!res?.[0]?.ok) throw new Error(res?.[0]?.error ? errorMessage(res[0].error) : 'Description batch update returned ok !== true');
        } else {
          await deps.api.setItemDescription(cluster.winner.dedupKey, cluster.plannedDescription!);
        }
        descriptionsUpdated++; upgraded = true; updatedWinner.descriptionFull = cluster.plannedDescription;
      });
    }
    if (cluster.promoteFavorite) {
      await runStep('favorite promotion', 'Favorite promotion failed', async () => {
        await deps.api.setFavorite([cluster.winner.dedupKey], true);
        favoritesPromoted++; upgraded = true; updatedWinner.isFavorite = true;
      });
    }
    for (let a = 0; a < cluster.missingAlbumKeys.length && !stopped; a++) {
      const ak = cluster.missingAlbumKeys[a];
      const isShared = cluster.missingAlbumIsShared?.[a] ?? (sharedByKey.get(ak) === true);
      await runStep('album link union', `Album "${ak}" link failed`, async () => {
        if (isShared) await deps.api.addItemsToSharedAlbum([cluster.winner.mediaKey], ak);
        else await deps.api.addItemsToAlbum([cluster.winner.mediaKey], ak);
        albumLinksAdded++; upgraded = true;
      });
    }
    if (isValidDateMs(cluster.inheritedTimestampMs)) {
      await runStep('date inheritance', 'Date inheritance failed', async () => {
        const tzSec = normalizeTimezoneSeconds(cluster.inheritedTimezoneOffsetSec);
        await deps.api.setItemsTimestamp([{ dedupKey: cluster.winner.dedupKey, timestampSec: Math.round(cluster.inheritedTimestampMs! / 1000), timezoneSec: tzSec }]);
        datesInherited++; upgraded = true; updatedWinner.timestamp = cluster.inheritedTimestampMs!; updatedWinner.timezoneOffset = tzSec * 1000;
      });
    }

    if (upgraded) upgradedWinners.push(updatedWinner);

    if (outcome.metadataOk) {
      if (upgraded) metadataUpgradedWinners++;
      if (trashLosers && !stopped && !isStopped()) {
        for (const loser of cluster.losers) {
          if (loser.dedupKey && winnerDedupKeys.has(loser.dedupKey)) {
            outcome.sparedLoserKeys.push(loser.mediaKey);
            deps.onLog?.('info', `Cluster #${cluster.clusterId}: spared duplicate ${loser.mediaKey} sharing dedupKey "${loser.dedupKey}" to protect kept winner asset.`);
          } else {
            trashCandidates.push({ loser, outcome });
          }
        }
      } else {
        if (isStopped()) stopped = true;
        outcome.sparedLoserKeys.push(...cluster.losers.map((l) => l.mediaKey));
      }
    } else {
      failedClusters++;
      outcome.sparedLoserKeys.push(...cluster.losers.map((l) => l.mediaKey));
      deps.onLog?.('warn', `Cluster #${cluster.clusterId} (${cluster.winner.mediaKey}): spared ${cluster.losers.length} duplicate(s) due to metadata error(s): ${outcome.metadataErrors.join('; ')}`);
    }

    outcomes.push(outcome);
    deps.onProgress?.({ phase: 'action', current: processedClusters, total: targets.length, message: `Processed duplicate cluster ${processedClusters}/${targets.length}`, elapsedMs: Math.max(0, Date.now() - startMs) });
    if (stopped) break;
  }

  const trashedMediaKeys: string[] = [];
  if (trashLosers && trashCandidates.length > 0) {
    for (const chunk of chunkArray(trashCandidates, TRASH_BATCH_SIZE)) {
      if (stopped || isStopped()) {
        stopped = true;
        for (const e of chunk) e.outcome.sparedLoserKeys.push(e.loser.mediaKey);
        continue;
      }
      const valid: typeof chunk = [], dedupKeys = new Set<string>();
      for (const e of chunk) {
        if (e.loser.dedupKey) { valid.push(e); dedupKeys.add(e.loser.dedupKey); }
        else e.outcome.sparedLoserKeys.push(e.loser.mediaKey);
      }
      if (dedupKeys.size === 0) continue;
      try {
        await deps.api.moveItemsToTrash(Array.from(dedupKeys));
        for (const e of valid) { e.outcome.trashedLoserKeys.push(e.loser.mediaKey); trashedMediaKeys.push(e.loser.mediaKey); trashedLosers++; }
      } catch (err) {
        deps.onLog?.('error', `Failed to trash duplicate chunk (${valid.length} item(s)): ${errorMessage(err)}`);
        for (const e of valid) e.outcome.sparedLoserKeys.push(e.loser.mediaKey);
      }
    }
  }

  if (deps.store) {
    if (upgradedWinners.length > 0) await deps.store.putMediaBatch(upgradedWinners);
    if (trashedMediaKeys.length > 0) await deps.store.deleteMediaKeys(trashedMediaKeys);
  }

  const sparedLosers = outcomes.reduce((sum, o) => sum + o.sparedLoserKeys.length, 0);
  const elapsedMs = Math.max(0, Date.now() - startMs);
  deps.onLog?.(failedClusters > 0 || stopped ? 'warn' : 'success', `Duplicate merge ${stopped ? 'stopped' : 'complete'}: ${processedClusters}/${targets.length} clusters, ${metadataUpgradedWinners} winners upgraded, ${trashedLosers} trashed, ${sparedLosers} spared.`);
  return { plannedClusters: plan.clusters.length, processedClusters, metadataUpgradedWinners, albumLinksAdded, favoritesPromoted, descriptionsUpdated, datesInherited, trashedLosers, sparedLosers, failedClusters, stopped, canary, elapsedMs, outcomes };
}
