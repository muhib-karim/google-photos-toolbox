import { TaskStoppedError, isApiRejection } from '../api/batchexecute';
import type { PhotosApiClient } from '../api/client';
import { applyBulkMediaInfo } from '../storage/delta-sync';
import type { LibraryIndexStore } from '../storage/idb-index';
import {
  DEFAULT_ENGINE_SETTINGS,
  type ActionId, type Album, type EngineSettings, type GeoEditParams,
  type JobCheckpoint, type JobSummary, type LogLevel, type MediaItem, type ProgressEvent, type Source,
} from '../types';
import { parseDateFromFilename } from './date-parser';
import { normalizeGeoCoordinates } from './geo';
import { asTrimmedString, chunkArray, errorMessage, escapeCsvCell, formatIsoTimestamp, normalizeTimezoneSeconds, pad2 } from './shared';

export { errorMessage } from './shared';

export const READ_ONLY_ACTIONS: ReadonlySet<string> = new Set(['exportMetadata', 'exportJson']);
export const MAX_REJECTIONS_WITHOUT_SUCCESS = 50;
export const ALBUM_MAX_ITEMS = 20_000;
export const ALBUM_ORDER_BATCH_SIZE = 500;

export interface PrepAction { id: ActionId; label: string; }

export function getPrepAction(actionId: string, source: Source): PrepAction | undefined {
  if (READ_ONLY_ACTIONS.has(actionId)) return undefined;
  if (source === 'trash' && actionId !== 'restoreTrash') return { id: 'restoreTrash', label: 'Restore from Trash' };
  if (source === 'lockedFolder' && actionId !== 'unLock') return { id: 'unLock', label: 'Move out of Locked Folder' };
  return undefined;
}

export function getSourceActionHint(source: Source): string | undefined {
  if (source === 'trash') return 'Items in Trash will be automatically restored to your library before mutating actions run.';
  if (source === 'lockedFolder') return 'Items in Locked Folder will be automatically moved out of Locked Folder before mutating actions run.';
  return undefined;
}

const CSV_HEADERS = [
  'mediaKey', 'dedupKey', 'fileName', 'timestamp', 'takenISO', 'creationTimestamp', 'uploadedISO',
  'timezoneOffset', 'size', 'spaceTaken', 'takesUpSpace', 'isOriginalQuality', 'resWidth', 'resHeight',
  'duration', 'isLivePhoto', 'isArchived', 'isFavorite', 'isOwned', 'isPartialUpload',
  'lat', 'lng', 'locationName', 'descriptionShort', 'descriptionFull', 'sourceAlbumMediaKey', 'sourceAlbumTitle',
] as const;

export function buildMetadataCsv(items: MediaItem[]): string {
  const lines = [CSV_HEADERS.join(',')];
  for (const item of items) {
    const coords = normalizeGeoCoordinates(item.geoLocation?.coordinates);
    lines.push([
      item.mediaKey, item.dedupKey, item.fileName ?? '', item.timestamp, formatIsoTimestamp(item.timestamp),
      item.creationTimestamp, formatIsoTimestamp(item.creationTimestamp), item.timezoneOffset ?? '',
      item.size ?? '', item.spaceTaken ?? '', item.takesUpSpace ?? '', item.isOriginalQuality ?? '',
      item.resWidth ?? '', item.resHeight ?? '', item.duration ?? '', item.isLivePhoto ?? '',
      item.isArchived ?? '', item.isFavorite ?? '', item.isOwned ?? '', item.isPartialUpload ?? '',
      coords ? coords[0] : '', coords ? coords[1] : '', item.geoLocation?.name ?? '',
      item.descriptionShort ?? '', item.descriptionFull ?? '', item.sourceAlbumMediaKey ?? '', item.sourceAlbumTitle ?? '',
    ].map((c) => escapeCsvCell(c, false)).join(','));
  }
  return lines.join('\r\n');
}

export const buildMetadataJson = (items: MediaItem[]): string => JSON.stringify(items, null, 2);

export function triggerBrowserDownload(fileName: string, content: string, mimeType: string): void {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL?.createObjectURL !== 'function') return;
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const a = document.createElement('a');
  a.href = url; a.download = fileName; a.style.display = 'none';
  (document.body ?? document.documentElement)?.appendChild(a);
  try { a.click(); } finally { a.remove(); URL.revokeObjectURL?.(url); }
}

export interface WakeLockSentinelLike { readonly released?: boolean; release(): Promise<void>; }

export async function acquireWakeLock(): Promise<WakeLockSentinelLike | null> {
  if (typeof navigator === 'undefined') return null;
  const wl = (navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<WakeLockSentinelLike> } }).wakeLock;
  if (!wl?.request) return null;
  try { return await wl.request('screen'); } catch { return null; }
}

export async function releaseWakeLock(lock: WakeLockSentinelLike | null | undefined): Promise<void> {
  if (!lock || lock.released) return;
  try { await lock.release(); } catch { /* already released */ }
}

export interface ActionExecutorDeps {
  api: PhotosApiClient; store?: LibraryIndexStore; settings?: Partial<EngineSettings>; account?: string;
  isActive?: () => boolean; onProgress?: (event: ProgressEvent) => void; onLog?: (level: LogLevel, message: string) => void;
}
export interface ActionExecutorRunParams {
  actionId: ActionId; source: Source; items: MediaItem[];
  targetAlbum?: Album; newTargetAlbumName?: string; geoParams?: GeoEditParams;
  canaryOnly?: boolean; preserveAlbumOrder?: boolean; checkpointId?: string;
  account?: string; settings?: Partial<EngineSettings>;
  isActive?: () => boolean; onProgress?: (event: ProgressEvent) => void; onLog?: (level: LogLevel, message: string) => void;
}
export interface OrderAlbumItemsOptions {
  batchSize?: number; isActive?: () => boolean;
  onProgress?: (current: number, total: number) => void; onLog?: (level: LogLevel, message: string) => void;
}
export interface OrderAlbumItemsResult { orderedCount: number; calls: number; stopped: boolean; }

interface ExecState {
  rejections: number; capExceeded: boolean; stopped: boolean;
  applied: Set<string>; failed: Set<string>; notProcessed: Set<string>;
  cpCompleted: Set<string>; cpFailed: Set<string>;
}
interface ChunkRunnerOpts<T> {
  items: T[]; getKey: (item: T) => string; chunkSize: number; concurrency: number;
  state: ExecState; isActive: () => boolean; executeChunk: (chunk: T[]) => Promise<void>;
  onChunkSucceeded?: (chunk: T[]) => Promise<void> | void; onProgress?: (delta: number) => void;
  onLog?: (level: LogLevel, msg: string) => void; label: string;
  recordAsApplied?: boolean; succeededKeysOut?: Set<string>;
}
interface ActionCtx {
  actionId: ActionId; workItems: MediaItem[]; params: ActionExecutorRunParams; settings: EngineSettings;
  state: ExecState; isActive: () => boolean; onChunkSucceeded: () => Promise<void>;
  onProgress: (delta: number) => void; onLog?: (level: LogLevel, msg: string) => void;
}

const getMediaKey = (i: MediaItem): string => i.mediaKey;

function markNotProcessed<T>(state: ExecState, items: readonly T[], getKey: (item: T) => string): void {
  for (const it of items) {
    const k = getKey(it);
    if (!state.applied.has(k) && !state.failed.has(k)) state.notProcessed.add(k);
  }
}

function recordRejection(state: ExecState, onLog?: (l: LogLevel, m: string) => void, msg?: string): boolean {
  if (++state.rejections >= MAX_REJECTIONS_WITHOUT_SUCCESS) {
    if (!state.capExceeded) { state.capExceeded = true; if (msg) onLog?.('error', msg); }
    return true;
  }
  return false;
}

async function runChunkPool<T>(
  chunks: T[][], concurrency: number, state: ExecState, isActive: () => boolean,
  getKey: (item: T) => string, processChunk: (chunk: T[]) => Promise<void>
): Promise<void> {
  let nextIdx = 0;
  const count = Math.min(Math.max(1, concurrency), chunks.length);
  await Promise.all(Array.from({ length: count }, async () => {
    while (nextIdx < chunks.length) {
      if (!isActive()) { state.stopped = true; break; }
      if (state.stopped || state.capExceeded) break;
      await processChunk(chunks[nextIdx++]);
    }
  }));
  while (nextIdx < chunks.length) markNotProcessed(state, chunks[nextIdx++], getKey);
}

const SIMPLE_DISPATCH: Partial<Record<ActionId, (api: PhotosApiClient, keys: string[], geo?: GeoEditParams) => Promise<unknown>>> = {
  toTrash: (api, k) => api.moveItemsToTrash(k),
  restoreTrash: (api, k) => api.restoreFromTrash(k),
  toArchive: (api, k) => api.setArchive(k, true),
  unArchive: (api, k) => api.setArchive(k, false),
  toFavorite: (api, k) => api.setFavorite(k, true),
  unFavorite: (api, k) => api.setFavorite(k, false),
  lock: (api, k) => api.moveToLockedFolder(k),
  unLock: (api, k) => api.removeFromLockedFolder(k),
  deleteGeoData: (api, k) => api.deleteItemGeoData(k),
  setGeoData: (api, k, g) => {
    if (!g) throw new Error('setGeoData requires geoParams.');
    return api.setItemGeoData(k, g.center, g.visible1, g.visible2, g.scale, g.gMapsPlaceId);
  },
};

function overflowAlbumTitle(base: string, step: number): string {
  const t = base.trim() || 'Album';
  const m = t.match(/^(.*)\s+\((\d+)\)$/);
  return m ? `${m[1].trim() || 'Album'} (${Number.parseInt(m[2], 10) + step})` : `${t} (${step + 1})`;
}

/** Bulk Google Photos action executor with recursive bisection, checkpoints, 20k album overflow & canary mode. */
export class ActionExecutor {
  private readonly defaultSettings: EngineSettings;
  private readonly defaultAccount: string;
  private readonly defaultIsActive: () => boolean;

  constructor(private readonly deps: ActionExecutorDeps) {
    this.defaultSettings = { ...DEFAULT_ENGINE_SETTINGS, ...deps.settings };
    this.defaultAccount = deps.account ?? 'default';
    this.defaultIsActive = deps.isActive ?? (() => true);
  }

  async orderAlbumItems(albumKey: string, keys: string[], options?: OrderAlbumItemsOptions): Promise<OrderAlbumItemsResult> {
    if (keys.length <= 1) return { orderedCount: keys.length, calls: 0, stopped: false };
    const batchSize = Math.max(1, Math.min(ALBUM_ORDER_BATCH_SIZE, options?.batchSize ?? ALBUM_ORDER_BATCH_SIZE));
    const isActive = options?.isActive ?? this.defaultIsActive;
    const onLog = options?.onLog ?? this.deps.onLog;
    let calls = 0, orderedCount = 0, insertAfter: string | null = null;

    for (let i = 0; i < keys.length; i += batchSize) {
      if (!isActive()) {
        onLog?.('warn', `Album ordering stopped after ${orderedCount}/${keys.length} items.`);
        return { orderedCount, calls, stopped: true };
      }
      const chunk = keys.slice(i, i + batchSize);
      await this.deps.api.setAlbumItemOrder(albumKey, chunk, insertAfter);
      calls++; orderedCount += chunk.length; insertAfter = chunk[chunk.length - 1];
      options?.onProgress?.(orderedCount, keys.length);
    }
    onLog?.('info', `Ordered ${orderedCount} album items in ${calls} batched QD9nKf RPC call${calls === 1 ? '' : 's'}.`);
    return { orderedCount, calls, stopped: false };
  }

  async execute(params: ActionExecutorRunParams): Promise<JobSummary> {
    const startMs = Date.now();
    const { actionId, source } = params;
    const settings: EngineSettings = { ...this.defaultSettings, ...params.settings };
    const account = params.account ?? this.defaultAccount;
    const isActive = params.isActive ?? this.defaultIsActive;
    const onProgress = params.onProgress ?? this.deps.onProgress;
    const onLog = params.onLog ?? this.deps.onLog;
    const canary = Boolean(params.canaryOnly);
    const matchedCount = params.items.length;
    const initialItems = canary && matchedCount > 0 ? [params.items[0]] : [...params.items];

    if (initialItems.length === 0) {
      return { actionId, source, matchedCount: 0, appliedCount: 0, failedCount: 0, notProcessedCount: 0, stopped: false, canary, elapsedMs: Date.now() - startMs, failedKeys: [], notProcessedKeys: [] };
    }

    if (READ_ONLY_ACTIONS.has(actionId)) {
      const now = new Date();
      const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
      const isJson = actionId === 'exportJson';
      const fileName = `google-photos-metadata-${stamp}.${isJson ? 'json' : 'csv'}`;
      triggerBrowserDownload(fileName, isJson ? buildMetadataJson(initialItems) : buildMetadataCsv(initialItems), isJson ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8');
      onLog?.('success', `Exported ${initialItems.length} item(s) to ${fileName}.`);
      const elapsedMs = Date.now() - startMs;
      onProgress?.({ phase: 'action', current: initialItems.length, total: initialItems.length, message: `Exported ${initialItems.length} items`, elapsedMs });
      return { actionId, source, matchedCount, appliedCount: initialItems.length, failedCount: 0, notProcessedCount: 0, stopped: false, canary, elapsedMs, failedKeys: [], notProcessedKeys: [] };
    }

    const state: ExecState = {
      rejections: 0, capExceeded: false, stopped: false,
      applied: new Set(), failed: new Set(), notProcessed: new Set(),
      cpCompleted: new Set(), cpFailed: new Set(),
    };

    const useCp = Boolean(this.deps.store && params.checkpointId && !canary);
    let cpCreatedAt = startMs;
    let workItems = initialItems;

    if (useCp && this.deps.store && params.checkpointId) {
      const existing = await this.deps.store.getCheckpoint(params.checkpointId);
      if (existing && existing.actionId === actionId && existing.source === source) {
        cpCreatedAt = existing.createdAt;
        for (const k of existing.completedKeys) state.cpCompleted.add(k);
        const before = workItems.length;
        workItems = workItems.filter((it) => !state.cpCompleted.has(it.mediaKey));
        const skipped = before - workItems.length;
        if (skipped > 0) onLog?.('info', `Resumed checkpoint "${params.checkpointId}": skipping ${skipped} already-completed item${skipped === 1 ? '' : 's'}.`);
      }
    }

    const persistCp = async (): Promise<void> => {
      if (!useCp || !this.deps.store || !params.checkpointId) return;
      const cp: JobCheckpoint = {
        id: params.checkpointId, account, actionId, source, createdAt: cpCreatedAt, updatedAt: Date.now(),
        totalKeys: initialItems.length, completedKeys: Array.from(state.cpCompleted), failedKeys: Array.from(state.cpFailed),
        cursorIndex: state.cpCompleted.size,
      };
      await this.deps.store.saveCheckpoint(cp);
    };

    let processed = 0;
    const totalToProcess = workItems.length;
    const reportProgress = (delta: number): void => {
      processed += delta;
      const elapsedMs = Date.now() - startMs;
      onProgress?.({ phase: 'action', current: Math.min(processed, totalToProcess), total: totalToProcess, message: actionId, elapsedMs, itemsPerSec: elapsedMs > 0 ? Math.round((processed / elapsedMs) * 1000) : undefined });
    };

    if (workItems.length === 0) return this.buildSummary(actionId, source, matchedCount, canary, startMs, state);
    if (!isActive()) { state.stopped = true; markNotProcessed(state, workItems, getMediaKey); return this.buildSummary(actionId, source, matchedCount, canary, startMs, state); }

    const prep = getPrepAction(actionId, source);
    if (prep) {
      onLog?.('info', `Running preparatory action "${prep.label}" on ${workItems.length} item${workItems.length === 1 ? '' : 's'}...`);
      const prepOk = new Set<string>();
      await this.runConcurrentChunks({
        items: workItems, getKey: getMediaKey,
        chunkSize: prep.id === 'unLock' ? settings.lockedFolderOpSize : settings.operationSize,
        concurrency: settings.maxConcurrentBatchApiReq, state, isActive, onLog,
        label: `Prep (${prep.label})`, recordAsApplied: false, succeededKeysOut: prepOk,
        executeChunk: async (chunk) => {
          const keys = chunk.map((i) => i.dedupKey);
          if (prep.id === 'restoreTrash') await this.deps.api.restoreFromTrash(keys);
          else await this.deps.api.removeFromLockedFolder(keys);
        },
      });
      workItems = workItems.filter((it) => prepOk.has(it.mediaKey));
      if (workItems.length === 0 || state.stopped || state.capExceeded || !isActive()) {
        if (!isActive()) state.stopped = true;
        markNotProcessed(state, workItems, getMediaKey);
        await persistCp();
        return this.buildSummary(actionId, source, matchedCount, canary, startMs, state);
      }
    }

    const ctx: ActionCtx = { actionId, workItems, params, settings, state, isActive, onChunkSucceeded: persistCp, onProgress: reportProgress, onLog };

    if (SIMPLE_DISPATCH[actionId]) {
      const handler = SIMPLE_DISPATCH[actionId]!;
      if (actionId === 'setGeoData' && !params.geoParams) throw new Error('setGeoData requires geoParams.');
      await this.runConcurrentChunks({
        items: workItems, getKey: getMediaKey,
        chunkSize: actionId === 'lock' || actionId === 'unLock' ? settings.lockedFolderOpSize : settings.operationSize,
        concurrency: settings.maxConcurrentBatchApiReq, state, isActive, onChunkSucceeded: persistCp, onProgress: reportProgress, onLog, label: actionId,
        executeChunk: async (chunk) => { await handler(this.deps.api, chunk.map((i) => i.dedupKey), params.geoParams); },
      });
    } else if (actionId === 'toExistingAlbum' || actionId === 'toNewAlbum') {
      await this.executeAlbumAdd(ctx);
    } else if (actionId === 'removeFromAlbum') {
      await this.executeRemoveFromAlbum(ctx);
    } else if (actionId === 'copyDescFromOther') {
      await this.executeCopyDesc(ctx);
    } else if (actionId === 'setDateFromFilename') {
      await this.executeSetDateFromFilename(ctx);
    } else {
      throw new Error(`Unsupported action: ${String(actionId)}`);
    }

    return this.buildSummary(actionId, source, matchedCount, canary, startMs, state);
  }

  private async executeAlbumAdd(ctx: ActionCtx): Promise<void> {
    const { actionId, workItems, params: { targetAlbum, newTargetAlbumName, preserveAlbumOrder }, settings, state, isActive, onChunkSucceeded, onProgress, onLog } = ctx;
    if (actionId === 'toNewAlbum' && !asTrimmedString(newTargetAlbumName)) throw new Error('toNewAlbum requires a non-empty newTargetAlbumName.');
    if (actionId === 'toExistingAlbum' && !asTrimmedString(targetAlbum?.mediaKey)) throw new Error('toExistingAlbum requires targetAlbum with a valid mediaKey.');

    const baseTitle = actionId === 'toNewAlbum' ? newTargetAlbumName!.trim() : (targetAlbum?.title?.trim() || 'Album');
    const segments: Array<{ albumKey?: string; title: string; isShared: boolean; items: MediaItem[] }> = [];
    let offset = 0, step = 0;

    if (actionId === 'toExistingAlbum' && targetAlbum) {
      const cap = Math.max(0, ALBUM_MAX_ITEMS - Math.max(0, targetAlbum.itemCount ?? 0));
      if (cap > 0) {
        const slice = workItems.slice(0, cap);
        segments.push({ albumKey: targetAlbum.mediaKey, title: baseTitle, isShared: Boolean(targetAlbum.isShared), items: slice });
        offset = slice.length;
      }
      step = 1;
    }
    while (offset < workItems.length) {
      const slice = workItems.slice(offset, offset + ALBUM_MAX_ITEMS);
      segments.push({ title: actionId === 'toNewAlbum' && step === 0 ? baseTitle : overflowAlbumTitle(baseTitle, step), isShared: false, items: slice });
      offset += slice.length; step++;
    }

    for (let s = 0; s < segments.length; s++) {
      const seg = segments[s];
      if (!isActive() || state.stopped || state.capExceeded) {
        if (!isActive()) state.stopped = true;
        for (let r = s; r < segments.length; r++) markNotProcessed(state, segments[r].items, getMediaKey);
        break;
      }
      let albumKey = seg.albumKey;
      if (!albumKey) {
        onLog?.('info', `Creating album "${seg.title}" for ${seg.items.length} item(s)...`);
        albumKey = await this.deps.api.createAlbum(seg.title);
      }
      if (!isActive()) {
        state.stopped = true;
        for (let r = s; r < segments.length; r++) markNotProcessed(state, segments[r].items, getMediaKey);
        break;
      }

      const returnedKeys = new Map<string, string>();
      await this.runConcurrentChunks({
        items: seg.items, getKey: getMediaKey, chunkSize: settings.operationSize, concurrency: settings.maxConcurrentBatchApiReq,
        state, isActive, onChunkSucceeded, onProgress, onLog, label: `${actionId} (${seg.title})`,
        executeChunk: async (chunk) => {
          const keys = chunk.map(getMediaKey);
          const res = seg.isShared ? await this.deps.api.addItemsToSharedAlbum(keys, albumKey) : await this.deps.api.addItemsToAlbum(keys, albumKey);
          if (Array.isArray(res) && res.length === chunk.length) {
            chunk.forEach((it, idx) => { if (typeof res[idx] === 'string' && res[idx]) returnedKeys.set(it.mediaKey, res[idx]); });
          }
        },
      });

      if (preserveAlbumOrder && isActive() && !state.stopped && !state.capExceeded) {
        const applied = seg.items.filter((it) => state.applied.has(it.mediaKey));
        if (applied.length > 1) {
          const ordered = returnedKeys.size === applied.length
            ? applied.map((it) => returnedKeys.get(it.mediaKey) ?? it.mediaKey)
            : await this.resolveAlbumOrderKeys(albumKey, applied, isActive);
          if (ordered.length > 1 && isActive() && (await this.orderAlbumItems(albumKey, ordered, { isActive, onLog })).stopped) {
            state.stopped = true;
          }
        }
      }
    }
  }

  private async resolveAlbumOrderKeys(albumKey: string, items: MediaItem[], isActive: () => boolean): Promise<string[]> {
    const map = new Map<string, string>();
    let pageId: string | undefined;
    try {
      do {
        if (!isActive()) break;
        const page = await this.deps.api.getAlbumPage(albumKey, pageId ?? null);
        for (const it of page?.items ?? []) if (it.dedupKey && it.mediaKey && !map.has(it.dedupKey)) map.set(it.dedupKey, it.mediaKey);
        pageId = page?.nextPageId;
      } while (pageId);
    } catch { /* fallback to library keys */ }
    return items.map((it) => map.get(it.dedupKey) ?? it.mediaKey);
  }

  private async executeRemoveFromAlbum(ctx: ActionCtx): Promise<void> {
    const { workItems, params: { targetAlbum }, settings, state, isActive, onChunkSucceeded, onProgress, onLog } = ctx;
    const groups = new Map<string, { albumKey: string; isShared: boolean; items: MediaItem[] }>();
    for (const it of workItems) {
      const albumKey = it.sourceAlbumMediaKey ?? targetAlbum?.mediaKey;
      if (!albumKey) {
        state.failed.add(it.mediaKey); state.cpFailed.add(it.mediaKey);
        onLog?.('warn', `removeFromAlbum: item ${it.mediaKey} has no sourceAlbumMediaKey; skipping.`);
        continue;
      }
      const isShared = it.sourceAlbumIsShared ?? Boolean(targetAlbum?.isShared);
      const grp = groups.get(albumKey);
      if (grp) { if (isShared) grp.isShared = true; grp.items.push(it); }
      else groups.set(albumKey, { albumKey, isShared, items: [it] });
    }
    const list = Array.from(groups.values());
    for (let i = 0; i < list.length; i++) {
      const g = list[i];
      if (!isActive() || state.stopped || state.capExceeded) {
        if (!isActive()) state.stopped = true;
        for (let r = i; r < list.length; r++) markNotProcessed(state, list[r].items, getMediaKey);
        break;
      }
      await this.runConcurrentChunks({
        items: g.items, getKey: getMediaKey, chunkSize: settings.operationSize, concurrency: settings.maxConcurrentBatchApiReq,
        state, isActive, onChunkSucceeded, onProgress, onLog,
        label: `${g.isShared ? 'removeItemsFromSharedAlbum' : 'removeItemsFromAlbum'} (${g.albumKey})`,
        executeChunk: async (chunk) => {
          const keys = chunk.map(getMediaKey);
          if (g.isShared) await this.deps.api.removeItemsFromSharedAlbum(g.albumKey, keys);
          else await this.deps.api.removeItemsFromAlbum(keys);
        },
      });
    }
  }

  private async executeCopyDesc(ctx: ActionCtx): Promise<void> {
    const { workItems, settings, state, isActive, onChunkSucceeded, onProgress, onLog } = ctx;
    const chunks = chunkArray(workItems, Math.max(1, Math.min(25, settings.multiplexBatchSize)));

    await runChunkPool(chunks, settings.maxConcurrentBatchApiReq, state, isActive, getMediaKey, async (chunk) => {
      if (!isActive() || state.capExceeded) { if (!isActive()) state.stopped = true; markNotProcessed(state, chunk, getMediaKey); return; }

      let extEntries: Awaited<ReturnType<PhotosApiClient['getItemInfoExtBatch']>>;
      try {
        extEntries = await this.deps.api.getItemInfoExtBatch(chunk.map(getMediaKey));
      } catch (err) {
        if (err instanceof TaskStoppedError || !isActive()) { state.stopped = true; markNotProcessed(state, chunk, getMediaKey); return; }
        onLog?.('error', `copyDescFromOther: getItemInfoExtBatch failed: ${errorMessage(err)}`);
        for (const it of chunk) { state.failed.add(it.mediaKey); state.cpFailed.add(it.mediaKey); }
        onProgress(chunk.length);
        return;
      }
      if (!isActive()) { state.stopped = true; markNotProcessed(state, chunk, getMediaKey); return; }

      const toUpdate: Array<{ item: MediaItem; dedupKey: string; description: string }> = [];
      let skipped = 0;
      for (let i = 0; i < chunk.length; i++) {
        const it = chunk[i], entry = extEntries[i];
        if (!entry?.ok) {
          state.failed.add(it.mediaKey); state.cpFailed.add(it.mediaKey);
          if (isApiRejection(entry?.error)) recordRejection(state);
          onProgress(1);
          continue;
        }
        const existing = entry.data?.descriptionFull ?? it.descriptionFull;
        const other = entry.data?.other;
        if (asTrimmedString(existing) || !asTrimmedString(other)) { skipped++; state.cpCompleted.add(it.mediaKey); continue; }
        toUpdate.push({ item: it, dedupKey: it.dedupKey, description: `${other}\u200B` });
      }
      if (skipped > 0) onProgress(skipped);
      if (toUpdate.length === 0) { await onChunkSucceeded(); return; }

      try {
        const resList = await this.deps.api.setItemsDescriptionBatch(toUpdate.map(({ dedupKey, description }) => ({ dedupKey, description })));
        let anyOk = false;
        for (let i = 0; i < toUpdate.length; i++) {
          const e = toUpdate[i], r = resList[i];
          if (!r || r.ok) {
            anyOk = true; state.rejections = 0; e.item.descriptionFull = e.description;
            state.applied.add(e.item.mediaKey); state.cpCompleted.add(e.item.mediaKey);
          } else {
            state.failed.add(e.item.mediaKey); state.cpFailed.add(e.item.mediaKey);
            if (isApiRejection(r.error)) recordRejection(state);
            onLog?.('warn', `copyDescFromOther: failed updating ${e.item.mediaKey}: ${errorMessage(r.error ?? 'Unknown error')}`);
          }
        }
        onProgress(toUpdate.length);
        if (anyOk) await onChunkSucceeded();
      } catch (err) {
        if (err instanceof TaskStoppedError || !isActive()) { state.stopped = true; markNotProcessed(state, toUpdate, (e) => e.item.mediaKey); return; }
        await this.runConcurrentChunks({
          items: toUpdate, getKey: (e) => e.item.mediaKey, chunkSize: Math.max(1, Math.ceil(toUpdate.length / 2)),
          concurrency: 1, state, isActive, onChunkSucceeded, onProgress, onLog, label: 'copyDescFromOther',
          executeChunk: async (sub) => {
            const subRes = await this.deps.api.setItemsDescriptionBatch(sub.map(({ dedupKey, description }) => ({ dedupKey, description })));
            const fail = subRes.find((r) => !r.ok);
            if (fail) throw fail.error ?? new Error(`Description update failed for ${fail.dedupKey}`);
            for (const e of sub) e.item.descriptionFull = e.description;
          },
        });
      }
    });
  }

  private async executeSetDateFromFilename(ctx: ActionCtx): Promise<void> {
    const { workItems, settings, state, isActive, onChunkSucceeded, onProgress, onLog } = ctx;
    const missing = workItems.filter((it) => !asTrimmedString(it.fileName));
    if (missing.length > 0) {
      const byKey = new Map(missing.map((it) => [it.mediaKey, it]));
      for (const chunk of chunkArray(missing, settings.infoSize)) {
        if (!isActive()) { state.stopped = true; markNotProcessed(state, workItems, getMediaKey); return; }
        const now = Date.now();
        for (const info of await this.deps.api.getBatchMediaInfo(chunk.map(getMediaKey))) {
          const target = byKey.get(info.mediaKey);
          if (target) Object.assign(target, applyBulkMediaInfo(target, info, now));
        }
      }
    }
    if (!isActive()) { state.stopped = true; markNotProcessed(state, workItems, getMediaKey); return; }

    const targets: Array<{ item: MediaItem; dedupKey: string; timestampSec: number; timezoneSec: number }> = [];
    let unparseable = 0;
    for (const item of workItems) {
      const parsed = asTrimmedString(item.fileName) ? parseDateFromFilename(item.fileName!) : null;
      if (!parsed) { unparseable++; state.cpCompleted.add(item.mediaKey); continue; }
      targets.push({
        item, dedupKey: item.dedupKey,
        timestampSec: Math.floor(parsed.timestampMs / 1000),
        timezoneSec: parsed.timezoneOffsetMinutes !== null ? Math.round(parsed.timezoneOffsetMinutes * 60) : normalizeTimezoneSeconds(item.timezoneOffset, false),
      });
    }
    if (unparseable > 0) {
      onLog?.('info', `setDateFromFilename: skipped ${unparseable} item(s) without a parseable date in filename.`);
      onProgress(unparseable);
    }
    if (targets.length === 0) { await onChunkSucceeded(); return; }

    await this.runConcurrentChunks({
      items: targets, getKey: (e) => e.item.mediaKey, chunkSize: settings.operationSize, concurrency: settings.maxConcurrentBatchApiReq,
      state, isActive, onChunkSucceeded, onProgress, onLog, label: 'setDateFromFilename',
      executeChunk: async (chunk) => {
        await this.deps.api.setItemsTimestamp(chunk.map(({ dedupKey, timestampSec, timezoneSec }) => ({ dedupKey, timestampSec, timezoneSec })));
        for (const e of chunk) { e.item.timestamp = e.timestampSec * 1000; e.item.timezoneOffset = e.timezoneSec * 1000; }
      },
    });
  }

  private async runConcurrentChunks<T>(opts: ChunkRunnerOpts<T>): Promise<void> {
    const { items, getKey, chunkSize, concurrency, state, isActive, executeChunk, onChunkSucceeded, onProgress, onLog, label, recordAsApplied = true, succeededKeysOut } = opts;
    if (items.length === 0) return;

    const processChunk = async (chunk: T[]): Promise<void> => {
      if (chunk.length === 0) return;
      if (!isActive() || state.stopped || state.capExceeded) {
        if (!isActive()) state.stopped = true;
        markNotProcessed(state, chunk, getKey);
        return;
      }
      try {
        await executeChunk(chunk);
        state.rejections = 0;
        for (const it of chunk) {
          const k = getKey(it);
          if (recordAsApplied) { state.applied.add(k); state.cpCompleted.add(k); state.notProcessed.delete(k); }
          succeededKeysOut?.add(k);
        }
        await onChunkSucceeded?.(chunk);
        onProgress?.(chunk.length);
      } catch (err) {
        if (err instanceof TaskStoppedError || !isActive()) { state.stopped = true; markNotProcessed(state, chunk, getKey); return; }
        if (isApiRejection(err)) {
          if (chunk.length === 1) {
            const k = getKey(chunk[0]);
            state.failed.add(k); state.cpFailed.add(k); state.notProcessed.delete(k);
            onProgress?.(1);
            onLog?.('warn', `${label}: isolated bad item ${k}: ${errorMessage(err)}`);
            recordRejection(state, onLog, `${label}: hit ${MAX_REJECTIONS_WITHOUT_SUCCESS} rejections without success; aborting remaining work.`);
            return;
          }
          if (recordRejection(state, onLog, `${label}: hit ${MAX_REJECTIONS_WITHOUT_SUCCESS} rejections without success; stopping bisection.`)) {
            markNotProcessed(state, chunk, getKey);
            return;
          }
          const mid = Math.ceil(chunk.length / 2);
          const left = chunk.slice(0, mid), right = chunk.slice(mid);
          onLog?.('debug', `${label}: batch of ${chunk.length} rejected (${state.rejections}/${MAX_REJECTIONS_WITHOUT_SUCCESS}); bisecting into ${left.length} + ${right.length}.`);
          await processChunk(left);
          if (!isActive() || state.stopped || state.capExceeded) {
            if (!isActive()) state.stopped = true;
            markNotProcessed(state, right, getKey);
            return;
          }
          await processChunk(right);
          return;
        }
        onLog?.('error', `${label}: transport error on batch of ${chunk.length} (not bisecting): ${errorMessage(err)}`);
        for (const it of chunk) { const k = getKey(it); state.failed.add(k); state.cpFailed.add(k); state.notProcessed.delete(k); }
        onProgress?.(chunk.length);
      }
    };

    await runChunkPool(chunkArray(items, chunkSize), concurrency, state, isActive, getKey, processChunk);
  }

  private buildSummary(actionId: ActionId, source: Source, matchedCount: number, canary: boolean, startMs: number, state: ExecState): JobSummary {
    const failedKeys = Array.from(state.failed), notProcessedKeys = Array.from(state.notProcessed);
    return {
      actionId, source, matchedCount, appliedCount: state.applied.size,
      failedCount: failedKeys.length, notProcessedCount: notProcessedKeys.length,
      stopped: state.stopped, canary, elapsedMs: Date.now() - startMs, failedKeys, notProcessedKeys,
    };
  }
}
