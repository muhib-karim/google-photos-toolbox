export interface AimdOptions {
  min?: number;
  max?: number;
  initial?: number;
  increaseThreshold?: number;
  fastLatencyMs?: number;
}

const MAX_BACKOFF_MS = 30_000;

/** Adaptive Additive-Increase / Multiplicative-Decrease concurrency controller for RPC requests. */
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
    this._limit = Math.min(this.max, Math.max(this.min, Math.floor(options.initial ?? Math.min(4, this.max))));
    this.increaseThreshold = Math.max(1, Math.floor(options.increaseThreshold ?? 6));
    this.fastLatencyMs = options.fastLatencyMs ?? 4_000;
  }

  get limit(): number { return this._limit; }
  get inFlight(): number { return this._inFlight; }

  acquire(): Promise<void> {
    if (this._inFlight < this._limit) {
      this._inFlight++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.waiters.push(() => { this._inFlight++; resolve(); });
    });
  }

  release(): void {
    if (this._inFlight > 0) this._inFlight--;
    this.drainWaiters();
  }

  onSuccess(latencyMs?: number): void {
    if (latencyMs !== undefined && latencyMs > this.fastLatencyMs) {
      this.consecutiveFastSuccesses = 0;
      return;
    }
    if (++this.consecutiveFastSuccesses >= this.increaseThreshold) {
      this.consecutiveFastSuccesses = 0;
      if (this._limit < this.max) {
        this._limit++;
        this.drainWaiters();
      }
    }
  }

  onThrottle(): void {
    this.consecutiveFastSuccesses = 0;
    this._limit = Math.max(this.min, Math.floor(this._limit / 2));
  }

  onError(): void {
    this.consecutiveFastSuccesses = 0;
    if (this._limit > this.min) this._limit--;
  }

  backoffDelayMs(attempt: number, baseMs = 1_500): number {
    if (baseMs <= 0) return 0;
    const exp = Math.min(MAX_BACKOFF_MS, baseMs * Math.pow(2, Math.max(1, Math.floor(attempt)) - 1));
    const jitter = Math.floor(Math.random() * (Math.min(exp * 0.25, 1_000) + 1));
    return Math.min(MAX_BACKOFF_MS, Math.round(exp + jitter));
  }

  private drainWaiters(): void {
    while (this._inFlight < this._limit && this.waiters.length > 0) this.waiters.shift()?.();
  }
}
