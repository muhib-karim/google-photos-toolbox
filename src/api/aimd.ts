export interface AimdOptions {
  /** Minimum concurrency floor (default: 1). */
  min?: number;
  /** Maximum concurrency ceiling (default: 12). */
  max?: number;
  /** Initial concurrency limit (default: min(4, max)). */
  initial?: number;
  /** Consecutive fast successes before additive +1 increase (default: 6). */
  increaseThreshold?: number;
  /** Maximum latency in ms considered fast for additive increase (default: 4000). */
  fastLatencyMs?: number;
}

const MAX_BACKOFF_MS = 30_000;

/**
 * Adaptive Additive-Increase / Multiplicative-Decrease (AIMD) concurrency controller
 * for Google Photos RPC requests.
 */
export class AimdController {
  private readonly min: number;
  private readonly max: number;
  private readonly increaseThreshold: number;
  private readonly fastLatencyMs: number;

  private _limit: number;
  private _inFlight = 0;
  private consecutiveFastSuccesses = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(options: AimdOptions = {}) {
    this.min = Math.max(1, Math.floor(options.min ?? 1));
    this.max = Math.max(this.min, Math.floor(options.max ?? 12));
    const defaultInitial = Math.min(4, this.max);
    this._limit = Math.min(this.max, Math.max(this.min, Math.floor(options.initial ?? defaultInitial)));
    this.increaseThreshold = Math.max(1, Math.floor(options.increaseThreshold ?? 6));
    this.fastLatencyMs = options.fastLatencyMs ?? 4_000;
  }

  get limit(): number {
    return this._limit;
  }

  get inFlight(): number {
    return this._inFlight;
  }

  acquire(): Promise<void> {
    if (this._inFlight < this._limit) {
      this._inFlight++;
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      this.waiters.push(() => {
        this._inFlight++;
        resolve();
      });
    });
  }

  release(): void {
    if (this._inFlight > 0) {
      this._inFlight--;
    }
    this.drainWaiters();
  }

  /**
   * Records a successful request. After `increaseThreshold` consecutive fast
   * responses, increases concurrency additively by 1 up to `max`.
   */
  onSuccess(latencyMs?: number): void {
    if (latencyMs !== undefined && latencyMs > this.fastLatencyMs) {
      this.consecutiveFastSuccesses = 0;
      return;
    }

    this.consecutiveFastSuccesses++;
    if (this.consecutiveFastSuccesses >= this.increaseThreshold) {
      this.consecutiveFastSuccesses = 0;
      if (this._limit < this.max) {
        this._limit++;
        this.drainWaiters();
      }
    }
  }

  /**
   * Records an HTTP 429 / rate-limit signal: halves concurrency multiplicatively,
   * clamped to `min`.
   */
  onThrottle(): void {
    this.consecutiveFastSuccesses = 0;
    this._limit = Math.max(this.min, Math.floor(this._limit / 2));
  }

  /**
   * Records a transient transport error (5xx, timeout, network): decrements
   * concurrency by 1 toward `min`.
   */
  onError(): void {
    this.consecutiveFastSuccesses = 0;
    if (this._limit > this.min) {
      this._limit--;
    }
  }

  /**
   * Computes exponential backoff delay with small random jitter, capped at 30,000 ms.
   */
  backoffDelayMs(attempt: number, baseMs = 1_500): number {
    if (baseMs <= 0) return 0;
    const safeAttempt = Math.max(1, Math.floor(attempt));
    const exponential = Math.min(MAX_BACKOFF_MS, baseMs * Math.pow(2, safeAttempt - 1));
    const jitterBound = Math.min(exponential * 0.25, 1_000);
    const jitter = Math.floor(Math.random() * (jitterBound + 1));
    return Math.min(MAX_BACKOFF_MS, Math.round(exponential + jitter));
  }

  private drainWaiters(): void {
    while (this._inFlight < this._limit && this.waiters.length > 0) {
      const wake = this.waiters.shift();
      wake?.();
    }
  }
}
