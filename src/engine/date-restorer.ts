import { TaskStoppedError, isApiRejection } from '../api/batchexecute';
import type { PhotosApiClient } from '../api/client';
import type { LibraryIndexStore } from '../storage/idb-index';
import type { DateRestorePayload, DateRestoreResult, DateRestoreRow, ItemInfo, JobCheckpoint, LogLevel, ProgressEvent } from '../types';
import { MAX_REJECTIONS_WITHOUT_SUCCESS, acquireWakeLock, releaseWakeLock } from './executor';
import { errorMessage, isRecord, sleepInterruptible } from './shared';

export const DEFAULT_DATE_RESTORE_CHECKPOINT_ID = 'date-restore-v1';

export interface DateRestoreTimestampRequest { dedupKey: string; timestampSec: number; timezoneSec: number; }
export interface DateRestoreTestResult { row: DateRestoreRow; before: ItemInfo; after: ItemInfo; sent: DateRestoreTimestampRequest; }
export interface DateRestoreRunOptions {
  checkpointId?: string; batchSize?: number; delayMs?: number; flipTimezone?: boolean;
  keepScreenAwake?: boolean; resume?: boolean; account?: string;
  isActive?: () => boolean; onProgress?: (event: ProgressEvent) => void; onLog?: (level: LogLevel, message: string) => void;
}
export interface DateRestorerDeps {
  api: PhotosApiClient; store?: LibraryIndexStore; account?: string;
  onProgress?: (event: ProgressEvent) => void; onLog?: (level: LogLevel, message: string) => void;
}

const rowToReq = (row: DateRestoreRow, flipTz: boolean): DateRestoreTimestampRequest => ({
  dedupKey: row[0],
  timestampSec: row[3],
  timezoneSec: flipTz ? (row[4] === 0 ? 0 : -row[4]) : row[4],
});

/** Resumable, checkpointed JSON Date Restorer engine compatible with gptk-date-restorer payloads. */
export class DateRestorerEngine {
  private readonly memoryCheckpoints = new Map<string, JobCheckpoint>();

  constructor(private readonly deps: DateRestorerDeps) {}

  validatePayload(raw: unknown, currentAccount?: string): DateRestorePayload {
    let parsed: unknown = raw;
    if (typeof raw === 'string') {
      try { parsed = JSON.parse(raw); } catch (err) { throw new Error(`Invalid Date Restore JSON: ${errorMessage(err)}`, { cause: err }); }
    }
    if (!isRecord(parsed)) throw new Error('Invalid Date Restore payload: expected a JSON object.');

    let targetAccount: string | undefined;
    if (parsed.targetAccount !== undefined && parsed.targetAccount !== null) {
      if (typeof parsed.targetAccount !== 'string') throw new Error('Invalid Date Restore payload: "targetAccount" must be a string.');
      targetAccount = parsed.targetAccount.trim() || undefined;
    }

    const activeAccount = (currentAccount ?? this.deps.account)?.trim();
    if (targetAccount && activeAccount && activeAccount.toLowerCase() !== 'unknown' && targetAccount.toLowerCase() !== activeAccount.toLowerCase()) {
      throw new Error(`Account mismatch: payload targets "${targetAccount}" but active account is "${activeAccount}". Aborting to protect your library.`);
    }

    if (!Array.isArray(parsed.items)) throw new Error('Invalid Date Restore payload: missing "items" array.');
    if (parsed.items.length === 0) throw new Error('Invalid Date Restore payload: "items" array is empty.');

    const items: DateRestoreRow[] = parsed.items.map((entry, i) => {
      if (!Array.isArray(entry) || entry.length < 5) {
        throw new Error(`Invalid Date Restore row at index ${i}: expected tuple [dedupKey, mediaKey, fileName, tsSec, tzSec, ...].`);
      }
      const [dedupKey, mediaKey, fileName, tsSec, tzSec, sourceTag, targetLabel] = entry as unknown[];
      if (typeof dedupKey !== 'string' || !dedupKey.trim()) throw new Error(`Invalid Date Restore row at index ${i}: dedupKey must be a non-empty string.`);
      if (typeof mediaKey !== 'string' || !mediaKey.trim()) throw new Error(`Invalid Date Restore row at index ${i}: mediaKey must be a non-empty string.`);
      if (typeof fileName !== 'string') throw new Error(`Invalid Date Restore row at index ${i}: fileName must be a string.`);
      if (typeof tsSec !== 'number' || !Number.isFinite(tsSec)) throw new Error(`Invalid Date Restore row at index ${i}: timestampSec must be a finite number.`);
      if (Math.abs(tsSec) > 1e11) throw new Error(`Invalid Date Restore row at index ${i}: timestampSec (${tsSec}) looks like milliseconds instead of Unix seconds.`);
      if (typeof tzSec !== 'number' || !Number.isFinite(tzSec) || Math.abs(tzSec) > 86_400) {
        throw new Error(`Invalid Date Restore row at index ${i}: timezoneSec (${String(tzSec)}) must be a finite number within [-86400, 86400].`);
      }
      if (sourceTag !== undefined && sourceTag !== null && typeof sourceTag !== 'string') {
        throw new Error(`Invalid Date Restore row at index ${i}: sourceTag must be a string if present.`);
      }
      if (targetLabel !== undefined && targetLabel !== null && typeof targetLabel !== 'string') {
        throw new Error(`Invalid Date Restore row at index ${i}: targetLabel must be a string if present.`);
      }
      const row: DateRestoreRow = [dedupKey, mediaKey, fileName, Math.trunc(tsSec), Math.trunc(tzSec)];
      if (typeof sourceTag === 'string') row[5] = sourceTag;
      if (typeof targetLabel === 'string') row[6] = targetLabel;
      return row;
    });

    return {
      targetAccount,
      generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : undefined,
      items,
    };
  }

  async testOneItem(payload: DateRestorePayload, flipTimezone = false, isActive?: () => boolean): Promise<DateRestoreTestResult> {
    if (isActive && !isActive()) throw new TaskStoppedError();
    const row = this.validatePayload(payload).items[0];
    if (isActive && !isActive()) throw new TaskStoppedError();
    const before = await this.deps.api.getItemInfo(row[1]);
    if (isActive && !isActive()) throw new TaskStoppedError();
    const sent = rowToReq(row, flipTimezone);
    await this.deps.api.setItemsTimestamp([sent]);
    const after = await this.deps.api.getItemInfo(row[1]);
    return { row, before, after, sent };
  }

  async runRestore(payload: DateRestorePayload, options: DateRestoreRunOptions = {}): Promise<DateRestoreResult> {
    const startMs = Date.now();
    const account = options.account ?? this.deps.account;
    const validated = this.validatePayload(payload, account);
    const checkpointId = options.checkpointId ?? DEFAULT_DATE_RESTORE_CHECKPOINT_ID;
    const batchSize = Math.max(1, Math.floor(options.batchSize ?? 50));
    const delayMs = Math.max(0, options.delayMs ?? 0);
    const flipTz = Boolean(options.flipTimezone);
    const isActive = options.isActive ?? (() => true);
    const onProgress = options.onProgress ?? this.deps.onProgress;
    const onLog = options.onLog ?? this.deps.onLog;

    const total = validated.items.length;
    const completed = new Set<string>();
    const failedSet = new Set<string>();
    let createdAt = startMs, cursorIndex = 0;

    if (options.resume !== false) {
      const saved = await this.loadCheckpoint(checkpointId);
      if (saved) {
        createdAt = saved.createdAt;
        for (const k of saved.completedKeys) completed.add(k);
        for (const k of saved.failedKeys) failedSet.add(k);
        cursorIndex = Math.max(0, Math.min(total, saved.cursorIndex));
      }
    }

    const skipped = cursorIndex;
    let applied = 0, failed = 0, stopped = false, rejections = 0, capExceeded = false;

    const advanceCursor = (): void => {
      while (cursorIndex < total && (completed.has(validated.items[cursorIndex][0]) || failedSet.has(validated.items[cursorIndex][0]))) {
        cursorIndex++;
      }
    };

    const saveProgress = (): Promise<void> =>
      this.saveCheckpoint({
        id: checkpointId, account: account ?? 'default', actionId: 'dateRestore', source: 'library',
        createdAt, updatedAt: Date.now(), totalKeys: total,
        completedKeys: Array.from(completed), failedKeys: Array.from(failedSet), cursorIndex,
      });

    const emitProgress = (message: string): void => {
      const elapsedMs = Date.now() - startMs;
      const done = applied + failed;
      onProgress?.({
        phase: 'restore', current: Math.min(total, skipped + done), total, message, elapsedMs,
        itemsPerSec: elapsedMs > 0 && done > 0 ? Math.round((done / elapsedMs) * 1000) : undefined,
      });
    };

    if (skipped > 0) onLog?.('info', `Resuming Date Restore from cursor ${skipped}/${total} (checkpoint "${checkpointId}").`);
    const wakeLock = options.keepScreenAwake !== false ? await acquireWakeLock() : null;

    const processBatch = async (rows: DateRestoreRow[]): Promise<void> => {
      if (rows.length === 0 || stopped || capExceeded) return;
      if (!isActive()) { stopped = true; return; }

      try {
        await this.deps.api.setItemsTimestamp(rows.map((r) => rowToReq(r, flipTz)));
        rejections = 0;
        for (const r of rows) { completed.add(r[0]); applied++; }
        advanceCursor();
        await saveProgress();
        emitProgress(`Restored ${skipped + applied}/${total} items`);
      } catch (error) {
        if (error instanceof TaskStoppedError || !isActive()) { stopped = true; return; }
        if (isApiRejection(error)) {
          rejections++;
          if (rows.length === 1) {
            const bad = rows[0];
            failedSet.add(bad[0]); failed++;
            advanceCursor();
            await saveProgress();
            onLog?.('warn', `Date Restore: item ${bad[0]} (${bad[2]}) rejected: ${errorMessage(error)}`);
            emitProgress(`Item rejected (${bad[2]})`);
            if (rejections >= MAX_REJECTIONS_WITHOUT_SUCCESS) {
              capExceeded = true;
              onLog?.('error', `Date Restore: hit ${MAX_REJECTIONS_WITHOUT_SUCCESS} consecutive API rejections without success; halting.`);
            }
            return;
          }
          if (rejections >= MAX_REJECTIONS_WITHOUT_SUCCESS) {
            capExceeded = true;
            onLog?.('error', `Date Restore: hit ${MAX_REJECTIONS_WITHOUT_SUCCESS} consecutive API rejections without success; halting bisection.`);
            return;
          }
          const mid = Math.ceil(rows.length / 2);
          onLog?.('debug', `Date Restore: batch of ${rows.length} rejected; bisecting into ${mid} + ${rows.length - mid}.`);
          await processBatch(rows.slice(0, mid));
          if (!isActive()) { stopped = true; return; }
          if (!stopped && !capExceeded) await processBatch(rows.slice(mid));
          return;
        }
        onLog?.('error', `Date Restore: transport error on batch of ${rows.length} (not bisecting): ${errorMessage(error)}`);
        for (const r of rows) { failedSet.add(r[0]); failed++; }
        advanceCursor();
        await saveProgress();
        emitProgress(`Transport error on batch of ${rows.length}`);
      }
    };

    try {
      let idx = cursorIndex;
      while (idx < total && !capExceeded) {
        if (!isActive()) { stopped = true; break; }
        const batch: DateRestoreRow[] = [];
        while (idx < total && batch.length < batchSize) {
          const row = validated.items[idx++];
          if (!completed.has(row[0])) batch.push(row);
        }
        if (batch.length === 0) { advanceCursor(); continue; }
        await processBatch(batch);
        if (stopped || capExceeded || !isActive()) { if (!isActive()) stopped = true; break; }
        if (delayMs > 0 && idx < total && !(await sleepInterruptible(delayMs, isActive))) { stopped = true; break; }
      }
      advanceCursor();
      await saveProgress();
    } finally {
      await releaseWakeLock(wakeLock);
    }

    const elapsedMs = Date.now() - startMs;
    onLog?.(stopped ? 'warn' : 'success', `Date Restore ${stopped ? 'stopped' : 'complete'}: ${applied} applied, ${failed} failed, ${skipped} skipped (cursor ${cursorIndex}/${total}).`);
    return { total, applied, failed, skipped, stopped, elapsedMs, cursorIndex };
  }

  async getSavedCursor(checkpointId = DEFAULT_DATE_RESTORE_CHECKPOINT_ID): Promise<number> {
    const saved = await this.loadCheckpoint(checkpointId);
    return saved ? Math.max(0, saved.cursorIndex) : 0;
  }

  async resetCheckpoint(idOrPayload: string | DateRestorePayload | null = DEFAULT_DATE_RESTORE_CHECKPOINT_ID): Promise<void> {
    const id = typeof idOrPayload === 'string' && idOrPayload.trim() ? idOrPayload : DEFAULT_DATE_RESTORE_CHECKPOINT_ID;
    this.memoryCheckpoints.delete(id);
    if (this.deps.store) await this.deps.store.deleteCheckpoint(id);
  }

  private loadCheckpoint(id: string): Promise<JobCheckpoint | null> {
    return this.deps.store ? this.deps.store.getCheckpoint(id) : Promise.resolve(this.memoryCheckpoints.get(id) ?? null);
  }

  private async saveCheckpoint(cp: JobCheckpoint): Promise<void> {
    if (this.deps.store) await this.deps.store.saveCheckpoint(cp);
    else this.memoryCheckpoints.set(cp.id, cp);
  }
}
