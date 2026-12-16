import { BUILTIN_PLAYBOOKS, parsePlaybookJson, serializePlaybook } from '../../engine/playbooks';
import { errorMessage, getEffectiveItemBytes } from '../../engine/shared';
import type {
  AutomationPlaybook, BurstRoiTriageReport, DuplicateMergeOptions, DuplicateMergePlan, DuplicateMergeResult,
  DuplicateMergeStrategy, LogLevel, MigrationFormat, MigrationPreflightReport, MultiAccountDiffReport,
  PlaybookExecutionResult, PlaybookSimulationReport, SharedQuotaAuditReport, StorageRoiBucket,
  TakeoutApplyOptions, TakeoutApplyResult, TakeoutReconcileOptions, TakeoutReconciliationReport,
} from '../../types';
import { badge, banner, btn, card, checkRow, clearChildren, el, field, formatBytes, formatDate, grid, hdr, ICONS, row, selectEl, statTile, sub, svgIcon, type BannerVariant } from '../dom-helpers';

export type ProSectionId =
  | 'migration' | 'takeout' | 'dedup-merge' | 'shared-audit'
  | 'multi-account' | 'burst-triage' | 'playbooks';
export type MigrationActionFormat = MigrationFormat | 'immich-script';
export interface MigrationExportSummary { fileName: string; assetCount: number; albumCount: number; preflight?: MigrationPreflightReport; }

export interface ProToolsPanelCallbacks {
  onRefreshPreflight: (includeAlbumMembership: boolean) => Promise<MigrationPreflightReport>;
  onExportMigration: (format: MigrationActionFormat, includeAlbumMembership: boolean) => Promise<MigrationExportSummary>;
  onLoadSampleTakeout?: () => string;
  onTakeoutDiff: (rawText: string, options: TakeoutReconcileOptions) => Promise<{ report: TakeoutReconciliationReport; warnings: string[] }>;
  onTakeoutApply: (report: TakeoutReconciliationReport, options: TakeoutApplyOptions) => Promise<TakeoutApplyResult>;
  onBuildMergePlan: (options: DuplicateMergeOptions & { includeAlbumMembership?: boolean }) => Promise<DuplicateMergePlan>;
  onExecuteMerge: (plan: DuplicateMergePlan, options: DuplicateMergeOptions) => Promise<DuplicateMergeResult>;
  onRunSharedAudit: () => Promise<SharedQuotaAuditReport>;
  onInspectSharedHogs: (report: SharedQuotaAuditReport) => void;
  onExportSharedAuditCsv: (report: SharedQuotaAuditReport) => void;
  onExportAccountSnapshot?: () => Promise<void>;
  onLoadSampleSecondarySnapshot?: () => string;
  onRunMultiAccountDiff?: (rawText: string) => Promise<MultiAccountDiffReport>;
  onInspectMultiAccountDups?: (report: MultiAccountDiffReport) => void;
  onExportMultiAccountCsv?: (report: MultiAccountDiffReport) => void;
  onRunBurstTriage?: (opts: { burstWindowSec: number; minBurstSize: number; excludeFavoritesFromDiscard: boolean }) => Promise<BurstRoiTriageReport>;
  onInspectBurstDiscards?: (report: BurstRoiTriageReport) => void;
  onInspectRoiBucket?: (bucket: StorageRoiBucket) => void;
  onExportBurstCsv?: (report: BurstRoiTriageReport) => void;
  onSimulatePlaybook?: (pb: AutomationPlaybook) => Promise<PlaybookSimulationReport>;
  onExecutePlaybook?: (pb: AutomationPlaybook, opts: { canaryOnly: boolean }) => Promise<PlaybookExecutionResult>;
  onSavePlaybook?: (pb: AutomationPlaybook) => Promise<AutomationPlaybook[]>;
  onExportPlaybook?: (pb: AutomationPlaybook) => void;
  onLog?: (level: LogLevel, message: string) => void;
}

const SECTIONS: ReadonlyArray<readonly [ProSectionId, string]> = [
  ['migration', 'Migration Bridge'], ['takeout', 'Takeout Reconciliation'],
  ['dedup-merge', 'Duplicate Merge'], ['shared-audit', 'Shared Quota Audit'],
  ['multi-account', 'Multi-Account Diff'], ['burst-triage', 'Burst & ROI Triage'],
  ['playbooks', 'Playbooks'],
];

const EXPORT_DEFS: ReadonlyArray<readonly [string, MigrationActionFormat, string, boolean?]> = [
  ['export-immich', 'immich', 'Export Immich Manifest (.json)', true],
  ['export-immich-script', 'immich-script', 'Immich Album Sync (.mjs)'],
  ['export-exiftool', 'photoprism-exiftool', 'PhotoPrism / ExifTool (.json)'],
  ['export-csv', 'portable-csv', 'Portable Index (.csv)'],
  ['export-json', 'portable-json', 'Portable Index (.json)'],
];

/** Pro Tools panel hosting all 7 local-first workflows. */
export class ProToolsPanel {
  public readonly element = el('div', { className: 'gptb-tab-panel', 'data-component': 'pro-tools-panel' });
  private activeSection: ProSectionId = 'migration';
  private externalBusy = false;
  private localBusy = false;

  private preflight: MigrationPreflightReport | null = null;
  private includeAlbumMembership = false;
  private migrationResult: MigrationExportSummary | null = null;
  private migrationError = '';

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

  private mergeStrategy: DuplicateMergeStrategy = 'fill-missing';
  private mergePromoteFav = true;
  private mergeUnionAlbums = true;
  private mergeInheritDate = false;
  private mergeTrashLosers = false;
  private mergePlan: DuplicateMergePlan | null = null;
  private mergeArmed = false;
  private mergeResult: DuplicateMergeResult | null = null;
  private mergeError = '';

  private sharedAudit: SharedQuotaAuditReport | null = null;
  private sharedAuditError = '';

  private multiText = '';
  private multiReport: MultiAccountDiffReport | null = null;
  private multiError = '';

  private burstWindowSec = 5;
  private burstMinSize = 3;
  private burstProtectFav = true;
  private burstReport: BurstRoiTriageReport | null = null;
  private burstError = '';

  private playbooks: AutomationPlaybook[] = BUILTIN_PLAYBOOKS.map((p) => ({ ...p, steps: p.steps.map((s) => ({ ...s, filter: { ...s.filter } })) }));
  private selectedPlaybookId = BUILTIN_PLAYBOOKS[0].id;
  private showPlaybookJson = false;
  private playbookJsonText = '';
  private playbookSim: PlaybookSimulationReport | null = null;
  private playbookArmed = false;
  private playbookResult: PlaybookExecutionResult | null = null;
  private playbookError = '';

  private liveEls: Partial<{
    takeoutText: HTMLTextAreaElement; takeoutTol: HTMLInputElement; takeoutTz: HTMLInputElement; takeoutDesc: HTMLInputElement;
    mergeStrategy: HTMLSelectElement; mergeFav: HTMLInputElement; mergeAlbums: HTMLInputElement; mergeDate: HTMLInputElement; mergeTrash: HTMLInputElement;
    multiText: HTMLTextAreaElement; burstWin: HTMLInputElement; burstMin: HTMLInputElement; burstFav: HTMLInputElement;
    playbookJson: HTMLTextAreaElement;
  }> = {};

  constructor(private readonly callbacks: ProToolsPanelCallbacks) { this.render(); }

  public get currentSection(): ProSectionId { return this.activeSection; }
  public hasPreflight(): boolean { return this.preflight !== null; }
  public setPreflight(p: MigrationPreflightReport): void { this.preflight = p; if (this.activeSection === 'migration') this.render(); }
  public setPlaybooks(list: AutomationPlaybook[]): void {
    if (!list.length) return;
    this.playbooks = list.map((p) => ({ ...p, steps: p.steps.map((s) => ({ ...s, filter: { ...s.filter } })) }));
    if (!this.playbooks.some((p) => p.id === this.selectedPlaybookId)) this.selectedPlaybookId = this.playbooks[0].id;
    if (this.activeSection === 'playbooks') this.render();
  }
  public setBusy(busy: boolean): void { if (this.externalBusy === busy) return; this.externalBusy = busy; this.syncLiveInputs(); this.render(); }
  public switchSection(section: ProSectionId): void { this.syncLiveInputs(); this.activeSection = section; this.render(); }
  private get isBusy(): boolean { return this.externalBusy || this.localBusy; }

  private syncLiveInputs(): void {
    const l = this.liveEls;
    if (l.takeoutText) this.takeoutText = l.takeoutText.value;
    if (l.takeoutTol) { const n = Number.parseInt(l.takeoutTol.value, 10); if (Number.isFinite(n) && n >= 0) this.takeoutToleranceSec = n; }
    if (l.takeoutTz) this.takeoutTzOnly = l.takeoutTz.checked;
    if (l.takeoutDesc) this.takeoutBackfillDesc = l.takeoutDesc.checked;
    if (l.mergeStrategy && (l.mergeStrategy.value === 'fill-missing' || l.mergeStrategy.value === 'concat-unique')) this.mergeStrategy = l.mergeStrategy.value;
    if (l.mergeFav) this.mergePromoteFav = l.mergeFav.checked;
    if (l.mergeAlbums) this.mergeUnionAlbums = l.mergeAlbums.checked;
    if (l.mergeDate) this.mergeInheritDate = l.mergeDate.checked;
    if (l.mergeTrash) this.mergeTrashLosers = l.mergeTrash.checked;
    if (l.multiText) this.multiText = l.multiText.value;
    if (l.burstWin) { const n = Number.parseInt(l.burstWin.value, 10); if (Number.isFinite(n) && n >= 1) this.burstWindowSec = n; }
    if (l.burstMin) { const n = Number.parseInt(l.burstMin.value, 10); if (Number.isFinite(n) && n >= 2) this.burstMinSize = n; }
    if (l.burstFav) this.burstProtectFav = l.burstFav.checked;
    if (l.playbookJson) this.playbookJsonText = l.playbookJson.value;
  }

  private runTask(onError: (msg: string) => void, task: () => Promise<void>): void {
    if (this.isBusy) return;
    this.syncLiveInputs(); this.localBusy = true; this.render();
    void task().catch((e) => { const m = errorMessage(e); onError(m); this.callbacks.onLog?.('error', m); }).finally(() => { this.localBusy = false; this.render(); });
  }

  private optCb(opt: string, checked: boolean, onChange: (v: boolean) => void): HTMLInputElement {
    const cb = el('input', { type: 'checkbox', checked, disabled: this.isBusy, 'data-pro-opt': opt });
    cb.addEventListener('change', () => onChange(cb.checked));
    return cb;
  }

  private confirmBox(
    variant: BannerVariant, role: string, title: string, detail: string,
    cancelAct: string, confirmAct: string, confirmLabel: string, confirmCls: string, onCancel: () => void, onConfirm: () => void
  ): HTMLElement {
    return banner(variant, { 'data-role': role },
      el('div', undefined, el('strong', undefined, title), sub(detail)),
      row(btn('Cancel', onCancel, { 'data-pro-action': cancelAct }, 'gptb-btn-sm'), btn([svgIcon(ICONS.check, 15), confirmLabel], onConfirm, { disabled: this.isBusy, 'data-pro-action': confirmAct }, confirmCls))
    );
  }

  private render(): void {
    clearChildren(this.element);
    this.liveEls = {};
    const nav = el('div', { className: 'gptb-pill-group', role: 'tablist', 'aria-label': 'Pro Tools sections', 'data-role': 'pro-subnav' },
      ...SECTIONS.map(([id, label]) => {
        const b = el('button', { type: 'button', className: 'gptb-pill-btn', 'data-pro-section': id, 'aria-pressed': id === this.activeSection ? 'true' : 'false' }, label);
        b.addEventListener('click', () => this.switchSection(id));
        return b;
      })
    );
    const body = this.activeSection === 'migration' ? this.buildMigration()
      : this.activeSection === 'takeout' ? this.buildTakeout()
      : this.activeSection === 'dedup-merge' ? this.buildDedupMerge()
      : this.activeSection === 'shared-audit' ? this.buildSharedAudit()
      : this.activeSection === 'multi-account' ? this.buildMultiAccount()
      : this.activeSection === 'burst-triage' ? this.buildBurstTriage()
      : this.buildPlaybooks();
    this.element.append(card(null, undefined, hdr(el('h3', { className: 'gptb-card-title' }, 'Pro Tools'), badge('7 Local-First Engines', 'accent')), nav), body);
  }

  private buildMigration(): HTMLElement {
    const p = this.preflight, r = this.migrationResult;
    const preflightCard = card(null, { 'data-role': 'migration-preflight-card' },
      hdr(el('h3', { className: 'gptb-card-title' }, 'Migration Pre-Flight Audit'),
        btn([svgIcon(ICONS.refresh, 14), 'Refresh Pre-Flight'], () => {
          this.migrationError = '';
          this.runTask((m) => { this.migrationError = m; }, async () => { this.preflight = await this.callbacks.onRefreshPreflight(this.includeAlbumMembership); });
        }, { disabled: this.isBusy, 'data-pro-action': 'migration-preflight' }, 'gptb-btn-sm')
      ),
      ...(p ? [
        grid(5,
          statTile('Enrichment', `${p.enrichedPercent}% enriched`, `${p.enrichedCount.toLocaleString()} / ${p.totalItems.toLocaleString()} items`),
          statTile('Filenames', p.withFileNameCount.toLocaleString()),
          statTile('Descriptions', p.withDescriptionCount.toLocaleString()),
          statTile('GPS Coords', p.withGpsCount.toLocaleString()),
          statTile('Albums', p.albumCount.toLocaleString(), `${p.withAlbumLinkCount.toLocaleString()} linked`)
        ),
        p.warnings.length ? el('div', { className: 'gptb-list', 'data-role': 'migration-warnings' }, ...p.warnings.map((w) => banner('warn', undefined, w))) : null,
      ] : [sub('Run Refresh Pre-Flight to inspect metadata completeness before exporting your migration bundle.')])
    );

    const exportCard = card('Self-Hosted Migration Exports', undefined,
      sub('Export sanitized manifests, ExifTool JSON sidecars, album-sync scripts, or portable CSV/JSON indexes.'),
      checkRow(this.optCb('include-albums', this.includeAlbumMembership, (v) => { this.includeAlbumMembership = v; }), 'Include full album membership scan'),
      row(...EXPORT_DEFS.map(([action, format, label, primary]) =>
        btn([svgIcon(ICONS.download, 14), label], () => {
          this.migrationError = '';
          this.runTask((m) => { this.migrationError = m; }, async () => {
            const s = await this.callbacks.onExportMigration(format, this.includeAlbumMembership);
            this.migrationResult = s; if (s.preflight) this.preflight = s.preflight;
          });
        }, { disabled: this.isBusy, 'data-pro-action': action }, primary ? 'gptb-btn-sm gptb-btn-primary' : 'gptb-btn-sm')
      )),
      this.migrationError ? banner('danger', undefined, this.migrationError) : null,
      r ? banner('success', { 'data-role': 'migration-result' }, el('div', undefined, el('strong', undefined, `Exported ${r.fileName}`), sub(`${r.assetCount.toLocaleString()} assets · ${r.albumCount.toLocaleString()} albums`))) : null
    );
    return el('div', { className: 'gptb-tab-panel', 'data-pro-panel': 'migration' }, preflightCard, exportCard);
  }

  private buildTakeout(): HTMLElement {
    const reset = (text: string, name: string) => {
      this.takeoutText = text; this.takeoutFileName = name;
      this.takeoutError = ''; this.takeoutReport = null; this.takeoutWarnings = []; this.takeoutResult = null; this.takeoutArmed = false;
      this.render();
    };
    const fileInput = el('input', { type: 'file', accept: '.json,.csv,application/json,text/csv', className: 'gptb-input', disabled: this.isBusy, 'data-pro-input': 'takeout-file', 'aria-label': 'Upload Takeout JSON or CSV file' });
    fileInput.addEventListener('change', () => { const f = fileInput.files?.[0]; if (f) void f.text().then((t) => reset(t, f.name)).catch((e) => { this.takeoutError = `Failed to read file: ${errorMessage(e)}`; this.render(); }); });

    const ta = el('textarea', { className: 'gptb-input gptb-pro-textarea', rows: 5, placeholder: 'Paste google-takeout-metadata-fixer JSON/CSV, ExifTool JSON, or Takeout sidecars…', 'data-pro-input': 'takeout-text' });
    ta.value = this.takeoutText; ta.addEventListener('input', () => { this.takeoutText = ta.value; });
    const tol = el('input', { type: 'number', min: 0, className: 'gptb-input', value: this.takeoutToleranceSec, disabled: this.isBusy, 'data-pro-input': 'takeout-tolerance' });
    tol.addEventListener('input', () => { const n = Number.parseInt(tol.value, 10); if (Number.isFinite(n) && n >= 0) this.takeoutToleranceSec = n; });
    const tzCb = this.optCb('takeout-tz-only', this.takeoutTzOnly, (v) => { this.takeoutTzOnly = v; });
    const descCb = this.optCb('takeout-backfill-desc', this.takeoutBackfillDesc, (v) => { this.takeoutBackfillDesc = v; this.render(); });
    this.liveEls = { ...this.liveEls, takeoutText: ta, takeoutTol: tol, takeoutTz: tzCb, takeoutDesc: descCb };

    const inputCard = card(null, undefined,
      hdr(row(el('h3', { className: 'gptb-card-title' }, 'Takeout & ExifTool Cloud Reconciliation'), this.takeoutFileName ? badge(this.takeoutFileName, 'accent') : null),
        this.callbacks.onLoadSampleTakeout ? btn([svgIcon(ICONS.sparkles, 14), 'Load Sample Diff'], () => reset(this.callbacks.onLoadSampleTakeout?.() ?? '', 'sample-takeout.json'), { disabled: this.isBusy, 'data-pro-action': 'takeout-sample' }, 'gptb-btn-sm') : null
      ),
      grid(2, field('Import JSON or CSV', fileInput), field('Timestamp Tolerance (seconds)', tol)),
      field('Takeout / ExifTool Payload', ta),
      row(checkRow(tzCb, 'Include timezone-only drift'), checkRow(descCb, 'Also backfill missing descriptions')),
      row(btn([svgIcon(ICONS.search, 15), 'Analyze & Diff Against Cloud'], () => {
        this.syncLiveInputs();
        const raw = this.takeoutText.trim();
        if (!raw) { this.takeoutError = 'Paste or upload Takeout JSON/CSV data before running diff.'; this.render(); return; }
        this.takeoutError = ''; this.takeoutArmed = false; this.takeoutResult = null;
        this.runTask((m) => { this.takeoutError = m; }, async () => {
          const r = await this.callbacks.onTakeoutDiff(raw, { toleranceSec: this.takeoutToleranceSec, includeTimezoneOnly: this.takeoutTzOnly });
          this.takeoutReport = r.report; this.takeoutWarnings = r.warnings;
        });
      }, { disabled: this.isBusy, 'data-pro-action': 'takeout-diff' }, 'gptb-btn-primary')),
      this.takeoutError ? banner('danger', undefined, this.takeoutError) : null
    );

    const rep = this.takeoutReport, res = this.takeoutResult;
    const hasFixes = Boolean(rep && (rep.mismatches.length || (this.takeoutBackfillDesc && rep.descriptionBackfillCandidates.length)));
    const apply = (canaryOnly: boolean) => {
      if (!rep) return;
      this.takeoutError = ''; this.takeoutArmed = false; this.takeoutResult = null;
      this.runTask((m) => { this.takeoutError = m; }, async () => {
        this.takeoutResult = await this.callbacks.onTakeoutApply(rep, { canaryOnly, alsoBackfillDescriptions: this.takeoutBackfillDesc });
      });
    };

    const applyCard = card('Diff Results & Cloud Apply', undefined,
      rep ? el('div', { className: 'gptb-tab-panel', 'data-role': 'takeout-diff-summary' },
        grid(3,
          statTile('Mismatches', rep.mismatches.length.toLocaleString()), statTile('Matched', rep.matched.length.toLocaleString()),
          statTile('Ambiguous', rep.ambiguous.length.toLocaleString()), statTile('Unmatched', rep.unmatched.length.toLocaleString()),
          statTile('Desc Backfills', rep.descriptionBackfillCandidates.length.toLocaleString()), statTile('GPS Gaps', rep.gpsGapCount.toLocaleString())
        ),
        this.takeoutWarnings.length ? banner('warn', undefined, this.takeoutWarnings.join(' · ')) : null,
        rep.mismatches.length ? el('div', { className: 'gptb-list', 'data-role': 'takeout-mismatch-rows' }, ...rep.mismatches.slice(0, 15).map((item) =>
          el('div', { className: 'gptb-list-row' },
            el('div', { className: 'gptb-row gptb-truncate' }, el('span', { className: 'gptb-truncate', title: item.entry.fileName }, item.entry.fileName), sub(`${formatDate(item.cloudItem?.timestamp)} → ${formatDate(item.entry.timestampMs)}`)),
            row(badge(item.timezoneOnlyDrift ? 'TZ drift' : item.deltaSec !== undefined ? `${item.deltaSec >= 0 ? '+' : ''}${item.deltaSec}s` : 'Δ', 'warn'), badge(item.matchConfidence))
          )
        )) : null
      ) : sub('Run Analyze & Diff Against Cloud to preview mismatches before applying.'),
      row(
        btn([svgIcon(ICONS.sparkles, 15), 'Test 1 Item (Canary)'], () => apply(true), { disabled: this.isBusy || !hasFixes, 'data-pro-action': 'takeout-canary' }),
        btn([svgIcon(ICONS.play, 15), 'Arm Batch Fix'], () => { this.takeoutArmed = true; this.render(); }, { disabled: this.isBusy || !hasFixes, 'data-pro-action': 'takeout-arm' }, 'gptb-btn-primary')
      ),
      this.takeoutArmed && rep ? this.confirmBox(
        'warn', 'takeout-confirm-banner', 'Confirm Cloud Reconciliation Batch',
        `Apply ${rep.mismatches.length} date fix(es)${this.takeoutBackfillDesc ? ` + ${rep.descriptionBackfillCandidates.length} description backfill(s)` : ''} to Google Photos.`,
        'takeout-cancel', 'takeout-confirm', 'Confirm Batch Fix', 'gptb-btn-danger',
        () => { this.takeoutArmed = false; this.render(); }, () => apply(false)
      ) : null,
      res ? banner(res.datesFailed || res.descriptionsFailed ? 'warn' : 'success', { 'data-role': 'takeout-result' }, el('div', undefined,
        el('strong', undefined, `Takeout Apply${res.canary ? ' (Canary)' : ''}${res.stopped ? ' — Stopped' : ' — Complete'}`),
        sub(`Dates applied: ${res.datesApplied} (failed ${res.datesFailed}, skipped ${res.datesSkipped}) · Descriptions applied: ${res.descriptionsApplied} (failed ${res.descriptionsFailed}) · ${(res.elapsedMs / 1000).toFixed(2)}s`)
      )) : null
    );
    return el('div', { className: 'gptb-tab-panel', 'data-pro-panel': 'takeout' }, inputCard, applyCard);
  }

  private buildDedupMerge(): HTMLElement {
    const strat = selectEl([['fill-missing', 'Fill Missing Descriptions'], ['concat-unique', 'Concatenate Unique Descriptions']], { disabled: this.isBusy, 'data-pro-input': 'merge-strategy' }, this.mergeStrategy);
    strat.addEventListener('change', () => { if (strat.value === 'fill-missing' || strat.value === 'concat-unique') this.mergeStrategy = strat.value; });
    const fav = this.optCb('merge-fav', this.mergePromoteFav, (v) => { this.mergePromoteFav = v; });
    const alb = this.optCb('merge-albums', this.mergeUnionAlbums, (v) => { this.mergeUnionAlbums = v; });
    const dt = this.optCb('merge-date', this.mergeInheritDate, (v) => { this.mergeInheritDate = v; });
    const tr = this.optCb('merge-trash', this.mergeTrashLosers, (v) => { this.mergeTrashLosers = v; });
    this.liveEls = { ...this.liveEls, mergeStrategy: strat, mergeFav: fav, mergeAlbums: alb, mergeDate: dt, mergeTrash: tr };

    const optionsCard = card('Non-Lossy Duplicate Merge (Metadata Union)', undefined,
      sub('Winner upgrades (descriptions, favorites, albums, earliest date) execute first; losers are NEVER trashed if any upgrade fails.'),
      field('Description Merge Strategy', strat),
      grid(2, checkRow(fav, 'Promote Favorite status'), checkRow(alb, 'Union Album memberships'), checkRow(dt, 'Inherit earliest taken date'), checkRow(tr, 'Trash losers after upgrades succeed')),
      row(btn([svgIcon(ICONS.search, 15), 'Scan & Build Merge Plan'], () => {
        this.syncLiveInputs(); this.mergeError = ''; this.mergeArmed = false; this.mergeResult = null;
        this.runTask((m) => { this.mergeError = m; }, async () => {
          this.mergePlan = await this.callbacks.onBuildMergePlan({
            mergeStrategy: this.mergeStrategy, promoteFavorite: this.mergePromoteFav, unionAlbums: this.mergeUnionAlbums,
            inheritEarliestDate: this.mergeInheritDate, trashLosers: this.mergeTrashLosers, includeAlbumMembership: this.mergeUnionAlbums,
          });
        });
      }, { disabled: this.isBusy, 'data-pro-action': 'merge-plan' }, 'gptb-btn-primary')),
      this.mergeError ? banner('danger', undefined, this.mergeError) : null
    );

    const plan = this.mergePlan, res = this.mergeResult, hasClusters = Boolean(plan?.totalClusters);
    const exec = (canaryOnly: boolean) => {
      if (!plan) return;
      this.syncLiveInputs(); this.mergeError = ''; this.mergeArmed = false; this.mergeResult = null;
      this.runTask((m) => { this.mergeError = m; }, async () => { this.mergeResult = await this.callbacks.onExecuteMerge(plan, { canaryOnly, trashLosers: this.mergeTrashLosers }); });
    };

    const planCard = card('Merge Plan & Atomic Execution', undefined,
      plan ? el('div', { className: 'gptb-tab-panel', 'data-role': 'merge-plan-summary' },
        grid(3,
          statTile('Clusters', plan.totalClusters.toLocaleString()), statTile('Losers', plan.totalLosers.toLocaleString()),
          statTile('Reclaimable', formatBytes(plan.reclaimableBytes)), statTile('Desc Upgrades', plan.descriptionsToMerge.toLocaleString()),
          statTile('Favorites', plan.favoritesToPromote.toLocaleString()), statTile('Album Links', plan.albumLinksToAdd.toLocaleString())
        ),
        plan.clusters.length ? el('div', { className: 'gptb-list', 'data-role': 'merge-cluster-previews' }, ...plan.clusters.slice(0, 10).map((c) =>
          el('div', { className: 'gptb-list-row' },
            el('div', { className: 'gptb-row gptb-truncate' },
              badge(`#${c.clusterId}`), el('span', { className: 'gptb-truncate', title: c.winner.fileName ?? c.winner.mediaKey }, c.winner.fileName ?? c.winner.mediaKey),
              sub(`(${c.losers.length} loser${c.losers.length === 1 ? '' : 's'} · ${formatBytes(c.reclaimableBytes)})`)
            ),
            row(c.plannedDescription ? badge('Desc', 'accent') : null, c.promoteFavorite ? badge('★ Fav', 'warn') : null,
              c.missingAlbumKeys.length ? badge(`+${c.missingAlbumKeys.length} alb`, 'success') : null,
              c.inheritedTimestampMs !== undefined ? badge('Date') : null, c.inheritedGeo ? badge('GPS') : null)
          )
        )) : null
      ) : sub('Scan your local index to preview exact duplicate clusters and metadata unions.'),
      row(
        btn([svgIcon(ICONS.sparkles, 15), 'Canary (1 Cluster)'], () => exec(true), { disabled: this.isBusy || !hasClusters, 'data-pro-action': 'merge-canary' }),
        btn([svgIcon(ICONS.play, 15), 'Arm Atomic Merge'], () => { this.syncLiveInputs(); this.mergeArmed = true; this.render(); }, { disabled: this.isBusy || !hasClusters, 'data-pro-action': 'merge-arm' }, 'gptb-btn-primary')
      ),
      this.mergeArmed && plan ? this.confirmBox(
        this.mergeTrashLosers ? 'danger' : 'warn', 'merge-confirm-banner', 'Confirm Atomic Duplicate Merge',
        `Process ${plan.totalClusters} cluster(s) (${plan.totalLosers} loser(s), ${formatBytes(plan.reclaimableBytes)}). ${this.mergeTrashLosers ? 'Losers will move to Trash ONLY after 100% winner metadata upgrades succeed.' : 'Metadata union only (losers will be kept).'}`,
        'merge-cancel', 'merge-confirm', 'Confirm Atomic Merge', this.mergeTrashLosers ? 'gptb-btn-danger' : 'gptb-btn-primary',
        () => { this.mergeArmed = false; this.render(); }, () => exec(false)
      ) : null,
      res ? banner(res.failedClusters > 0 ? 'warn' : 'success', { 'data-role': 'merge-result' }, el('div', undefined,
        el('strong', undefined, `Duplicate Merge${res.canary ? ' (Canary)' : ''}${res.stopped ? ' — Stopped' : ' — Complete'}`),
        sub(`Clusters: ${res.processedClusters}/${res.plannedClusters} · Upgraded: ${res.metadataUpgradedWinners} · Trashed: ${res.trashedLosers} · Spared: ${res.sparedLosers} · Failed: ${res.failedClusters} · ${(res.elapsedMs / 1000).toFixed(2)}s`)
      )) : null
    );
    return el('div', { className: 'gptb-tab-panel', 'data-pro-panel': 'dedup-merge' }, optionsCard, planCard);
  }

  private buildSharedAudit(): HTMLElement {
    const rep = this.sharedAudit;
    const hogBytes = rep ? rep.invisibleHogItems.reduce((s, it) => s + getEffectiveItemBytes(it), 0) : 0;
    const sorted = rep ? [...rep.albums].sort((a, b) => b.consumingBytes - a.consumingBytes) : [];
    return el('div', { className: 'gptb-tab-panel', 'data-pro-panel': 'shared-audit' }, card('Partner & Shared-Library Quota Audit', undefined,
      sub('Uncover shared-album, non-owned saved, and partner-shared items silently consuming your Google storage quota.'),
      row(
        btn([svgIcon(ICONS.search, 15), 'Run Shared-Library Quota Audit'], () => {
          this.sharedAuditError = '';
          this.runTask((m) => { this.sharedAuditError = m; }, async () => { this.sharedAudit = await this.callbacks.onRunSharedAudit(); });
        }, { disabled: this.isBusy, 'data-pro-action': 'shared-audit-run' }, 'gptb-btn-primary'),
        btn([svgIcon(ICONS.filter, 15), 'Inspect Hogs in Filter & Preview'], () => { if (rep) this.callbacks.onInspectSharedHogs(rep); }, { disabled: this.isBusy || !rep?.invisibleHogItems.length, 'data-pro-action': 'shared-audit-inspect' }),
        btn([svgIcon(ICONS.download, 15), 'Export Audit CSV'], () => { if (rep) this.callbacks.onExportSharedAuditCsv(rep); }, { disabled: this.isBusy || !rep, 'data-pro-action': 'shared-audit-csv' })
      ),
      this.sharedAuditError ? banner('danger', undefined, this.sharedAuditError) : null,
      rep ? el('div', { className: 'gptb-tab-panel', 'data-role': 'shared-audit-summary' },
        grid(3,
          statTile('Invisible Hog Quota', formatBytes(hogBytes), `${rep.invisibleHogItems.length.toLocaleString()} item(s)`),
          statTile('% of Quota in Shared', `${rep.percentOfQuotaInShared.toFixed(1)}%`),
          statTile('Non-Owned', rep.nonOwnedConsumingCount.toLocaleString(), formatBytes(rep.nonOwnedConsumingBytes)),
          statTile('In Shared Albums', rep.sharedAlbumConsumingCount.toLocaleString(), formatBytes(rep.sharedAlbumConsumingBytes)),
          statTile('Est. Saver Reclaim', formatBytes(rep.estimatedStorageSaverReclaimBytes))
        ),
        sorted.length ? el('div', { className: 'gptb-list', 'data-role': 'shared-audit-albums' }, ...sorted.map((r) =>
          el('div', { className: 'gptb-list-row', 'data-shared-album': r.albumKey },
            el('div', { className: 'gptb-row gptb-truncate' }, el('span', { className: 'gptb-truncate', title: r.title }, r.title), r.isShared ? badge('Shared', 'accent') : null, sub(`${r.consumingCount}/${r.totalItems} consuming${r.nonOwnedConsumingCount ? ` · ${r.nonOwnedConsumingCount} non-owned` : ''}`)),
            el('strong', { className: 'gptb-badge gptb-badge-warn' }, formatBytes(r.consumingBytes))
          )
        )) : sub('No shared albums consuming quota were detected.')
      ) : null
    ));
  }

  private buildMultiAccount(): HTMLElement {
    const fileIn = el('input', { type: 'file', accept: '.json,application/json', className: 'gptb-input', disabled: this.isBusy, 'data-pro-input': 'multi-snapshot-file', 'aria-label': 'Upload secondary account snapshot JSON' });
    fileIn.addEventListener('change', () => { const f = fileIn.files?.[0]; if (f) void f.text().then((t) => { this.multiText = t; this.multiError = ''; this.multiReport = null; this.render(); }).catch((e) => { this.multiError = errorMessage(e); this.render(); }); });
    const ta = el('textarea', { className: 'gptb-input gptb-pro-textarea', rows: 4, placeholder: 'Paste AccountSnapshot JSON (gptb-account-snapshot/1.0) or Immich manifest JSON…', 'data-pro-input': 'multi-snapshot-text' });
    ta.value = this.multiText; ta.addEventListener('input', () => { this.multiText = ta.value; });
    this.liveEls = { ...this.liveEls, multiText: ta };

    const rep = this.multiReport;
    const inputCard = card(null, undefined,
      hdr(el('h3', { className: 'gptb-card-title' }, 'Multi-Account Library Diff'), row(
        btn([svgIcon(ICONS.download, 14), 'Export Account Snapshot'], () => {
          this.multiError = '';
          this.runTask((m) => { this.multiError = m; }, async () => { await this.callbacks.onExportAccountSnapshot?.(); });
        }, { disabled: this.isBusy, 'data-pro-action': 'multi-export-snapshot' }, 'gptb-btn-sm'),
        this.callbacks.onLoadSampleSecondarySnapshot ? btn([svgIcon(ICONS.sparkles, 14), 'Load Demo 2nd Account'], () => {
          this.multiText = this.callbacks.onLoadSampleSecondarySnapshot?.() ?? '';
          this.multiError = ''; this.multiReport = null; this.render();
        }, { disabled: this.isBusy, 'data-pro-action': 'multi-load-demo' }, 'gptb-btn-sm') : null
      )),
      sub('Compare your active Google Photos library against a snapshot from another account to uncover cross-account duplicates and metadata gaps.'),
      field('Upload Secondary Snapshot (.json)', fileIn),
      field('Secondary Account Snapshot Payload', ta),
      row(
        btn([svgIcon(ICONS.search, 15), 'Compare Accounts'], () => {
          this.syncLiveInputs();
          if (!this.multiText.trim()) { this.multiError = 'Load or paste a secondary account snapshot first.'; this.render(); return; }
          this.multiError = '';
          this.runTask((m) => { this.multiError = m; }, async () => { this.multiReport = await this.callbacks.onRunMultiAccountDiff?.(this.multiText) ?? null; });
        }, { disabled: this.isBusy, 'data-pro-action': 'multi-diff-run' }, 'gptb-btn-primary'),
        btn([svgIcon(ICONS.filter, 15), 'Stage Redundant Copies in Preview'], () => { if (rep) this.callbacks.onInspectMultiAccountDups?.(rep); }, { disabled: this.isBusy || !rep?.inBoth.length, 'data-pro-action': 'multi-stage-dups' }),
        btn([svgIcon(ICONS.download, 15), 'Export Diff CSV'], () => { if (rep) this.callbacks.onExportMultiAccountCsv?.(rep); }, { disabled: this.isBusy || !rep, 'data-pro-action': 'multi-export-csv' })
      ),
      this.multiError ? banner('danger', undefined, this.multiError) : null
    );

    const outCard = card('Cross-Account Overlap & Metadata Gaps', undefined,
      rep ? el('div', { className: 'gptb-tab-panel', 'data-role': 'multi-account-summary' },
        grid(3,
          statTile('In Both Accounts', rep.inBoth.length.toLocaleString(), `${rep.primaryAccount} vs ${rep.secondaryAccount}`),
          statTile('Duplicate Waste', formatBytes(rep.duplicateWasteBytes)),
          statTile('Only in Primary', rep.onlyInPrimary.length.toLocaleString()),
          statTile('Only in Secondary', rep.onlyInSecondary.length.toLocaleString()),
          statTile('Better in 2nd', rep.betterInSecondaryCount.toLocaleString()),
          statTile('Metadata Gaps', rep.metadataGapCount.toLocaleString(), `${rep.elapsedMs.toFixed(0)} ms`)
        ),
        rep.inBoth.length ? el('div', { className: 'gptb-list', 'data-role': 'multi-overlap-rows' }, ...rep.inBoth.slice(0, 12).map((m) =>
          el('div', { className: 'gptb-list-row' },
            el('div', { className: 'gptb-row gptb-truncate' },
              el('span', { className: 'gptb-truncate', title: m.primary.fileName ?? m.primary.mediaKey }, m.primary.fileName ?? m.primary.mediaKey),
              badge(m.matchConfidence), badge(`best:${m.betterCopy}`, m.betterCopy === 'secondary' ? 'warn' : 'accent'),
              ...m.metadataGaps.map((g) => badge(g, 'danger'))
            ),
            el('strong', { className: 'gptb-badge gptb-badge-warn' }, formatBytes(m.reclaimableDuplicateBytes))
          )
        )) : sub('No overlapping items detected between the two accounts.')
      ) : sub('Run Compare Accounts to inspect cross-account overlap, quality winners, and caption/GPS gaps.')
    );
    return el('div', { className: 'gptb-tab-panel', 'data-pro-panel': 'multi-account' }, inputCard, outCard);
  }

  private buildBurstTriage(): HTMLElement {
    const winIn = el('input', { type: 'number', min: 1, max: 60, className: 'gptb-input', value: this.burstWindowSec, disabled: this.isBusy, 'data-pro-input': 'burst-window' });
    const minIn = el('input', { type: 'number', min: 2, max: 20, className: 'gptb-input', value: this.burstMinSize, disabled: this.isBusy, 'data-pro-input': 'burst-min-size' });
    const favCb = this.optCb('burst-protect-fav', this.burstProtectFav, (v) => { this.burstProtectFav = v; });
    this.liveEls = { ...this.liveEls, burstWin: winIn, burstMin: minIn, burstFav: favCb };

    const rep = this.burstReport;
    const ctrlCard = card('Burst Shot & Storage ROI Triage', undefined,
      sub('Detects rapid-fire photo bursts (keeping highest-quality shots) and ranks 6 Storage ROI cleanup buckets by MB-per-item impact.'),
      grid(2, field('Burst Window (sec, 1–60)', winIn), field('Min Shots per Burst (2–20)', minIn)),
      checkRow(favCb, 'Protect Favorited shots from burst discard candidates'),
      row(
        btn([svgIcon(ICONS.search, 15), 'Run Burst & ROI Triage'], () => {
          this.syncLiveInputs(); this.burstError = '';
          this.runTask((m) => { this.burstError = m; }, async () => {
            this.burstReport = await this.callbacks.onRunBurstTriage?.({ burstWindowSec: this.burstWindowSec, minBurstSize: this.burstMinSize, excludeFavoritesFromDiscard: this.burstProtectFav }) ?? null;
          });
        }, { disabled: this.isBusy, 'data-pro-action': 'burst-run' }, 'gptb-btn-primary'),
        btn([svgIcon(ICONS.filter, 15), 'Load Burst Discards in Preview'], () => { if (rep) this.callbacks.onInspectBurstDiscards?.(rep); }, { disabled: this.isBusy || !rep?.totalBurstDiscardCount, 'data-pro-action': 'burst-stage-discards' }),
        btn([svgIcon(ICONS.download, 15), 'Export ROI CSV'], () => { if (rep) this.callbacks.onExportBurstCsv?.(rep); }, { disabled: this.isBusy || !rep, 'data-pro-action': 'burst-export-csv' })
      ),
      this.burstError ? banner('danger', undefined, this.burstError) : null
    );

    const outCard = card('ROI Buckets & Burst Groups', undefined,
      rep ? el('div', { className: 'gptb-tab-panel', 'data-role': 'burst-triage-summary' },
        grid(2,
          statTile('Burst Groups', rep.burstGroups.length.toLocaleString(), `${rep.totalBurstDiscardCount.toLocaleString()} discardable`),
          statTile('Burst Reclaimable', formatBytes(rep.totalBurstReclaimBytes)),
          statTile('Top-100 Pareto Share', `${rep.paretoTop100Percent}%`, formatBytes(rep.paretoTop100Bytes)),
          statTile('Library Consuming', formatBytes(rep.totalConsumingBytes), `${rep.elapsedMs.toFixed(0)} ms`)
        ),
        el('div', { className: 'gptb-list', 'data-role': 'roi-buckets' }, ...rep.roiBuckets.map((b) =>
          el('div', { className: 'gptb-list-row', 'data-roi-bucket': b.id },
            el('div', { className: 'gptb-row gptb-truncate' },
              el('strong', undefined, b.label),
              badge(`${b.itemCount.toLocaleString()} items`),
              sub(`${formatBytes(b.reclaimableBytes)} (${formatBytes(b.bytesPerItem)}/item)`)
            ),
            btn('Inspect', () => this.callbacks.onInspectRoiBucket?.(b), { disabled: this.isBusy || b.itemCount === 0, 'data-roi-inspect': b.id }, 'gptb-btn-sm')
          )
        )),
        rep.burstGroups.length ? el('div', { className: 'gptb-list', 'data-role': 'burst-groups' }, ...rep.burstGroups.slice(0, 10).map((g) =>
          el('div', { className: 'gptb-list-row' },
            el('div', { className: 'gptb-row gptb-truncate' },
              badge(`#${g.groupId}`), el('span', { className: 'gptb-truncate' }, g.keeper.fileName ?? g.keeper.mediaKey),
              sub(`+${g.discardCandidates.length} extra(s) · ${g.spanSec}s`)
            ),
            el('strong', { className: 'gptb-badge gptb-badge-warn' }, formatBytes(g.reclaimableBytes))
          )
        )) : null
      ) : sub('Run Burst & ROI Triage to inspect ranked cleanup opportunities across your library.')
    );
    return el('div', { className: 'gptb-tab-panel', 'data-pro-panel': 'burst-triage' }, ctrlCard, outCard);
  }

  private buildPlaybooks(): HTMLElement {
    const active = this.playbooks.find((p) => p.id === this.selectedPlaybookId) ?? this.playbooks[0];
    const sel = selectEl(this.playbooks.map((p) => [p.id, p.name]), { disabled: this.isBusy, 'data-pro-input': 'playbook-select' }, active.id);
    sel.addEventListener('change', () => { this.selectedPlaybookId = sel.value; this.playbookSim = null; this.playbookArmed = false; this.playbookResult = null; this.playbookError = ''; this.render(); });

    const jsonTa = this.showPlaybookJson
      ? el('textarea', { className: 'gptb-input gptb-pro-textarea', rows: 5, placeholder: 'Paste gptb-playbook/1.0 JSON…', 'data-pro-input': 'playbook-json' })
      : null;
    if (jsonTa) {
      if (!this.playbookJsonText) this.playbookJsonText = serializePlaybook(active);
      jsonTa.value = this.playbookJsonText;
      jsonTa.addEventListener('input', () => { this.playbookJsonText = jsonTa.value; });
      this.liveEls = { ...this.liveEls, playbookJson: jsonTa };
    }

    const runPlay = (canaryOnly: boolean) => {
      this.playbookError = ''; this.playbookArmed = false; this.playbookResult = null;
      this.runTask((m) => { this.playbookError = m; }, async () => {
        this.playbookResult = await this.callbacks.onExecutePlaybook?.(active, { canaryOnly }) ?? null;
      });
    };

    const sim = this.playbookSim, res = this.playbookResult;
    const hasEnabled = active.steps.some((s) => s.enabled);

    const cfgCard = card(null, undefined,
      hdr(el('h3', { className: 'gptb-card-title' }, 'Automation Playbooks'), row(
        btn(this.showPlaybookJson ? 'Hide JSON' : 'Import / Export JSON', () => {
          this.showPlaybookJson = !this.showPlaybookJson;
          if (this.showPlaybookJson) this.playbookJsonText = serializePlaybook(active);
          this.render();
        }, { disabled: this.isBusy, 'data-pro-action': 'playbook-toggle-json' }, 'gptb-btn-sm'),
        btn([svgIcon(ICONS.download, 14), 'Export JSON'], () => this.callbacks.onExportPlaybook?.(active), { disabled: this.isBusy, 'data-pro-action': 'playbook-export' }, 'gptb-btn-sm')
      )),
      field('Select Playbook', sel),
      sub(active.description),
      jsonTa ? el('div', { className: 'gptb-tab-panel' }, jsonTa, row(btn('Import & Save Playbook', () => {
        this.syncLiveInputs(); this.playbookError = '';
        this.runTask((m) => { this.playbookError = m; }, async () => {
          const parsed = parsePlaybookJson(this.playbookJsonText);
          const updated = await this.callbacks.onSavePlaybook?.(parsed);
          if (updated?.length) this.playbooks = updated;
          else { this.playbooks = [...this.playbooks.filter((p) => p.id !== parsed.id), parsed]; }
          this.selectedPlaybookId = parsed.id; this.showPlaybookJson = false;
        });
      }, { disabled: this.isBusy, 'data-pro-action': 'playbook-import' }, 'gptb-btn-sm gptb-btn-primary'))) : null,
      el('div', { className: 'gptb-list', 'data-role': 'playbook-steps' }, ...active.steps.map((s) =>
        el('div', { className: 'gptb-list-row' },
          checkRow(this.optCb(`pb-step-${s.id}`, s.enabled, (v) => { s.enabled = v; this.playbookSim = null; this.render(); }), s.label),
          row(badge(s.actionId, s.actionId === 'toTrash' || s.actionId === 'lock' ? 'danger' : 'accent'), s.newTargetAlbumName ? badge(s.newTargetAlbumName) : null)
        )
      )),
      row(
        btn([svgIcon(ICONS.search, 15), 'Simulate Dry-Run'], () => {
          this.playbookError = ''; this.playbookArmed = false;
          this.runTask((m) => { this.playbookError = m; }, async () => { this.playbookSim = await this.callbacks.onSimulatePlaybook?.(active) ?? null; });
        }, { disabled: this.isBusy || !hasEnabled, 'data-pro-action': 'playbook-simulate' }, 'gptb-btn-primary'),
        btn([svgIcon(ICONS.sparkles, 15), 'Canary (1/step)'], () => runPlay(true), { disabled: this.isBusy || !hasEnabled, 'data-pro-action': 'playbook-canary' }),
        btn([svgIcon(ICONS.play, 15), 'Arm Playbook'], () => { this.playbookArmed = true; this.render(); }, { disabled: this.isBusy || !hasEnabled, 'data-pro-action': 'playbook-arm' })
      ),
      this.playbookError ? banner('danger', undefined, this.playbookError) : null
    );

    const outCard = card('Simulation & Execution Summary', undefined,
      sim ? el('div', { className: 'gptb-tab-panel', 'data-role': 'playbook-sim-summary' },
        grid(2,
          statTile('Total Matched', sim.totalMatchedAcrossSteps.toLocaleString()),
          statTile('Unique Items', sim.uniqueAffectedItems.toLocaleString()),
          statTile('Affected Bytes', formatBytes(sim.totalAffectedBytes)),
          statTile('Simulation Time', `${sim.elapsedMs.toFixed(1)} ms`, `${sim.destructiveSteps} destructive step(s)`)
        ),
        el('div', { className: 'gptb-list' }, ...sim.steps.map((st) =>
          el('div', { className: 'gptb-list-row' },
            el('div', { className: 'gptb-row gptb-truncate' }, el('span', undefined, st.label), badge(st.actionId), sub(st.filterDescription)),
            el('strong', { className: 'gptb-badge gptb-badge-accent' }, `${st.matchedCount.toLocaleString()} · ${formatBytes(st.affectedBytes)}`)
          )
        ))
      ) : sub('Run Simulate Dry-Run to evaluate all enabled playbook steps across your local columnar index.'),
      this.playbookArmed ? this.confirmBox(
        sim && sim.destructiveSteps > 0 ? 'danger' : 'warn', 'playbook-confirm-banner', `Confirm Playbook: ${active.name}`,
        `Execute ${active.steps.filter((s) => s.enabled).length} enabled step(s)${sim ? ` (${sim.uniqueAffectedItems.toLocaleString()} unique items)` : ''}.`,
        'playbook-cancel', 'playbook-confirm', 'Confirm Run Playbook', sim && sim.destructiveSteps > 0 ? 'gptb-btn-danger' : 'gptb-btn-primary',
        () => { this.playbookArmed = false; this.render(); }, () => runPlay(false)
      ) : null,
      res ? banner(res.totalFailed > 0 || res.stopped ? 'warn' : 'success', { 'data-role': 'playbook-result' }, el('div', undefined,
        el('strong', undefined, `Playbook ${res.playbookName}${res.canary ? ' (Canary)' : ''}${res.stopped ? ' — Stopped' : ' — Complete'}`),
        sub(`Steps: ${res.stepsExecuted} · Applied: ${res.totalApplied} · Failed: ${res.totalFailed} · ${(res.elapsedMs / 1000).toFixed(2)}s`)
      )) : null
    );
    return el('div', { className: 'gptb-tab-panel', 'data-pro-panel': 'playbooks' }, cfgCard, outCard);
  }
}
