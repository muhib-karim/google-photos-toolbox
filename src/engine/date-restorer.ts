import {
  ApiRequestError,
  TaskStoppedError,
  isApiRejection,
} from '../api/batchexecute';
import type { PhotosApiClient } from '../api/client';
import type { LibraryIndexStore } from '../storage/idb-index';
import type {
  DateRestorePayload,
  DateRestoreResult,
  DateRestoreRow,
  ItemInfo,
  JobCheckpoint,
  LogLevel,
  ProgressEvent,
} from '../types';
import {
  MAX_REJECTIONS_WITHOUT_SUCCESS,
  acquireWakeLock,
  releaseWakeLock,
} from './executor';

export const DEFAULT_DATE_RESTORE_CHECKPOINT_ID = 'date-restore-v1';

export interface DateRestoreTimestampRequest {
  dedupKey: string;
  timestampSec: number;
  timezoneSec: number;
}

export interface DateRestoreTestResult {
  row: DateRestoreRow;
  before: ItemInfo;
  after: ItemInfo;
  sent: DateRestoreTimestampRequest;
}

export interface DateRestoreRunOptions {
  checkpointId?: string;
  batchSize?: number;
  delayMs?: number;
  flipTimezone?: boolean;
  keepScreenAwake?: boolean;
  resume?: boolean;
  account?: string;
  isActive?: () => boolean;
  onProgress?: (event: ProgressEvent) => void;
  onLog?: (level: LogLevel, message: string) => void;
}

export interface DateRestorerDeps {
  api: PhotosApiClient;
  store?: LibraryIndexStore;
  account?: string;
  onProgress?: (event: ProgressEvent) => void;
  onLog?: (level: LogLevel, message: string) => void;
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

function sleepInterruptible(ms: number, isActive: () => boolean): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const stepMs = Math.min(ms, 50);
    let elapsed = 0;
    const tick = (): void => {
      if (!isActive() || elapsed >= ms) {
        resolve();
        return;
      }
      const nextWait = Math.min(stepMs, ms - elapsed);
      elapsed += nextWait;
      setTimeout(tick, nextWait);
    };
    setTimeout(tick, Math.min(stepMs, ms));
  });
}

function rowToRequest(
  row: DateRestoreRow,
  flipTimezone: boolean
): DateRestoreTimestampRequest {
  const tzSec = flipTimezone ? (row[4] === 0 ? 0 : -row[4]) : row[4];
  return {
    dedupKey: row[0],
    timestampSec: row[3],
    timezoneSec: tzSec,
  };
}

/**
 * Resumable, checkpointed JSON Date Restorer engine compatible with
 * `gptk-date-restorer` tuple payloads.
 */
export class DateRestorerEngine {
  private readonly api: PhotosApiClient;
  private readonly store?: LibraryIndexStore;
  private readonly defaultAccount?: string;
  private readonly defaultOnProgress?: (event: ProgressEvent) => void;
  private readonly defaultOnLog?: (level: LogLevel, message: string) => void;
  private readonly memoryCheckpoints = new Map<string, JobCheckpoint>();

  constructor(deps: DateRestorerDeps) {
    this.api = deps.api;
    this.store = deps.store;
    this.defaultAccount = deps.account;
    this.defaultOnProgress = deps.onProgress;
    this.defaultOnLog = deps.onLog;
  }

  /**
   * Validates raw JSON (object or string) against the `DateRestorePayload` schema
   * and blocks execution if `targetAccount` does not match `currentAccount`.
   */
  validatePayload(raw: unknown, currentAccount?: string): DateRestorePayload {
    let parsed: unknown = raw;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch (err: unknown) {
        throw new Error(`Invalid Date Restore JSON: ${errorMessage(err)}`);
      }
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid Date Restore payload: expected a JSON object.');
    }

    const obj = parsed as Record<string, unknown>;

    let targetAccount: string | undefined;
    if (obj.targetAccount !== undefined && obj.targetAccount !== null) {
      if (typeof obj.targetAccount !== 'string') {
        throw new Error('Invalid Date Restore payload: "targetAccount" must be a string.');
      }
      targetAccount = obj.targetAccount.trim() || undefined;
    }

    const activeAccount = (currentAccount ?? this.defaultAccount)?.trim();
    if (
      targetAccount &&
      activeAccount &&
      activeAccount.toLowerCase() !== 'unknown' &&
      targetAccount.toLowerCase() !== activeAccount.toLowerCase()
    ) {
      throw new Error(
        `Account mismatch: payload targets "${targetAccount}" but active account is "${activeAccount}". Aborting to protect your library.`
      );
    }

    if (!Array.isArray(obj.items)) {
      throw new Error('Invalid Date Restore payload: missing "items" array.');
    }
    if (obj.items.length === 0) {
      throw new Error('Invalid Date Restore payload: "items" array is empty.');
    }

    const validatedRows: DateRestoreRow[] = new Array(obj.items.length);
    for (let i = 0; i < obj.items.length; i++) {
      const entry = obj.items[i];
      if (!Array.isArray(entry) || entry.length < 5) {
        throw new Error(
          `Invalid Date Restore row at index ${i}: expected tuple [dedupKey, mediaKey, fileName, tsSec, tzSec, ...].`
        );
      }

      const [dedupKey, mediaKey, fileName, tsSec, tzSec, sourceTag, targetLabel] = entry as unknown[];
      if (typeof dedupKey !== 'string' || dedupKey.trim().length === 0) {
        throw new Error(`Invalid Date Restore row at index ${i}: dedupKey must be a non-empty string.`);
      }
      if (typeof mediaKey !== 'string' || mediaKey.trim().length === 0) {
        throw new Error(`Invalid Date Restore row at index ${i}: mediaKey must be a non-empty string.`);
      }
      if (typeof fileName !== 'string') {
        throw new Error(`Invalid Date Restore row at index ${i}: fileName must be a string.`);
      }
      if (typeof tsSec !== 'number' || !Number.isFinite(tsSec)) {
        throw new Error(`Invalid Date Restore row at index ${i}: timestampSec must be a finite number.`);
      }
      if (Math.abs(tsSec) > 1e11) {
        throw new Error(
          `Invalid Date Restore row at index ${i}: timestampSec (${tsSec}) looks like milliseconds instead of Unix seconds.`
        );
      }
      if (typeof tzSec !== 'number' || !Number.isFinite(tzSec) || Math.abs(tzSec) > 86_400) {
        throw new Error(
          `Invalid Date Restore row at index ${i}: timezoneSec (${String(tzSec)}) must be a finite number within [-86400, 86400].`
        );
      }
      if (sourceTag !== undefined && sourceTag !== null && typeof sourceTag !== 'string') {
        throw new Error(`Invalid Date Restore row at index ${i}: sourceTag must be a string if present.`);
      }
      if (targetLabel !== undefined && targetLabel !== null && typeof targetLabel !== 'string') {
        throw new Error(`Invalid Date Restore row at index ${i}: targetLabel must be a string if present.`);
      }

      const row: DateRestoreRow = [
        dedupKey,
        mediaKey,
        fileName,
        Math.trunc(tsSec),
        Math.trunc(tzSec),
      ];
      if (typeof sourceTag === 'string') {
        row[5] = sourceTag;
      }
      if (typeof targetLabel === 'string') {
        row[6] = targetLabel;
      }
      validatedRows[i] = row;
    }

    const generatedAt =
      typeof obj.generatedAt === 'string' ? obj.generatedAt : undefined;

    return {
      targetAccount,
      generatedAt,
      items: validatedRows,
    };
  }

  /**
   * Safety canary check on the first item of a payload:
   * reads `getItemInfo` before, sends a single `setItemsTimestamp`, and reads `getItemInfo` after.
   */
  async testOneItem(
    payload: DateRestorePayload,
    flipTimezone = false
  ): Promise<DateRestoreTestResult> {
    const validated = this.validatePayload(payload);
    const row = validated.items[0];
    const mediaKey = row[1];

    const before = await this.api.getItemInfo(mediaKey);
    const sent = rowToRequest(row, flipTimezone);
    await this.api.setItemsTimestamp([sent]);
    const after = await this.api.getItemInfo(mediaKey);

    return {
      row,
      before,
      after,
      sent,
    };
  }

  /**
   * Executes a resumable, checkpointed batch timestamp restore with recursive
   * bisection on batch rejections, pacing delay, Wake Lock, and live callbacks.
   */
  async runRestore(
    payload: DateRestorePayload,
    options: DateRestoreRunOptions = {}
  ): Promise<DateRestoreResult> {
    const startMs = Date.now();
    const account = options.account ?? this.defaultAccount;
    const validated = this.validatePayload(payload, account);

    const checkpointId = options.checkpointId ?? DEFAULT_DATE_RESTORE_CHECKPOINT_ID;
    const batchSize = Math.max(1, Math.floor(options.batchSize ?? 50));
    const delayMs = Math.max(0, options.delayMs ?? 0);
    const flipTimezone = Boolean(options.flipTimezone);
    const keepScreenAwake = options.keepScreenAwake !== false;
    const resume = options.resume !== false;
    const isActive = options.isActive ?? (() => true);
    const onProgress = options.onProgress ?? this.defaultOnProgress;
    const onLog = options.onLog ?? this.defaultOnLog;

    const total = validated.items.length;
    const completedKeys = new Set<string>();
    const failedKeys = new Set<string>();
    let checkpointCreatedAt = startMs;
    let cursorIndex = 0;

    if (resume) {
      const saved = await this.loadCheckpoint(checkpointId);
      if (saved) {
        checkpointCreatedAt = saved.createdAt;
        for (const key of saved.completedKeys) {
          completedKeys.add(key);
        }
        for (const key of saved.failedKeys) {
          failedKeys.add(key);
        }
        cursorIndex = Math.max(0, Math.min(total, saved.cursorIndex));
      }
    }

    const skipped = cursorIndex;
    let applied = 0;
    let failed = 0;
    let stopped = false;
    let rejectionsWithoutSuccess = 0;
    let capExceeded = false;

    const saveProgress = async (): Promise<void> => {
      const cp: JobCheckpoint = {
        id: checkpointId,
        account: account ?? 'default',
        actionId: 'dateRestore',
        source: 'library',
        createdAt: checkpointCreatedAt,
        updatedAt: Date.now(),
        totalKeys: total,
        completedKeys: Array.from(completedKeys),
        failedKeys: Array.from(failedKeys),
        cursorIndex,
      };
      await this.saveCheckpoint(cp);
    };

    const emitProgress = (message: string): void => {
      const current = Math.min(total, skipped + applied + failed);
      const elapsedMs = Date.now() - startMs;
      const doneThisRun = applied + failed;
      const itemsPerSec =
        elapsedMs > 0 && doneThisRun > 0
          ? Math.round((doneThisRun / elapsedMs) * 1000)
          : undefined;
      onProgress?.({
        phase: 'restore',
        current,
        total,
        message,
        elapsedMs,
        itemsPerSec,
      });
    };

    if (skipped > 0) {
      onLog?.(
        'info',
        `Resuming Date Restore from cursor ${skipped}/${total} (checkpoint "${checkpointId}").`
      );
    }

    const wakeLock = keepScreenAwake ? await acquireWakeLock() : null;

    const advanceCursor = (): void => {
      while (cursorIndex < total) {
        const key = validated.items[cursorIndex][0];
        if (completedKeys.has(key) || failedKeys.has(key)) {
          cursorIndex++;
        } else {
          break;
        }
      }
    };

    const processBatch = async (rows: DateRestoreRow[]): Promise<void> => {
      if (rows.length === 0) return;

      if (!isActive()) {
        stopped = true;
        return;
      }
      if (stopped || capExceeded) {
        return;
      }

      const requests = rows.map((row) => rowToRequest(row, flipTimezone));

      try {
        await this.api.setItemsTimestamp(requests);
        rejectionsWithoutSuccess = 0;
        for (const row of rows) {
          completedKeys.add(row[0]);
          applied++;
        }
        advanceCursor();
        await saveProgress();
        emitProgress(`Restored ${skipped + applied}/${total} items`);
      } catch (error: unknown) {
        if (error instanceof TaskStoppedError || !isActive()) {
          stopped = true;
          return;
        }

        if (isBisectableRejection(error)) {
          rejectionsWithoutSuccess++;

          if (rows.length === 1) {
            const badRow = rows[0];
            failedKeys.add(badRow[0]);
            failed++;
            advanceCursor();
            await saveProgress();
            onLog?.(
              'warn',
              `Date Restore: item ${badRow[0]} (${badRow[2]}) rejected: ${errorMessage(error)}`
            );
            emitProgress(`Item rejected (${badRow[2]})`);
            if (rejectionsWithoutSuccess >= MAX_REJECTIONS_WITHOUT_SUCCESS) {
              capExceeded = true;
              onLog?.(
                'error',
                `Date Restore: hit ${MAX_REJECTIONS_WITHOUT_SUCCESS} consecutive API rejections without success; halting.`
              );
            }
            return;
          }

          if (rejectionsWithoutSuccess >= MAX_REJECTIONS_WITHOUT_SUCCESS) {
            capExceeded = true;
            onLog?.(
              'error',
              `Date Restore: hit ${MAX_REJECTIONS_WITHOUT_SUCCESS} consecutive API rejections without success; halting bisection.`
            );
            return;
          }

          const mid = Math.ceil(rows.length / 2);
          const left = rows.slice(0, mid);
          const right = rows.slice(mid);
          onLog?.(
            'debug',
            `Date Restore: batch of ${rows.length} rejected; bisecting into ${left.length} + ${right.length}.`
          );

          await processBatch(left);
          if (!isActive()) {
            stopped = true;
            return;
          }
          if (stopped || capExceeded) return;
          await processBatch(right);
          return;
        }

        // Transport failure (retryable: true) or unexpected error: DO NOT bisect.
        onLog?.(
          'error',
          `Date Restore: transport error on batch of ${rows.length} (not bisecting): ${errorMessage(error)}`
        );
        for (const row of rows) {
          failedKeys.add(row[0]);
          failed++;
        }
        advanceCursor();
        await saveProgress();
        emitProgress(`Transport error on batch of ${rows.length}`);
      }
    };

    try {
      let idx = cursorIndex;
      while (idx < total) {
        if (!isActive()) {
          stopped = true;
          break;
        }
        if (capExceeded) {
          break;
        }

        const batch: DateRestoreRow[] = [];
        while (idx < total && batch.length < batchSize) {
          const row = validated.items[idx++];
          if (completedKeys.has(row[0])) {
            continue;
          }
          batch.push(row);
        }

        if (batch.length === 0) {
          advanceCursor();
          continue;
        }

        await processBatch(batch);

        if (stopped || capExceeded || !isActive()) {
          if (!isActive()) stopped = true;
          break;
        }

        if (delayMs > 0 && idx < total) {
          await sleepInterruptible(delayMs, isActive);
          if (!isActive()) {
            stopped = true;
            break;
          }
        }
      }

      advanceCursor();
      await saveProgress();
    } finally {
      await releaseWakeLock(wakeLock);
    }

    const elapsedMs = Date.now() - startMs;
    onLog?.(
      stopped ? 'warn' : 'success',
      `Date Restore ${stopped ? 'stopped' : 'complete'}: ${applied} applied, ${failed} failed, ${skipped} skipped (cursor ${cursorIndex}/${total}).`
    );

    return {
      total,
      applied,
      failed,
      skipped,
      stopped,
      elapsedMs,
      cursorIndex,
    };
  }

  /**
   * Convenience alias compatible with UI panel callers (`canaryOnly` runs `testOneItem`).
   */
  async restore(
    payload: DateRestorePayload,
    options: DateRestoreRunOptions & { canaryOnly?: boolean } = {}
  ): Promise<DateRestoreResult> {
    if (options.canaryOnly) {
      const startMs = Date.now();
      await this.testOneItem(payload, Boolean(options.flipTimezone));
      return {
        total: payload.items.length,
        applied: 1,
        failed: 0,
        skipped: 0,
        stopped: false,
        elapsedMs: Date.now() - startMs,
        cursorIndex: 1,
      };
    }
    return this.runRestore(payload, options);
  }

  /**
   * Returns the saved resume cursor index for `checkpointId`, or `0` if none exists.
   */
  async getSavedCursor(
    checkpointId = DEFAULT_DATE_RESTORE_CHECKPOINT_ID
  ): Promise<number> {
    const saved = await this.loadCheckpoint(checkpointId);
    return saved ? Math.max(0, saved.cursorIndex) : 0;
  }

  /**
   * Clears any saved checkpoint for `checkpointId`.
   */
  async resetCheckpoint(
    checkpointIdOrPayload: string | DateRestorePayload | null = DEFAULT_DATE_RESTORE_CHECKPOINT_ID
  ): Promise<void> {
    const checkpointId =
      typeof checkpointIdOrPayload === 'string' && checkpointIdOrPayload.trim().length > 0
        ? checkpointIdOrPayload
        : DEFAULT_DATE_RESTORE_CHECKPOINT_ID;
    this.memoryCheckpoints.delete(checkpointId);
    if (this.store) {
      await this.store.deleteCheckpoint(checkpointId);
    }
  }

  private async loadCheckpoint(id: string): Promise<JobCheckpoint | null> {
    if (this.store) {
      return this.store.getCheckpoint(id);
    }
    return this.memoryCheckpoints.get(id) ?? null;
  }

  private async saveCheckpoint(cp: JobCheckpoint): Promise<void> {
    if (this.store) {
      await this.store.saveCheckpoint(cp);
      return;
    }
    this.memoryCheckpoints.set(cp.id, cp);
  }
}
