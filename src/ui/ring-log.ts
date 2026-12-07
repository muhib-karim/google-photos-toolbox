import type { LogEntry, LogLevel } from '../types';

export type RingLogListener = (entries: LogEntry[]) => void;

/**
 * Fixed-capacity ring buffer logger with rAF-coalesced listener notifications.
 *
 * Guarantees O(1) push, zero unbounded memory or DOM growth, and zero forced
 * synchronous layout reflows even under 10,000+ rapid log lines.
 */
export class RingLog {
  public readonly capacity: number;
  private readonly buffer: Array<LogEntry | undefined>;
  private head = 0;
  private count = 0;
  private nextId = 1;
  private readonly listeners = new Set<RingLogListener>();
  private scheduled = false;
  private rafHandle: number | null = null;
  private timeoutHandle: ReturnType<typeof setTimeout> | null = null;

  constructor(capacity = 2000) {
    const normalized = Math.max(1, Math.floor(capacity));
    this.capacity = normalized;
    this.buffer = new Array<LogEntry | undefined>(normalized);
  }

  public get size(): number {
    return this.count;
  }

  public push(level: LogLevel, message: string): LogEntry {
    const entry: LogEntry = {
      id: this.nextId++,
      ts: Date.now(),
      level,
      message,
    };

    this.buffer[this.head] = entry;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count += 1;
    }

    this.scheduleNotify();
    return entry;
  }

  public entries(): LogEntry[] {
    if (this.count === 0) return [];
    const result = new Array<LogEntry>(this.count);
    const start = this.count < this.capacity ? 0 : this.head;
    for (let i = 0; i < this.count; i += 1) {
      const item = this.buffer[(start + i) % this.capacity];
      if (item) {
        result[i] = item;
      }
    }
    return result;
  }

  public clear(): void {
    this.buffer.fill(undefined);
    this.head = 0;
    this.count = 0;
    this.scheduleNotify();
  }

  public toJsonl(): string {
    return this.entries()
      .map((entry) => JSON.stringify(entry))
      .join('\n');
  }

  public toPlainText(): string {
    return this.entries()
      .map((entry) => `[${new Date(entry.ts).toISOString()}] [${entry.level.toUpperCase()}] ${entry.message}`)
      .join('\n');
  }

  public subscribe(fn: RingLogListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  public flushNow(): void {
    this.cancelScheduled();
    this.dispatch();
  }

  public dispose(): void {
    this.cancelScheduled();
    this.listeners.clear();
  }

  private scheduleNotify(): void {
    if (this.scheduled || this.listeners.size === 0) {
      return;
    }
    this.scheduled = true;

    if (typeof globalThis.requestAnimationFrame === 'function') {
      this.rafHandle = globalThis.requestAnimationFrame(() => {
        this.rafHandle = null;
        if (!this.scheduled) return;
        this.dispatch();
      });
    } else if (typeof globalThis.queueMicrotask === 'function') {
      globalThis.queueMicrotask(() => {
        if (!this.scheduled) return;
        this.dispatch();
      });
    } else {
      this.timeoutHandle = setTimeout(() => {
        this.timeoutHandle = null;
        if (!this.scheduled) return;
        this.dispatch();
      }, 0);
    }
  }

  private cancelScheduled(): void {
    this.scheduled = false;
    if (this.rafHandle !== null && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    if (this.timeoutHandle !== null) {
      clearTimeout(this.timeoutHandle);
      this.timeoutHandle = null;
    }
  }

  private dispatch(): void {
    this.scheduled = false;
    if (this.listeners.size === 0) return;
    const snapshot = this.entries();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // Keep logging resilient if one UI listener throws
      }
    }
  }
}
