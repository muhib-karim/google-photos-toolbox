# Architecture (`v2.0` Pro Toolbox)

Google Photos Toolbox is engineered from first principles to make large-library Google Photos organization, migration, reconciliation, and quota analytics (10k–200k+ items) feel instant on both Desktop and Mobile browsers without relying on any external backend or third-party runtime libraries.

## System Overview

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                        Platform Delivery Layer                             │
│  Userscript (.user.js) │ CWS Chromium MV3 (MAIN) │ Firefox XPI (Desktop+Droid) │
│  332B Mobile Bookmarklet │ GitHub Pages 50k Sandbox + Hosted Privacy Policy │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ bootToolbox() + 'gptb:toggle' event
┌────────────────────────────────────▼───────────────────────────────────────┐
│                Shadow DOM Responsive UI — 6 Tabs (src/ui/)                 │
│  Dashboard (Quota Forecast SVG + Health Score) │ Filter & Preview Grid     │
│  Actions (Canary + 2-Step Arm/Confirm) │ Pro Tools (4-Section Workspace)   │
│  Date Restorer │ rAF RingLog (O(1) ring buffer) │ Wake Lock Guard          │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ Typed Events + Cooperative Stop Guard
┌────────────────────────────────────▼───────────────────────────────────────┐
│                    Core Orchestration Engine (src/engine/)                 │
│  ┌──────────────────────┐ ┌────────────────────────┐ ┌───────────────────┐ │
│  │ Single-Pass Fused    │ │ Multi-Index Hashing    │ │ Resumable Job     │ │
│  │ Predicate Compiler   │ │ (MIH) 64-bit dHash     │ │ Checkpoints +     │ │
│  │ (Zero Array Cloning) │ │ Pigeonhole Clustering  │ │ 1-Item Canary     │ │
│  └──────────────────────┘ └────────────────────────┘ └───────────────────┘ │
│  ┌───────────────────────────────────────────────────────────────────────┐ │
│  │ v2.0 Pro Local Engines                                                │ │
│  │ Migration Bridge │ Takeout Reconciler │ Non-Lossy Duplicate Merger    │ │
│  │ Quota Forecaster & Health Score       │ Shared/Partner Quota Auditor  │ │
│  └───────────────────────────────────────────────────────────────────────┘ │
└──────────────────┬───────────────────────────────────┬─────────────────────┘
                   │                                   │
┌──────────────────▼───────────────┐ ┌─────────────────▼─────────────────────┐
│ Local Delta Index (src/storage/) │ │ Multiplexed RPC Client (src/api/)     │
│ Account-partitioned IndexedDB    │ │ 20× batchexecute Envelope Packing     │
│ Write-invalidated RAM read cache │ │ AIMD Concurrency + 429 Backoff        │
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

## 2. Persistent Local Delta Index & RAM Read-Through Cache (`src/storage/`)

- **IndexedDB Schema (`gptb_index_v1`)**, strictly scoped per Google account (`${account}::${key}`):
  - `media`, `albums`, `hashes`, `checkpoints`, `meta`.
- **Write-Invalidated Read-Through Cache (`src/storage/idb-index.ts`):** First query hydrates `idbMediaCache` from IndexedDB; subsequent filter/forecast/audit runs serve directly from RAM in single-digit milliseconds without re-deserializing 50,000+ IndexedDB records or cloning per item. Every mutation (`putMediaBatch`, `deleteMediaKeys`, `clearAccount`, `close`) invalidates the cache immediately.
- **Delta Sync (`src/storage/delta-sync.ts`):** Walks timeline pages newest-first and stops on contiguous overlap of known `mediaKey`s while preserving previously enriched `EWgK9e` fields and cached dHashes. Cold-start sync supports parallel timestamp slices.
- **Memory Fallback:** Automatically degrades to an in-memory store in private/restricted tabs, Node Vitest runs, and the 50k live demo sandbox.

---

## 3. Fused Single-Pass Filter Compiler & MIH Deduplication (`src/engine/filters.ts`, `similarity.ts`)

- **Fused Single-Pass Filter:** `compileFilterPredicate(filter)` compiles dates, SI/IEC human sizes, durations, regexes, GPS antimeridian bounding boxes, quality/quota flags, and album sets once into one flat predicate closure — filtering **50,000 items in 2.51 ms (ARM64) / 3.87 ms (x86_64)** with zero array clones.
- **Multi-Index Hashing (MIH) 64-bit dHash:** Splits each 64-bit difference hash into two `Uint32Array` lanes (`hi`, `lo`) and partitions into $m = r + 1$ disjoint bit-bands (pigeonhole principle), verifying candidates with SWAR `popcount32` and merging via Union-Find for **100% mathematical parity** with $O(N^2)$ brute force.

---

## 4. `v2.0` Pro Toolbox Local Engines (`src/engine/`)

### 4.1 Migration Bridge (`src/engine/migration-bridge.ts`)
- **Immich v1 Manifest (`gptb-immich-manifest/1.0`)** + generated zero-dependency Node 22+ `immich-sync-albums.mjs` companion script (reads `IMMICH_URL`/`IMMICH_API_KEY` solely from `process.env`; supports `--dry-run`; uses single-line `//` header comments stripping newlines and `*/` to prevent comment-breakout injection).
- **PhotoPrism / ExifTool `-json=` Sidecars:** Emits `DateTimeOriginal`, `CreateDate`, `OffsetTimeOriginal`, `Description`/`ImageDescription`/`XMP-dc:Description`, absolute `GPSLatitude`/`GPSLongitude` + N/S/E/W refs (ignoring `(0,0)` sentinels), sorted `Keywords` (albums), `Rating: 5` (favorites), and `XMP:Label: 'Archived'`. Reduces untrusted filenames to sanitized basenames (blocking `../` path traversal) and prefixes leading `-` filenames with `./` (blocking CLI-option spoofing).
- **Portable CSV/JSON & Pre-Flight Completeness Meter:** RFC 4180 CSV with OWASP spreadsheet formula neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`, and whitespace-prefixed formulas) on untrusted text columns.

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

---

## 5. Responsive Shadow DOM UI & Chrome Web Store MV3 Architecture (`src/ui/`, `src/platforms/`)

- **Zero-Leak Shadow DOM + Trusted Types Discipline:** Open Shadow Root using strictly `document.createElement`, `document.createElementNS`, `textContent`, and `replaceChildren()`. Zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `eval`, `new Function`, or `trustedTypes.createPolicy('default', ...)`.
- **6-Tab Ergonomics (`ToolboxApp`):** Desktop command drawer + mobile bottom sheet (`44px+` touch targets, auto-centered active mobile tab, scroll-top reset on tab switch, Screen Wake Lock guard, O(1) rAF-coalesced `RingLog`).
- **Chrome Web Store & Firefox AMO Compliance (`src/platforms/extension-*`, `docs/CHROME_WEB_STORE.md`, `docs/privacy.html`):** Least-privilege manifests (`activeTab`, `scripting`, `host_permissions: ["https://photos.google.com/*"]`, `16/32/48/128` PNG icons, zero remote code), verified automatically by `tests/cws-policy.test.ts`.

---

## 6. Cross-Platform Packaging & ISTQB Verification (`scripts/build.mjs`, `docs/TEST_PLAN.md`)

One TypeScript codebase compiles deterministically via `esbuild` (bit-for-bit identical SHA-256 hashes across ARM64 Node 24 and x86_64 Node 22) into **5 distribution targets**:

| Target | Entry | Output | Notes |
| --- | --- | --- | --- |
| Universal Userscript | `entry-userscript.ts` | `dist/google-photos-toolbox.user.js` (`81.71 KB` gz) | Tampermonkey / Violentmonkey / Safari Userscripts / Stay |
| Chromium MV3 Extension | `entry-extension.ts` | `dist/google-photos-toolbox-chromium-mv3.zip` (`93.16 KB`) | CWS-ready `"world": "MAIN"` — Desktop Chromium + Android Kiwi/Quetta/Lemur/Mises |
| Firefox WebExtension | `entry-extension.ts` | `dist/google-photos-toolbox-firefox.xpi` (`93.19 KB`) | Native MV3 `"world": "MAIN"` for `gecko` + `gecko_android` ≥ 128.0 (zero `web_accessible_resources`) |
| Mobile Bookmarklet | `entry-bookmarklet.ts` | `dist/bookmarklet-loader.txt` (`432 B`) & `bookmarklet-inline.txt` | Live CSP-nonce + cached Trusted Types loader; auto-opens mobile bottom sheet on tap |
| Interactive 50k Demo | `entry-demo.ts` | `docs/demo-bundle.js` (`86.88 KB` gz) | Powers the live GitHub Pages 50,000-photo sandbox & live CPU benchmark |

See [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md) for the complete ISO/IEC/IEEE 29119 Master Test Plan, Requirements Traceability Matrix (`REQ-01`–`REQ-22`), 216 automated Vitest tests, 61 multi-engine real-browser Playwright assertions (under Google Photos' exact dual `'strict-dynamic'` + Trusted Types CSP), and 100k scale stress benchmarks.

## Honest Performance Boundaries

Toolbox accelerates everything controlled by the client, local indexing, and protocol framing (**up to 3,327×** repeat query speedup, **500×** fewer album-order RPCs, **20×** fewer metadata RPCs, **12.8×** MIH clustering, **190×** RingLog throughput). **Cold first-time library ingestion** and **bulk server mutations** remain fundamentally bounded by Google Photos' own server processing time and per-account rate limits, managed cleanly via AIMD adaptive concurrency, jittered backoff, and resumable IndexedDB checkpoints.
