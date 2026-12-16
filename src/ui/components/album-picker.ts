import type { Album } from '../../types';
import { badge, btn, clearChildren, el, hdr, ICONS, row, sub, svgIcon } from '../dom-helpers';

export interface AlbumPickerOptions { label?: string; placeholder?: string; onRefresh?: () => void | Promise<void>; onChange?: (selectedKeys: string[]) => void; }

/** Searchable, touch-friendly album multi-selector built with pure DOM nodes. */
export class AlbumPicker {
  public readonly element: HTMLElement;
  public onChange?: (selectedKeys: string[]) => void;

  private albums: Album[] = [];
  private selected = new Set<string>();
  private searchQuery = '';
  private readonly listEl: HTMLElement;
  private readonly countBadge: HTMLElement;

  constructor(options: AlbumPickerOptions = {}) {
    this.onChange = options.onChange;
    this.countBadge = badge('0 selected', 'accent', { 'data-role': 'album-selected-count' });
    const search = el('input', { type: 'search', className: 'gptb-input', placeholder: options.placeholder ?? 'Search albums by title…', 'aria-label': options.label ?? 'Search albums', 'data-role': 'album-search' });
    search.addEventListener('input', () => { this.searchQuery = search.value.trim(); this.renderList(); });

    const quick = (action: string, label: string, fn: () => void, cls = 'gptb-btn-sm') =>
      btn(label, () => { fn(); this.renderList(); this.onChange?.(this.getSelectedKeys()); }, { 'data-album-action': action }, cls);

    this.listEl = el('div', { className: 'gptb-album-list', role: 'group', 'aria-label': options.label ?? 'Album list', 'data-role': 'album-list' });
    this.element = el('div', { className: 'gptb-album-picker', 'data-component': 'album-picker' },
      hdr(el('span', { className: 'gptb-label' }, options.label ?? 'Albums'), this.countBadge),
      search,
      row(
        btn([svgIcon(ICONS.refresh, 15), 'Refresh'], () => { void options.onRefresh?.(); }, { 'data-album-action': 'refresh' }, 'gptb-btn-sm'),
        quick('all', 'All', () => { for (const a of this.getFiltered()) this.selected.add(a.mediaKey); }),
        quick('shared', 'Shared', () => { this.selected = new Set(this.albums.filter((a) => a.isShared).map((a) => a.mediaKey)); }),
        quick('non-shared', 'Non-Shared', () => { this.selected = new Set(this.albums.filter((a) => !a.isShared).map((a) => a.mediaKey)); }),
        quick('clear', 'Clear', () => this.selected.clear(), 'gptb-btn-sm gptb-btn-ghost')
      ),
      this.listEl
    );
    this.renderList();
  }

  public setAlbums(albums: Album[]): void { this.albums = [...albums]; this.renderList(); }
  public getSelectedKeys(): string[] { return Array.from(this.selected); }
  public setSelectedKeys(keys: string[]): void { this.selected = new Set(keys); this.renderList(); }

  private getFiltered(): Album[] {
    if (!this.searchQuery) return this.albums;
    const q = this.searchQuery.toLowerCase();
    return this.albums.filter((a) => (a.title ?? 'Untitled Album').toLowerCase().includes(q) || a.mediaKey.toLowerCase().includes(q));
  }

  private renderList(): void {
    clearChildren(this.listEl);
    this.countBadge.textContent = `${this.selected.size} selected`;
    const filtered = this.getFiltered();
    if (!this.albums.length || !filtered.length) {
      this.listEl.appendChild(sub(this.albums.length ? `No albums match "${this.searchQuery}".` : 'No albums loaded yet. Tap Refresh to fetch your albums.', { 'data-role': 'album-empty' }));
      return;
    }
    const frag = document.createDocumentFragment();
    for (const a of filtered) {
      const checked = this.selected.has(a.mediaKey);
      const cb = el('input', { type: 'checkbox', checked, 'data-album-checkbox': a.mediaKey });
      const item = el('label', { className: checked ? 'gptb-album-item is-selected' : 'gptb-album-item', 'data-album-key': a.mediaKey },
        cb, el('span', { className: 'gptb-album-title' }, a.title || 'Untitled Album'),
        a.isShared ? badge('Shared', 'accent') : null,
        a.itemCount !== undefined ? el('span', { className: 'gptb-album-meta' }, `${a.itemCount} items`) : null
      );
      cb.addEventListener('change', () => {
        if (cb.checked) this.selected.add(a.mediaKey); else this.selected.delete(a.mediaKey);
        item.classList.toggle('is-selected', cb.checked);
        this.countBadge.textContent = `${this.selected.size} selected`;
        this.onChange?.(this.getSelectedKeys());
      });
      frag.appendChild(item);
    }
    this.listEl.appendChild(frag);
  }
}
