---
version: 3.0
name: Google-Photos-Toolbox-Optical-Obsidian
description: >
  Optical Obsidian design system for Google Photos Toolbox: photographic midnight
  canvas (#0c0e14), stepped slate trays (#111520 / #161c2b), signature 4-petal
  chromatic aperture mark, self-hosted Plus Jakarta Sans + JetBrains Mono
  typography, and crisp WCAG AA+ contrast across web, privacy policy, and MV3 popup.
---

# DESIGN.md: Google Photos Toolbox

## Overview

Google Photos Toolbox is a client-side media indexing, deduplication, and bulk
organization workbench for libraries scaling from 50,000 to 500,000+ items. Its
**Optical Obsidian** visual system unites the GitHub Pages showcase (`docs/index.html`),
Privacy Policy (`docs/privacy.html`), extension popup
(`src/platforms/extension-chromium/popup.html`), and Shadow DOM drawer/FAB
(`src/ui/styles.ts`, `src/ui/app.ts`, `src/ui/dom-helpers.ts`, including the 2px
spectrum drawer rim and 4-petal chromatic aperture brand mark) around one coherent
identity:

- **Signature 4-Petal Chromatic Aperture Mark**: Restored `docs/assets/brand/logo.svg`
  (cobalt, emerald, amber, rose petals orbiting a precision darkroom lens hub) used in
  header, hero workbench stage, footer, and inline inside extension popups.
- **Midnight Obsidian Surface Hierarchy**: Grounded on `#0c0e14` (`--bg`) with
  tonal stepping to `#080a0f` (`--bg-recessed`), `#111520` (`--surface`),
  `#161c2b` (`--surface-2`), and `#1e2639` (`--surface-3`).
- **Self-Hosted 2-Font Typography**: Variable Latin WOFF2 files stored locally in
  `docs/assets/fonts/` (`Plus Jakarta Sans` and `JetBrains Mono`) so pages render with
  crisp web typography and zero external font requests.
- **Monumental Hero + Live Interactive Stage**: Centered display headline leading into
  the full-width interactive 50k sandbox stage framed by a 2px four-petal spectrum rim.

## Colors

```yaml
colors:
  bg: "#0c0e14"
  bg-recessed: "#080a0f"
  surface: "#111520"
  surface-2: "#161c2b"
  surface-3: "#1e2639"
  border: "rgba(255, 255, 255, 0.09)"
  border-strong: "rgba(255, 255, 255, 0.16)"
  text: "#f5f7fb"
  text-secondary: "#c4ccdc"
  muted: "#9aa6bc"
  accent: "#2563eb"
  accent-hover: "#1d4ed8"
  accent-text: "#7cb3ff"
  cta-bg: "#f5f7fb"
  cta-text: "#0c0e14"
  success: "#34d399"
  warn: "#fbbf24"
  rose: "#fb7185"
```

All text and button pairings target WCAG AA+ (`>= 4.5:1` for body text and solid
button labels) against opaque `background-color` surfaces.

## Typography

- **Showcase & Privacy Pages**: Self-hosted `'Plus Jakarta Sans'` (`400..800`) and
  `'JetBrains Mono'` (`400..600`, `tabular-nums`) with zero third-party requests.
- **3-Size Body Discipline** below the hero:
  - `--text-heading`: `clamp(1.5rem, 2.8vw, 2.25rem)` (`<h2>`)
  - `--text-body`: `1rem` (prose, lists, `<h3>` via weight `600`, primary controls)
  - `--text-sm`: `0.875rem` (captions, tables, inline code, footer metadata)
- **Extension Popup**: Native system UI sans stack with zero remote assets to satisfy
  Chrome Web Store and Mozilla AMO zero-remote-code checks.

## Layout & Ergonomics

- Borderless sticky navigation bleeding over subtle top-horizon dot-grid lighting at
  `y = 0`, transitioning cleanly to frosted obsidian (`rgba(12, 14, 20, 0.92)`) on scroll.
- Zero pre-heading eyebrow kickers, decorative pill clusters, or nested card-in-card
  borders; sections divide cleanly using `1px` hairlines and whitespace.
- Responsive single-column collapse below `960px`, `44px x 44px` minimum interactive
  touch targets on touch/mobile viewports, logical RTL CSS properties, 200% root font
  scaling safety, and `@media (prefers-reduced-motion: reduce)` parity.

## Stability Contracts

- Keep interactive selectors (`#demo-status-pill`, `#nav-launch-btn`, `#hero-launch-btn`,
  `#hero-mobile-btn`, `#mobile-preview-bar`, `#exit-mobile-preview-btn`,
  `#run-live-bench-btn`, `#live-bench-status`, `#live-filter-speedup`, `#live-mih-speedup`,
  `#live-log-speedup`, `.tab-btn.install-tab-btn`, `#tab-*`, `#bookmarklet-loader-code`,
  `#copy-bookmarklet-btn`, `#status-dot`, `#status-text`, `#primary-btn`) stable across
  updates.
- Keep `docs/privacy.html` script-free (`<script` forbidden) with `--bg: #0c0e14` and
  all Chrome Web Store Limited Use disclosures intact.
