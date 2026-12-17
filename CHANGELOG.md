# Changelog

All notable changes to **Google Photos Toolbox** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Added
- **Cloud-Only Autonomous End-User Agent QA Layer ([`.github/workflows/cloud-ux-qa.yml`](.github/workflows/cloud-ux-qa.yml), [`qa-agent/`](qa-agent/README.md))**: Multi-browser autonomous persona journeys across Showcase, Chrome MV3, Firefox `world: "MAIN"`, Userscript, and 1-Tap Bookmarklet (`agent-runner.mjs`, `observer.mjs`, `surfaces.mjs`, `personas.mjs`, `llm-client.mjs`, `run-e2e-explore.mjs`, `judge.mjs`), with zero-secret Cloud-Runner Ollama (`qwen2.5:3b` / `qwen2.5:1.5b`) and optional BYOK vision/LLM support, paired with 4× Playwright baseline suites, optional Rust/WASM parity, and sticky PR triage gating.

### Fixed
- **WCAG AA Dark & Light Contrast (`src/ui/styles.ts`, `docs/index.html`, `docs/privacy.html`, `src/platforms/extension-chromium/popup.html`)**: Updated semantic foreground, muted, soft, and accent tokens so all UI text, badges, banners, and focus indicators pass `>= 4.5:1` normal / `>= 3.0:1` large contrast.
- **200% Text Scaling, Reduced Motion & RTL Layout (`src/ui/styles.ts`, `src/platforms/entry-demo.ts`, `docs/privacy.html`)**: Converted Shadow DOM typography from fixed `px` to `rem`/`inherit`, added `@media (prefers-reduced-motion: reduce)` inside Shadow DOM and `docs/privacy.html`, adopted logical RTL properties (`border-inline-end`, `margin-inline-start`, `text-align: start`), and applied single-column Mobile Sheet Preview layout (`gptb-mobile-preview`) cleanly at 200% font scaling.
- **Mobile Touch Targets (`docs/index.html`, `docs/privacy.html`)**: Enforced `>= 40–44px` coarse-pointer / mobile (`<= 767px`) tap targets and URL wrapping.
- **QA Harness & Judge Hardening (`qa-agent/`)**: Enforced in-scope URL isolation (`isInScopeUrl`), full-control a11y telemetry auditing, stale `data-qa-ref` recovery after Shadow DOM re-renders, async `waitForDrawerIdle`, `minStepsBeforeFinish`, and strict separation of false-positive/off-origin noise vs real UX regressions.

---

## [3.0.0] - 2026-12-16

### Added — Columnar Bitset Core, Transferable Workers, IDB v2 & 3 New Pro Pillars (500k Scale)
- **Columnar Bitset Engine & Zone Maps (`src/engine/columnar-index.ts`)**: Compiled Structure-of-Arrays (SoA) `Uint32Array` bitsets, `Float64Array` numeric columns, 256-item block zone maps, and 4-char prefix / extension bitsets (`ColumnarMediaIndex`, `filterMediaIndexed`, `analyzeStorageFast`) — cutting 50,000-item 9-predicate pure-CPU filtering to **1.91 ms** (**27.2× faster** than legacy multi-pass on x86_64 Colab `AMD EPYC 7B12`, **4,386.8×** repeat-query speedup with zero RPC waves, and **19.0×–140.0×** live in-browser speedup).
- **Online 4×16 64-bit MIH + Trusted-Types Web Worker Pool (`src/engine/similarity.ts`, `src/engine/worker-pool.ts`)**: Added lossless exact-hash collapse, zero-allocation typed scratch tables in `runOnline4x16Mih64`, zero-singleton `collectDsuClusters` (**13.1× faster** 10k MIH clustering on Node x86_64 `287.63 ms → 21.94 ms`; **18.4×–90.0×** live in-browser), and `ComputeWorkerPool` (`'gptb_worker'` Trusted Types policy, strict nonce guard, zero-copy `ArrayBuffer` transfers, automatic CSP/timeout main-thread fallback).
- **Chunked Page-Packed IndexedDB v2 (`src/storage/idb-index.ts`)**: Upgraded `LibraryIndexStore` (`DB_VERSION = 2`) to pack `2,048` media items and `4,096` hashes per IDB record (`media_chunks`, `hash_chunks`) with transparent v1 migration, $O(1)$ swap-remove deletes, write-invalidated `ColumnarMediaIndex` caching (**4.3× faster** 25k write + reopen read: `1,017.80 ms → 239.08 ms`), and `listIndexedAccounts()`.
- **Multi-Account Diff (`src/engine/multi-account-diff.ts`)**: Export portable `AccountSnapshot` v1 JSONs and run 3-tier $O(P+S)$ cross-account diffs (`dedupKey` → 64-bit dHash → filename/size/10s window) to quantify shared duplicate waste, unique items per account, caption/GPS gap backfills, and formula-safe CSV reports.
- **Burst Group & 6-Bucket Storage ROI Triage (`src/engine/burst-triage.ts`)**: Groups rapid sequential capture bursts while protecting the best-resolution/favorite/captioned keeper, ranks 6 quota reclaim buckets by **`bytesPerItem`** ROI efficiency, and computes Top-100 Pareto share & reclaimable MB (`23.73 ms` on 50k items, `98.93 ms` on 500k items).
- **Automation Playbooks & Rules Engine (`src/engine/playbooks.ts`)**: Added 4 built-in multi-step cleanup playbooks (`BUILTIN_PLAYBOOKS`) plus importable/exportable JSON rules, instant shared `ColumnarMediaIndex` dry-run simulation, `stopEpoch` mid-playbook abort support, 1-Item Canary execution, and inline 2-step confirmation (`#5`–`#7` in `ProToolsPanel`).
- **Optional Rust/WASM Parity Bridge & Ponytail Audit Hardening (`rust/gptb-wasm`, `src/engine/wasm-accel.ts`, `tests/wasm-accel.test.ts`)**: Preserved the optional 80.9 KB `rust/gptb-wasm` accelerator (`cluster_mih_u32`, `cluster_exact_duplicates_flat`, `hash_canonical_keys`, `normalize_and_bucket_geo`, `spatial_bucket_counts`, `filter_geo_bbox`, `reconcile_takeout_fuzzy`, `forecast_quota_burn_flat`) with compile-time `__GPTB_DISABLE_WASM__` dead-code folding in standalone browser IIFEs so browser artifacts stay lean while Node/library consumers get 100% parity acceleration (`pnpm build:wasm`, `pnpm bench:rust`). Integrated all Ponytail audit fixes: $O(M + C \times k)$ inverted-index album union in `planDuplicateMerge`, binary-searched `monthBounds` + zero-`Date` quota burn loop, single-pass `buildImmichManifest` preflight stats, leading-newline & zero-width/BOM CSV formula guards in `src/engine/shared.ts`, `daysInUtcMonth` leap-year validation, generation-guarded `LibraryIndexStore` cache/connection invalidation (`onclose` + `loadCached`), and `tx.abort()` transaction error safety.
- **500k Scale Stress, Visual Polish & Expanded Verification (`tests/v3-engine-pro.test.ts`, `tests/wasm-accel.test.ts`, `tests/e2e/stress-500k.mjs`)**: Verified **235/235 Vitest tests across 15 suites**, **73/73 multi-engine Playwright checks** (Chromium 25/25 incl. MV3 `world: "MAIN"`, Firefox 24/24, WebKit 24/24 — all 3 running live Web Worker offload with 0 CSP errors), **10/10 100k stress checks**, and **500,000-item stress verification** (`30.56 ms` storage analysis, `43.60 ms` columnar query, `98.93 ms` burst/ROI triage), while polishing 5-column desktop bulk actions and mobile odd-count metric wrapping (**0 runtime deps**, **`94.46 KiB` gzip userscript** / `301.10 KiB` raw).

---

## [2.1.0] - 2026-12-16

### Changed — Extreme Lean Architectural Optimization (-59.1% Source Lines, Zero Feature Loss)
- **Shared Zero-Dependency Core (`src/engine/shared.ts`)**: Consolidated duplicated CSV/OWASP formula guarding, date/timezone normalization, item byte accounting (`getEffectiveItemBytes`, `getConsumingBytes`, `getReclaimableItemBytes`), bounded concurrency pools (`runPool`), and interruptible sleep across all 12 core and Pro engines.
- **Data-Driven Core & Transport Pipelines (`src/api/*`, `src/storage/*`, `src/engine/*`)**: Replaced repetitive per-RPC parser boilerplate, filter predicate scaffolding, executor chunk/bisection handlers, and 5-format Takeout parsing logic with clean table-driven implementations preserving 100% of semantics and all 9 ISTQB security invariants; fused `forecastStorageQuota` into a single zero-allocation pass with O(1) month indexing (**3.8× faster** on 100k items).
- **Declarative Shadow DOM UI & Grouped CSS (`src/ui/*`)**: Added composable Trusted-Types-safe primitives (`btn`, `row`, `hdr`, `sub`, `grid`, `card`, `badge`, `banner`, `field`, `checkRow`, `selectEl`, `statTile`) in `src/ui/dom-helpers.ts`, replaced 34 manual filter controls in `src/ui/app.ts` with one declarative `FILTER_ROWS` specification, consolidated repeated Shadow DOM CSS declarations in `src/ui/styles.ts`, and fixed mobile 390px 3-/5-card metric grid wrapping (`:nth-child(3/5):last-child` full-width + unwrapped metric labels).
- **Streamlined Build, Brand & Showcase Pipeline (`scripts/build.mjs`, `scripts/render-brand.mjs`, `docs/index.html`)**: Unified Chromium/Firefox extension packaging into one atomic pipeline (-67.2% script lines), deduplicated brand/CWS artboard templates (-72.8% lines), and streamlined the GitHub Pages showcase site (-70.0% lines) while preserving every interactive feature.
- **Verified Footprint Reduction**: Cut `src/` from **21,593 → 8,830 lines (-59.1%)** / **18,631 → 7,809 SLOC (-58.1%)** / **679.3 → 487.2 KB (-28.3% source bytes)**, `scripts/` from **1,627 → 534 lines (-67.2%)**, `docs/index.html` from **1,681 → 504 lines (-70.0%)**, compiled userscript from **280.35 → 239.87 KiB raw (-14.4%) / 81.71 → 75.85 KiB gzip (-7.2%)**, Chromium MV3 `.zip` from **93.16 → 87.20 KiB (-6.4%)**, and Firefox `.xpi` from **93.19 → 87.24 KiB (-6.4%)** — with **216/216 Vitest tests**, **61/61 cross-browser E2E checks**, and **10/10 100k stress checks** passing.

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

[3.0.0]: https://github.com/muhib-karim/google-photos-toolbox/compare/v2.0.1...v3.0.0
[2.1.0]: https://github.com/muhib-karim/google-photos-toolbox/compare/v2.0.1...v2.1.0
[2.0.1]: https://github.com/muhib-karim/google-photos-toolbox/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/muhib-karim/google-photos-toolbox/compare/v1.1.0...v2.0.0
[1.1.0]: https://github.com/muhib-karim/google-photos-toolbox/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/muhib-karim/google-photos-toolbox/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/muhib-karim/google-photos-toolbox/releases/tag/v1.0.0
