import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AimdController,
  ApiRequestError,
  BatchExecuteTransport,
  PhotosApiClient,
  RPC_IDS,
  TaskStoppedError,
  extractWrbEnvelopes,
  isApiRejection,
} from '../src/api';
import { setSessionOverride } from '../src/env/session';
import type { SessionContext } from '../src/types';
import EWgK9e from './fixtures/parser/EWgK9e.json';
import EzwWhf from './fixtures/parser/EzwWhf.json';
import fDcn4b from './fixtures/parser/fDcn4b.json';

const DEFAULT_SESSION: SessionContext = {
  account: 'user@example.com',
  at: 'AF1Q_csrf_token',
  'f.sid': '1234567890',
  bl: 'boq_photosuiserver_20260101.00_p0',
  path: '/u/0/',
  pathname: '/u/0/',
};

function makeBatchBody(envelopes: unknown[][], multiline = false): string {
  if (!multiline) {
    const json = JSON.stringify(envelopes);
    return `)]}'\n\n${json.length}\n${json}\n25\n[["di",10],["af.httprm",9]]\n`;
  }
  const chunks = envelopes.map((env) => {
    const json = JSON.stringify([env]);
    return `${json.length}\n${json}`;
  });
  return `)]}'\n\n${chunks.join('\n')}\n`;
}

function makeResponse(body: string, status = 200, statusText?: string): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: statusText ?? (status === 200 ? 'OK' : 'Error'),
    text: () => Promise.resolve(body),
  } as Response;
}

function parseFormBody(init: RequestInit | undefined): { fReq: unknown[][][]; at: string | null } {
  const params = new URLSearchParams(String(init?.body ?? ''));
  const rawFReq = params.get('f.req');
  return {
    fReq: rawFReq ? (JSON.parse(rawFReq) as unknown[][][]) : [],
    at: params.get('at'),
  };
}

beforeEach(() => {
  setSessionOverride(DEFAULT_SESSION);
});

afterEach(() => {
  setSessionOverride(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// ─── RPC_IDS ──────────────────────────────────────────────────────────

describe('RPC_IDS', () => {
  it('contains all 32 unique Google Photos batchexecute RPC IDs', () => {
    const expected = [
      'lcxiM', 'EzkLib', 'swbisb', 'zy0IHe', 'nMFwOc', 'XwAOJf', 'F2A0H', 'Z5xsfc',
      'snAcKc', 'ycV3Nd', 'OXvT9d', 'E1Cajb', 'laUYf', 'QD9nKf', 'Ftfh0', 'w7TP3c',
      'StLnCe', 'Pp2Xxe', 'EzwWhf', 'pLFTfd', 'yCLA7', 'dnv2s', 'LjmOue', 'V8RKJ',
      'Es7fke', 'e9T5je', 'EtUHOe', 'DaSgWe', 'AQNOFd', 'VrseUb', 'fDcn4b', 'EWgK9e',
    ];
    const actual = Object.values(RPC_IDS);
    expect(new Set(actual).size).toBe(expected.length);
    for (const id of expected) {
      expect(actual).toContain(id);
    }
  });
});

// ─── AimdController ───────────────────────────────────────────────────

describe('AimdController', () => {
  it('queues acquire() calls when inFlight >= limit and wakes FIFO on release()', async () => {
    const aimd = new AimdController({ min: 1, max: 4, initial: 2 });
    expect(aimd.limit).toBe(2);
    expect(aimd.inFlight).toBe(0);

    await aimd.acquire();
    await aimd.acquire();
    expect(aimd.inFlight).toBe(2);

    const order: string[] = [];
    const p1 = aimd.acquire().then(() => order.push('w1'));
    const p2 = aimd.acquire().then(() => order.push('w2'));

    await Promise.resolve();
    expect(order).toEqual([]);
    expect(aimd.inFlight).toBe(2);

    aimd.release();
    await p1;
    expect(order).toEqual(['w1']);
    expect(aimd.inFlight).toBe(2);

    aimd.release();
    await p2;
    expect(order).toEqual(['w1', 'w2']);
    expect(aimd.inFlight).toBe(2);

    aimd.release();
    aimd.release();
    expect(aimd.inFlight).toBe(0);
  });

  it('performs additive increase after consecutive fast successes, multiplicative decrease on throttle, and step decrease on error', () => {
    const aimd = new AimdController({ min: 1, max: 6, initial: 4, increaseThreshold: 3, fastLatencyMs: 500 });

    // Slow response resets streak
    aimd.onSuccess(100);
    aimd.onSuccess(100);
    aimd.onSuccess(1200);
    expect(aimd.limit).toBe(4);

    // 3 consecutive fast successes -> +1
    aimd.onSuccess(100);
    aimd.onSuccess(200);
    aimd.onSuccess(300);
    expect(aimd.limit).toBe(5);

    // 3 more -> +1 capped at max (6)
    aimd.onSuccess();
    aimd.onSuccess();
    aimd.onSuccess();
    expect(aimd.limit).toBe(6);

    aimd.onSuccess();
    aimd.onSuccess();
    aimd.onSuccess();
    expect(aimd.limit).toBe(6);

    // Throttle halves concurrency (6 -> 3)
    aimd.onThrottle();
    expect(aimd.limit).toBe(3);

    // Error decrements by 1 (3 -> 2 -> 1 -> clamped at 1)
    aimd.onError();
    expect(aimd.limit).toBe(2);
    aimd.onError();
    expect(aimd.limit).toBe(1);
    aimd.onError();
    expect(aimd.limit).toBe(1);
    aimd.onThrottle();
    expect(aimd.limit).toBe(1);
  });

  it('computes bounded exponential backoff with jitter capped at 30_000ms', () => {
    const aimd = new AimdController();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);

    const d1 = aimd.backoffDelayMs(1, 1000);
    const d2 = aimd.backoffDelayMs(2, 1000);
    const d3 = aimd.backoffDelayMs(3, 1000);
    const d10 = aimd.backoffDelayMs(10, 1000);

    expect(d1).toBeGreaterThanOrEqual(1000);
    expect(d1).toBeLessThanOrEqual(1250);
    expect(d2).toBeGreaterThan(d1);
    expect(d3).toBeGreaterThan(d2);
    expect(d10).toBe(30_000);
    expect(aimd.backoffDelayMs(1, 0)).toBe(0);
  });
});

// ─── extractWrbEnvelopes ──────────────────────────────────────────────

describe('extractWrbEnvelopes', () => {
  it('extracts multiple wrb.fr envelopes from both single-line and multi-line rt=c bodies', () => {
    const env1 = ['wrb.fr', 'fDcn4b', '["a"]', null, null, null, '1'];
    const env2 = ['wrb.fr', 'AQNOFd', '["b"]', null, null, null, '2'];

    expect(extractWrbEnvelopes(makeBatchBody([env1, env2], false))).toEqual([env1, env2]);
    expect(extractWrbEnvelopes(makeBatchBody([env1, env2], true))).toEqual([env1, env2]);
  });

  it('does not confuse "wrb.fr" text embedded inside a JSON string payload', () => {
    const env = ['wrb.fr', 'AQNOFd', JSON.stringify(['mentions "wrb.fr" inside']), null, null, null, 'generic'];
    const extracted = extractWrbEnvelopes(makeBatchBody([env], false));
    expect(extracted).toHaveLength(1);
    expect(extracted[0]).toEqual(env);
  });
});

// ─── BatchExecuteTransport.request (single RPC) ───────────────────────

describe('BatchExecuteTransport.request', () => {
  it('formats URL, rapt token, and POST body correctly and returns parsed payload', async () => {
    setSessionOverride({ ...DEFAULT_SESSION, rapt: 'RAPT_XYZ', pathname: '/u/0/lockedfolder' });
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(makeBatchBody([['wrb.fr', 'nMFwOc', '[null,[]]', null, null, null, 'generic']]))
    );
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({ retryBaseDelayMs: 0 });
    const result = await transport.request('nMFwOc', [null]);

    expect(result).toEqual([null, []]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsedUrl = new URL(url);
    expect(parsedUrl.origin + parsedUrl.pathname).toBe('https://photos.google.com/u/0/data/batchexecute');
    expect(parsedUrl.searchParams.get('rpcids')).toBe('nMFwOc');
    expect(parsedUrl.searchParams.get('source-path')).toBe('/u/0/lockedfolder');
    expect(parsedUrl.searchParams.get('f.sid')).toBe('1234567890');
    expect(parsedUrl.searchParams.get('bl')).toBe(DEFAULT_SESSION.bl);
    expect(parsedUrl.searchParams.get('pageId')).toBe('none');
    expect(parsedUrl.searchParams.get('rt')).toBe('c');
    expect(parsedUrl.searchParams.get('rapt')).toBe('RAPT_XYZ');

    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(init.signal).toBeInstanceOf(AbortSignal);

    const { fReq, at } = parseFormBody(init);
    expect(at).toBe('AF1Q_csrf_token');
    expect(fReq).toEqual([[['nMFwOc', '[null]', null, 'generic']]]);
  });

  it('rejects immediately without retrying when envelope[5] carries an error code', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(makeBatchBody([['wrb.fr', 'w7TP3c', null, null, null, [3], 'generic']]))
    );
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({ retryBaseDelayMs: 0 });
    const err = await transport.request('w7TP3c', []).catch((e: unknown) => e);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(isApiRejection(err)).toBe(true);
    expect((err as ApiRequestError).rpcid).toBe('w7TP3c');
    expect((err as ApiRequestError).code).toBe(3);
    expect((err as ApiRequestError).retryable).toBe(false);
  });

  it('retries missing payload across all attempts then throws non-retryable rejection', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(makeBatchBody([['wrb.fr', 'w7TP3c', null, null, null, null, 'generic']]))
    );
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({ maxRetries: 3, retryBaseDelayMs: 0 });
    const err = await transport.request('w7TP3c', []).catch((e: unknown) => e);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(isApiRejection(err)).toBe(true);
    expect((err as ApiRequestError).retryable).toBe(false);
    expect((err as ApiRequestError).message).toContain('Missing payload');
  });

  it('keeps error retryable when transport failure mixes with missing payload', async () => {
    const missing = makeResponse(makeBatchBody([['wrb.fr', 'w7TP3c', null, null, null, null, 'generic']]));
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'))
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(missing);
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({ maxRetries: 3, retryBaseDelayMs: 0 });
    const err = await transport.request('w7TP3c', []).catch((e: unknown) => e);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(isApiRejection(err)).toBe(false);
    expect((err as ApiRequestError).retryable).toBe(true);
  });

  it('throttles AIMD on HTTP 429 and retries with backoff', async () => {
    vi.useFakeTimers();
    const aimd = new AimdController({ min: 1, max: 12, initial: 8 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeResponse('', 429, 'Too Many Requests'))
      .mockResolvedValueOnce(makeResponse(makeBatchBody([['wrb.fr', 'lcxiM', '["ok"]', null, null, null, 'generic']])));
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({ aimd, retryBaseDelayMs: 200 });
    const promise = transport.request<string[]>('lcxiM', []);
    await vi.runAllTimersAsync();

    await expect(promise).resolves.toEqual(['ok']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(aimd.limit).toBe(4);
  });

  it('retries HTTP 5xx, empty bodies, missing envelopes, and timeouts', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeResponse('', 503, 'Service Unavailable'))
      .mockResolvedValueOnce(makeResponse(''))
      .mockResolvedValueOnce(makeResponse(")]}'\n\n10\n[[\"di\",1]]\n"))
      .mockRejectedValueOnce(new DOMException('aborted', 'TimeoutError'))
      .mockResolvedValueOnce(makeResponse(makeBatchBody([['wrb.fr', 'lcxiM', '[42]', null, null, null, 'generic']])));
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({ maxRetries: 5, retryBaseDelayMs: 0 });
    await expect(transport.request('lcxiM', [])).resolves.toEqual([42]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('throws TaskStoppedError before first send and before retrying when stopped mid-flight', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const stopped = new BatchExecuteTransport({ isTaskActive: () => false });
    await expect(stopped.request('AQNOFd', [])).rejects.toBeInstanceOf(TaskStoppedError);
    expect(fetchMock).not.toHaveBeenCalled();

    let active = true;
    fetchMock.mockImplementationOnce(() => {
      active = false;
      return Promise.resolve(makeResponse('', 503));
    });
    const midFlight = new BatchExecuteTransport({ isTaskActive: () => active, retryBaseDelayMs: 0 });
    await expect(midFlight.request('XwAOJf', [])).rejects.toBeInstanceOf(TaskStoppedError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

// ─── BatchExecuteTransport.requestBatch (multiplexing) ────────────────

describe('BatchExecuteTransport.requestBatch', () => {
  it('returns empty array without fetching for empty call list', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport();
    await expect(transport.requestBatch([])).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('multiplexes heterogeneous RPCs into a single POST and matches out-of-order multi-line envelopes by tag', async () => {
    const body = makeBatchBody(
      [
        ['wrb.fr', 'AQNOFd', '{"saved":true}', null, null, null, '3'],
        ['wrb.fr', 'fDcn4b', '["item-1"]', null, null, null, '1'],
        ['wrb.fr', 'fDcn4b', '["item-2"]', null, null, null, '2'],
      ],
      true
    );
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(body));
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({ retryBaseDelayMs: 0 });
    const results = await transport.requestBatch([
      { rpcid: 'fDcn4b', payload: ['mk1', 1, null, null, 1] },
      { rpcid: 'fDcn4b', payload: ['mk2', 1, null, null, 1] },
      { rpcid: 'AQNOFd', payload: [null, 'hello', 'dk3'] },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('rpcids=fDcn4b,AQNOFd');

    const { fReq } = parseFormBody(init);
    expect(fReq).toEqual([
      [
        ['fDcn4b', '["mk1",1,null,null,1]', null, '1'],
        ['fDcn4b', '["mk2",1,null,null,1]', null, '2'],
        ['AQNOFd', '[null,"hello","dk3"]', null, '3'],
      ],
    ]);

    expect(results).toEqual([
      { rpcid: 'fDcn4b', ok: true, data: ['item-1'] },
      { rpcid: 'fDcn4b', ok: true, data: ['item-2'] },
      { rpcid: 'AQNOFd', ok: true, data: { saved: true } },
    ]);
  });

  it('isolates per-item envelope[5] errors without failing or retrying sibling calls', async () => {
    const body = makeBatchBody(
      [
        ['wrb.fr', 'AQNOFd', '[1]', null, null, null, '1'],
        ['wrb.fr', 'AQNOFd', null, null, null, [7], '2'],
        ['wrb.fr', 'AQNOFd', '[3]', null, null, null, '3'],
      ],
      false
    );
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(body));
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({ retryBaseDelayMs: 0 });
    const results = await transport.requestBatch([
      { rpcid: 'AQNOFd', payload: [null, 'a', 'dk1'] },
      { rpcid: 'AQNOFd', payload: [null, 'b', 'dk2'] },
      { rpcid: 'AQNOFd', payload: [null, 'c', 'dk3'] },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results[0]).toEqual({ rpcid: 'AQNOFd', ok: true, data: [1] });
    expect(results[2]).toEqual({ rpcid: 'AQNOFd', ok: true, data: [3] });
    expect(results[1]!.ok).toBe(false);
    expect(isApiRejection(results[1]!.error)).toBe(true);
    expect((results[1]!.error as ApiRequestError).code).toBe(7);
  });

  it('retries only calls whose envelopes were missing without re-sending succeeded siblings', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeResponse(
          makeBatchBody([
            ['wrb.fr', 'AQNOFd', '"ok1"', null, null, null, '1'],
            // tag "2" omitted on first attempt
            ['wrb.fr', 'AQNOFd', '"ok3"', null, null, null, '3'],
          ])
        )
      )
      .mockResolvedValueOnce(
        makeResponse(makeBatchBody([['wrb.fr', 'AQNOFd', '"ok2"', null, null, null, '1']]))
      );
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({ maxRetries: 3, retryBaseDelayMs: 0 });
    const results = await transport.requestBatch([
      { rpcid: 'AQNOFd', payload: [null, 'd1', 'k1'] },
      { rpcid: 'AQNOFd', payload: [null, 'd2', 'k2'] },
      { rpcid: 'AQNOFd', payload: [null, 'd3', 'k3'] },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Second request must only contain the single missing call (k2), tagged "1"
    const { fReq: retryReq } = parseFormBody(fetchMock.mock.calls[1]![1] as RequestInit);
    expect(retryReq).toEqual([[['AQNOFd', '[null,"d2","k2"]', null, '1']]]);

    expect(results.map((r) => r.data)).toEqual(['ok1', 'ok2', 'ok3']);
  });

  it('chunks large call arrays by maxBatchSize and preserves exact result order', async () => {
    const fetchMock = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      const { fReq } = parseFormBody(init);
      const calls = fReq[0] as Array<[string, string, null, string]>;
      const envs = calls.map(([rpcid, rawPayload, _n, tag]) => [
        'wrb.fr',
        rpcid,
        rawPayload,
        null,
        null,
        null,
        tag,
      ]);
      return Promise.resolve(makeResponse(makeBatchBody(envs)));
    });
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({ maxBatchSize: 2, retryBaseDelayMs: 0 });
    const calls = [0, 1, 2, 3, 4].map((i) => ({ rpcid: 'fDcn4b', payload: [`mk${i}`] }));
    const results = await transport.requestBatch(calls);

    expect(fetchMock).toHaveBeenCalledTimes(3); // 2 + 2 + 1
    expect(results.map((r) => r.data)).toEqual([['mk0'], ['mk1'], ['mk2'], ['mk3'], ['mk4']]);
  });

  it('throttles AIMD on 429 during batch and aborts with TaskStoppedError if stopped', async () => {
    const aimd = new AimdController({ min: 1, max: 8, initial: 6 });
    let active = true;
    const fetchMock = vi.fn().mockImplementationOnce(() => {
      active = false;
      return Promise.resolve(makeResponse('', 429, 'Too Many Requests'));
    });
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({
      aimd,
      isTaskActive: () => active,
      retryBaseDelayMs: 0,
    });

    await expect(
      transport.requestBatch([{ rpcid: 'AQNOFd', payload: [null, 'x', 'k1'] }])
    ).rejects.toBeInstanceOf(TaskStoppedError);
    expect(aimd.limit).toBe(3);
  });

  it('auto-degrades seamlessly to individual single-RPC calls when a multi-call batch receives HTTP 400', async () => {
    const fetchMock = vi
      .fn()
      // Multi-call batch rejected with HTTP 400
      .mockResolvedValueOnce(makeResponse('', 400, 'Bad Request'))
      // Individual single-RPC fallback calls succeed in order (with per-item error isolation)
      .mockResolvedValueOnce(
        makeResponse(makeBatchBody([['wrb.fr', 'fDcn4b', '["ok-1"]', null, null, null, 'generic']]))
      )
      .mockResolvedValueOnce(
        makeResponse(makeBatchBody([['wrb.fr', 'fDcn4b', null, null, null, [5], 'generic']]))
      )
      .mockResolvedValueOnce(
        makeResponse(makeBatchBody([['wrb.fr', 'fDcn4b', '["ok-3"]', null, null, null, 'generic']]))
      );
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({ maxRetries: 3, retryBaseDelayMs: 0 });
    const results = await transport.requestBatch([
      { rpcid: 'fDcn4b', payload: ['mk1', 1, null, null, 1] },
      { rpcid: 'fDcn4b', payload: ['mk2', 1, null, null, 1] },
      { rpcid: 'fDcn4b', payload: ['mk3', 1, null, null, 1] },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(4); // 1 rejected batch + 3 single-RPC calls
    expect(results[0]).toEqual({ rpcid: 'fDcn4b', ok: true, data: ['ok-1'] });
    expect(results[1]!.ok).toBe(false);
    expect(isApiRejection(results[1]!.error)).toBe(true);
    expect((results[1]!.error as ApiRequestError).code).toBe(5);
    expect(results[2]).toEqual({ rpcid: 'fDcn4b', ok: true, data: ['ok-3'] });

    // Confirm single-RPC fallback used canonical "generic" tag
    const { fReq: fallbackReq } = parseFormBody(fetchMock.mock.calls[1]![1] as RequestInit);
    expect(fallbackReq).toEqual([[['fDcn4b', '["mk1",1,null,null,1]', null, 'generic']]]);
  });

  it('auto-degrades seamlessly to single-RPC calls when a multi-call batch receives only an untagged "generic" envelope', async () => {
    const fetchMock = vi
      .fn()
      // Server ignored numeric batch tags "1","2" and returned only "generic"
      .mockResolvedValueOnce(
        makeResponse(makeBatchBody([['wrb.fr', 'AQNOFd', '[]', null, null, null, 'generic']]))
      )
      .mockResolvedValueOnce(
        makeResponse(makeBatchBody([['wrb.fr', 'AQNOFd', '"saved-1"', null, null, null, 'generic']]))
      )
      .mockResolvedValueOnce(
        makeResponse(makeBatchBody([['wrb.fr', 'AQNOFd', '"saved-2"', null, null, null, 'generic']]))
      );
    vi.stubGlobal('fetch', fetchMock);

    const transport = new BatchExecuteTransport({ maxRetries: 3, retryBaseDelayMs: 0 });
    const results = await transport.requestBatch([
      { rpcid: 'AQNOFd', payload: [null, 'cap 1', 'dk1'] },
      { rpcid: 'AQNOFd', payload: [null, 'cap 2', 'dk2'] },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(results).toEqual([
      { rpcid: 'AQNOFd', ok: true, data: 'saved-1' },
      { rpcid: 'AQNOFd', ok: true, data: 'saved-2' },
    ]);
  });
});

// ─── PhotosApiClient ──────────────────────────────────────────────────

describe('PhotosApiClient', () => {
  it('shares aimd instance with transport', () => {
    const aimd = new AimdController({ initial: 5 });
    const client = new PhotosApiClient({ aimd });
    expect(client.aimd).toBe(aimd);
    expect(client.transport.aimd).toBe(aimd);
  });

  it('sends exact GPTK payload shapes across read & write RPC methods', async () => {
    const transport = new BatchExecuteTransport({ retryBaseDelayMs: 0 });
    const reqSpy = vi.spyOn(transport, 'request');
    const client = new PhotosApiClient({ transport });

    reqSpy.mockResolvedValueOnce(null);
    await client.getItemsByTakenDate(1700000000000, 'library', 'p1', 250, false);
    expect(reqSpy).toHaveBeenLastCalledWith('lcxiM', ['p1', 1700000000000, 250, null, 1, 1]);

    reqSpy.mockResolvedValueOnce(null);
    await client.getItemsByTakenDate(null, 'archive', null, 500, false);
    expect(reqSpy).toHaveBeenLastCalledWith('lcxiM', [null, null, 500, null, 1, 2]);

    reqSpy.mockResolvedValueOnce(null);
    await client.getItemsByTakenDate(null, null, null, 500, false);
    expect(reqSpy).toHaveBeenLastCalledWith('lcxiM', [null, null, 500, null, 1, 3]);

    reqSpy.mockResolvedValueOnce(null);
    await client.getItemsByUploadedDate('p2', false);
    expect(reqSpy).toHaveBeenLastCalledWith('EzkLib', ['', [[4, 'ra', 0, 0]], 'p2']);

    reqSpy.mockResolvedValueOnce(null);
    await client.search('cats', 'p3', false);
    expect(reqSpy).toHaveBeenLastCalledWith('EzkLib', ['cats', null, 'p3']);

    reqSpy.mockResolvedValueOnce(null);
    await client.getFavoriteItems('p4', false);
    expect(reqSpy).toHaveBeenLastCalledWith('EzkLib', ['Favorites', [[5, '8', 0, 9]], 'p4']);

    reqSpy.mockResolvedValueOnce(null);
    await client.getRemoteMatchesByHash(['h1', 'h2'], false);
    expect(reqSpy).toHaveBeenLastCalledWith('swbisb', [['h1', 'h2'], null, 3, 0]);

    reqSpy.mockResolvedValueOnce(['trashed']);
    await expect(client.moveItemsToTrash(['d1', 'd2'])).resolves.toBe('trashed');
    expect(reqSpy).toHaveBeenLastCalledWith('XwAOJf', [null, 1, ['d1', 'd2'], 3]);

    reqSpy.mockResolvedValueOnce(['restored']);
    await expect(client.restoreFromTrash(['d1'])).resolves.toBe('restored');
    expect(reqSpy).toHaveBeenLastCalledWith('XwAOJf', [null, 3, ['d1'], 2]);

    reqSpy.mockResolvedValueOnce([['ALB_123']]);
    await expect(client.createAlbum('Vacation')).resolves.toBe('ALB_123');
    expect(reqSpy).toHaveBeenLastCalledWith('OXvT9d', ['Vacation', null, 2]);

    reqSpy.mockResolvedValueOnce([[]]);
    await expect(client.createAlbum('Empty')).rejects.toThrow('Album "Empty" was not created');

    reqSpy.mockResolvedValueOnce(null);
    await client.addItemsToAlbum(['m1'], 'ALB_123');
    expect(reqSpy).toHaveBeenLastCalledWith('E1Cajb', [['m1'], 'ALB_123']);

    reqSpy.mockResolvedValueOnce(null);
    await client.addItemsToSharedAlbum(['m1', 'm2'], 'SH_ALB');
    expect(reqSpy).toHaveBeenLastCalledWith('laUYf', [
      'SH_ALB',
      [2, null, [[['m1']], [['m2']]], null, null, null, [1]],
    ]);

    reqSpy.mockResolvedValueOnce(null);
    await client.setAlbumItemOrder('ALB_123', ['i1'], 'i0');
    expect(reqSpy).toHaveBeenLastCalledWith('QD9nKf', ['ALB_123', null, 3, null, [[['i1']]], [['i0']]]);

    reqSpy.mockResolvedValueOnce(null);
    await client.setFavorite(['d1'], false);
    expect(reqSpy).toHaveBeenLastCalledWith('Ftfh0', [[[null, 'd1']], [2]]);

    reqSpy.mockResolvedValueOnce(null);
    await client.setArchive(['d1'], true);
    expect(reqSpy).toHaveBeenLastCalledWith('w7TP3c', [[[null, [1], [null, 'd1']]], null, 1]);

    reqSpy.mockResolvedValueOnce(null);
    await client.moveToLockedFolder(['d1']);
    expect(reqSpy).toHaveBeenLastCalledWith('StLnCe', [['d1'], []]);

    reqSpy.mockResolvedValueOnce(null);
    await client.removeFromLockedFolder(['d1']);
    expect(reqSpy).toHaveBeenLastCalledWith('Pp2Xxe', [['d1']]);

    reqSpy.mockResolvedValueOnce(EzwWhf);
    const quota = await client.getStorageQuota();
    expect(reqSpy).toHaveBeenLastCalledWith('EzwWhf', []);
    expect(quota.totalAvailable).toBe(16106127360);

    reqSpy.mockResolvedValueOnce(null);
    await client.setItemGeoData(['d1'], [1, 2], [3, 4], [5, 6], 10, 'place-id');
    expect(reqSpy).toHaveBeenLastCalledWith('EtUHOe', [
      [[null, 'd1']],
      [2, [1, 2], [[3, 4], [5, 6]], [null, null, 10], 'place-id'],
    ]);

    reqSpy.mockResolvedValueOnce(null);
    await client.deleteItemGeoData(['d1']);
    expect(reqSpy).toHaveBeenLastCalledWith('EtUHOe', [[[null, 'd1']], [1]]);

    reqSpy.mockResolvedValueOnce(null);
    await client.setItemsTimestamp([{ dedupKey: 'd1', timestampSec: 1700000000, timezoneSec: 3600 }]);
    expect(reqSpy).toHaveBeenLastCalledWith('DaSgWe', [[['d1', 1700000000, 3600]]]);

    reqSpy.mockResolvedValueOnce(null);
    await client.setItemDescription('d1', 'Sunset');
    expect(reqSpy).toHaveBeenLastCalledWith('AQNOFd', [null, 'Sunset', 'd1']);
  });

  it('unwraps and parses getBatchMediaInfo (EWgK9e) with exact 36-slot field mask', async () => {
    const transport = new BatchExecuteTransport({ retryBaseDelayMs: 0 });
    const reqSpy = vi.spyOn(transport, 'request').mockResolvedValueOnce([[null, EWgK9e]]);
    const client = new PhotosApiClient({ transport });

    const info = await client.getBatchMediaInfo(['mk1', 'mk2']);
    expect(info).toHaveLength(16);
    expect(info[0]!.fileName).toBe('file_164.mp4');

    const [rpcid, payload] = reqSpy.mock.calls[0] as [string, unknown[][][][]];
    expect(rpcid).toBe('EWgK9e');
    expect(payload[0]![0]).toEqual([[['mk1'], ['mk2']]]);
    const mask = payload[0]![1]![0] as unknown[];
    expect(mask).toHaveLength(36);
    expect(mask[24]).toEqual([]);
    expect(mask[35]).toEqual([]);
  });

  it('multiplexes getItemInfoExtBatch and parses successful items alongside per-item errors', async () => {
    const body = makeBatchBody(
      [
        ['wrb.fr', 'fDcn4b', JSON.stringify(fDcn4b), null, null, null, '1'],
        ['wrb.fr', 'fDcn4b', null, null, null, [5], '2'],
      ],
      true
    );
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(body));
    vi.stubGlobal('fetch', fetchMock);

    const client = new PhotosApiClient();
    const results = await client.getItemInfoExtBatch(['mk-ok', 'mk-missing']);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results).toHaveLength(2);
    expect(results[0]!.mediaKey).toBe('mk-ok');
    expect(results[0]!.ok).toBe(true);
    expect(results[0]!.data?.fileName).toBe('file_286.mov');
    expect(results[1]!.mediaKey).toBe('mk-missing');
    expect(results[1]!.ok).toBe(false);
    expect(isApiRejection(results[1]!.error)).toBe(true);
  });

  it('multiplexes setItemsDescriptionBatch into a single batchexecute POST', async () => {
    const body = makeBatchBody([
      ['wrb.fr', 'AQNOFd', '[]', null, null, null, '1'],
      ['wrb.fr', 'AQNOFd', '[]', null, null, null, '2'],
    ]);
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(body));
    vi.stubGlobal('fetch', fetchMock);

    const client = new PhotosApiClient();
    const results = await client.setItemsDescriptionBatch([
      { dedupKey: 'dk1', description: 'First caption' },
      { dedupKey: 'dk2', description: 'Second caption' },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results).toEqual([
      { dedupKey: 'dk1', rpcid: 'AQNOFd', ok: true, data: [], error: undefined },
      { dedupKey: 'dk2', rpcid: 'AQNOFd', ok: true, data: [], error: undefined },
    ]);

    const { fReq } = parseFormBody(fetchMock.mock.calls[0]![1] as RequestInit);
    expect(fReq).toEqual([
      [
        ['AQNOFd', '[null,"First caption","dk1"]', null, '1'],
        ['AQNOFd', '[null,"Second caption","dk2"]', null, '2'],
      ],
    ]);
  });
});
