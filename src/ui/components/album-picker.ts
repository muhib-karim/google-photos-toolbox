import type { Album } from '../../types';
import { clearChildren, el, ICONS, svgIcon } from '../dom-helpers';

export interface AlbumPickerOptions {
  label?: string;
  placeholder?: string;
  onRefresh?: () => void | Promise<void>;
  onChange?: (selectedKeys: string[]) => void;
}

/**
 * Searchable, touch-friendly album multi-selector built with pure DOM nodes.
 * Replaces desktop-only <select multiple> controls that break on mobile browsers.
 */
export class AlbumPicker {
  public readonly element: HTMLElement;
  public onChange?: (selectedKeys: string[]) => void;

  private albums: Album[] = [];
  private selected = new Set<string>();
  private searchQuery = '';

  private readonly searchInput: HTMLInputElement;
  private readonly listEl: HTMLElement;
  private readonly countBadge: HTMLElement;
  private readonly onRefresh?: () => void | Promise<void>;

  constructor(options: AlbumPickerOptions = {}) {
    this.onChange = options.onChange;
    this.onRefresh = options.onRefresh;

    this.countBadge = el('span', { className: 'gptb-badge gptb-badge-accent', 'data-role': 'album-selected-count' }, '0 selected');

    this.searchInput = el('input', {
      type: 'search',
      className: 'gptb-input',
      placeholder: options.placeholder ?? 'Search albums by title…',
      'aria-label': options.label ?? 'Search albums',
      'data-role': 'album-search',
    });

    this.searchInput.addEventListener('input', () => {
      this.searchQuery = this.searchInput.value.trim();
      this.renderList();
    });

    const refreshBtn = el(
      'button',
      { type: 'button', className: 'gptb-btn gptb-btn-sm', 'data-album-action': 'refresh' },
      svgIcon(ICONS.refresh, 15),
      'Refresh'
    );
    refreshBtn.addEventListener('click', () => {
      void this.onRefresh?.();
    });

    const quickBtn = (
      action: string,
      label: string,
      onClick: () => void,
      extraClass = ''
    ): HTMLButtonElement => {
      const btn = el(
        'button',
        {
          type: 'button',
          className: extraClass ? `gptb-btn gptb-btn-sm ${extraClass}` : 'gptb-btn gptb-btn-sm',
          'data-album-action': action,
        },
        label
      );
      btn.addEventListener('click', () => {
        onClick();
        this.renderList();
        this.emitChange();
      });
      return btn;
    };

    const headerRow = el(
      'div',
      { className: 'gptb-card-header' },
      el('span', { className: 'gptb-label' }, options.label ?? 'Albums'),
      this.countBadge
    );

    const actionsRow = el(
      'div',
      { className: 'gptb-row' },
      refreshBtn,
      quickBtn('all', 'All', () => {
        for (const album of this.getFilteredAlbums()) this.selected.add(album.mediaKey);
      }),
      quickBtn('shared', 'Shared', () => {
        this.selected = new Set(this.albums.filter((a) => a.isShared).map((a) => a.mediaKey));
      }),
      quickBtn('non-shared', 'Non-Shared', () => {
        this.selected = new Set(this.albums.filter((a) => !a.isShared).map((a) => a.mediaKey));
      }),
      quickBtn('clear', 'Clear', () => this.selected.clear(), 'gptb-btn-ghost')
    );

    this.listEl = el('div', {
      className: 'gptb-album-list',
      role: 'group',
      'aria-label': options.label ?? 'Album list',
      'data-role': 'album-list',
    });

    this.element = el(
      'div',
      { className: 'gptb-album-picker', 'data-component': 'album-picker' },
      headerRow,
      this.searchInput,
      actionsRow,
      this.listEl
    );

    this.renderList();
  }

  public setAlbums(albums: Album[]): void {
    this.albums = [...albums];
    this.renderList();
  }

  public getSelectedKeys(): string[] {
    return Array.from(this.selected);
  }

  public setSelectedKeys(keys: string[]): void {
    this.selected = new Set(keys);
    this.renderList();
  }

  private getFilteredAlbums(): Album[] {
    if (!this.searchQuery) return this.albums;
    const needle = this.searchQuery.toLowerCase();
    return this.albums.filter((album) => {
      const title = (album.title ?? 'Untitled Album').toLowerCase();
      return title.includes(needle) || album.mediaKey.toLowerCase().includes(needle);
    });
  }

  private renderList(): void {
    clearChildren(this.listEl);
    this.countBadge.textContent = `${this.selected.size} selected`;

    if (this.albums.length === 0) {
      this.listEl.appendChild(
        el(
          'div',
          { className: 'gptb-card-sub', 'data-role': 'album-empty' },
          'No albums loaded yet. Tap Refresh to fetch your albums.'
        )
      );
      return;
    }

    const filtered = this.getFilteredAlbums();
    if (filtered.length === 0) {
      this.listEl.appendChild(
        el(
          'div',
          { className: 'gptb-card-sub', 'data-role': 'album-empty' },
          `No albums match "${this.searchQuery}".`
        )
      );
      return;
    }

    const frag = document.createDocumentFragment();
    for (const album of filtered) {
      const isChecked = this.selected.has(album.mediaKey);
      const checkbox = el('input', {
        type: 'checkbox',
        checked: isChecked,
        'data-album-checkbox': album.mediaKey,
      });

      const row = el(
        'label',
        {
          className: isChecked ? 'gptb-album-item is-selected' : 'gptb-album-item',
          'data-album-key': album.mediaKey,
        },
        checkbox,
        el('span', { className: 'gptb-album-title' }, album.title || 'Untitled Album'),
        album.isShared ? el('span', { className: 'gptb-badge gptb-badge-accent' }, 'Shared') : null,
        album.itemCount !== undefined
          ? el('span', { className: 'gptb-album-meta' }, `${album.itemCount} items`)
          : null
      );

      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          this.selected.add(album.mediaKey);
          row.classList.add('is-selected');
        } else {
          this.selected.delete(album.mediaKey);
          row.classList.remove('is-selected');
        }
        this.countBadge.textContent = `${this.selected.size} selected`;
        this.emitChange();
      });

      frag.appendChild(row);
    }

    this.listEl.appendChild(frag);
  }

  private emitChange(): void {
    this.onChange?.(this.getSelectedKeys());
  }
}
