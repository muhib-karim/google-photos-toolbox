import type { DateRestorePayload, DateRestoreResult, LogLevel, ProgressEvent } from '../../types';
import { clearChildren, el, formatDate, ICONS, svgIcon } from '../dom-helpers';

export interface DateRestoreCanaryComparison {
  fileName: string;
  mediaKey: string;
  beforeTimestampMs?: number;
  afterTimestampMs: number;
  timezoneSec: number;
  applied: boolean;
  message?: string;
}

export interface DateRestorerPanelCallbacks {
  getCurrentAccount: () => string;
  onTestCanary: (payload: DateRestorePayload, flipTimezone: boolean) => Promise<DateRestoreCanaryComparison>;
  onRunRestore: (payload: DateRestorePayload, flipTimezone: boolean) => Promise<DateRestoreResult>;
  onStop: () => void;
  onResetCheckpoint: (payload: DateRestorePayload | null) => void | Promise<void>;
  onLog?: (level: LogLevel, message: string) => void;
}

function formatTimezoneOffset(timezoneSec: number): string {
  const sign = timezoneSec >= 0 ? '+' : '-';
  const abs = Math.abs(Math.round(timezoneSec));
  const hours = Math.floor(abs / 3600);
  const mins = Math.floor((abs % 3600) / 60);
  return `UTC${sign}${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

/**
 * Date Restorer panel for gptk-date-restorer JSON fix files.
 * Includes account verification, timezone sign flip, 1-item Canary Before/After check,
 * inline 2-step Arm & Confirm run control (zero window.confirm), Pause/Stop, checkpoint reset,
 * and live progress tracking.
 */
export class DateRestorerPanel {
  public readonly element: HTMLElement;

  private readonly callbacks: DateRestorerPanelCallbacks;
  private payload: DateRestorePayload | null = null;
  private fileName = '';
  private flipTimezone = false;
  private armed = false;
  private running = false;
  private parseError = '';
  private canaryComparison: DateRestoreCanaryComparison | null = null;
  private lastResult: DateRestoreResult | null = null;
  private progress: ProgressEvent | null = null;

  constructor(callbacks: DateRestorerPanelCallbacks) {
    this.callbacks = callbacks;
    this.element = el('div', { className: 'gptb-tab-panel', 'data-component': 'date-restorer-panel' });
    this.render();
  }

  public loadPayload(payload: DateRestorePayload, fileName = 'fix-dates.json'): void {
    this.payload = payload;
    this.fileName = fileName;
    this.parseError = '';
    this.armed = false;
    this.canaryComparison = null;
    this.lastResult = null;
    this.render();
  }

  public setProgress(event: ProgressEvent): void {
    this.progress = event;
    const trackFill = this.element.querySelector<HTMLElement>('[data-role="dr-progress-fill"]');
    const metaText = this.element.querySelector<HTMLElement>('[data-role="dr-progress-text"]');
    const pctText = this.element.querySelector<HTMLElement>('[data-role="dr-progress-pct"]');

    const pct = event.total > 0 ? Math.min(100, Math.round((event.current / event.total) * 100)) : 0;
    if (trackFill) trackFill.style.width = `${pct}%`;
    if (metaText) metaText.textContent = event.message || `${event.current} / ${event.total}`;
    if (pctText) pctText.textContent = `${pct}%`;
  }

  public setRunning(running: boolean): void {
    this.running = running;
    if (!running) {
      this.armed = false;
    }
    this.render();
  }

  private async handleFileSelected(file: File): Promise<void> {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<DateRestorePayload>;
      if (!parsed || !Array.isArray(parsed.items)) {
        throw new Error('Invalid JSON fix file: missing "items" array.');
      }
      this.loadPayload(
        {
          targetAccount: typeof parsed.targetAccount === 'string' ? parsed.targetAccount : undefined,
          generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : undefined,
          items: parsed.items,
        },
        file.name
      );
      this.callbacks.onLog?.('info', `Loaded Date Restore file "${file.name}" (${parsed.items.length} rows).`);
    } catch (err) {
      this.payload = null;
      this.parseError = err instanceof Error ? err.message : String(err);
      this.callbacks.onLog?.('error', `Date Restore JSON parse failed: ${this.parseError}`);
      this.render();
    }
  }

  private render(): void {
    clearChildren(this.element);

    const fileInput = el('input', {
      type: 'file',
      accept: '.json,application/json',
      className: 'gptb-input',
      'data-role': 'date-restore-file',
      'aria-label': 'Select Date Restore JSON file',
    });
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) {
        void this.handleFileSelected(file);
      }
    });

    const uploadCard = el(
      'div',
      { className: 'gptb-card' },
      el(
        'div',
        { className: 'gptb-card-header' },
        el('h3', { className: 'gptb-card-title' }, 'Restore Photo Timestamps from JSON'),
        this.fileName ? el('span', { className: 'gptb-badge gptb-badge-accent' }, this.fileName) : null
      ),
      el(
        'p',
        { className: 'gptb-card-sub' },
        'Load a gptk-date-restorer JSON fix file ([dedupKey, mediaKey, fileName, timestampSec, timezoneSec]).'
      ),
      el('div', { className: 'gptb-field' }, el('label', { className: 'gptb-label' }, 'JSON Fix File'), fileInput)
    );

    if (this.parseError) {
      uploadCard.appendChild(
        el('div', { className: 'gptb-banner gptb-banner-danger', 'data-role': 'dr-parse-error' }, this.parseError)
      );
    }

    if (this.payload) {
      uploadCard.appendChild(this.buildAccountMatchBanner());
    }

    const flipCheckbox = el('input', {
      type: 'checkbox',
      checked: this.flipTimezone,
      disabled: this.running,
      'data-role': 'flip-tz',
    });
    flipCheckbox.addEventListener('change', () => {
      this.flipTimezone = flipCheckbox.checked;
    });

    const controlsCard = el(
      'div',
      { className: 'gptb-card' },
      el('h3', { className: 'gptb-card-title' }, 'Execution & Safety Controls'),
      el(
        'label',
        { className: 'gptb-checkbox-row' },
        flipCheckbox,
        el('span', undefined, 'Flip timezone sign (invert positive/negative UTC offset)')
      )
    );

    const hasItems = Boolean(this.payload && this.payload.items.length > 0);

    const canaryBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn',
        disabled: !hasItems || this.running,
        'data-dr-action': 'canary',
      },
      svgIcon(ICONS.sparkles, 15),
      'Test 1 Item (Canary)'
    );
    canaryBtn.addEventListener('click', () => {
      if (!this.payload) return;
      this.running = true;
      this.render();
      void this.callbacks
        .onTestCanary(this.payload, this.flipTimezone)
        .then((res) => {
          this.canaryComparison = res;
        })
        .catch((err) => {
          this.parseError = err instanceof Error ? err.message : String(err);
        })
        .finally(() => {
          this.running = false;
          this.render();
        });
    });

    const armBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-primary',
        disabled: !hasItems || this.running,
        'data-dr-action': 'arm',
      },
      svgIcon(ICONS.play, 15),
      this.payload ? `Arm Restore (${this.payload.items.length} items)` : 'Arm Restore'
    );
    armBtn.addEventListener('click', () => {
      this.armed = true;
      this.render();
    });

    const stopBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-danger',
        disabled: !this.running,
        'data-dr-action': 'stop',
      },
      svgIcon(ICONS.stop, 15),
      'Pause / Stop'
    );
    stopBtn.addEventListener('click', () => {
      this.callbacks.onStop();
    });

    const resetCpBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-ghost',
        disabled: this.running,
        'data-dr-action': 'reset-checkpoint',
      },
      svgIcon(ICONS.refresh, 15),
      'Reset Checkpoint'
    );
    resetCpBtn.addEventListener('click', () => {
      void this.callbacks.onResetCheckpoint(this.payload);
    });

    controlsCard.appendChild(el('div', { className: 'gptb-row' }, canaryBtn, armBtn, stopBtn, resetCpBtn));

    if (this.armed && this.payload) {
      const confirmBtn = el(
        'button',
        {
          type: 'button',
          className: 'gptb-btn gptb-btn-danger',
          'data-dr-action': 'confirm-run',
        },
        svgIcon(ICONS.check, 15),
        `Confirm & Restore ${this.payload.items.length} Dates`
      );
      confirmBtn.addEventListener('click', () => {
        if (!this.payload) return;
        this.armed = false;
        this.running = true;
        this.render();
        void this.callbacks
          .onRunRestore(this.payload, this.flipTimezone)
          .then((result) => {
            this.lastResult = result;
          })
          .catch((err) => {
            this.parseError = err instanceof Error ? err.message : String(err);
          })
          .finally(() => {
            this.running = false;
            this.render();
          });
      });

      const cancelBtn = el(
        'button',
        { type: 'button', className: 'gptb-btn gptb-btn-sm', 'data-dr-action': 'cancel-arm' },
        'Cancel'
      );
      cancelBtn.addEventListener('click', () => {
        this.armed = false;
        this.render();
      });

      controlsCard.appendChild(
        el(
          'div',
          { className: 'gptb-banner gptb-banner-warn', 'data-role': 'dr-confirm-banner' },
          el(
            'div',
            undefined,
            el('strong', undefined, 'Confirm Date Restoration'),
            el(
              'div',
              { className: 'gptb-card-sub' },
              `Ready to update timestamps for ${this.payload.items.length} items${
                this.flipTimezone ? ' (timezone sign flipped)' : ''
              }. Progress is checkpointed automatically.`
            )
          ),
          el('div', { className: 'gptb-row' }, cancelBtn, confirmBtn)
        )
      );
    }

    if (this.canaryComparison) {
      const c = this.canaryComparison;
      controlsCard.appendChild(
        el(
          'div',
          { className: 'gptb-banner gptb-banner-success', 'data-role': 'canary-comparison' },
          el(
            'div',
            undefined,
            el('strong', undefined, `Canary Result · ${c.fileName}`),
            el(
              'div',
              { className: 'gptb-card-sub' },
              `Before: ${c.beforeTimestampMs ? formatDate(c.beforeTimestampMs) : 'Unknown'} → After: ${formatDate(
                c.afterTimestampMs
              )} (${formatTimezoneOffset(c.timezoneSec)})`
            ),
            c.message ? el('div', { className: 'gptb-card-sub' }, c.message) : null
          ),
          el(
            'span',
            { className: c.applied ? 'gptb-badge gptb-badge-success' : 'gptb-badge gptb-badge-warn' },
            c.applied ? 'Applied' : 'Dry Check'
          )
        )
      );
    }

    const pct =
      this.progress && this.progress.total > 0
        ? Math.min(100, Math.round((this.progress.current / this.progress.total) * 100))
        : 0;
    const progressFill = el('div', { className: 'gptb-progress-fill', 'data-role': 'dr-progress-fill' });
    progressFill.style.width = `${pct}%`;

    controlsCard.appendChild(
      el(
        'div',
        { className: 'gptb-progress-wrap', 'data-role': 'dr-progress' },
        el(
          'div',
          { className: 'gptb-progress-meta' },
          el('span', { 'data-role': 'dr-progress-text' }, this.progress?.message ?? 'Idle'),
          el('span', { 'data-role': 'dr-progress-pct' }, `${pct}%`)
        ),
        el('div', { className: 'gptb-progress-track' }, progressFill)
      )
    );

    if (this.lastResult) {
      const r = this.lastResult;
      controlsCard.appendChild(
        el(
          'div',
          { className: 'gptb-banner gptb-banner-info', 'data-role': 'dr-result-summary' },
          el(
            'div',
            undefined,
            el('strong', undefined, r.stopped ? 'Date Restore Paused' : 'Date Restore Complete'),
            el(
              'div',
              { className: 'gptb-card-sub' },
              `Applied: ${r.applied} · Failed: ${r.failed} · Skipped: ${r.skipped} · Total: ${r.total} (${(
                r.elapsedMs / 1000
              ).toFixed(1)}s)`
            )
          )
        )
      );
    }

    this.element.appendChild(uploadCard);
    this.element.appendChild(controlsCard);
  }

  private buildAccountMatchBanner(): HTMLElement {
    const current = this.callbacks.getCurrentAccount();
    const target = this.payload?.targetAccount;
    const count = this.payload?.items.length ?? 0;

    if (!target) {
      return el(
        'div',
        { className: 'gptb-banner gptb-banner-info', 'data-role': 'account-match', 'data-match': 'unspecified' },
        el('span', undefined, `${count.toLocaleString()} items loaded. Active session account: ${current}.`)
      );
    }

    const matches = target.toLowerCase() === current.toLowerCase();
    return el(
      'div',
      {
        className: matches ? 'gptb-banner gptb-banner-success' : 'gptb-banner gptb-banner-warn',
        'data-role': 'account-match',
        'data-match': matches ? 'match' : 'mismatch',
      },
      el(
        'span',
        undefined,
        matches
          ? `Account verified: ${current} (${count.toLocaleString()} items ready)`
          : `Account mismatch! File targets "${target}", but active session is "${current}".`
      )
    );
  }
}
