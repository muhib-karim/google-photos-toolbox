import { getSessionContext } from '../env/session';
import type { BatchRpcCall, BatchRpcResult, SessionContext } from '../types';
import { AimdController } from './aimd';

/**
 * Error thrown by {@link BatchExecuteTransport}.
 *
 * `retryable` is `false` when Google returned a deterministic rejection in the
 * `wrb.fr` envelope (e.g., an error status code or repeated missing payloads),
 * allowing batch write runners to isolate rejected items instead of retrying.
 */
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

/** True when Google explicitly rejected the RPC (non-retryable), as opposed to a transport failure. */
export function isApiRejection(error: unknown): error is ApiRequestError {
  return error instanceof ApiRequestError && !error.retryable;
}

/**
 * Thrown before sending or retrying an RPC when the owning task has been stopped.
 */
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
  readonly status: number;

  constructor(status: number, statusText: string) {
    super(`HTTP ${status} ${statusText}`.trim());
    this.name = 'HttpStatusError';
    this.status = status;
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

function isTimeoutOrAbortError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const name = (error as { name: unknown }).name;
    return name === 'TimeoutError' || name === 'AbortError';
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function collectWrbEnvelopes(node: unknown, out: unknown[][]): void {
  if (!Array.isArray(node)) return;
  if (node[0] === 'wrb.fr') {
    out.push(node);
    return;
  }
  for (const item of node) {
    if (Array.isArray(item)) {
      collectWrbEnvelopes(item, out);
    }
  }
}

/**
 * Extracts all `wrb.fr` envelopes from a Google Photos `rt=c` chunked `batchexecute`
 * response body, handling both multi-envelope lines and multiple lines.
 */
export function extractWrbEnvelopes(responseBody: string): unknown[][] {
  const envelopes: unknown[][] = [];
  const lines = responseBody.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('[') || !trimmed.includes('"wrb.fr"')) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      collectWrbEnvelopes(parsed, envelopes);
    } catch {
      // Ignore non-JSON or fragmented lines; fallback handles pretty-printed bodies below.
    }
  }

  if (envelopes.length === 0) {
    const stripped = responseBody.replace(/^\)\]\}'\s*/, '').trim();
    if (stripped.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(stripped);
        collectWrbEnvelopes(parsed, envelopes);
      } catch {
        // Malformed body; caller handles empty envelope list.
      }
    }
  }

  return envelopes;
}

function extractEnvelopeErrorCode(envelope: unknown[]): number | undefined {
  const status = envelope[5];
  const code = Array.isArray(status) ? status[0] : status;
  return typeof code === 'number' ? code : undefined;
}

function buildBatchExecuteUrl(session: SessionContext, uniqueRpcids: string[]): string {
  const encodedRpcids = uniqueRpcids.map((id) => encodeURIComponent(id)).join(',');
  const parts: string[] = [
    `rpcids=${encodedRpcids}`,
    `source-path=${encodeURIComponent(session.pathname)}`,
    `f.sid=${encodeURIComponent(session['f.sid'])}`,
    `bl=${encodeURIComponent(session.bl)}`,
    'pageId=none',
    'rt=c',
  ];
  if (typeof session.rapt === 'string' && session.rapt.length > 0) {
    parts.push(`rapt=${encodeURIComponent(session.rapt)}`);
  }
  return `https://photos.google.com${session.path}data/batchexecute?${parts.join('&')}`;
}

function buildFormBody(wrappedRequest: unknown[][][], at: string): string {
  return `f.req=${encodeURIComponent(JSON.stringify(wrappedRequest))}&at=${encodeURIComponent(at)}&`;
}

/**
 * Reliable, AIMD-throttled Google Photos `batchexecute` HTTP transport supporting
 * both single RPC requests and true multi-RPC batchexecute multiplexing.
 */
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
      throw new TaskStoppedError(
        `${label} was not ${isRetry ? 'retried' : 'sent'} because the task was stopped`
      );
    }
  }

  private decodeEnvelope<T>(envelope: unknown[], rpcid: string): T {
    const rawPayload = envelope[2];
    if (rawPayload === null || rawPayload === undefined || rawPayload === '') {
      const code = extractEnvelopeErrorCode(envelope);
      if (code !== undefined) {
        throw new ApiRequestError(`Google API error ${code} for ${rpcid}`, {
          rpcid,
          code,
          retryable: false,
        });
      }
      throw new MissingPayloadError();
    }
    return JSON.parse(String(rawPayload)) as T;
  }

  private recordTransportError(error: unknown): Error {
    const err = error instanceof Error ? error : new Error(String(error));
    if (error instanceof HttpStatusError && error.status === 429) {
      this.aimd.onThrottle();
    } else if (!(error instanceof MissingPayloadError)) {
      this.aimd.onError();
    }
    return err;
  }

  private async backoffIfNeeded(label: string, attempt: number): Promise<void> {
    if (attempt >= this.maxRetries) return;
    this.assertActive(label, true);
    const delay = this.aimd.backoffDelayMs(attempt, this.retryBaseDelayMs);
    if (delay > 0) {
      await sleep(delay);
    }
  }

  private async postBatchExecute(url: string, body: string): Promise<{ responseBody: string; latencyMs: number }> {
    const startedAt = Date.now();
    try {
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
        },
        body,
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });

      if (!response.ok) {
        throw new HttpStatusError(response.status, response.statusText);
      }

      const responseBody = await response.text();
      if (!responseBody || responseBody.trim().length === 0) {
        throw new Error('Empty response body');
      }

      return { responseBody, latencyMs: Date.now() - startedAt };
    } catch (error) {
      if (isTimeoutOrAbortError(error)) {
        throw new Error(`Request timed out after ${this.requestTimeoutMs / 1000}s`);
      }
      throw error;
    }
  }

  /**
   * Sends a single RPC request to Google Photos `batchexecute` with AIMD throttling,
   * timeout protection, response validation, and exact rejection/retry semantics.
   */
  async request<T = unknown>(rpcid: string, payload: unknown): Promise<T> {
    let lastError: Error | null = null;
    let missingPayloadAttempts = 0;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      this.assertActive(rpcid, attempt > 1);

      const session = getSessionContext();
      const url = buildBatchExecuteUrl(session, [rpcid]);
      const body = buildFormBody([[[rpcid, JSON.stringify(payload), null, 'generic']]], session.at);

      await this.aimd.acquire();
      try {
        this.assertActive(rpcid, attempt > 1);

        const { responseBody, latencyMs } = await this.postBatchExecute(url, body);
        const envelopes = extractWrbEnvelopes(responseBody);

        if (envelopes.length === 0) {
          throw new Error('No wrb.fr envelope found in response');
        }

        const envelope =
          envelopes.find((env) => env[6] === 'generic' && env[1] === rpcid) ??
          envelopes.find((env) => env[6] === 'generic') ??
          envelopes[0];

        if (!Array.isArray(envelope)) {
          throw new Error('Malformed wrb.fr envelope');
        }

        const parsed = this.decodeEnvelope<T>(envelope, rpcid);
        this.aimd.onSuccess(latencyMs);
        return parsed;
      } catch (error) {
        if (error instanceof TaskStoppedError || isApiRejection(error)) {
          throw error;
        }

        lastError = this.recordTransportError(error);
        if (error instanceof MissingPayloadError) {
          missingPayloadAttempts++;
        }
      } finally {
        this.aimd.release();
      }

      await this.backoffIfNeeded(rpcid, attempt);
    }

    throw new ApiRequestError(
      `${rpcid} request failed after ${this.maxRetries} attempts: ${lastError?.message ?? 'unknown error'}`,
      {
        rpcid,
        retryable: missingPayloadAttempts < this.maxRetries,
      }
    );
  }

  /**
   * Multiplexes RPC calls into chunks of up to `maxBatchSize` (default 20) calls per
   * `batchexecute` HTTP POST, matching responses by their tag (`"1"`, `"2"`, ...)
   * and isolating per-item API errors without failing sibling calls.
   */
  async requestBatch(calls: BatchRpcCall[]): Promise<BatchRpcResult[]> {
    if (calls.length === 0) return [];

    const allResults: BatchRpcResult[] = [];
    for (let offset = 0; offset < calls.length; offset += this.maxBatchSize) {
      const chunk = calls.slice(offset, offset + this.maxBatchSize);
      const chunkResults = await this.executeBatchChunk(chunk);
      allResults.push(...chunkResults);
    }
    return allResults;
  }

  private async executeBatchChunk(chunk: BatchRpcCall[]): Promise<BatchRpcResult[]> {
    const results: Array<BatchRpcResult | undefined> = new Array<BatchRpcResult | undefined>(chunk.length);
    const missingPayloadCounts = new Array<number>(chunk.length).fill(0);
    const lastErrors = new Array<Error | undefined>(chunk.length);
    let pendingIndices = chunk.map((_, idx) => idx);
    let shouldDegradeToSingleRpc = false;

    for (let attempt = 1; attempt <= this.maxRetries && pendingIndices.length > 0; attempt++) {
      this.assertActive('Batch request', attempt > 1);

      const session = getSessionContext();
      const activeCalls = pendingIndices.map((idx) => chunk[idx]!);
      const uniqueRpcids = Array.from(new Set(activeCalls.map((call) => call.rpcid)));
      const innerBatch = activeCalls.map((call, pos) => [
        call.rpcid,
        JSON.stringify(call.payload),
        null,
        String(pos + 1),
      ]);

      const url = buildBatchExecuteUrl(session, uniqueRpcids);
      const body = buildFormBody([innerBatch], session.at);

      await this.aimd.acquire();
      try {
        this.assertActive('Batch request', attempt > 1);

        const { responseBody, latencyMs } = await this.postBatchExecute(url, body);
        const envelopes = extractWrbEnvelopes(responseBody);

        if (envelopes.length === 0) {
          throw new Error('No wrb.fr envelope found in response');
        }

        const byTag = new Map<string, unknown[]>();
        for (const env of envelopes) {
          const rawTag = env[6];
          if (rawTag != null) {
            const tagKey = String(rawTag);
            if (!byTag.has(tagKey)) {
              byTag.set(tagKey, env);
            }
          }
        }
        // Fallback when a single-item batch receives a "generic" or untagged envelope.
        if (pendingIndices.length === 1 && !byTag.has('1') && envelopes.length === 1) {
          byTag.set('1', envelopes[0]!);
        }

        // If Google ignored numeric batch tags on a multi-call batch (e.g. returned only "generic"),
        // degrade immediately to standard single-RPC requests instead of retrying an unsupported batch shape.
        if (pendingIndices.length > 1) {
          let matchedNumericTags = 0;
          for (let pos = 0; pos < pendingIndices.length; pos++) {
            if (byTag.has(String(pos + 1))) {
              matchedNumericTags++;
            }
          }
          if (matchedNumericTags === 0) {
            shouldDegradeToSingleRpc = true;
            break;
          }
        }

        const nextPending: number[] = [];
        let hadTransportOrEnvelopeIssue = false;

        for (let pos = 0; pos < pendingIndices.length; pos++) {
          const origIdx = pendingIndices[pos]!;
          const call = chunk[origIdx]!;
          const tag = String(pos + 1);
          const env = byTag.get(tag);

          if (!env) {
            hadTransportOrEnvelopeIssue = true;
            lastErrors[origIdx] = new Error(`Missing wrb.fr envelope for batch tag "${tag}" (${call.rpcid})`);
            nextPending.push(origIdx);
            continue;
          }

          try {
            results[origIdx] = {
              rpcid: call.rpcid,
              ok: true,
              data: this.decodeEnvelope(env, call.rpcid),
            };
          } catch (err) {
            if (isApiRejection(err)) {
              results[origIdx] = { rpcid: call.rpcid, ok: false, error: err };
            } else if (err instanceof MissingPayloadError) {
              missingPayloadCounts[origIdx] = (missingPayloadCounts[origIdx] ?? 0) + 1;
              lastErrors[origIdx] = err;
              nextPending.push(origIdx);
            } else {
              hadTransportOrEnvelopeIssue = true;
              lastErrors[origIdx] = err instanceof Error ? err : new Error(String(err));
              nextPending.push(origIdx);
            }
          }
        }

        pendingIndices = nextPending;

        if (pendingIndices.length === 0) {
          this.aimd.onSuccess(latencyMs);
          break;
        }
        if (hadTransportOrEnvelopeIssue) {
          this.aimd.onError();
        }
      } catch (error) {
        if (error instanceof TaskStoppedError) {
          throw error;
        }

        // If Google returns HTTP 400 to a multi-call multiplexed batch, degrade immediately
        // to battle-tested individual single-RPC calls (exact GPTK wire format).
        if (
          error instanceof HttpStatusError &&
          error.status === 400 &&
          pendingIndices.length > 1
        ) {
          shouldDegradeToSingleRpc = true;
          break;
        }

        const err = this.recordTransportError(error);
        for (const origIdx of pendingIndices) {
          lastErrors[origIdx] = err;
        }
      } finally {
        this.aimd.release();
      }

      if (pendingIndices.length > 0) {
        await this.backoffIfNeeded('Batch request', attempt);
      }
    }

    // Automatic single-RPC safety net: if a multi-call batch could not be fulfilled via
    // multiplexing (HTTP 400, untagged envelopes, or unresolved multiplexed failures),
    // send each remaining call individually using the canonical single-RPC wire format.
    if (chunk.length > 1 && (shouldDegradeToSingleRpc || pendingIndices.length > 0)) {
      const remaining = [...pendingIndices];
      pendingIndices = [];
      for (const origIdx of remaining) {
        this.assertActive('Batch request', true);
        const call = chunk[origIdx]!;
        try {
          const data = await this.request(call.rpcid, call.payload);
          results[origIdx] = {
            rpcid: call.rpcid,
            ok: true,
            data,
          };
        } catch (err) {
          if (err instanceof TaskStoppedError) {
            throw err;
          }
          results[origIdx] = {
            rpcid: call.rpcid,
            ok: false,
            error:
              err instanceof ApiRequestError
                ? err
                : new ApiRequestError(
                    `${call.rpcid} request failed: ${err instanceof Error ? err.message : String(err)}`,
                    { rpcid: call.rpcid, retryable: true }
                  ),
          };
        }
      }
    }

    for (const origIdx of pendingIndices) {
      const call = chunk[origIdx]!;
      const errMessage = lastErrors[origIdx]?.message ?? 'unknown error';
      results[origIdx] = {
        rpcid: call.rpcid,
        ok: false,
        error: new ApiRequestError(
          `${call.rpcid} request failed after ${this.maxRetries} attempts: ${errMessage}`,
          {
            rpcid: call.rpcid,
            retryable: (missingPayloadCounts[origIdx] ?? 0) < this.maxRetries,
          }
        ),
      };
    }

    return results as BatchRpcResult[];
  }
}
