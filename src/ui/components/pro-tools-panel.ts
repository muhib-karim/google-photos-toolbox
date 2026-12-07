import type {
  DuplicateMergeOptions,
  DuplicateMergePlan,
  DuplicateMergeResult,
  DuplicateMergeStrategy,
  LogLevel,
  MigrationFormat,
  MigrationPreflightReport,
  SharedQuotaAuditReport,
  TakeoutApplyOptions,
  TakeoutApplyResult,
  TakeoutReconcileOptions,
  TakeoutReconciliationReport,
} from '../../types';
import { clearChildren, el, formatBytes, formatDate, ICONS, svgIcon } from '../dom-helpers';

export type ProSectionId = 'migration' | 'takeout' | 'dedup-merge' | 'shared-audit';
export type MigrationActionFormat = MigrationFormat | 'immich-script';

export interface MigrationExportSummary {
  fileName: string;
  assetCount: number;
  albumCount: number;
  preflight?: MigrationPreflightReport;
}

export interface ProToolsPanelCallbacks {
  onRefreshPreflight: (includeAlbumMembership: boolean) => Promise<MigrationPreflightReport>;
  onExportMigration: (
    format: MigrationActionFormat,
    includeAlbumMembership: boolean
  ) => Promise<MigrationExportSummary>;
  onLoadSampleTakeout?: () => string;
  onTakeoutDiff: (
    rawText: string,
    options: TakeoutReconcileOptions
  ) => Promise<{ report: TakeoutReconciliationReport; warnings: string[] }>;
  onTakeoutApply: (
    report: TakeoutReconciliationReport,
    options: TakeoutApplyOptions
  ) => Promise<TakeoutApplyResult>;
  onBuildMergePlan: (
    options: DuplicateMergeOptions & { includeAlbumMembership?: boolean }
  ) => Promise<DuplicateMergePlan>;
  onExecuteMerge: (
    plan: DuplicateMergePlan,
    options: DuplicateMergeOptions
  ) => Promise<DuplicateMergeResult>;
  onRunSharedAudit: () => Promise<SharedQuotaAuditReport>;
  onInspectSharedHogs: (report: SharedQuotaAuditReport) => void;
  onExportSharedAuditCsv: (report: SharedQuotaAuditReport) => void;
  onLog?: (level: LogLevel, message: string) => void;
}

const SECTIONS: ReadonlyArray<{ id: ProSectionId; label: string }> = [
  { id: 'migration', label: 'Migration Bridge' },
  { id: 'takeout', label: 'Takeout Reconciliation' },
  { id: 'dedup-merge', label: 'Duplicate Merge' },
  { id: 'shared-audit', label: 'Shared Quota Audit' },
];

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function statTile(label: string, value: string, sub?: string, role?: string): HTMLElement {
  return el(
    'div',
    { className: 'gptb-metric', 'data-role': role },
    el('span', { className: 'gptb-metric-label' }, label),
    el('span', { className: 'gptb-metric-value' }, value),
    sub ? el('span', { className: 'gptb-metric-sub' }, sub) : null
  );
}

function computeInvisibleHogBytes(report: SharedQuotaAuditReport): number {
  let total = 0;
  for (const item of report.invisibleHogItems) {
    if (typeof item.size === 'number' && Number.isFinite(item.size) && item.size > 0) {
      total += item.size;
    } else if (
      typeof item.spaceTaken === 'number' &&
      Number.isFinite(item.spaceTaken) &&
      item.spaceTaken > 0
    ) {
      total += item.spaceTaken;
    }
  }
  return total;
}

/**
 * v2.0 Pro Tools panel providing 4 workflows:
 * 1. Migration Bridge (Immich / PhotoPrism / ExifTool / Portable exports)
 * 2. Takeout Reconciliation (diff & batched cloud timestamp/description fixes)
 * 3. Non-Lossy Duplicate Merge w/ Metadata Union
 * 4. Partner & Shared Quota Audit
 *
 * Uses strict DOM node creation only (100% Trusted Types compliant).
 */
export class ProToolsPanel {
  public readonly element: HTMLElement;

  private readonly callbacks: ProToolsPanelCallbacks;
  private activeSection: ProSectionId = 'migration';
  private externalBusy = false;
  private localBusy = false;

  // Section 1: Migration Bridge state
  private preflight: MigrationPreflightReport | null = null;
  private includeAlbumMembership = false;
  private migrationResult: MigrationExportSummary | null = null;
  private migrationError = '';

  // Section 2: Takeout Reconciliation state
  private takeoutText = '';
  private takeoutFileName = '';
  private takeoutToleranceSec = 60;
  private takeoutTzOnly = false;
  private takeoutBackfillDesc = false;
  private takeoutReport: TakeoutReconciliationReport | null = null;
  private takeoutWarnings: string[] = [];
  private takeoutArmed = false;
  private takeoutResult: TakeoutApplyResult | null = null;
  private takeoutError = '';
  private takeoutTextareaEl: HTMLTextAreaElement | null = null;
  private takeoutToleranceEl: HTMLInputElement | null = null;
  private takeoutTzOnlyEl: HTMLInputElement | null = null;
  private takeoutBackfillEl: HTMLInputElement | null = null;

  // Section 3: Duplicate Merge state
  private mergeStrategy: DuplicateMergeStrategy = 'fill-missing';
  private mergePromoteFav = true;
  private mergeUnionAlbums = true;
  private mergeInheritDate = false;
  private mergeTrashLosers = false;
  private mergePlan: DuplicateMergePlan | null = null;
  private mergeArmed = false;
  private mergeResult: DuplicateMergeResult | null = null;
  private mergeError = '';
  private mergeStrategyEl: HTMLSelectElement | null = null;
  private mergeFavEl: HTMLInputElement | null = null;
  private mergeAlbumsEl: HTMLInputElement | null = null;
  private mergeDateEl: HTMLInputElement | null = null;
  private mergeTrashEl: HTMLInputElement | null = null;

  // Section 4: Shared Quota Audit state
  private sharedAudit: SharedQuotaAuditReport | null = null;
  private sharedAuditError = '';

  constructor(callbacks: ProToolsPanelCallbacks) {
    this.callbacks = callbacks;
    this.element = el('div', { className: 'gptb-tab-panel', 'data-component': 'pro-tools-panel' });
    this.render();
  }

  public get currentSection(): ProSectionId {
    return this.activeSection;
  }

  public hasPreflight(): boolean {
    return this.preflight !== null;
  }

  public setPreflight(preflight: MigrationPreflightReport): void {
    this.preflight = preflight;
    if (this.activeSection === 'migration') {
      this.render();
    }
  }

  public setBusy(busy: boolean): void {
    if (this.externalBusy === busy) return;
    this.externalBusy = busy;
    this.syncLiveInputsToState();
    this.render();
  }

  public switchSection(section: ProSectionId): void {
    this.syncLiveInputsToState();
    this.activeSection = section;
    this.render();
  }

  private get isBusy(): boolean {
    return this.externalBusy || this.localBusy;
  }

  private syncLiveInputsToState(): void {
    if (this.takeoutTextareaEl) {
      this.takeoutText = this.takeoutTextareaEl.value;
    }
    if (this.takeoutToleranceEl) {
      const parsed = Number.parseInt(this.takeoutToleranceEl.value, 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        this.takeoutToleranceSec = parsed;
      }
    }
    if (this.takeoutTzOnlyEl) {
      this.takeoutTzOnly = this.takeoutTzOnlyEl.checked;
    }
    if (this.takeoutBackfillEl) {
      this.takeoutBackfillDesc = this.takeoutBackfillEl.checked;
    }
    if (this.mergeStrategyEl) {
      const val = this.mergeStrategyEl.value;
      if (val === 'fill-missing' || val === 'concat-unique') {
        this.mergeStrategy = val;
      }
    }
    if (this.mergeFavEl) this.mergePromoteFav = this.mergeFavEl.checked;
    if (this.mergeAlbumsEl) this.mergeUnionAlbums = this.mergeAlbumsEl.checked;
    if (this.mergeDateEl) this.mergeInheritDate = this.mergeDateEl.checked;
    if (this.mergeTrashEl) this.mergeTrashLosers = this.mergeTrashEl.checked;
  }

  private runTask(onError: (msg: string) => void, task: () => Promise<void>): void {
    if (this.isBusy) return;
    this.syncLiveInputsToState();
    this.localBusy = true;
    this.render();
    void task()
      .catch((err: unknown) => {
        const msg = errMessage(err);
        onError(msg);
        this.callbacks.onLog?.('error', msg);
      })
      .finally(() => {
        this.localBusy = false;
        this.render();
      });
  }

  private render(): void {
    clearChildren(this.element);
    this.takeoutTextareaEl = null;
    this.takeoutToleranceEl = null;
    this.takeoutTzOnlyEl = null;
    this.takeoutBackfillEl = null;
    this.mergeStrategyEl = null;
    this.mergeFavEl = null;
    this.mergeAlbumsEl = null;
    this.mergeDateEl = null;
    this.mergeTrashEl = null;

    this.element.appendChild(this.buildSubNav());

    switch (this.activeSection) {
      case 'migration':
        this.element.appendChild(this.buildMigrationSection());
        break;
      case 'takeout':
        this.element.appendChild(this.buildTakeoutSection());
        break;
      case 'dedup-merge':
        this.element.appendChild(this.buildDedupMergeSection());
        break;
      case 'shared-audit':
        this.element.appendChild(this.buildSharedAuditSection());
        break;
    }
  }

  private buildSubNav(): HTMLElement {
    const nav = el('div', {
      className: 'gptb-pill-group',
      role: 'tablist',
      'aria-label': 'Pro Tools sections',
      'data-role': 'pro-subnav',
    });

    for (const sec of SECTIONS) {
      const btn = el(
        'button',
        {
          type: 'button',
          className: 'gptb-pill-btn',
          'data-pro-section': sec.id,
          'aria-pressed': sec.id === this.activeSection ? 'true' : 'false',
        },
        sec.label
      );
      btn.addEventListener('click', () => {
        this.switchSection(sec.id);
      });
      nav.appendChild(btn);
    }

    return el(
      'div',
      { className: 'gptb-card' },
      el(
        'div',
        { className: 'gptb-card-header' },
        el('h3', { className: 'gptb-card-title' }, 'Pro Tools v2.0'),
        el('span', { className: 'gptb-badge gptb-badge-accent' }, 'Local-First Workflows')
      ),
      nav
    );
  }

  // =========================================================================
  // 1. Migration Bridge
  // =========================================================================

  private buildMigrationSection(): HTMLElement {
    const refreshBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-sm',
        disabled: this.isBusy,
        'data-pro-action': 'migration-preflight',
      },
      svgIcon(ICONS.refresh, 14),
      'Refresh Pre-Flight'
    );
    refreshBtn.addEventListener('click', () => {
      this.migrationError = '';
      this.runTask(
        (msg) => {
          this.migrationError = msg;
        },
        async () => {
          this.preflight = await this.callbacks.onRefreshPreflight(this.includeAlbumMembership);
        }
      );
    });

    const preflightCard = el(
      'div',
      { className: 'gptb-card', 'data-role': 'migration-preflight-card' },
      el(
        'div',
        { className: 'gptb-card-header' },
        el('h3', { className: 'gptb-card-title' }, 'Migration Pre-Flight Audit'),
        refreshBtn
      )
    );

    if (this.preflight) {
      const p = this.preflight;
      preflightCard.appendChild(
        el(
          'div',
          { className: 'gptb-grid-5' },
          statTile(
            'Enrichment',
            `${p.enrichedPercent}% enriched`,
            `${p.enrichedCount.toLocaleString()} / ${p.totalItems.toLocaleString()} items`
          ),
          statTile('Filenames', p.withFileNameCount.toLocaleString()),
          statTile('Descriptions', p.withDescriptionCount.toLocaleString()),
          statTile('GPS Coords', p.withGpsCount.toLocaleString()),
          statTile('Albums', p.albumCount.toLocaleString(), `${p.withAlbumLinkCount.toLocaleString()} linked`)
        )
      );

      if (p.warnings.length > 0) {
        const warnList = el('div', { className: 'gptb-list', 'data-role': 'migration-warnings' });
        for (const w of p.warnings) {
          warnList.appendChild(el('div', { className: 'gptb-banner gptb-banner-warn' }, w));
        }
        preflightCard.appendChild(warnList);
      }
    } else {
      preflightCard.appendChild(
        el(
          'p',
          { className: 'gptb-card-sub' },
          'Run Refresh Pre-Flight to inspect metadata completeness before exporting your migration bundle.'
        )
      );
    }

    const includeAlbumsCb = el('input', {
      type: 'checkbox',
      checked: this.includeAlbumMembership,
      disabled: this.isBusy,
      'data-pro-opt': 'include-albums',
    });
    includeAlbumsCb.addEventListener('change', () => {
      this.includeAlbumMembership = includeAlbumsCb.checked;
    });

    const exportDefs: ReadonlyArray<{ action: string; format: MigrationActionFormat; label: string; primary?: boolean }> = [
      { action: 'export-immich', format: 'immich', label: 'Export Immich Manifest (.json)', primary: true },
      { action: 'export-immich-script', format: 'immich-script', label: 'Immich Album Sync (.mjs)' },
      { action: 'export-exiftool', format: 'photoprism-exiftool', label: 'PhotoPrism / ExifTool (.json)' },
      { action: 'export-csv', format: 'portable-csv', label: 'Portable Index (.csv)' },
      { action: 'export-json', format: 'portable-json', label: 'Portable Index (.json)' },
    ];

    const btnRow = el('div', { className: 'gptb-row' });
    for (const def of exportDefs) {
      const btn = el(
        'button',
        {
          type: 'button',
          className: def.primary ? 'gptb-btn gptb-btn-sm gptb-btn-primary' : 'gptb-btn gptb-btn-sm',
          disabled: this.isBusy,
          'data-pro-action': def.action,
        },
        svgIcon(ICONS.download, 14),
        def.label
      );
      btn.addEventListener('click', () => {
        this.migrationError = '';
        this.runTask(
          (msg) => {
            this.migrationError = msg;
          },
          async () => {
            const summary = await this.callbacks.onExportMigration(
              def.format,
              this.includeAlbumMembership
            );
            this.migrationResult = summary;
            if (summary.preflight) {
              this.preflight = summary.preflight;
            }
          }
        );
      });
      btnRow.appendChild(btn);
    }

    const exportCard = el(
      'div',
      { className: 'gptb-card' },
      el('h3', { className: 'gptb-card-title' }, 'Self-Hosted Migration Exports'),
      el(
        'p',
        { className: 'gptb-card-sub' },
        'Export sanitized manifests, ExifTool JSON sidecars, album-sync scripts, or portable CSV/JSON indexes.'
      ),
      el(
        'label',
        { className: 'gptb-checkbox-row' },
        includeAlbumsCb,
        el('span', undefined, 'Include full album membership scan')
      ),
      btnRow
    );

    if (this.migrationError) {
      exportCard.appendChild(el('div', { className: 'gptb-banner gptb-banner-danger' }, this.migrationError));
    }

    if (this.migrationResult) {
      const r = this.migrationResult;
      exportCard.appendChild(
        el(
          'div',
          { className: 'gptb-banner gptb-banner-success', 'data-role': 'migration-result' },
          el(
            'div',
            undefined,
            el('strong', undefined, `Exported ${r.fileName}`),
            el(
              'div',
              { className: 'gptb-card-sub' },
              `${r.assetCount.toLocaleString()} assets · ${r.albumCount.toLocaleString()} albums`
            )
          )
        )
      );
    }

    return el('div', { className: 'gptb-tab-panel', 'data-pro-panel': 'migration' }, preflightCard, exportCard);
  }

  // =========================================================================
  // 2. Takeout Reconciliation
  // =========================================================================

  private buildTakeoutSection(): HTMLElement {
    const fileInput = el('input', {
      type: 'file',
      accept: '.json,.csv,application/json,text/csv',
      className: 'gptb-input',
      disabled: this.isBusy,
      'data-pro-input': 'takeout-file',
      'aria-label': 'Upload Takeout JSON or CSV file',
    });
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      void file
        .text()
        .then((text) => {
          this.takeoutText = text;
          this.takeoutFileName = file.name;
          this.takeoutError = '';
          this.takeoutReport = null;
          this.takeoutWarnings = [];
          this.takeoutResult = null;
          this.takeoutArmed = false;
          this.render();
        })
        .catch((err: unknown) => {
          this.takeoutError = `Failed to read file: ${errMessage(err)}`;
          this.render();
        });
    });

    const textarea = el('textarea', {
      className: 'gptb-input gptb-pro-textarea',
      rows: 5,
      placeholder: 'Paste google-takeout-metadata-fixer JSON/CSV, ExifTool JSON, or Takeout sidecars…',
      'data-pro-input': 'takeout-text',
    });
    textarea.value = this.takeoutText;
    textarea.addEventListener('input', () => {
      this.takeoutText = textarea.value;
    });
    this.takeoutTextareaEl = textarea;

    const toleranceInput = el('input', {
      type: 'number',
      min: 0,
      className: 'gptb-input',
      value: this.takeoutToleranceSec,
      disabled: this.isBusy,
      'data-pro-input': 'takeout-tolerance',
    });
    toleranceInput.addEventListener('input', () => {
      const parsed = Number.parseInt(toleranceInput.value, 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        this.takeoutToleranceSec = parsed;
      }
    });
    this.takeoutToleranceEl = toleranceInput;

    const tzOnlyCb = el('input', {
      type: 'checkbox',
      checked: this.takeoutTzOnly,
      disabled: this.isBusy,
      'data-pro-opt': 'takeout-tz-only',
    });
    tzOnlyCb.addEventListener('change', () => {
      this.takeoutTzOnly = tzOnlyCb.checked;
    });
    this.takeoutTzOnlyEl = tzOnlyCb;

    const backfillDescCb = el('input', {
      type: 'checkbox',
      checked: this.takeoutBackfillDesc,
      disabled: this.isBusy,
      'data-pro-opt': 'takeout-backfill-desc',
    });
    backfillDescCb.addEventListener('change', () => {
      this.takeoutBackfillDesc = backfillDescCb.checked;
      this.render();
    });
    this.takeoutBackfillEl = backfillDescCb;

    const sampleBtn = this.callbacks.onLoadSampleTakeout
      ? (() => {
          const btn = el(
            'button',
            {
              type: 'button',
              className: 'gptb-btn gptb-btn-sm',
              disabled: this.isBusy,
              'data-pro-action': 'takeout-sample',
            },
            svgIcon(ICONS.sparkles, 14),
            'Load Sample Diff'
          );
          btn.addEventListener('click', () => {
            const sample = this.callbacks.onLoadSampleTakeout?.() ?? '';
            this.takeoutText = sample;
            this.takeoutFileName = 'sample-takeout.json';
            this.takeoutError = '';
            this.takeoutReport = null;
            this.takeoutWarnings = [];
            this.takeoutResult = null;
            this.takeoutArmed = false;
            this.render();
          });
          return btn;
        })()
      : null;

    const diffBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-primary',
        disabled: this.isBusy,
        'data-pro-action': 'takeout-diff',
      },
      svgIcon(ICONS.search, 15),
      'Analyze & Diff Against Cloud'
    );
    diffBtn.addEventListener('click', () => {
      this.syncLiveInputsToState();
      const raw = this.takeoutText.trim();
      if (!raw) {
        this.takeoutError = 'Paste or upload Takeout JSON/CSV data before running diff.';
        this.render();
        return;
      }
      this.takeoutError = '';
      this.takeoutArmed = false;
      this.takeoutResult = null;
      this.runTask(
        (msg) => {
          this.takeoutError = msg;
        },
        async () => {
          const res = await this.callbacks.onTakeoutDiff(raw, {
            toleranceSec: this.takeoutToleranceSec,
            includeTimezoneOnly: this.takeoutTzOnly,
          });
          this.takeoutReport = res.report;
          this.takeoutWarnings = res.warnings;
        }
      );
    });

    const inputCard = el(
      'div',
      { className: 'gptb-card' },
      el(
        'div',
        { className: 'gptb-card-header' },
        el(
          'div',
          { className: 'gptb-row' },
          el('h3', { className: 'gptb-card-title' }, 'Takeout & ExifTool Cloud Reconciliation'),
          this.takeoutFileName ? el('span', { className: 'gptb-badge gptb-badge-accent' }, this.takeoutFileName) : null
        ),
        sampleBtn
      ),
      el(
        'div',
        { className: 'gptb-grid-2' },
        el('div', { className: 'gptb-field' }, el('label', { className: 'gptb-label' }, 'Import JSON or CSV'), fileInput),
        el('div', { className: 'gptb-field' }, el('label', { className: 'gptb-label' }, 'Timestamp Tolerance (seconds)'), toleranceInput)
      ),
      el('div', { className: 'gptb-field' }, el('label', { className: 'gptb-label' }, 'Takeout / ExifTool Payload'), textarea),
      el(
        'div',
        { className: 'gptb-row' },
        el('label', { className: 'gptb-checkbox-row' }, tzOnlyCb, el('span', undefined, 'Include timezone-only drift')),
        el('label', { className: 'gptb-checkbox-row' }, backfillDescCb, el('span', undefined, 'Also backfill missing descriptions'))
      ),
      el('div', { className: 'gptb-row' }, diffBtn)
    );

    if (this.takeoutError) {
      inputCard.appendChild(el('div', { className: 'gptb-banner gptb-banner-danger' }, this.takeoutError));
    }

    const hasFixes = Boolean(
      this.takeoutReport &&
        (this.takeoutReport.mismatches.length > 0 ||
          (this.takeoutBackfillDesc && this.takeoutReport.descriptionBackfillCandidates.length > 0))
    );

    const canaryBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn',
        disabled: this.isBusy || !hasFixes,
        'data-pro-action': 'takeout-canary',
      },
      svgIcon(ICONS.sparkles, 15),
      'Test 1 Item (Canary)'
    );
    canaryBtn.addEventListener('click', () => {
      const report = this.takeoutReport;
      if (!report) return;
      this.takeoutError = '';
      this.takeoutArmed = false;
      this.takeoutResult = null;
      this.runTask(
        (msg) => {
          this.takeoutError = msg;
        },
        async () => {
          this.takeoutResult = await this.callbacks.onTakeoutApply(report, {
            canaryOnly: true,
            alsoBackfillDescriptions: this.takeoutBackfillDesc,
          });
        }
      );
    });

    const armBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-primary',
        disabled: this.isBusy || !hasFixes,
        'data-pro-action': 'takeout-arm',
      },
      svgIcon(ICONS.play, 15),
      'Arm Batch Fix'
    );
    armBtn.addEventListener('click', () => {
      this.takeoutArmed = true;
      this.render();
    });

    const applyCard = el(
      'div',
      { className: 'gptb-card' },
      el('h3', { className: 'gptb-card-title' }, 'Diff Results & Cloud Apply')
    );

    if (this.takeoutReport) {
      const rep = this.takeoutReport;
      const summary = el(
        'div',
        { className: 'gptb-tab-panel', 'data-role': 'takeout-diff-summary' },
        el(
          'div',
          { className: 'gptb-grid-3' },
          statTile('Mismatches', rep.mismatches.length.toLocaleString()),
          statTile('Matched', rep.matched.length.toLocaleString()),
          statTile('Ambiguous', rep.ambiguous.length.toLocaleString()),
          statTile('Unmatched', rep.unmatched.length.toLocaleString()),
          statTile('Desc Backfills', rep.descriptionBackfillCandidates.length.toLocaleString()),
          statTile('GPS Gaps', rep.gpsGapCount.toLocaleString())
        )
      );

      if (this.takeoutWarnings.length > 0) {
        summary.appendChild(
          el('div', { className: 'gptb-banner gptb-banner-warn' }, this.takeoutWarnings.join(' · '))
        );
      }

      if (rep.mismatches.length > 0) {
        const previewList = el('div', { className: 'gptb-list', 'data-role': 'takeout-mismatch-rows' });
        for (const item of rep.mismatches.slice(0, 15)) {
          const deltaLabel = item.timezoneOnlyDrift
            ? 'TZ drift'
            : item.deltaSec !== undefined
              ? `${item.deltaSec >= 0 ? '+' : ''}${item.deltaSec}s`
              : 'Δ';
          previewList.appendChild(
            el(
              'div',
              { className: 'gptb-list-row' },
              el(
                'div',
                { className: 'gptb-row gptb-truncate' },
                el('span', { className: 'gptb-truncate', title: item.entry.fileName }, item.entry.fileName),
                el(
                  'span',
                  { className: 'gptb-card-sub' },
                  `${formatDate(item.cloudItem?.timestamp)} → ${formatDate(item.entry.timestampMs)}`
                )
              ),
              el(
                'div',
                { className: 'gptb-row' },
                el('span', { className: 'gptb-badge gptb-badge-warn' }, deltaLabel),
                el('span', { className: 'gptb-badge' }, item.matchConfidence)
              )
            )
          );
        }
        summary.appendChild(previewList);
      }

      applyCard.appendChild(summary);
    } else {
      applyCard.appendChild(
        el('p', { className: 'gptb-card-sub' }, 'Run Analyze & Diff Against Cloud to preview mismatches before applying.')
      );
    }

    applyCard.appendChild(el('div', { className: 'gptb-row' }, canaryBtn, armBtn));

    if (this.takeoutArmed && this.takeoutReport) {
      const cancelBtn = el(
        'button',
        { type: 'button', className: 'gptb-btn gptb-btn-sm', 'data-pro-action': 'takeout-cancel' },
        'Cancel'
      );
      cancelBtn.addEventListener('click', () => {
        this.takeoutArmed = false;
        this.render();
      });

      const confirmBtn = el(
        'button',
        {
          type: 'button',
          className: 'gptb-btn gptb-btn-danger',
          disabled: this.isBusy,
          'data-pro-action': 'takeout-confirm',
        },
        svgIcon(ICONS.check, 15),
        'Confirm Batch Fix'
      );
      confirmBtn.addEventListener('click', () => {
        const report = this.takeoutReport;
        if (!report) return;
        this.takeoutArmed = false;
        this.takeoutError = '';
        this.takeoutResult = null;
        this.runTask(
          (msg) => {
            this.takeoutError = msg;
          },
          async () => {
            this.takeoutResult = await this.callbacks.onTakeoutApply(report, {
              canaryOnly: false,
              alsoBackfillDescriptions: this.takeoutBackfillDesc,
            });
          }
        );
      });

      applyCard.appendChild(
        el(
          'div',
          { className: 'gptb-banner gptb-banner-warn', 'data-role': 'takeout-confirm-banner' },
          el(
            'div',
            undefined,
            el('strong', undefined, 'Confirm Cloud Reconciliation Batch'),
            el(
              'div',
              { className: 'gptb-card-sub' },
              `Apply ${this.takeoutReport.mismatches.length} date fix(es)${
                this.takeoutBackfillDesc
                  ? ` + ${this.takeoutReport.descriptionBackfillCandidates.length} description backfill(s)`
                  : ''
              } to Google Photos.`
            )
          ),
          el('div', { className: 'gptb-row' }, cancelBtn, confirmBtn)
        )
      );
    }

    if (this.takeoutResult) {
      const r = this.takeoutResult;
      applyCard.appendChild(
        el(
          'div',
          {
            className: r.datesFailed > 0 || r.descriptionsFailed > 0 ? 'gptb-banner gptb-banner-warn' : 'gptb-banner gptb-banner-success',
            'data-role': 'takeout-result',
          },
          el(
            'div',
            undefined,
            el('strong', undefined, `Takeout Apply${r.canary ? ' (Canary)' : ''}${r.stopped ? ' — Stopped' : ' — Complete'}`),
            el(
              'div',
              { className: 'gptb-card-sub' },
              `Dates applied: ${r.datesApplied} (failed ${r.datesFailed}, skipped ${r.datesSkipped}) · Descriptions applied: ${r.descriptionsApplied} (failed ${r.descriptionsFailed}) · ${(
                r.elapsedMs / 1000
              ).toFixed(2)}s`
            )
          )
        )
      );
    }

    return el('div', { className: 'gptb-tab-panel', 'data-pro-panel': 'takeout' }, inputCard, applyCard);
  }

  // =========================================================================
  // 3. Duplicate Merge w/ Metadata Union
  // =========================================================================

  private buildDedupMergeSection(): HTMLElement {
    const strategySelect = el(
      'select',
      {
        className: 'gptb-select',
        disabled: this.isBusy,
        'data-pro-input': 'merge-strategy',
      },
      el('option', { value: 'fill-missing', selected: this.mergeStrategy === 'fill-missing' }, 'Fill Missing Descriptions'),
      el('option', { value: 'concat-unique', selected: this.mergeStrategy === 'concat-unique' }, 'Concatenate Unique Descriptions')
    );
    strategySelect.value = this.mergeStrategy;
    strategySelect.addEventListener('change', () => {
      const val = strategySelect.value;
      if (val === 'fill-missing' || val === 'concat-unique') {
        this.mergeStrategy = val;
      }
    });
    this.mergeStrategyEl = strategySelect;

    const favCb = el('input', { type: 'checkbox', checked: this.mergePromoteFav, disabled: this.isBusy, 'data-pro-opt': 'merge-fav' });
    favCb.addEventListener('change', () => {
      this.mergePromoteFav = favCb.checked;
    });
    this.mergeFavEl = favCb;

    const albumsCb = el('input', { type: 'checkbox', checked: this.mergeUnionAlbums, disabled: this.isBusy, 'data-pro-opt': 'merge-albums' });
    albumsCb.addEventListener('change', () => {
      this.mergeUnionAlbums = albumsCb.checked;
    });
    this.mergeAlbumsEl = albumsCb;

    const dateCb = el('input', { type: 'checkbox', checked: this.mergeInheritDate, disabled: this.isBusy, 'data-pro-opt': 'merge-date' });
    dateCb.addEventListener('change', () => {
      this.mergeInheritDate = dateCb.checked;
    });
    this.mergeDateEl = dateCb;

    const trashCb = el('input', { type: 'checkbox', checked: this.mergeTrashLosers, disabled: this.isBusy, 'data-pro-opt': 'merge-trash' });
    trashCb.addEventListener('change', () => {
      this.mergeTrashLosers = trashCb.checked;
    });
    this.mergeTrashEl = trashCb;

    const planBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-primary',
        disabled: this.isBusy,
        'data-pro-action': 'merge-plan',
      },
      svgIcon(ICONS.search, 15),
      'Scan & Build Merge Plan'
    );
    planBtn.addEventListener('click', () => {
      this.syncLiveInputsToState();
      this.mergeError = '';
      this.mergeArmed = false;
      this.mergeResult = null;
      this.runTask(
        (msg) => {
          this.mergeError = msg;
        },
        async () => {
          this.mergePlan = await this.callbacks.onBuildMergePlan({
            mergeStrategy: this.mergeStrategy,
            promoteFavorite: this.mergePromoteFav,
            unionAlbums: this.mergeUnionAlbums,
            inheritEarliestDate: this.mergeInheritDate,
            trashLosers: this.mergeTrashLosers,
            includeAlbumMembership: this.mergeUnionAlbums,
          });
        }
      );
    });

    const optionsCard = el(
      'div',
      { className: 'gptb-card' },
      el('h3', { className: 'gptb-card-title' }, 'Non-Lossy Duplicate Merge (Metadata Union)'),
      el(
        'p',
        { className: 'gptb-card-sub' },
        'Winner upgrades (descriptions, favorites, albums, earliest date) execute first; losers are NEVER trashed if any upgrade fails.'
      ),
      el('div', { className: 'gptb-field' }, el('label', { className: 'gptb-label' }, 'Description Merge Strategy'), strategySelect),
      el(
        'div',
        { className: 'gptb-grid-2' },
        el('label', { className: 'gptb-checkbox-row' }, favCb, el('span', undefined, 'Promote Favorite status')),
        el('label', { className: 'gptb-checkbox-row' }, albumsCb, el('span', undefined, 'Union Album memberships')),
        el('label', { className: 'gptb-checkbox-row' }, dateCb, el('span', undefined, 'Inherit earliest taken date')),
        el('label', { className: 'gptb-checkbox-row' }, trashCb, el('span', undefined, 'Trash losers after upgrades succeed'))
      ),
      el('div', { className: 'gptb-row' }, planBtn)
    );

    if (this.mergeError) {
      optionsCard.appendChild(el('div', { className: 'gptb-banner gptb-banner-danger' }, this.mergeError));
    }

    const hasClusters = Boolean(this.mergePlan && this.mergePlan.totalClusters > 0);

    const canaryBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn',
        disabled: this.isBusy || !hasClusters,
        'data-pro-action': 'merge-canary',
      },
      svgIcon(ICONS.sparkles, 15),
      'Canary (1 Cluster)'
    );
    canaryBtn.addEventListener('click', () => {
      const plan = this.mergePlan;
      if (!plan) return;
      this.syncLiveInputsToState();
      this.mergeError = '';
      this.mergeArmed = false;
      this.mergeResult = null;
      this.runTask(
        (msg) => {
          this.mergeError = msg;
        },
        async () => {
          this.mergeResult = await this.callbacks.onExecuteMerge(plan, {
            canaryOnly: true,
            trashLosers: this.mergeTrashLosers,
          });
        }
      );
    });

    const armBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-primary',
        disabled: this.isBusy || !hasClusters,
        'data-pro-action': 'merge-arm',
      },
      svgIcon(ICONS.play, 15),
      'Arm Atomic Merge'
    );
    armBtn.addEventListener('click', () => {
      this.syncLiveInputsToState();
      this.mergeArmed = true;
      this.render();
    });

    const planCard = el(
      'div',
      { className: 'gptb-card' },
      el('h3', { className: 'gptb-card-title' }, 'Merge Plan & Atomic Execution')
    );

    if (this.mergePlan) {
      const plan = this.mergePlan;
      const summary = el(
        'div',
        { className: 'gptb-tab-panel', 'data-role': 'merge-plan-summary' },
        el(
          'div',
          { className: 'gptb-grid-3' },
          statTile('Clusters', plan.totalClusters.toLocaleString()),
          statTile('Losers', plan.totalLosers.toLocaleString()),
          statTile('Reclaimable', formatBytes(plan.reclaimableBytes)),
          statTile('Desc Upgrades', plan.descriptionsToMerge.toLocaleString()),
          statTile('Favorites', plan.favoritesToPromote.toLocaleString()),
          statTile('Album Links', plan.albumLinksToAdd.toLocaleString())
        )
      );

      if (plan.clusters.length > 0) {
        const list = el('div', { className: 'gptb-list', 'data-role': 'merge-cluster-previews' });
        for (const c of plan.clusters.slice(0, 10)) {
          const tags: HTMLElement[] = [];
          if (c.plannedDescription) tags.push(el('span', { className: 'gptb-badge gptb-badge-accent' }, 'Desc'));
          if (c.promoteFavorite) tags.push(el('span', { className: 'gptb-badge gptb-badge-warn' }, '★ Fav'));
          if (c.missingAlbumKeys.length > 0) {
            tags.push(el('span', { className: 'gptb-badge gptb-badge-success' }, `+${c.missingAlbumKeys.length} alb`));
          }
          if (c.inheritedTimestampMs !== undefined) {
            tags.push(el('span', { className: 'gptb-badge' }, 'Date'));
          }
          if (c.inheritedGeo) {
            tags.push(el('span', { className: 'gptb-badge' }, 'GPS'));
          }

          list.appendChild(
            el(
              'div',
              { className: 'gptb-list-row' },
              el(
                'div',
                { className: 'gptb-row gptb-truncate' },
                el('span', { className: 'gptb-badge' }, `#${c.clusterId}`),
                el('span', { className: 'gptb-truncate', title: c.winner.fileName ?? c.winner.mediaKey }, c.winner.fileName ?? c.winner.mediaKey),
                el('span', { className: 'gptb-card-sub' }, `(${c.losers.length} loser${c.losers.length === 1 ? '' : 's'} · ${formatBytes(c.reclaimableBytes)})`)
              ),
              el('div', { className: 'gptb-row' }, ...tags)
            )
          );
        }
        summary.appendChild(list);
      }

      planCard.appendChild(summary);
    } else {
      planCard.appendChild(
        el('p', { className: 'gptb-card-sub' }, 'Scan your local index to preview exact duplicate clusters and metadata unions.')
      );
    }

    planCard.appendChild(el('div', { className: 'gptb-row' }, canaryBtn, armBtn));

    if (this.mergeArmed && this.mergePlan) {
      const cancelBtn = el(
        'button',
        { type: 'button', className: 'gptb-btn gptb-btn-sm', 'data-pro-action': 'merge-cancel' },
        'Cancel'
      );
      cancelBtn.addEventListener('click', () => {
        this.mergeArmed = false;
        this.render();
      });

      const confirmBtn = el(
        'button',
        {
          type: 'button',
          className: this.mergeTrashLosers ? 'gptb-btn gptb-btn-danger' : 'gptb-btn gptb-btn-primary',
          disabled: this.isBusy,
          'data-pro-action': 'merge-confirm',
        },
        svgIcon(ICONS.check, 15),
        'Confirm Atomic Merge'
      );
      confirmBtn.addEventListener('click', () => {
        const plan = this.mergePlan;
        if (!plan) return;
        this.syncLiveInputsToState();
        this.mergeArmed = false;
        this.mergeError = '';
        this.mergeResult = null;
        this.runTask(
          (msg) => {
            this.mergeError = msg;
          },
          async () => {
            this.mergeResult = await this.callbacks.onExecuteMerge(plan, {
              canaryOnly: false,
              trashLosers: this.mergeTrashLosers,
            });
          }
        );
      });

      planCard.appendChild(
        el(
          'div',
          {
            className: this.mergeTrashLosers ? 'gptb-banner gptb-banner-danger' : 'gptb-banner gptb-banner-warn',
            'data-role': 'merge-confirm-banner',
          },
          el(
            'div',
            undefined,
            el('strong', undefined, 'Confirm Atomic Duplicate Merge'),
            el(
              'div',
              { className: 'gptb-card-sub' },
              `Process ${this.mergePlan.totalClusters} cluster(s) (${this.mergePlan.totalLosers} loser(s), ${formatBytes(
                this.mergePlan.reclaimableBytes
              )}). ${this.mergeTrashLosers ? 'Losers will move to Trash ONLY after 100% winner metadata upgrades succeed.' : 'Metadata union only (losers will be kept).'}`
            )
          ),
          el('div', { className: 'gptb-row' }, cancelBtn, confirmBtn)
        )
      );
    }

    if (this.mergeResult) {
      const r = this.mergeResult;
      planCard.appendChild(
        el(
          'div',
          {
            className: r.failedClusters > 0 ? 'gptb-banner gptb-banner-warn' : 'gptb-banner gptb-banner-success',
            'data-role': 'merge-result',
          },
          el(
            'div',
            undefined,
            el('strong', undefined, `Duplicate Merge${r.canary ? ' (Canary)' : ''}${r.stopped ? ' — Stopped' : ' — Complete'}`),
            el(
              'div',
              { className: 'gptb-card-sub' },
              `Clusters: ${r.processedClusters}/${r.plannedClusters} · Upgraded: ${r.metadataUpgradedWinners} · Trashed: ${r.trashedLosers} · Spared: ${r.sparedLosers} · Failed: ${r.failedClusters} · ${(
                r.elapsedMs / 1000
              ).toFixed(2)}s`
            )
          )
        )
      );
    }

    return el('div', { className: 'gptb-tab-panel', 'data-pro-panel': 'dedup-merge' }, optionsCard, planCard);
  }

  // =========================================================================
  // 4. Partner & Shared Quota Audit
  // =========================================================================

  private buildSharedAuditSection(): HTMLElement {
    const runBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-primary',
        disabled: this.isBusy,
        'data-pro-action': 'shared-audit-run',
      },
      svgIcon(ICONS.search, 15),
      'Run Shared-Library Quota Audit'
    );
    runBtn.addEventListener('click', () => {
      this.sharedAuditError = '';
      this.runTask(
        (msg) => {
          this.sharedAuditError = msg;
        },
        async () => {
          this.sharedAudit = await this.callbacks.onRunSharedAudit();
        }
      );
    });

    const inspectBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn',
        disabled: this.isBusy || !this.sharedAudit || this.sharedAudit.invisibleHogItems.length === 0,
        'data-pro-action': 'shared-audit-inspect',
      },
      svgIcon(ICONS.filter, 15),
      'Inspect Hogs in Filter & Preview'
    );
    inspectBtn.addEventListener('click', () => {
      if (this.sharedAudit) {
        this.callbacks.onInspectSharedHogs(this.sharedAudit);
      }
    });

    const csvBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn',
        disabled: this.isBusy || !this.sharedAudit,
        'data-pro-action': 'shared-audit-csv',
      },
      svgIcon(ICONS.download, 15),
      'Export Audit CSV'
    );
    csvBtn.addEventListener('click', () => {
      if (this.sharedAudit) {
        this.callbacks.onExportSharedAuditCsv(this.sharedAudit);
      }
    });

    const card = el(
      'div',
      { className: 'gptb-card' },
      el('h3', { className: 'gptb-card-title' }, 'Partner & Shared-Library Quota Audit'),
      el(
        'p',
        { className: 'gptb-card-sub' },
        'Uncover shared-album, non-owned saved, and partner-shared items silently consuming your Google storage quota.'
      ),
      el('div', { className: 'gptb-row' }, runBtn, inspectBtn, csvBtn)
    );

    if (this.sharedAuditError) {
      card.appendChild(el('div', { className: 'gptb-banner gptb-banner-danger' }, this.sharedAuditError));
    }

    if (this.sharedAudit) {
      const rep = this.sharedAudit;
      const hogBytes = computeInvisibleHogBytes(rep);
      const sortedAlbums = [...rep.albums].sort((a, b) => b.consumingBytes - a.consumingBytes);

      const summary = el(
        'div',
        { className: 'gptb-tab-panel', 'data-role': 'shared-audit-summary' },
        el(
          'div',
          { className: 'gptb-grid-3' },
          statTile('Invisible Hog Quota', formatBytes(hogBytes), `${rep.invisibleHogItems.length.toLocaleString()} item(s)`),
          statTile('% of Quota in Shared', `${rep.percentOfQuotaInShared.toFixed(1)}%`),
          statTile('Non-Owned', rep.nonOwnedConsumingCount.toLocaleString(), formatBytes(rep.nonOwnedConsumingBytes)),
          statTile('In Shared Albums', rep.sharedAlbumConsumingCount.toLocaleString(), formatBytes(rep.sharedAlbumConsumingBytes)),
          statTile('Est. Saver Reclaim', formatBytes(rep.estimatedStorageSaverReclaimBytes))
        )
      );

      if (sortedAlbums.length > 0) {
        const albumList = el('div', { className: 'gptb-list', 'data-role': 'shared-audit-albums' });
        for (const row of sortedAlbums) {
          albumList.appendChild(
            el(
              'div',
              { className: 'gptb-list-row', 'data-shared-album': row.albumKey },
              el(
                'div',
                { className: 'gptb-row gptb-truncate' },
                el('span', { className: 'gptb-truncate', title: row.title }, row.title),
                row.isShared ? el('span', { className: 'gptb-badge gptb-badge-accent' }, 'Shared') : null,
                el(
                  'span',
                  { className: 'gptb-card-sub' },
                  `${row.consumingCount}/${row.totalItems} consuming${
                    row.nonOwnedConsumingCount > 0 ? ` · ${row.nonOwnedConsumingCount} non-owned` : ''
                  }`
                )
              ),
              el('strong', { className: 'gptb-badge gptb-badge-warn' }, formatBytes(row.consumingBytes))
            )
          );
        }
        summary.appendChild(albumList);
      } else {
        summary.appendChild(
          el('p', { className: 'gptb-card-sub' }, 'No shared albums consuming quota were detected.')
        );
      }

      card.appendChild(summary);
    }

    return el('div', { className: 'gptb-tab-panel', 'data-pro-panel': 'shared-audit' }, card);
  }
}
