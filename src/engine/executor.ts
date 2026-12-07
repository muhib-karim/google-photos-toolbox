import {
  ApiRequestError,
  TaskStoppedError,
  isApiRejection,
} from '../api/batchexecute';
import type { PhotosApiClient } from '../api/client';
import type { LibraryIndexStore } from '../storage/idb-index';
import {
  DEFAULT_ENGINE_SETTINGS,
  type ActionId,
  type Album,
  type EngineSettings,
  type GeoEditParams,
  type ItemInfoExt,
  type JobCheckpoint,
  type JobSummary,
  type LogLevel,
  type MediaItem,
  type ProgressEvent,
  type Source,
} from '../types';
import { parseDateFromFilename } from './date-parser';

/**
 * Actions that do not mutate Google Photos state and therefore bypass
 * Trash / Locked Folder prep actions, checkpoints, and Wake Lock.
 */
export const READ_ONLY_ACTIONS: ReadonlySet<string> = new Set([
  'exportMetadata',
  'exportJson',
]);

/**
 * Shared circuit-breaker cap for consecutive API rejections without a single
 * successful batch/item during recursive bisection.
 */
export const MAX_REJECTIONS_WITHOUT_SUCCESS = 50;

/** Google Photos hard item limit per album before auto-overflow. */
export const ALBUM_MAX_ITEMS = 20_000;

/** Maximum album item keys sent in a single batched `QD9nKf` reorder RPC. */
export const ALBUM_ORDER_BATCH_SIZE = 500;

export interface PrepAction {
  id: ActionId;
  label: string;
}

/**
 * Determines whether a source requires a preparatory action before running
 * a mutating action (restoring from Trash or unlocking from Locked Folder).
 * Skips read-only actions and the preparatory action itself.
 */
export function getPrepAction(
  actionId: string,
  source: Source
): PrepAction | undefined {
  if (READ_ONLY_ACTIONS.has(actionId)) {
    return undefined;
  }
  if (source === 'trash') {
    if (actionId === 'restoreTrash') return undefined;
    return {
      id: 'restoreTrash',
      label: 'Restore from Trash',
    };
  }
  if (source === 'lockedFolder') {
    if (actionId === 'unLock') return undefined;
    return {
      id: 'unLock',
      label: 'Move out of Locked Folder',
    };
  }
  return undefined;
}

/**
 * Returns a user-facing hint when a source triggers automatic preparation
 * prior to mutating actions.
 */
export function getSourceActionHint(source: Source): string | undefined {
  if (source === 'trash') {
    return 'Items in Trash will be automatically restored to your library before mutating actions run.';
  }
  if (source === 'lockedFolder') {
    return 'Items in Locked Folder will be automatically moved out of Locked Folder before mutating actions run.';
  }
  return undefined;
}

function escapeCsvCell(value: unknown): string {
  if (value === undefined || value === null) return '';
  const str = String(value);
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

function formatIsoTimestamp(ms: number | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  try {
    return new Date(ms).toISOString();
  } catch {
    return '';
  }
}

const CSV_HEADERS = [
  'mediaKey',
  'dedupKey',
  'fileName',
  'timestamp',
  'takenISO',
  'creationTimestamp',
  'uploadedISO',
  'timezoneOffset',
  'size',
  'spaceTaken',
  'takesUpSpace',
  'isOriginalQuality',
  'resWidth',
  'resHeight',
  'duration',
  'isLivePhoto',
  'isArchived',
  'isFavorite',
  'isOwned',
  'isPartialUpload',
  'lat',
  'lng',
  'locationName',
  'descriptionShort',
  'descriptionFull',
  'sourceAlbumMediaKey',
  'sourceAlbumTitle',
] as const;

/**
 * Serializes `MediaItem[]` into an RFC 4180 compliant CSV string.
 */
export function buildMetadataCsv(items: MediaItem[]): string {
  const lines: string[] = [CSV_HEADERS.join(',')];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const coords = item.geoLocation?.coordinates;
    const lat = Array.isArray(coords) && coords.length >= 2 ? coords[0] : '';
    const lng = Array.isArray(coords) && coords.length >= 2 ? coords[1] : '';

    const row = [
      item.mediaKey,
      item.dedupKey,
      item.fileName ?? '',
      item.timestamp,
      formatIsoTimestamp(item.timestamp),
      item.creationTimestamp,
      formatIsoTimestamp(item.creationTimestamp),
      item.timezoneOffset ?? '',
      item.size ?? '',
      item.spaceTaken ?? '',
      item.takesUpSpace ?? '',
      item.isOriginalQuality ?? '',
      item.resWidth ?? '',
      item.resHeight ?? '',
      item.duration ?? '',
      item.isLivePhoto ?? '',
      item.isArchived ?? '',
      item.isFavorite ?? '',
      item.isOwned ?? '',
      item.isPartialUpload ?? '',
      lat,
      lng,
      item.geoLocation?.name ?? '',
      item.descriptionShort ?? '',
      item.descriptionFull ?? '',
      item.sourceAlbumMediaKey ?? '',
      item.sourceAlbumTitle ?? '',
    ];

    lines.push(row.map(escapeCsvCell).join(','));
  }

  return lines.join('\r\n');
}

/**
 * Serializes `MediaItem[]` into pretty-printed JSON.
 */
export function buildMetadataJson(items: MediaItem[]): string {
  return JSON.stringify(items, null, 2);
}

/**
 * Triggers a browser file download using a temporary Blob URL.
 * Safely no-ops in headless / Node test environments without a DOM.
 */
export function triggerBrowserDownload(
  fileName: string,
  content: string,
  mimeType: string
): void {
  if (
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return;
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';

  const parent = document.body ?? document.documentElement;
  parent?.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }
}

export interface WakeLockSentinelLike {
  readonly released?: boolean;
  release(): Promise<void>;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
  };
}

/**
 * Safely requests a Screen Wake Lock on supporting desktop & mobile browsers.
 * Returns `null` without throwing if unsupported or denied.
 */
export async function acquireWakeLock(): Promise<WakeLockSentinelLike | null> {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as unknown as NavigatorWithWakeLock;
  if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') {
    return null;
  }
  try {
    return await nav.wakeLock.request('screen');
  } catch {
    return null;
  }
}

/**
 * Safely releases a previously acquired Wake Lock sentinel.
 */
export async function releaseWakeLock(
  lock: WakeLockSentinelLike | null | undefined
): Promise<void> {
  if (!lock || lock.released) return;
  try {
    await lock.release();
  } catch {
    // Ignore errors when sentinel was already released by visibility change.
  }
}

export interface ActionExecutorDeps {
  api: PhotosApiClient;
  store?: LibraryIndexStore;
  settings?: Partial<EngineSettings>;
  account?: string;
  isActive?: () => boolean;
  onProgress?: (event: ProgressEvent) => void;
  onLog?: (level: LogLevel, message: string) => void;
}

export interface ActionExecutorRunParams {
  actionId: ActionId;
  source: Source;
  items: MediaItem[];
  targetAlbum?: Album;
  newTargetAlbumName?: string;
  geoParams?: GeoEditParams;
  canaryOnly?: boolean;
  preserveAlbumOrder?: boolean;
  checkpointId?: string;
  account?: string;
  settings?: Partial<EngineSettings>;
  isActive?: () => boolean;
  onProgress?: (event: ProgressEvent) => void;
  onLog?: (level: LogLevel, message: string) => void;
}

export interface OrderAlbumItemsOptions {
  batchSize?: number;
  isActive?: () => boolean;
  onProgress?: (current: number, total: number) => void;
  onLog?: (level: LogLevel, message: string) => void;
}

export interface OrderAlbumItemsResult {
  orderedCount: number;
  calls: number;
  stopped: boolean;
}

interface ExecutionState {
  rejectionsWithoutSuccess: number;
  capExceeded: boolean;
  stopped: boolean;
  appliedKeys: Set<string>;
  failedKeys: Set<string>;
  notProcessedKeys: Set<string>;
  completedCheckpointKeys: Set<string>;
  failedCheckpointKeys: Set<string>;
}

interface ChunkRunnerOptions<T> {
  items: T[];
  getKey: (item: T) => string;
  chunkSize: number;
  concurrency: number;
  state: ExecutionState;
  isActive: () => boolean;
  executeChunk: (chunk: T[]) => Promise<void>;
  onChunkSucceeded?: (chunk: T[]) => Promise<void> | void;
  onProgress?: (delta: number) => void;
  onLog?: (level: LogLevel, message: string) => void;
  label: string;
  recordAsApplied?: boolean;
  succeededKeysOut?: Set<string>;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isBisectableRejection(error: unknown): boolean {
  if (!isApiRejection(error)) return false;
  if (error instanceof ApiRequestError && error.retryable) return false;
  if (
    typeof error === 'object' &&
    error !== null &&
    'retryable' in error &&
    (error as { retryable?: unknown }).retryable === true
  ) {
    return false;
  }
  return true;
}

function splitIntoChunks<T>(items: T[], chunkSize: number): T[][] {
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
}

function getOverflowAlbumTitle(baseTitle: string, overflowStep: number): string {
  const trimmed = baseTitle.trim() || 'Album';
  const match = trimmed.match(/^(.*)\s+\((\d+)\)$/);
  if (match) {
    const root = match[1].trim() || 'Album';
    const baseNum = Number.parseInt(match[2], 10);
    return `${root} (${baseNum + overflowStep})`;
  }
  return `${trimmed} (${overflowStep + 1})`;
}

function formatExportTimestamp(): string {
  const now = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeTimezoneSeconds(rawOffset: number | undefined): number {
  if (typeof rawOffset !== 'number' || !Number.isFinite(rawOffset)) return 0;
  // Google Photos MediaItem.timezoneOffset is in milliseconds (e.g., 3600000 for +01:00),
  // whereas DaSgWe expects seconds (<= 86400). Convert ms -> sec when magnitude > 86400.
  if (Math.abs(rawOffset) > 86_400) {
    return Math.round(rawOffset / 1000);
  }
  return Math.round(rawOffset);
}

/**
 * Executes bulk Google Photos mutations with bounded concurrency, recursive
 * bisection on API rejections, shared rejection circuit-breaker, resumable
 * IndexedDB checkpoints, 20k album auto-overflow, batched `QD9nKf` ordering,
 * multiplexed per-item RPCs, and canary mode.
 */
export class ActionExecutor {
  private readonly api: PhotosApiClient;
  private readonly store?: LibraryIndexStore;
  private readonly defaultSettings: EngineSettings;
  private readonly defaultAccount: string;
  private readonly defaultIsActive: () => boolean;
  private readonly defaultOnProgress?: (event: ProgressEvent) => void;
  private readonly defaultOnLog?: (level: LogLevel, message: string) => void;

  constructor(deps: ActionExecutorDeps) {
    this.api = deps.api;
    this.store = deps.store;
    this.defaultSettings = { ...DEFAULT_ENGINE_SETTINGS, ...deps.settings };
    this.defaultAccount = deps.account ?? 'default';
    this.defaultIsActive = deps.isActive ?? (() => true);
    this.defaultOnProgress = deps.onProgress;
    this.defaultOnLog = deps.onLog;
  }

  /**
   * Batches `QD9nKf` (`setAlbumItemOrder`) in chunks of up to 500 keys using
   * `insertAfter` chaining rather than one RPC per item.
   */
  async orderAlbumItems(
    albumMediaKey: string,
    orderedItemKeys: string[],
    options?: OrderAlbumItemsOptions
  ): Promise<OrderAlbumItemsResult> {
    if (orderedItemKeys.length <= 1) {
      return { orderedCount: orderedItemKeys.length, calls: 0, stopped: false };
    }

    const batchSize = Math.max(
      1,
      Math.min(ALBUM_ORDER_BATCH_SIZE, options?.batchSize ?? ALBUM_ORDER_BATCH_SIZE)
    );
    const isActive = options?.isActive ?? this.defaultIsActive;
    const onLog = options?.onLog ?? this.defaultOnLog;

    let calls = 0;
    let orderedCount = 0;
    let insertAfter: string | undefined;

    for (let offset = 0; offset < orderedItemKeys.length; offset += batchSize) {
      if (!isActive()) {
        onLog?.('warn', `Album ordering stopped after ${orderedCount}/${orderedItemKeys.length} items.`);
        return { orderedCount, calls, stopped: true };
      }

      const chunk = orderedItemKeys.slice(offset, offset + batchSize);
      await this.api.setAlbumItemOrder(albumMediaKey, chunk, insertAfter ?? null);
      calls++;
      orderedCount += chunk.length;
      insertAfter = chunk[chunk.length - 1];
      options?.onProgress?.(orderedCount, orderedItemKeys.length);
    }

    onLog?.(
      'info',
      `Ordered ${orderedCount} album items in ${calls} batched QD9nKf RPC call${calls === 1 ? '' : 's'}.`
    );
    return { orderedCount, calls, stopped: false };
  }

  /**
   * Executes an action on the provided `items`.
   */
  async execute(params: ActionExecutorRunParams): Promise<JobSummary> {
    const startMs = Date.now();
    const { actionId, source } = params;
    const settings: EngineSettings = {
      ...this.defaultSettings,
      ...params.settings,
    };
    const account = params.account ?? this.defaultAccount;
    const isActive = params.isActive ?? this.defaultIsActive;
    const onProgress = params.onProgress ?? this.defaultOnProgress;
    const onLog = params.onLog ?? this.defaultOnLog;
    const canary = Boolean(params.canaryOnly);

    const matchedCount = params.items.length;
    const initialWorkingItems =
      canary && params.items.length > 0 ? [params.items[0]] : [...params.items];

    if (initialWorkingItems.length === 0) {
      return {
        actionId,
        source,
        matchedCount: 0,
        appliedCount: 0,
        failedCount: 0,
        notProcessedCount: 0,
        stopped: false,
        canary,
        elapsedMs: Date.now() - startMs,
        failedKeys: [],
        notProcessedKeys: [],
      };
    }

    // Read-only export actions bypass Trash/Locked prep and checkpoints.
    if (READ_ONLY_ACTIONS.has(actionId)) {
      return this.executeExportAction(
        actionId,
        source,
        initialWorkingItems,
        matchedCount,
        canary,
        startMs,
        onProgress,
        onLog
      );
    }

    const state: ExecutionState = {
      rejectionsWithoutSuccess: 0,
      capExceeded: false,
      stopped: false,
      appliedKeys: new Set<string>(),
      failedKeys: new Set<string>(),
      notProcessedKeys: new Set<string>(),
      completedCheckpointKeys: new Set<string>(),
      failedCheckpointKeys: new Set<string>(),
    };

    // Load checkpoint if configured (skip checkpointing in canary mode).
    const useCheckpoint = Boolean(this.store && params.checkpointId && !canary);
    let checkpointCreatedAt = startMs;
    let workItems = initialWorkingItems;

    if (useCheckpoint && this.store && params.checkpointId) {
      const existing = await this.store.getCheckpoint(params.checkpointId);
      if (existing && existing.actionId === actionId && existing.source === source) {
        checkpointCreatedAt = existing.createdAt;
        for (const k of existing.completedKeys) {
          state.completedCheckpointKeys.add(k);
        }
        const beforeLen = workItems.length;
        workItems = workItems.filter(
          (item) => !state.completedCheckpointKeys.has(item.mediaKey)
        );
        const skipped = beforeLen - workItems.length;
        if (skipped > 0) {
          onLog?.(
            'info',
            `Resumed checkpoint "${params.checkpointId}": skipping ${skipped} already-completed item${skipped === 1 ? '' : 's'}.`
          );
        }
      }
    }

    const persistCheckpoint = async (): Promise<void> => {
      if (!useCheckpoint || !this.store || !params.checkpointId) return;
      const checkpoint: JobCheckpoint = {
        id: params.checkpointId,
        account,
        actionId,
        source,
        createdAt: checkpointCreatedAt,
        updatedAt: Date.now(),
        totalKeys: initialWorkingItems.length,
        completedKeys: Array.from(state.completedCheckpointKeys),
        failedKeys: Array.from(state.failedCheckpointKeys),
        cursorIndex: state.completedCheckpointKeys.size,
      };
      await this.store.saveCheckpoint(checkpoint);
    };

    let progressProcessed = 0;
    const totalToProcess = workItems.length;
    const reportProgress = (delta: number, message: string): void => {
      progressProcessed += delta;
      const elapsedMs = Date.now() - startMs;
      const itemsPerSec =
        elapsedMs > 0 ? Math.round((progressProcessed / elapsedMs) * 1000) : undefined;
      onProgress?.({
        phase: 'action',
        current: Math.min(progressProcessed, totalToProcess),
        total: totalToProcess,
        message,
        elapsedMs,
        itemsPerSec,
      });
    };

    if (workItems.length === 0) {
      return this.buildSummary(actionId, source, matchedCount, canary, startMs, state);
    }

    // Check stop before prep or main action.
    if (!isActive()) {
      state.stopped = true;
      for (const item of workItems) {
        state.notProcessedKeys.add(item.mediaKey);
      }
      return this.buildSummary(actionId, source, matchedCount, canary, startMs, state);
    }

    // Run preparatory action if source is Trash or Locked Folder.
    const prep = getPrepAction(actionId, source);
    if (prep) {
      onLog?.(
        'info',
        `Running preparatory action "${prep.label}" on ${workItems.length} item${workItems.length === 1 ? '' : 's'}...`
      );
      const prepSucceeded = new Set<string>();
      const prepChunkSize =
        prep.id === 'unLock' ? settings.lockedFolderOpSize : settings.operationSize;

      await this.runConcurrentChunks({
        items: workItems,
        getKey: (item) => item.mediaKey,
        chunkSize: prepChunkSize,
        concurrency: settings.maxConcurrentBatchApiReq,
        state,
        isActive,
        executeChunk: async (chunk) => {
          const dedupKeys = chunk.map((item) => item.dedupKey);
          if (prep.id === 'restoreTrash') {
            await this.api.restoreFromTrash(dedupKeys);
          } else {
            await this.api.removeFromLockedFolder(dedupKeys);
          }
        },
        onLog,
        label: `Prep (${prep.label})`,
        recordAsApplied: false,
        succeededKeysOut: prepSucceeded,
      });

      // Only items whose prep succeeded proceed to the main action.
      workItems = workItems.filter((item) => prepSucceeded.has(item.mediaKey));

      if (workItems.length === 0 || state.stopped || state.capExceeded || !isActive()) {
        if (!isActive()) state.stopped = true;
        for (const item of workItems) {
          if (!state.appliedKeys.has(item.mediaKey) && !state.failedKeys.has(item.mediaKey)) {
            state.notProcessedKeys.add(item.mediaKey);
          }
        }
        await persistCheckpoint();
        return this.buildSummary(actionId, source, matchedCount, canary, startMs, state);
      }
    }

    // Dispatch main action.
    switch (actionId) {
      case 'toTrash':
      case 'restoreTrash':
      case 'toArchive':
      case 'unArchive':
      case 'toFavorite':
      case 'unFavorite':
      case 'lock':
      case 'unLock':
      case 'deleteGeoData':
      case 'setGeoData': {
        await this.executeSimpleBatchAction({
          actionId,
          workItems,
          geoParams: params.geoParams,
          settings,
          state,
          isActive,
          onChunkSucceeded: persistCheckpoint,
          onProgress: (delta) => reportProgress(delta, `${actionId}`),
          onLog,
        });
        break;
      }

      case 'toExistingAlbum':
      case 'toNewAlbum': {
        await this.executeAlbumAddAction({
          actionId,
          workItems,
          targetAlbum: params.targetAlbum,
          newTargetAlbumName: params.newTargetAlbumName,
          preserveAlbumOrder: Boolean(params.preserveAlbumOrder),
          settings,
          state,
          isActive,
          onChunkSucceeded: persistCheckpoint,
          onProgress: (delta) => reportProgress(delta, `${actionId}`),
          onLog,
        });
        break;
      }

      case 'removeFromAlbum': {
        await this.executeRemoveFromAlbum({
          workItems,
          fallbackAlbum: params.targetAlbum,
          settings,
          state,
          isActive,
          onChunkSucceeded: persistCheckpoint,
          onProgress: (delta) => reportProgress(delta, 'removeFromAlbum'),
          onLog,
        });
        break;
      }

      case 'copyDescFromOther': {
        await this.executeCopyDescFromOther({
          workItems,
          settings,
          state,
          isActive,
          onChunkSucceeded: persistCheckpoint,
          onProgress: (delta) => reportProgress(delta, 'copyDescFromOther'),
          onLog,
        });
        break;
      }

      case 'setDateFromFilename': {
        await this.executeSetDateFromFilename({
          workItems,
          settings,
          state,
          isActive,
          onChunkSucceeded: persistCheckpoint,
          onProgress: (delta) => reportProgress(delta, 'setDateFromFilename'),
          onLog,
        });
        break;
      }

      default: {
        throw new Error(`Unsupported action: ${String(actionId)}`);
      }
    }

    return this.buildSummary(actionId, source, matchedCount, canary, startMs, state);
  }

  private executeExportAction(
    actionId: ActionId,
    source: Source,
    workingItems: MediaItem[],
    matchedCount: number,
    canary: boolean,
    startMs: number,
    onProgress?: (event: ProgressEvent) => void,
    onLog?: (level: LogLevel, message: string) => void
  ): JobSummary {
    const stamp = formatExportTimestamp();
    if (actionId === 'exportJson') {
      const content = buildMetadataJson(workingItems);
      const fileName = `google-photos-metadata-${stamp}.json`;
      triggerBrowserDownload(fileName, content, 'application/json;charset=utf-8');
      onLog?.('success', `Exported ${workingItems.length} item(s) to ${fileName}.`);
    } else {
      const content = buildMetadataCsv(workingItems);
      const fileName = `google-photos-metadata-${stamp}.csv`;
      triggerBrowserDownload(fileName, content, 'text/csv;charset=utf-8');
      onLog?.('success', `Exported ${workingItems.length} item(s) to ${fileName}.`);
    }

    const elapsedMs = Date.now() - startMs;
    onProgress?.({
      phase: 'action',
      current: workingItems.length,
      total: workingItems.length,
      message: `Exported ${workingItems.length} items`,
      elapsedMs,
    });

    return {
      actionId,
      source,
      matchedCount,
      appliedCount: workingItems.length,
      failedCount: 0,
      notProcessedCount: 0,
      stopped: false,
      canary,
      elapsedMs,
      failedKeys: [],
      notProcessedKeys: [],
    };
  }

  private async executeSimpleBatchAction(opts: {
    actionId: ActionId;
    workItems: MediaItem[];
    geoParams?: GeoEditParams;
    settings: EngineSettings;
    state: ExecutionState;
    isActive: () => boolean;
    onChunkSucceeded: () => Promise<void>;
    onProgress: (delta: number) => void;
    onLog?: (level: LogLevel, message: string) => void;
  }): Promise<void> {
    const { actionId, workItems, geoParams, settings, state, isActive, onChunkSucceeded, onProgress, onLog } = opts;

    if (actionId === 'setGeoData' && !geoParams) {
      throw new Error('setGeoData requires geoParams.');
    }

    const chunkSize =
      actionId === 'lock' || actionId === 'unLock'
        ? settings.lockedFolderOpSize
        : settings.operationSize;

    await this.runConcurrentChunks({
      items: workItems,
      getKey: (item) => item.mediaKey,
      chunkSize,
      concurrency: settings.maxConcurrentBatchApiReq,
      state,
      isActive,
      executeChunk: async (chunk) => {
        const dedupKeys = chunk.map((item) => item.dedupKey);
        switch (actionId) {
          case 'toTrash':
            await this.api.moveItemsToTrash(dedupKeys);
            break;
          case 'restoreTrash':
            await this.api.restoreFromTrash(dedupKeys);
            break;
          case 'toArchive':
            await this.api.setArchive(dedupKeys, true);
            break;
          case 'unArchive':
            await this.api.setArchive(dedupKeys, false);
            break;
          case 'toFavorite':
            await this.api.setFavorite(dedupKeys, true);
            break;
          case 'unFavorite':
            await this.api.setFavorite(dedupKeys, false);
            break;
          case 'lock':
            await this.api.moveToLockedFolder(dedupKeys);
            break;
          case 'unLock':
            await this.api.removeFromLockedFolder(dedupKeys);
            break;
          case 'deleteGeoData':
            await this.api.deleteItemGeoData(dedupKeys);
            break;
          case 'setGeoData': {
            if (!geoParams) throw new Error('setGeoData requires geoParams.');
            await this.api.setItemGeoData(
              dedupKeys,
              geoParams.center,
              geoParams.visible1,
              geoParams.visible2,
              geoParams.scale,
              geoParams.gMapsPlaceId
            );
            break;
          }
          default:
            throw new Error(`Unexpected batch action: ${actionId}`);
        }
      },
      onChunkSucceeded,
      onProgress,
      onLog,
      label: actionId,
    });
  }

  private async executeAlbumAddAction(opts: {
    actionId: 'toExistingAlbum' | 'toNewAlbum';
    workItems: MediaItem[];
    targetAlbum?: Album;
    newTargetAlbumName?: string;
    preserveAlbumOrder: boolean;
    settings: EngineSettings;
    state: ExecutionState;
    isActive: () => boolean;
    onChunkSucceeded: () => Promise<void>;
    onProgress: (delta: number) => void;
    onLog?: (level: LogLevel, message: string) => void;
  }): Promise<void> {
    const {
      actionId,
      workItems,
      targetAlbum,
      newTargetAlbumName,
      preserveAlbumOrder,
      settings,
      state,
      isActive,
      onChunkSucceeded,
      onProgress,
      onLog,
    } = opts;

    if (actionId === 'toNewAlbum' && !isNonEmptyString(newTargetAlbumName)) {
      throw new Error('toNewAlbum requires a non-empty newTargetAlbumName.');
    }
    if (actionId === 'toExistingAlbum' && !isNonEmptyString(targetAlbum?.mediaKey)) {
      throw new Error('toExistingAlbum requires targetAlbum with a valid mediaKey.');
    }

    const baseTitle =
      actionId === 'toNewAlbum'
        ? (newTargetAlbumName as string).trim()
        : (targetAlbum?.title?.trim() || 'Album');

    // Partition items into <= 20,000-item album buckets.
    interface AlbumSegment {
      albumMediaKey?: string;
      title: string;
      isShared: boolean;
      items: MediaItem[];
    }

    const segments: AlbumSegment[] = [];
    let offset = 0;
    let overflowStep = 0;

    if (actionId === 'toExistingAlbum' && targetAlbum) {
      const existingCount = Math.max(0, targetAlbum.itemCount ?? 0);
      const remainingCapacity = Math.max(0, ALBUM_MAX_ITEMS - existingCount);
      if (remainingCapacity > 0) {
        const firstSlice = workItems.slice(0, remainingCapacity);
        segments.push({
          albumMediaKey: targetAlbum.mediaKey,
          title: baseTitle,
          isShared: Boolean(targetAlbum.isShared),
          items: firstSlice,
        });
        offset = firstSlice.length;
      }
      overflowStep = 1;
    }

    while (offset < workItems.length) {
      const slice = workItems.slice(offset, offset + ALBUM_MAX_ITEMS);
      const title =
        actionId === 'toNewAlbum' && overflowStep === 0
          ? baseTitle
          : getOverflowAlbumTitle(baseTitle, overflowStep);
      segments.push({
        title,
        isShared: false,
        items: slice,
      });
      offset += slice.length;
      overflowStep++;
    }

    for (let segIdx = 0; segIdx < segments.length; segIdx++) {
      const segment = segments[segIdx];

      if (!isActive() || state.stopped || state.capExceeded) {
        if (!isActive()) state.stopped = true;
        for (let r = segIdx; r < segments.length; r++) {
          for (const item of segments[r].items) {
            if (!state.appliedKeys.has(item.mediaKey) && !state.failedKeys.has(item.mediaKey)) {
              state.notProcessedKeys.add(item.mediaKey);
            }
          }
        }
        break;
      }

      let albumMediaKey = segment.albumMediaKey;
      if (!albumMediaKey) {
        onLog?.('info', `Creating album "${segment.title}" for ${segment.items.length} item(s)...`);
        albumMediaKey = await this.api.createAlbum(segment.title);
      }

      if (!isActive()) {
        state.stopped = true;
        for (let r = segIdx; r < segments.length; r++) {
          for (const item of segments[r].items) {
            if (!state.appliedKeys.has(item.mediaKey) && !state.failedKeys.has(item.mediaKey)) {
              state.notProcessedKeys.add(item.mediaKey);
            }
          }
        }
        break;
      }

      const returnedKeyByItem = new Map<string, string>();

      await this.runConcurrentChunks({
        items: segment.items,
        getKey: (item) => item.mediaKey,
        chunkSize: settings.operationSize,
        concurrency: settings.maxConcurrentBatchApiReq,
        state,
        isActive,
        executeChunk: async (chunk) => {
          const mediaKeys = chunk.map((item) => item.mediaKey);
          const result = segment.isShared
            ? await this.api.addItemsToSharedAlbum(mediaKeys, albumMediaKey)
            : await this.api.addItemsToAlbum(mediaKeys, albumMediaKey);

          if (Array.isArray(result) && result.length === chunk.length) {
            for (let i = 0; i < chunk.length; i++) {
              const returnedKey = result[i];
              if (typeof returnedKey === 'string' && returnedKey.length > 0) {
                returnedKeyByItem.set(chunk[i].mediaKey, returnedKey);
              }
            }
          }
        },
        onChunkSucceeded,
        onProgress,
        onLog,
        label: `${actionId} (${segment.title})`,
      });

      if (preserveAlbumOrder && isActive() && !state.stopped && !state.capExceeded) {
        const appliedSegmentItems = segment.items.filter((item) =>
          state.appliedKeys.has(item.mediaKey)
        );
        if (appliedSegmentItems.length > 1) {
          let orderedKeys: string[];
          if (returnedKeyByItem.size === appliedSegmentItems.length) {
            orderedKeys = appliedSegmentItems.map(
              (item) => returnedKeyByItem.get(item.mediaKey) ?? item.mediaKey
            );
          } else {
            orderedKeys = await this.resolveAlbumScopedOrderKeys(
              albumMediaKey,
              appliedSegmentItems,
              isActive
            );
          }

          if (orderedKeys.length > 1 && isActive()) {
            const orderRes = await this.orderAlbumItems(albumMediaKey, orderedKeys, {
              isActive,
              onLog,
            });
            if (orderRes.stopped) {
              state.stopped = true;
            }
          }
        }
      }
    }
  }

  private async resolveAlbumScopedOrderKeys(
    albumMediaKey: string,
    desiredItems: MediaItem[],
    isActive: () => boolean
  ): Promise<string[]> {
    const dedupToAlbumKey = new Map<string, string>();
    let pageId: string | undefined;

    try {
      do {
        if (!isActive()) break;
        const page = await this.api.getAlbumPage(albumMediaKey, pageId ?? null);
        if (page?.items) {
          for (const albumItem of page.items) {
            if (albumItem.dedupKey && albumItem.mediaKey && !dedupToAlbumKey.has(albumItem.dedupKey)) {
              dedupToAlbumKey.set(albumItem.dedupKey, albumItem.mediaKey);
            }
          }
        }
        pageId = page?.nextPageId;
      } while (pageId);
    } catch {
      // Fallback to original mediaKeys if album page fetch is unavailable.
    }

    return desiredItems.map(
      (item) => dedupToAlbumKey.get(item.dedupKey) ?? item.mediaKey
    );
  }

  private async executeRemoveFromAlbum(opts: {
    workItems: MediaItem[];
    fallbackAlbum?: Album;
    settings: EngineSettings;
    state: ExecutionState;
    isActive: () => boolean;
    onChunkSucceeded: () => Promise<void>;
    onProgress: (delta: number) => void;
    onLog?: (level: LogLevel, message: string) => void;
  }): Promise<void> {
    const {
      workItems,
      fallbackAlbum,
      settings,
      state,
      isActive,
      onChunkSucceeded,
      onProgress,
      onLog,
    } = opts;

    interface AlbumGroup {
      albumMediaKey: string;
      isShared: boolean;
      items: MediaItem[];
    }

    const groups = new Map<string, AlbumGroup>();

    for (const item of workItems) {
      const albumMediaKey = item.sourceAlbumMediaKey ?? fallbackAlbum?.mediaKey;
      if (!albumMediaKey) {
        state.failedKeys.add(item.mediaKey);
        state.failedCheckpointKeys.add(item.mediaKey);
        onLog?.(
          'warn',
          `removeFromAlbum: item ${item.mediaKey} has no sourceAlbumMediaKey; skipping.`
        );
        continue;
      }

      const isShared =
        item.sourceAlbumIsShared !== undefined
          ? item.sourceAlbumIsShared
          : Boolean(fallbackAlbum?.isShared);

      let group = groups.get(albumMediaKey);
      if (!group) {
        group = { albumMediaKey, isShared, items: [] };
        groups.set(albumMediaKey, group);
      } else if (isShared) {
        group.isShared = true;
      }
      group.items.push(item);
    }

    const groupList = Array.from(groups.values());
    for (let i = 0; i < groupList.length; i++) {
      const group = groupList[i];
      if (!isActive() || state.stopped || state.capExceeded) {
        if (!isActive()) state.stopped = true;
        for (let r = i; r < groupList.length; r++) {
          for (const item of groupList[r].items) {
            if (!state.appliedKeys.has(item.mediaKey) && !state.failedKeys.has(item.mediaKey)) {
              state.notProcessedKeys.add(item.mediaKey);
            }
          }
        }
        break;
      }

      await this.runConcurrentChunks({
        items: group.items,
        getKey: (item) => item.mediaKey,
        chunkSize: settings.operationSize,
        concurrency: settings.maxConcurrentBatchApiReq,
        state,
        isActive,
        executeChunk: async (chunk) => {
          // Album-scoped mediaKeys are required by both ycV3Nd and LjmOue.
          const albumItemMediaKeys = chunk.map((item) => item.mediaKey);
          if (group.isShared) {
            await this.api.removeItemsFromSharedAlbum(
              group.albumMediaKey,
              albumItemMediaKeys
            );
          } else {
            await this.api.removeItemsFromAlbum(albumItemMediaKeys);
          }
        },
        onChunkSucceeded,
        onProgress,
        onLog,
        label: group.isShared
          ? `removeItemsFromSharedAlbum (${group.albumMediaKey})`
          : `removeItemsFromAlbum (${group.albumMediaKey})`,
      });
    }
  }

  private async executeCopyDescFromOther(opts: {
    workItems: MediaItem[];
    settings: EngineSettings;
    state: ExecutionState;
    isActive: () => boolean;
    onChunkSucceeded: () => Promise<void>;
    onProgress: (delta: number) => void;
    onLog?: (level: LogLevel, message: string) => void;
  }): Promise<void> {
    const {
      workItems,
      settings,
      state,
      isActive,
      onChunkSucceeded,
      onProgress,
      onLog,
    } = opts;

    const batchSize = Math.max(1, Math.min(25, settings.multiplexBatchSize));
    const chunks = splitIntoChunks(workItems, batchSize);
    const concurrency = Math.max(1, settings.maxConcurrentBatchApiReq);
    let nextIdx = 0;

    const processChunk = async (chunk: MediaItem[]): Promise<void> => {
      if (!isActive()) {
        state.stopped = true;
        for (const item of chunk) state.notProcessedKeys.add(item.mediaKey);
        return;
      }
      if (state.capExceeded) {
        for (const item of chunk) state.notProcessedKeys.add(item.mediaKey);
        return;
      }

      let extEntries: Awaited<ReturnType<PhotosApiClient['getItemInfoExtBatch']>>;
      try {
        extEntries = await this.api.getItemInfoExtBatch(
          chunk.map((item) => item.mediaKey)
        );
      } catch (error: unknown) {
        if (error instanceof TaskStoppedError || !isActive()) {
          state.stopped = true;
          for (const item of chunk) state.notProcessedKeys.add(item.mediaKey);
          return;
        }
        onLog?.(
          'error',
          `copyDescFromOther: getItemInfoExtBatch failed: ${errorMessage(error)}`
        );
        for (const item of chunk) {
          state.failedKeys.add(item.mediaKey);
          state.failedCheckpointKeys.add(item.mediaKey);
        }
        onProgress(chunk.length);
        return;
      }

      if (!isActive()) {
        state.stopped = true;
        for (const item of chunk) state.notProcessedKeys.add(item.mediaKey);
        return;
      }

      interface DescUpdateItem {
        item: MediaItem;
        dedupKey: string;
        description: string;
      }

      const toUpdate: DescUpdateItem[] = [];
      let skippedCount = 0;

      for (let i = 0; i < chunk.length; i++) {
        const item = chunk[i];
        const entry = extEntries[i];

        if (!entry || !entry.ok) {
          state.failedKeys.add(item.mediaKey);
          state.failedCheckpointKeys.add(item.mediaKey);
          if (entry?.error && isBisectableRejection(entry.error)) {
            state.rejectionsWithoutSuccess++;
            if (state.rejectionsWithoutSuccess >= MAX_REJECTIONS_WITHOUT_SUCCESS) {
              state.capExceeded = true;
            }
          }
          onProgress(1);
          continue;
        }

        const info: ItemInfoExt | undefined = entry.data;
        const existingDesc = info?.descriptionFull ?? item.descriptionFull;

        // Skip items that already have a non-empty description.
        if (isNonEmptyString(existingDesc)) {
          skippedCount++;
          state.completedCheckpointKeys.add(item.mediaKey);
          continue;
        }

        const otherText = info?.other;
        if (!isNonEmptyString(otherText)) {
          skippedCount++;
          state.completedCheckpointKeys.add(item.mediaKey);
          continue;
        }

        // Append zero-width space (\u200B) so Google Photos persists the copied text.
        const newDescription = `${otherText}\u200B`;
        toUpdate.push({
          item,
          dedupKey: item.dedupKey,
          description: newDescription,
        });
      }

      if (skippedCount > 0) {
        onProgress(skippedCount);
      }

      if (toUpdate.length === 0) {
        await onChunkSucceeded();
        return;
      }

      // Run multiplexed description write; handle both per-entry batch results
      // and batch-level throws (via bisection).
      let writeResults: Awaited<ReturnType<PhotosApiClient['setItemsDescriptionBatch']>> | undefined;
      try {
        writeResults = await this.api.setItemsDescriptionBatch(
          toUpdate.map((entry) => ({
            dedupKey: entry.dedupKey,
            description: entry.description,
          }))
        );
      } catch (error: unknown) {
        if (error instanceof TaskStoppedError || !isActive()) {
          state.stopped = true;
          for (const entry of toUpdate) state.notProcessedKeys.add(entry.item.mediaKey);
          return;
        }
        // Fall back to bisection runner for batch-level rejections.
        await this.runConcurrentChunks({
          items: toUpdate,
          getKey: (entry) => entry.item.mediaKey,
          chunkSize: Math.max(1, Math.ceil(toUpdate.length / 2)),
          concurrency: 1,
          state,
          isActive,
          executeChunk: async (updateChunk) => {
            const subResults = await this.api.setItemsDescriptionBatch(
              updateChunk.map((entry) => ({
                dedupKey: entry.dedupKey,
                description: entry.description,
              }))
            );
            const firstFailure = subResults.find((r) => !r.ok);
            if (firstFailure) {
              throw firstFailure.error ?? new Error(`Description update failed for ${firstFailure.dedupKey}`);
            }
            for (const entry of updateChunk) {
              entry.item.descriptionFull = entry.description;
            }
          },
          onChunkSucceeded,
          onProgress,
          onLog,
          label: 'copyDescFromOther',
        });
        return;
      }

      let anySucceeded = false;
      for (let i = 0; i < toUpdate.length; i++) {
        const entry = toUpdate[i];
        const res = writeResults[i];
        if (!res || res.ok) {
          anySucceeded = true;
          state.rejectionsWithoutSuccess = 0;
          entry.item.descriptionFull = entry.description;
          state.appliedKeys.add(entry.item.mediaKey);
          state.completedCheckpointKeys.add(entry.item.mediaKey);
        } else {
          state.failedKeys.add(entry.item.mediaKey);
          state.failedCheckpointKeys.add(entry.item.mediaKey);
          if (res.error && isBisectableRejection(res.error)) {
            state.rejectionsWithoutSuccess++;
            if (state.rejectionsWithoutSuccess >= MAX_REJECTIONS_WITHOUT_SUCCESS) {
              state.capExceeded = true;
            }
          }
          onLog?.(
            'warn',
            `copyDescFromOther: failed updating ${entry.item.mediaKey}: ${errorMessage(res.error ?? 'Unknown error')}`
          );
        }
      }

      onProgress(toUpdate.length);
      if (anySucceeded) {
        await onChunkSucceeded();
      }
    };

    const workerCount = Math.min(concurrency, chunks.length);
    const worker = async (): Promise<void> => {
      while (nextIdx < chunks.length) {
        if (!isActive()) {
          state.stopped = true;
          break;
        }
        if (state.stopped || state.capExceeded) {
          break;
        }
        const idx = nextIdx++;
        await processChunk(chunks[idx]);
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    while (nextIdx < chunks.length) {
      const remaining = chunks[nextIdx++];
      for (const item of remaining) {
        if (!state.appliedKeys.has(item.mediaKey) && !state.failedKeys.has(item.mediaKey)) {
          state.notProcessedKeys.add(item.mediaKey);
        }
      }
    }
  }

  private async executeSetDateFromFilename(opts: {
    workItems: MediaItem[];
    settings: EngineSettings;
    state: ExecutionState;
    isActive: () => boolean;
    onChunkSucceeded: () => Promise<void>;
    onProgress: (delta: number) => void;
    onLog?: (level: LogLevel, message: string) => void;
  }): Promise<void> {
    const {
      workItems,
      settings,
      state,
      isActive,
      onChunkSucceeded,
      onProgress,
      onLog,
    } = opts;

    // Step 1: Enrich items missing fileName in batches of settings.infoSize.
    const missingNameItems = workItems.filter((item) => !isNonEmptyString(item.fileName));
    if (missingNameItems.length > 0) {
      const infoChunks = splitIntoChunks(missingNameItems, settings.infoSize);
      const byMediaKey = new Map<string, MediaItem>(
        missingNameItems.map((item) => [item.mediaKey, item])
      );

      for (const infoChunk of infoChunks) {
        if (!isActive()) {
          state.stopped = true;
          for (const item of workItems) {
            state.notProcessedKeys.add(item.mediaKey);
          }
          return;
        }

        const infos = await this.api.getBatchMediaInfo(
          infoChunk.map((item) => item.mediaKey)
        );
        for (const info of infos) {
          const target = byMediaKey.get(info.mediaKey);
          if (!target) continue;
          if (info.fileName !== undefined) target.fileName = info.fileName;
          if (info.timezoneOffset !== undefined) target.timezoneOffset = info.timezoneOffset;
          if (info.size !== undefined) target.size = info.size;
          if (info.spaceTaken !== undefined) target.spaceTaken = info.spaceTaken;
          if (info.takesUpSpace !== undefined) target.takesUpSpace = info.takesUpSpace;
          if (info.isOriginalQuality !== undefined) target.isOriginalQuality = info.isOriginalQuality;
          if (info.descriptionFull !== undefined) target.descriptionFull = info.descriptionFull;
          target.enrichedAt = Date.now();
        }
      }
    }

    if (!isActive()) {
      state.stopped = true;
      for (const item of workItems) {
        state.notProcessedKeys.add(item.mediaKey);
      }
      return;
    }

    // Step 2: Parse timestamps from filenames.
    interface ParsedDateTarget {
      item: MediaItem;
      dedupKey: string;
      timestampSec: number;
      timezoneSec: number;
    }

    const parsedTargets: ParsedDateTarget[] = [];
    let unparseableCount = 0;

    for (const item of workItems) {
      if (!isNonEmptyString(item.fileName)) {
        unparseableCount++;
        state.completedCheckpointKeys.add(item.mediaKey);
        continue;
      }
      const parsed = parseDateFromFilename(item.fileName);
      if (!parsed) {
        unparseableCount++;
        state.completedCheckpointKeys.add(item.mediaKey);
        continue;
      }
      const timezoneSec =
        parsed.timezoneOffsetMinutes !== null
          ? Math.round(parsed.timezoneOffsetMinutes * 60)
          : normalizeTimezoneSeconds(item.timezoneOffset);
      const timestampSec = Math.floor(parsed.timestampMs / 1000);
      parsedTargets.push({
        item,
        dedupKey: item.dedupKey,
        timestampSec,
        timezoneSec,
      });
    }

    if (unparseableCount > 0) {
      onLog?.(
        'info',
        `setDateFromFilename: skipped ${unparseableCount} item(s) without a parseable date in filename.`
      );
      onProgress(unparseableCount);
    }

    if (parsedTargets.length === 0) {
      await onChunkSucceeded();
      return;
    }

    // Step 3: Run setItemsTimestamp chunks concurrently with shared bisection budget.
    await this.runConcurrentChunks({
      items: parsedTargets,
      getKey: (entry) => entry.item.mediaKey,
      chunkSize: settings.operationSize,
      concurrency: settings.maxConcurrentBatchApiReq,
      state,
      isActive,
      executeChunk: async (chunk) => {
        await this.api.setItemsTimestamp(
          chunk.map((entry) => ({
            dedupKey: entry.dedupKey,
            timestampSec: entry.timestampSec,
            timezoneSec: entry.timezoneSec,
          }))
        );
        for (const entry of chunk) {
          entry.item.timestamp = entry.timestampSec * 1000;
          entry.item.timezoneOffset = entry.timezoneSec * 1000;
        }
      },
      onChunkSucceeded,
      onProgress,
      onLog,
      label: 'setDateFromFilename',
    });
  }

  private async runConcurrentChunks<T>(opts: ChunkRunnerOptions<T>): Promise<void> {
    const {
      items,
      getKey,
      chunkSize,
      concurrency,
      state,
      isActive,
      executeChunk,
      onChunkSucceeded,
      onProgress,
      onLog,
      label,
      recordAsApplied = true,
      succeededKeysOut,
    } = opts;

    if (items.length === 0) return;

    const markNotProcessed = (chunk: T[]): void => {
      for (const item of chunk) {
        const key = getKey(item);
        if (!state.appliedKeys.has(key) && !state.failedKeys.has(key)) {
          state.notProcessedKeys.add(key);
        }
      }
    };

    const processChunk = async (chunk: T[]): Promise<void> => {
      if (chunk.length === 0) return;

      if (!isActive()) {
        state.stopped = true;
        markNotProcessed(chunk);
        return;
      }

      if (state.stopped || state.capExceeded) {
        markNotProcessed(chunk);
        return;
      }

      try {
        await executeChunk(chunk);
        // Any successful call resets the consecutive-rejections counter.
        state.rejectionsWithoutSuccess = 0;

        for (const item of chunk) {
          const key = getKey(item);
          if (recordAsApplied) {
            state.appliedKeys.add(key);
            state.completedCheckpointKeys.add(key);
            state.notProcessedKeys.delete(key);
          }
          succeededKeysOut?.add(key);
        }

        if (onChunkSucceeded) {
          await onChunkSucceeded(chunk);
        }
        onProgress?.(chunk.length);
      } catch (error: unknown) {
        if (error instanceof TaskStoppedError || !isActive()) {
          state.stopped = true;
          markNotProcessed(chunk);
          return;
        }

        if (isBisectableRejection(error)) {
          state.rejectionsWithoutSuccess++;

          if (chunk.length === 1) {
            const key = getKey(chunk[0]);
            state.failedKeys.add(key);
            state.failedCheckpointKeys.add(key);
            state.notProcessedKeys.delete(key);
            onProgress?.(1);
            onLog?.(
              'warn',
              `${label}: isolated bad item ${key}: ${errorMessage(error)}`
            );

            if (state.rejectionsWithoutSuccess >= MAX_REJECTIONS_WITHOUT_SUCCESS) {
              if (!state.capExceeded) {
                state.capExceeded = true;
                onLog?.(
                  'error',
                  `${label}: hit ${MAX_REJECTIONS_WITHOUT_SUCCESS} rejections without success; aborting remaining work.`
                );
              }
            }
            return;
          }

          if (state.rejectionsWithoutSuccess >= MAX_REJECTIONS_WITHOUT_SUCCESS) {
            if (!state.capExceeded) {
              state.capExceeded = true;
              onLog?.(
                'error',
                `${label}: hit ${MAX_REJECTIONS_WITHOUT_SUCCESS} rejections without success; stopping bisection.`
              );
            }
            markNotProcessed(chunk);
            return;
          }

          const mid = Math.ceil(chunk.length / 2);
          const left = chunk.slice(0, mid);
          const right = chunk.slice(mid);
          onLog?.(
            'debug',
            `${label}: batch of ${chunk.length} rejected (${state.rejectionsWithoutSuccess}/${MAX_REJECTIONS_WITHOUT_SUCCESS}); bisecting into ${left.length} + ${right.length}.`
          );

          await processChunk(left);
          if (!isActive()) {
            state.stopped = true;
            markNotProcessed(right);
            return;
          }
          if (state.stopped || state.capExceeded) {
            markNotProcessed(right);
            return;
          }
          await processChunk(right);
          return;
        }

        // Transport failure (retryable: true) or unexpected error: DO NOT bisect.
        onLog?.(
          'error',
          `${label}: transport error on batch of ${chunk.length} (not bisecting): ${errorMessage(error)}`
        );
        for (const item of chunk) {
          const key = getKey(item);
          state.failedKeys.add(key);
          state.failedCheckpointKeys.add(key);
          state.notProcessedKeys.delete(key);
        }
        onProgress?.(chunk.length);
      }
    };

    const chunks = splitIntoChunks(items, chunkSize);
    let nextIdx = 0;
    const workerCount = Math.min(Math.max(1, concurrency), chunks.length);

    const worker = async (): Promise<void> => {
      while (nextIdx < chunks.length) {
        if (!isActive()) {
          state.stopped = true;
          break;
        }
        if (state.stopped || state.capExceeded) {
          break;
        }
        const idx = nextIdx++;
        await processChunk(chunks[idx]);
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    // Mark any chunks that were never started as notProcessed.
    while (nextIdx < chunks.length) {
      markNotProcessed(chunks[nextIdx++]);
    }
  }

  private buildSummary(
    actionId: ActionId,
    source: Source,
    matchedCount: number,
    canary: boolean,
    startMs: number,
    state: ExecutionState
  ): JobSummary {
    const failedKeys = Array.from(state.failedKeys);
    const notProcessedKeys = Array.from(state.notProcessedKeys);
    return {
      actionId,
      source,
      matchedCount,
      appliedCount: state.appliedKeys.size,
      failedCount: failedKeys.length,
      notProcessedCount: notProcessedKeys.length,
      stopped: state.stopped,
      canary,
      elapsedMs: Date.now() - startMs,
      failedKeys,
      notProcessedKeys,
    };
  }
}
