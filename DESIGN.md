---
version: alpha
name: Google-Photos-Toolbox-Darkroom
description: >
  Darkroom / Leica-meets-Linear design system for Google Photos Toolbox: matte
  obsidian canvas (#0A0B0D), elevated slate (#111318), 1px structural hairlines,
  tabular telemetry typography, and a single restrained cobalt signal (#3B82F6).
---

# DESIGN.md — Google Photos Toolbox

## Overview

Google Photos Toolbox is a client-side media indexing, deduplication, and bulk
organization workbench for libraries scaling from 50,000 to 500,000+ items. Its
interface borrows the tonal discipline of an optical darkroom and Leica
instrument housing paired with Linear's structural precision: a matte obsidian
canvas (`{colors.canvas}` `#0A0B0D`), calm elevated trays (`{colors.surface}`
`#111318`), crisp `1px` hairlines (`{colors.hairline}` `#222630`), tabular
monospace numerals for every benchmark and quota figure, and a single restrained
cobalt action cue (`{colors.accent}` `#3B82F6`, `<= 10%` of any viewport).

Every decorative glow, multi-stop gradient text clip, ambient radial blob, and
chrome box-shadow is explicitly banned. Product proof — real 50k/500k tabular
benchmarks, live in-browser execution metrics, and captured Shadow DOM drawer
frames — carries the visual authority.

## Colors

- **Obsidian Canvas** (`{colors.canvas}` — `#0A0B0D`): Default page and drawer
  ground. Flat matte dark without radial color washes or atmospheric blobs.
- **Elevated Darkroom Tray** (`{colors.surface}` — `#111318`): Primary card,
  panel, table wrapper, and extension popup container surface.
- **Recessed Well** (`{colors.surface-recessed}` — `#0E1015`): Benchmark bars,
  code blocks, and metric cells inset one tonal step below `{colors.surface}`.
- **Raised Control** (`{colors.surface-raised}` — `#181B22`): Hover states,
  secondary buttons, and table headers.
- **Ink Primary** (`{colors.ink}` — `#F3F4F6`): Headings, primary labels, and
  active metric numerals.
- **Body Secondary** (`{colors.body}` — `#9CA3AF`): Descriptions, table notes,
  and navigation links.
- **Muted Meta** (`{colors.muted}` — `#6B7280`): Captions, timestamps, and
  axis labels.
- **Hairline** (`{colors.hairline}` — `#222630`) & **Hairline Strong**
  (`{colors.hairline-strong}` — `#2F3542`): `1px` structural borders dividing
  cards, grid tracks, and panels.
- **Cobalt Signal** (`{colors.accent}` — `#3B82F6`) / **Hover**
  (`{colors.accent-hover}` — `#60A5FA`): Single primary accent (`<= 10%` area),
  used strictly on primary actions, active tab underline, and primary benchmark
  bars.
- **Semantic Status** (`{colors.success}` `#10B981`, `{colors.warning}`
  `#D97706`, `{colors.danger}` `#E11D48`): Strictly reserved for measured
  speedups, engineering cautions, and destructive/error indicators.

```yaml
colors:
  primary: "#3B82F6"
  primary-hover: "#60A5FA"
  on-primary: "#FFFFFF"
  accent-soft: "rgba(59, 130, 246, 0.12)"
  canvas: "#0A0B0D"
  surface: "#111318"
  surface-recessed: "#0E1015"
  surface-raised: "#181B22"
  ink: "#F3F4F6"
  body: "#9CA3AF"
  muted: "#6B7280"
  hairline: "#222630"
  hairline-strong: "#2F3542"
  success: "#10B981"
  success-soft: "rgba(16, 185, 129, 0.12)"
  warning: "#D97706"
  warning-soft: "rgba(217, 119, 6, 0.12)"
  danger: "#E11D48"
```

## Typography

Zero `Inter` anywhere in the stack. Narrative headings and interface copy use
`IBM Plex Sans` (falling back to `-apple-system, BlinkMacSystemFont, "Segoe UI",
sans-serif`). All benchmark values, byte counts, RPC ratios, and code snippets
use `JetBrains Mono` / `ui-monospace` with `font-variant-numeric: tabular-nums`.
Extension popups avoid external font network requests to honor Chrome Web Store
zero-remote-code policy.

```yaml
typography:
  display-xl:
    fontFamily: '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: 44px
    fontWeight: 600
    lineHeight: 1.08
    letterSpacing: -0.025em
  display-lg:
    fontFamily: '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: 28px
    fontWeight: 600
    lineHeight: 1.18
    letterSpacing: -0.02em
  heading-md:
    fontFamily: '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: 16px
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: -0.01em
  body-md:
    fontFamily: '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: 0px
  body-sm:
    fontFamily: '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0px
  mono-metric:
    fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
    fontSize: 22px
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: -0.02em
  mono-label:
    fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: 0.02em
```

## Layout

- **Scale**: Strict 4 px / 8 px spatial grid (`4, 8, 12, 16, 20, 24, 32, 48, 64`).
- **Max width**: `1160px` container with `24px` desktop gutters and `16px`
  mobile gutters.
- **Asymmetric Hero**: Left-aligned editorial thesis (`1.18fr`) paired with a
  structured telemetry spec sheet (`0.82fr`), keeping calm negative space around
  the headline and avoiding centered-stack templates.
- **Band Cadence**: Navigation (`56px`) -> Hero + Live Telemetry Spec -> Live
  In-Browser CPU Benchmark -> Deterministic Suite & 500k Scale Switcher ->
  Captured Interface Frames -> Install Matrix -> Architecture & Safety -> Quiet
  Footer.

```yaml
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  xxl: 32px
  section: 56px
```

## Elevation & Depth

Depth is expressed strictly through tonal stepping (`#0A0B0D` -> `#0E1015` ->
`#111318` -> `#181B22`) and `1px` crisp hairlines (`#222630` / `#2F3542`). Zero
blur drop-shadows on cards, zero neon button glows, and zero glowing status
dots.

## Shapes

Architectural sharpness with tight instrument radii: `4px` on badges/tags, `6px`
on buttons, inputs, and tab triggers, `8px` on cards and benchmark containers,
and `10px` on outer screenshot frames.

```yaml
rounded:
  xs: 4px
  sm: 6px
  md: 8px
  lg: 10px
  full: 9999px
```

## Motion & Micro-interaction

Fast, quiet, and interruptible transitions only (`140ms–200ms` with
`cubic-bezier(0.23, 1, 0.32, 1)`). Buttons respond with a subtle `scale(0.98)`
on `:active` and crisp hairline/surface shifts on `:hover`. Zero looping pulses,
zero bounce curves, and full `prefers-reduced-motion: reduce` support.

```yaml
motion:
  state-change:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
  surface-enter:
    duration: 220ms
    delay: 0ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
```

## Voice & Content Strategy

Direct engineering prose in sentence case. Technical metrics preserve exact unit
spacing (`1.91 ms`, `94.5 KiB`, `50,000 items`) with honest caveats around server
RTT and rate limits. Avoid hype adjectives, exclamation marks, or marketing
badges.

## Components

- **Primary Button** (`button-primary`): Solid `{colors.primary}` (`#3B82F6`)
  fill, `{colors.on-primary}` (`#FFFFFF`), `6px` radius, `38px`–`42px` height,
  zero outer shadow glow.
- **Secondary Button** (`button-secondary`): `{colors.surface-raised}` fill
  with `1px solid {colors.hairline-strong}`, `{colors.ink}` label.
- **Telemetry Spec Card** (`telemetry-card`): `{colors.surface}` container,
  `1px solid {colors.hairline}`, `2x2` hairline-separated cells with
  `tabular-nums` monospace values.
- **Install Matrix Tabs** (`install-tabs`): Accessible `role="tablist"` with a
  solid `2px` cobalt bottom indicator border (never color alone) and `hidden`
  panels.
- **Extension Popup** (`extension-popup`): `300px` darkroom card matching
  `#0A0B0D` ground, `#111318` status well, crisp monochrome emblem mark, flat
  cobalt primary button, and zero remote assets or inline handlers.

```yaml
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.sm}"
    padding: "10px 16px"
  button-secondary:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "10px 16px"
  telemetry-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "{spacing.xl}"
```

## Do's and Don'ts

### Do
- Keep `{colors.canvas}` (`#0A0B0D`) and `{colors.surface}` (`#111318`) flat
  and matte with `1px` hairlines.
- Format every latency, speedup, and item count in monospace `tabular-nums`.
- Keep interactive selectors (`#demo-status-pill`, `#run-live-bench-btn`,
  `.tab-btn`, `#hero-launch-btn`, `#status-dot`, `#primary-btn`) stable.

### Don't
- Don't use `Inter`, radial background blobs, `.gradient-text`, or neon button
  box-shadows.
- Don't add `box-shadow` glows to `.eyebrow-dot` or popup status indicators.
- Don't dump inline `shields.io` badge bars or bright yellow `#FFDD00` buttons
  into the footer.
