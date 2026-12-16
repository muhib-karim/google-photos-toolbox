import type { DryRunPreview, MediaItem, SimilarityCluster } from '../../types';
import { badge, banner, btn, card, clearChildren, el, formatBytes, formatDate, formatDuration, grid, hdr, row, statTile, sub } from '../dom-helpers';

export interface PreviewGridOptions { pageSize?: number; onSelectionChange?: (selectedKeys: Set<string>) => void; }

/** Paginated Dry-Run Preview grid with duplicate cluster cards (default 60 cards/page). */
export class PreviewGrid {
  public readonly element: HTMLElement;
  public readonly pageSize: number;
  public onSelectionChange?: (selectedKeys: Set<string>) => void;

  private preview: DryRunPreview | null = null;
  private selectedKeys = new Set<string>();
  private currentPage = 0;
  private readonly summaryEl = el('div', { 'data-role': 'preview-summary' });
  private readonly contentEl = el('div', { 'data-role': 'preview-content' });
  private readonly paginationEl = el('div', { 'data-role': 'preview-pagination' });

  constructor(options: PreviewGridOptions = {}) {
    this.pageSize = Math.max(1, Math.floor(options.pageSize ?? 60));
    this.onSelectionChange = options.onSelectionChange;
    this.element = card(null, { 'data-component': 'preview-grid' }, this.summaryEl, this.contentEl, this.paginationEl);
    this.render();
  }

  public setPreview(preview: DryRunPreview | null): void {
    this.preview = preview; this.currentPage = 0;
    this.replaceSelection(!preview ? [] : preview.clusters?.length ? preview.clusters.flatMap((c) => c.duplicates.map((d) => d.mediaKey)) : preview.items.map((i) => i.mediaKey));
  }

  public getSelectedKeys(): Set<string> { return new Set(this.selectedKeys); }
  public clearSelection(): void { this.replaceSelection([]); }

  public selectAll(): void {
    if (!this.preview) return;
    this.replaceSelection(this.preview.clusters?.length ? this.preview.clusters.flatMap((c) => c.all.map((i) => i.mediaKey)) : this.preview.items.map((i) => i.mediaKey));
  }

  public selectDuplicatesOnly(): void {
    if (!this.preview) return;
    this.replaceSelection(this.preview.clusters?.length ? this.preview.clusters.flatMap((c) => c.duplicates.map((d) => d.mediaKey)) : this.preview.items.filter((i) => i.isDuplicate).map((i) => i.mediaKey));
  }

  private replaceSelection(keys: Iterable<string>): void {
    this.selectedKeys = new Set(keys);
    this.render();
    this.onSelectionChange?.(new Set(this.selectedKeys));
  }

  public getTotalPages(): number {
    if (!this.preview) return 1;
    return this.preview.clusters?.length ? Math.max(1, this.buildClusterPages(this.preview.clusters).length) : Math.max(1, Math.ceil(this.preview.items.length / this.pageSize));
  }

  public setPage(page: number): void {
    const clamped = Math.max(0, Math.min(page, this.getTotalPages() - 1));
    if (clamped !== this.currentPage) { this.currentPage = clamped; this.render(); }
  }

  private render(): void {
    clearChildren(this.summaryEl); clearChildren(this.contentEl); clearChildren(this.paginationEl);
    const p = this.preview;
    if (!p) {
      this.summaryEl.appendChild(banner('', { 'data-role': 'preview-empty' }, el('div', undefined,
        el('strong', undefined, 'No Dry-Run Preview yet'),
        sub('Choose a source and filters above, then tap Dry-Run Preview to inspect matched items, quota impact, and duplicate clusters.')
      )));
      return;
    }

    const hasClusters = Boolean(p.clusters?.length), hasDups = hasClusters || p.items.some((i) => i.isDuplicate);
    this.summaryEl.append(
      grid(4,
        statTile('Matched', p.totalCount.toLocaleString(), `${this.selectedKeys.size.toLocaleString()} selected`, { valAttr: ['data-stat', 'matched-count'], subAttr: ['data-stat', 'selected-count'] }),
        statTile('Total Size', formatBytes(p.totalBytes), `matched in ${p.source}`, { valAttr: ['data-stat', 'total-bytes'] }),
        statTile('Quota Consuming', formatBytes(p.consumingBytes), `${p.consumingCount.toLocaleString()} items`, { valAttr: ['data-stat', 'consuming-bytes'], subAttr: ['data-stat', 'consuming-count'] }),
        statTile('Query Timing', `${p.elapsedMs.toFixed(1)}ms`, `${p.elapsedMs.toFixed(1)}ms ${p.fromLocalIndex ? 'from local index' : 'from live API'}`, { valAttr: ['data-stat', 'timing'], subAttr: ['data-stat', 'timing-source'] })
      ),
      hdr(
        sub(p.filterDescription, { 'data-role': 'preview-filter-desc' }),
        row(
          btn('Select All', () => this.selectAll(), { 'data-preview-action': 'select-all' }, 'gptb-btn-sm'),
          btn('Select Duplicates Only', () => this.selectDuplicatesOnly(), { disabled: !hasDups, 'data-preview-action': 'select-duplicates' }, 'gptb-btn-sm gptb-btn-warn'),
          btn('Clear Selection', () => this.clearSelection(), { 'data-preview-action': 'clear-selection' }, 'gptb-btn-sm gptb-btn-ghost')
        )
      )
    );

    if (hasClusters && p.clusters) this.renderClusters(p.clusters);
    else this.renderItems(p.items);
  }

  private renderItems(items: MediaItem[]): void {
    if (!items.length) { this.contentEl.appendChild(sub('No media items matched the active filters.', { 'data-role': 'preview-no-matches' })); return; }
    const totalPages = Math.max(1, Math.ceil(items.length / this.pageSize));
    this.currentPage = Math.min(this.currentPage, totalPages - 1);
    const start = this.currentPage * this.pageSize, end = Math.min(items.length, start + this.pageSize);
    const frag = document.createDocumentFragment();
    for (const it of items.slice(start, end)) frag.appendChild(this.buildMediaCard(it));
    const g = el('div', { className: 'gptb-preview-grid', 'data-role': 'preview-card-grid' });
    g.appendChild(frag);
    this.contentEl.appendChild(g);
    this.renderPagination(totalPages, `Showing ${start + 1}–${end} of ${items.length.toLocaleString()} items`);
  }

  private buildClusterPages(clusters: SimilarityCluster[]): SimilarityCluster[][] {
    const pages: SimilarityCluster[][] = [];
    let cur: SimilarityCluster[] = [], count = 0;
    for (const c of clusters) {
      const n = Math.max(1, c.all.length);
      if (cur.length && count + n > this.pageSize) { pages.push(cur); cur = []; count = 0; }
      cur.push(c); count += n;
    }
    if (cur.length) pages.push(cur);
    return pages;
  }

  private renderClusters(clusters: SimilarityCluster[]): void {
    const pages = this.buildClusterPages(clusters), totalPages = Math.max(1, pages.length);
    this.currentPage = Math.min(this.currentPage, totalPages - 1);
    const list = el('div', { className: 'gptb-list', 'data-role': 'preview-cluster-list' });
    const frag = document.createDocumentFragment();
    for (const c of pages[this.currentPage] ?? []) {
      frag.appendChild(el('div', { className: 'gptb-cluster-card', 'data-cluster-id': String(c.clusterId) },
        hdr(row(el('strong', undefined, `Cluster #${c.clusterId}`), badge(`${c.all.length} items`)), badge(`Reclaimable: ${formatBytes(c.reclaimableBytes)}`, 'warn', { 'data-role': 'reclaimable-bytes' })),
        el('div', { className: 'gptb-cluster-items' }, this.buildMediaCard(c.best, 'best'), ...c.duplicates.map((d) => this.buildMediaCard(d, 'duplicate')))
      ));
    }
    list.appendChild(frag);
    this.contentEl.appendChild(list);
    this.renderPagination(totalPages, `${clusters.length.toLocaleString()} duplicate clusters`);
  }

  private buildMediaCard(item: MediaItem, role?: 'best' | 'duplicate'): HTMLElement {
    const selected = this.selectedKeys.has(item.mediaKey);
    const cb = el('input', { type: 'checkbox', checked: selected, 'aria-label': `Select ${item.fileName ?? item.mediaKey}`, 'data-media-checkbox': item.mediaKey });
    const thumb = item.thumb
      ? el('img', { src: item.thumb.startsWith('data:') || item.thumb.includes('=') ? item.thumb : `${item.thumb}=w240-h180-c`, alt: item.fileName ?? 'Media thumbnail', loading: 'lazy' })
      : sub(item.duration ? 'VIDEO' : 'PHOTO');
    const bytes = item.size ?? item.spaceTaken, title = item.fileName ?? item.mediaKey;
    const mCard = el('label', { className: selected ? 'gptb-media-card is-selected' : 'gptb-media-card', 'data-media-key': item.mediaKey },
      hdr(cb, row(
        role === 'best' ? badge('KEEP BEST', 'success', { 'data-badge': 'keep-best' }) : null,
        role === 'duplicate' ? badge('DUPLICATE', 'danger', { 'data-badge': 'duplicate' }) : null,
        role === 'duplicate' && bytes !== undefined ? badge(`-${formatBytes(bytes)}`, 'warn', { 'data-badge': 'reclaim-item' }) : null,
        item.duration && item.duration > 0 ? badge(formatDuration(item.duration)) : null,
        item.takesUpSpace ? badge('Quota', 'accent') : null
      )),
      el('div', { className: 'gptb-media-thumb' }, thumb),
      el('div', { className: 'gptb-media-title', title }, title),
      el('div', { className: 'gptb-media-meta' }, el('span', undefined, formatBytes(bytes)), el('span', undefined, item.resWidth && item.resHeight ? `${item.resWidth}×${item.resHeight}` : formatDate(item.timestamp)))
    );
    cb.addEventListener('change', () => {
      if (cb.checked) this.selectedKeys.add(item.mediaKey); else this.selectedKeys.delete(item.mediaKey);
      mCard.classList.toggle('is-selected', cb.checked);
      const stat = this.summaryEl.querySelector('[data-stat="selected-count"]');
      if (stat) stat.textContent = `${this.selectedKeys.size.toLocaleString()} selected`;
      this.onSelectionChange?.(new Set(this.selectedKeys));
    });
    return mCard;
  }

  private renderPagination(totalPages: number, summaryText: string): void {
    this.paginationEl.appendChild(hdr(
      sub(`${summaryText} · Page ${this.currentPage + 1} / ${totalPages}`, { 'data-role': 'pagination-info' }),
      row(
        btn('Prev', () => this.setPage(this.currentPage - 1), { disabled: this.currentPage <= 0, 'data-preview-action': 'prev-page' }, 'gptb-btn-sm'),
        btn('Next', () => this.setPage(this.currentPage + 1), { disabled: this.currentPage >= totalPages - 1, 'data-preview-action': 'next-page' }, 'gptb-btn-sm')
      )
    ));
  }
}
