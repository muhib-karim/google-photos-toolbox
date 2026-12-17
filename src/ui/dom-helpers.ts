import { formatBytes as formatEngineBytes } from '../engine/recipes';
import { pad2 } from '../engine/shared';

const SVG_NS = 'http://www.w3.org/2000/svg';

export type ElAttrValue = string | boolean | number | undefined;
export type ElChild = Node | string | number | null | undefined;
export type BadgeVariant = '' | 'accent' | 'success' | 'warn' | 'danger';
export type BannerVariant = '' | 'info' | 'warn' | 'danger' | 'success';

function appendChildren(node: Element, children: ElChild[]): void {
  for (const c of children) {
    if (c != null) node.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
}

/** Pure DOM element builder (Trusted Types safe). */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Record<string, ElAttrValue>, ...children: ElChild[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === false) continue;
      if (k === 'className' || k === 'class') node.className = String(v);
      else if (k === 'textContent') node.textContent = String(v);
      else if (k === 'checked' && 'checked' in node) { (node as unknown as HTMLInputElement).checked = Boolean(v); if (v === true) node.setAttribute('checked', ''); }
      else if (k === 'disabled' && 'disabled' in node) { (node as unknown as HTMLButtonElement).disabled = Boolean(v); if (v === true) node.setAttribute('disabled', ''); }
      else if (k === 'value' && 'value' in node) { const s = String(v); node.setAttribute('value', s); (node as unknown as HTMLInputElement).value = s; }
      else node.setAttribute(k, v === true ? '' : String(v));
    }
  }
  appendChildren(node, children);
  return node;
}

/** Creates an SVG element via createElementNS (Trusted Types safe). */
export function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs?: Record<string, ElAttrValue>, ...children: ElChild[]): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === false) continue;
      if (k === 'textContent') node.textContent = String(v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
  }
  appendChildren(node, children);
  return node;
}

export const svgIcon = (pathD: string, size = 18, viewBox = '0 0 24 24'): SVGSVGElement =>
  svgEl('svg', { width: size, height: size, viewBox, fill: 'currentColor', 'aria-hidden': 'true', focusable: 'false' }, svgEl('path', { d: pathD }));

export const brandLogoSvg = (size = 24): SVGSVGElement =>
  svgEl('svg', { width: size, height: size, viewBox: '0 0 128 128', 'aria-hidden': 'true', focusable: 'false' },
    svgEl('rect', { x: 6, y: 6, width: 116, height: 116, rx: 28, fill: '#0f172a', stroke: '#334155', 'stroke-width': 3 }),
    svgEl('ellipse', { cx: 64, cy: 36, rx: 18, ry: 22, fill: '#3b82f6' }),
    svgEl('ellipse', { cx: 92, cy: 64, rx: 22, ry: 18, fill: '#10b981' }),
    svgEl('ellipse', { cx: 64, cy: 92, rx: 18, ry: 22, fill: '#f59e0b' }),
    svgEl('ellipse', { cx: 36, cy: 64, rx: 22, ry: 18, fill: '#f43f5e' }),
    svgEl('circle', { cx: 64, cy: 64, r: 18, fill: '#0b1120' }),
    svgEl('circle', { cx: 64, cy: 64, r: 13.5, fill: 'none', stroke: '#f8fafc', 'stroke-width': 3.5 }),
    svgEl('circle', { cx: 64, cy: 64, r: 4.5, fill: '#60a5fa' })
  );

export const clearChildren = (node: Element): void => node.replaceChildren();

export function btn(children: ElChild | ElChild[], onClick?: () => void, attrs?: Record<string, ElAttrValue>, variant = ''): HTMLButtonElement {
  const node = el('button', { type: 'button', className: variant ? `gptb-btn ${variant}` : 'gptb-btn', ...attrs }, ...(Array.isArray(children) ? children : [children]));
  if (onClick) node.addEventListener('click', onClick);
  return node;
}

export const row = (...children: ElChild[]): HTMLElement => el('div', { className: 'gptb-row' }, ...children);
export const hdr = (...children: ElChild[]): HTMLElement => el('div', { className: 'gptb-card-header' }, ...children);
export const sub = (text: string, attrs?: Record<string, ElAttrValue>): HTMLElement => el('div', { className: 'gptb-card-sub', ...attrs }, text);
export const grid = (cols: 2 | 3 | 4 | 5, ...children: ElChild[]): HTMLElement => el('div', { className: `gptb-grid-${cols}` }, ...children);
export const card = (title: string | null, attrs?: Record<string, ElAttrValue>, ...children: ElChild[]): HTMLElement =>
  el('div', { className: 'gptb-card', ...attrs }, title ? el('h3', { className: 'gptb-card-title' }, title) : null, ...children);
export const badge = (text: string, variant: BadgeVariant = '', attrs?: Record<string, ElAttrValue>): HTMLElement =>
  el('span', { className: variant ? `gptb-badge gptb-badge-${variant}` : 'gptb-badge', ...attrs }, text);
export const banner = (variant: BannerVariant, attrs?: Record<string, ElAttrValue>, ...children: ElChild[]): HTMLElement =>
  el('div', { className: variant ? `gptb-banner gptb-banner-${variant}` : 'gptb-banner', ...attrs }, ...children);
export const field = (label: string, control: HTMLElement): HTMLElement =>
  el('div', { className: 'gptb-field' }, el('label', { className: 'gptb-label' }, label), control);
export const checkRow = (input: HTMLInputElement, label: string): HTMLLabelElement =>
  el('label', { className: 'gptb-checkbox-row' }, input, el('span', undefined, label));

export function selectEl(options: ReadonlyArray<readonly [string, string]>, attrs?: Record<string, ElAttrValue>, selected?: string): HTMLSelectElement {
  const s = el('select', { className: 'gptb-select', ...attrs });
  for (const [value, label] of options) s.appendChild(el('option', { value, selected: selected !== undefined && value === selected }, label));
  if (selected !== undefined) s.value = selected;
  return s;
}

export function statTile(
  label: string, value: string | null, subText?: string,
  opts?: { role?: string; valAttr?: [string, string]; subAttr?: [string, string] }
): HTMLElement {
  return el('div', { className: 'gptb-metric', 'data-role': opts?.role },
    el('span', { className: 'gptb-metric-label' }, label),
    value !== null ? el('span', { className: 'gptb-metric-value', ...(opts?.valAttr ? { [opts.valAttr[0]]: opts.valAttr[1] } : {}) }, value) : null,
    subText ? el('span', { className: 'gptb-metric-sub', ...(opts?.subAttr ? { [opts.subAttr[0]]: opts.subAttr[1] } : {}) }, subText) : null
  );
}

export const formatBytes = (bytes?: number): string =>
  bytes == null || !Number.isFinite(bytes) ? '—' : bytes < 0 ? `-${formatEngineBytes(-bytes)}` : formatEngineBytes(bytes);

export function formatDuration(ms?: number): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  const t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
}

export function formatDate(ms?: number): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? '—' : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export const ICONS = {
  dashboard: 'M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z',
  filter: 'M10 18h4v-2h-4v2zM3 6v2h18V6H3zm3 7h12v-2H6v2z',
  actions: 'M7 2v11h3v9l7-12h-4l4-8z',
  calendar: 'M19 4h-1V2h-2v2H8V2H6v2H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V10h14v10zm0-12H5V6h14v2z',
  terminal: 'M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 14H4V8h16v10zm-11.5-1.5L7.09 15.09 9.17 13l-2.08-2.09L8.5 9.5 12 13l-3.5 3.5zm4.5-.5h5v-2h-5v2z',
  close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
  sun: 'M12 7a5 5 0 100 10 5 5 0 000-10zm0-5h-1v3h2V2h-1zm0 17h-1v3h2v-3h-1zM4.22 5.64L2.81 7.05l2.12 2.12 1.41-1.41L4.22 5.64zm14.85 11.31l-1.41 1.41 2.12 2.12 1.41-1.41-2.12-2.12zM2 12v1h3v-2H2v1zm17 0v1h3v-2h-3v1zM4.93 19.07l2.12-2.12-1.41-1.41-2.12 2.12 1.41 1.41zm12.02-12.02l2.12-2.12-1.41-1.41-2.12 2.12 1.41 1.41z',
  moon: 'M12 3a9 9 0 109 9c0-.46-.04-.92-.1-1.36a5.389 5.389 0 01-4.4 2.26 5.403 5.403 0 01-3.14-9.8c-.44-.06-.9-.1-1.36-.1z',
  refresh: 'M17.65 6.35A7.958 7.958 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
  search: 'M15.5 14h-.79l-.28-.27A6.471 6.471 0 0016 9.5 6.5 6.5 0 109.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
  sparkles: 'M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8L12 2z',
  lock: 'M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1s3.1 1.39 3.1 3.1v2z',
  check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
  play: 'M8 5v14l11-7z',
  stop: 'M6 6h12v12H6z',
  download: 'M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z',
  copy: 'M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z',
  trash: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
} as const;
