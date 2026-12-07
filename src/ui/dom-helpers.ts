import { formatBytes as formatEngineBytes } from '../engine/recipes';

const SVG_NS = 'http://www.w3.org/2000/svg';

export type ElAttrValue = string | boolean | number | undefined;
export type ElChild = Node | string | number | null | undefined;

/**
 * Pure DOM element builder using createElement and text nodes only.
 * Safe under strict Trusted Types policies with zero string-based HTML parsing.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, ElAttrValue>,
  ...children: ElChild[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);

  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === false) continue;

      if (key === 'className' || key === 'class') {
        node.className = String(value);
      } else if (key === 'textContent') {
        node.textContent = String(value);
      } else if (key === 'checked' && 'checked' in node) {
        (node as unknown as HTMLInputElement).checked = Boolean(value);
        if (value === true) node.setAttribute('checked', '');
      } else if (key === 'disabled' && 'disabled' in node) {
        (node as unknown as HTMLButtonElement).disabled = Boolean(value);
        if (value === true) node.setAttribute('disabled', '');
      } else if (key === 'value' && 'value' in node) {
        const str = String(value);
        node.setAttribute('value', str);
        (node as unknown as HTMLInputElement).value = str;
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }

  for (const child of children) {
    if (child === null || child === undefined) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }

  return node;
}

/**
 * Creates a clean SVG element via createElementNS so Trusted Types never flags SVG nodes.
 */
export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, ElAttrValue>,
  ...children: ElChild[]
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);

  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === false) continue;
      if (key === 'textContent') {
        node.textContent = String(value);
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }

  for (const child of children) {
    if (child === null || child === undefined) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }

  return node;
}

/**
 * Creates a clean SVG element via createElementNS so Trusted Types never flags SVG icons.
 */
export function svgIcon(pathD: string, size = 18, viewBox = '0 0 24 24'): SVGSVGElement {
  return svgEl(
    'svg',
    {
      width: size,
      height: size,
      viewBox,
      fill: 'currentColor',
      'aria-hidden': 'true',
      focusable: 'false',
    },
    svgEl('path', { d: pathD })
  );
}

/**
 * Removes all child nodes using DOM primitives only.
 */
export function clearChildren(node: Element): void {
  node.replaceChildren();
}

/**
 * Formats a byte count into a human-readable string (B / KB / MB / GB / TB).
 */
export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes)) {
    return '—';
  }
  return bytes < 0 ? `-${formatEngineBytes(-bytes)}` : formatEngineBytes(bytes);
}

/**
 * Formats a duration in milliseconds as M:SS or H:MM:SS (e.g., 1:23, 0:08).
 */
export function formatDuration(ms?: number): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Formats an epoch millisecond timestamp into a readable YYYY-MM-DD HH:mm string.
 */
export function formatDate(ms?: number): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms) || ms <= 0) {
    return '—';
  }
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Material-inspired SVG icon path constants used across the Toolbox Shadow DOM UI.
 */
export const ICONS = {
  toolbox:
    'M20 6h-4V4c0-1.11-.89-2-2-2h-4c-1.11 0-2 .89-2 2v2H4c-1.11 0-2 .89-2 2v11c0 1.11.89 2 2 2h16c1.11 0 2-.89 2-2V8c0-1.11-.89-2-2-2zm-10-2h4v2h-4V4zm10 15H4v-5h5v2h6v-2h5v5zm0-7H4V8h16v4z',
  dashboard: 'M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z',
  filter: 'M10 18h4v-2h-4v2zM3 6v2h18V6H3zm3 7h12v-2H6v2z',
  actions: 'M7 2v11h3v9l7-12h-4l4-8z',
  calendar:
    'M19 4h-1V2h-2v2H8V2H6v2H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V10h14v10zm0-12H5V6h14v2z',
  terminal:
    'M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 14H4V8h16v10zm-11.5-1.5L7.09 15.09 9.17 13l-2.08-2.09L8.5 9.5 12 13l-3.5 3.5zm4.5-.5h5v-2h-5v2z',
  close:
    'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
  sun: 'M12 7a5 5 0 100 10 5 5 0 000-10zm0-5h-1v3h2V2h-1zm0 17h-1v3h2v-3h-1zM4.22 5.64L2.81 7.05l2.12 2.12 1.41-1.41L4.22 5.64zm14.85 11.31l-1.41 1.41 2.12 2.12 1.41-1.41-2.12-2.12zM2 12v1h3v-2H2v1zm17 0v1h3v-2h-3v1zM4.93 19.07l2.12-2.12-1.41-1.41-2.12 2.12 1.41 1.41zm12.02-12.02l2.12-2.12-1.41-1.41-2.12 2.12 1.41 1.41z',
  moon: 'M12 3a9 9 0 109 9c0-.46-.04-.92-.1-1.36a5.389 5.389 0 01-4.4 2.26 5.403 5.403 0 01-3.14-9.8c-.44-.06-.9-.1-1.36-.1z',
  refresh:
    'M17.65 6.35A7.958 7.958 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
  search:
    'M15.5 14h-.79l-.28-.27A6.471 6.471 0 0016 9.5 6.5 6.5 0 109.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
  sparkles:
    'M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8L12 2z',
  lock: 'M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1s3.1 1.39 3.1 3.1v2z',
  check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
  play: 'M8 5v14l11-7z',
  stop: 'M6 6h12v12H6z',
  download: 'M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z',
  copy: 'M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z',
  trash: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
} as const;
