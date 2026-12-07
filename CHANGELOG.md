# Changelog

All notable changes to **Google Photos Toolbox** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

[1.1.0]: https://github.com/muhib-karim/google-photos-toolbox/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/muhib-karim/google-photos-toolbox/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/muhib-karim/google-photos-toolbox/releases/tag/v1.0.0
