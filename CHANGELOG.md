# Changelog

All notable changes to **Google Photos Toolbox** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [2.0.1] - 2026-12-08

### Fixed — Live `photos.google.com` Production Audit Hardening
- **Firefox Desktop & Android MV3 Native `world: "MAIN"` (`src/platforms/extension-firefox/manifest.json`)**: Upgraded Firefox `.xpi` (`strict_min_version: "128.0"` for `gecko` & `gecko_android`) from `bridge.js` + `<script src="moz-extension://...">` (which live `photos.google.com`'s `'strict-dynamic'` CSP blocks) to Firefox 128+ native MV3 `content_scripts[].world = "MAIN"` and `permissions: ["activeTab", "scripting"]`, removing `bridge.js` and `web_accessible_resources` completely.
- **CSP-Nonce + Cached Trusted Types Bookmarklet Loader (`scripts/build.mjs`)**: Updated the 1-tap `bookmarklet-loader.txt` (432 bytes) to copy the live page's script nonce via IDL `document.scripts[i].nonce` and cache its Trusted Types policy (`window.__gptbTT`), passing Google Photos' exact live dual CSP (`script-src 'nonce-...' 'strict-dynamic'` + `require-trusted-types-for 'script'`) cleanly on first and repeat taps across Chromium, Firefox, and WebKit.
- **Real Google Photos E7 Fixed-Point GPS Coordinate Normalization (`src/engine/geo.ts`)**: Real Google Photos `lcxiM` and `fDcn4b` responses encode GPS coordinates as E7 integers (`[407127752, -740059728]` for NYC). Added shared pairwise `normalizeGeoCoordinates()` across Migration Bridge (Immich / PhotoPrism / ExifTool / CSV / JSON), Takeout Reconciler (`hasValidCloudGps`), Metadata CSV export, Duplicate Merge, Quota Forecast health score, and Single-Pass Filters so 100% of real geotagged Google Photos items are preserved accurately (including near-equator E7 coordinates).
- **Userscript Sandbox Event Bridging (`src/ui/app.ts`)**: Bound `gptb:toggle` and `keydown` listeners across both `getPageWindow()` (`unsafeWindow`) and sandbox `window` with clean teardown in `destroy()`, ensuring DevTools/page `window.dispatchEvent(new CustomEvent('gptb:toggle'))` toggles the drawer inside Tampermonkey/Violentmonkey sandboxes.
- **Multiplexed `batchexecute` Automatic Single-RPC Degradation (`src/api/batchexecute.ts`)**: Added an automatic single-RPC safety net in `executeBatchChunk` so if Google ever returns `HTTP 400`, untagged `'generic'` envelopes, or unresolved failures on a multi-call multiplexed batch, remaining calls seamlessly fall back to canonical individual single-RPC `request()` calls with full per-item error isolation.
- **Concurrency-Safe Atomic Extension Staging (`scripts/build.mjs`)**: Built extension archives inside per-PID staging directories before atomic mirroring so parallel test workers never collide on `dist/extension-*` directories.

---

## [2.0.0] - 2026-12-08

### Added — Pro Toolbox Expansion (6 Pillars)
- **Migration Bridge (`src/engine/migration-bridge.ts`)**: Export the local IndexedDB index as an **Immich v1 Migration Manifest** (plus zero-dep Node 22+ `immich-sync-albums.mjs` companion script), **PhotoPrism / ExifTool `-json=` sidecar bundle** (with basename & leading-`-` CLI-spoofing guards), or **OWASP formula-safe Portable CSV/JSON**, backed by a live Pre-Flight Completeness Meter.
- **Takeout Reconciliation (`src/engine/takeout-reconciler.ts`)**: Auto-detect and ingest 5 real-world formats (`exiftool -json` from `google-takeout-metadata-fixer`, Google Takeout `.supplemental-metadata.json` sidecars with localized `-edited` / `(N)` matching, fixer JSON, fixer CSV, and `gptk-date-restorer` tuples), diff local corrected dates against cloud dates with ambiguity protection (both cloud-side and many-to-one input collisions), and batch-fix mismatches via 20× multiplexed `DaSgWe` + `AQNOFd` RPCs with 1-Item Canary mode and local store reconciliation.
- **Non-Lossy Duplicate Merge with Metadata Union (`src/engine/duplicate-merger.ts`)**: Plan and apply loser-to-winner metadata union (captions via `fill-missing` or `concat-unique`, favorite promotion, private & shared album membership union with persisted `isShared`, optional earliest taken-date inheritance, and honest GPS export notes) **strictly before** trashing losers — guaranteeing zero losers are trashed if any metadata write fails or if a loser shares a winner's `dedupKey`.
- **Quota Forecasting & Library Health Score (`src/engine/quota-forecast.ts`)**: 12-month UTC burn-rate time series + pure-SVG Dashboard chart, accelerating/steady/decelerating trend classification, projected fill date & days until full, dynamic Smart Recipe recommendations ranked by reclaimable GB and **`+months runway`**, and a 5-dimension **Library Health Score (0–100, Grade A–F)**.
- **Partner & Shared-Library Quota Audit (`src/engine/shared-audit.ts`)**: Detect invisible quota hogs across shared albums and partner-shared saves with zero cross-album double counting, per-album breakdown, conservative Storage-Saver reclaim estimator, 1-click Filter & Preview drill-down, and formula-safe CSV export.
- **Chrome Web Store & Firefox AMO Production Submission Pack**: Least-privilege MV3 manifests (`activeTab`, `scripting`, `16/32/48/128` PNG icons, `minimum_chrome_version: "111"`, ≤ 132-char description), hosted Privacy Policy (`docs/privacy.html`, `docs/PRIVACY_POLICY.md`), copy-paste store submission guide (`docs/CHROME_WEB_STORE.md`), exact 1× 24-bit RGB promotional tiles (`docs/assets/store/cws-*.png`), and automated policy test suite (`tests/cws-policy.test.ts`).
- **Dedicated `Pro Tools` Shadow DOM Tab (`src/ui/components/pro-tools-panel.ts`)** & **Formal ISTQB Master Test Plan (`docs/TEST_PLAN.md`)**: 212 Vitest tests across 13 suites (EP, BVA, Decision Tables, State Transitions, Full-Stack Core Integration, CWS Policy Compliance) + 61 multi-engine real browser E2E checks (Chromium 134 + MV3, Firefox 135, WebKit 18.4) + 10-check 100k scale stress test.

### Fixed & Hardened (Independent ISTQB Security Audit)
- Guarded `executeDuplicateMerge` against trashing losers that share a kept winner's `dedupKey` (`P0-1`), and persisted `missingAlbumIsShared` per cluster plan (`P1-5`).
- Fixed `parseTimezoneOffsetString` so signed second-based offsets (`-14400`, `-18000`, `-28800`) never collide with `±HH:MM` regex parsing (`P0-2`), added many-to-one Takeout input collision downgrade to `ambiguous` (`P1-1`), fixed `toleranceSec === 0` / `NaN` (`P1-2`), wired `isActive` cancellation into `DateRestorerEngine.testOneItem` (`P1-4`), and switched description backfill confirmation to fail-closed `res?.ok === true` (`P1-7`).
- Hardened `buildImmichAlbumSyncScript` against `*/` comment breakout and `sanitizeExifSourceFile` against `../` path traversal (`P1-3`), and enforced ECMAScript `MAX_VALID_DATE_MS` bounds across `duplicate-merger.ts` and `quota-forecast.ts` (`P1-6`).
- Improved mobile tab scroll-centering and scroll-top reset on tab switch in `src/ui/app.ts`, non-wrapping `.gptb-badge` pills, and 5-column desktop Migration pre-flight stats.

---

## [1.1.0] - 2026-12-08

### Added
- **Multi-browser Playwright E2E suite** (`tests/e2e/playwright.spec.mjs`) verified across **Chromium, Firefox, and WebKit** — testing the 50k showcase sandbox, mobile touch viewport (`390×844`), strict Trusted Types CSP + real browser IndexedDB persistence across reloads, live SPA `/lockedfolder` unlock, bookmarklet auto-open, and unpacked Chromium MV3 `--load-extension` injection.
- **Dual-architecture benchmarks (x86_64 + ARM64)** and 100k-item stress benchmarking (`tests/e2e/stress-100k.mjs`) for reproducible cross-hardware verification.
- **Real desktop & mobile screenshots** and studio brand kit generation (`scripts/render-brand.mjs`).
- **Complete user & contributor documentation**: plain-English multi-platform [Install Guide](docs/INSTALL.md), [Troubleshooting & FAQ](docs/TROUBLESHOOTING.md), [Contributing Guide](CONTRIBUTING.md), [Changelog](CHANGELOG.md), `.github/dependabot.yml`, and structured GitHub issue templates.

### Changed
- **Ponytail lean refactor** streamlining repository ergonomics, documentation clarity, and Desktop + Mobile 60-second onboarding with zero bloat.

---

## [1.0.1] - 2026-12-08

### Fixed
- Hardened extension popups (`extension-chromium/popup.js`, `extension-firefox/popup.js`) with strict `https://photos.google.com` origin validation.
- Hooked SPA route observation against `unsafeWindow` in `src/ui/app.ts` so live `/lockedfolder` detection works reliably inside userscript sandboxes.
- Enabled automatic GitHub Pages configuration in `.github/workflows/pages.yml` and refreshed hosted showcase demo and bookmarklet bundles.

---

## [1.0.0] - 2026-12-08

### Added
- Initial cross-platform release of **Google Photos Toolbox** with zero runtime dependencies and 5 build targets:
  - Universal Userscript (`google-photos-toolbox.user.js`)
  - Chromium MV3 Extension (`google-photos-toolbox-chromium-mv3.zip`, native `world: "MAIN"`)
  - Firefox Desktop & Android WebExtension (`google-photos-toolbox-firefox.xpi`, `gecko` + `gecko_android` ≥ 128)
  - Zero-extension Mobile Bookmarklet (`bookmarklet-loader.txt` 332 B + `bookmarklet-inline.txt` fallback)
  - Live 50,000-photo interactive GitHub Pages sandbox (`docs/demo-bundle.js`)
- Account-partitioned IndexedDB delta index (`gptb_index_v1`) with automatic in-memory fallback.
- Single-pass fused filter compiler, 64-bit dHash Multi-Index Hashing (MIH) exact visual deduplication with automatic best-keeper ranking, and 8 one-click Smart Storage Recipes.
- 20× multiplexed `batchexecute` RPC client, 500-item batched `QD9nKf` album ordering, AIMD adaptive concurrency with HTTP 429 jittered exponential backoff, and dynamic `WIZ_global_data` session resolution.
- Responsive Shadow DOM UI (desktop command drawer + mobile bottom sheet), O(1) rAF-coalesced `RingLog` with JSONL export, Screen Wake Lock guard, Dry-Run Preview, 1-Item Canary mode, inline 2-step Arm/Confirm controls, resumable IndexedDB checkpoints, and native `gptk-date-restorer` JSON import with account verification.
- Deterministic release archives with `SHA256SUMS.txt`, GitHub Actions CI/Release/Pages workflows, Vitest test suite, and reproducible head-to-head benchmarks.

[2.0.1]: https://github.com/muhib-karim/google-photos-toolbox/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/muhib-karim/google-photos-toolbox/compare/v1.1.0...v2.0.0
[1.1.0]: https://github.com/muhib-karim/google-photos-toolbox/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/muhib-karim/google-photos-toolbox/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/muhib-karim/google-photos-toolbox/releases/tag/v1.0.0
