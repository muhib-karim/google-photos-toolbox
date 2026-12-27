// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolboxCore } from '../src/engine/core';
import { setSessionOverride } from '../src/env/session';
import {
  DEFAULT_ENGINE_SETTINGS,
  type ActionExecutionOptions,
  type Album,
  type AutomationPlaybook,
  type BurstRoiTriageReport,
  type BurstTriageOptions,
  type DateRestorePayload,
  type DateRestoreResult,
  type DryRunPreview,
  type DuplicateMergeOptions,
  type DuplicateMergePlan,
  type DuplicateMergeResult,
  type EngineSettings,
  type Filter,
  type IndexStats,
  type JobSummary,
  type MediaItem,
  type MigrationExportOptions,
  type MigrationExportResult,
  type MigrationPreflightReport,
  type MultiAccountDiffReport,
  type PlaybookExecutionResult,
  type PlaybookSimulationReport,
  type QuotaForecastReport,
  type SharedQuotaAuditReport,
  type SimilarityCluster,
  type Source,
  type StorageAnalysis,
  type TakeoutApplyOptions,
  type TakeoutApplyResult,
  type TakeoutReconcileOptions,
  type TakeoutReconciliationReport,
} from '../src/types';
import { BUILTIN_PLAYBOOKS } from '../src/engine/playbooks';
import { ToolboxApp } from '../src/ui/app';
import { AlbumPicker } from '../src/ui/components/album-picker';
import { DateRestorerPanel } from '../src/ui/components/date-restorer-panel';
import { PreviewGrid } from '../src/ui/components/preview-grid';
import { StorageDashboard } from '../src/ui/components/storage-dashboard';
import { SMART_RECIPES } from '../src/engine/recipes';
import { clearChildren, el, formatBytes, formatDate, formatDuration, svgEl, svgIcon } from '../src/ui/dom-helpers';
import { RingLog } from '../src/ui/ring-log';

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      results.push(full);
    }
  }
  return results;
}

function makeMediaItem(idx: number, overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    mediaKey: `mk_${idx}`,
    dedupKey: `dk_${idx}`,
    timestamp: Date.UTC(2025, 0, 15, 10, idx % 60),
    creationTimestamp: Date.UTC(2025, 0, 15, 10, idx % 60),
    fileName: `IMG_${String(idx).padStart(4, '0')}.jpg`,
    size: 2 * 1024 * 1024,
    spaceTaken: 2 * 1024 * 1024,
    takesUpSpace: true,
    resWidth: 4032,
    resHeight: 3024,
    ...overrides,
  };
}

function createMockCore(overrides: {
  albums?: Album[];
  previewResult?: DryRunPreview;
  executeResult?: JobSummary;
  analysis?: StorageAnalysis;
  stats?: IndexStats;
  forecast?: QuotaForecastReport;
} = {}) {
  let settings: EngineSettings = { ...DEFAULT_ENGINE_SETTINGS };

  const albums: Album[] = overrides.albums ?? [
    { mediaKey: 'alb_1', title: 'Vacation 2025', itemCount: 42, isShared: true },
    { mediaKey: 'alb_2', title: 'Tax Receipts', itemCount: 15, isShared: false },
    { mediaKey: 'alb_3', title: 'Family Trip', itemCount: 88, isShared: true },
  ];

  const bestItem = makeMediaItem(1, { fileName: 'IMG_BEST.jpg', size: 8_000_000, resWidth: 4032, resHeight: 3024 });
  const dupItem = makeMediaItem(2, {
    fileName: 'IMG_DUP.jpg',
    size: 4_000_000,
    resWidth: 2048,
    resHeight: 1536,
    isDuplicate: true,
  });
  const sharedHogItem = makeMediaItem(3, {
    fileName: 'SHARED_HOG_4K.mp4',
    size: 250_000_000,
    spaceTaken: 250_000_000,
    isOwned: false,
    isOriginalQuality: true,
    takesUpSpace: true,
  });

  const defaultCluster: SimilarityCluster = {
    clusterId: 1,
    best: bestItem,
    duplicates: [dupItem],
    all: [bestItem, dupItem],
    reclaimableBytes: 4_000_000,
  };

  const defaultPreview: DryRunPreview = overrides.previewResult ?? {
    source: 'library',
    filterDescription: 'exact duplicates',
    items: [bestItem, dupItem],
    totalCount: 2,
    totalBytes: 12_000_000,
    consumingCount: 2,
    consumingBytes: 12_000_000,
    clusters: [defaultCluster],
    elapsedMs: 4.2,
    fromLocalIndex: true,
  };

  const defaultAnalysis: StorageAnalysis = overrides.analysis ?? {
    totalItems: 250,
    enrichedItems: 240,
    totalSizeBytes: 1_500_000_000,
    consumingCount: 200,
    consumingBytes: 1_200_000_000,
    nonConsumingCount: 50,
    nonConsumingBytes: 300_000_000,
    originalQualityCount: 180,
    storageSaverCount: 70,
    videoCount: 30,
    videoBytes: 900_000_000,
    imageCount: 220,
    imageBytes: 600_000_000,
    livePhotoCount: 12,
    archivedCount: 18,
    favoriteCount: 44,
    topLargest: [bestItem, dupItem],
    quota: {
      totalUsed: 12_000_000_000,
      totalAvailable: 15_000_000_000,
      usedByGPhotos: 9_500_000_000,
    },
  };

  const defaultStats: IndexStats = overrides.stats ?? {
    account: 'tester@example.com',
    mediaCount: 250,
    enrichedCount: 240,
    albumCount: albums.length,
    hashCount: 120,
    lastFullSyncAt: Date.UTC(2025, 1, 1, 12, 0),
    lastDeltaSyncAt: Date.UTC(2025, 1, 2, 12, 0),
    newestTimestamp: Date.UTC(2025, 1, 2, 11, 0),
    oldestTimestamp: Date.UTC(2020, 0, 1, 0, 0),
    storageBackend: 'indexeddb',
  };

  const defaultForecast: QuotaForecastReport = overrides.forecast ?? {
    status: 'warning',
    totalUsedBytes: 12_000_000_000,
    totalAvailableBytes: 15_000_000_000,
    remainingBytes: 3_000_000_000,
    usedPercent: 80.0,
    monthlyBurnBytes: 750_000_000,
    allTimeMonthlyBytes: 500_000_000,
    trendDirection: 'accelerating',
    daysUntilFull: 122,
    projectedFillDate: '2026-10-15',
    monthlySeries: Array.from({ length: 12 }, (_, idx) => ({
      month: `2025-${String(idx + 1).padStart(2, '0')}`,
      bytes: (idx + 1) * 80_000_000,
      itemCount: 15 + idx,
      videoBytes: (idx + 1) * 50_000_000,
      photoBytes: (idx + 1) * 30_000_000,
    })),
    recommendations: [
      {
        recipeId: 'space-hogs',
        title: 'Space Hogs (>10 MB Consuming Quota)',
        description: 'Large consuming files',
        matchedCount: 14,
        reclaimableBytes: 1_500_000_000,
        extraRunwayMonths: 2.0,
        priority: 'high',
        suggestedAction: 'toNewAlbum',
      },
      {
        recipeId: 'exact-duplicates',
        title: 'Exact Duplicates',
        description: 'Duplicate files',
        matchedCount: 4,
        reclaimableBytes: 300_000_000,
        extraRunwayMonths: 0.4,
        priority: 'medium',
        suggestedAction: 'toTrash',
      },
    ],
    healthScore: {
      totalScore: 78,
      grade: 'C',
      dimensions: [
        { id: 'quota-runway', label: 'Quota Runway', score: 12, maxScore: 20, status: 'warn', detail: '122 days runway' },
        { id: 'duplicate-waste', label: 'Duplicate Waste', score: 16, maxScore: 20, status: 'good', detail: '4 duplicates' },
        { id: 'metadata-gps', label: 'GPS & Metadata', score: 17, maxScore: 20, status: 'good', detail: '85% GPS' },
        { id: 'upload-integrity', label: 'Upload Integrity', score: 19, maxScore: 20, status: 'good', detail: 'Clean uploads' },
        { id: 'shared-hygiene', label: 'Shared & Partner Hygiene', score: 14, maxScore: 20, status: 'warn', detail: '18% shared quota' },
      ],
    },
  };

  const defaultPreflight: MigrationPreflightReport = {
    totalItems: 250,
    enrichedCount: 240,
    enrichedPercent: 96,
    withFileNameCount: 245,
    withDescriptionCount: 140,
    withGpsCount: 210,
    withAlbumLinkCount: 180,
    albumCount: albums.length,
    warnings: ['10 items have not been enriched yet.'],
  };

  const defaultTakeoutReport: TakeoutReconciliationReport = {
    format: 'exiftool-json',
    totalInputEntries: 3,
    mismatches: [
      {
        entry: {
          fileName: 'IMG_BEST.jpg',
          timestampMs: Date.UTC(2022, 6, 4, 15, 30),
          timezoneOffsetSec: -14400,
          description: 'Beach sunset',
          sourceFormat: 'exiftool-json',
        },
        cloudItem: bestItem,
        matchConfidence: 'exact-filename',
        status: 'mismatch',
        deltaSec: -79_000_000,
        descriptionMissingInCloud: true,
        gpsMissingInCloud: true,
      },
    ],
    matched: [
      {
        entry: {
          fileName: 'IMG_DUP.jpg',
          timestampMs: dupItem.timestamp,
          sourceFormat: 'exiftool-json',
        },
        cloudItem: dupItem,
        matchConfidence: 'exact-filename',
        status: 'matched',
        deltaSec: 0,
      },
    ],
    ambiguous: [],
    unmatched: [
      {
        entry: {
          fileName: 'MISSING_9999.jpg',
          timestampMs: Date.UTC(2021, 0, 1),
          sourceFormat: 'exiftool-json',
        },
        matchConfidence: 'none',
        status: 'unmatched',
        reason: 'No matching filename in local index',
      },
    ],
    descriptionBackfillCandidates: [
      {
        entry: {
          fileName: 'IMG_BEST.jpg',
          timestampMs: Date.UTC(2022, 6, 4, 15, 30),
          description: 'Beach sunset',
          sourceFormat: 'exiftool-json',
        },
        cloudItem: bestItem,
        matchConfidence: 'exact-filename',
        status: 'mismatch',
        descriptionMissingInCloud: true,
      },
    ],
    gpsGapCount: 1,
    dateRestorePayload: {
      targetAccount: 'tester@example.com',
      items: [['dk_1', 'mk_1', 'IMG_BEST.jpg', Math.floor(Date.UTC(2022, 6, 4, 15, 30) / 1000), -14400]],
    },
  };

  const defaultMergePlan: DuplicateMergePlan = {
    clusters: [
      {
        clusterId: 1,
        winner: bestItem,
        losers: [dupItem],
        reclaimableBytes: 4_000_000,
        plannedDescription: 'Sunset over the bay',
        promoteFavorite: true,
        missingAlbumKeys: ['alb_1'],
        missingAlbumTitles: ['Vacation 2025'],
        notes: ['Fill empty winner caption', 'Promote favorite', 'Add winner to Vacation 2025'],
      },
    ],
    totalClusters: 1,
    totalLosers: 1,
    reclaimableBytes: 4_000_000,
    descriptionsToMerge: 1,
    favoritesToPromote: 1,
    albumLinksToAdd: 1,
    geoNotesCount: 0,
    datesToInherit: 0,
  };

  const defaultSharedAudit: SharedQuotaAuditReport = {
    totalLibraryConsumingBytes: 1_200_000_000,
    sharedAlbumConsumingCount: 2,
    sharedAlbumConsumingBytes: 258_000_000,
    nonOwnedConsumingCount: 1,
    nonOwnedConsumingBytes: 250_000_000,
    partnerSharedConsumingCount: 0,
    partnerSharedConsumingBytes: 0,
    estimatedStorageSaverReclaimBytes: 150_000_000,
    percentOfQuotaInShared: 21.5,
    albums: [
      {
        albumKey: 'alb_1',
        title: 'Vacation 2025',
        isShared: true,
        totalItems: 42,
        consumingCount: 2,
        consumingBytes: 258_000_000,
        nonOwnedConsumingCount: 1,
        nonOwnedConsumingBytes: 250_000_000,
        originalQualityConsumingBytes: 250_000_000,
        topOffenders: [sharedHogItem],
      },
      {
        albumKey: 'alb_3',
        title: 'Family Trip',
        isShared: true,
        totalItems: 88,
        consumingCount: 1,
        consumingBytes: 8_000_000,
        nonOwnedConsumingCount: 0,
        nonOwnedConsumingBytes: 0,
        originalQualityConsumingBytes: 8_000_000,
        topOffenders: [bestItem],
      },
    ],
    invisibleHogItems: [sharedHogItem, bestItem],
  };

  const mock = {
    api: {
      getItemInfo: vi.fn(async (mediaKey: string) => ({
        mediaKey,
        timestamp: Date.UTC(2023, 4, 1, 10, 0),
      })),
    },
    store: {
      getStats: vi.fn(async () => defaultStats),
      clearAccount: vi.fn(async () => undefined),
    },
    dateRestorer: {
      testOneItem: vi.fn(async (payload: DateRestorePayload, flipTimezone = false) => {
        const row = payload.items[0];
        const tz = flipTimezone ? -row[4] : row[4];
        return {
          row,
          before: { mediaKey: row[1], timestamp: Date.UTC(2023, 0, 1, 0, 0) },
          after: { mediaKey: row[1], timestamp: row[3] * 1000 },
          sent: { dedupKey: row[0], timestampSec: row[3], timezoneSec: tz },
        };
      }),
      runRestore: vi.fn(async (payload: DateRestorePayload): Promise<DateRestoreResult> => ({
        total: payload.items.length,
        applied: payload.items.length,
        failed: 0,
        skipped: 0,
        stopped: false,
        elapsedMs: 120,
        cursorIndex: payload.items.length,
      })),
      resetCheckpoint: vi.fn(async () => undefined),
    },
    get settings(): EngineSettings {
      return settings;
    },
    updateSettings: vi.fn((partial: Partial<EngineSettings>) => {
      settings = { ...settings, ...partial };
      return settings;
    }),
    isBusy: false,
    isRunning: false,
    stop: vi.fn(),
    syncIndex: vi.fn(async () => defaultStats),
    getAlbums: vi.fn(async () => albums),
    getStorageAnalysis: vi.fn(async () => defaultAnalysis),
    getQuotaForecast: vi.fn(async () => defaultForecast),
    getMigrationPreflight: vi.fn(async () => ({
      preflight: defaultPreflight,
      items: [bestItem, dupItem],
      albums,
    })),
    exportMigration: vi.fn(
      async (
        opts: Omit<MigrationExportOptions, 'account'> & { includeAlbumMembership?: boolean }
      ): Promise<MigrationExportResult & { immichSyncScript?: string }> => ({
        format: opts.format,
        fileName:
          opts.format === 'immich'
            ? 'gptb-immich-manifest.json'
            : opts.format === 'photoprism-exiftool'
              ? 'gptb-exiftool-sidecars.json'
              : opts.format === 'portable-csv'
                ? 'gptb-portable-index.csv'
                : 'gptb-portable-index.json',
        mimeType: opts.format === 'portable-csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
        content: '{}',
        assetCount: 250,
        albumCount: albums.length,
        preflight: defaultPreflight,
        ...(opts.format === 'immich' ? { immichSyncScript: '// immich sync script\n' } : {}),
      })
    ),
    reconcileTakeout: vi.fn(
      async (_rawText: string, _opts?: TakeoutReconcileOptions) => ({
        report: defaultTakeoutReport,
        warnings: [],
      })
    ),
    applyTakeoutReconciliation: vi.fn(
      async (
        report: TakeoutReconciliationReport,
        opts?: TakeoutApplyOptions
      ): Promise<TakeoutApplyResult> => ({
        datesApplied: opts?.canaryOnly ? 1 : report.mismatches.length,
        datesFailed: 0,
        datesSkipped: 0,
        descriptionsApplied: opts?.alsoBackfillDescriptions ? 1 : 0,
        descriptionsFailed: 0,
        stopped: false,
        canary: Boolean(opts?.canaryOnly),
        elapsedMs: 35,
      })
    ),
    planDuplicateMerge: vi.fn(
      async (_clusters?: readonly SimilarityCluster[], _opts?: DuplicateMergeOptions) => defaultMergePlan
    ),
    executeDuplicateMerge: vi.fn(
      async (plan: DuplicateMergePlan, opts?: DuplicateMergeOptions): Promise<DuplicateMergeResult> => ({
        plannedClusters: plan.totalClusters,
        processedClusters: opts?.canaryOnly ? 1 : plan.totalClusters,
        metadataUpgradedWinners: opts?.canaryOnly ? 1 : plan.totalClusters,
        albumLinksAdded: 1,
        favoritesPromoted: 1,
        descriptionsUpdated: 1,
        datesInherited: 0,
        trashedLosers: opts?.trashLosers ? 1 : 0,
        sparedLosers: opts?.trashLosers ? 0 : 1,
        failedClusters: 0,
        stopped: false,
        canary: Boolean(opts?.canaryOnly),
        elapsedMs: 42,
        outcomes: [],
      })
    ),
    auditSharedQuota: vi.fn(async () => defaultSharedAudit),
    exportAccountSnapshot: vi.fn(async () => ({
      schemaVersion: 'gptb-account-snapshot/1.0' as const,
      account: 'user@example.com',
      exportedAt: '2026-12-16T00:00:00.000Z',
      itemCount: 2,
      albumCount: 2,
      items: [bestItem, dupItem],
    })),
    diffAgainstAccount: vi.fn(async (): Promise<MultiAccountDiffReport> => ({
      primaryAccount: 'user@example.com',
      secondaryAccount: 'second@example.com',
      primaryCount: 2,
      secondaryCount: 2,
      onlyInPrimary: [],
      onlyInSecondary: [],
      inBoth: [
        {
          primary: bestItem,
          secondary: dupItem,
          matchConfidence: 'dedup-key',
          betterCopy: 'primary',
          reclaimableDuplicateBytes: 5_000_000,
          metadataGaps: ['caption'],
        },
      ],
      duplicateWasteBytes: 5_000_000,
      betterInSecondaryCount: 0,
      metadataGapCount: 1,
      elapsedMs: 4,
    })),
    analyzeBurstsAndRoi: vi.fn(async (_opts?: BurstTriageOptions): Promise<BurstRoiTriageReport> => ({
      totalItems: 2,
      totalConsumingBytes: 258_000_000,
      burstGroups: [
        {
          groupId: 1,
          startTimestamp: 1_700_000_000_000,
          endTimestamp: 1_700_000_002_000,
          spanSec: 2,
          keeper: bestItem,
          discardCandidates: [dupItem],
          all: [bestItem, dupItem],
          reclaimableBytes: 5_000_000,
        },
      ],
      totalBurstDiscardCount: 1,
      totalBurstReclaimBytes: 5_000_000,
      roiBuckets: [
        {
          id: 'burst-extras',
          label: 'Burst Shot Extras',
          description: 'Extra burst shots',
          items: [dupItem],
          itemCount: 1,
          reclaimableBytes: 5_000_000,
          bytesPerItem: 5_000_000,
          suggestedAction: 'toTrash',
        },
      ],
      paretoTop100Bytes: 258_000_000,
      paretoTop100Percent: 100,
      elapsedMs: 3,
    })),
    getPlaybooks: vi.fn(async () => [...BUILTIN_PLAYBOOKS]),
    saveCustomPlaybook: vi.fn(async (pb: AutomationPlaybook) => [...BUILTIN_PLAYBOOKS, pb]),
    simulatePlaybook: vi.fn(async (pb: AutomationPlaybook): Promise<PlaybookSimulationReport> => ({
      playbookId: pb.id,
      playbookName: pb.name,
      steps: pb.steps.map((s) => ({
        stepId: s.id,
        label: s.label,
        actionId: s.actionId,
        enabled: s.enabled,
        destructive: false,
        matchedCount: 2,
        affectedBytes: 10_000_000,
        consumingBytes: 10_000_000,
        filterDescription: 'Mock filter',
        elapsedMs: 1,
      })),
      totalMatchedAcrossSteps: pb.steps.length * 2,
      uniqueAffectedItems: 2,
      totalAffectedBytes: 10_000_000,
      destructiveSteps: 0,
      elapsedMs: 2,
    })),
    executePlaybook: vi.fn(async (pb: AutomationPlaybook, opts?: { canaryOnly?: boolean }): Promise<PlaybookExecutionResult> => ({
      playbookId: pb.id,
      playbookName: pb.name,
      canary: Boolean(opts?.canaryOnly),
      stopped: false,
      stepsExecuted: pb.steps.filter((s) => s.enabled).length,
      totalApplied: opts?.canaryOnly ? pb.steps.filter((s) => s.enabled).length : 6,
      totalFailed: 0,
      elapsedMs: 25,
      outcomes: [],
    })),
    preview: vi.fn(async (_source: Source, _filter: Filter) => defaultPreview),
    execute: vi.fn(async (opts: ActionExecutionOptions): Promise<JobSummary> => {
      return (
        overrides.executeResult ?? {
          actionId: opts.actionId,
          source: opts.source,
          matchedCount: opts.preloadedItems?.length ?? 2,
          appliedCount: opts.canaryOnly ? 1 : opts.preloadedItems?.length ?? 2,
          failedCount: 0,
          notProcessedCount: 0,
          stopped: false,
          canary: Boolean(opts.canaryOnly),
          elapsedMs: 45,
          failedKeys: [],
          notProcessedKeys: [],
        }
      );
    }),
  };

  return mock;
}

describe('Trusted Types & Static Security Source Guard (src/ui/)', () => {
  it('contains ZERO forbidden raw HTML or default TrustedTypes policy patterns across all src/ui/ files', () => {
    const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/ui');
    const files = collectTsFiles(uiDir);
    expect(files.length).toBeGreaterThanOrEqual(9);
    expect(files.some((f) => f.endsWith(`${path.sep}pro-tools-panel.ts`))).toBe(true);

    const forbidden: Array<{ label: string; regex: RegExp }> = [
      { label: 'innerHTML', regex: /\binnerHTML\b/ },
      { label: 'outerHTML', regex: /\bouterHTML\b/ },
      { label: 'insertAdjacentHTML', regex: /\binsertAdjacentHTML\b/ },
      { label: "createPolicy('default'", regex: /createPolicy\s*\(\s*['"`]default['"`]/ },
    ];

    const violations: string[] = [];
    for (const filePath of files) {
      const source = fs.readFileSync(filePath, 'utf8');
      for (const rule of forbidden) {
        if (rule.regex.test(source)) {
          violations.push(`${path.relative(uiDir, filePath)}: matched ${rule.label}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});

describe('RingLog', () => {
  it('handles 10,000 pushes within fixed capacity, exports valid JSONL, and coalesces listener notifications', async () => {
    const log = new RingLog(2000);
    const listener = vi.fn();
    const unsub = log.subscribe(listener);

    for (let i = 1; i <= 10_000; i += 1) {
      log.push(i % 2 === 0 ? 'info' : 'debug', `Message #${i}`);
    }

    // Coalesced: not called synchronously per push
    expect(listener).toHaveBeenCalledTimes(0);

    // Capacity strictly enforced at 2000
    expect(log.size).toBe(2000);
    const entries = log.entries();
    expect(entries).toHaveLength(2000);
    expect(entries[0].id).toBe(8001);
    expect(entries[0].message).toBe('Message #8001');
    expect(entries[1999].id).toBe(10_000);
    expect(entries[1999].message).toBe('Message #10000');

    // Coalesces all 10,000 pushes into 1 notification flush
    log.flushNow();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0]).toHaveLength(2000);

    // Valid JSONL export
    const jsonl = log.toJsonl();
    const lines = jsonl.split('\n');
    expect(lines).toHaveLength(2000);
    const firstParsed = JSON.parse(lines[0]) as { id: number; level: string; message: string; ts: number };
    expect(firstParsed.id).toBe(8001);
    expect(firstParsed.message).toBe('Message #8001');
    expect(typeof firstParsed.ts).toBe('number');

    // Plain text export
    expect(log.toPlainText()).toContain('[INFO] Message #10000');

    // Clear resets buffer
    log.clear();
    log.flushNow();
    expect(log.size).toBe(0);
    expect(log.entries()).toEqual([]);

    unsub();
    log.dispose();
  });
});

describe('dom-helpers', () => {
  it('builds safe DOM nodes, SVG icons, and formats bytes/durations/dates', () => {
    const container = el('div', { className: 'box', 'data-test': '1' }, el('span', undefined, 'Hello'), ' World');
    expect(container.className).toBe('box');
    expect(container.textContent).toBe('Hello World');

    const icon = svgIcon('M0 0h24v24H0z', 20);
    expect(icon.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(icon.querySelector('path')?.getAttribute('d')).toBe('M0 0h24v24H0z');

    const rect = svgEl('rect', { x: 4, y: 8, width: 12, height: 24 });
    expect(rect.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(rect.getAttribute('height')).toBe('24');

    clearChildren(container);
    expect(container.childNodes.length).toBe(0);

    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.50 KB');
    expect(formatBytes(10 * 1024 * 1024)).toBe('10.0 MB');
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe('2.00 GB');
    expect(formatBytes(undefined)).toBe('—');

    expect(formatDuration(83_000)).toBe('1:23');
    expect(formatDuration(8_000)).toBe('0:08');
    expect(formatDuration(3_661_000)).toBe('1:01:01');
    expect(formatDuration(undefined)).toBe('—');

    expect(formatDate(Date.UTC(2025, 5, 15, 12, 30))).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(formatDate(undefined)).toBe('—');
  });
});

describe('AlbumPicker', () => {
  it('filters albums via live search and supports Shared / Non-Shared / All / Clear buttons', () => {
    const onChange = vi.fn();
    const onRefresh = vi.fn();
    const picker = new AlbumPicker({ onChange, onRefresh });
    picker.setAlbums([
      { mediaKey: 'a1', title: 'Summer Vacation', itemCount: 10, isShared: true },
      { mediaKey: 'a2', title: 'Private Docs', itemCount: 5, isShared: false },
      { mediaKey: 'a3', title: 'Winter Trip', itemCount: 20, isShared: true },
    ]);

    expect(picker.element.querySelectorAll('[data-album-key]')).toHaveLength(3);

    // Search filters visible items
    const searchInput = picker.element.querySelector<HTMLInputElement>('[data-role="album-search"]')!;
    searchInput.value = 'vacation';
    searchInput.dispatchEvent(new Event('input'));
    const visible = picker.element.querySelectorAll('[data-album-key]');
    expect(visible).toHaveLength(1);
    expect(visible[0].getAttribute('data-album-key')).toBe('a1');

    // Clear search and test quick buttons
    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input'));

    picker.element.querySelector<HTMLButtonElement>('[data-album-action="shared"]')!.click();
    expect(picker.getSelectedKeys()).toEqual(['a1', 'a3']);

    picker.element.querySelector<HTMLButtonElement>('[data-album-action="non-shared"]')!.click();
    expect(picker.getSelectedKeys()).toEqual(['a2']);

    picker.element.querySelector<HTMLButtonElement>('[data-album-action="all"]')!.click();
    expect(picker.getSelectedKeys().sort()).toEqual(['a1', 'a2', 'a3']);

    picker.element.querySelector<HTMLButtonElement>('[data-album-action="clear"]')!.click();
    expect(picker.getSelectedKeys()).toEqual([]);

    picker.element.querySelector<HTMLButtonElement>('[data-album-action="refresh"]')!.click();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalled();
  });
});

describe('PreviewGrid', () => {
  it('paginates large result sets to 60 cards per page and renders cluster badges', () => {
    const grid = new PreviewGrid({ pageSize: 60 });
    const manyItems = Array.from({ length: 135 }, (_, idx) => makeMediaItem(idx + 1));

    grid.setPreview({
      source: 'library',
      filterDescription: 'All items',
      items: manyItems,
      totalCount: 135,
      totalBytes: 135 * 2_000_000,
      consumingCount: 135,
      consumingBytes: 135 * 2_000_000,
      elapsedMs: 3.1,
      fromLocalIndex: true,
    });

    expect(grid.element.querySelectorAll('.gptb-media-card')).toHaveLength(60);
    expect(grid.getTotalPages()).toBe(3);

    grid.element.querySelector<HTMLButtonElement>('[data-preview-action="next-page"]')!.click();
    expect(grid.element.querySelectorAll('.gptb-media-card')).toHaveLength(60);

    grid.element.querySelector<HTMLButtonElement>('[data-preview-action="next-page"]')!.click();
    expect(grid.element.querySelectorAll('.gptb-media-card')).toHaveLength(15);

    // Cluster rendering with KEEP BEST & DUPLICATE badges
    const best = makeMediaItem(1, { fileName: 'BEST.jpg', size: 6_000_000 });
    const dup = makeMediaItem(2, { fileName: 'DUP.jpg', size: 3_000_000, isDuplicate: true });
    grid.setPreview({
      source: 'library',
      filterDescription: 'exact duplicates',
      items: [best, dup],
      totalCount: 2,
      totalBytes: 9_000_000,
      consumingCount: 2,
      consumingBytes: 9_000_000,
      clusters: [{ clusterId: 1, best, duplicates: [dup], all: [best, dup], reclaimableBytes: 3_000_000 }],
      elapsedMs: 2.5,
      fromLocalIndex: true,
    });

    expect(grid.element.querySelector('[data-badge="keep-best"]')?.textContent).toBe('KEEP BEST');
    expect(grid.element.querySelector('[data-badge="duplicate"]')?.textContent).toBe('DUPLICATE');
    expect(grid.element.querySelector('[data-role="reclaimable-bytes"]')?.textContent).toContain('Reclaimable:');
    // Duplicates pre-selected by default, keeping best safe
    expect(Array.from(grid.getSelectedKeys())).toEqual(['mk_2']);
  });
});

describe('DateRestorerPanel', () => {
  it('checks account match, runs 1-item Canary comparison, and uses inline 2-step Arm & Confirm', async () => {
    const onTestCanary = vi.fn(async () => ({
      fileName: 'IMG_2022.jpg',
      mediaKey: 'mk_1',
      beforeTimestampMs: Date.UTC(2024, 0, 1, 0, 0),
      afterTimestampMs: Date.UTC(2022, 6, 4, 15, 30),
      timezoneSec: -14400,
      applied: true,
    }));
    const onRunRestore = vi.fn(async (): Promise<DateRestoreResult> => ({
      total: 1,
      applied: 1,
      failed: 0,
      skipped: 0,
      stopped: false,
      elapsedMs: 80,
      cursorIndex: 1,
    }));
    const onStop = vi.fn();
    const onResetCheckpoint = vi.fn();

    const panel = new DateRestorerPanel({
      getCurrentAccount: () => 'tester@example.com',
      onTestCanary,
      onRunRestore,
      onStop,
      onResetCheckpoint,
    });

    const payload: DateRestorePayload = {
      targetAccount: 'tester@example.com',
      items: [['dk_1', 'mk_1', 'IMG_2022.jpg', 1656948600, -14400]],
    };
    panel.loadPayload(payload, 'fixes.json');

    expect(panel.element.querySelector('[data-role="account-match"]')?.getAttribute('data-match')).toBe('match');

    // Run canary
    panel.element.querySelector<HTMLButtonElement>('[data-dr-action="canary"]')!.click();
    await vi.waitFor(() => {
      expect(panel.element.querySelector('[data-role="canary-comparison"]')).not.toBeNull();
    });
    expect(onTestCanary).toHaveBeenCalledWith(payload, false);

    // 2-step arm & confirm
    panel.element.querySelector<HTMLButtonElement>('[data-dr-action="arm"]')!.click();
    expect(panel.element.querySelector('[data-role="dr-confirm-banner"]')).not.toBeNull();
    panel.element.querySelector<HTMLButtonElement>('[data-dr-action="confirm-run"]')!.click();
    await vi.waitFor(() => {
      expect(onRunRestore).toHaveBeenCalledTimes(1);
    });
  });
});

describe('ToolboxApp Shadow DOM Integration', () => {
  let app: ToolboxApp | null = null;

  beforeEach(() => {
    document.body.replaceChildren();
    window.history.replaceState({}, '', '/');
    setSessionOverride(null);
  });

  afterEach(() => {
    app?.destroy();
    app = null;
    setSessionOverride(null);
    vi.restoreAllMocks();
  });

  it('mounts into Shadow DOM, toggles via FAB and gptb:toggle event, and renders all 6 tabs', () => {
    const navContainer = el('div', { className: 'J3TAe' });
    document.body.appendChild(navContainer);

    const core = createMockCore();
    app = new ToolboxApp(core as unknown as ToolboxCore, { version: '2.0.0', buildTarget: 'userscript' });
    app.mount();

    const host = document.getElementById('gptb-host');
    expect(host).not.toBeNull();
    expect(app.shadowRoot).not.toBeNull();
    expect(document.getElementById('gptb-nav-btn')).not.toBeNull();

    const shadow = app.shadowRoot!;
    const backdrop = shadow.querySelector<HTMLElement>('[data-role="backdrop"]')!;
    const fab = shadow.querySelector<HTMLButtonElement>('#gptb-fab')!;

    expect(backdrop.hidden).toBe(true);

    // Toggle via FAB
    fab.click();
    expect(backdrop.hidden).toBe(false);

    // Toggle closed via custom event
    window.dispatchEvent(new CustomEvent('gptb:toggle'));
    expect(backdrop.hidden).toBe(true);

    // Toggle open via custom event
    window.dispatchEvent(new CustomEvent('gptb:toggle'));
    expect(backdrop.hidden).toBe(false);

    // All 6 tabs rendered & switchable
    const tabButtons = shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect(tabButtons).toHaveLength(6);
    const tabIds = Array.from(tabButtons).map((b) => b.getAttribute('data-tab'));
    expect(tabIds).toEqual(['dashboard', 'filter', 'actions', 'pro', 'date-restorer', 'logs']);

    for (const tabId of tabIds) {
      shadow.querySelector<HTMLButtonElement>(`[data-tab="${tabId}"]`)!.click();
      expect(shadow.querySelector<HTMLElement>(`[data-panel="${tabId}"]`)!.hidden).toBe(false);
    }
  });

  it('receives gptb:toggle dispatched on unsafeWindow inside sandboxed userscript managers and cleans up on destroy', () => {
    const fakePageWin = new EventTarget() as unknown as Window;
    const prevUnsafe = (globalThis as unknown as { unsafeWindow?: Window }).unsafeWindow;
    (globalThis as unknown as { unsafeWindow?: Window }).unsafeWindow = fakePageWin;
    try {
      const core = createMockCore();
      app = new ToolboxApp(core as unknown as ToolboxCore, { version: '2.0.1', buildTarget: 'userscript' });
      app.mount();

      const backdrop = app.shadowRoot!.querySelector<HTMLElement>('[data-role="backdrop"]')!;
      expect(backdrop.hidden).toBe(true);

      // Dispatch on page unsafeWindow (not sandbox window) -> opens & closes drawer
      fakePageWin.dispatchEvent(new CustomEvent('gptb:toggle'));
      expect(backdrop.hidden).toBe(false);

      fakePageWin.dispatchEvent(new CustomEvent('gptb:toggle'));
      expect(backdrop.hidden).toBe(true);

      app.destroy();
      app = null;

      // After destroy, dispatching on unsafeWindow must be a no-op
      fakePageWin.dispatchEvent(new CustomEvent('gptb:toggle'));
      expect(backdrop.hidden).toBe(true);
    } finally {
      if (prevUnsafe === undefined) {
        delete (globalThis as unknown as { unsafeWindow?: Window }).unsafeWindow;
      } else {
        (globalThis as unknown as { unsafeWindow?: Window }).unsafeWindow = prevUnsafe;
      }
    }
  });

  it('switches sources, filters albums via AlbumPicker, runs Dry-Run preview with cluster badges, and executes inline 2-step confirmation without window.confirm', async () => {
    const confirmSpy = vi.fn(() => true);
    Object.defineProperty(window, 'confirm', { value: confirmSpy, configurable: true, writable: true });
    const core = createMockCore();
    app = new ToolboxApp(core as unknown as ToolboxCore);
    app.mount();
    app.open();

    const shadow = app.shadowRoot!;

    // Go to Filter & Preview tab
    shadow.querySelector<HTMLButtonElement>('[data-tab="filter"]')!.click();

    // All 7 sources rendered
    expect(shadow.querySelectorAll('[data-source]')).toHaveLength(7);

    // Switch source to trash and verify hint on Actions tab
    shadow.querySelector<HTMLButtonElement>('[data-source="trash"]')!.click();
    expect(shadow.querySelector('[data-source="trash"]')?.getAttribute('aria-pressed')).toBe('true');

    // Switch back to library, load albums via AlbumPicker Refresh, and filter by title
    shadow.querySelector<HTMLButtonElement>('[data-source="library"]')!.click();
    const firstPicker = shadow.querySelector<HTMLElement>('[data-component="album-picker"]')!;
    firstPicker.querySelector<HTMLButtonElement>('[data-album-action="refresh"]')!.click();

    await vi.waitFor(() => {
      expect(firstPicker.querySelectorAll('[data-album-key]')).toHaveLength(3);
    });

    const albumSearch = firstPicker.querySelector<HTMLInputElement>('[data-role="album-search"]')!;
    albumSearch.value = 'Tax';
    albumSearch.dispatchEvent(new Event('input'));
    expect(firstPicker.querySelectorAll('[data-album-key]')).toHaveLength(1);
    expect(firstPicker.querySelector('[data-album-key="alb_2"]')).not.toBeNull();

    // Enter human-friendly size filter and check active badge & live description
    const minSizeInput = shadow.querySelector<HTMLInputElement>('[data-filter="lowerBoundarySize"]')!;
    minSizeInput.value = '10MB';
    minSizeInput.dispatchEvent(new Event('input'));
    expect(shadow.querySelector('[data-role="active-filter-count"]')?.textContent).toBe('1 active');
    expect(shadow.querySelector('[data-role="live-filter-desc"]')?.textContent).toMatch(/size >= \d+(\.\d+)? MB/);

    // Run Dry-Run Preview
    shadow.querySelector<HTMLButtonElement>('[data-filter-action="preview"]')!.click();
    await vi.waitFor(() => {
      expect(core.preview).toHaveBeenCalledTimes(1);
      expect(shadow.querySelector('[data-stat="matched-count"]')?.textContent).toBe('2');
    });

    expect(shadow.querySelector('[data-stat="timing-source"]')?.textContent).toContain('4.2ms from local index');
    expect(shadow.querySelector('[data-badge="keep-best"]')?.textContent).toBe('KEEP BEST');
    expect(shadow.querySelector('[data-badge="duplicate"]')?.textContent).toBe('DUPLICATE');

    // Switch to Actions tab, verify all 17 actions, enable Canary, use inline 2-step Arm & Confirm
    shadow.querySelector<HTMLButtonElement>('[data-tab="actions"]')!.click();
    expect(shadow.querySelectorAll('[data-action-id]')).toHaveLength(17);

    shadow.querySelector<HTMLButtonElement>('[data-action-id="toTrash"]')!.click();
    const canaryToggle = shadow.querySelector<HTMLInputElement>('[data-role="canary-toggle"]')!;
    canaryToggle.checked = true;
    canaryToggle.dispatchEvent(new Event('change'));

    // Step 1: Arm
    shadow.querySelector<HTMLButtonElement>('[data-action-ctrl="arm"]')!.click();
    const confirmBanner = shadow.querySelector('[data-role="action-confirm-banner"]');
    expect(confirmBanner).not.toBeNull();
    expect(confirmBanner?.textContent).toContain('CANARY MODE ON');

    // Step 2: Confirm
    shadow.querySelector<HTMLButtonElement>('[data-action-ctrl="confirm"]')!.click();
    await vi.waitFor(() => {
      expect(core.execute).toHaveBeenCalledTimes(1);
    });

    const execArgs = core.execute.mock.calls[0][0];
    expect(execArgs.actionId).toBe('toTrash');
    expect(execArgs.canaryOnly).toBe(true);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('detects live /lockedfolder SPA route changes and enables the Locked Folder source automatically', () => {
    const core = createMockCore();
    app = new ToolboxApp(core as unknown as ToolboxCore);
    app.mount();
    app.open();

    const shadow = app.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('[data-tab="filter"]')!.click();

    const lockedBtn = shadow.querySelector<HTMLButtonElement>('[data-source="lockedFolder"]')!;
    expect(lockedBtn.disabled).toBe(true);
    expect(lockedBtn.getAttribute('data-locked-folder-available')).toBe('false');

    // Simulate SPA navigation to /lockedfolder
    window.history.pushState({}, '', '/lockedfolder');
    expect(lockedBtn.disabled).toBe(false);
    expect(lockedBtn.getAttribute('data-locked-folder-available')).toBe('true');

    // Clicking Locked Folder source succeeds while on /lockedfolder
    lockedBtn.click();
    expect(lockedBtn.getAttribute('aria-pressed')).toBe('true');

    // Navigating away disables Locked Folder and falls back safely to Library
    window.history.pushState({}, '', '/');
    expect(lockedBtn.disabled).toBe(true);
    expect(shadow.querySelector('[data-source="library"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('supports Smart Recipes click-to-filter and Logs & Settings management', () => {
    const core = createMockCore();
    app = new ToolboxApp(core as unknown as ToolboxCore);
    app.mount();
    app.open();

    const shadow = app.shadowRoot!;

    // Click first Smart Recipe on Dashboard -> switches to Filter & Preview with populated filter
    const firstRecipe = shadow.querySelector<HTMLButtonElement>('[data-recipe-id]')!;
    expect(firstRecipe).not.toBeNull();
    firstRecipe.click();
    expect(shadow.querySelector<HTMLElement>('[data-panel="filter"]')!.hidden).toBe(false);

    // Switch to Logs & Settings tab and update settings
    shadow.querySelector<HTMLButtonElement>('[data-tab="logs"]')!.click();
    const batchInput = shadow.querySelector<HTMLInputElement>('[data-setting="multiplexBatchSize"]')!;
    batchInput.value = '15';
    shadow.querySelector<HTMLButtonElement>('[data-settings-action="save"]')!.click();
    expect(core.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ multiplexBatchSize: 15 }));

    // Destroy cleans up DOM cleanly
    app.destroy();
    expect(document.getElementById('gptb-host')).toBeNull();
    app = null;
  });

  it('renders Dashboard Quota Forecast card, pure-SVG 12-month bar chart, Health Score, and Smart Recipe runway badges', async () => {
    const core = createMockCore();
    app = new ToolboxApp(core as unknown as ToolboxCore);
    app.mount();
    app.open();

    const shadow = app.shadowRoot!;

    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="forecast-card"]')).not.toBeNull();
    });

    const forecastCard = shadow.querySelector<HTMLElement>('[data-role="forecast-card"]')!;
    // Directly follows Quota Card
    const quotaCard = shadow.querySelector<HTMLElement>('[data-role="quota-card"]')!;
    expect(quotaCard.nextElementSibling).toBe(forecastCard);

    expect(forecastCard.textContent).toContain('/mo');
    expect(forecastCard.textContent).toContain('accelerating');
    expect(forecastCard.textContent).toContain('2026-10-15');
    expect(forecastCard.textContent).toContain('122 days');

    const healthScore = forecastCard.querySelector<HTMLElement>('[data-role="health-score"]')!;
    expect(healthScore.textContent).toContain('78/100 · Grade C');
    expect(forecastCard.querySelectorAll('.gptb-health-row')).toHaveLength(5);

    const chart = forecastCard.querySelector<SVGSVGElement>('[data-role="forecast-chart"]')!;
    expect(chart.tagName.toLowerCase()).toBe('svg');
    expect(chart.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(chart.querySelectorAll('rect')).toHaveLength(12);

    // Smart Recipe button receives impact & runway badge
    const spaceHogsBtn = shadow.querySelector<HTMLButtonElement>('[data-recipe-id="space-hogs"]')!;
    expect(spaceHogsBtn.textContent).toContain('+2 mo');
    expect(spaceHogsBtn.querySelector('[data-recipe-impact="space-hogs"]')).not.toBeNull();

    // Direct StorageDashboard unit check for Quota Full & Healthy fallbacks
    const dash = new StorageDashboard(SMART_RECIPES);
    dash.update(null, null, {
      ...(await core.getQuotaForecast()),
      status: 'full',
      daysUntilFull: 0,
      projectedFillDate: null,
    });
    expect(dash.element.querySelector('[data-role="forecast-card"]')?.textContent).toContain('No Fill Date');
    expect(dash.element.querySelector('[data-role="forecast-card"]')?.textContent).toContain('Quota Full');

    dash.update(null, null, {
      ...(await core.getQuotaForecast()),
      status: 'healthy',
      daysUntilFull: null,
      projectedFillDate: null,
    });
    expect(dash.element.querySelector('[data-role="forecast-card"]')?.textContent).toContain('Healthy');
  });

  it('switches across all 7 Pro Tools sub-sections and executes Migration, Takeout, Duplicate Merge, Shared Audit, Multi-Account, Burst Triage, and Playbooks flows', async () => {
    const confirmSpy = vi.fn(() => true);
    Object.defineProperty(window, 'confirm', { value: confirmSpy, configurable: true, writable: true });
    const core = createMockCore();
    const sampleTakeoutJson = JSON.stringify([
      { SourceFile: 'IMG_BEST.jpg', DateTimeOriginal: '2022:07:04 15:30:00' },
    ]);
    const sampleSecondary = JSON.stringify({
      schemaVersion: 'gptb-account-snapshot/1.0',
      account: 'second@example.com',
      exportedAt: '2026-12-16T00:00:00.000Z',
      itemCount: 1,
      albumCount: 0,
      items: [makeMediaItem(2)],
    });

    app = new ToolboxApp(core as unknown as ToolboxCore, {
      version: '3.0.0',
      sampleTakeoutProvider: () => sampleTakeoutJson,
      sampleSecondaryAccountProvider: () => sampleSecondary,
    });
    app.mount();
    app.open();

    const shadow = app.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('[data-tab="pro"]')!.click();
    expect(shadow.querySelector<HTMLElement>('[data-panel="pro"]')!.hidden).toBe(false);

    // Verify 7 sub-navigation pills
    const subPills = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[data-pro-section]')).map((b) =>
      b.getAttribute('data-pro-section')
    );
    expect(subPills).toEqual(['migration', 'takeout', 'dedup-merge', 'shared-audit', 'multi-account', 'burst-triage', 'playbooks']);

    // 1. Migration Bridge: Pre-Flight + Export Immich + Immich Script + ExifTool + CSV + JSON
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="migration-preflight"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="migration-preflight-card"]')?.textContent).toContain('96% enriched');
    });

    const includeAlbumsCb = shadow.querySelector<HTMLInputElement>('[data-pro-opt="include-albums"]')!;
    includeAlbumsCb.checked = true;
    includeAlbumsCb.dispatchEvent(new Event('change'));

    shadow.querySelector<HTMLButtonElement>('[data-pro-action="export-immich"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="migration-result"]')?.textContent).toContain('gptb-immich-manifest.json');
    });
    expect(core.exportMigration).toHaveBeenCalledWith(
      expect.objectContaining({ format: 'immich', includeAlbumMembership: true })
    );

    shadow.querySelector<HTMLButtonElement>('[data-pro-action="export-immich-script"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="migration-result"]')?.textContent).toContain('-album-sync.mjs');
    });

    shadow.querySelector<HTMLButtonElement>('[data-pro-action="export-exiftool"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="migration-result"]')?.textContent).toContain('gptb-exiftool-sidecars.json');
    });

    shadow.querySelector<HTMLButtonElement>('[data-pro-action="export-csv"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="migration-result"]')?.textContent).toContain('gptb-portable-index.csv');
    });

    shadow.querySelector<HTMLButtonElement>('[data-pro-action="export-json"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="migration-result"]')?.textContent).toContain('gptb-portable-index.json');
    });

    // 2. Takeout Reconciliation: Load Sample -> Diff -> Canary -> 2-step Arm & Confirm
    shadow.querySelector<HTMLButtonElement>('[data-pro-section="takeout"]')!.click();
    const sampleBtn = shadow.querySelector<HTMLButtonElement>('[data-pro-action="takeout-sample"]')!;
    expect(sampleBtn).not.toBeNull();
    sampleBtn.click();

    const takeoutText = shadow.querySelector<HTMLTextAreaElement>('[data-pro-input="takeout-text"]')!;
    expect(takeoutText.value).toBe(sampleTakeoutJson);

    const tolInput = shadow.querySelector<HTMLInputElement>('[data-pro-input="takeout-tolerance"]')!;
    expect(tolInput.value).toBe('60');

    const backfillCb = shadow.querySelector<HTMLInputElement>('[data-pro-opt="takeout-backfill-desc"]')!;
    backfillCb.checked = true;
    backfillCb.dispatchEvent(new Event('change'));

    shadow.querySelector<HTMLButtonElement>('[data-pro-action="takeout-diff"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="takeout-diff-summary"]')).not.toBeNull();
    });
    const diffSummary = shadow.querySelector('[data-role="takeout-diff-summary"]')!;
    expect(diffSummary.textContent).toContain('Mismatches');
    expect(diffSummary.textContent).toContain('IMG_BEST.jpg');

    // Canary apply
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="takeout-canary"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="takeout-result"]')?.textContent).toContain('Canary');
    });
    expect(core.applyTakeoutReconciliation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ canaryOnly: true, alsoBackfillDescriptions: true })
    );

    // Inline 2-step Arm -> Confirm
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="takeout-arm"]')!.click();
    const takeoutConfirm = shadow.querySelector<HTMLButtonElement>('[data-pro-action="takeout-confirm"]')!;
    expect(takeoutConfirm).not.toBeNull();
    takeoutConfirm.click();
    await vi.waitFor(() => {
      const resultText = shadow.querySelector('[data-role="takeout-result"]')?.textContent ?? '';
      expect(resultText).toContain('Complete');
      expect(resultText).not.toContain('Canary');
    });
    expect(core.applyTakeoutReconciliation).toHaveBeenCalledTimes(2);

    // 3. Duplicate Merge w/ Metadata Union: Plan -> Canary -> Arm & Confirm
    shadow.querySelector<HTMLButtonElement>('[data-pro-section="dedup-merge"]')!.click();
    const strategySelect = shadow.querySelector<HTMLSelectElement>('[data-pro-input="merge-strategy"]')!;
    strategySelect.value = 'concat-unique';
    strategySelect.dispatchEvent(new Event('change'));

    const mergeTrashCb = shadow.querySelector<HTMLInputElement>('[data-pro-opt="merge-trash"]')!;
    mergeTrashCb.checked = true;
    mergeTrashCb.dispatchEvent(new Event('change'));

    shadow.querySelector<HTMLButtonElement>('[data-pro-action="merge-plan"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="merge-plan-summary"]')).not.toBeNull();
    });
    const planSummary = shadow.querySelector('[data-role="merge-plan-summary"]')!;
    expect(planSummary.textContent).toContain('Clusters');
    expect(planSummary.textContent).toContain('IMG_BEST.jpg');

    // Canary (1 Cluster)
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="merge-canary"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="merge-result"]')?.textContent).toContain('Canary');
    });
    expect(core.executeDuplicateMerge).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ canaryOnly: true, trashLosers: true })
    );

    // Inline 2-step Arm -> Confirm
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="merge-arm"]')!.click();
    const mergeConfirm = shadow.querySelector<HTMLButtonElement>('[data-pro-action="merge-confirm"]')!;
    expect(mergeConfirm).not.toBeNull();
    mergeConfirm.click();
    await vi.waitFor(() => {
      const resultText = shadow.querySelector('[data-role="merge-result"]')?.textContent ?? '';
      expect(resultText).toContain('Complete');
      expect(resultText).not.toContain('Canary');
    });
    expect(core.executeDuplicateMerge).toHaveBeenCalledTimes(2);

    // 4. Partner & Shared Quota Audit: Run -> CSV -> Inspect jump to Filter & Preview
    shadow.querySelector<HTMLButtonElement>('[data-pro-section="shared-audit"]')!.click();
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="shared-audit-run"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="shared-audit-summary"]')).not.toBeNull();
    });
    const auditSummary = shadow.querySelector('[data-role="shared-audit-summary"]')!;
    expect(auditSummary.textContent).toContain('21.5%');
    expect(auditSummary.textContent).toContain('Vacation 2025');

    const albumRows = Array.from(auditSummary.querySelectorAll<HTMLElement>('[data-shared-album]')).map((r) =>
      r.getAttribute('data-shared-album')
    );
    expect(albumRows).toEqual(['alb_1', 'alb_3']);

    shadow.querySelector<HTMLButtonElement>('[data-pro-action="shared-audit-csv"]')!.click();

    // 5. Multi-Account Diff: Load Demo -> Compare -> CSV
    shadow.querySelector<HTMLButtonElement>('[data-pro-section="multi-account"]')!.click();
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="multi-load-demo"]')!.click();
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="multi-diff-run"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="multi-account-summary"]')?.textContent).toContain('In Both Accounts');
    });
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="multi-export-csv"]')!.click();

    // 6. Burst & ROI Triage: Run -> Export CSV
    shadow.querySelector<HTMLButtonElement>('[data-pro-section="burst-triage"]')!.click();
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="burst-run"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="burst-triage-summary"]')?.textContent).toContain('Burst Shot Extras');
    });
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="burst-export-csv"]')!.click();

    // 7. Automation Playbooks: Simulate -> Canary -> Arm & Confirm
    shadow.querySelector<HTMLButtonElement>('[data-pro-section="playbooks"]')!.click();
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="playbook-simulate"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="playbook-sim-summary"]')?.textContent).toContain('Unique Items');
    });
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="playbook-canary"]')!.click();
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="playbook-result"]')?.textContent).toContain('Canary');
    });
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="playbook-arm"]')!.click();
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="playbook-confirm"]')!.click();
    await vi.waitFor(() => {
      const txt = shadow.querySelector('[data-role="playbook-result"]')?.textContent ?? '';
      expect(txt).toContain('Complete');
      expect(txt).not.toContain('Canary');
    });

    // Switch back to shared-audit and test Inspect Hogs jump to Filter & Preview
    shadow.querySelector<HTMLButtonElement>('[data-pro-section="shared-audit"]')!.click();
    shadow.querySelector<HTMLButtonElement>('[data-pro-action="shared-audit-inspect"]')!.click();
    expect(shadow.querySelector<HTMLElement>('[data-panel="filter"]')!.hidden).toBe(false);
    expect(shadow.querySelector('[data-stat="matched-count"]')?.textContent).toBe('2');
    expect(confirmSpy).not.toHaveBeenCalled();
  });
});
