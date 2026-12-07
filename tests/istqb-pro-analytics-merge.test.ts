import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DescriptionBatchEntry, PhotosApiClient } from '../src/api/client';
import {
  executeDuplicateMerge,
  planDuplicateMerge,
} from '../src/engine/duplicate-merger';
import { forecastStorageQuota } from '../src/engine/quota-forecast';
import {
  auditSharedLibraryQuota,
  buildSharedAuditCsv,
} from '../src/engine/shared-audit';
import { LibraryIndexStore } from '../src/storage/idb-index';
import type {
  Album,
  MediaItem,
  SimilarityCluster,
  StorageQuota,
} from '../src/types';

function makeItem(id: number, overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    mediaKey: `mk-${id}`,
    dedupKey: `dk-${id}`,
    timestamp: Date.UTC(2026, 5, 15, 12, 0, 0) + id * 1000,
    creationTimestamp: Date.UTC(2026, 5, 15, 12, 0, 0) + id * 1000,
    timezoneOffset: 0,
    resWidth: 4032,
    resHeight: 3024,
    size: 2_000_000,
    takesUpSpace: true,
    isOriginalQuality: true,
    isOwned: true,
    isArchived: false,
    isFavorite: false,
    isPartialUpload: false,
    geoLocation: { coordinates: [37.7749, -122.4194], name: 'San Francisco' },
    fileName: `IMG_${String(id).padStart(4, '0')}.jpg`,
    ...overrides,
  };
}

function makeCluster(
  clusterId: number,
  best: MediaItem,
  duplicates: MediaItem[],
  reclaimableBytes?: number
): SimilarityCluster {
  const computedReclaim = duplicates.reduce(
    (sum, item) => sum + (item.takesUpSpace === false ? 0 : (item.spaceTaken ?? item.size ?? 0)),
    0
  );
  return {
    clusterId,
    best,
    duplicates,
    all: [best, ...duplicates],
    reclaimableBytes: reclaimableBytes ?? computedReclaim,
  };
}

function makeMockApi(
  overrides: Partial<Record<keyof PhotosApiClient, unknown>> = {}
): PhotosApiClient {
  const base = {
    setItemsDescriptionBatch: vi.fn(
      async (
        entries: Array<{ dedupKey: string; description: string }>
      ): Promise<DescriptionBatchEntry[]> =>
        entries.map((entry) => ({
          dedupKey: entry.dedupKey,
          rpcid: 'AQNOFd',
          ok: true,
        }))
    ),
    setItemDescription: vi.fn(async () => undefined),
    setFavorite: vi.fn(async () => undefined),
    addItemsToAlbum: vi.fn(async () => undefined),
    addItemsToSharedAlbum: vi.fn(async () => undefined),
    setItemsTimestamp: vi.fn(async () => undefined),
    moveItemsToTrash: vi.fn(async () => undefined),
    ...overrides,
  };
  return base as unknown as PhotosApiClient;
}

/**
 * Simple RFC 4180 CSV parser for verifying cell count, escaping, and formula guards.
 */
function parseRfc4180Csv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && csv[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ============================================================================
// PILLAR 3: Duplicate Merge with Metadata Union (ISTQB Decision Table Testing)
// ============================================================================

describe('Pillar 3: Duplicate Merger (Decision Table & Non-Lossy Safety Invariants)', () => {
  describe('planDuplicateMerge — Description, Favorite, Album, GPS & Earliest Date Rules', () => {
    it('handles empty cluster list and ignores clusters with zero losers', () => {
      const winnerOnly = makeCluster(1, makeItem(1), []);
      const plan = planDuplicateMerge([winnerOnly]);
      expect(plan.totalClusters).toBe(0);
      expect(plan.totalLosers).toBe(0);
      expect(plan.reclaimableBytes).toBe(0);
      expect(plan.clusters).toEqual([]);
    });

    it('fill-missing strategy fills blank/empty winner description with longest loser caption and preserves non-empty winner caption', () => {
      const c1 = makeCluster(
        1,
        makeItem(1, { descriptionFull: '   ' }),
        [
          makeItem(2, { descriptionFull: 'Short note' }),
          makeItem(3, { descriptionFull: 'Much longer descriptive caption from duplicate' }),
        ]
      );
      const c2 = makeCluster(
        2,
        makeItem(4, { descriptionFull: 'Existing winner caption' }),
        [makeItem(5, { descriptionFull: 'Even longer duplicate caption that should not overwrite' })]
      );

      const plan = planDuplicateMerge([c1, c2]);
      expect(plan.totalClusters).toBe(2);
      expect(plan.descriptionsToMerge).toBe(1);
      expect(plan.clusters[0].plannedDescription).toBe(
        'Much longer descriptive caption from duplicate'
      );
      expect(plan.clusters[1].plannedDescription).toBeUndefined();
    });

    it('concat-unique strategy unions unique non-substring loser captions with case-insensitive deduplication', () => {
      const c1 = makeCluster(
        1,
        makeItem(1, { descriptionFull: 'Kyoto Sunset at Fushimi Inari' }),
        [
          makeItem(2, { descriptionFull: 'kyoto sunset at fushimi inari' }), // case-insensitive dup
          makeItem(3, { descriptionFull: 'Fushimi Inari' }), // substring of winner
          makeItem(4, { descriptionFull: 'Shot on 35mm film' }), // unique
          makeItem(5, { descriptionFull: 'SHOT ON 35MM FILM' }), // dup of earlier loser
          makeItem(6, { descriptionFull: 'Golden hour' }), // unique
        ]
      );
      const c2 = makeCluster(
        2,
        makeItem(7, { descriptionFull: 'Identical caption' }),
        [makeItem(8, { descriptionFull: 'identical caption' })] // no-op
      );

      const plan = planDuplicateMerge([c1, c2], { mergeStrategy: 'concat-unique' });
      expect(plan.descriptionsToMerge).toBe(1);
      expect(plan.clusters[0].plannedDescription).toBe(
        'Kyoto Sunset at Fushimi Inari\nShot on 35mm film\nGolden hour'
      );
      expect(plan.clusters[1].plannedDescription).toBeUndefined();
    });

    it('decision table for promoteFavorite × unionAlbums × inheritEarliestDate flags', () => {
      const baseTs = Date.UTC(2025, 6, 10, 12, 0, 0);
      const winner = makeItem(10, {
        isFavorite: false,
        timestamp: baseTs,
        timezoneOffset: 0,
        geoLocation: undefined,
      });
      const loser1 = makeItem(11, {
        isFavorite: true,
        timestamp: baseTs - 59_999, // 59.999s earlier (below 60s BVA)
        geoLocation: { coordinates: [35.6762, 139.6503], name: 'Tokyo' },
      });
      const loser2 = makeItem(12, {
        isFavorite: false,
        timestamp: baseTs - 60_000, // exact 60.000s earlier (at 60s BVA)
        timezoneOffset: 3_600_000, // +1h in ms -> normalized to +3600s
      });

      const albums: Album[] = [
        { mediaKey: 'alb-regular', title: 'Japan Trip', isShared: false },
        { mediaKey: 'alb-shared', title: 'Family Shared', isShared: true },
        { mediaKey: 'alb-already-in', title: 'Already Linked', isShared: false },
      ];
      const albumMembership = new Map<string, Set<string>>([
        // Matched by loser1 mediaKey
        ['alb-regular', new Set([loser1.mediaKey])],
        // Matched by loser2 dedupKey
        ['alb-shared', new Set([loser2.dedupKey])],
        // Winner already present by dedupKey -> must NOT be added
        ['alb-already-in', new Set([winner.dedupKey, loser1.mediaKey])],
      ]);

      // All options enabled
      const enabledPlan = planDuplicateMerge([makeCluster(1, winner, [loser1, loser2])], {
        promoteFavorite: true,
        unionAlbums: true,
        inheritEarliestDate: true,
        albumMembership,
        albums,
      });
      const cp = enabledPlan.clusters[0];
      expect(cp.promoteFavorite).toBe(true);
      expect(cp.missingAlbumKeys).toEqual(['alb-regular', 'alb-shared']);
      expect(cp.missingAlbumTitles).toEqual(['Japan Trip', 'Family Shared']);
      expect(cp.inheritedGeo?.coordinates).toEqual([35.6762, 139.6503]);
      expect(cp.notes.some((n) => n.includes('Migration Bridge') && n.includes('setItemGeoData'))).toBe(true);
      expect(cp.inheritedTimestampMs).toBe(baseTs - 60_000);
      expect(cp.inheritedTimezoneOffsetSec).toBe(3600);
      expect(enabledPlan.favoritesToPromote).toBe(1);
      expect(enabledPlan.albumLinksToAdd).toBe(2);
      expect(enabledPlan.geoNotesCount).toBe(1);
      expect(enabledPlan.datesToInherit).toBe(1);

      // BVA: loser only 59_999ms earlier is NOT inherited
      const belowThresholdPlan = planDuplicateMerge([makeCluster(1, winner, [loser1])], {
        inheritEarliestDate: true,
      });
      expect(belowThresholdPlan.clusters[0].inheritedTimestampMs).toBeUndefined();
      expect(belowThresholdPlan.datesToInherit).toBe(0);

      // All optional promotions disabled
      const disabledPlan = planDuplicateMerge([makeCluster(1, winner, [loser1, loser2])], {
        promoteFavorite: false,
        unionAlbums: false,
        inheritEarliestDate: false,
        albumMembership,
        albums,
      });
      expect(disabledPlan.clusters[0].promoteFavorite).toBe(false);
      expect(disabledPlan.clusters[0].missingAlbumKeys).toEqual([]);
      expect(disabledPlan.clusters[0].inheritedTimestampMs).toBeUndefined();
      expect(disabledPlan.favoritesToPromote).toBe(0);
      expect(disabledPlan.albumLinksToAdd).toBe(0);
      expect(disabledPlan.datesToInherit).toBe(0);
    });
  });

  describe('executeDuplicateMerge — Full Decision Table & Non-Lossy Safety Invariants', () => {
    function buildTwoClusterScenario() {
      const baseTs = Date.UTC(2025, 4, 1, 10, 0, 0);
      const w1 = makeItem(1, { descriptionFull: '', isFavorite: false, timestamp: baseTs });
      const l1a = makeItem(2, {
        descriptionFull: 'Cluster 1 caption',
        isFavorite: true,
        timestamp: baseTs - 120_000,
        timezoneOffset: -18_000_000,
      });
      const l1b = makeItem(3, { descriptionFull: 'Short' });

      const w2 = makeItem(4, { descriptionFull: '', isFavorite: false, timestamp: baseTs });
      const l2 = makeItem(5, {
        descriptionFull: 'Cluster 2 caption',
        isFavorite: true,
        timestamp: baseTs - 300_000,
        timezoneOffset: 7_200_000,
      });

      const albums: Album[] = [
        { mediaKey: 'alb-1', title: 'Regular Album', isShared: false },
        { mediaKey: 'alb-shared-2', title: 'Shared Album', isShared: true },
      ];
      const albumMembership = new Map<string, Set<string>>([
        ['alb-1', new Set([l1a.mediaKey])],
        ['alb-shared-2', new Set([l2.dedupKey])],
      ]);

      const plan = planDuplicateMerge(
        [makeCluster(1, w1, [l1a, l1b]), makeCluster(2, w2, [l2])],
        {
          mergeStrategy: 'fill-missing',
          promoteFavorite: true,
          unionAlbums: true,
          inheritEarliestDate: true,
          albumMembership,
          albums,
        }
      );

      return { plan, albums, w1, l1a, l1b, w2, l2 };
    }

    it('Decision Table Row 1: metadataOk=true × trashLosers=false × canaryOnly=false upgrades all winners and spares all losers', async () => {
      const { plan, albums, w1, w2 } = buildTwoClusterScenario();
      const api = makeMockApi();

      const res = await executeDuplicateMerge(plan, { api }, { trashLosers: false, canaryOnly: false, albums });

      expect(res.plannedClusters).toBe(2);
      expect(res.processedClusters).toBe(2);
      expect(res.metadataUpgradedWinners).toBe(2);
      expect(res.descriptionsUpdated).toBe(2);
      expect(res.favoritesPromoted).toBe(2);
      expect(res.albumLinksAdded).toBe(2);
      expect(res.datesInherited).toBe(2);
      expect(res.trashedLosers).toBe(0);
      expect(res.sparedLosers).toBe(3);
      expect(res.failedClusters).toBe(0);
      expect(res.canary).toBe(false);
      expect(api.moveItemsToTrash).not.toHaveBeenCalled();

      // Verify exact PhotosApiClient argument signatures
      expect(api.addItemsToAlbum).toHaveBeenCalledWith([w1.mediaKey], 'alb-1');
      expect(api.addItemsToSharedAlbum).toHaveBeenCalledWith([w2.mediaKey], 'alb-shared-2');
      expect(api.setItemsTimestamp).toHaveBeenCalledWith([
        {
          dedupKey: w1.dedupKey,
          timestampSec: Math.round(plan.clusters[0].inheritedTimestampMs! / 1000),
          timezoneSec: -18000,
        },
      ]);
    });

    it('Decision Table Row 2: metadataOk=true × trashLosers=true × canaryOnly=false trashes all losers and reconciles LibraryIndexStore', async () => {
      const { plan, albums, w1, l1a, l1b, w2, l2 } = buildTwoClusterScenario();
      const api = makeMockApi();
      const store = new LibraryIndexStore('test@example.com', { forceMemory: true });
      await store.putMediaBatch([w1, l1a, l1b, w2, l2]);

      const res = await executeDuplicateMerge(
        plan,
        { api, store },
        { trashLosers: true, canaryOnly: false, albums }
      );

      expect(res.processedClusters).toBe(2);
      expect(res.metadataUpgradedWinners).toBe(2);
      expect(res.trashedLosers).toBe(3);
      expect(res.sparedLosers).toBe(0);
      expect(res.failedClusters).toBe(0);
      expect(api.moveItemsToTrash).toHaveBeenCalledTimes(1);
      expect(api.moveItemsToTrash).toHaveBeenCalledWith([l1a.dedupKey, l1b.dedupKey, l2.dedupKey]);

      // Verify store reconciliation: upgraded winners persisted, trashed losers deleted
      const remaining = await store.getAllMedia();
      expect(remaining.map((i) => i.mediaKey).sort()).toEqual([w1.mediaKey, w2.mediaKey]);
      const updatedW1 = remaining.find((i) => i.mediaKey === w1.mediaKey)!;
      expect(updatedW1.descriptionFull).toBe('Cluster 1 caption');
      expect(updatedW1.isFavorite).toBe(true);
      expect(updatedW1.timestamp).toBe(l1a.timestamp);
    });

    it('Decision Table Rows 3 & 4: canaryOnly=true executes only the first cluster for both trashLosers=true and trashLosers=false', async () => {
      const { plan, albums, l1a, l1b } = buildTwoClusterScenario();

      const apiTrash = makeMockApi();
      const resTrash = await executeDuplicateMerge(
        plan,
        { api: apiTrash },
        { trashLosers: true, canaryOnly: true, albums }
      );
      expect(resTrash.canary).toBe(true);
      expect(resTrash.plannedClusters).toBe(2);
      expect(resTrash.processedClusters).toBe(1);
      expect(resTrash.trashedLosers).toBe(2);
      expect(resTrash.sparedLosers).toBe(0);
      expect(apiTrash.moveItemsToTrash).toHaveBeenCalledWith([l1a.dedupKey, l1b.dedupKey]);

      const apiSafe = makeMockApi();
      const resSafe = await executeDuplicateMerge(
        plan,
        { api: apiSafe },
        { trashLosers: false, canaryOnly: true, albums }
      );
      expect(resSafe.canary).toBe(true);
      expect(resSafe.processedClusters).toBe(1);
      expect(resSafe.trashedLosers).toBe(0);
      expect(resSafe.sparedLosers).toBe(2);
      expect(apiSafe.moveItemsToTrash).not.toHaveBeenCalled();
    });

    it('NON-LOSSY INVARIANT: when description returns ok:false on Cluster 1, 0 losers of Cluster 1 are trashed while Cluster 2 succeeds', async () => {
      const { plan, albums, w1, l1a, l1b, l2 } = buildTwoClusterScenario();
      const store = new LibraryIndexStore('safe@example.com', { forceMemory: true });
      await store.putMediaBatch([w1, l1a, l1b, plan.clusters[1].winner, l2]);

      const api = makeMockApi({
        setItemsDescriptionBatch: vi.fn(
          async (
            entries: Array<{ dedupKey: string; description: string }>
          ): Promise<DescriptionBatchEntry[]> =>
            entries.map((entry) => ({
              dedupKey: entry.dedupKey,
              rpcid: 'AQNOFd',
              ok: entry.dedupKey !== w1.dedupKey,
              ...(entry.dedupKey === w1.dedupKey ? { error: new Error('RPC rejected') } : {}),
            }))
        ),
      });

      const res = await executeDuplicateMerge(
        plan,
        { api, store },
        { trashLosers: true, albums }
      );

      expect(res.failedClusters).toBe(1);
      expect(res.outcomes[0].metadataOk).toBe(false);
      expect(res.outcomes[0].metadataErrors.length).toBeGreaterThan(0);
      expect(res.outcomes[0].trashedLoserKeys).toEqual([]);
      expect(res.outcomes[0].sparedLoserKeys).toEqual([l1a.mediaKey, l1b.mediaKey]);

      expect(res.outcomes[1].metadataOk).toBe(true);
      expect(res.outcomes[1].trashedLoserKeys).toEqual([l2.mediaKey]);
      expect(res.outcomes[1].sparedLoserKeys).toEqual([]);

      expect(res.trashedLosers).toBe(1);
      expect(res.sparedLosers).toBe(2);
      expect(api.moveItemsToTrash).toHaveBeenCalledTimes(1);
      expect(api.moveItemsToTrash).toHaveBeenCalledWith([l2.dedupKey]);

      // Cluster 1 losers remain safely in store; Cluster 2 loser removed
      const storeKeys = (await store.getAllMedia()).map((m) => m.mediaKey);
      expect(storeKeys).toContain(l1a.mediaKey);
      expect(storeKeys).toContain(l1b.mediaKey);
      expect(storeKeys).not.toContain(l2.mediaKey);
    });

    it('NON-LOSSY INVARIANT: when setItemsDescriptionBatch throws on Cluster 1, 0 losers of Cluster 1 are trashed while Cluster 2 succeeds', async () => {
      const { plan, albums, w1, l1a, l1b, l2 } = buildTwoClusterScenario();
      const api = makeMockApi({
        setItemsDescriptionBatch: vi.fn(
          async (entries: Array<{ dedupKey: string; description: string }>) => {
            if (entries.some((e) => e.dedupKey === w1.dedupKey)) {
              throw new Error('Network 503');
            }
            return entries.map((e) => ({ dedupKey: e.dedupKey, rpcid: 'AQNOFd', ok: true }));
          }
        ),
      });

      const res = await executeDuplicateMerge(plan, { api }, { trashLosers: true, albums });

      expect(res.failedClusters).toBe(1);
      expect(res.outcomes[0].metadataOk).toBe(false);
      expect(res.outcomes[0].trashedLoserKeys).toEqual([]);
      expect(res.outcomes[0].sparedLoserKeys).toEqual([l1a.mediaKey, l1b.mediaKey]);
      expect(res.outcomes[1].metadataOk).toBe(true);
      expect(res.outcomes[1].trashedLoserKeys).toEqual([l2.mediaKey]);
      expect(api.moveItemsToTrash).toHaveBeenCalledWith([l2.dedupKey]);
    });

    it('NON-LOSSY INVARIANT: when addItemsToSharedAlbum fails on Cluster 2, Cluster 2 is spared while Cluster 1 succeeds', async () => {
      const { plan, albums, l1a, l1b, l2 } = buildTwoClusterScenario();
      const api = makeMockApi({
        addItemsToSharedAlbum: vi.fn(async () => {
          throw new Error('Shared album write rejected');
        }),
      });

      const res = await executeDuplicateMerge(plan, { api }, { trashLosers: true, albums });

      expect(res.failedClusters).toBe(1);
      expect(res.outcomes[0].metadataOk).toBe(true);
      expect(res.outcomes[0].trashedLoserKeys).toEqual([l1a.mediaKey, l1b.mediaKey]);
      expect(res.outcomes[1].metadataOk).toBe(false);
      expect(res.outcomes[1].trashedLoserKeys).toEqual([]);
      expect(res.outcomes[1].sparedLoserKeys).toEqual([l2.mediaKey]);
      expect(api.moveItemsToTrash).toHaveBeenCalledWith([l1a.dedupKey, l1b.dedupKey]);
    });

    it('NON-LOSSY INVARIANT: when setFavorite fails on Cluster 1, 0 losers of Cluster 1 are trashed while Cluster 2 succeeds', async () => {
      const { plan, albums, w1, l1a, l1b, l2 } = buildTwoClusterScenario();
      const api = makeMockApi({
        setFavorite: vi.fn(async (keys: string[]) => {
          if (keys.includes(w1.dedupKey)) {
            throw new Error('Favorite RPC 500');
          }
        }),
      });

      const res = await executeDuplicateMerge(plan, { api }, { trashLosers: true, albums });

      expect(res.failedClusters).toBe(1);
      expect(res.outcomes[0].metadataOk).toBe(false);
      expect(res.outcomes[0].trashedLoserKeys).toEqual([]);
      expect(res.outcomes[0].sparedLoserKeys).toEqual([l1a.mediaKey, l1b.mediaKey]);
      expect(res.outcomes[1].trashedLoserKeys).toEqual([l2.mediaKey]);
      expect(api.moveItemsToTrash).toHaveBeenCalledWith([l2.dedupKey]);
    });

    it('NON-LOSSY INVARIANT: when addItemsToAlbum fails on Cluster 1, 0 losers of Cluster 1 are trashed while Cluster 2 succeeds', async () => {
      const { plan, albums, l1a, l1b, l2 } = buildTwoClusterScenario();
      const api = makeMockApi({
        addItemsToAlbum: vi.fn(async () => {
          throw new Error('Album permission denied');
        }),
      });

      const res = await executeDuplicateMerge(plan, { api }, { trashLosers: true, albums });

      expect(res.failedClusters).toBe(1);
      expect(res.outcomes[0].metadataOk).toBe(false);
      expect(res.outcomes[0].metadataErrors.some((e) => e.includes('alb-1'))).toBe(true);
      expect(res.outcomes[0].trashedLoserKeys).toEqual([]);
      expect(res.outcomes[0].sparedLoserKeys).toEqual([l1a.mediaKey, l1b.mediaKey]);
      expect(res.outcomes[1].trashedLoserKeys).toEqual([l2.mediaKey]);
      expect(api.moveItemsToTrash).toHaveBeenCalledWith([l2.dedupKey]);
    });

    it('NON-LOSSY INVARIANT: when setItemsTimestamp fails on Cluster 2, Cluster 2 is spared while Cluster 1 succeeds', async () => {
      const { plan, albums, w2, l1a, l1b, l2 } = buildTwoClusterScenario();
      const api = makeMockApi({
        setItemsTimestamp: vi.fn(
          async (items: Array<{ dedupKey: string; timestampSec: number; timezoneSec: number }>) => {
            if (items.some((i) => i.dedupKey === w2.dedupKey)) {
              throw new Error('Timestamp rejected');
            }
          }
        ),
      });

      const res = await executeDuplicateMerge(plan, { api }, { trashLosers: true, albums });

      expect(res.failedClusters).toBe(1);
      expect(res.outcomes[0].metadataOk).toBe(true);
      expect(res.outcomes[0].trashedLoserKeys).toEqual([l1a.mediaKey, l1b.mediaKey]);
      expect(res.outcomes[1].metadataOk).toBe(false);
      expect(res.outcomes[1].trashedLoserKeys).toEqual([]);
      expect(res.outcomes[1].sparedLoserKeys).toEqual([l2.mediaKey]);
      expect(api.moveItemsToTrash).toHaveBeenCalledWith([l1a.dedupKey, l1b.dedupKey]);
    });

    it('falls back to setItemDescription when setItemsDescriptionBatch is unavailable, chunks trash at 500, and respects cooperative cancellation', async () => {
      // 1. setItemDescription fallback
      const fallbackPlan = planDuplicateMerge([
        makeCluster(1, makeItem(1, { descriptionFull: '' }), [
          makeItem(2, { descriptionFull: 'Fallback caption' }),
        ]),
      ]);
      const setItemDescription = vi.fn(async () => undefined);
      const fallbackApi = {
        setItemDescription,
        setFavorite: vi.fn(async () => undefined),
        addItemsToAlbum: vi.fn(async () => undefined),
        addItemsToSharedAlbum: vi.fn(async () => undefined),
        setItemsTimestamp: vi.fn(async () => undefined),
        moveItemsToTrash: vi.fn(async () => undefined),
      } as unknown as PhotosApiClient;

      const fbRes = await executeDuplicateMerge(fallbackPlan, { api: fallbackApi }, { trashLosers: true });
      expect(setItemDescription).toHaveBeenCalledWith('dk-1', 'Fallback caption');
      expect(fbRes.descriptionsUpdated).toBe(1);
      expect(fbRes.trashedLosers).toBe(1);

      // 2. Batch trash chunking (> 500 losers -> 2 RPC calls of 500 + 5)
      const winner = makeItem(1000);
      const manyLosers = Array.from({ length: 505 }, (_, idx) => makeItem(1001 + idx));
      const bigPlan = planDuplicateMerge([makeCluster(1, winner, manyLosers)]);
      const chunkApi = makeMockApi();

      const bigRes = await executeDuplicateMerge(bigPlan, { api: chunkApi }, { trashLosers: true });
      expect(bigRes.trashedLosers).toBe(505);
      expect(chunkApi.moveItemsToTrash).toHaveBeenCalledTimes(2);
      expect((chunkApi.moveItemsToTrash as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(500);
      expect((chunkApi.moveItemsToTrash as ReturnType<typeof vi.fn>).mock.calls[1][0]).toHaveLength(5);

      // 3. Cooperative cancellation via isStopped()
      const { plan, albums } = buildTwoClusterScenario();
      let stopFlag = false;
      const cancelApi = makeMockApi({
        setItemsDescriptionBatch: vi.fn(
          async (entries: Array<{ dedupKey: string; description: string }>) => {
            stopFlag = true; // trigger stop mid-cluster 1
            return entries.map((e) => ({ dedupKey: e.dedupKey, rpcid: 'AQNOFd', ok: true }));
          }
        ),
      });
      const cancelRes = await executeDuplicateMerge(
        plan,
        { api: cancelApi, isStopped: () => stopFlag },
        { trashLosers: true, albums }
      );
      expect(cancelRes.stopped).toBe(true);
      expect(cancelRes.processedClusters).toBe(1);
      expect(cancelRes.trashedLosers).toBe(0);
      expect(cancelApi.moveItemsToTrash).not.toHaveBeenCalled();
    });
  });
});

// ============================================================================
// PILLAR 4: Quota Forecasting & Library Health Score (ISTQB EP & BVA)
// ============================================================================

describe('Pillar 4: Quota Forecasting & Library Health Score (ISTQB EP & BVA)', () => {
  const NOW_MS = Date.UTC(2026, 2, 15, 12, 0, 0); // 2026-03-15

  function makeMonthlyItems(
    monthOffsetsBack: number[],
    bytesPerMonth: number,
    overrides: Partial<MediaItem> = {}
  ): MediaItem[] {
    const nowDate = new Date(NOW_MS);
    return monthOffsetsBack.map((offset, idx) => {
      const ts = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() - offset, 10, 12, 0, 0);
      return makeItem(idx + 1, {
        timestamp: ts,
        creationTimestamp: ts,
        size: bytesPerMonth,
        takesUpSpace: true,
        ...overrides,
      });
    });
  }

  it('EP: 0 items & null quota returns no-data status, null fill date, and 12 UTC zero-filled months across year boundary', () => {
    const report = forecastStorageQuota([], null, { nowMs: NOW_MS });

    expect(report.status).toBe('no-data');
    expect(report.totalAvailableBytes).toBe(0);
    expect(report.totalUsedBytes).toBe(0);
    expect(report.remainingBytes).toBe(0);
    expect(report.usedPercent).toBe(0);
    expect(report.monthlyBurnBytes).toBe(0);
    expect(report.allTimeMonthlyBytes).toBe(0);
    expect(report.trendDirection).toBe('insufficient-data');
    expect(report.daysUntilFull).toBeNull();
    expect(report.projectedFillDate).toBeNull();
    expect(report.monthlySeries).toHaveLength(12);
    expect(report.monthlySeries[0].month).toBe('2025-04');
    expect(report.monthlySeries[11].month).toBe('2026-03');
    expect(report.monthlySeries.every((p) => p.bytes === 0 && p.itemCount === 0)).toBe(true);
    expect(report.recommendations.some((r) => r.recipeId === 'near-duplicates')).toBe(false);
    expect(report.recommendations).toHaveLength(7);
  });

  it('EP: used >= available produces status full, 0 daysUntilFull, and projectedFillDate = ISO date of nowMs', () => {
    const items = makeMonthlyItems([0, 1, 2], 100_000_000);
    const exactFull = forecastStorageQuota(
      items,
      { totalAvailable: 15_000_000_000, totalUsed: 15_000_000_000 },
      { nowMs: NOW_MS }
    );
    expect(exactFull.status).toBe('full');
    expect(exactFull.remainingBytes).toBe(0);
    expect(exactFull.usedPercent).toBe(100);
    expect(exactFull.daysUntilFull).toBe(0);
    expect(exactFull.projectedFillDate).toBe('2026-03-15');

    const overFull = forecastStorageQuota(
      items,
      { totalAvailable: 15_000_000_000, totalUsed: 16_500_000_000 },
      { nowMs: NOW_MS }
    );
    expect(overFull.status).toBe('full');
    expect(overFull.remainingBytes).toBe(0);
    expect(overFull.usedPercent).toBe(100);
    expect(overFull.daysUntilFull).toBe(0);
  });

  it('EP: monthlyBurnBytes === 0 with remaining space produces healthy status and null fill date', () => {
    // Only non-consuming items or items older than 6 months
    const freeItems = makeMonthlyItems([0, 1, 2], 50_000_000, { takesUpSpace: false });
    const report = forecastStorageQuota(
      freeItems,
      { totalAvailable: 15_000_000_000, totalUsed: 5_000_000_000 },
      { nowMs: NOW_MS }
    );
    expect(report.monthlyBurnBytes).toBe(0);
    expect(report.status).toBe('healthy');
    expect(report.daysUntilFull).toBeNull();
    expect(report.projectedFillDate).toBeNull();
  });

  it('BVA: daysUntilFull exact boundaries 89 / 90 / 91 (critical vs warning) and 269 / 270 / 271 (warning vs healthy)', () => {
    // Exact 30,437,500 bytes/month across all 6 recent months => 1,000,000 bytes per day!
    const bytesPerMonth = 30_437_500;
    const steadyItems = makeMonthlyItems([0, 1, 2, 3, 4, 5], bytesPerMonth);

    const checkBoundary = (
      targetDays: number,
      expectedStatus: 'critical' | 'warning' | 'healthy'
    ): void => {
      const remainingBytes = targetDays * 1_000_000;
      // Keep usedPercent strictly at 50% (< 75%) so ONLY daysUntilFull governs status
      const quota: StorageQuota = {
        totalAvailable: remainingBytes * 2,
        totalUsed: remainingBytes,
      };
      const report = forecastStorageQuota(steadyItems, quota, { nowMs: NOW_MS });
      expect(report.monthlyBurnBytes).toBe(bytesPerMonth);
      expect(report.daysUntilFull).toBe(targetDays);
      expect(report.status).toBe(expectedStatus);
      const expectedDate = new Date(NOW_MS + targetDays * 86_400_000)
        .toISOString()
        .slice(0, 10);
      expect(report.projectedFillDate).toBe(expectedDate);
    };

    checkBoundary(89, 'critical');
    checkBoundary(90, 'critical');
    checkBoundary(91, 'warning');
    checkBoundary(269, 'warning');
    checkBoundary(270, 'warning');
    checkBoundary(271, 'healthy');
  });

  it('BVA: usedPercent boundaries 74.9% / 75% / 89.9% / 90% govern status when runway > 270 days', () => {
    const steadyItems = makeMonthlyItems([0, 1, 2, 3, 4, 5], 1_000_000); // tiny burn -> >270d runway
    const avail = 100_000_000_000;

    expect(
      forecastStorageQuota(steadyItems, { totalAvailable: avail, totalUsed: 74_900_000_000 }, { nowMs: NOW_MS }).status
    ).toBe('healthy');
    expect(
      forecastStorageQuota(steadyItems, { totalAvailable: avail, totalUsed: 75_000_000_000 }, { nowMs: NOW_MS }).status
    ).toBe('warning');
    expect(
      forecastStorageQuota(steadyItems, { totalAvailable: avail, totalUsed: 89_900_000_000 }, { nowMs: NOW_MS }).status
    ).toBe('warning');
    expect(
      forecastStorageQuota(steadyItems, { totalAvailable: avail, totalUsed: 90_000_000_000 }, { nowMs: NOW_MS }).status
    ).toBe('critical');
  });

  it('EP & BVA: trendDirection classifies insufficient-data, accelerating, steady (including exact 0.85 & 1.15 bounds), and decelerating', () => {
    const quota: StorageQuota = { totalAvailable: 50_000_000_000, totalUsed: 10_000_000_000 };

    // 1 active month => insufficient-data
    const singleMonth = makeMonthlyItems([0], 100_000_000);
    const singleRep = forecastStorageQuota(singleMonth, quota, { nowMs: NOW_MS });
    expect(singleRep.trendDirection).toBe('insufficient-data');
    expect(singleRep.monthlyBurnBytes).toBe(100_000_000);

    // Accelerating: recent 3m = 200MB/mo, prior 3m = 100MB/mo => 60/40 weighted = 160MB/mo
    const accelItems = [
      ...makeMonthlyItems([0, 1, 2], 200_000_000),
      ...makeMonthlyItems([3, 4, 5], 100_000_000).map((it, i) => ({
        ...it,
        mediaKey: `p-${i}`,
        dedupKey: `pd-${i}`,
      })),
    ];
    const accelRep = forecastStorageQuota(accelItems, quota, { nowMs: NOW_MS });
    expect(accelRep.trendDirection).toBe('accelerating');
    expect(accelRep.monthlyBurnBytes).toBe(160_000_000);

    // Exact 1.15 boundary => steady (strict > 1.15 required for accelerating)
    const exact115 = [
      ...makeMonthlyItems([0, 1, 2], 115_000_000),
      ...makeMonthlyItems([3, 4, 5], 100_000_000).map((it, i) => ({
        ...it,
        mediaKey: `p115-${i}`,
        dedupKey: `pd115-${i}`,
      })),
    ];
    expect(forecastStorageQuota(exact115, quota, { nowMs: NOW_MS }).trendDirection).toBe('steady');

    // Exact 0.85 boundary => steady (strict < 0.85 required for decelerating)
    const exact085 = [
      ...makeMonthlyItems([0, 1, 2], 85_000_000),
      ...makeMonthlyItems([3, 4, 5], 100_000_000).map((it, i) => ({
        ...it,
        mediaKey: `p85-${i}`,
        dedupKey: `pd85-${i}`,
      })),
    ];
    expect(forecastStorageQuota(exact085, quota, { nowMs: NOW_MS }).trendDirection).toBe('steady');

    // Decelerating: recent 3m = 80MB/mo, prior 3m = 100MB/mo
    const decelItems = [
      ...makeMonthlyItems([0, 1, 2], 80_000_000),
      ...makeMonthlyItems([3, 4, 5], 100_000_000).map((it, i) => ({
        ...it,
        mediaKey: `pd-${i}`,
        dedupKey: `pdd-${i}`,
      })),
    ];
    const decelRep = forecastStorageQuota(decelItems, quota, { nowMs: NOW_MS });
    expect(decelRep.trendDirection).toBe('decelerating');
    expect(decelRep.monthlyBurnBytes).toBe(88_000_000);
  });

  it('tracks videoBytes + photoBytes per month and computes exact recipe recommendations & extraRunwayMonths', () => {
    const recentMonthTs = Date.UTC(2026, 2, 10, 12, 0, 0);
    const items: MediaItem[] = [
      // Large video (80 MB) -> matches space-hogs & large-videos
      makeItem(1, {
        timestamp: recentMonthTs,
        size: 80_000_000,
        duration: 45_000,
        fileName: 'VID_0001.mp4',
      }),
      // Screenshot PNG (20 MB) -> matches space-hogs & screenshots-pngs
      makeItem(2, {
        timestamp: recentMonthTs,
        size: 20_000_000,
        fileName: 'Screenshot_20260310.png',
      }),
      // Exact duplicate pair (50 MB each -> 50 MB reclaimable)
      makeItem(3, {
        timestamp: Date.UTC(2026, 1, 10, 12, 0, 0),
        size: 50_000_000,
        fileName: 'DUP_FILE.jpg',
        resWidth: 4000,
        resHeight: 3000,
      }),
      makeItem(4, {
        timestamp: Date.UTC(2026, 1, 10, 12, 0, 0),
        size: 50_000_000,
        fileName: 'DUP_FILE.jpg',
        resWidth: 4000,
        resHeight: 3000,
      }),
    ];

    const report = forecastStorageQuota(
      items,
      { totalAvailable: 5_000_000_000, totalUsed: 500_000_000 },
      { nowMs: NOW_MS }
    );

    // 2 active months (Feb = 100MB, Mar = 100MB) => sparse simple mean = 100MB/mo
    const mar = report.monthlySeries[11];
    expect(mar.month).toBe('2026-03');
    expect(mar.videoBytes).toBe(80_000_000);
    expect(mar.photoBytes).toBe(20_000_000);
    expect(mar.bytes).toBe(100_000_000);
    expect(report.monthlyBurnBytes).toBe(100_000_000);

    const byId = new Map(report.recommendations.map((r) => [r.recipeId, r]));
    expect(byId.has('near-duplicates')).toBe(false);

    const exactDups = byId.get('exact-duplicates')!;
    expect(exactDups.matchedCount).toBe(1);
    expect(exactDups.reclaimableBytes).toBe(50_000_000);
    expect(exactDups.extraRunwayMonths).toBe(0.5);
    expect(exactDups.priority).toBe('high'); // 50MB === 10% of 500MB totalUsed

    const largeVideos = byId.get('large-videos')!;
    expect(largeVideos.matchedCount).toBe(1);
    expect(largeVideos.reclaimableBytes).toBe(80_000_000);
    expect(largeVideos.extraRunwayMonths).toBe(0.8);

    // Sorted descending by reclaimableBytes
    for (let i = 1; i < report.recommendations.length; i++) {
      expect(report.recommendations[i - 1].reclaimableBytes).toBeGreaterThanOrEqual(
        report.recommendations[i].reclaimableBytes
      );
    }
  });

  it('produces Library Health Score grades A, B, C, D, and F across all 5 dimensions (including sharedAudit integration)', () => {
    const dimIds = ['quota-runway', 'duplicate-waste', 'metadata-gps', 'upload-integrity', 'shared-hygiene'];

    // Grade A (>= 90): healthy quota, 0 dups, 100% GPS, 0 partial, 0 shared waste
    const itemsA = makeMonthlyItems([0, 1, 2, 3, 4, 5], 10_000_000);
    const repA = forecastStorageQuota(
      itemsA,
      { totalAvailable: 50_000_000_000, totalUsed: 5_000_000_000 },
      { nowMs: NOW_MS }
    );
    expect(repA.healthScore.dimensions.map((d) => d.id)).toEqual(dimIds);
    expect(repA.healthScore.dimensions.every((d) => d.maxScore === 20)).toBe(true);
    expect(repA.healthScore.totalScore).toBe(100);
    expect(repA.healthScore.grade).toBe('A');

    // Grade B (80..89): no-data quota (12/20) + 75% GPS (15/20) + 20 + 20 + 20 = 87
    const itemsB = [
      makeItem(1, { geoLocation: { coordinates: [1, 2] } }),
      makeItem(2, { geoLocation: { coordinates: [1, 2] } }),
      makeItem(3, { geoLocation: { coordinates: [1, 2] } }),
      makeItem(4, { geoLocation: undefined }),
    ];
    const repB = forecastStorageQuota(itemsB, null, { nowMs: NOW_MS });
    expect(repB.healthScore.totalScore).toBeGreaterThanOrEqual(80);
    expect(repB.healthScore.totalScore).toBeLessThan(90);
    expect(repB.healthScore.grade).toBe('B');

    // Grade C (70..79): 0% GPS (0/20) + healthy quota (20) + 15% shared waste via sharedAudit (14) + 20 + 20 = 74
    const itemsC = makeMonthlyItems([0, 1, 2, 3, 4, 5], 10_000_000, { geoLocation: undefined });
    const syntheticAudit = auditSharedLibraryQuota(
      [
        makeItem(1, { size: 15_000_000, isOwned: false, takesUpSpace: true }),
        makeItem(2, { size: 85_000_000, isOwned: true, takesUpSpace: true }),
      ],
      []
    );
    const repC = forecastStorageQuota(
      itemsC,
      { totalAvailable: 50_000_000_000, totalUsed: 5_000_000_000 },
      { nowMs: NOW_MS, sharedAudit: syntheticAudit }
    );
    expect(repC.healthScore.totalScore).toBeGreaterThanOrEqual(70);
    expect(repC.healthScore.totalScore).toBeLessThan(80);
    expect(repC.healthScore.grade).toBe('C');

    // Grade D (55..69): full quota (0/20) + 0% GPS (0/20) + clean dups/uploads/shared (20+20+20) = 60
    const repD = forecastStorageQuota(
      itemsC,
      { totalAvailable: 10_000_000_000, totalUsed: 10_000_000_000 },
      { nowMs: NOW_MS }
    );
    expect(repD.healthScore.totalScore).toBe(60);
    expect(repD.healthScore.grade).toBe('D');

    // Grade F (< 55): full quota (0) + heavy duplicates + 0% GPS + partial uploads + 100% non-owned consuming
    const itemsF: MediaItem[] = [
      makeItem(1, {
        size: 10_000_000,
        fileName: 'SAME.jpg',
        geoLocation: undefined,
        isPartialUpload: true,
        isOwned: false,
      }),
      makeItem(2, {
        size: 10_000_000,
        fileName: 'SAME.jpg',
        geoLocation: undefined,
        isPartialUpload: true,
        isOwned: false,
      }),
    ];
    const repF = forecastStorageQuota(
      itemsF,
      { totalAvailable: 10_000_000, totalUsed: 10_000_000 },
      { nowMs: NOW_MS }
    );
    expect(repF.healthScore.totalScore).toBeLessThan(55);
    expect(repF.healthScore.grade).toBe('F');
  });
});

// ============================================================================
// PILLAR 5: Partner & Shared-Library Quota Audit (ISTQB EP, BVA & Security)
// ============================================================================

describe('Pillar 5: Partner & Shared-Library Quota Audit (ISTQB EP, Deduplication & CSV Security)', () => {
  it('EP: 0 shared albums and 0 items produces clean zeroed report', () => {
    const empty = auditSharedLibraryQuota([], []);
    expect(empty.totalLibraryConsumingBytes).toBe(0);
    expect(empty.sharedAlbumConsumingCount).toBe(0);
    expect(empty.sharedAlbumConsumingBytes).toBe(0);
    expect(empty.nonOwnedConsumingCount).toBe(0);
    expect(empty.nonOwnedConsumingBytes).toBe(0);
    expect(empty.partnerSharedConsumingCount).toBe(0);
    expect(empty.partnerSharedConsumingBytes).toBe(0);
    expect(empty.estimatedStorageSaverReclaimBytes).toBe(0);
    expect(empty.percentOfQuotaInShared).toBe(0);
    expect(empty.albums).toEqual([]);
    expect(empty.invisibleHogItems).toEqual([]);
  });

  it('DEDUPLICATION INVARIANT: item in 2 shared albums is NEVER double-counted in grand totals or invisibleHogItems', () => {
    const sharedPhoto = makeItem(1, {
      size: 10_000_000,
      isOwned: true,
      takesUpSpace: true,
      isOriginalQuality: true,
    });
    const privatePhoto = makeItem(2, {
      size: 10_000_000,
      isOwned: true,
      takesUpSpace: true,
      isOriginalQuality: true,
    });

    const albums: Album[] = [
      { mediaKey: 'shared-A', title: 'Shared Trip A', isShared: true },
      { mediaKey: 'shared-B', title: 'Shared Trip B', isShared: true },
      { mediaKey: 'private-C', title: 'Private Only', isShared: false },
    ];
    const membership = new Map<string, Set<string>>([
      // Reference by BOTH mediaKey and dedupKey inside A, and dedupKey in B
      ['shared-A', new Set([sharedPhoto.mediaKey, sharedPhoto.dedupKey])],
      ['shared-B', new Set([sharedPhoto.dedupKey])],
      ['private-C', new Set([privatePhoto.mediaKey])],
    ]);

    const report = auditSharedLibraryQuota([sharedPhoto, privatePhoto], albums, membership);

    expect(report.totalLibraryConsumingBytes).toBe(20_000_000);
    expect(report.albums).toHaveLength(2); // private-C excluded
    expect(report.albums[0].consumingCount).toBe(1);
    expect(report.albums[0].consumingBytes).toBe(10_000_000);
    expect(report.albums[1].consumingCount).toBe(1);
    expect(report.albums[1].consumingBytes).toBe(10_000_000);

    // Grand totals MUST deduplicate across both shared albums (10MB, NOT 20MB!)
    expect(report.sharedAlbumConsumingCount).toBe(1);
    expect(report.sharedAlbumConsumingBytes).toBe(10_000_000);
    expect(report.invisibleHogItems).toHaveLength(1);
    expect(report.invisibleHogItems[0].mediaKey).toBe(sharedPhoto.mediaKey);
    expect(report.estimatedStorageSaverReclaimBytes).toBe(6_000_000); // 60% of 10MB original
    expect(report.percentOfQuotaInShared).toBe(50);
  });

  it('EP: accurately classifies non-owned hogs, partner-shared hogs, excludes free non-consuming items, and caps topOffenders at 5', () => {
    const ownedFreeInShared = makeItem(1, {
      size: 99_000_000,
      isOwned: true,
      takesUpSpace: false, // FREE: must be excluded from all consuming totals!
    });
    const nonOwnedHog = makeItem(2, {
      size: 40_000_000,
      isOwned: false,
      takesUpSpace: true,
      isOriginalQuality: true,
    });
    const partnerHog = makeItem(3, {
      size: 30_000_000,
      isOwned: true,
      takesUpSpace: true,
      isOriginalQuality: false, // Storage Saver: 0 reclaim estimate
    });
    const ownedPrivateInMixed = makeItem(4, {
      size: 20_000_000,
      isOwned: true,
      takesUpSpace: true,
      isOriginalQuality: true,
    });
    // 6 consuming items inside a shared album to test topOffenders cap = 5
    const sharedSix = Array.from({ length: 6 }, (_, i) =>
      makeItem(10 + i, {
        size: (i + 1) * 1_000_000, // 1MB..6MB
        isOwned: true,
        takesUpSpace: true,
        isOriginalQuality: true,
      })
    );

    const albums: Album[] = [
      { mediaKey: 'alb-shared-big', title: 'Big Shared', isShared: true },
      { mediaKey: 'alb-private-with-nonowned', title: 'Mixed Non-Shared', isShared: false },
    ];
    const membership = new Map<string, Set<string>>([
      ['alb-shared-big', new Set([ownedFreeInShared.mediaKey, ...sharedSix.map((x) => x.mediaKey)])],
      ['alb-private-with-nonowned', new Set([nonOwnedHog.mediaKey, ownedPrivateInMixed.mediaKey])],
    ]);
    const partnerKeys = new Set<string>([partnerHog.dedupKey, ownedFreeInShared.mediaKey]);

    const allItems = [ownedFreeInShared, nonOwnedHog, partnerHog, ownedPrivateInMixed, ...sharedSix];
    const report = auditSharedLibraryQuota(allItems, albums, membership, partnerKeys);

    // Total consuming = 40M + 30M + 20M + (1+2+3+4+5+6)M = 111M (99M free item excluded!)
    expect(report.totalLibraryConsumingBytes).toBe(111_000_000);
    expect(report.nonOwnedConsumingCount).toBe(1);
    expect(report.nonOwnedConsumingBytes).toBe(40_000_000);
    expect(report.partnerSharedConsumingCount).toBe(1);
    expect(report.partnerSharedConsumingBytes).toBe(30_000_000);
    expect(report.sharedAlbumConsumingCount).toBe(6);
    expect(report.sharedAlbumConsumingBytes).toBe(21_000_000);

    // Albums sorted by consumingBytes DESC: alb-private-with-nonowned (60M) > alb-shared-big (21M)
    expect(report.albums.map((a) => a.albumKey)).toEqual([
      'alb-private-with-nonowned',
      'alb-shared-big',
    ]);
    const bigRow = report.albums.find((a) => a.albumKey === 'alb-shared-big')!;
    expect(bigRow.totalItems).toBe(7); // includes free item in item count
    expect(bigRow.consumingCount).toBe(6);
    expect(bigRow.topOffenders).toHaveLength(5);
    expect(bigRow.topOffenders.map((o) => o.size)).toEqual([
      6_000_000,
      5_000_000,
      4_000_000,
      3_000_000,
      2_000_000,
    ]);

    // Invisible hogs: nonOwnedHog (40M) + partnerHog (30M) + sharedSix (21M) = 91M (ownedPrivateInMixed & ownedFreeInShared excluded!)
    expect(report.invisibleHogItems).toHaveLength(8);
    expect(report.invisibleHogItems.map((i) => i.mediaKey)).not.toContain(ownedFreeInShared.mediaKey);
    expect(report.invisibleHogItems.map((i) => i.mediaKey)).not.toContain(ownedPrivateInMixed.mediaKey);
    expect(report.invisibleHogItems[0].mediaKey).toBe(nonOwnedHog.mediaKey);
    expect(report.invisibleHogItems[1].mediaKey).toBe(partnerHog.mediaKey);

    // Original quality hog bytes = 40M (nonOwned) + 21M (sharedSix) = 61M (partnerHog is Storage Saver)
    expect(report.estimatedStorageSaverReclaimBytes).toBe(Math.round(61_000_000 * 0.6));
    expect(report.percentOfQuotaInShared).toBe(Number(((91_000_000 / 111_000_000) * 100).toFixed(1)));
  });

  it('Security & RFC 4180: buildSharedAuditCsv neutralizes CSV formula injection (=, +, -, @, tab, CR, leading space) and escapes quotes/commas/newlines', () => {
    const items: MediaItem[] = [
      makeItem(1, {
        fileName: '=CMD(\' /C calc\')!A0',
        isOwned: false,
        takesUpSpace: true,
        size: 5_000_000,
      }),
      makeItem(2, {
        fileName: '+1+1',
        isOwned: false,
        takesUpSpace: true,
        size: 4_000_000,
      }),
      makeItem(3, {
        fileName: '-2+3',
        isOwned: false,
        takesUpSpace: true,
        size: 3_000_000,
      }),
      makeItem(4, {
        fileName: '@SUM(A1:A2)',
        isOwned: false,
        takesUpSpace: true,
        size: 2_000_000,
      }),
      makeItem(5, {
        fileName: '\t=HYPERLINK("http://evil","x")',
        isOwned: false,
        takesUpSpace: true,
        size: 1_500_000,
      }),
      makeItem(6, {
        fileName: '  =IMPORTXML("http://evil","//a")',
        isOwned: false,
        takesUpSpace: true,
        size: 1_000_000,
      }),
      makeItem(7, {
        fileName: '\r=1+1',
        isOwned: false,
        takesUpSpace: true,
        size: 750_000,
      }),
      makeItem(8, {
        fileName: 'Vacation, "2026"\nClip.mp4',
        isOwned: false,
        takesUpSpace: true,
        size: 500_000,
      }),
    ];

    const albums: Album[] = [
      {
        mediaKey: 'alb-evil',
        title: '=HYPERLINK("https://phish.example", "Shared, ""Album""")',
        isShared: true,
      },
    ];
    const membership = new Map<string, Set<string>>([
      ['alb-evil', new Set([items[0].mediaKey])],
    ]);

    const report = auditSharedLibraryQuota(items, albums, membership);
    const csv = buildSharedAuditCsv(report);

    expect(csv).toContain('\r\n');
    const parsed = parseRfc4180Csv(csv);
    const headerCols = parsed[0].length;
    expect(headerCols).toBeGreaterThan(5);
    // 1 header + 1 album row + 8 item rows = 10 rows
    expect(parsed).toHaveLength(10);
    for (const row of parsed) {
      expect(row).toHaveLength(headerCols);
    }

    const titleCol = parsed[0].indexOf('titleOrFileName');
    const albumTitleCell = parsed[1][titleCol];
    expect(albumTitleCell.startsWith("'=")).toBe(true);

    // Every formula payload cell starts with single-quote guard
    expect(parsed[2][titleCol].startsWith("'=")).toBe(true);
    expect(parsed[3][titleCol].startsWith("'+")).toBe(true);
    expect(parsed[4][titleCol].startsWith("'-")).toBe(true);
    expect(parsed[5][titleCol].startsWith("'@")).toBe(true);
    expect(parsed[6][titleCol].startsWith("'\t")).toBe(true);
    expect(parsed[7][titleCol].startsWith("'  =")).toBe(true);
    expect(parsed[8][titleCol].startsWith("'\r")).toBe(true);

    // Legitimate RFC 4180 special characters preserved accurately without adding spurious quote prefix
    expect(parsed[9][titleCol]).toBe('Vacation, "2026"\nClip.mp4');
  });
});

// ============================================================================
// ISTQB SECURITY AUDIT REGRESSION SUITE (P0-1, P1-5, P1-6)
// ============================================================================

describe('ISTQB Security Audit Regressions: Duplicate Merger & Quota Forecast', () => {
  it('[P0-1] spares losers whose dedupKey matches ANY kept winner (same cluster or cross-cluster) and never removes them from store', async () => {
    const w1 = makeItem(1, { mediaKey: 'mk-w1', dedupKey: 'dk-w1', descriptionFull: '' });
    const l1SameWinnerDk = makeItem(2, {
      mediaKey: 'mk-l1-same',
      dedupKey: 'dk-w1', // shares Cluster 1 winner dedupKey!
      descriptionFull: 'Caption from shared-dk duplicate',
    });
    const l1CrossWinnerDk = makeItem(3, {
      mediaKey: 'mk-l1-cross',
      dedupKey: 'dk-w2', // shares Cluster 2 winner dedupKey!
    });
    const l1SafeToTrash = makeItem(4, {
      mediaKey: 'mk-l1-safe',
      dedupKey: 'dk-l1-safe',
    });

    const w2 = makeItem(5, { mediaKey: 'mk-w2', dedupKey: 'dk-w2' });
    const l2Safe = makeItem(6, { mediaKey: 'mk-l2-safe', dedupKey: 'dk-l2-safe' });

    const plan = planDuplicateMerge([
      makeCluster(1, w1, [l1SameWinnerDk, l1CrossWinnerDk, l1SafeToTrash]),
      makeCluster(2, w2, [l2Safe]),
    ]);

    const store = new LibraryIndexStore('p0-1@example.com', { forceMemory: true });
    await store.putMediaBatch([w1, l1SameWinnerDk, l1CrossWinnerDk, l1SafeToTrash, w2, l2Safe]);
    const api = makeMockApi();
    const infoLogs: string[] = [];

    // Even in canaryOnly: true (only Cluster 1 runs), Cluster 2's winner dedupKey MUST be protected!
    const res = await executeDuplicateMerge(
      plan,
      {
        api,
        store,
        onLog: (lvl, msg) => {
          if (lvl === 'info') infoLogs.push(msg);
        },
      },
      { trashLosers: true, canaryOnly: true }
    );

    expect(res.processedClusters).toBe(1);
    expect(res.trashedLosers).toBe(1);
    expect(res.sparedLosers).toBe(2);
    expect(res.outcomes[0].trashedLoserKeys).toEqual(['mk-l1-safe']);
    expect(res.outcomes[0].sparedLoserKeys).toEqual(['mk-l1-same', 'mk-l1-cross']);
    expect(api.moveItemsToTrash).toHaveBeenCalledTimes(1);
    expect(api.moveItemsToTrash).toHaveBeenCalledWith(['dk-l1-safe']);
    expect(infoLogs.length).toBe(2);
    expect(infoLogs.every((m) => m.includes('spared') && m.includes('dedupKey'))).toBe(true);

    // Store keeps BOTH shared-dedupKey losers and both winners; only mk-l1-safe deleted
    const remainingKeys = (await store.getAllMedia()).map((m) => m.mediaKey).sort();
    expect(remainingKeys).toEqual(['mk-l1-cross', 'mk-l1-same', 'mk-l2-safe', 'mk-w1', 'mk-w2']);
  });

  it('[P1-5] persists missingAlbumIsShared in DuplicateClusterMergePlan so omitted or empty options.albums never misroutes shared albums', async () => {
    const w1 = makeItem(1);
    const l1 = makeItem(2);
    const albums: Album[] = [
      { mediaKey: 'alb-priv', title: 'Private Album', isShared: false },
      { mediaKey: 'alb-shared', title: 'Family Shared', isShared: true },
    ];
    const albumMembership = new Map<string, Set<string>>([
      ['alb-priv', new Set([l1.mediaKey])],
      ['alb-shared', new Set([l1.dedupKey])],
    ]);

    const plan = planDuplicateMerge([makeCluster(1, w1, [l1])], {
      unionAlbums: true,
      albumMembership,
      albums,
    });
    expect(plan.clusters[0].missingAlbumKeys).toEqual(['alb-priv', 'alb-shared']);
    expect(plan.clusters[0].missingAlbumIsShared).toEqual([false, true]);

    // Case A: executeDuplicateMerge called with omitted options.albums
    const apiOmitted = makeMockApi();
    await executeDuplicateMerge(plan, { api: apiOmitted }, { trashLosers: false });
    expect(apiOmitted.addItemsToAlbum).toHaveBeenCalledTimes(1);
    expect(apiOmitted.addItemsToAlbum).toHaveBeenCalledWith([w1.mediaKey], 'alb-priv');
    expect(apiOmitted.addItemsToSharedAlbum).toHaveBeenCalledTimes(1);
    expect(apiOmitted.addItemsToSharedAlbum).toHaveBeenCalledWith([w1.mediaKey], 'alb-shared');

    // Case B: executeDuplicateMerge called with empty albums (simulating transient getAlbums() failure)
    const apiEmpty = makeMockApi();
    await executeDuplicateMerge(plan, { api: apiEmpty }, { trashLosers: false, albums: [] });
    expect(apiEmpty.addItemsToAlbum).toHaveBeenCalledWith([w1.mediaKey], 'alb-priv');
    expect(apiEmpty.addItemsToSharedAlbum).toHaveBeenCalledWith([w1.mediaKey], 'alb-shared');

    // Case C: plan created WITHOUT options.albums still falls back to options.albums passed at execution
    const planNoAlbums = planDuplicateMerge([makeCluster(1, w1, [l1])], {
      unionAlbums: true,
      albumMembership,
    });
    expect(planNoAlbums.clusters[0].missingAlbumIsShared).toBeUndefined();
    const apiFallback = makeMockApi();
    await executeDuplicateMerge(planNoAlbums, { api: apiFallback }, { trashLosers: false, albums });
    expect(apiFallback.addItemsToAlbum).toHaveBeenCalledWith([w1.mediaKey], 'alb-priv');
    expect(apiFallback.addItemsToSharedAlbum).toHaveBeenCalledWith([w1.mediaKey], 'alb-shared');
  });

  it('[P1-6] prevents RangeError and NaN on overflow/invalid timestamps and unclamped timezones in duplicate-merger and quota-forecast', async () => {
    const validTs = Date.UTC(2025, 6, 10, 12, 0, 0);

    // 1. duplicate-merger: overflow timestamp (> 8.64e15) never throws RangeError; extreme tz clamped to [-86400, 86400]
    const overflowLoserOnly = makeCluster(1, makeItem(1, { timestamp: validTs }), [
      makeItem(2, { timestamp: 1e20, timezoneOffset: 1e12 }),
      makeItem(3, { timestamp: Number.NaN, timezoneOffset: -1e12 }),
    ]);
    const overflowWinnerValidLoser = makeCluster(
      2,
      makeItem(4, { timestamp: 1e20 }),
      [makeItem(5, { timestamp: validTs, timezoneOffset: 1e12 })]
    );
    const extremeNegTzCluster = makeCluster(
      3,
      makeItem(6, { timestamp: validTs + 120_000 }),
      [makeItem(7, { timestamp: validTs, timezoneOffset: -1e12 })]
    );

    const mergePlan = planDuplicateMerge(
      [overflowLoserOnly, overflowWinnerValidLoser, extremeNegTzCluster],
      { inheritEarliestDate: true }
    );
    expect(mergePlan.clusters[0].inheritedTimestampMs).toBeUndefined();
    expect(mergePlan.clusters[1].inheritedTimestampMs).toBe(validTs);
    expect(mergePlan.clusters[1].inheritedTimezoneOffsetSec).toBe(86_400);
    expect(mergePlan.clusters[2].inheritedTimestampMs).toBe(validTs);
    expect(mergePlan.clusters[2].inheritedTimezoneOffsetSec).toBe(-86_400);

    // 2. quota-forecast: overflow item timestamps & invalid nowMs never throw RangeError or produce NaN / "NaN-NaN"
    const nastyItems: MediaItem[] = [
      makeItem(1, { timestamp: 1e20, size: 50_000_000, takesUpSpace: true }),
      makeItem(2, { timestamp: -5_000, size: 30_000_000, takesUpSpace: true }),
      makeItem(3, { timestamp: Number.NaN, size: 20_000_000, takesUpSpace: true }),
      makeItem(4, { timestamp: validTs, size: 40_000_000, takesUpSpace: true }),
    ];

    for (const badNowMs of [1e20, -1, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
      // Test with both normal quota and full quota (which calls new Date(nowMs).toISOString())
      for (const quota of [
        { totalAvailable: 1_000_000_000, totalUsed: 500_000_000 },
        { totalAvailable: 500_000_000, totalUsed: 500_000_000 },
      ]) {
        const rep = forecastStorageQuota(nastyItems, quota, { nowMs: badNowMs });
        expect(Number.isFinite(rep.allTimeMonthlyBytes)).toBe(true);
        expect(Number.isNaN(rep.allTimeMonthlyBytes)).toBe(false);
        expect(rep.monthlySeries).toHaveLength(12);
        expect(rep.monthlySeries.every((p) => /^\d{4}-\d{2}$/.test(p.month))).toBe(true);
        if (rep.projectedFillDate !== null) {
          expect(rep.projectedFillDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        }
      }
    }
  });
});
