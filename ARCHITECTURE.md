# Architecture (`v3.0` Pro Toolbox)

Google Photos Toolbox is engineered from first principles to make large-library Google Photos organization, migration, reconciliation, burst/ROI triage, cross-account diffing, and quota analytics (10k–500k+ items) feel instant on both Desktop and Mobile browsers without relying on any external backend or third-party runtime libraries.

## System Overview

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                        Platform Delivery Layer                             │
│  Userscript (.user.js) │ CWS Chromium MV3 (MAIN) │ Firefox XPI (Desktop+Droid) │
│  432B CSP-Nonce Bookmarklet │ GitHub Pages 50k Sandbox + Privacy Policy    │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ bootToolbox() + 'gptb:toggle' event
┌────────────────────────────────────▼───────────────────────────────────────┐
│                Shadow DOM Responsive UI — 6 Tabs (src/ui/)                 │
│  Dashboard (Quota Forecast SVG + Health Score) │ Filter & Preview Grid     │
│  Actions (Canary + 2-Step Arm/Confirm) │ Pro Tools (7-Section Workspace)   │
│  Date Restorer │ rAF RingLog (O(1) ring buffer) │ Wake Lock Guard          │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ Typed Events + stopEpoch Abort Guard
┌────────────────────────────────────▼───────────────────────────────────────┐
│                    Core Orchestration Engine (src/engine/)                 │
│  ┌──────────────────────┐ ┌────────────────────────┐ ┌───────────────────┐ │
│  │ Columnar Bitsets     │ │ Online 4×16 64-bit MIH │ │ ComputeWorkerPool │ │
│  │ + 256-Item Zone Maps │ │ + Exact-Hash Collapse  │ │ (Transferable +   │ │
│  │ + Fused Single-Pass  │ │ (Zero-Singleton DSU)   │ │  Trusted Types)   │ │
│  └──────────────────────┘ └────────────────────────┘ └───────────────────┘ │
│  ┌───────────────────────────────────────────────────────────────────────┐ │
│  │ v3.0 Pro Local Engines (7 Pillars)                                    │ │
│  │ Migration Bridge │ Takeout Reconciler │ Non-Lossy Duplicate Merger    │ │
│  │ Quota Forecaster & Health Score       │ Shared/Partner Quota Auditor  │ │
│  │ Multi-Account Diff │ Burst & ROI Triage │ Automation Playbooks        │ │
│  └───────────────────────────────────────────────────────────────────────┘ │
└──────────────────┬───────────────────────────────────┬─────────────────────┘
                   │                                   │
┌──────────────────▼───────────────┐ ┌─────────────────▼─────────────────────┐
│ Local Delta Index (src/storage/) │ │ Multiplexed RPC Client (src/api/)     │
│ Chunked Page-Packed IDB v2       │ │ 20× batchexecute Envelope Packing     │
│ (2048-item pages + Columnar RAM) │ │ AIMD Concurrency + 429 Backoff        │
│ Delta cursor stops on known key  │ │ Dynamic WIZ_global_data Session Read  │
└──────────────────────────────────┘ └───────────────────────────────────────┘
```

---

## 1. Multiplexed `batchexecute` RPC Protocol (`src/api/`)

Google Photos exposes internal RPCs via `/_/PhotosUi/data/batchexecute` using the `f.req` nested array envelope:

```text
f.req = JSON.stringify([
  [
    ["rpcid_1", JSON.stringify(payload_1), null, "1"],
    ["rpcid_2", JSON.stringify(payload_2), null, "2"],
    ...
    ["rpcid_20", JSON.stringify(payload_20), null, "20"]
  ]
])
```

- **20× Envelope Multiplexing:** Packs up to `multiplexBatchSize` (default **20**) independent per-item RPCs (`fDcn4b`, `AQNOFd`, `DaSgWe`) into a single HTTP POST with unique index tags (`"1".."20"`), then demultiplexes length-prefixed `wrb.fr` response frames back to each caller's promise independently (fail-closed per item; partial failures never discard succeeded sibling calls).
- **Batched Album Reordering (`QD9nKf`):** Packs up to 500 `mediaKey` entries per `QD9nKf` request — cutting 1,000-item album reorders from 1,000 requests down to 2 (**500× reduction**).
- **AIMD Concurrency Controller (`src/api/aimd.ts`):** Additive increase on consecutive clean responses, multiplicative decrease on HTTP 429 / 5xx with jittered exponential backoff and `Retry-After` respect.
- **Dynamic Session Resolution (`src/env/session.ts`):** Reads `WIZ_global_data` (`SNlM0e`, `FdrFJe`, `cfb2h`, `eptZe`, `oPEP7c`, `Dbw5Ud`) dynamically per request so SPA navigation into `/lockedfolder` (refreshing `rapt`) or multi-account URLs (`/u/1/`) works without page reloads.

---

## 2. Chunked Page-Packed Local Delta Index & Columnar Cache (`src/storage/`)

- **IndexedDB Schema (`gptb_index_v1`, `DB_VERSION = 2`)**, strictly scoped per Google account (`${account}::${key}`):
  - `media_chunks` (`MEDIA_CHUNK_SIZE = 2048` items/record) and `hash_chunks` (`HASH_CHUNK_SIZE = 4096` hashes/record) replace per-item IDB rows with contiguous page-packed blobs (**4.3× faster** 25k write + reopen read: `1,017.80 ms → 239.08 ms`), with transparent read migration from v1 `media` / `hashes` stores and $O(1)$ swap-remove deletions.
  - Legacy/control stores retained: `albums`, `checkpoints`, `meta`, plus `listIndexedAccounts()` discovery.
- **Write-Invalidated RAM & `ColumnarMediaIndex` Cache (`src/storage/idb-index.ts`):** First query hydrates items and builds a cached `ColumnarMediaIndex` lazily via `getColumnarIndex()`; subsequent filter, storage analysis, and playbook dry-run calls evaluate directly over typed-array bitsets in sub-millisecond time. Every mutation (`putMediaBatch`, `deleteMediaKeys`, `clearAccount`, `close`) invalidates both caches immediately.
- **Delta Sync (`src/storage/delta-sync.ts`):** Walks timeline pages newest-first and stops on contiguous overlap of known `mediaKey`s while preserving previously enriched `EWgK9e` fields and cached dHashes. Cold-start sync supports parallel timestamp slices.
- **Memory Fallback:** Automatically degrades to an in-memory store in private/restricted tabs, Node Vitest runs, and the 50k live demo sandbox.

---

## 3. Columnar Bitsets, Online MIH & Transferable Worker Pool (`src/engine/`)

- **Columnar Bitsets & Zone Maps (`src/engine/columnar-index.ts`):** `ColumnarMediaIndex.build()` packs booleans into `Uint32Array` words, timestamps/sizes/dimensions into `Float64Array` columns, 256-item block min/max zone maps (skipping whole 256-item blocks when numerical/date ranges fail), and 4-char filename prefix/extension bitsets with sound exact-regex bypass (`^PFX4.*\.ext$`) — filtering **50,000 items in 1.91 ms (27.2× faster than legacy multi-pass on x86_64 Colab)** and computing `analyzeStorageFast` over **500,000 items in 30.56 ms**.
- **Online 4×16 64-bit MIH (`src/engine/similarity.ts`):** Collapses exact 64-bit hash matches via lossless open addressing before running online 4×16 pigeonhole band probing with reusable typed scratch arrays and zero-singleton `collectDsuClusters` (**13.1× faster** on 10k images in Node `21.94 ms`, **18×–90×** live in browsers, and 100k items in `82.69 ms`) with **100% mathematical parity** to $O(N^2)$ brute force.
- **Trusted-Types-Safe Transferable Web Worker Pool (`src/engine/worker-pool.ts`):** `ComputeWorkerPool` lazily creates an inline `Blob` Worker using a dedicated named `'gptb_worker'` Trusted Types policy when page CSP permits script URLs (guarding strict nonce enforcement via `document.scripts[i].nonce`) and transfers `Uint32Array` buffers zero-copy (`postMessage(..., [buf])`), transparently falling back on-thread if strict CSP or Worker errors occur.
- **Optional Rust/WASM Parity Bridge (`rust/gptb-wasm`, `src/engine/wasm-accel.ts`):** Node and library consumers can optionally register the compiled `gptb-wasm` backend via `registerWasmBackend()` for hardware `i32.popcnt` MIH, flat exact-dup clustering, E7 geo bucketing, fuzzy Takeout matching, and flat quota forecasting with 100% Pure-TS parity; standalone browser IIFE builds fold `__GPTB_DISABLE_WASM__ = true` at compile time to keep bundles lean.

---

## 4. `v3.0` Pro Toolbox Local Engines & Shared Primitives (`src/engine/`)

All eight Pro/core engines share zero-dependency pure primitives (`src/engine/shared.ts`: RFC 4180 + OWASP CSV guarding, E7 GPS normalization in `src/engine/geo.ts`, date/timezone normalization, byte accounting, async concurrency pooling) and declarative Shadow DOM primitives (`src/ui/dom-helpers.ts`).

### 4.1 Migration Bridge (`src/engine/migration-bridge.ts`)
- **Immich v1 Manifest (`gptb-immich-manifest/1.0`)** + generated zero-dependency Node 22+ `immich-sync-albums.mjs` companion script (reads `IMMICH_URL`/`IMMICH_API_KEY` solely from `process.env`; supports `--dry-run`; uses single-line `//` header comments stripping newlines and `*/` to prevent comment-breakout injection).
- **PhotoPrism / ExifTool `-json=` Sidecars:** Emits `DateTimeOriginal`, `CreateDate`, `OffsetTimeOriginal`, `Description`/`ImageDescription`/`XMP-dc:Description`, absolute `GPSLatitude`/`GPSLongitude` + N/S/E/W refs (ignoring `(0,0)` sentinels), sorted `Keywords` (albums), `Rating: 5` (favorites), and `XMP:Label: 'Archived'`. Reduces untrusted filenames to sanitized basenames (blocking `../` path traversal) and prefixes leading `-` filenames with `./` (blocking CLI-option spoofing).
- **Portable CSV/JSON & Pre-Flight Completeness Meter:** Single-pass $O(n)$ `buildImmichManifest` preflight stats + RFC 4180 CSV with OWASP spreadsheet formula neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`, and leading whitespace/zero-width/BOM-prefixed formulas) on untrusted text columns.

### 4.2 Takeout Reconciliation (`src/engine/takeout-reconciler.ts`)
- **5-Format Auto-Detector:** `exiftool-json` (direct output of `google-takeout-metadata-fixer` + ExifTool), Google Takeout `.supplemental-metadata.json`/`.json` sidecars (including localized `-edited` and exact `(1)`/`(2)` duplicate indices), structured fixer JSON, RFC 4180 fixer CSV, and `gptk-date-restorer` tuples.
- **Ambiguity-Safe Diffing:** Matches by `exact-key` → unique `exact-filename` → single-candidate `disambiguated` creation window. Both multi-candidate cloud ambiguity AND many-to-one conflicting input filename collisions downgrade all conflicting rows to `ambiguous` so no wrong photo is ever overwritten.
- **20× Multiplexed Cloud Fixer:** Feeds actionable mismatches into `DateRestorerEngine` (`DaSgWe` with recursive bisection, cooperative `isActive` stop guard, and 1-Item Canary) and optional fail-closed 20× multiplexed description backfill (`AQNOFd`), reconciling confirmed writes back into `LibraryIndexStore`.

### 4.3 Non-Lossy Duplicate Merge (`src/engine/duplicate-merger.ts`)
- **Two-Phase Safety Invariant:**
  1. **Metadata Union Phase:** Upgrades winner caption (`fill-missing` or `concat-unique`), promotes `isFavorite`, unions private (`E1Cajb`) and shared (`laUYf`) album memberships using persisted `missingAlbumIsShared` flags, and optionally inherits an earlier verified taken date (`MAX_VALID_DATE_MS`-guarded).
  2. **Protected Trash Phase:** A cluster's losers are eligible for `moveItemsToTrash` **only if** 100% of that cluster's winner metadata upgrades succeeded **and** `trashLosers: true` **and** the loser's `dedupKey` is **not** in the global `winnerDedupKeys` set (protecting kept winners in shared-`dedupKey` exact-duplicate clusters).

### 4.4 Quota Forecasting & Library Health Score (`src/engine/quota-forecast.ts`)
- Builds a deterministic 12-month UTC time-series (`YYYY-MM`), calculates a 60/40 recency-weighted 6-month burn rate + `accelerating`/`steady`/`decelerating` trend, projects fill date and `daysUntilFull` (`critical` ≤ 90d, `warning` ≤ 270d, `healthy`, `full`, `no-data`), ranks Smart Recipes by reclaimable bytes and **`+months runway`**, and scores the library across 5 transparent 20-point health dimensions (`0–100`, Grade `A–F`).

### 4.5 Partner & Shared-Library Quota Audit (`src/engine/shared-audit.ts`)
- Single-pass `mediaKey`-deduplicated accounting across shared albums, non-owned saved items (`isOwned === false && takesUpSpace === true`), and optional partner-shared items — preventing cross-album double counting, ranking shared albums by consuming bytes, estimating conservative Storage-Saver reclaim potential (`0.6×`), and exporting formula-safe CSV reports.

### 4.6 Multi-Account Diff (`src/engine/multi-account-diff.ts`)
- Exports self-contained `AccountSnapshot` v1 JSONs (`gptb-account-snapshot/1.0`, or ingests Immich manifests) and runs 3-tier $O(P + S)$ matching (**Exact `dedupKey`** → **Near-exact 64-bit dHash** → **Filename + Size + 10s window**) to pinpoint cross-account duplicate waste, primary-only / secondary-only uniques, and missing caption or GPS backfills (with OWASP-safe CSV export).

### 4.7 Burst Group & 6-Bucket Storage ROI Triage (`src/engine/burst-triage.ts`)
- Sorts chronologically to isolate rapid multi-shot camera bursts within configurable second/shot thresholds while protecting the highest-scoring keeper (`score = favorite*40 + described*20 + res*1e-6`), classifies quota-consuming media into **6 Storage ROI buckets** ranked by **`bytesPerItem`**, and reports the **Top-100 Pareto Quota Share** (`23.73 ms` on 50k items, `98.93 ms` on 500k items).

### 4.8 Automation Playbooks & Rules Engine (`src/engine/playbooks.ts`)
- Evaluates 4 built-in multi-step cleanup recipes (`BUILTIN_PLAYBOOKS`) plus validated user JSON rules against the shared `ColumnarMediaIndex` in dry-run simulation mode (`simulatePlaybook`), and executes actions safely via `ToolboxCore` with per-run `stopEpoch` cancellation, 1-Item Canary mode, and inline 2-step Arm/Confirm confirmation.

---

## 5. Responsive Shadow DOM UI & Chrome Web Store MV3 Architecture (`src/ui/`, `src/platforms/`)

- **Zero-Leak Shadow DOM + Trusted Types Discipline:** Open Shadow Root using strictly `document.createElement`, `document.createElementNS`, `textContent`, and `replaceChildren()`. Zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `eval`, `new Function`, or `trustedTypes.createPolicy('default', ...)`.
- **6-Tab Ergonomics (`ToolboxApp`):** Desktop command drawer + mobile bottom sheet (`44px+` touch targets, auto-centered active mobile tab, scroll-top reset on tab switch, Screen Wake Lock guard, O(1) rAF-coalesced `RingLog`).
- **Chrome Web Store & Firefox AMO Compliance (`src/platforms/extension-*`, `docs/CHROME_WEB_STORE.md`, `docs/privacy.html`):** Least-privilege manifests (`activeTab`, `scripting`, `host_permissions: ["https://photos.google.com/*"]`, `16/32/48/128` PNG icons, zero remote code), verified automatically by `tests/cws-policy.test.ts`.

---

## 6. Cross-Platform Packaging & ISTQB Verification (`scripts/build.mjs`, `docs/TEST_PLAN.md`)

One TypeScript codebase compiles deterministically via `esbuild` into **5 distribution targets**:

| Target | Entry | Output | Notes |
| --- | --- | --- | --- |
| Universal Userscript | `entry-userscript.ts` | `dist/google-photos-toolbox.user.js` (`~94.5 KiB` gz) | Tampermonkey / Violentmonkey / Safari Userscripts / Stay |
| Chromium MV3 Extension | `entry-extension.ts` | `dist/google-photos-toolbox-chromium-mv3.zip` (`~105.8 KiB`) | CWS-ready `"world": "MAIN"` — Desktop Chromium + Android Kiwi/Quetta/Lemur/Mises |
| Firefox WebExtension | `entry-extension.ts` | `dist/google-photos-toolbox-firefox.xpi` (`~105.9 KiB`) | Native MV3 `"world": "MAIN"` for `gecko` + `gecko_android` ≥ 128.0 (zero `web_accessible_resources`) |
| Mobile Bookmarklet | `entry-bookmarklet.ts` | `dist/bookmarklet-loader.txt` (`432 B`) & `bookmarklet-inline.txt` | Live CSP-nonce + cached Trusted Types loader; auto-opens mobile bottom sheet on tap |
| Interactive 50k Demo | `entry-demo.ts` | `docs/demo-bundle.js` (`~99.8 KiB` gz) | Powers the live GitHub Pages 50,000-photo sandbox & live CPU/Worker benchmark |

See [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md) for the complete ISO/IEC/IEEE 29119 Master Test Plan, Requirements Traceability Matrix (`REQ-01`–`REQ-28`), 235 automated Vitest tests (15 suites), 73 multi-engine real-browser Playwright assertions (under Google Photos' exact dual `'strict-dynamic'` + Trusted Types CSP), and 100k/500k scale stress benchmarks.

## Honest Performance Boundaries

Toolbox accelerates everything controlled by the client, local columnar/IDB v2 indexing, Worker offload, and protocol framing (**4,386.8×** repeat query speedup, **27.2×** pure-CPU columnar filter, **500×** fewer album-order RPCs, **20×** fewer metadata RPCs, **13.1×–90×** online MIH clustering, **190.7×** RingLog throughput, and **4.3×** IDB v2 throughput). **Cold first-time library ingestion** and **bulk server mutations** remain fundamentally bounded by Google Photos' own server processing time and per-account rate limits, managed cleanly via AIMD adaptive concurrency, jittered backoff, and resumable IndexedDB checkpoints.
