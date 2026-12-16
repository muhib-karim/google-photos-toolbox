<p align="center">
  <img src="docs/assets/brand/banner.png" alt="Google Photos Toolbox v2.0 Pro Banner" width="100%" />
</p>

<p align="center">
  <a href="https://muhib-karim.github.io/google-photos-toolbox/">
    <img src="docs/assets/brand/btn-site.svg" alt="Live 50k Sandbox" height="34" />
  </a>
  &nbsp;
  <a href="docs/INSTALL.md">
    <img src="docs/assets/brand/btn-install.svg" alt="Desktop & Mobile Install" height="34" />
  </a>
  &nbsp;
  <a href="#reproducible-dual-architecture-benchmarks">
    <img src="docs/assets/brand/btn-benchmarks.svg" alt="Benchmarks" height="34" />
  </a>
  &nbsp;
  <a href="SECURITY.md">
    <img src="docs/assets/brand/btn-security.svg" alt="Security" height="34" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/muhib-karim/google-photos-toolbox/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/muhib-karim/google-photos-toolbox/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status" />
  </a>
  <a href="https://github.com/muhib-karim/google-photos-toolbox/releases/latest">
    <img src="https://img.shields.io/github/v/release/muhib-karim/google-photos-toolbox?style=flat-square&color=34d399" alt="Latest Release" />
  </a>
  <img src="https://img.shields.io/badge/Dependencies-0_runtime-4f8cff?style=flat-square" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/ISTQB_Tests-228%2F228_PASS_(14_Suites)-34d399?style=flat-square" alt="228 ISTQB Tests" />
  <img src="https://img.shields.io/badge/Real_Browser_E2E-61%2F61_PASS_(Chromium%2FFirefox%2FWebKit)-8b5cf6?style=flat-square" alt="61/61 Real Browser E2E" />
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-fbbf24?style=flat-square" alt="MIT License" />
  </a>
  <a href="https://github.com/muhib-karim/google-photos-toolbox/releases"><img src="https://img.shields.io/github/downloads/muhib-karim/google-photos-toolbox/total?style=for-the-badge&color=22C55E&label=Total%20Downloads" alt="Total Downloads"></a>
  <a href="https://github.com/muhib-karim/google-photos-toolbox/stargazers"><img src="https://img.shields.io/github/stars/muhib-karim/google-photos-toolbox?style=for-the-badge&color=FBBF24&label=Stars" alt="GitHub Stars"></a>
  <a href="https://github.com/muhib-karim/google-photos-toolbox/network/members"><img src="https://img.shields.io/github/forks/muhib-karim/google-photos-toolbox?style=for-the-badge&color=38BDF8&label=Forks" alt="GitHub Forks"></a>
  <a href="https://github.com/muhib-karim/google-photos-toolbox/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/muhib-karim/google-photos-toolbox/ci.yml?branch=main&style=for-the-badge&label=CI" alt="CI"></a>
  <a href="https://buymeacoffee.com/muhib.karim"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Support-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=071222&labelColor=0B192E" alt="Buy Me a Coffee"></a>
</p>

# Google Photos Toolbox `v2.0` Pro

**Ultra-fast, zero-dependency, 100% client-side bulk organizer, local delta indexer, Immich/PhotoPrism migration bridge, Takeout cloud reconciler, non-lossy duplicate merger, and quota forecaster for Google Photos — built for Desktop AND Mobile browsers.**

> **[Try the Live 50,000-Photo Interactive Sandbox →](https://muhib-karim.github.io/google-photos-toolbox/)**
> Open the real Shadow DOM Toolbox drawer right in your browser (Desktop or Mobile Sheet Preview), explore Quota Forecasting & all 4 v2.0 Pro Tools live, and benchmark 50,000 synthetic photos on your own CPU — no sign-in required.

---

## What's New in `v2.0` Pro Toolbox

Everything runs **100% locally in your browser tab** (`84.85 KB` gzipped userscript, `0` runtime dependencies, `0` external servers — plus optional Rust/WASM acceleration via `rust/gptb-wasm`):

- **Migration Bridge (Immich / PhotoPrism / ExifTool Sidecars)**: Export your local IndexedDB library as an **Immich v1 Migration Manifest** (+ auto-generated zero-dep Node 22+ `immich-sync-albums.mjs` album restore script), **PhotoPrism / ExifTool `-json=` sidecar array** (with basename & leading-`-` CLI-spoofing guards), or **OWASP formula-safe Portable CSV/JSON**, complete with a live Pre-Flight Completeness Meter.
- **Takeout Reconciliation (`google-takeout-metadata-fixer` → Cloud Batch Fixer)**: Import `exiftool -json`, Google Takeout `.supplemental-metadata.json` sidecars (including localized `-edited` & `(N)` duplicate matching), fixer JSON/CSV, or `gptk-date-restorer` tuples → diff local corrected dates against cloud dates with strict ambiguity protection → batch-fix mismatches via **20× multiplexed `DaSgWe` + `AQNOFd` RPCs** with 1-Item Canary mode and IndexedDB reconciliation.
- **Non-Lossy Duplicate Merge with Metadata Union**: Unions loser descriptions (`fill-missing` or `concat-unique`), favorite status, private & shared album memberships, and optional earliest taken date onto the highest-quality keeper **before** trashing losers — with a strict ISTQB-verified safety invariant that **never trashes any loser if any metadata upgrade fails or if it shares a keeper's `dedupKey`**.
- **Quota Forecasting & Library Health Score**: Computes 12-month UTC storage burn-rate trends (`accelerating` / `steady` / `decelerating`) with a pure-SVG Dashboard chart, projected fill date, dynamic Smart Recipe recommendations ranked by reclaimable GB and **`+months runway`**, and a 5-dimension **Library Health Score (0–100, Grade A–F)**.
- **Partner & Shared-Library Quota Audit**: Surfaces invisible quota hogs inside shared albums and partner-shared saves with zero cross-album double counting, per-album breakdown, conservative Storage-Saver reclaim estimates, 1-click Filter & Preview drill-down, and formula-safe CSV export.
- **Optional Rust/WASM Compute Accelerator (`rust/gptb-wasm` + `src/engine/wasm-accel.ts`)**: Fat-LTO (`opt-level = 3`, `lto = "fat"`, `codegen-units = 1`, `wasm-opt -O3`) 80.9 KB `.wasm` module accelerating 100k exact duplicate & 64-bit dHash MIH clustering (`i32.popcnt`), E7 GPS pairwise normalization & spatial bucketing, Takeout fuzzy localized `-edited` reconciliation, and 100k quota burn-rate forecasting — with 100% bit-for-bit parity pure-TS fallback so extensions/bookmarklets stay zero-dep and live Google Photos CSP/Trusted-Types compliant.
- **Chrome Web Store & Firefox AMO Production Submission Pack**: Hardened least-privilege MV3 manifest (`activeTab`, `scripting`, `16/32/48/128` PNG icons, `world: "MAIN"`, ≤ 132-char description), hosted **[Privacy Policy](https://muhib-karim.github.io/google-photos-toolbox/privacy.html)**, copy-paste **[Store Submission Guide (`docs/CHROME_WEB_STORE.md`)](docs/CHROME_WEB_STORE.md)**, exact 1× 24-bit RGB promotional tiles (`docs/assets/store/`), and automated policy tests (`tests/cws-policy.test.ts`).

<p align="center">
  <img src="docs/assets/brand/poster.png" alt="Google Photos Toolbox v2.0 Architecture and Performance Evidence" width="100%" />
</p>

---

## Screenshots (Captured Live on Real Chromium, 2× Retina)

<table>
  <tr>
    <td width="50%">
      <img src="docs/assets/screenshots/desktop-dashboard.png" alt="Desktop Storage Dashboard with Quota Forecast, 12-Month Chart & Health Score" width="100%" />
      <br /><strong>Storage Dashboard, Quota Forecast &amp; Health Score</strong> — Live quota meter, 12-month pure-SVG burn-rate chart, projected fill date, and 5-dimension Library Health Score.
    </td>
    <td width="50%">
      <img src="docs/assets/screenshots/desktop-pro-tools.png" alt="Desktop v2.0 Pro Tools Suite" width="100%" />
      <br /><strong>v2.0 Pro Tools Suite</strong> — Migration Bridge (Immich/PhotoPrism), Takeout Reconciler, Non-Lossy Duplicate Merge, and Shared Quota Audit in one 4-pill workspace.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/assets/screenshots/desktop-filter-preview.png" alt="Desktop 50k Dry-Run Filter Preview" width="100%" />
      <br /><strong>50,000-Photo Dry-Run Preview</strong> — Exact matched item count, total &amp; quota-consuming bytes, query timing, and windowed thumbnail cards before any mutation.
    </td>
    <td width="50%">
      <img src="docs/assets/screenshots/desktop-actions-canary.png" alt="Desktop Actions Canary and 2-Step Arm Confirm" width="100%" />
      <br /><strong>1-Item Canary &amp; Inline 2-Step Confirmation</strong> — Test any bulk action on 1 single item first with an explicit inline Arm → Confirm guard (zero native popups).
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/assets/screenshots/mobile-bottom-sheet.png" alt="Mobile Touch Bottom Sheet Dashboard (390x844)" width="30%" />
  &nbsp;
  <img src="docs/assets/screenshots/mobile-filter-preview.png" alt="Mobile Filter & Dry-Run Preview (390x844)" width="30%" />
  &nbsp;
  <img src="docs/assets/screenshots/mobile-pro-tools.png" alt="Mobile Shared Quota Audit & Pro Tools (390x844)" width="30%" />
</p>
<p align="center">
  <em>Mobile Touch Bottom Sheet (390×844): zero horizontal overflow, safe-area padding, auto-centered tabs, 2-column preview cards, and mobile Shared Quota Audit.</em>
</p>

---

## 60-Second Install Matrix (Desktop & Mobile)

Every release artifact is compiled from one audited TypeScript codebase with zero runtime dependencies and published `SHA256SUMS.txt` on [GitHub Releases](https://github.com/muhib-karim/google-photos-toolbox/releases/latest).
Read the plain-English **[Install Guide (`docs/INSTALL.md`)](docs/INSTALL.md)**, **[Troubleshooting & FAQ (`docs/TROUBLESHOOTING.md`)](docs/TROUBLESHOOTING.md)**, and **[Chrome Web Store Submission Guide (`docs/CHROME_WEB_STORE.md`)](docs/CHROME_WEB_STORE.md)**.

| Platform / Browser | Recommended Install Method | Artifact |
| --- | --- | --- |
| **Desktop Chrome, Edge, Brave, Arc, Vivaldi, Opera** | Native Manifest V3 Extension (`world: "MAIN"`) or Tampermonkey / Violentmonkey | [`google-photos-toolbox-chromium-mv3.zip`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-chromium-mv3.zip) · [`.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) |
| **Firefox Desktop & Firefox for Android (≥ 128)** | Violentmonkey / Tampermonkey or Native WebExtension (`.xpi`) | [`.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) · [`google-photos-toolbox-firefox.xpi`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-firefox.xpi) |
| **Android Chromium (Kiwi, Quetta, Lemur, Mises, Edge Canary)** | Native Chromium MV3 Extension (load `.zip` directly in Extensions) | [`google-photos-toolbox-chromium-mv3.zip`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-chromium-mv3.zip) |
| **iPhone, iPad & Mac Safari** | Free open-source **Userscripts** app or **Stay** app | [`google-photos-toolbox.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) |
| **Stock Mobile Chrome & Stock Mobile Safari** | Zero-extension 1-Tap Bookmarklet (432 B CSP-nonce loader or self-contained inline) | [`bookmarklet-loader.txt`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/bookmarklet-loader.txt) · [`bookmarklet-inline.txt`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/bookmarklet-inline.txt) |

<details>
<summary><strong>Quick 1-Tap Mobile Bookmarklet (Stock Chrome / Safari)</strong></summary>

1. Create any bookmark on your phone and edit its URL to:
   ```text
   javascript:(()=>{if(window.gptb)return dispatchEvent(new CustomEvent('gptb:toggle'));const u='https://muhib-karim.github.io/google-photos-toolbox/bookmarklet.js',s=document.createElement('script'),n=[...document.scripts].find(x=>x.nonce)?.nonce;if(n)s.nonce=n;try{s.src=(window.__gptbTT||(window.__gptbTT=trustedTypes.createPolicy('gptb_l',{createScriptURL:x=>x}))).createScriptURL(u)}catch{s.src=u}document.head.appendChild(s)})();
   ```
2. Open `https://photos.google.com`, tap the address bar, type your bookmark name, and tap it — the bottom sheet opens immediately!
3. If your browser blocks external bookmarklet script loads via strict CSP, copy [`bookmarklet-inline.txt`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/bookmarklet-inline.txt) or use **Firefox for Android**, **Kiwi/Quetta**, or **Safari Userscripts**.

</details>

---

## Reproducible Dual-Architecture Benchmarks

Run `pnpm bench` locally to regenerate [`benchmarks/results.json`](benchmarks/results.json) on your own hardware. Cloud x86_64 results are archived in [`benchmarks/results-x86_64.json`](benchmarks/results-x86_64.json).

<!-- BENCHMARK_TABLE_START -->
| Benchmark | ARM64 (Node v24.22.1) | x86_64 Cloud (Node v22.23.4) | Measured Gain |
| --- | ---: | ---: | ---: |
| Repeat Multi-Filter Query (50,000 items, 9 filters, 80 ms RTT floor) | 8,340.33 ms → **2.51 ms** | 8,366.84 ms → **3.87 ms** | **3,327.1× / 2,160.5×** |
| Pure CPU Multi-Filter Pipeline (50,000 items, 9 filters, exact parity) | 20.33 ms → **2.51 ms** | 46.84 ms → **3.87 ms** | **8.1× / 12.1×** |
| 64-bit dHash Similarity Clustering (10,000 images @ 0.95, exact parity) | 198.54 ms → **15.51 ms** | 297.72 ms → **38.36 ms** | **12.8× / 7.8×** |
| Album Ordering Network Calls (`QD9nKf`, 1,000 items) | 1,000 → **2 POSTs** | 1,000 → **2 POSTs** | **500× fewer requests** |
| Per-Item Metadata RPCs (`fDcn4b` + `AQNOFd`, 1,000 items) | 2,000 → **100 POSTs** | 2,000 → **100 POSTs** | **20× fewer requests** |
| UI Log Throughput (10,000 entries, 500-cap RingLog vs unbounded) | 709.26 ms → **4.08 ms** | 1,010.22 ms → **5.29 ms** | **173.8× / 190.8×** |
<!-- BENCHMARK_TABLE_END -->

### Optional Rust/WASM (`gptb-wasm`) & Ponytail Audit Benchmarks (`benchmarks/bench_rust_accel.mjs`)

Run `pnpm build:wasm && pnpm bench:rust` to regenerate [`benchmarks/results-rust-accel.json`](benchmarks/results-rust-accel.json) with 100% parity assertions across all kernels (`Node v22.23.5`, x86_64):

| Workload (100% Exact Parity) | BEFORE (v2.0.1) | Pure-TS AFTER | Rust/WASM (`gptb-wasm`) | Speedup vs BEFORE |
| --- | ---: | ---: | ---: | ---: |
| Exact Duplicate Clustering (100,000 items) | 162.97 ms | 143.06 ms | **56.26 ms** | **2.90×** |
| 64-bit dHash MIH Clustering (20,000 images @ 0.95) | 15.89 ms | 15.89 ms | **4.19 ms** | **3.79×** |
| E7 GPS Normalization & Spatial Bucketing (100,000 coords) | 26.65 ms | 47.90 ms (sorted) | **12.18 ms** (sorted) | **2.19×** |
| Takeout Fuzzy Filename/Timestamp Reconcile (50,000 entries, 5 locales) | 201.95 ms | 201.95 ms | **149.32 ms** | **1.35×** |
| Quota Burn-Rate Forecasting & 12-Mo Bucketing (100,000 items) | 36.76 ms | 7.09 ms | **3.20 ms** | **11.47×** |
| Duplicate Merge Album Union (5,000 clusters × 200 albums) | 163.71 ms | **23.08 ms** | — (O(M + C·k) index) | **7.09×** |

### 100,000-Photo Scale & v2.0 Pro Engine Stress Verification (`tests/e2e/stress-100k.mjs`)

| Stress Workload | ARM64 (Mobile Linux) | x86_64 Cloud (Xeon 2.2 GHz) | Status |
| --- | ---: | ---: | :---: |
| 100,000-item 9-predicate fused filter | 95.03 ms | **38.74 ms** | ✅ PASS |
| 100,000-item single-pass $O(n)$ storage analysis | 113.58 ms | **14.75 ms** | ✅ PASS |
| 100,000-item `forecastStorageQuota` (12m series + recipes + health score) | **238.57 ms** | 456.88 ms | ✅ PASS |
| 100,000-item `auditSharedLibraryQuota` (deduplicated across 20 albums) | **86.85 ms** | 133.87 ms | ✅ PASS |
| 50,000-item `exportMigrationBundle` (Immich 30.9 MB / ExifTool 12.7 MB) | **255.5 / 194.7 ms** | 475.5 / 367.5 ms | ✅ PASS |
| 10,000-entry `reconcileTakeoutAgainstCloud` (vs 50k cloud library) | **58.80 ms** | 249.40 ms | ✅ PASS |
| 1,000-cluster `planDuplicateMerge` (metadata union planner) | **10.05 ms** | 59.63 ms | ✅ PASS |
| 20,000-image 64-bit dHash MIH clustering (1,000 clusters) | 409.22 ms | **72.87 ms** | ✅ PASS |
| 25,000-item IndexedDB write / full account read | 4,748.9 / 2,058.8 ms | **1,154.6 / 449.3 ms** | ✅ PASS |
| 50,000-line RingLog throughput (capped at 500 retained) | 69.00 ms | **10.93 ms** | ✅ PASS |

### ISTQB Verification & Multi-Engine Real Browser E2E (`docs/TEST_PLAN.md` · `benchmarks/e2e-verification.json`)

Every release is verified to **ISTQB / ISO/IEC/IEEE 29119** standards (**228/228 Vitest tests across 14 suites (verified in BOTH Pure-TS fallback AND global Rust/WASM modes) + 6/6 Rust unit tests (`cargo clippy -D warnings` 0 warnings)** + **61/61 real browser Playwright assertions across all 3 engines under live Google Photos `'strict-dynamic'` + Trusted Types CSP** + independent adversarial security & visual QA audits):

| Real Browser Engine | Desktop 50k Sandbox, Forecast & 4 Pro Tools | Mobile Touch (`390×844`) + Shared Audit | Live Dual CSP (`strict-dynamic` + TT) + Real IDB | Native Extension / Nonce Bookmarklet / `/privacy.html` | Score |
| --- | :---: | :---: | :---: | :---: | :---: |
| **Chromium 134** (Chrome/Edge/Brave/Kiwi) | ✅ PASS | ✅ PASS (`0px` overflow) | ✅ PASS (0 CSP violations) | ✅ Real `--load-extension` CWS MV3 + Nonce Loader | **21 / 21** |
| **Firefox 135** (Desktop & Android ≥ 128) | ✅ PASS | ✅ PASS (`0px` overflow) | ✅ PASS (0 CSP violations) | ✅ Native `world: "MAIN"` `.xpi` + Nonce Loader | **20 / 20** |
| **WebKit 18.4** (iOS/iPadOS/macOS Safari) | ✅ PASS | ✅ PASS (`0px` overflow) | ✅ PASS (0 CSP violations) | ✅ SPA `/lockedfolder` + Nonce Loader + `/privacy.html` | **20 / 20** |

### Verified Artifact Weights (`pnpm build`)

| Target | File | Raw Size | Gzipped / Archive |
| --- | --- | ---: | ---: |
| **Universal Userscript** | `dist/google-photos-toolbox.user.js` | 280.35 KB | **81.71 KB gzip** |
| **Chromium MV3 Extension (CWS Ready)** | `dist/google-photos-toolbox-chromium-mv3.zip` | 93.16 KB | Complete `.zip` w/ 16/32/48/128 PNG icons |
| **Firefox Desktop + Android (Native `MAIN`)** | `dist/google-photos-toolbox-firefox.xpi` | 93.19 KB | Complete `.xpi` w/ `gecko_android` ≥ 128 |
| **Stock Mobile Bookmarklet** | `dist/bookmarklet-loader.txt` | **0.42 KB** | 432 bytes (CSP-nonce + Trusted Types loader) |
| **Live 50k Showcase Bundle** | `docs/demo-bundle.js` | 293.35 KB | **86.88 KB gzip** |

> **Honest Engineering Note:** Client-side filtering, IndexedDB local queries, MIH perceptual clustering, Quota Forecasting, Migration manifests, Takeout diffing, RingLog rendering, and HTTP multiplexing deliver real, reproducible 10×–3,300×+ gains. However, **cold first-time library ingestion** and **bulk server mutations** (trashing, archiving, timestamp writes) remain fundamentally bounded by Google Photos' own server processing time and per-account rate limits. Toolbox uses AIMD adaptive concurrency and jittered backoff to run right at Google's safe throughput ceiling without triggering 429 failures.

---

## Feature Comparison

| Capability | Google Photos Toolbox v2.0 | GPTK v3.3.1 | MGP (Morphe Android) |
| --- | :---: | :---: | :---: |
| Desktop Browsers (Chrome, Firefox, Edge, Safari) | ✅ CWS MV3 / XPI / Userscript | ✅ Userscript only | ❌ Android APK only |
| Mobile Browsers (Android + iOS) | ✅ Bottom Sheet + Wake Lock + Bookmarklet | ⚠️ Desktop modal | ✅ Native Android UI |
| Zero APK Patching / No Device Spoofing Risk | ✅ Standard `photos.google.com` session | ✅ Standard web session | ❌ Patched APK + MicroG |
| Immich / PhotoPrism / ExifTool Migration Bridge | ✅ Manifest + Sync Script + Sidecars | ❌ No | ❌ No |
| Takeout Diff & Cloud Date Reconciliation | ✅ 5 formats + 20× mux `DaSgWe` | ❌ No | ❌ No |
| Non-Lossy Duplicate Merge (Metadata Union) | ✅ Captions + Favs + Albums before trash | ❌ No | ❌ No |
| Quota Burn-Rate Forecast & Health Score | ✅ 12m SVG chart + fill date + runway | ❌ No | ⚠️ Static breakdown |
| Partner & Shared-Library Quota Audit | ✅ Per-album invisible hog audit + CSV | ❌ No | ❌ No |
| Local Library Index | ✅ Persistent per-account IndexedDB + RAM cache | ❌ Re-fetches every run | ✅ Reads app SQLite DB |
| Single-Pass Zero-Clone Filter Engine | ✅ ~2.5–3.9 ms on 50k items | ⚠️ Multi-pass + spread clone | ✅ Local SQLite WHERE |
| Visual Similarity Deduplication | ✅ Cached Uint32 dHash MIH + Keep Best | ✅ Uncached Blob-buffered dHash | ⚠️ O(n²) brute-force |
| 20× Multiplexed `batchexecute` + 500× Album Order | ✅ Yes (`fDcn4b`, `AQNOFd`, `DaSgWe`, `QD9nKf`) | ❌ 1 RPC / POST | N/A |
| Dry-Run Preview + 1-Item Canary + Checkpoints | ✅ Inline 2-step Arm/Confirm + IDB resume | ❌ No | ⚠️ Preview only |
| Trusted Types Clean & Zero Runtime Deps | ✅ Pure DOM/SVG APIs (81.6 KB gzip) | ❌ Overwrites default policy | ❌ Native APK + GmsCore |

---

## Console & Automation API (`window.gptb`)

Toolbox exposes its full v2.0 Pro engine programmatically on `window.gptb` (alongside backwards-compatible `window.gptkApi` / `window.gptkCore` aliases):

```js
// 1. Forecast storage burn rate, projected fill date & Library Health Score
const forecast = await window.gptb.core.getQuotaForecast(true);
console.log(forecast.projectedFillDate, forecast.healthScore);

// 2. Export an Immich v1 Migration Manifest + Album Sync Script offline
const bundle = await window.gptb.core.exportMigration({ format: 'immich' });
console.log(bundle.assetCount, bundle.albumCount, bundle.immichSyncScript?.length);

// 3. Audit invisible quota hogs in shared albums & partner saves
const audit = await window.gptb.core.auditSharedQuota({ includeAlbumMembership: true });
console.log(audit.sharedAlbumConsumingBytes, audit.nonOwnedConsumingBytes);

// 4. Plan non-lossy duplicate merges (metadata union before trashing losers)
const mergePlan = await window.gptb.core.planDuplicateMerge();
console.log(mergePlan.totalClusters, mergePlan.descriptionsToMerge, mergePlan.albumLinksToAdd);
```

---

## Documentation & Development

- **[Install Guide (`docs/INSTALL.md`)](docs/INSTALL.md)** — 60-second walkthrough for Desktop & Mobile browsers + SHA-256 verification
- **[Chrome Web Store & Firefox AMO Pack (`docs/CHROME_WEB_STORE.md`)](docs/CHROME_WEB_STORE.md)** — Complete store listing, permission justifications, promo assets & reviewer guide
- **[Privacy Policy (`docs/PRIVACY_POLICY.md`)](docs/PRIVACY_POLICY.md)** — Hosted at [privacy.html](https://muhib-karim.github.io/google-photos-toolbox/privacy.html) (zero data collection)
- **[ISTQB Master Test Plan (`docs/TEST_PLAN.md`)](docs/TEST_PLAN.md)** — ISO/IEC/IEEE 29119 Traceability Matrix (`REQ-01..REQ-22`) & safety invariants
- **[Troubleshooting & FAQ (`docs/TROUBLESHOOTING.md`)](docs/TROUBLESHOOTING.md)** · **[Architecture (`ARCHITECTURE.md`)](ARCHITECTURE.md)** · **[Security Policy (`SECURITY.md`)](SECURITY.md)** · **[Contributing (`CONTRIBUTING.md`)](CONTRIBUTING.md)** · **[Changelog (`CHANGELOG.md`)](CHANGELOG.md)**

Requires **Node.js 22+** and **pnpm 11+**:

```bash
pnpm install
pnpm typecheck   # Strict TypeScript check (tsc --noEmit)
pnpm lint        # ESLint across src/, scripts/, benchmarks/, tests/
pnpm test        # 228 ISTQB + Rust/WASM parity Vitest tests across 14 suites
pnpm build       # Builds all 5 targets into dist/ and docs/
pnpm build:wasm  # Optional: builds rust/gptb-wasm (nodejs + web, fat LTO + wasm-opt -O3)
pnpm bench       # Runs head-to-head benchmark suite -> benchmarks/results.json
pnpm bench:rust  # Runs 100k Rust/WASM vs Pure-TS benchmark -> benchmarks/results-rust-accel.json
pnpm verify      # Full CI pipeline: typecheck + lint + test + build
```

---


## Support

<p align="center">
  If <strong>Google Photos Toolbox</strong> saves you time, consider supporting ongoing development:
</p>
<p align="center">
  <a href="https://buymeacoffee.com/muhib.karim" target="_blank" rel="noopener noreferrer">
    <img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="48">
  </a>
</p>
## Credits & License

Licensed under the [MIT License](LICENSE) © 2026 Muhib Karim. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) for upstream MIT attributions.

Google Photos `batchexecute` RPC endpoint conventions and anonymized parser test fixtures in `tests/fixtures/parser/` are derived from [xob0t/Google-Photos-Toolkit](https://github.com/xob0t/Google-Photos-Toolkit) under the MIT License.
