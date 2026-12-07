import type { DryRunPreview, MediaItem, SimilarityCluster } from '../../types';
import { clearChildren, el, formatBytes, formatDate, formatDuration } from '../dom-helpers';

export interface PreviewGridOptions {
  pageSize?: number;
  onSelectionChange?: (selectedKeys: Set<string>) => void;
}

/**
 * Windowed / paginated Dry-Run Preview grid with duplicate cluster visual cards.
 * Renders at most `pageSize` (default 60) cards per page so 50,000+ matched items
 * never stall desktop or mobile DOM rendering.
 */
export class PreviewGrid {
  public readonly element: HTMLElement;
  public readonly pageSize: number;
  public onSelectionChange?: (selectedKeys: Set<string>) => void;

  private preview: DryRunPreview | null = null;
  private selectedKeys = new Set<string>();
  private currentPage = 0;

  private readonly summaryEl: HTMLElement;
  private readonly contentEl: HTMLElement;
  private readonly paginationEl: HTMLElement;

  constructor(options: PreviewGridOptions = {}) {
    this.pageSize = Math.max(1, Math.floor(options.pageSize ?? 60));
    this.onSelectionChange = options.onSelectionChange;

    this.summaryEl = el('div', { 'data-role': 'preview-summary' });
    this.contentEl = el('div', { 'data-role': 'preview-content' });
    this.paginationEl = el('div', { 'data-role': 'preview-pagination' });

    this.element = el(
      'div',
      { className: 'gptb-card', 'data-component': 'preview-grid' },
      this.summaryEl,
      this.contentEl,
      this.paginationEl
    );

    this.render();
  }

  public setPreview(preview: DryRunPreview | null): void {
    this.preview = preview;
    this.currentPage = 0;
    this.selectedKeys.clear();

    if (preview) {
      if (preview.clusters && preview.clusters.length > 0) {
        // Default to selecting redundant duplicates so the best copy is preserved safely
        for (const cluster of preview.clusters) {
          for (const dup of cluster.duplicates) {
            this.selectedKeys.add(dup.mediaKey);
          }
        }
      } else {
        for (const item of preview.items) {
          this.selectedKeys.add(item.mediaKey);
        }
      }
    }

    this.render();
    this.emitSelection();
  }

  public getPreview(): DryRunPreview | null {
    return this.preview;
  }

  public getSelectedKeys(): Set<string> {
    return new Set(this.selectedKeys);
  }

  public setSelectedKeys(keys: Iterable<string>): void {
    this.selectedKeys = new Set(keys);
    this.render();
    this.emitSelection();
  }

  public selectAll(): void {
    if (!this.preview) return;
    this.selectedKeys.clear();
    if (this.preview.clusters && this.preview.clusters.length > 0) {
      for (const cluster of this.preview.clusters) {
        for (const item of cluster.all) {
          this.selectedKeys.add(item.mediaKey);
        }
      }
    } else {
      for (const item of this.preview.items) {
        this.selectedKeys.add(item.mediaKey);
      }
    }
    this.render();
    this.emitSelection();
  }

  public selectDuplicatesOnly(): void {
    if (!this.preview) return;
    this.selectedKeys.clear();
    if (this.preview.clusters && this.preview.clusters.length > 0) {
      for (const cluster of this.preview.clusters) {
        for (const dup of cluster.duplicates) {
          this.selectedKeys.add(dup.mediaKey);
        }
      }
    } else {
      for (const item of this.preview.items) {
        if (item.isDuplicate) {
          this.selectedKeys.add(item.mediaKey);
        }
      }
    }
    this.render();
    this.emitSelection();
  }

  public clearSelection(): void {
    this.selectedKeys.clear();
    this.render();
    this.emitSelection();
  }

  public getPage(): number {
    return this.currentPage;
  }

  public getTotalPages(): number {
    if (!this.preview) return 1;
    if (this.preview.clusters && this.preview.clusters.length > 0) {
      return Math.max(1, this.buildClusterPages(this.preview.clusters).length);
    }
    return Math.max(1, Math.ceil(this.preview.items.length / this.pageSize));
  }

  public setPage(page: number): void {
    const total = this.getTotalPages();
    const clamped = Math.max(0, Math.min(page, total - 1));
    if (clamped === this.currentPage) return;
    this.currentPage = clamped;
    this.render();
  }

  private render(): void {
    clearChildren(this.summaryEl);
    clearChildren(this.contentEl);
    clearChildren(this.paginationEl);

    if (!this.preview) {
      this.summaryEl.appendChild(
        el(
          'div',
          { className: 'gptb-banner', 'data-role': 'preview-empty' },
          el(
            'div',
            undefined,
            el('strong', undefined, 'No Dry-Run Preview yet'),
            el(
              'div',
              { className: 'gptb-card-sub' },
              'Choose a source and filters above, then tap Dry-Run Preview to inspect matched items, quota impact, and duplicate clusters.'
            )
          )
        )
      );
      return;
    }

    const preview = this.preview;
    const hasClusters = Boolean(preview.clusters && preview.clusters.length > 0);
    const hasDuplicates = hasClusters || preview.items.some((item) => item.isDuplicate);

    const timingLabel = `${preview.elapsedMs.toFixed(1)}ms ${
      preview.fromLocalIndex ? 'from local index' : 'from live API'
    }`;

    const metricsRow = el(
      'div',
      { className: 'gptb-grid-4' },
      el(
        'div',
        { className: 'gptb-metric' },
        el('span', { className: 'gptb-metric-label' }, 'Matched'),
        el('span', { className: 'gptb-metric-value', 'data-stat': 'matched-count' }, preview.totalCount.toLocaleString()),
        el('span', { className: 'gptb-metric-sub', 'data-stat': 'selected-count' }, `${this.selectedKeys.size.toLocaleString()} selected`)
      ),
      el(
        'div',
        { className: 'gptb-metric' },
        el('span', { className: 'gptb-metric-label' }, 'Total Size'),
        el('span', { className: 'gptb-metric-value', 'data-stat': 'total-bytes' }, formatBytes(preview.totalBytes)),
        el('span', { className: 'gptb-metric-sub' }, preview.source)
      ),
      el(
        'div',
        { className: 'gptb-metric' },
        el('span', { className: 'gptb-metric-label' }, 'Quota Consuming'),
        el('span', { className: 'gptb-metric-value', 'data-stat': 'consuming-bytes' }, formatBytes(preview.consumingBytes)),
        el('span', { className: 'gptb-metric-sub', 'data-stat': 'consuming-count' }, `${preview.consumingCount.toLocaleString()} items`)
      ),
      el(
        'div',
        { className: 'gptb-metric' },
        el('span', { className: 'gptb-metric-label' }, 'Query Timing'),
        el('span', { className: 'gptb-metric-value', 'data-stat': 'timing' }, `${preview.elapsedMs.toFixed(1)}ms`),
        el('span', { className: 'gptb-metric-sub', 'data-stat': 'timing-source' }, timingLabel)
      )
    );

    const selectAllBtn = el(
      'button',
      { type: 'button', className: 'gptb-btn gptb-btn-sm', 'data-preview-action': 'select-all' },
      'Select All'
    );
    selectAllBtn.addEventListener('click', () => this.selectAll());

    const selectDupBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-sm gptb-btn-warn',
        disabled: !hasDuplicates,
        'data-preview-action': 'select-duplicates',
      },
      'Select Duplicates Only'
    );
    selectDupBtn.addEventListener('click', () => this.selectDuplicatesOnly());

    const clearSelBtn = el(
      'button',
      { type: 'button', className: 'gptb-btn gptb-btn-sm gptb-btn-ghost', 'data-preview-action': 'clear-selection' },
      'Clear Selection'
    );
    clearSelBtn.addEventListener('click', () => this.clearSelection());

    const controlsRow = el(
      'div',
      { className: 'gptb-card-header' },
      el('p', { className: 'gptb-card-sub', 'data-role': 'preview-filter-desc' }, preview.filterDescription),
      el('div', { className: 'gptb-row' }, selectAllBtn, selectDupBtn, clearSelBtn)
    );

    this.summaryEl.appendChild(metricsRow);
    this.summaryEl.appendChild(controlsRow);

    if (hasClusters && preview.clusters) {
      this.renderClusters(preview.clusters);
    } else {
      this.renderItems(preview.items);
    }
  }

  private renderItems(items: MediaItem[]): void {
    if (items.length === 0) {
      this.contentEl.appendChild(
        el('div', { className: 'gptb-card-sub', 'data-role': 'preview-no-matches' }, 'No media items matched the active filters.')
      );
      return;
    }

    const totalPages = Math.max(1, Math.ceil(items.length / this.pageSize));
    if (this.currentPage >= totalPages) {
      this.currentPage = totalPages - 1;
    }

    const start = this.currentPage * this.pageSize;
    const end = Math.min(items.length, start + this.pageSize);
    const pageSlice = items.slice(start, end);

    const grid = el('div', { className: 'gptb-preview-grid', 'data-role': 'preview-card-grid' });
    const frag = document.createDocumentFragment();

    for (const item of pageSlice) {
      frag.appendChild(this.buildMediaCard(item));
    }

    grid.appendChild(frag);
    this.contentEl.appendChild(grid);
    this.renderPagination(totalPages, `Showing ${start + 1}–${end} of ${items.length.toLocaleString()} items`);
  }

  private buildClusterPages(clusters: SimilarityCluster[]): SimilarityCluster[][] {
    const pages: SimilarityCluster[][] = [];
    let current: SimilarityCluster[] = [];
    let currentCardCount = 0;

    for (const cluster of clusters) {
      const cardCount = Math.max(1, cluster.all.length);
      if (current.length > 0 && currentCardCount + cardCount > this.pageSize) {
        pages.push(current);
        current = [];
        currentCardCount = 0;
      }
      current.push(cluster);
      currentCardCount += cardCount;
    }

    if (current.length > 0) {
      pages.push(current);
    }

    return pages;
  }

  private renderClusters(clusters: SimilarityCluster[]): void {
    const pages = this.buildClusterPages(clusters);
    const totalPages = Math.max(1, pages.length);
    if (this.currentPage >= totalPages) {
      this.currentPage = totalPages - 1;
    }

    const pageClusters = pages[this.currentPage] ?? [];
    const list = el('div', { className: 'gptb-list', 'data-role': 'preview-cluster-list' });
    const frag = document.createDocumentFragment();

    for (const cluster of pageClusters) {
      const itemsWrap = el('div', { className: 'gptb-cluster-items' });
      itemsWrap.appendChild(this.buildMediaCard(cluster.best, 'best'));
      for (const dup of cluster.duplicates) {
        itemsWrap.appendChild(this.buildMediaCard(dup, 'duplicate'));
      }

      const card = el(
        'div',
        { className: 'gptb-cluster-card', 'data-cluster-id': String(cluster.clusterId) },
        el(
          'div',
          { className: 'gptb-card-header' },
          el(
            'div',
            { className: 'gptb-row' },
            el('strong', undefined, `Cluster #${cluster.clusterId}`),
            el('span', { className: 'gptb-badge' }, `${cluster.all.length} items`)
          ),
          el(
            'span',
            { className: 'gptb-badge gptb-badge-warn', 'data-role': 'reclaimable-bytes' },
            `Reclaimable: ${formatBytes(cluster.reclaimableBytes)}`
          )
        ),
        itemsWrap
      );

      frag.appendChild(card);
    }

    list.appendChild(frag);
    this.contentEl.appendChild(list);
    this.renderPagination(totalPages, `${clusters.length.toLocaleString()} duplicate clusters`);
  }

  private buildMediaCard(item: MediaItem, clusterRole?: 'best' | 'duplicate'): HTMLElement {
    const isSelected = this.selectedKeys.has(item.mediaKey);
    const checkbox = el('input', {
      type: 'checkbox',
      checked: isSelected,
      'aria-label': `Select ${item.fileName ?? item.mediaKey}`,
      'data-media-checkbox': item.mediaKey,
    });

    const thumbBox = el('div', { className: 'gptb-media-thumb' });
    if (item.thumb) {
      const src =
        item.thumb.startsWith('data:') || item.thumb.includes('=') ? item.thumb : `${item.thumb}=w240-h180-c`;
      thumbBox.appendChild(
        el('img', {
          src,
          alt: item.fileName ?? 'Media thumbnail',
          loading: 'lazy',
        })
      );
    } else {
      thumbBox.appendChild(el('span', { className: 'gptb-card-sub' }, item.duration ? 'VIDEO' : 'PHOTO'));
    }

    const badges = el('div', { className: 'gptb-row' });
    if (clusterRole === 'best') {
      badges.appendChild(
        el('span', { className: 'gptb-badge gptb-badge-success', 'data-badge': 'keep-best' }, 'KEEP BEST')
      );
    } else if (clusterRole === 'duplicate') {
      badges.appendChild(
        el('span', { className: 'gptb-badge gptb-badge-danger', 'data-badge': 'duplicate' }, 'DUPLICATE')
      );
      const dupBytes = item.size ?? item.spaceTaken;
      if (dupBytes !== undefined) {
        badges.appendChild(
          el('span', { className: 'gptb-badge gptb-badge-warn', 'data-badge': 'reclaim-item' }, `-${formatBytes(dupBytes)}`)
        );
      }
    }

    if (item.duration && item.duration > 0) {
      badges.appendChild(el('span', { className: 'gptb-badge' }, formatDuration(item.duration)));
    }
    if (item.takesUpSpace) {
      badges.appendChild(el('span', { className: 'gptb-badge gptb-badge-accent' }, 'Quota'));
    }

    const sizeLabel = formatBytes(item.size ?? item.spaceTaken);
    const resLabel =
      item.resWidth && item.resHeight ? `${item.resWidth}×${item.resHeight}` : formatDate(item.timestamp);

    const card = el(
      'label',
      {
        className: isSelected ? 'gptb-media-card is-selected' : 'gptb-media-card',
        'data-media-key': item.mediaKey,
      },
      el('div', { className: 'gptb-card-header' }, checkbox, badges),
      thumbBox,
      el('div', { className: 'gptb-media-title', title: item.fileName ?? item.mediaKey }, item.fileName ?? item.mediaKey),
      el('div', { className: 'gptb-media-meta' }, el('span', undefined, sizeLabel), el('span', undefined, resLabel))
    );

    checkbox.addEventListener('change', () => {
      if (checkbox.checked) {
        this.selectedKeys.add(item.mediaKey);
        card.classList.add('is-selected');
      } else {
        this.selectedKeys.delete(item.mediaKey);
        card.classList.remove('is-selected');
      }
      const selStat = this.summaryEl.querySelector('[data-stat="selected-count"]');
      if (selStat) {
        selStat.textContent = `${this.selectedKeys.size.toLocaleString()} selected`;
      }
      this.emitSelection();
    });

    return card;
  }

  private renderPagination(totalPages: number, summaryText: string): void {
    const prevBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-sm',
        disabled: this.currentPage <= 0,
        'data-preview-action': 'prev-page',
      },
      'Prev'
    );
    prevBtn.addEventListener('click', () => this.setPage(this.currentPage - 1));

    const nextBtn = el(
      'button',
      {
        type: 'button',
        className: 'gptb-btn gptb-btn-sm',
        disabled: this.currentPage >= totalPages - 1,
        'data-preview-action': 'next-page',
      },
      'Next'
    );
    nextBtn.addEventListener('click', () => this.setPage(this.currentPage + 1));

    const bar = el(
      'div',
      { className: 'gptb-card-header' },
      el('span', { className: 'gptb-card-sub', 'data-role': 'pagination-info' }, `${summaryText} · Page ${this.currentPage + 1} / ${totalPages}`),
      el('div', { className: 'gptb-row' }, prevBtn, nextBtn)
    );

    this.paginationEl.appendChild(bar);
  }

  private emitSelection(): void {
    this.onSelectionChange?.(new Set(this.selectedKeys));
  }
}
