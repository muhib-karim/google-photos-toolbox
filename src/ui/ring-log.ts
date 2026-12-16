import type { LogEntry, LogLevel } from '../types';

export type RingLogListener = (entries: LogEntry[]) => void;

/** Fixed-capacity ring buffer logger with rAF-coalesced listener notifications. */
export class RingLog {
  public readonly capacity: number;
  private readonly buffer: Array<LogEntry | undefined>;
  private head = 0;
  private count = 0;
  private nextId = 1;
  private readonly listeners = new Set<RingLogListener>();
  private scheduled = false;
  private rafHandle: number | null = null;

  constructor(capacity = 2000) {
    this.capacity = Math.max(1, Math.floor(capacity));
    this.buffer = new Array<LogEntry | undefined>(this.capacity);
  }

  public get size(): number { return this.count; }

  public push(level: LogLevel, message: string): LogEntry {
    const entry: LogEntry = { id: this.nextId++, ts: Date.now(), level, message };
    this.buffer[this.head] = entry;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
    this.scheduleNotify();
    return entry;
  }

  public entries(): LogEntry[] {
    if (this.count === 0) return [];
    const result = new Array<LogEntry>(this.count);
    const start = this.count < this.capacity ? 0 : this.head;
    for (let i = 0; i < this.count; i++) {
      const item = this.buffer[(start + i) % this.capacity];
      if (item) result[i] = item;
    }
    return result;
  }

  public clear(): void {
    this.buffer.fill(undefined);
    this.head = 0;
    this.count = 0;
    this.scheduleNotify();
  }

  public toJsonl(): string { return this.entries().map((e) => JSON.stringify(e)).join('\n'); }

  public toPlainText(): string {
    return this.entries().map((e) => `[${new Date(e.ts).toISOString()}] [${e.level.toUpperCase()}] ${e.message}`).join('\n');
  }

  public subscribe(fn: RingLogListener): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  public flushNow(): void { this.cancelScheduled(); this.dispatch(); }
  public dispose(): void { this.cancelScheduled(); this.listeners.clear(); }

  private scheduleNotify(): void {
    if (this.scheduled || this.listeners.size === 0) return;
    this.scheduled = true;
    const run = () => { this.rafHandle = null; if (this.scheduled) this.dispatch(); };
    if (typeof globalThis.requestAnimationFrame === 'function') this.rafHandle = globalThis.requestAnimationFrame(run);
    else queueMicrotask(run);
  }

  private cancelScheduled(): void {
    this.scheduled = false;
    if (this.rafHandle !== null && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
  }

  private dispatch(): void {
    this.scheduled = false;
    if (this.listeners.size === 0) return;
    const snapshot = this.entries();
    for (const listener of this.listeners) {
      try { listener(snapshot); } catch { /* isolate UI listener errors */ }
    }
  }
}
