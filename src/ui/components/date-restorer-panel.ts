import { errorMessage, pad2 } from '../../engine/shared';
import type { DateRestorePayload, DateRestoreResult, LogLevel, ProgressEvent } from '../../types';
import { badge, banner, btn, card, checkRow, clearChildren, el, field, formatDate, hdr, ICONS, row, sub, svgIcon } from '../dom-helpers';

export interface DateRestoreCanaryComparison {
  fileName: string; mediaKey: string; beforeTimestampMs?: number; afterTimestampMs: number;
  timezoneSec: number; applied: boolean; message?: string;
}

export interface DateRestorerPanelCallbacks {
  getCurrentAccount: () => string;
  onTestCanary: (payload: DateRestorePayload, flipTimezone: boolean) => Promise<DateRestoreCanaryComparison>;
  onRunRestore: (payload: DateRestorePayload, flipTimezone: boolean) => Promise<DateRestoreResult>;
  onStop: () => void;
  onResetCheckpoint: (payload: DateRestorePayload | null) => void | Promise<void>;
  onLog?: (level: LogLevel, message: string) => void;
}

const fmtTz = (sec: number) => {
  const a = Math.abs(Math.round(sec));
  return `UTC${sec >= 0 ? '+' : '-'}${pad2(Math.floor(a / 3600))}:${pad2(Math.floor((a % 3600) / 60))}`;
};

/** Date Restorer panel for gptk-date-restorer JSON fix files with Canary & inline 2-step Arm/Confirm. */
export class DateRestorerPanel {
  public readonly element: HTMLElement;
  private payload: DateRestorePayload | null = null;
  private fileName = '';
  private flipTimezone = false;
  private armed = false;
  private running = false;
  private parseError = '';
  private canaryComparison: DateRestoreCanaryComparison | null = null;
  private lastResult: DateRestoreResult | null = null;
  private progress: ProgressEvent | null = null;

  constructor(private readonly callbacks: DateRestorerPanelCallbacks) {
    this.element = el('div', { className: 'gptb-tab-panel', 'data-component': 'date-restorer-panel' });
    this.render();
  }

  public loadPayload(payload: DateRestorePayload, fileName = 'fix-dates.json'): void {
    this.payload = payload; this.fileName = fileName; this.parseError = '';
    this.armed = false; this.canaryComparison = null; this.lastResult = null;
    this.render();
  }

  public setProgress(ev: ProgressEvent): void {
    this.progress = ev;
    const pct = ev.total > 0 ? Math.min(100, Math.round((ev.current / ev.total) * 100)) : 0;
    const fill = this.element.querySelector<HTMLElement>('[data-role="dr-progress-fill"]');
    const txt = this.element.querySelector<HTMLElement>('[data-role="dr-progress-text"]');
    const pctEl = this.element.querySelector<HTMLElement>('[data-role="dr-progress-pct"]');
    if (fill) fill.style.width = `${pct}%`;
    if (txt) txt.textContent = ev.message || `${ev.current} / ${ev.total}`;
    if (pctEl) pctEl.textContent = `${pct}%`;
  }

  private runAsync(task: () => Promise<void>): void {
    this.running = true; this.render();
    void task().catch((e) => { this.parseError = errorMessage(e); }).finally(() => { this.running = false; this.render(); });
  }

  private async handleFileSelected(file: File): Promise<void> {
    try {
      const p = JSON.parse(await file.text()) as Partial<DateRestorePayload>;
      if (!p || !Array.isArray(p.items)) throw new Error('Invalid JSON fix file: missing "items" array.');
      this.loadPayload({ targetAccount: typeof p.targetAccount === 'string' ? p.targetAccount : undefined, generatedAt: typeof p.generatedAt === 'string' ? p.generatedAt : undefined, items: p.items }, file.name);
      this.callbacks.onLog?.('info', `Loaded Date Restore file "${file.name}" (${p.items.length} rows).`);
    } catch (err) {
      this.payload = null; this.parseError = errorMessage(err);
      this.callbacks.onLog?.('error', `Date Restore JSON parse failed: ${this.parseError}`);
      this.render();
    }
  }

  private render(): void {
    clearChildren(this.element);
    const fileInput = el('input', { type: 'file', accept: '.json,application/json', className: 'gptb-input', 'data-role': 'date-restore-file', 'aria-label': 'Select Date Restore JSON file' });
    fileInput.addEventListener('change', () => { const f = fileInput.files?.[0]; if (f) void this.handleFileSelected(f); });

    const uploadCard = card(null, undefined,
      hdr(el('h3', { className: 'gptb-card-title' }, 'Restore Photo Timestamps from JSON'), this.fileName ? badge(this.fileName, 'accent') : null),
      sub('Load a gptk-date-restorer JSON fix file ([dedupKey, mediaKey, fileName, timestampSec, timezoneSec]).'),
      field('JSON Fix File', fileInput),
      this.parseError ? banner('danger', { 'data-role': 'dr-parse-error' }, this.parseError) : null,
      this.payload ? this.buildAccountBanner() : null
    );

    const flipCb = el('input', { type: 'checkbox', checked: this.flipTimezone, disabled: this.running, 'data-role': 'flip-tz' });
    flipCb.addEventListener('change', () => { this.flipTimezone = flipCb.checked; });
    const hasItems = Boolean(this.payload?.items.length);

    const pct = this.progress && this.progress.total > 0 ? Math.min(100, Math.round((this.progress.current / this.progress.total) * 100)) : 0;
    const fill = el('div', { className: 'gptb-progress-fill', 'data-role': 'dr-progress-fill' });
    fill.style.width = `${pct}%`;

    const c = this.canaryComparison, r = this.lastResult, p = this.payload;
    const controlsCard = card('Execution & Safety Controls', undefined,
      checkRow(flipCb, 'Flip timezone sign (invert positive/negative UTC offset)'),
      row(
        btn([svgIcon(ICONS.sparkles, 15), 'Test 1 Item (Canary)'], () => { if (p) this.runAsync(async () => { this.canaryComparison = await this.callbacks.onTestCanary(p, this.flipTimezone); }); }, { disabled: !hasItems || this.running, 'data-dr-action': 'canary' }),
        btn([svgIcon(ICONS.play, 15), p ? `Arm Restore (${p.items.length} items)` : 'Arm Restore'], () => { this.armed = true; this.render(); }, { disabled: !hasItems || this.running, 'data-dr-action': 'arm' }, 'gptb-btn-primary'),
        btn([svgIcon(ICONS.stop, 15), 'Pause / Stop'], () => this.callbacks.onStop(), { disabled: !this.running, 'data-dr-action': 'stop' }, 'gptb-btn-danger'),
        btn([svgIcon(ICONS.refresh, 15), 'Reset Checkpoint'], () => { void this.callbacks.onResetCheckpoint(p); }, { disabled: this.running, 'data-dr-action': 'reset-checkpoint' }, 'gptb-btn-ghost')
      ),
      this.armed && p ? banner('warn', { 'data-role': 'dr-confirm-banner' },
        el('div', undefined, el('strong', undefined, 'Confirm Date Restoration'), sub(`Ready to update timestamps for ${p.items.length} items${this.flipTimezone ? ' (timezone sign flipped)' : ''}. Progress is checkpointed automatically.`)),
        row(
          btn('Cancel', () => { this.armed = false; this.render(); }, { 'data-dr-action': 'cancel-arm' }, 'gptb-btn-sm'),
          btn([svgIcon(ICONS.check, 15), `Confirm & Restore ${p.items.length} Dates`], () => { this.armed = false; this.runAsync(async () => { this.lastResult = await this.callbacks.onRunRestore(p, this.flipTimezone); }); }, { 'data-dr-action': 'confirm-run' }, 'gptb-btn-danger')
        )
      ) : null,
      c ? banner('success', { 'data-role': 'canary-comparison' },
        el('div', undefined,
          el('strong', undefined, `Canary Result · ${c.fileName}`),
          sub(`Before: ${c.beforeTimestampMs ? formatDate(c.beforeTimestampMs) : 'Unknown'} → After: ${formatDate(c.afterTimestampMs)} (${fmtTz(c.timezoneSec)})`),
          c.message ? sub(c.message) : null
        ),
        badge(c.applied ? 'Applied' : 'Dry Check', c.applied ? 'success' : 'warn')
      ) : null,
      el('div', { className: 'gptb-progress-wrap', 'data-role': 'dr-progress' },
        el('div', { className: 'gptb-progress-meta' }, el('span', { 'data-role': 'dr-progress-text' }, this.progress?.message ?? 'Idle'), el('span', { 'data-role': 'dr-progress-pct' }, `${pct}%`)),
        el('div', { className: 'gptb-progress-track' }, fill)
      ),
      r ? banner('info', { 'data-role': 'dr-result-summary' }, el('div', undefined,
        el('strong', undefined, r.stopped ? 'Date Restore Paused' : 'Date Restore Complete'),
        sub(`Applied: ${r.applied} · Failed: ${r.failed} · Skipped: ${r.skipped} · Total: ${r.total} (${(r.elapsedMs / 1000).toFixed(1)}s)`)
      )) : null
    );

    this.element.append(uploadCard, controlsCard);
  }

  private buildAccountBanner(): HTMLElement {
    const cur = this.callbacks.getCurrentAccount(), target = this.payload?.targetAccount, cnt = (this.payload?.items.length ?? 0).toLocaleString();
    if (!target) return banner('info', { 'data-role': 'account-match', 'data-match': 'unspecified' }, el('span', undefined, `${cnt} items loaded. Active session account: ${cur}.`));
    const ok = target.toLowerCase() === cur.toLowerCase();
    return banner(ok ? 'success' : 'warn', { 'data-role': 'account-match', 'data-match': ok ? 'match' : 'mismatch' },
      el('span', undefined, ok ? `Account verified: ${cur} (${cnt} items ready)` : `Account mismatch! File targets "${target}", but active session is "${cur}".`)
    );
  }
}
