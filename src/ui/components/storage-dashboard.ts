import type { IndexStats, SmartRecipe, StorageAnalysis } from '../../types';
import { clearChildren, el, formatBytes, formatDate, formatDuration, ICONS, svgIcon } from '../dom-helpers';

export interface StorageDashboardCallbacks {
  onDeltaSync?: () => void | Promise<void>;
  onFullSync?: () => void | Promise<void>;
  onClearIndex?: () => void | Promise<void>;
  onRefreshAnalysis?: () => void | Promise<void>;
  onSelectRecipe?: (recipe: SmartRecipe) => void;
}

/**
 * Storage overview, local index health & sync controls, breakdown metrics,
 * one-click Smart Recipes, and Top 10 Largest media items.
 */
export class StorageDashboard {
  public readonly element: HTMLElement;

  private recipes: SmartRecipe[];
  private analysis: StorageAnalysis | null = null;
  private stats: IndexStats | null = null;
  private busy = false;
  private readonly callbacks: StorageDashboardCallbacks;

  constructor(recipes: SmartRecipe[] = [], callbacks: StorageDashboardCallbacks = {}) {
    this.recipes = [...recipes];
    this.callbacks = callbacks;
    this.element = el('div', { className: 'gptb-tab-panel', 'data-component': 'storage-dashboard' });
    this.render();
  }

  public update(analysis: StorageAnalysis | null, stats: IndexStats | null): void {
    this.analysis = analysis;
    this.stats = stats;
    this.render();
  }

  public setRecipes(recipes: SmartRecipe[]): void {
    this.recipes = [...recipes];
    this.render();
  }

  public setBusy(busy: boolean): void {
    this.busy = busy;
    this.render();
  }

  private render(): void {
    clearChildren(this.element);

    this.element.appendChild(this.buildQuotaCard());
    this.element.appendChild(this.buildIndexCard());
    this.element.appendChild(this.buildBreakdownCard());
    this.element.appendChild(this.buildRecipesCard());
    this.element.appendChild(this.buildTopLargestCard());
  }

  private buildQuotaCard(): HTMLElement {
    const quota = this.analysis?.quota;
    const refreshBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-sm',
        disabled: this.busy,
        'data-dash-action': 'refresh',
      },
      svgIcon(ICONS.refresh, 15),
      'Refresh'
    );
    refreshBtn.addEventListener('click', () => {
      void this.callbacks.onRefreshAnalysis?.();
    });

    const card = el(
      'div',
      { className: 'gptb-card', 'data-role': 'quota-card' },
      el(
        'div',
        { className: 'gptb-card-header' },
        el('h3', { className: 'gptb-card-title' }, 'Storage Quota'),
        refreshBtn
      )
    );

    if (quota && quota.totalAvailable && quota.totalAvailable > 0) {
      const used = quota.totalUsed ?? quota.usedByGPhotos ?? 0;
      const pct = Math.min(100, Math.max(0, (used / quota.totalAvailable) * 100));
      const fill = el('div', { className: 'gptb-progress-fill' });
      fill.style.width = `${pct.toFixed(1)}%`;
      if (pct >= 85) {
        fill.style.background = 'var(--gptb-danger)';
      } else if (pct >= 65) {
        fill.style.background = 'var(--gptb-warn)';
      }

      card.appendChild(
        el(
          'div',
          { className: 'gptb-progress-wrap' },
          el(
            'div',
            { className: 'gptb-progress-meta' },
            el('span', undefined, `${formatBytes(used)} of ${formatBytes(quota.totalAvailable)} used (${pct.toFixed(1)}%)`),
            quota.usedByGPhotos !== undefined
              ? el('span', undefined, `Google Photos: ${formatBytes(quota.usedByGPhotos)}`)
              : null
          ),
          el('div', { className: 'gptb-progress-track' }, fill)
        )
      );
    } else {
      card.appendChild(
        el(
          'p',
          { className: 'gptb-card-sub' },
          'Quota details will appear after syncing or refreshing storage analysis.'
        )
      );
    }

    return card;
  }

  private buildIndexCard(): HTMLElement {
    const stats = this.stats;
    const backendLabel = stats?.storageBackend === 'indexeddb' ? 'IndexedDB' : 'Memory';
    const lastSyncMs = stats?.lastDeltaSyncAt ?? stats?.lastFullSyncAt ?? undefined;

    const deltaBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-primary gptb-btn-sm',
        disabled: this.busy,
        'data-dash-action': 'delta-sync',
      },
      'Delta Sync'
    );
    deltaBtn.addEventListener('click', () => {
      void this.callbacks.onDeltaSync?.();
    });

    const fullBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-sm',
        disabled: this.busy,
        'data-dash-action': 'full-sync',
      },
      'Full Sync'
    );
    fullBtn.addEventListener('click', () => {
      void this.callbacks.onFullSync?.();
    });

    const clearBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-sm gptb-btn-ghost',
        disabled: this.busy,
        'data-dash-action': 'clear-index',
      },
      'Clear Index'
    );
    clearBtn.addEventListener('click', () => {
      void this.callbacks.onClearIndex?.();
    });

    return el(
      'div',
      { className: 'gptb-card', 'data-role': 'index-status-card' },
      el(
        'div',
        { className: 'gptb-card-header' },
        el(
          'div',
          { className: 'gptb-row' },
          el('h3', { className: 'gptb-card-title' }, 'Local Index'),
          el(
            'span',
            {
              className: stats?.storageBackend === 'indexeddb' ? 'gptb-badge gptb-badge-success' : 'gptb-badge gptb-badge-warn',
              'data-role': 'storage-backend',
            },
            backendLabel
          )
        ),
        el('div', { className: 'gptb-row' }, deltaBtn, fullBtn, clearBtn)
      ),
      el(
        'div',
        { className: 'gptb-grid-4' },
        el(
          'div',
          { className: 'gptb-metric' },
          el('span', { className: 'gptb-metric-label' }, 'Indexed Items'),
          el('span', { className: 'gptb-metric-value', 'data-index-stat': 'media-count' }, (stats?.mediaCount ?? 0).toLocaleString())
        ),
        el(
          'div',
          { className: 'gptb-metric' },
          el('span', { className: 'gptb-metric-label' }, 'Enriched Metadata'),
          el('span', { className: 'gptb-metric-value', 'data-index-stat': 'enriched-count' }, (stats?.enrichedCount ?? 0).toLocaleString())
        ),
        el(
          'div',
          { className: 'gptb-metric' },
          el('span', { className: 'gptb-metric-label' }, 'Hash Cache'),
          el('span', { className: 'gptb-metric-value', 'data-index-stat': 'hash-count' }, (stats?.hashCount ?? 0).toLocaleString())
        ),
        el(
          'div',
          { className: 'gptb-metric' },
          el('span', { className: 'gptb-metric-label' }, 'Last Sync'),
          el('span', { className: 'gptb-metric-sub', 'data-index-stat': 'last-sync' }, lastSyncMs ? formatDate(lastSyncMs) : 'Never synced')
        )
      )
    );
  }

  private buildBreakdownCard(): HTMLElement {
    const a = this.analysis;
    const metricCard = (label: string, count: number, sub?: string): HTMLElement =>
      el(
        'div',
        { className: 'gptb-metric' },
        el('span', { className: 'gptb-metric-label' }, label),
        el('span', { className: 'gptb-metric-value' }, count.toLocaleString()),
        sub ? el('span', { className: 'gptb-metric-sub' }, sub) : null
      );

    return el(
      'div',
      { className: 'gptb-card', 'data-role': 'breakdown-card' },
      el('h3', { className: 'gptb-card-title' }, 'Library Breakdown'),
      el(
        'div',
        { className: 'gptb-grid-4' },
        metricCard('Consuming Quota', a?.consumingCount ?? 0, formatBytes(a?.consumingBytes)),
        metricCard('Non-Consuming Free', a?.nonConsumingCount ?? 0, formatBytes(a?.nonConsumingBytes)),
        metricCard('Videos', a?.videoCount ?? 0, formatBytes(a?.videoBytes)),
        metricCard('Photos', a?.imageCount ?? 0, formatBytes(a?.imageBytes)),
        metricCard('Live Photos', a?.livePhotoCount ?? 0),
        metricCard('Favorites', a?.favoriteCount ?? 0),
        metricCard('Archived', a?.archivedCount ?? 0)
      )
    );
  }

  private buildRecipesCard(): HTMLElement {
    const grid = el('div', { className: 'gptb-grid-2', 'data-role': 'recipes-grid' });

    for (const recipe of this.recipes) {
      const btn = el(
        'button',
        {
          type: 'button',
          className: 'gptb-recipe-card',
          'data-recipe-id': recipe.id,
        },
        el(
          'div',
          { className: 'gptb-row' },
          svgIcon(ICONS.sparkles, 15),
          el('span', { className: 'gptb-recipe-title' }, recipe.title)
        ),
        el('span', { className: 'gptb-recipe-desc' }, recipe.description),
        el(
          'div',
          { className: 'gptb-row' },
          el('span', { className: 'gptb-badge gptb-badge-accent' }, recipe.source),
          el('span', { className: 'gptb-badge' }, recipe.suggestedAction)
        )
      );

      btn.addEventListener('click', () => {
        this.callbacks.onSelectRecipe?.(recipe);
      });

      grid.appendChild(btn);
    }

    return el(
      'div',
      { className: 'gptb-card', 'data-role': 'recipes-card' },
      el('h3', { className: 'gptb-card-title' }, 'One-Click Smart Recipes'),
      el('p', { className: 'gptb-card-sub' }, 'Load curated cleanup and deduplication presets straight into Filter & Preview.'),
      grid
    );
  }

  private buildTopLargestCard(): HTMLElement {
    const items = (this.analysis?.topLargest ?? []).slice(0, 10);
    const list = el('div', { className: 'gptb-list', 'data-role': 'top-largest-list' });

    if (items.length === 0) {
      list.appendChild(
        el(
          'p',
          { className: 'gptb-card-sub' },
          'Run Sync + Metadata Enrichment to rank your 10 largest files.'
        )
      );
    } else {
      items.forEach((item, idx) => {
        const metaParts: string[] = [];
        if (item.timestamp) metaParts.push(formatDate(item.timestamp));
        if (item.duration) metaParts.push(formatDuration(item.duration));
        if (item.resWidth && item.resHeight) metaParts.push(`${item.resWidth}×${item.resHeight}`);

        list.appendChild(
          el(
            'div',
            { className: 'gptb-list-row', 'data-largest-rank': String(idx + 1) },
            el(
              'div',
              { className: 'gptb-row gptb-truncate' },
              el('span', { className: 'gptb-badge' }, `#${idx + 1}`),
              el('span', { className: 'gptb-truncate', title: item.fileName ?? item.mediaKey }, item.fileName ?? item.mediaKey),
              metaParts.length > 0 ? el('span', { className: 'gptb-card-sub' }, metaParts.join(' · ')) : null
            ),
            el(
              'strong',
              { className: 'gptb-badge gptb-badge-accent' },
              formatBytes(item.size ?? item.spaceTaken)
            )
          )
        );
      });
    }

    return el(
      'div',
      { className: 'gptb-card', 'data-role': 'top-largest-card' },
      el('h3', { className: 'gptb-card-title' }, 'Top 10 Largest Media'),
      list
    );
  }
}
