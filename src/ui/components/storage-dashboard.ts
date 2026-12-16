import type { IndexStats, QuotaForecastReport, SmartRecipe, StorageAnalysis } from '../../types';
import {
  badge, btn, card, clearChildren, el, formatBytes, formatDate, formatDuration, grid, hdr,
  ICONS, row, statTile, sub, svgEl, svgIcon, type BadgeVariant, type ElChild,
} from '../dom-helpers';

const indexMetric = (label: string, value: number | null, subText?: string, statAttr?: string) =>
  statTile(label, value !== null ? value.toLocaleString() : null, subText, statAttr
    ? value !== null ? { valAttr: ['data-index-stat', statAttr] } : { subAttr: ['data-index-stat', statAttr] } : undefined);

export interface StorageDashboardCallbacks {
  onDeltaSync?: () => void | Promise<void>;
  onFullSync?: () => void | Promise<void>;
  onClearIndex?: () => void | Promise<void>;
  onRefreshAnalysis?: () => void | Promise<void>;
  onSelectRecipe?: (recipe: SmartRecipe) => void;
}

/** Storage overview, quota forecast + SVG burn chart, health score, local index, Smart Recipes, and Top 10 Largest. */
export class StorageDashboard {
  public readonly element = el('div', { className: 'gptb-tab-panel', 'data-component': 'storage-dashboard' });
  private readonly recipes: SmartRecipe[];
  private analysis: StorageAnalysis | null = null;
  private stats: IndexStats | null = null;
  private forecast: QuotaForecastReport | null = null;
  private busy = false;

  constructor(recipes: SmartRecipe[] = [], private readonly callbacks: StorageDashboardCallbacks = {}) {
    this.recipes = [...recipes];
    this.render();
  }

  public update(analysis: StorageAnalysis | null, stats: IndexStats | null, forecast?: QuotaForecastReport | null): void {
    this.analysis = analysis; this.stats = stats; this.forecast = forecast ?? null; this.render();
  }

  public setBusy(busy: boolean): void { this.busy = busy; this.render(); }

  private dashBtn(action: string, variant: string, fn: (() => void | Promise<void>) | undefined, ...ch: ElChild[]) {
    return btn(ch, () => { void fn?.(); }, { disabled: this.busy, 'data-dash-action': action }, variant ? `gptb-btn-sm ${variant}` : 'gptb-btn-sm');
  }

  private render(): void {
    clearChildren(this.element);
    this.element.append(
      this.buildQuotaCard(),
      ...(this.forecast ? [this.buildForecastCard(this.forecast)] : []),
      this.buildIndexCard(),
      this.buildBreakdownCard(),
      this.buildRecipesCard(),
      this.buildTopLargestCard()
    );
  }

  private buildQuotaCard(): HTMLElement {
    const q = this.analysis?.quota;
    let body: HTMLElement = sub('Quota details will appear after syncing or refreshing storage analysis.');
    if (q?.totalAvailable && q.totalAvailable > 0) {
      const used = q.totalUsed ?? q.usedByGPhotos ?? 0;
      const pct = Math.min(100, Math.max(0, (used / q.totalAvailable) * 100));
      const fill = el('div', { className: 'gptb-progress-fill' });
      fill.style.width = `${pct.toFixed(1)}%`;
      if (pct >= 85) fill.style.background = 'var(--gptb-danger)';
      else if (pct >= 65) fill.style.background = 'var(--gptb-warn)';
      body = el('div', { className: 'gptb-progress-wrap' },
        el('div', { className: 'gptb-progress-meta' },
          el('span', undefined, `${formatBytes(used)} of ${formatBytes(q.totalAvailable)} used (${pct.toFixed(1)}%)`),
          q.usedByGPhotos !== undefined ? el('span', undefined, `Google Photos: ${formatBytes(q.usedByGPhotos)}`) : null
        ),
        el('div', { className: 'gptb-progress-track' }, fill)
      );
    }
    return card(null, { 'data-role': 'quota-card' },
      hdr(el('h3', { className: 'gptb-card-title' }, 'Storage Quota'), this.dashBtn('refresh', '', this.callbacks.onRefreshAnalysis, svgIcon(ICONS.refresh, 15), 'Refresh')),
      body
    );
  }

  private buildForecastCard(f: QuotaForecastReport): HTMLElement {
    const trendVar: BadgeVariant = f.trendDirection === 'accelerating' ? 'danger' : f.trendDirection === 'decelerating' ? 'success' : f.trendDirection === 'steady' ? 'accent' : '';
    const g = f.healthScore.grade;
    const gradeVar: BadgeVariant = g === 'A' || g === 'B' ? 'success' : g === 'C' ? 'warn' : 'danger';
    const fillSub = f.status === 'full' ? 'Quota Full' : f.daysUntilFull !== null && Number.isFinite(f.daysUntilFull) ? `${f.daysUntilFull} days` : 'Healthy';

    const healthMetric = el('div', { className: 'gptb-metric' },
      el('span', { className: 'gptb-metric-label' }, 'Library Health Score'),
      el('span', { className: 'gptb-metric-value', 'data-role': 'health-score' }, `${f.healthScore.totalScore}/100 · Grade ${g}`),
      row(badge(`Grade ${g}`, gradeVar), el('span', { className: 'gptb-metric-sub' }, `${f.usedPercent.toFixed(1)}% quota used`))
    );

    return card(null, { 'data-role': 'forecast-card' },
      hdr(el('h3', { className: 'gptb-card-title' }, 'Quota Forecast & Library Health'), badge(f.trendDirection, trendVar, { 'data-role': 'forecast-trend' })),
      grid(3,
        statTile('Monthly Burn Rate', `${formatBytes(f.monthlyBurnBytes)}/mo`, undefined, { role: 'forecast-burn' }),
        statTile('Projected Fill Date', f.projectedFillDate ?? 'No Fill Date', fillSub, { role: 'forecast-fill-date' }),
        healthMetric
      ),
      this.buildForecastChart(f),
      el('div', { className: 'gptb-health-list', 'data-role': 'health-dimensions' }, ...f.healthScore.dimensions.map((d) => {
        const fill = el('div', { className: 'gptb-health-bar-fill', 'data-status': d.status });
        fill.style.width = `${Math.min(100, Math.max(0, (d.score / Math.max(1, d.maxScore)) * 100)).toFixed(1)}%`;
        return el('div', { className: 'gptb-health-row', 'data-health-dim': d.id, title: d.detail },
          el('span', { className: 'gptb-health-label' }, d.label),
          el('div', { className: 'gptb-health-bar' }, fill),
          el('span', { className: 'gptb-health-val' }, `${d.score}/${d.maxScore}`)
        );
      }))
    );
  }

  private buildForecastChart(f: QuotaForecastReport): HTMLElement {
    const series = f.monthlySeries.slice(-12), W = 600, H = 94, padX = 10, padTop = 8, plotW = W - 20, plotH = H - 26;
    const svg = svgEl('svg', { class: 'gptb-chart-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '12-Month Storage Burn Rate Bar Chart', 'data-role': 'forecast-chart' },
      svgEl('line', { class: 'gptb-chart-axis', x1: padX, y1: padTop + plotH, x2: W - padX, y2: padTop + plotH })
    );
    const maxB = series.reduce((m, pt) => (pt.bytes > m ? pt.bytes : m), 0);
    if (!series.length) {
      svg.appendChild(svgEl('text', { class: 'gptb-chart-label', x: W / 2, y: padTop + plotH / 2, 'text-anchor': 'middle' }, 'No monthly burn history yet'));
    } else {
      const slotW = plotW / series.length, barW = Math.max(8, Math.min(34, slotW * 0.64)), scale = Math.max(1, maxB);
      series.forEach((pt, idx) => {
        const h = pt.bytes > 0 ? Math.max(3, (pt.bytes / scale) * plotH) : 1, x = padX + idx * slotW + (slotW - barW) / 2;
        svg.append(
          svgEl('rect', { class: 'gptb-chart-bar', x: x.toFixed(1), y: (padTop + plotH - h).toFixed(1), width: barW.toFixed(1), height: h.toFixed(1), rx: 3, 'data-month': pt.month },
            svgEl('title', undefined, `${pt.month}: ${formatBytes(pt.bytes)} (${pt.itemCount} items · Video ${formatBytes(pt.videoBytes)} / Photo ${formatBytes(pt.photoBytes)})`)
          ),
          svgEl('text', { class: 'gptb-chart-label', x: (x + barW / 2).toFixed(1), y: H - 4, 'text-anchor': 'middle' }, pt.month.length >= 7 ? pt.month.slice(2, 7) : pt.month)
        );
      });
    }
    return el('div', { className: 'gptb-chart-wrap' },
      el('div', { className: 'gptb-progress-meta' }, el('span', undefined, '12-Month Storage Burn Rate'), el('span', undefined, maxB > 0 ? `Peak: ${formatBytes(maxB)}/mo` : '0 B recorded')),
      svg
    );
  }

  private buildIndexCard(): HTMLElement {
    const s = this.stats, isIdb = s?.storageBackend === 'indexeddb', last = s?.lastDeltaSyncAt ?? s?.lastFullSyncAt;
    return card(null, { 'data-role': 'index-status-card' },
      hdr(
        row(el('h3', { className: 'gptb-card-title' }, 'Local Index'), badge(isIdb ? 'IndexedDB' : 'Memory', isIdb ? 'success' : 'warn', { 'data-role': 'storage-backend' })),
        row(
          this.dashBtn('delta-sync', 'gptb-btn-primary', this.callbacks.onDeltaSync, 'Delta Sync'),
          this.dashBtn('full-sync', '', this.callbacks.onFullSync, 'Full Sync'),
          this.dashBtn('clear-index', 'gptb-btn-ghost', this.callbacks.onClearIndex, 'Clear Index')
        )
      ),
      grid(4,
        indexMetric('Indexed Items', s?.mediaCount ?? 0, undefined, 'media-count'),
        indexMetric('Enriched Metadata', s?.enrichedCount ?? 0, undefined, 'enriched-count'),
        indexMetric('Hash Cache', s?.hashCount ?? 0, undefined, 'hash-count'),
        indexMetric('Last Sync', null, last ? formatDate(last) : 'Never synced', 'last-sync')
      )
    );
  }

  private buildBreakdownCard(): HTMLElement {
    const a = this.analysis;
    return card('Library Breakdown', { 'data-role': 'breakdown-card' }, grid(4,
      indexMetric('Total Library', a?.totalItems ?? 0, formatBytes(a?.totalSizeBytes)),
      indexMetric('Consuming Quota', a?.consumingCount ?? 0, formatBytes(a?.consumingBytes)),
      indexMetric('Free (No Quota)', a?.nonConsumingCount ?? 0, formatBytes(a?.nonConsumingBytes)),
      indexMetric('Videos', a?.videoCount ?? 0, formatBytes(a?.videoBytes)),
      indexMetric('Photos', a?.imageCount ?? 0, formatBytes(a?.imageBytes)),
      indexMetric('Live Photos', a?.livePhotoCount ?? 0),
      indexMetric('Favorites', a?.favoriteCount ?? 0),
      indexMetric('Archived', a?.archivedCount ?? 0)
    ));
  }

  private buildRecipesCard(): HTMLElement {
    const recMap = new Map((this.forecast?.recommendations ?? []).map((r) => [r.recipeId, r]));
    const cards = this.recipes.map((r) => {
      const rec = recMap.get(r.id);
      const impact = rec && rec.reclaimableBytes > 0
        ? badge(rec.extraRunwayMonths != null ? `${formatBytes(rec.reclaimableBytes)} · +${rec.extraRunwayMonths} mo` : formatBytes(rec.reclaimableBytes), rec.priority === 'high' ? 'warn' : 'success', { 'data-recipe-impact': r.id })
        : null;
      const b = el('button', { type: 'button', className: 'gptb-recipe-card', 'data-recipe-id': r.id },
        row(svgIcon(ICONS.sparkles, 15), el('span', { className: 'gptb-recipe-title' }, r.title)),
        el('span', { className: 'gptb-recipe-desc' }, r.description),
        row(badge(r.source, 'accent'), badge(r.suggestedAction), impact)
      );
      b.addEventListener('click', () => this.callbacks.onSelectRecipe?.(r));
      return b;
    });
    return card('One-Click Smart Recipes', { 'data-role': 'recipes-card' },
      sub('Load curated cleanup and deduplication presets straight into Filter & Preview.'),
      el('div', { className: 'gptb-grid-2', 'data-role': 'recipes-grid' }, ...cards)
    );
  }

  private buildTopLargestCard(): HTMLElement {
    const items = (this.analysis?.topLargest ?? []).slice(0, 10);
    return card('Top 10 Largest Media', { 'data-role': 'top-largest-card' },
      el('div', { className: 'gptb-list', 'data-role': 'top-largest-list' }, ...(items.length ? items.map((it, idx) => {
        const meta = [it.timestamp ? formatDate(it.timestamp) : '', it.duration ? formatDuration(it.duration) : '', it.resWidth && it.resHeight ? `${it.resWidth}×${it.resHeight}` : ''].filter(Boolean);
        const name = it.fileName ?? it.mediaKey;
        return el('div', { className: 'gptb-list-row', 'data-largest-rank': String(idx + 1) },
          el('div', { className: 'gptb-row gptb-truncate' }, badge(`#${idx + 1}`), el('span', { className: 'gptb-truncate', title: name }, name), meta.length ? sub(meta.join(' · ')) : null),
          el('strong', { className: 'gptb-badge gptb-badge-accent' }, formatBytes(it.size ?? it.spaceTaken))
        );
      }) : [sub('Run Sync + Metadata Enrichment to rank your 10 largest files.')]))
    );
  }
}
