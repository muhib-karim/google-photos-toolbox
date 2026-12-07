/**
 * Isolated Shadow DOM stylesheet for Google Photos Toolbox.
 *
 * - Zero leakage to or from photos.google.com
 * - Dark obsidian/zinc palette with #4f8cff accent + [data-theme="light"] override
 * - Desktop (>= 768px): centered 94vw (max 1240px) x 88vh split-pane command drawer
 * - Mobile (< 768px or coarse pointer): slide-up bottom sheet, safe-area padding,
 *   horizontal scrollable tabs, sticky bottom action bar, >= 44px touch targets
 */
export const TOOLBOX_CSS = `
:host {
  all: initial;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, "Helvetica Neue", Arial, sans-serif;
  font-size: 14px;
  line-height: 1.45;
  color-scheme: dark;
  --gptb-bg: #0c0e14;
  --gptb-surface: #131722;
  --gptb-surface-2: #1a2030;
  --gptb-surface-3: #232b3e;
  --gptb-border: rgba(255, 255, 255, 0.09);
  --gptb-border-strong: rgba(255, 255, 255, 0.18);
  --gptb-text: #f3f5f9;
  --gptb-text-muted: #98a2b8;
  --gptb-text-soft: #6f7a92;
  --gptb-accent: #4f8cff;
  --gptb-accent-hover: #3b78f5;
  --gptb-accent-soft: rgba(79, 140, 255, 0.16);
  --gptb-success: #34d399;
  --gptb-success-soft: rgba(52, 211, 153, 0.14);
  --gptb-warn: #fbbf24;
  --gptb-warn-soft: rgba(251, 191, 36, 0.14);
  --gptb-danger: #fb7185;
  --gptb-danger-soft: rgba(251, 113, 133, 0.14);
  --gptb-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
  --gptb-radius: 14px;
  --gptb-radius-sm: 10px;
  --gptb-radius-pill: 999px;
  --gptb-backdrop: rgba(4, 6, 12, 0.72);
  --gptb-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
}

.gptb-root[data-theme="light"] {
  color-scheme: light;
  --gptb-bg: #f6f8fc;
  --gptb-surface: #ffffff;
  --gptb-surface-2: #eef2f9;
  --gptb-surface-3: #e2e8f4;
  --gptb-border: rgba(15, 23, 42, 0.1);
  --gptb-border-strong: rgba(15, 23, 42, 0.2);
  --gptb-text: #0f172a;
  --gptb-text-muted: #475569;
  --gptb-text-soft: #64748b;
  --gptb-accent: #2563eb;
  --gptb-accent-hover: #1d4ed8;
  --gptb-accent-soft: rgba(37, 99, 235, 0.12);
  --gptb-success: #059669;
  --gptb-success-soft: rgba(5, 150, 105, 0.12);
  --gptb-warn: #d97706;
  --gptb-warn-soft: rgba(217, 119, 6, 0.12);
  --gptb-danger: #e11d48;
  --gptb-danger-soft: rgba(225, 29, 72, 0.12);
  --gptb-shadow: 0 24px 64px rgba(15, 23, 42, 0.22);
  --gptb-backdrop: rgba(15, 23, 42, 0.45);
}

*, *::before, *::after {
  box-sizing: border-box;
}

[hidden] {
  display: none !important;
}

.gptb-root {
  color: var(--gptb-text);
  font-family: inherit;
  font-size: 14px;
  line-height: 1.45;
}

/* Floating Action Pill */
#gptb-fab {
  position: fixed;
  right: max(18px, env(safe-area-inset-right));
  bottom: max(18px, env(safe-area-inset-bottom));
  z-index: 2147483640;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  min-width: 44px;
  padding: 0 16px;
  border-radius: var(--gptb-radius-pill);
  border: 1px solid var(--gptb-border-strong);
  background: linear-gradient(135deg, #1a2338 0%, #0f1422 100%);
  color: #f8fafc;
  font-weight: 600;
  font-size: 13px;
  letter-spacing: 0.01em;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(79, 140, 255, 0.25);
  cursor: pointer;
  user-select: none;
  touch-action: none;
  transition: transform 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
}

#gptb-fab:hover {
  transform: translateY(-2px);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(79, 140, 255, 0.55);
}

#gptb-fab:active {
  transform: scale(0.97);
}

#gptb-fab .gptb-fab-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--gptb-accent);
  box-shadow: 0 0 8px var(--gptb-accent);
}

#gptb-fab.is-busy .gptb-fab-dot {
  background: var(--gptb-warn);
  box-shadow: 0 0 8px var(--gptb-warn);
}

/* Modal Backdrop & Shell */
.gptb-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2147483645;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--gptb-backdrop);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  padding: 16px;
}

.gptb-backdrop[hidden] {
  display: none !important;
}

.gptb-drawer {
  width: 94vw;
  max-width: 1240px;
  height: 88vh;
  max-height: 920px;
  display: flex;
  flex-direction: column;
  background: var(--gptb-bg);
  color: var(--gptb-text);
  border: 1px solid var(--gptb-border-strong);
  border-radius: 18px;
  box-shadow: var(--gptb-shadow);
  overflow: hidden;
}

/* Header */
.gptb-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  background: var(--gptb-surface);
  border-bottom: 1px solid var(--gptb-border);
  flex-shrink: 0;
}

.gptb-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.gptb-brand-icon {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: grid;
  place-items: center;
  background: linear-gradient(135deg, var(--gptb-accent), #7c5cff);
  color: #ffffff;
  flex-shrink: 0;
}

.gptb-brand-title {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.gptb-brand-meta {
  font-size: 11px;
  color: var(--gptb-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gptb-header-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.gptb-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 12px;
  border-radius: var(--gptb-radius-pill);
  background: var(--gptb-surface-2);
  border: 1px solid var(--gptb-border);
  font-size: 12px;
  font-weight: 500;
  color: var(--gptb-text-muted);
  max-width: 280px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gptb-status-pill[data-state="busy"] {
  border-color: var(--gptb-warn);
  color: var(--gptb-warn);
  background: var(--gptb-warn-soft);
}

.gptb-status-pill[data-state="ready"] {
  border-color: rgba(52, 211, 153, 0.35);
  color: var(--gptb-success);
}

.gptb-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}

.gptb-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--gptb-radius-pill);
  font-size: 11px;
  font-weight: 600;
  background: var(--gptb-surface-3);
  color: var(--gptb-text-muted);
  border: 1px solid var(--gptb-border);
  white-space: nowrap;
  flex-shrink: 0;
}

.gptb-badge-accent {
  background: var(--gptb-accent-soft);
  color: var(--gptb-accent);
  border-color: rgba(79, 140, 255, 0.3);
}

.gptb-badge-success {
  background: var(--gptb-success-soft);
  color: var(--gptb-success);
  border-color: rgba(52, 211, 153, 0.35);
}

.gptb-badge-warn {
  background: var(--gptb-warn-soft);
  color: var(--gptb-warn);
  border-color: rgba(251, 191, 36, 0.35);
}

.gptb-badge-danger {
  background: var(--gptb-danger-soft);
  color: var(--gptb-danger);
  border-color: rgba(251, 113, 133, 0.35);
}

/* Split-Pane Body (Desktop) */
.gptb-body {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.gptb-sidebar {
  width: 220px;
  flex-shrink: 0;
  background: var(--gptb-surface);
  border-right: 1px solid var(--gptb-border);
  padding: 14px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
}

.gptb-nav-btn {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  border-radius: var(--gptb-radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--gptb-text-muted);
  font-size: 13.5px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  white-space: nowrap;
}

.gptb-nav-btn:hover {
  background: var(--gptb-surface-2);
  color: var(--gptb-text);
}

.gptb-nav-btn[aria-selected="true"] {
  background: var(--gptb-accent-soft);
  color: var(--gptb-accent);
  border-color: rgba(79, 140, 255, 0.32);
  font-weight: 600;
}

.gptb-nav-badge {
  margin-left: auto;
  padding: 1px 7px;
  border-radius: var(--gptb-radius-pill);
  font-size: 11px;
  font-weight: 700;
  background: var(--gptb-accent);
  color: #ffffff;
}

.gptb-workspace {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.gptb-scroll-area {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 20px 28px;
}

.gptb-tab-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.gptb-tab-panel[hidden] {
  display: none !important;
}

/* Sticky Action Footer Bar */
.gptb-footer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 18px;
  background: var(--gptb-surface);
  border-top: 1px solid var(--gptb-border);
  flex-shrink: 0;
}

.gptb-progress-wrap {
  display: flex;
  flex-direction: column;
  gap: 5px;
  flex: 1;
  min-width: 0;
}

.gptb-progress-meta {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
  color: var(--gptb-text-muted);
}

.gptb-progress-track {
  width: 100%;
  height: 7px;
  border-radius: var(--gptb-radius-pill);
  background: var(--gptb-surface-3);
  overflow: hidden;
}

.gptb-progress-fill {
  height: 100%;
  width: 0%;
  border-radius: var(--gptb-radius-pill);
  background: linear-gradient(90deg, var(--gptb-accent), #60a5fa);
  transition: width 0.2s ease;
}

/* Buttons */
.gptb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 40px;
  min-width: 40px;
  padding: 8px 14px;
  border-radius: var(--gptb-radius-sm);
  border: 1px solid var(--gptb-border-strong);
  background: var(--gptb-surface-2);
  color: var(--gptb-text);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, transform 0.1s ease;
  white-space: nowrap;
}

.gptb-btn:hover:not(:disabled) {
  background: var(--gptb-surface-3);
}

.gptb-btn:active:not(:disabled) {
  transform: scale(0.98);
}

.gptb-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.gptb-btn-sm {
  min-height: 36px;
  padding: 6px 10px;
  font-size: 12px;
}

.gptb-btn-icon {
  padding: 0;
  width: 40px;
  height: 40px;
}

.gptb-btn-primary {
  background: var(--gptb-accent);
  border-color: var(--gptb-accent);
  color: #ffffff;
}

.gptb-btn-primary:hover:not(:disabled) {
  background: var(--gptb-accent-hover);
  border-color: var(--gptb-accent-hover);
}

.gptb-btn-warn {
  background: var(--gptb-warn-soft);
  border-color: rgba(251, 191, 36, 0.45);
  color: var(--gptb-warn);
}

.gptb-btn-danger {
  background: var(--gptb-danger);
  border-color: var(--gptb-danger);
  color: #ffffff;
}

.gptb-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--gptb-text-muted);
}

.gptb-btn-ghost:hover:not(:disabled) {
  background: var(--gptb-surface-2);
  color: var(--gptb-text);
}

button:focus-visible,
input:focus-visible,
select:focus-visible,
textarea:focus-visible {
  outline: 2px solid var(--gptb-accent);
  outline-offset: 2px;
}

/* Cards & Sections */
.gptb-card {
  background: var(--gptb-surface);
  border: 1px solid var(--gptb-border);
  border-radius: var(--gptb-radius);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.gptb-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.gptb-card-title {
  font-size: 14.5px;
  font-weight: 700;
  margin: 0;
}

.gptb-card-sub {
  font-size: 12.5px;
  color: var(--gptb-text-muted);
  margin: 0;
}

.gptb-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.gptb-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.gptb-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.gptb-grid-4 {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.gptb-grid-5 {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
}

/* Metric Cards */
.gptb-metric {
  background: var(--gptb-surface-2);
  border: 1px solid var(--gptb-border);
  border-radius: var(--gptb-radius-sm);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.gptb-metric-label {
  font-size: 11.5px;
  color: var(--gptb-text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gptb-metric-value {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.gptb-metric-sub {
  font-size: 12px;
  color: var(--gptb-text-soft);
}

/* Form Controls */
.gptb-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.gptb-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--gptb-text-muted);
}

.gptb-input,
.gptb-select {
  width: 100%;
  min-height: 40px;
  padding: 8px 11px;
  border-radius: var(--gptb-radius-sm);
  border: 1px solid var(--gptb-border-strong);
  background: var(--gptb-bg);
  color: var(--gptb-text);
  font-family: inherit;
  font-size: 13.5px;
}

.gptb-input::placeholder {
  color: var(--gptb-text-soft);
}

.gptb-checkbox-row {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  cursor: pointer;
  user-select: none;
  font-size: 13.5px;
}

.gptb-checkbox-row input[type="checkbox"] {
  width: 20px;
  height: 20px;
  accent-color: var(--gptb-accent);
  cursor: pointer;
  flex-shrink: 0;
}

/* Source Pills */
.gptb-pill-group {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.gptb-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 40px;
  padding: 7px 13px;
  border-radius: var(--gptb-radius-pill);
  border: 1px solid var(--gptb-border-strong);
  background: var(--gptb-surface-2);
  color: var(--gptb-text-muted);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.gptb-pill-btn[aria-pressed="true"] {
  background: var(--gptb-accent-soft);
  color: var(--gptb-accent);
  border-color: var(--gptb-accent);
}

.gptb-pill-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

/* Banners */
.gptb-banner {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--gptb-radius-sm);
  border: 1px solid var(--gptb-border);
  background: var(--gptb-surface-2);
  font-size: 13px;
}

.gptb-banner-info {
  border-color: rgba(79, 140, 255, 0.35);
  background: var(--gptb-accent-soft);
}

.gptb-banner-warn {
  border-color: rgba(251, 191, 36, 0.45);
  background: var(--gptb-warn-soft);
}

.gptb-banner-danger {
  border-color: rgba(251, 113, 133, 0.5);
  background: var(--gptb-danger-soft);
}

.gptb-banner-success {
  border-color: rgba(52, 211, 153, 0.4);
  background: var(--gptb-success-soft);
}

.gptb-banner > .gptb-row {
  flex-shrink: 0;
  flex-wrap: nowrap;
}

[data-role="preview-summary"] .gptb-card-header {
  margin-top: 10px;
}

/* Album Picker */
.gptb-album-picker {
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--gptb-surface-2);
  border: 1px solid var(--gptb-border);
  border-radius: var(--gptb-radius-sm);
  padding: 12px;
}

.gptb-album-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
  padding-right: 4px;
}

.gptb-album-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--gptb-border);
  background: var(--gptb-surface);
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}

.gptb-album-item.is-selected {
  border-color: var(--gptb-accent);
  background: var(--gptb-accent-soft);
}

.gptb-album-item input[type="checkbox"] {
  width: 20px;
  height: 20px;
  accent-color: var(--gptb-accent);
  flex-shrink: 0;
}

.gptb-album-title {
  font-size: 13px;
  font-weight: 600;
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gptb-album-meta {
  font-size: 11.5px;
  color: var(--gptb-text-muted);
  white-space: nowrap;
}

/* Preview Grid & Similarity Clusters */
.gptb-preview-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 10px;
}

.gptb-media-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border-radius: var(--gptb-radius-sm);
  border: 1px solid var(--gptb-border);
  background: var(--gptb-surface-2);
  cursor: pointer;
  transition: border-color 0.14s ease;
}

.gptb-media-card.is-selected {
  border-color: var(--gptb-accent);
  box-shadow: inset 0 0 0 1px var(--gptb-accent);
}

.gptb-media-thumb {
  width: 100%;
  aspect-ratio: 4 / 3;
  border-radius: 7px;
  background: var(--gptb-surface-3);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
}

.gptb-media-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.gptb-media-title {
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gptb-media-meta {
  font-size: 11px;
  color: var(--gptb-text-muted);
  display: flex;
  justify-content: space-between;
  gap: 6px;
}

.gptb-cluster-card {
  border: 1px solid var(--gptb-border-strong);
  border-radius: var(--gptb-radius);
  background: var(--gptb-surface-2);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.gptb-cluster-items {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 8px;
}

/* Smart Recipes */
.gptb-recipe-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 14px;
  border-radius: var(--gptb-radius-sm);
  border: 1px solid var(--gptb-border);
  background: var(--gptb-surface-2);
  color: var(--gptb-text);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, transform 0.14s ease, background 0.14s ease;
}

.gptb-recipe-card:hover {
  border-color: var(--gptb-accent);
  background: var(--gptb-surface-3);
  transform: translateY(-1px);
}

.gptb-recipe-title {
  font-size: 13.5px;
  font-weight: 700;
}

.gptb-recipe-desc {
  font-size: 12px;
  color: var(--gptb-text-muted);
}

/* Action Cards */
.gptb-action-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(185px, 1fr));
  gap: 8px;
}

.gptb-action-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  min-height: 54px;
  padding: 10px 12px;
  border-radius: var(--gptb-radius-sm);
  border: 1px solid var(--gptb-border);
  background: var(--gptb-surface-2);
  color: var(--gptb-text);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}

.gptb-action-btn:hover {
  background: var(--gptb-surface-3);
}

.gptb-action-btn[aria-pressed="true"] {
  border-color: var(--gptb-accent);
  background: var(--gptb-accent-soft);
}

.gptb-action-btn[data-destructive="true"][aria-pressed="true"] {
  border-color: var(--gptb-danger);
  background: var(--gptb-danger-soft);
}

.gptb-action-name {
  font-size: 13px;
  font-weight: 600;
}

.gptb-action-cat {
  font-size: 11px;
  color: var(--gptb-text-muted);
}

/* RingLog Console */
.gptb-log-console {
  font-family: var(--gptb-mono);
  font-size: 12px;
  line-height: 1.5;
  background: #080a0f;
  color: #dbe4f3;
  border: 1px solid var(--gptb-border);
  border-radius: var(--gptb-radius-sm);
  padding: 10px 12px;
  height: 280px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.gptb-root[data-theme="light"] .gptb-log-console {
  background: #0f172a;
  color: #e2e8f0;
}

.gptb-log-line {
  display: flex;
  gap: 8px;
  word-break: break-word;
}

.gptb-log-ts {
  color: #64748b;
  flex-shrink: 0;
}

.gptb-log-lvl {
  font-weight: 700;
  text-transform: uppercase;
  min-width: 58px;
  flex-shrink: 0;
}

.gptb-log-line[data-level="info"] .gptb-log-lvl { color: #60a5fa; }
.gptb-log-line[data-level="success"] .gptb-log-lvl { color: #34d399; }
.gptb-log-line[data-level="warn"] .gptb-log-lvl { color: #fbbf24; }
.gptb-log-line[data-level="error"] .gptb-log-lvl { color: #fb7185; }
.gptb-log-line[data-level="debug"] .gptb-log-lvl { color: #94a3b8; }

/* Top largest table list */
.gptb-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.gptb-list-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--gptb-surface-2);
  border: 1px solid var(--gptb-border);
  font-size: 12.5px;
}

.gptb-truncate {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Quota Forecast Chart & Library Health Score */
.gptb-chart-wrap {
  background: var(--gptb-surface-2);
  border: 1px solid var(--gptb-border);
  border-radius: var(--gptb-radius-sm);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-x: auto;
}

.gptb-chart-svg {
  width: 100%;
  height: auto;
  min-height: 84px;
  max-height: 112px;
  display: block;
}

.gptb-chart-bar {
  fill: var(--gptb-accent);
  transition: opacity 0.14s ease;
}

.gptb-chart-bar:hover {
  opacity: 0.82;
}

.gptb-chart-axis {
  stroke: var(--gptb-border-strong);
  stroke-width: 1;
}

.gptb-chart-label {
  fill: var(--gptb-text-muted);
  font-size: 10px;
  font-family: inherit;
}

.gptb-health-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.gptb-health-row {
  display: grid;
  grid-template-columns: minmax(115px, 175px) 1fr auto;
  align-items: center;
  gap: 10px;
  font-size: 12px;
}

.gptb-health-label {
  color: var(--gptb-text-muted);
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gptb-health-bar {
  width: 100%;
  height: 8px;
  border-radius: var(--gptb-radius-pill);
  background: var(--gptb-surface-3);
  overflow: hidden;
}

.gptb-health-bar-fill {
  height: 100%;
  border-radius: var(--gptb-radius-pill);
  background: var(--gptb-accent);
  transition: width 0.2s ease;
}

.gptb-health-bar-fill[data-status="good"] {
  background: var(--gptb-success);
}

.gptb-health-bar-fill[data-status="warn"] {
  background: var(--gptb-warn);
}

.gptb-health-bar-fill[data-status="critical"] {
  background: var(--gptb-danger);
}

.gptb-health-val {
  font-family: var(--gptb-mono);
  font-size: 11.5px;
  color: var(--gptb-text-muted);
  min-width: 42px;
  text-align: right;
}

/* Pro Tools Textarea */
.gptb-pro-textarea {
  min-height: 110px;
  resize: vertical;
  font-family: var(--gptb-mono);
  font-size: 12px;
  line-height: 1.45;
}

/* Mobile & Coarse Pointer Responsive Layout */
@media (max-width: 767px), (pointer: coarse) {
  .gptb-backdrop {
    align-items: flex-end;
    padding: 0;
  }

  .gptb-drawer {
    width: 100vw;
    max-width: 100vw;
    height: 94vh;
    height: 94dvh;
    max-height: none;
    border-radius: 18px 18px 0 0;
    border-left: none;
    border-right: none;
    border-bottom: none;
    padding-top: env(safe-area-inset-top);
  }

  .gptb-header {
    padding: 10px 14px;
  }

  .gptb-status-pill {
    display: none;
  }

  .gptb-body {
    flex-direction: column;
  }

  .gptb-sidebar {
    width: 100%;
    flex-direction: row;
    overflow-x: auto;
    overflow-y: hidden;
    border-right: none;
    border-bottom: 1px solid var(--gptb-border);
    padding: 8px 10px;
    gap: 6px;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }

  .gptb-sidebar::-webkit-scrollbar {
    display: none;
  }

  .gptb-nav-btn {
    width: auto;
    flex-shrink: 0;
    min-height: 44px;
    padding: 8px 12px;
  }

  .gptb-scroll-area {
    padding: 14px 14px 24px;
  }

  .gptb-grid-2 {
    grid-template-columns: 1fr;
  }

  .gptb-grid-3,
  .gptb-grid-4,
  .gptb-grid-5 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .gptb-preview-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  .gptb-media-card {
    padding: 7px;
    gap: 5px;
  }

  .gptb-media-thumb {
    aspect-ratio: 16 / 10;
  }

  .gptb-banner > .gptb-row {
    flex-wrap: wrap;
  }

  .gptb-footer-bar {
    position: sticky;
    bottom: 0;
    padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
  }

  /* Guarantee >= 44px touch targets on mobile/touch devices */
  .gptb-btn,
  .gptb-btn-sm,
  .gptb-btn-icon,
  .gptb-pill-btn,
  .gptb-checkbox-row,
  .gptb-album-item,
  .gptb-input,
  .gptb-select {
    min-height: 44px;
    min-width: 44px;
  }

  .gptb-checkbox-row input[type="checkbox"],
  .gptb-album-item input[type="checkbox"],
  .gptb-media-card input[type="checkbox"] {
    width: 24px;
    height: 24px;
  }

  .gptb-health-row {
    grid-template-columns: 1fr auto;
    gap: 6px;
  }

  .gptb-health-bar {
    grid-column: 1 / -1;
    order: 3;
  }

  .gptb-pro-textarea {
    min-height: 120px;
    font-size: 13px;
  }
}
`;
