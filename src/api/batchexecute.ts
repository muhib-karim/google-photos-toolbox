import { errorMessage, sleep } from '../engine/shared';
import { getSessionContext } from '../env/session';
import type { BatchRpcCall, BatchRpcResult, SessionContext } from '../types';
import { AimdController } from './aimd';

export class ApiRequestError extends Error {
  readonly rpcid: string;
  readonly code: number | undefined;
  readonly retryable: boolean;
  constructor(message: string, options: { rpcid: string; code?: number; retryable: boolean }) {
    super(message);
    this.name = 'ApiRequestError';
    this.rpcid = options.rpcid;
    this.code = options.code;
    this.retryable = options.retryable;
  }
}

export const isApiRejection = (error: unknown): error is ApiRequestError =>
  error instanceof ApiRequestError && !error.retryable;

export class TaskStoppedError extends Error {
  constructor(message = 'Task was stopped') {
    super(message);
    this.name = 'TaskStoppedError';
  }
}

class MissingPayloadError extends Error {
  constructor() {
    super('Missing payload in response');
    this.name = 'MissingPayloadError';
  }
}

class HttpStatusError extends Error {
  constructor(readonly status: number, statusText: string) {
    super(`HTTP ${status} ${statusText}`.trim());
    this.name = 'HttpStatusError';
  }
}

export interface BatchExecuteTransportOptions {
  isTaskActive?: () => boolean;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  requestTimeoutMs?: number;
  maxBatchSize?: number;
  aimd?: AimdController;
}

const isTimeoutOrAbort = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'name' in err &&
  ((err as { name: unknown }).name === 'TimeoutError' || (err as { name: unknown }).name === 'AbortError');

function collectEnvelopes(node: unknown, out: unknown[][]): void {
  if (!Array.isArray(node)) return;
  if (node[0] === 'wrb.fr') { out.push(node); return; }
  for (const item of node) if (Array.isArray(item)) collectEnvelopes(item, out);
}

/** Extracts all `wrb.fr` envelopes from a Google Photos `rt=c` chunked `batchexecute` response. */
export function extractWrbEnvelopes(responseBody: string): unknown[][] {
  const envelopes: unknown[][] = [];
  for (const line of responseBody.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('[') || !trimmed.includes('"wrb.fr"')) continue;
    try { collectEnvelopes(JSON.parse(trimmed), envelopes); } catch { /* ignore fragments */ }
  }
  if (envelopes.length === 0) {
    const stripped = responseBody.replace(/^\)\]\}'\s*/, '').trim();
    if (stripped.startsWith('[')) {
      try { collectEnvelopes(JSON.parse(stripped), envelopes); } catch { /* malformed */ }
    }
  }
  return envelopes;
}

function buildUrl(session: SessionContext, rpcids: string[]): string {
  const parts = [
    `rpcids=${rpcids.map(encodeURIComponent).join(',')}`,
    `source-path=${encodeURIComponent(session.pathname)}`,
    `f.sid=${encodeURIComponent(session['f.sid'])}`,
    `bl=${encodeURIComponent(session.bl)}`,
    'pageId=none',
    'rt=c',
  ];
  if (session.rapt) parts.push(`rapt=${encodeURIComponent(session.rapt)}`);
  return `https://photos.google.com${session.path}data/batchexecute?${parts.join('&')}`;
}

const buildBody = (wrapped: unknown[][][], at: string): string =>
  `f.req=${encodeURIComponent(JSON.stringify(wrapped))}&at=${encodeURIComponent(at)}&`;

/** AIMD-throttled Google Photos `batchexecute` transport supporting single and multiplexed RPCs. */
export class BatchExecuteTransport {
  readonly aimd: AimdController;
  readonly maxBatchSize: number;
  private readonly isTaskActive: () => boolean;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly requestTimeoutMs: number;

  constructor(options: BatchExecuteTransportOptions = {}) {
    this.isTaskActive = options.isTaskActive ?? (() => true);
    this.maxRetries = Math.max(1, Math.floor(options.maxRetries ?? 3));
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? 1_500);
    this.requestTimeoutMs = Math.max(1, options.requestTimeoutMs ?? 60_000);
    this.maxBatchSize = Math.min(25, Math.max(1, Math.floor(options.maxBatchSize ?? 20)));
    this.aimd = options.aimd ?? new AimdController();
  }

  private assertActive(label: string, isRetry: boolean): void {
    if (!this.isTaskActive()) {
      throw new TaskStoppedError(`${label} was not ${isRetry ? 'retried' : 'sent'} because the task was stopped`);
    }
  }

  private decodeEnvelope<T>(envelope: unknown[], rpcid: string): T {
    const raw = envelope[2];
    if (raw === null || raw === undefined || raw === '') {
      const status = envelope[5];
      const code = Array.isArray(status) ? status[0] : status;
      if (typeof code === 'number') {
        throw new ApiRequestError(`Google API error ${code} for ${rpcid}`, { rpcid, code, retryable: false });
      }
      throw new MissingPayloadError();
    }
    return JSON.parse(String(raw)) as T;
  }

  private recordError(error: unknown): Error {
    const err = error instanceof Error ? error : new Error(String(error));
    if (error instanceof HttpStatusError && error.status === 429) this.aimd.onThrottle();
    else if (!(error instanceof MissingPayloadError)) this.aimd.onError();
    return err;
  }

  private async backoff(label: string, attempt: number): Promise<void> {
    if (attempt >= this.maxRetries) return;
    this.assertActive(label, true);
    const delay = this.aimd.backoffDelayMs(attempt, this.retryBaseDelayMs);
    if (delay > 0) await sleep(delay);
  }

  private async post(url: string, body: string): Promise<{ responseBody: string; latencyMs: number }> {
    const startedAt = Date.now();
    try {
      const res = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body,
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
      if (!res.ok) throw new HttpStatusError(res.status, res.statusText);
      const responseBody = await res.text();
      if (!responseBody.trim()) throw new Error('Empty response body');
      return { responseBody, latencyMs: Date.now() - startedAt };
    } catch (error) {
      if (isTimeoutOrAbort(error)) throw new Error(`Request timed out after ${this.requestTimeoutMs / 1000}s`, { cause: error });
      throw error;
    }
  }

  async request<T = unknown>(rpcid: string, payload: unknown): Promise<T> {
    let lastError: Error | null = null;
    let missingCount = 0;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      this.assertActive(rpcid, attempt > 1);
      const session = getSessionContext();
      const url = buildUrl(session, [rpcid]);
      const body = buildBody([[[rpcid, JSON.stringify(payload), null, 'generic']]], session.at);

      await this.aimd.acquire();
      try {
        this.assertActive(rpcid, attempt > 1);
        const { responseBody, latencyMs } = await this.post(url, body);
        const envelopes = extractWrbEnvelopes(responseBody);
        if (envelopes.length === 0) throw new Error('No wrb.fr envelope found in response');
        const env =
          envelopes.find((e) => e[6] === 'generic' && e[1] === rpcid) ??
          envelopes.find((e) => e[6] === 'generic') ??
          envelopes[0];
        if (!Array.isArray(env)) throw new Error('Malformed wrb.fr envelope');
        const parsed = this.decodeEnvelope<T>(env, rpcid);
        this.aimd.onSuccess(latencyMs);
        return parsed;
      } catch (error) {
        if (error instanceof TaskStoppedError || isApiRejection(error)) throw error;
        lastError = this.recordError(error);
        if (error instanceof MissingPayloadError) missingCount++;
      } finally {
        this.aimd.release();
      }
      await this.backoff(rpcid, attempt);
    }

    throw new ApiRequestError(
      `${rpcid} request failed after ${this.maxRetries} attempts: ${lastError?.message ?? 'unknown error'}`,
      { rpcid, retryable: missingCount < this.maxRetries }
    );
  }

  async requestBatch(calls: BatchRpcCall[]): Promise<BatchRpcResult[]> {
    const out: BatchRpcResult[] = [];
    for (let i = 0; i < calls.length; i += this.maxBatchSize) {
      out.push(...(await this.executeBatchChunk(calls.slice(i, i + this.maxBatchSize))));
    }
    return out;
  }

  private async executeBatchChunk(chunk: BatchRpcCall[]): Promise<BatchRpcResult[]> {
    const results = new Array<BatchRpcResult | undefined>(chunk.length);
    const missingCounts = new Array<number>(chunk.length).fill(0);
    const lastErrors = new Array<Error | undefined>(chunk.length);
    let pending = chunk.map((_, idx) => idx);
    let degrade = false;

    for (let attempt = 1; attempt <= this.maxRetries && pending.length > 0; attempt++) {
      this.assertActive('Batch request', attempt > 1);
      const session = getSessionContext();
      const active = pending.map((i) => chunk[i]!);
      const url = buildUrl(session, Array.from(new Set(active.map((c) => c.rpcid))));
      const body = buildBody(
        [active.map((c, pos) => [c.rpcid, JSON.stringify(c.payload), null, String(pos + 1)])],
        session.at
      );

      await this.aimd.acquire();
      try {
        this.assertActive('Batch request', attempt > 1);
        const { responseBody, latencyMs } = await this.post(url, body);
        const envelopes = extractWrbEnvelopes(responseBody);
        if (envelopes.length === 0) throw new Error('No wrb.fr envelope found in response');

        const byTag = new Map<string, unknown[]>();
        for (const env of envelopes) {
          if (env[6] != null && !byTag.has(String(env[6]))) byTag.set(String(env[6]), env);
        }
        if (pending.length === 1 && !byTag.has('1') && envelopes.length === 1) byTag.set('1', envelopes[0]!);
        if (pending.length > 1 && !pending.some((_, pos) => byTag.has(String(pos + 1)))) {
          degrade = true;
          break;
        }

        const nextPending: number[] = [];
        let hadIssue = false;
        for (let pos = 0; pos < pending.length; pos++) {
          const idx = pending[pos]!;
          const call = chunk[idx]!;
          const tag = String(pos + 1);
          const env = byTag.get(tag);
          if (!env) {
            hadIssue = true;
            lastErrors[idx] = new Error(`Missing wrb.fr envelope for batch tag "${tag}" (${call.rpcid})`);
            nextPending.push(idx);
            continue;
          }
          try {
            results[idx] = { rpcid: call.rpcid, ok: true, data: this.decodeEnvelope(env, call.rpcid) };
          } catch (err) {
            if (isApiRejection(err)) {
              results[idx] = { rpcid: call.rpcid, ok: false, error: err };
            } else {
              if (err instanceof MissingPayloadError) missingCounts[idx]++;
              else hadIssue = true;
              lastErrors[idx] = err instanceof Error ? err : new Error(String(err));
              nextPending.push(idx);
            }
          }
        }
        pending = nextPending;
        if (pending.length === 0) { this.aimd.onSuccess(latencyMs); break; }
        if (hadIssue) this.aimd.onError();
      } catch (error) {
        if (error instanceof TaskStoppedError) throw error;
        if (error instanceof HttpStatusError && error.status === 400 && pending.length > 1) {
          degrade = true;
          break;
        }
        const err = this.recordError(error);
        for (const idx of pending) lastErrors[idx] = err;
      } finally {
        this.aimd.release();
      }
      if (pending.length > 0) await this.backoff('Batch request', attempt);
    }

    if (chunk.length > 1 && (degrade || pending.length > 0)) {
      const remaining = [...pending];
      pending = [];
      for (const idx of remaining) {
        this.assertActive('Batch request', true);
        const call = chunk[idx]!;
        try {
          results[idx] = { rpcid: call.rpcid, ok: true, data: await this.request(call.rpcid, call.payload) };
        } catch (err) {
          if (err instanceof TaskStoppedError) throw err;
          results[idx] = {
            rpcid: call.rpcid,
            ok: false,
            error: err instanceof ApiRequestError
              ? err
              : new ApiRequestError(`${call.rpcid} request failed: ${errorMessage(err)}`, { rpcid: call.rpcid, retryable: true }),
          };
        }
      }
    }

    for (const idx of pending) {
      const call = chunk[idx]!;
      results[idx] = {
        rpcid: call.rpcid,
        ok: false,
        error: new ApiRequestError(
          `${call.rpcid} request failed after ${this.maxRetries} attempts: ${lastErrors[idx]?.message ?? 'unknown error'}`,
          { rpcid: call.rpcid, retryable: (missingCounts[idx] ?? 0) < this.maxRetries }
        ),
      };
    }
    return results as BatchRpcResult[];
  }
}
