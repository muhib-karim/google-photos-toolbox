import type { PhotosApiClient } from '../api/client';
import type { LibraryIndexStore } from '../storage/idb-index';
import type {
  DuplicateClusterMergePlan,
  DuplicateMergeClusterOutcome,
  DuplicateMergeOptions,
  DuplicateMergePlan,
  DuplicateMergeResult,
  DuplicateMergeStrategy,
  GeoLocation,
  LogLevel,
  MediaItem,
  ProgressEvent,
  SimilarityCluster,
} from '../types';
import { errorMessage } from './executor';
import { normalizeGeoCoordinates } from './geo';

const MIN_EARLIEST_DATE_DELTA_MS = 60_000;
const TRASH_BATCH_SIZE = 500;
const MAX_VALID_DATE_MS = 8.64e15;

function isValidDateMs(ms: unknown): ms is number {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 && ms <= MAX_VALID_DATE_MS;
}

export interface DuplicateMergeDeps {
  api: PhotosApiClient;
  store?: LibraryIndexStore;
  isStopped?: () => boolean;
  onProgress?: (ev: ProgressEvent) => void;
  onLog?: (lvl: LogLevel, msg: string) => void;
}

function getItemDescription(item: MediaItem): string {
  if (typeof item.descriptionFull === 'string') {
    return item.descriptionFull.trim();
  }
  if (typeof item.descriptionShort === 'string') {
    return item.descriptionShort.trim();
  }
  return '';
}

function hasValidGeoCoordinates(geo: GeoLocation | undefined): geo is GeoLocation {
  return normalizeGeoCoordinates(geo?.coordinates) !== null;
}

function getReclaimableItemBytes(item: MediaItem): number {
  if (item.takesUpSpace === false) return 0;
  if (
    typeof item.spaceTaken === 'number' &&
    Number.isFinite(item.spaceTaken) &&
    item.spaceTaken > 0
  ) {
    return item.spaceTaken;
  }
  if (typeof item.size === 'number' && Number.isFinite(item.size) && item.size > 0) {
    return item.size;
  }
  return 0;
}

function normalizeTimezoneSeconds(rawOffset: number | undefined): number {
  if (typeof rawOffset !== 'number' || !Number.isFinite(rawOffset)) return 0;
  const sec =
    Math.abs(rawOffset) > 86_400 ? Math.round(rawOffset / 1000) : Math.round(rawOffset);
  const clamped = Math.max(-86_400, Math.min(86_400, sec));
  return clamped === 0 ? 0 : clamped;
}

interface InvertedAlbumMembership {
  albumKeys: string[];
  itemKeyToAlbumIndices: Map<string, number[]>;
}

function buildInvertedAlbumMembership(
  albumMembership: ReadonlyMap<string, ReadonlySet<string>> | undefined
): InvertedAlbumMembership | null {
  if (!albumMembership || albumMembership.size === 0) return null;

  const albumKeys: string[] = [];
  const itemKeyToAlbumIndices = new Map<string, number[]>();

  for (const [albumKey, members] of albumMembership.entries()) {
    if (!members || members.size === 0) continue;
    const albumIdx = albumKeys.length;
    albumKeys.push(albumKey);
    for (const memberKey of members) {
      let list = itemKeyToAlbumIndices.get(memberKey);
      if (!list) {
        list = [];
        itemKeyToAlbumIndices.set(memberKey, list);
      }
      list.push(albumIdx);
    }
  }

  return albumKeys.length > 0 ? { albumKeys, itemKeyToAlbumIndices } : null;
}

function planMergedDescription(
  winner: MediaItem,
  losers: readonly MediaItem[],
  strategy: DuplicateMergeStrategy
): string | undefined {
  const winnerDesc = getItemDescription(winner);

  if (strategy === 'fill-missing') {
    if (winnerDesc.length > 0) return undefined;
    let longest = '';
    for (let i = 0; i < losers.length; i++) {
      const candidate = getItemDescription(losers[i]);
      if (candidate.length > longest.length) {
        longest = candidate;
      }
    }
    return longest.length > 0 ? longest : undefined;
  }

  // 'concat-unique': union winner description + unique non-substring loser descriptions
  const parts: string[] = [];
  const partsLower: string[] = [];

  if (winnerDesc.length > 0) {
    parts.push(winnerDesc);
    partsLower.push(winnerDesc.toLowerCase());
  }

  for (let i = 0; i < losers.length; i++) {
    const candidate = getItemDescription(losers[i]);
    if (candidate.length === 0) continue;
    const lower = candidate.toLowerCase();
    const alreadyCovered = partsLower.some((existing) => existing.includes(lower));
    if (!alreadyCovered) {
      parts.push(candidate);
      partsLower.push(lower);
    }
  }

  if (parts.length === 0) return undefined;
  const joined = parts.join('\n');
  return joined !== winnerDesc ? joined : undefined;
}

/**
 * Pure, deterministic dry-run planner for non-lossy duplicate merges with
 * metadata union (description, favorite, album membership, GPS note, earliest date).
 */
export function planDuplicateMerge(
  clusters: readonly SimilarityCluster[],
  options?: DuplicateMergeOptions
): DuplicateMergePlan {
  const strategy: DuplicateMergeStrategy = options?.mergeStrategy ?? 'fill-missing';
  const allowPromoteFavorite = options?.promoteFavorite !== false;
  const allowUnionAlbums = options?.unionAlbums !== false;
  const allowInheritEarliestDate = options?.inheritEarliestDate === true;
  const albumMembership = options?.albumMembership;

  const albumTitleByKey = new Map<string, string>();
  const albumSharedByKey = new Map<string, boolean>();
  if (options?.albums) {
    for (const album of options.albums) {
      if (album.mediaKey) {
        albumTitleByKey.set(album.mediaKey, album.title?.trim() || album.mediaKey);
        albumSharedByKey.set(album.mediaKey, album.isShared === true);
      }
    }
  }

  // Build inverted index ONCE to avoid O(clusters * albums * losers) nested scans.
  const invertedAlbums = allowUnionAlbums ? buildInvertedAlbumMembership(albumMembership) : null;
  const albumCount = invertedAlbums ? invertedAlbums.albumKeys.length : 0;
  const winnerAlbumStamp = albumCount > 0 ? new Int32Array(albumCount) : null;
  const loserAlbumStamp = albumCount > 0 ? new Int32Array(albumCount) : null;

  const plannedClusters: DuplicateClusterMergePlan[] = [];
  let totalLosers = 0;
  let totalReclaimableBytes = 0;
  let descriptionsToMerge = 0;
  let favoritesToPromote = 0;
  let albumLinksToAdd = 0;
  let geoNotesCount = 0;
  let datesToInherit = 0;

  for (let i = 0; i < clusters.length; i++) {
    const cluster = clusters[i];
    const winner = cluster?.best;
    const losers = cluster?.duplicates;
    if (!winner || !Array.isArray(losers) || losers.length === 0) {
      continue;
    }

    const notes: string[] = [];

    let computedReclaimable = 0;
    for (let j = 0; j < losers.length; j++) {
      computedReclaimable += getReclaimableItemBytes(losers[j]);
    }
    const reclaimableBytes =
      computedReclaimable > 0
        ? computedReclaimable
        : Number.isFinite(cluster.reclaimableBytes) && cluster.reclaimableBytes > 0
          ? cluster.reclaimableBytes
          : 0;

    // 1. Description Union
    const plannedDescription = planMergedDescription(winner, losers, strategy);
    if (plannedDescription !== undefined) {
      descriptionsToMerge++;
      notes.push(
        strategy === 'concat-unique'
          ? 'Union unique duplicate caption(s) onto winner'
          : 'Fill empty winner caption from longest duplicate description'
      );
    }

    // 2. Favorite Promotion
    const promoteFavorite =
      allowPromoteFavorite &&
      winner.isFavorite !== true &&
      losers.some((loser) => loser.isFavorite === true);
    if (promoteFavorite) {
      favoritesToPromote++;
      notes.push('Promote winner to Favorite (inherited from duplicate)');
    }

    // 3. Album Membership Union (O(avg_albums_per_item) via prebuilt inverted index)
    const missingAlbumKeys: string[] = [];
    const missingAlbumTitles: string[] = [];
    const missingAlbumIsShared: boolean[] = [];
    const hasAlbumCatalog = albumSharedByKey.size > 0;
    if (invertedAlbums && winnerAlbumStamp && loserAlbumStamp) {
      const stamp = i + 1;
      const { albumKeys, itemKeyToAlbumIndices } = invertedAlbums;

      if (winner.mediaKey) {
        const wIndices = itemKeyToAlbumIndices.get(winner.mediaKey);
        if (wIndices) {
          for (let k = 0; k < wIndices.length; k++) winnerAlbumStamp[wIndices[k]] = stamp;
        }
      }
      if (winner.dedupKey) {
        const wIndices = itemKeyToAlbumIndices.get(winner.dedupKey);
        if (wIndices) {
          for (let k = 0; k < wIndices.length; k++) winnerAlbumStamp[wIndices[k]] = stamp;
        }
      }

      const foundIndices: number[] = [];
      for (let j = 0; j < losers.length; j++) {
        const loser = losers[j];
        if (loser.mediaKey) {
          const lIndices = itemKeyToAlbumIndices.get(loser.mediaKey);
          if (lIndices) {
            for (let k = 0; k < lIndices.length; k++) {
              const aIdx = lIndices[k];
              if (winnerAlbumStamp[aIdx] !== stamp && loserAlbumStamp[aIdx] !== stamp) {
                loserAlbumStamp[aIdx] = stamp;
                foundIndices.push(aIdx);
              }
            }
          }
        }
        if (loser.dedupKey) {
          const lIndices = itemKeyToAlbumIndices.get(loser.dedupKey);
          if (lIndices) {
            for (let k = 0; k < lIndices.length; k++) {
              const aIdx = lIndices[k];
              if (winnerAlbumStamp[aIdx] !== stamp && loserAlbumStamp[aIdx] !== stamp) {
                loserAlbumStamp[aIdx] = stamp;
                foundIndices.push(aIdx);
              }
            }
          }
        }
      }

      if (foundIndices.length > 1) {
        foundIndices.sort((a, b) => a - b);
      }
      for (let k = 0; k < foundIndices.length; k++) {
        const albumKey = albumKeys[foundIndices[k]];
        missingAlbumKeys.push(albumKey);
        missingAlbumTitles.push(albumTitleByKey.get(albumKey) ?? albumKey);
        if (hasAlbumCatalog) {
          missingAlbumIsShared.push(albumSharedByKey.get(albumKey) === true);
        }
      }
      if (missingAlbumKeys.length > 0) {
        albumLinksToAdd += missingAlbumKeys.length;
        notes.push(
          `Link winner into ${missingAlbumKeys.length} album${missingAlbumKeys.length === 1 ? '' : 's'} held by duplicates`
        );
      }
    }

    // 4. GPS Inheritance Note
    let inheritedGeo: GeoLocation | undefined;
    if (!hasValidGeoCoordinates(winner.geoLocation)) {
      const geoDonor = losers.find((loser) => hasValidGeoCoordinates(loser.geoLocation));
      if (geoDonor?.geoLocation) {
        const normalizedCoords = normalizeGeoCoordinates(geoDonor.geoLocation.coordinates);
        inheritedGeo = {
          ...geoDonor.geoLocation,
          coordinates: normalizedCoords ? [...normalizedCoords] : undefined,
        };
        geoNotesCount++;
        notes.push(
          'GPS coordinates preserved in Migration Bridge export (Google Photos setItemGeoData requires a Google Maps Place ID and cannot write raw lat/lng directly).'
        );
      }
    }

    // 5. Optional Earliest Date Inheritance
    let inheritedTimestampMs: number | undefined;
    let inheritedTimezoneOffsetSec: number | undefined;
    if (allowInheritEarliestDate) {
      let earliestLoser: MediaItem | undefined;
      for (let j = 0; j < losers.length; j++) {
        const loser = losers[j];
        if (isValidDateMs(loser.timestamp)) {
          if (!earliestLoser || loser.timestamp < earliestLoser.timestamp) {
            earliestLoser = loser;
          }
        }
      }

      if (earliestLoser && isValidDateMs(earliestLoser.timestamp)) {
        const winnerHasValidTs = isValidDateMs(winner.timestamp);
        const isStrictlyEarlierByThreshold =
          !winnerHasValidTs ||
          winner.timestamp - earliestLoser.timestamp >= MIN_EARLIEST_DATE_DELTA_MS;

        if (isStrictlyEarlierByThreshold) {
          inheritedTimestampMs = earliestLoser.timestamp;
          inheritedTimezoneOffsetSec = normalizeTimezoneSeconds(
            earliestLoser.timezoneOffset ?? winner.timezoneOffset
          );
          datesToInherit++;
          notes.push(
            `Inherit earlier capture timestamp (${new Date(earliestLoser.timestamp).toISOString()}) from duplicate`
          );
        }
      }
    }

    totalLosers += losers.length;
    totalReclaimableBytes += reclaimableBytes;

    plannedClusters.push({
      clusterId: cluster.clusterId,
      winner,
      losers: [...losers],
      reclaimableBytes,
      ...(plannedDescription !== undefined ? { plannedDescription } : {}),
      promoteFavorite,
      missingAlbumKeys,
      missingAlbumTitles,
      ...(hasAlbumCatalog ? { missingAlbumIsShared } : {}),
      ...(inheritedGeo !== undefined ? { inheritedGeo } : {}),
      ...(inheritedTimestampMs !== undefined ? { inheritedTimestampMs } : {}),
      ...(inheritedTimezoneOffsetSec !== undefined ? { inheritedTimezoneOffsetSec } : {}),
      notes,
    });
  }

  return {
    clusters: plannedClusters,
    totalClusters: plannedClusters.length,
    totalLosers,
    reclaimableBytes: totalReclaimableBytes,
    descriptionsToMerge,
    favoritesToPromote,
    albumLinksToAdd,
    geoNotesCount,
    datesToInherit,
  };
}

/**
 * Executes a {@link DuplicateMergePlan} with a strict non-lossy safety invariant:
 * winner metadata upgrades run FIRST per cluster, and if ANY metadata upgrade fails
 * for a cluster, ALL losers in that cluster are spared and NEVER moved to Trash.
 */
export async function executeDuplicateMerge(
  plan: DuplicateMergePlan,
  deps: DuplicateMergeDeps,
  options?: DuplicateMergeOptions
): Promise<DuplicateMergeResult> {
  const startMs = Date.now();
  const canary = options?.canaryOnly === true;
  const trashLosers = options?.trashLosers === true;
  const targetClusters = canary ? plan.clusters.slice(0, 1) : plan.clusters;

  const albumSharedByKey = new Map<string, boolean>();
  if (options?.albums) {
    for (const album of options.albums) {
      if (album.mediaKey) {
        albumSharedByKey.set(album.mediaKey, album.isShared === true);
      }
    }
  }

  // Collect all kept winner dedupKeys across ALL clusters so trashing a loser
  // can NEVER indirectly trash a kept winner asset sharing the same dedupKey.
  const winnerDedupKeys = new Set<string>();
  for (let i = 0; i < plan.clusters.length; i++) {
    const dk = plan.clusters[i]?.winner?.dedupKey;
    if (typeof dk === 'string' && dk.length > 0) {
      winnerDedupKeys.add(dk);
    }
  }

  let processedClusters = 0;
  let metadataUpgradedWinners = 0;
  let albumLinksAdded = 0;
  let favoritesPromoted = 0;
  let descriptionsUpdated = 0;
  let datesInherited = 0;
  let trashedLosers = 0;
  let failedClusters = 0;
  let stopped = false;

  const outcomes: DuplicateMergeClusterOutcome[] = [];
  const upgradedWinnerItems: MediaItem[] = [];
  const trashCandidates: Array<{ loser: MediaItem; outcome: DuplicateMergeClusterOutcome }> = [];

  const isStopped = (): boolean => deps.isStopped?.() === true;

  for (let i = 0; i < targetClusters.length; i++) {
    if (isStopped()) {
      stopped = true;
      break;
    }

    const cluster = targetClusters[i];
    processedClusters++;

    const outcome: DuplicateMergeClusterOutcome = {
      clusterId: cluster.clusterId,
      winnerKey: cluster.winner.mediaKey,
      metadataOk: true,
      metadataErrors: [],
      trashedLoserKeys: [],
      sparedLoserKeys: [],
    };

    const updatedWinner: MediaItem = { ...cluster.winner };
    let appliedAnyMetadata = false;

    // Step 1: Description upgrade
    if (cluster.plannedDescription !== undefined) {
      if (isStopped()) {
        stopped = true;
        outcome.metadataOk = false;
        outcome.metadataErrors.push('Stopped before description update');
      } else {
        try {
          if (typeof deps.api.setItemsDescriptionBatch === 'function') {
            const batchResults = await deps.api.setItemsDescriptionBatch([
              {
                dedupKey: cluster.winner.dedupKey,
                description: cluster.plannedDescription,
              },
            ]);
            const first = Array.isArray(batchResults) ? batchResults[0] : undefined;
            if (!first || first.ok !== true) {
              const reason = first?.error
                ? errorMessage(first.error)
                : 'Description batch update returned ok !== true';
              outcome.metadataOk = false;
              outcome.metadataErrors.push(`Description update failed: ${reason}`);
            } else {
              descriptionsUpdated++;
              appliedAnyMetadata = true;
              updatedWinner.descriptionFull = cluster.plannedDescription;
            }
          } else {
            await deps.api.setItemDescription(
              cluster.winner.dedupKey,
              cluster.plannedDescription
            );
            descriptionsUpdated++;
            appliedAnyMetadata = true;
            updatedWinner.descriptionFull = cluster.plannedDescription;
          }
        } catch (err: unknown) {
          outcome.metadataOk = false;
          outcome.metadataErrors.push(`Description update failed: ${errorMessage(err)}`);
        }
      }
    }

    // Step 2: Favorite promotion
    if (cluster.promoteFavorite && !stopped) {
      if (isStopped()) {
        stopped = true;
        outcome.metadataOk = false;
        outcome.metadataErrors.push('Stopped before favorite promotion');
      } else {
        try {
          await deps.api.setFavorite([cluster.winner.dedupKey], true);
          favoritesPromoted++;
          appliedAnyMetadata = true;
          updatedWinner.isFavorite = true;
        } catch (err: unknown) {
          outcome.metadataOk = false;
          outcome.metadataErrors.push(`Favorite promotion failed: ${errorMessage(err)}`);
        }
      }
    }

    // Step 3: Missing album links
    if (cluster.missingAlbumKeys.length > 0 && !stopped) {
      for (let a = 0; a < cluster.missingAlbumKeys.length; a++) {
        if (isStopped()) {
          stopped = true;
          outcome.metadataOk = false;
          outcome.metadataErrors.push('Stopped before album link union');
          break;
        }
        const albumKey = cluster.missingAlbumKeys[a];
        const isShared =
          cluster.missingAlbumIsShared?.[a] ?? (albumSharedByKey.get(albumKey) === true);
        try {
          if (isShared) {
            await deps.api.addItemsToSharedAlbum([cluster.winner.mediaKey], albumKey);
          } else {
            await deps.api.addItemsToAlbum([cluster.winner.mediaKey], albumKey);
          }
          albumLinksAdded++;
          appliedAnyMetadata = true;
        } catch (err: unknown) {
          outcome.metadataOk = false;
          outcome.metadataErrors.push(
            `Album "${albumKey}" link failed: ${errorMessage(err)}`
          );
        }
      }
    }

    // Step 4: Earliest date inheritance
    if (isValidDateMs(cluster.inheritedTimestampMs) && !stopped) {
      if (isStopped()) {
        stopped = true;
        outcome.metadataOk = false;
        outcome.metadataErrors.push('Stopped before date inheritance');
      } else {
        try {
          const timestampSec = Math.round(cluster.inheritedTimestampMs / 1000);
          const timezoneSec = normalizeTimezoneSeconds(cluster.inheritedTimezoneOffsetSec);
          await deps.api.setItemsTimestamp([
            {
              dedupKey: cluster.winner.dedupKey,
              timestampSec,
              timezoneSec,
            },
          ]);
          datesInherited++;
          appliedAnyMetadata = true;
          updatedWinner.timestamp = cluster.inheritedTimestampMs;
          updatedWinner.timezoneOffset = timezoneSec * 1000;
        } catch (err: unknown) {
          outcome.metadataOk = false;
          outcome.metadataErrors.push(`Date inheritance failed: ${errorMessage(err)}`);
        }
      }
    }

    if (appliedAnyMetadata) {
      upgradedWinnerItems.push(updatedWinner);
    }

    if (outcome.metadataOk) {
      if (appliedAnyMetadata) {
        metadataUpgradedWinners++;
      }
      if (trashLosers && !stopped && !isStopped()) {
        for (let j = 0; j < cluster.losers.length; j++) {
          const loser = cluster.losers[j];
          if (
            typeof loser.dedupKey === 'string' &&
            loser.dedupKey.length > 0 &&
            winnerDedupKeys.has(loser.dedupKey)
          ) {
            outcome.sparedLoserKeys.push(loser.mediaKey);
            deps.onLog?.(
              'info',
              `Cluster #${cluster.clusterId}: spared duplicate ${loser.mediaKey} sharing dedupKey "${loser.dedupKey}" to protect kept winner asset.`
            );
          } else {
            trashCandidates.push({ loser, outcome });
          }
        }
      } else {
        if (isStopped()) stopped = true;
        for (let j = 0; j < cluster.losers.length; j++) {
          outcome.sparedLoserKeys.push(cluster.losers[j].mediaKey);
        }
      }
    } else {
      // STRICT NON-LOSSY INVARIANT: spare ALL losers in this cluster when any metadata upgrade fails.
      failedClusters++;
      for (let j = 0; j < cluster.losers.length; j++) {
        outcome.sparedLoserKeys.push(cluster.losers[j].mediaKey);
      }
      deps.onLog?.(
        'warn',
        `Cluster #${cluster.clusterId} (${cluster.winner.mediaKey}): spared ${cluster.losers.length} duplicate(s) due to metadata error(s): ${outcome.metadataErrors.join('; ')}`
      );
    }

    outcomes.push(outcome);
    deps.onProgress?.({
      phase: 'action',
      current: processedClusters,
      total: targetClusters.length,
      message: `Processed duplicate cluster ${processedClusters}/${targetClusters.length}`,
      elapsedMs: Math.max(0, Date.now() - startMs),
    });

    if (stopped) {
      break;
    }
  }

  // Batch-trash losers ONLY for clusters where metadataOk === true, trashLosers === true, and not stopped.
  const trashedMediaKeysForStore: string[] = [];
  if (trashLosers && trashCandidates.length > 0) {
    for (let offset = 0; offset < trashCandidates.length; offset += TRASH_BATCH_SIZE) {
      const chunk = trashCandidates.slice(offset, offset + TRASH_BATCH_SIZE);

      if (stopped || isStopped()) {
        stopped = true;
        for (let k = 0; k < chunk.length; k++) {
          chunk[k].outcome.sparedLoserKeys.push(chunk[k].loser.mediaKey);
        }
        continue;
      }

      const validEntries: Array<{ loser: MediaItem; outcome: DuplicateMergeClusterOutcome }> = [];
      const dedupKeySet = new Set<string>();

      for (let k = 0; k < chunk.length; k++) {
        const entry = chunk[k];
        if (typeof entry.loser.dedupKey === 'string' && entry.loser.dedupKey.length > 0) {
          validEntries.push(entry);
          dedupKeySet.add(entry.loser.dedupKey);
        } else {
          entry.outcome.sparedLoserKeys.push(entry.loser.mediaKey);
        }
      }

      if (dedupKeySet.size === 0) continue;

      try {
        await deps.api.moveItemsToTrash(Array.from(dedupKeySet));
        for (let k = 0; k < validEntries.length; k++) {
          const entry = validEntries[k];
          entry.outcome.trashedLoserKeys.push(entry.loser.mediaKey);
          trashedMediaKeysForStore.push(entry.loser.mediaKey);
          trashedLosers++;
        }
      } catch (err: unknown) {
        deps.onLog?.(
          'error',
          `Failed to trash duplicate chunk (${validEntries.length} item(s)): ${errorMessage(err)}`
        );
        for (let k = 0; k < validEntries.length; k++) {
          validEntries[k].outcome.sparedLoserKeys.push(validEntries[k].loser.mediaKey);
        }
      }
    }
  }

  // Reconcile upgraded winners + trashed losers into local index store if provided.
  if (deps.store) {
    if (upgradedWinnerItems.length > 0) {
      await deps.store.putMediaBatch(upgradedWinnerItems);
    }
    if (trashedMediaKeysForStore.length > 0) {
      await deps.store.deleteMediaKeys(trashedMediaKeysForStore);
    }
  }

  let sparedLosers = 0;
  for (let i = 0; i < outcomes.length; i++) {
    sparedLosers += outcomes[i].sparedLoserKeys.length;
  }

  const elapsedMs = Math.max(0, Date.now() - startMs);
  deps.onLog?.(
    failedClusters > 0 || stopped ? 'warn' : 'success',
    `Duplicate merge ${stopped ? 'stopped' : 'complete'}: ${processedClusters}/${targetClusters.length} clusters, ${metadataUpgradedWinners} winners upgraded, ${trashedLosers} trashed, ${sparedLosers} spared.`
  );

  return {
    plannedClusters: plan.clusters.length,
    processedClusters,
    metadataUpgradedWinners,
    albumLinksAdded,
    favoritesPromoted,
    descriptionsUpdated,
    datesInherited,
    trashedLosers,
    sparedLosers,
    failedClusters,
    stopped,
    canary,
    elapsedMs,
    outcomes,
  };
}
