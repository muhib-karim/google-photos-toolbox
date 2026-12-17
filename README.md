<p align="center">
  <img src="docs/assets/brand/banner.png" alt="Google Photos Toolbox v3.0 Pro Banner" width="100%" />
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
  <a href="https://github.com/muhib-karim/google-photos-toolbox/actions/workflows/codeql.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/muhib-karim/google-photos-toolbox/codeql.yml?branch=main&style=flat-square&label=CodeQL" alt="CodeQL Status" />
  </a>
  <a href="https://github.com/muhib-karim/google-photos-toolbox/actions/workflows/cloud-ux-qa.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/muhib-karim/google-photos-toolbox/cloud-ux-qa.yml?branch=main&style=flat-square&label=Cloud%20Agent%20QA" alt="Cloud Agent QA Status" />
  </a>
  <a href="https://github.com/muhib-karim/google-photos-toolbox/releases/latest">
    <img src="https://img.shields.io/github/v/release/muhib-karim/google-photos-toolbox?style=flat-square&color=34d399" alt="Latest Release" />
  </a>
  <img src="https://img.shields.io/badge/Dependencies-0_runtime-4f8cff?style=flat-square" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/ISTQB_Tests-235%2F235_PASS_(15_Suites)-34d399?style=flat-square" alt="235 ISTQB Tests" />
  <img src="https://img.shields.io/badge/Real_Browser_E2E-73%2F73_PASS_(Chromium%2FFirefox%2FWebKit)-8b5cf6?style=flat-square" alt="73/73 Real Browser E2E" />
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-fbbf24?style=flat-square" alt="MIT License" />
  </a>
  <br />
  <a href="https://github.com/muhib-karim/google-photos-toolbox/releases"><img src="https://img.shields.io/github/downloads/muhib-karim/google-photos-toolbox/total?style=for-the-badge&color=22C55E&label=Total%20Downloads" alt="Total Downloads"></a>
  <a href="https://github.com/muhib-karim/google-photos-toolbox/stargazers"><img src="https://img.shields.io/github/stars/muhib-karim/google-photos-toolbox?style=for-the-badge&color=FBBF24&label=Stars" alt="GitHub Stars"></a>
  <a href="https://github.com/muhib-karim/google-photos-toolbox/network/members"><img src="https://img.shields.io/github/forks/muhib-karim/google-photos-toolbox?style=for-the-badge&color=38BDF8&label=Forks" alt="GitHub Forks"></a>
  <a href="https://github.com/muhib-karim/google-photos-toolbox/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/muhib-karim/google-photos-toolbox/ci.yml?branch=main&style=for-the-badge&label=CI" alt="CI"></a>
  <a href="https://buymeacoffee.com/muhib.karim"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Support-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=071222&labelColor=0B192E" alt="Buy Me a Coffee"></a>
</p>

# Google Photos Toolbox `v3.0` Pro

**Ultra-fast, zero-dependency, 100% client-side bulk organizer, Columnar Bitset & Chunked IDB v2 indexer, Transferable Web Worker deduplicator, Immich/PhotoPrism migration bridge, Takeout cloud reconciler, cross-account diff, burst/ROI triage, automation playbooks, and quota forecaster — built for Desktop AND Mobile browsers up to 500k+ items.**

> **[Try the Live 50,000-Photo Interactive Sandbox →](https://muhib-karim.github.io/google-photos-toolbox/)**
> Open the real Shadow DOM Toolbox drawer right in your browser (Desktop or Mobile Sheet Preview), explore Quota Forecasting & all **7 Pro Tools** live, and benchmark 50,000 synthetic photos on your own CPU — no sign-in required.

---

## Core Capabilities (`v3.0` Pro Toolbox)

Everything runs **100% locally in your browser tab** (`94.46 KiB` gzipped userscript, `0` runtime dependencies, `0` external servers — plus an optional Node/library Rust/WASM parity layer in [`rust/gptb-wasm`](rust/gptb-wasm) tree-shaken cleanly out of standalone browser bundles):

- **Columnar Bitsets, Online MIH & Transferable Web Workers (`columnar-index.ts`, `similarity.ts`, `worker-pool.ts`, `idb-index.ts`)**: Structure-of-Arrays `Uint32Array` bitsets + 256-item block zone maps + prefix/extension bitsets filter **50,000 items in 1.91 ms** (**27.2× faster CPU** / **4,386.8×** repeat query vs legacy waves); lossless exact-hash collapse + online 4×16 64-bit MIH clusters 10k images in **21.94 ms** (**13.1×** Node / **18–90×** browser); `ComputeWorkerPool` offloads similarity hashing via a named `'gptb_worker'` Trusted Types policy & zero-copy `ArrayBuffer` transfers with automatic CSP fallback; and **Chunked Page-Packed IDB v2** packs 2,048 items per record (**4.3× faster** 25k write + reopen read).
- **Migration Bridge (Immich / PhotoPrism / ExifTool Sidecars)**: Export your local IndexedDB library as an **Immich v1 Migration Manifest** (+ auto-generated zero-dep Node 22+ `immich-sync-albums.mjs` album restore script), **PhotoPrism / ExifTool `-json=` sidecar array** (with basename & leading-`-` CLI-spoofing guards), or **OWASP formula-safe Portable CSV/JSON**, complete with a live Pre-Flight Completeness Meter.
- **Takeout Reconciliation (`google-takeout-metadata-fixer` → Cloud Batch Fixer)**: Import `exiftool -json`, Google Takeout `.supplemental-metadata.json` sidecars (including localized `-edited` & `(N)` duplicate matching), fixer JSON/CSV, or `gptk-date-restorer` tuples → diff local corrected dates against cloud dates with strict ambiguity protection → batch-fix mismatches via **20× multiplexed `DaSgWe` + `AQNOFd` RPCs** with 1-Item Canary mode and IndexedDB reconciliation.
- **Non-Lossy Duplicate Merge with Metadata Union**: Unions loser descriptions (`fill-missing` or `concat-unique`), favorite status, private & shared album memberships, and optional earliest taken date onto the highest-quality keeper **before** trashing losers — with a strict ISTQB-verified safety invariant that **never trashes any loser if any metadata upgrade fails or if it shares a keeper's `dedupKey`**.
- **Quota Forecasting & Library Health Score**: Computes 12-month UTC storage burn-rate trends (`accelerating` / `steady` / `decelerating`) with a pure-SVG Dashboard chart, projected fill date, dynamic Smart Recipe recommendations ranked by reclaimable GB and **`+months runway`**, and a 5-dimension **Library Health Score (0–100, Grade A–F)**.
- **Partner & Shared-Library Quota Audit**: Surfaces invisible quota hogs inside shared albums and partner-shared saves with zero cross-album double counting, per-album breakdown, conservative Storage-Saver reclaim estimates, 1-click Filter & Preview drill-down, and formula-safe CSV export.
- **Multi-Account Diff (`multi-account-diff.ts`)**: Export portable `AccountSnapshot` v1 JSONs and run 3-tier $O(P+S)$ comparisons (`dedupKey` → 64-bit dHash → filename/size/10s window) across primary & secondary accounts to find cross-account duplicate waste, unique items per account, and caption/GPS gap backfills (formula-safe CSV included).
- **Burst Group & 6-Bucket Storage ROI Triage (`burst-triage.ts`)**: Groups rapid multi-shot camera bursts while preserving the highest-quality favorite/captioned keeper, ranks 6 actionable storage buckets by **`bytesPerItem`**, and reports the **Top-100 Pareto Quota Share** (`23.73 ms` on 50k items, `98.93 ms` on 500k items).
- **Automation Playbooks & Rules Engine (`playbooks.ts`)**: 4 built-in multi-step cleanup playbooks (`BUILTIN_PLAYBOOKS`) plus importable/exportable JSON rules evaluated instantaneously via shared `ColumnarMediaIndex` dry-run simulation, executed with `stopEpoch` mid-run cancellation, 1-Item Canary mode, and inline 2-step Arm/Confirm confirmation.
- **Chrome Web Store & Firefox AMO Production Submission Pack**: Hardened least-privilege MV3 manifests (`activeTab`, `scripting`, `16/32/48/128` PNG icons, native `world: "MAIN"` on both Chrome ≥ 111 & Firefox ≥ 128, ≤ 132-char description), hosted **[Privacy Policy](https://muhib-karim.github.io/google-photos-toolbox/privacy.html)**, copy-paste **[Store Submission Guide (`docs/CHROME_WEB_STORE.md`)](docs/CHROME_WEB_STORE.md)**, exact 1× 24-bit RGB promotional tiles (`docs/assets/store/`), and automated policy tests (`tests/cws-policy.test.ts`).

<p align="center">
  <img src="docs/assets/brand/poster.png" alt="Google Photos Toolbox v3.0 Architecture and Performance Evidence" width="100%" />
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
      <img src="docs/assets/screenshots/desktop-pro-tools.png" alt="Desktop v3.0 Pro Tools Suite (7 Local Engines)" width="100%" />
      <br /><strong>v3.0 Pro Tools Suite (7 Engines)</strong> — Migration Bridge, Takeout Reconciler, Non-Lossy Duplicate Merge, Shared Quota Audit, Multi-Account Diff, Burst &amp; ROI Triage, and Automation Playbooks.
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

Every release artifact is compiled deterministically from one audited TypeScript codebase with zero runtime dependencies and published `SHA256SUMS.txt` on [GitHub Releases](https://github.com/muhib-karim/google-photos-toolbox/releases/latest).
Read the plain-English **[Install Guide (`docs/INSTALL.md`)](docs/INSTALL.md)**, **[Troubleshooting & FAQ (`docs/TROUBLESHOOTING.md`)](docs/TROUBLESHOOTING.md)**, and **[Chrome Web Store Submission Guide (`docs/CHROME_WEB_STORE.md`)](docs/CHROME_WEB_STORE.md)**.

| Platform / Browser | Recommended Install Method | Artifact |
| --- | --- | --- |
| **Desktop Chrome, Edge, Brave, Arc, Vivaldi, Opera** | Native Manifest V3 Extension (`world: "MAIN"`) or Tampermonkey / Violentmonkey | [`google-photos-toolbox-chromium-mv3.zip`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-chromium-mv3.zip) · [`.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) |
| **Firefox Desktop & Firefox for Android (≥ 128)** | Violentmonkey / Tampermonkey or Native WebExtension (`.xpi`, native `world: "MAIN"`) | [`.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) · [`google-photos-toolbox-firefox.xpi`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-firefox.xpi) |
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

## Reproducible `v3.0` Cloud Benchmarks & 500k Scale Verification

Run `pnpm bench` locally to generate [`benchmarks/results.json`](benchmarks/results.json) on your own hardware. `v3.0.0` x86_64 Colab cloud results (`AMD EPYC 7B12`, 2 vCPU, Node `v22.23.5`) are archived in [`benchmarks/results-x86_64.json`](benchmarks/results-x86_64.json) and [`benchmarks/stress-500k.json`](benchmarks/stress-500k.json).

<!-- BENCHMARK_TABLE_START -->
| Benchmark | Legacy / Baseline | `v3.0.0` x86_64 Colab (`AMD EPYC 7B12`) | Measured Gain / Notes |
| --- | ---: | ---: | --- |
| Repeat Multi-Filter Query (50,000 items, 9 filters) | 8,371.92 ms | **1.91 ms** | **4,386.8× faster** (zero RPCs) |
| Pure CPU Columnar Bitset Filter (50,000 items, 9 filters) | 51.92 ms | **1.91 ms** | **27.2× faster** (`1,384` exact matches) |
| 64-bit Online MIH Clustering (10,000 images @ 0.95) | 287.63 ms | **21.94 ms** | **13.1× faster** (`400` exact clusters) |
| Chunked IDB v2 Write + Reopen Read (25,000 items) | 1,017.80 ms (v1) | **239.08 ms** | **4.3× faster** (`2,048`-item pages) |
| Album Ordering Network Calls (`QD9nKf`, 1,000 items) | 1,000 POSTs | **2 POSTs** | **500× fewer requests** |
| Per-Item Metadata RPCs (`fDcn4b` + `AQNOFd`, 1,000 items) | 2,000 POSTs | **100 POSTs** | **20× fewer requests** |
| UI Log Throughput (10,000 entries, 500-cap RingLog) | 672.73 ms | **3.53 ms** | **190.7× faster** ($O(1)$ memory) |
| `v3.0` Burst & 6-Bucket ROI Triage (50,000 items) | — | **23.73 ms** | 86 bursts, 6 ROI buckets, Pareto `2.4%` |
| `v3.0` Multi-Account 3-Tier Diff (50k vs 10k items) | — | **165.86 ms** | 10,000 matched across 3 tiers |
| `v3.0` Playbooks Columnar Dry-Run (4 playbooks, 50k items) | — | **209.60 ms** | 134,159 step matches across 12 rules |
<!-- BENCHMARK_TABLE_END -->

### 500,000-Photo Scale & Pro Engine Stress Verification (`tests/e2e/stress-500k.mjs`)

| 500k Scale Stress Workload (`benchmarks/stress-500k.json`) | x86_64 Colab (`AMD EPYC 7B12`, Node 22) | Verified Result | Status |
| --- | ---: | --- | :---: |
| 500,000-item `ColumnarMediaIndex.build` + 9-predicate query | **272.17 ms** build / **43.60 ms** query | 65,160 matched | ✅ PASS |
| 500,000-item single-pass `analyzeStorageFast` | **30.56 ms** | Full byte & media breakdown | ✅ PASS |
| 100,000-image online 64-bit MIH clustering | **82.69 ms** | 4,000 exact clusters | ✅ PASS |
| 100,000-item Chunked IDB v2 write / full account read | **471.00 ms** / **479.00 ms** | 2,048-item contiguous pages | ✅ PASS |
| 500,000-item `forecastStorageQuota` | **1,274.76 ms** | 12m UTC series + recipes + health | ✅ PASS |
| 500,000-item `auditSharedLibraryQuota` | **552.99 ms** | Zero cross-album double count | ✅ PASS |
| 500,000-item `analyzeBurstsAndStorageRoi` | **98.93 ms** | 450 burst groups + 6 ROI buckets | ✅ PASS |
| 250,000 vs 50,000 `diffAccountLibraries` | **1,071.52 ms** | 3-tier `O(P + S)` cross-account diff | ✅ PASS |
| 500,000-item 4-playbook `simulatePlaybook` sweep | **1,819.31 ms** | Shared columnar dry-run | ✅ PASS |
| 100,000-line `RingLog` throughput (500 retained) | **25.96 ms** | Bounded $O(1)$ ring buffer | ✅ PASS |

*(Legacy 100k stress suite [`tests/e2e/stress-100k.mjs`](tests/e2e/stress-100k.mjs) also passes all 10/10 checks, and optional Rust/WASM parity benchmarks in [`benchmarks/bench_rust_accel.mjs`](benchmarks/bench_rust_accel.mjs) / [`benchmarks/results-rust-accel.json`](benchmarks/results-rust-accel.json) show **11.47×** quota forecasting, **3.79×** 20k MIH clustering, **2.90×** 100k exact dedup, and **7.09×** inverted-index album union speedups.)*

### ISTQB Verification & Multi-Engine Real Browser E2E (`docs/TEST_PLAN.md` · `benchmarks/e2e-verification.json`)

Every release is verified to **ISTQB / ISO/IEC/IEEE 29119** standards (**235/235 Vitest tests across 15 suites** + **73/73 real browser Playwright assertions across all 3 engines under live Google Photos `'strict-dynamic'` + Trusted Types CSP** + independent adversarial & visual QA audits):

| Real Browser Engine | Desktop 50k Sandbox, Live Worker Offload & 7 Pro Tools | Mobile Touch (`390×844`) + Shared Audit | Live Dual CSP (`strict-dynamic` + TT) + Real IDB v2 | Native Extension / Nonce Bookmarklet / `/privacy.html` | Score |
| --- | :---: | :---: | :---: | :---: | :---: |
| **Chromium 134** (Chrome/Edge/Brave/Kiwi) | ✅ PASS (`mode=worker` + 19.0× filter) | ✅ PASS (`0px` overflow) | ✅ PASS (0 CSP violations) | ✅ Real `--load-extension` CWS MV3 + Nonce Loader | **25 / 25** |
| **Firefox 135** (Desktop & Android ≥ 128) | ✅ PASS (`mode=worker` + 29.3× filter) | ✅ PASS (`0px` overflow) | ✅ PASS (0 CSP violations) | ✅ Native `world: "MAIN"` `.xpi` + Nonce Loader | **24 / 24** |
| **WebKit 18.4** (iOS/iPadOS/macOS Safari) | ✅ PASS (`mode=worker` + 140.0× filter) | ✅ PASS (`0px` overflow) | ✅ PASS (0 CSP violations) | ✅ SPA `/lockedfolder` + Nonce Loader + `/privacy.html` | **24 / 24** |

### Verified Artifact Weights (`pnpm build`)

| Target | File | Raw Size | Gzipped / Archive |
| --- | --- | ---: | ---: |
| **Universal Userscript** | `dist/google-photos-toolbox.user.js` | 301.10 KiB | **94.46 KiB gzip** |
| **Chromium MV3 Extension (CWS Ready)** | `dist/google-photos-toolbox-chromium-mv3.zip` | 105.82 KiB | Complete `.zip` w/ 16/32/48/128 PNG icons |
| **Firefox Desktop + Android (Native `MAIN`)** | `dist/google-photos-toolbox-firefox.xpi` | 105.85 KiB | Complete `.xpi` w/ `gecko_android` ≥ 128 |
| **Stock Mobile Bookmarklet** | `dist/bookmarklet-loader.txt` | **0.42 KiB** | 432 bytes (CSP-nonce + Trusted Types loader) |
| **Live 50k Showcase Bundle** | `docs/demo-bundle.js` | 314.15 KiB | **99.84 KiB gzip** |

> **Honest Engineering Note:** Client-side Columnar Bitset filtering (`1.91 ms` on 50k items), Chunked IDB v2 (`4.3×`), Online MIH clustering + Transferable Web Workers (`13.1×–90×`), Quota Forecasting, Burst & ROI Triage, Multi-Account Diff, Playbook simulation, RingLog rendering (`190.7×`), and HTTP multiplexing deliver real, reproducible speedups. However, **cold first-time library ingestion** and **bulk server mutations** (trashing, archiving, timestamp writes) remain fundamentally bounded by Google Photos' own server processing time and per-account rate limits. Toolbox uses AIMD adaptive concurrency and jittered backoff to run right at Google's safe throughput ceiling without triggering 429 failures.

---

## Feature Comparison

| Capability | Google Photos Toolbox `v3.0` | GPTK v3.3.1 | MGP (Morphe Android) |
| --- | :---: | :---: | :---: |
| Desktop Browsers (Chrome, Firefox, Edge, Safari) | ✅ CWS MV3 / XPI / Userscript | ✅ Userscript only | ❌ Android APK only |
| Mobile Browsers (Android + iOS) | ✅ Bottom Sheet + Wake Lock + Bookmarklet | ⚠️ Desktop modal | ✅ Native Android UI |
| Zero APK Patching / No Device Spoofing Risk | ✅ Standard `photos.google.com` session | ✅ Standard web session | ❌ Patched APK + MicroG |
| Columnar Bitsets + Transferable Web Worker Pool | ✅ `1.91 ms` 50k query + zero-copy Worker | ❌ Multi-pass spread | ✅ Local SQLite WHERE |
| Multi-Account Diff, Burst/ROI Triage & Playbooks | ✅ 3-tier diff, 6 buckets, 4 playbooks + JSON | ❌ No | ❌ No |
| Immich / PhotoPrism / ExifTool Migration Bridge | ✅ Manifest + Sync Script + Sidecars | ❌ No | ❌ No |
| Takeout Diff & Cloud Date Reconciliation | ✅ 5 formats + 20× mux `DaSgWe` | ❌ No | ❌ No |
| Non-Lossy Duplicate Merge (Metadata Union) | ✅ Captions + Favs + Albums before trash | ❌ No | ❌ No |
| Quota Burn-Rate Forecast & Health Score | ✅ 12m SVG chart + fill date + runway | ❌ No | ⚠️ Static breakdown |
| Partner & Shared-Library Quota Audit | ✅ Per-album invisible hog audit + CSV | ❌ No | ❌ No |
| Local Library Index | ✅ Chunked IDB v2 (2048-item pages) + Columnar cache | ❌ Re-fetches every run | ✅ Reads app SQLite DB |
| Visual Similarity Deduplication | ✅ Online 4×16 64-bit MIH + exact-hash collapse | ✅ Uncached Blob dHash | ⚠️ O(n²) brute-force |
| 20× Multiplexed `batchexecute` + 500× Album Order | ✅ Yes (`fDcn4b`, `AQNOFd`, `DaSgWe`, `QD9nKf`) | ❌ 1 RPC / POST | N/A |
| Dry-Run Preview + 1-Item Canary + Checkpoints | ✅ Inline 2-step Arm/Confirm + IDB resume | ❌ No | ⚠️ Preview only |
| Trusted Types Clean & Zero Runtime Deps | ✅ Pure DOM/SVG + `'gptb_worker'` (`~94.5 KiB` gz) | ❌ Overwrites default policy | ❌ Native APK + GmsCore |

---

## Console & Automation API (`window.gptb`)

Toolbox exposes its full Pro engine programmatically on `window.gptb` (alongside backwards-compatible `window.gptkApi` / `window.gptkCore` aliases):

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

// 5. Diff primary library against a secondary AccountSnapshot JSON
const secondarySnapshot = await window.gptb.core.exportAccountSnapshot();
const diff = await window.gptb.core.diffAgainstAccount(secondarySnapshot);
console.log(diff.summary.duplicateWasteBytes, diff.captionBackfills.length);

// 6. Triage rapid photo bursts & rank 6 Storage ROI cleanup buckets
const triage = await window.gptb.core.analyzeBurstsAndRoi({ burstWindowSec: 8, minBurstSize: 3 });
console.log(triage.totalBurstGroups, triage.top100ParetoSharePct, triage.roiBuckets);

// 7. Dry-run Automation Playbooks over the cached ColumnarMediaIndex
const playbooks = await window.gptb.core.getPlaybooks();
const sim = await window.gptb.core.simulatePlaybook(playbooks[0]);
console.log(sim.totalMatchedItems, sim.totalReclaimableBytes);
```

---

## Documentation & Development

- **[Install Guide (`docs/INSTALL.md`)](docs/INSTALL.md)** — 60-second walkthrough for Desktop & Mobile browsers + SHA-256 verification
- **[Chrome Web Store & Firefox AMO Pack (`docs/CHROME_WEB_STORE.md`)](docs/CHROME_WEB_STORE.md)** — Complete store listing, permission justifications, promo assets & reviewer guide
- **[Privacy Policy (`docs/PRIVACY_POLICY.md`)](docs/PRIVACY_POLICY.md)** — Hosted at [privacy.html](https://muhib-karim.github.io/google-photos-toolbox/privacy.html) (zero data collection)
- **[ISTQB Master Test Plan (`docs/TEST_PLAN.md`)](docs/TEST_PLAN.md)** — ISO/IEC/IEEE 29119 Traceability Matrix (`REQ-01..REQ-28`) & safety invariants
- **[Cloud End-User Agent QA Harness (`qa-agent/README.md`)](qa-agent/README.md)** — Autonomous multi-browser persona matrix, zero-secret Ollama setup, UX telemetry & Judge release gate
- **[Troubleshooting & FAQ (`docs/TROUBLESHOOTING.md`)](docs/TROUBLESHOOTING.md)** · **[Architecture (`ARCHITECTURE.md`)](ARCHITECTURE.md)** · **[Security Policy (`SECURITY.md`)](SECURITY.md)** · **[Contributing (`CONTRIBUTING.md`)](CONTRIBUTING.md)** · **[Changelog (`CHANGELOG.md`)](CHANGELOG.md)**

Requires **Node.js 22+** and **pnpm 11+**:

```bash
pnpm install
pnpm typecheck   # Strict TypeScript check (tsc --noEmit)
pnpm lint        # ESLint across src/, scripts/, benchmarks/, tests/
pnpm test        # 235 ISTQB + Rust/WASM parity Vitest tests across 15 suites
pnpm build       # Builds all 5 targets into dist/ and docs/
pnpm build:wasm  # Optional: compile rust/gptb-wasm (Node + Web targets)
pnpm bench       # Runs head-to-head benchmark suite -> benchmarks/results.json
pnpm bench:rust  # Optional: benchmark Pure-TS vs Rust/WASM parity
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

---

## Credits & License

Licensed under the [MIT License](LICENSE) © 2026 Muhib Karim. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) for upstream MIT attributions.

Google Photos `batchexecute` RPC endpoint conventions and anonymized parser test fixtures in `tests/fixtures/parser/` are derived from [xob0t/Google-Photos-Toolkit](https://github.com/xob0t/Google-Photos-Toolkit) under the MIT License.
