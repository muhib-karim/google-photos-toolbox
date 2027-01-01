# Master Test Plan & Requirements Traceability Matrix (ISTQB / ISO/IEC/IEEE 29119)

| Document Attribute | Value |
| :--- | :--- |
| **Product** | Google Photos Toolbox (`google-photos-toolbox`) |
| **Target Release** | `v3.0.0` |
| **Standard Alignment** | ISTQB CTFL/CTAL & ISO/IEC/IEEE 29119-3 (Master Test Plan & RTM) |
| **Test Runner & Tooling** | Vitest `3.x` (Node + `happy-dom` + `fake-indexeddb`), ESLint `9.x`, TypeScript `5.8` (`strict`), Playwright (Chromium + MV3, Firefox, WebKit) |
| **Automated Test Inventory** | **15 Vitest suites / 235 tests** + **73 multi-engine Playwright E2E checks** (live Google Photos dual `'strict-dynamic'` + Trusted Types CSP + live Web Worker offload on Chromium + MV3, Firefox, WebKit) + **100k & 500k scale stress suites** + **reproducible x86_64 benchmarks** |

---

## 1. Scope & Quality Objectives

### 1.1 Product Architecture Constraints Under Test
- **Zero runtime dependencies** (`package.json` `"dependencies": {}`) — every parser, cryptographic-free hash, CSV serializer, IndexedDB wrapper, and Shadow DOM renderer is self-contained and audited in-tree.
- **100% client-side execution** — zero telemetry, zero remote script loading, zero external servers; all network traffic stays on `https://photos.google.com/*`.
- **Strict Trusted Types CSP compliance** — zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`, or `trustedTypes.createPolicy('default', ...)` clobbering.
- **Chrome Web Store MV3 & Firefox AMO compliance** — minimal least-privilege permissions (`activeTab`, `scripting` for both Chromium & Firefox ≥ 128), native `world: "MAIN"` content injection (zero `web_accessible_resources`), complete 16/32/48/128 px PNG icons, <2 MB release archives, and synchronized privacy disclosures.
- **Cross-browser & cross-architecture parity** — verified across Chromium (Desktop + MV3 extension), Firefox (Desktop + Android manifest), and WebKit/Safari on both **ARM64** (`benchmarks/results.json`) and **x86_64** (`benchmarks/results-x86_64.json`).

### 1.2 In-Scope vs. Out-of-Scope
- **In-Scope**: RPC transport/AIMD/20× multiplexing, 32-RPC parser fixtures, Chunked IDB v2 storage & v1 migration (`gptb_index_v1`), `ColumnarMediaIndex` typed-array bitsets & 256-item zone maps, online 4×16 64-bit MIH & `ComputeWorkerPool`, bulk executor & checkpointed Date Restorer, all 8 v2.0–v3.0 Pro orchestrators (`getQuotaForecast`, `getMigrationPreflight`/`exportMigration`, `reconcileTakeout`/`applyTakeoutReconciliation`, `planDuplicateMerge`/`executeDuplicateMerge`, `auditSharedQuota`, `diffAgainstAccount`, `analyzeBurstsAndRoi`, `simulatePlaybook`/`executePlaybook`, concurrency & `stopEpoch` run guard), Shadow DOM UI (all 7 Pro Tools sections), multi-platform builds, CWS/AMO policy compliance, 100k & 500k scale stress, and real-browser E2E + visual QA.
- **Out-of-Scope**: Live production mutations against real personal Google Photos accounts (replaced by recorded golden RPC fixtures in `tests/fixtures/parser/*.json`, `fake-indexeddb`, strict Trusted Types CSP browser mocks, and the 50k local sandbox).

---

## 2. ISTQB Test Design Techniques Applied

### 2.1 Black-Box (Specification-Based) Techniques
| Technique | Application in Test Suites | Primary Suites |
| :--- | :--- | :--- |
| **Equivalence Partitioning (EP)** | All 4 migration export formats (`immich`, `photoprism-exiftool`, `portable-json`, `portable-csv`); all 5 Takeout input formats (`exiftool-json`, `takeout-sidecars`, `fixer-json`, `date-restorer-tuples`, `fixer-csv`); quota forecast statuses (`no-data`, `full`, `healthy`, `warning`, `critical`); filter predicates; RPC envelope types. | `tests/istqb-migration-takeout.test.ts`, `tests/istqb-pro-analytics-merge.test.ts`, `tests/filters.test.ts`, `tests/parser.test.ts` |
| **Boundary Value Analysis (BVA)** | Takeout timestamp tolerance (`59s` matched vs `60s`/`61s` mismatch, both signs); quota runway thresholds (`89`/`90`/`91` days critical/warning, `269`/`270`/`271` days warning/healthy); enrichment warning boundary (`<50%` vs `>=50%`); GPS limits (`±90`, `±180`, `(0,0)` Null Island sentinel); 20× description chunking (`20 + 5`); 500-item trash & 50-item date-restore batches; 0/1/overflow timestamps. | `tests/istqb-migration-takeout.test.ts`, `tests/istqb-pro-analytics-merge.test.ts`, `tests/istqb-core-integration.test.ts`, `tests/filters.test.ts` |
| **Decision Table Testing** | Duplicate Merger truth table (`metadataOk × trashLosers × canaryOnly × promoteFavorite × unionAlbums × inheritEarliestDate`); Takeout reconciliation confidence matrix (`exact-key`, `exact-filename`, `-edited` localized suffix, 24h creation disambiguation, same-UTC-day disambiguation, `ambiguous`, `unmatched`, `timezoneOnlyDrift`). | `tests/istqb-pro-analytics-merge.test.ts`, `tests/istqb-migration-takeout.test.ts`, `tests/executor.test.ts` |
| **State Transition Testing** | `ToolboxCore` run-isolation FSM (`Idle -> Busy -> Idle`, concurrent rejection `Another task is already running`, guaranteed unlock on error); cooperative `core.stop()` mid-batch cancellation; Canary (`1 item/cluster`) -> Full Batch -> Idempotent Re-check transitions; AIMD additive-increase / multiplicative-decrease & rejection-cap circuit breaker. | `tests/istqb-core-integration.test.ts`, `tests/executor.test.ts`, `tests/batchexecute.test.ts` |
| **Use Case & Integration Testing** | End-to-end `ToolboxCore` + real `fake-indexeddb` `LibraryIndexStore` + mocked `PhotosApiClient` flows for all 6 v2.0 Pro orchestrators, multi-page album/partner pagination, fault injection, and round-trip IndexedDB persistence. | `tests/istqb-core-integration.test.ts`, `tests/storage-sync.test.ts` |

### 2.2 White-Box (Structure-Based) & Static Analysis Techniques
- **Statement & Branch Coverage**: Measurable via Vitest V8 coverage (`pnpm vitest run --coverage`) across `src/api/**`, `src/engine/**`, `src/storage/**`, and `src/ui/**`.
- **Static Security & Trusted Types Guards**: Automated source & built-bundle scans in `tests/ui-dom.test.ts` and `tests/cws-policy.test.ts` verifying zero unsafe HTML sinks (`innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`), zero dynamic execution (`eval`, `new Function`), zero remote `<script src="https://...">`, and zero `trustedTypes.createPolicy('default', ...)` overrides.
- **Type & Lint Gates**: TypeScript strict mode (`strict`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, `noFallthroughCasesInSwitch`) via `pnpm typecheck` and ESLint flat config (`eslint.config.mjs`) via `pnpm lint`.

### 2.3 Non-Functional Verification
| Category | Harness / Artifact | Scope & Verified Thresholds |
| :--- | :--- | :--- |
| **100k & 500k Scale Stress** | `tests/e2e/stress-100k.mjs`, `tests/e2e/stress-500k.mjs`, `benchmarks/stress-500k.json` | **10 × 100k checks** + **500k scale suite**: 500k `ColumnarMediaIndex` build (`272.17 ms`), query (`43.60 ms`) & `analyzeStorageFast` (`30.56 ms`), 100k online MIH (`82.69 ms`), 100k Chunked IDB v2 write/read (`471.00 / 479.00 ms`), 500k `forecastStorageQuota` (`1,274.76 ms`), 500k `auditSharedLibraryQuota` (`552.99 ms`), 500k `analyzeBurstsAndStorageRoi` (`98.93 ms`), 250k vs 50k `diffAccountLibraries` (`1,071.52 ms`), and 500k 4-playbook simulation (`1,819.31 ms`). |
| **Cross-Arch & Cloud Benchmarks** | `benchmarks/bench.mjs`, `benchmarks/results-x86_64.json` (x86_64 Colab `AMD EPYC 7B12`) | Reproducible comparison vs. naive multi-pass / O(n²) / unbatched / v1-row IDB baselines verifying exact parity alongside **4.3×–4,386.8×** speedups. |
| **CWS & AMO Policy Compliance** | `tests/cws-policy.test.ts` (9 tests) | MV3 manifest schema, 132-char description cap, least-privilege permissions, PNG IHDR dimensions, <2 MB ZIP/XPI archives, zero remote code, and `PRIVACY_POLICY.md` / `privacy.html` / `CHROME_WEB_STORE.md` sync. |
| **Multi-Engine Real Browser E2E** | `tests/e2e/playwright.spec.mjs`, `benchmarks/e2e-verification.json` | **73 checks** across Chromium (25 checks incl. real MV3 extension `world=MAIN`), Firefox (24 checks), and WebKit (24 checks): 50k showcase boot, live benchmark parity, **live Transferable Web Worker offload (`mode=worker`) in all 3 browsers**, Desktop Dashboard Quota Forecast/Chart/Health Score, **all 7 Pro Tools live** (Migration Bridge, Takeout Reconciler, Duplicate Merge, Shared Quota Audit, Multi-Account Diff, Burst & ROI Triage, Automation Playbooks), hosted `/privacy.html`, Mobile 390px bottom sheet & Pro Tools audit, real browser IDB v2 reload persistence, strict Trusted Types CSP (0 violations), SPA `/lockedfolder` unlock, bookmarklet auto-open. |
| **Independent Visual QA Audit** | Playwright desktop & mobile captures (`docs/assets/screenshots/*.png`) | Independent visual inspection across Desktop (`1440×900` @2×) and Mobile (`390px`) viewports confirming contrast, zero clipping/horizontal overflow, readable hierarchy, and clean dark-mode rendering. |

---

## 3. Automated Vitest Suite Inventory

| # | Test Suite File | Test Count | Focus / ISTQB Level |
| :-: | :--- | :-: | :--- |
| 1 | `tests/batchexecute.test.ts` | 26 | Component: 32 RPC IDs, AIMD controller, `wrb.fr` framing, 20× multiplexing, single-RPC degradation, retries |
| 2 | `tests/parser.test.ts` | 28 | Component: 16 golden RPC response fixtures (`tests/fixtures/parser/*.json`) & guards |
| 3 | `tests/storage-sync.test.ts` | 7 | Integration: `LibraryIndexStore` (`fake-indexeddb` + memory fallback) & `DeltaSyncEngine` |
| 4 | `tests/filters.test.ts` | 13 | Component (EP/BVA): Human sizes, durations, validation, single-pass fused predicate, sorting |
| 5 | `tests/similarity.test.ts` | 8 | Component & Parity: `popcount32`, dHash, exact duplicates, MIH vs O(n²) brute-force parity |
| 6 | `tests/date-parser.test.ts` | 5 | Component (EP/BVA): Filename timestamp extraction & calendar validation |
| 7 | `tests/executor.test.ts` | 26 | Component/Integration: Smart Recipes, `ActionExecutor` bisection/canary, `DateRestorerEngine`, `ToolboxCore` |
| 8 | `tests/ui-dom.test.ts` | 13 | Component/Security (`happy-dom`): Shadow DOM components (`ProToolsPanel`, `StorageDashboard`, `AlbumPicker`, `DateRestorerPanel`, `PreviewGrid`), `unsafeWindow` event bridge, `RingLog`, Trusted Types static audit |
| 9 | `tests/builds.test.ts` | 5 | System/Build: Userscript (<95 KiB gz, 94.46 KiB), Chromium ZIP, Firefox XPI, Bookmarklets, SHA-256 manifest |
| 10 | `tests/cws-policy.test.ts` | 9 | Compliance/Security: CWS MV3 & Firefox AMO schemas, PNG IHDR, zero remote code, store docs |
| 11 | `tests/istqb-migration-takeout.test.ts` | 32 | ISTQB Unit/State + Security & E7 GPS Regression: Pillar 1 Migration Bridge (EP/BVA) & Pillar 2 Takeout Reconciler (5 formats/Decision Table) |
| 12 | `tests/istqb-pro-analytics-merge.test.ts` | 29 | ISTQB Unit/Safety + Regression: Pillar 3 Non-Lossy Duplicate Merger, Pillar 4 Quota Forecast/Health Score, Pillar 5 Shared Audit |
| 13 | `tests/istqb-core-integration.test.ts` | 15 | ISTQB Full-Stack Integration: `ToolboxCore` + `fake-indexeddb` across Pro orchestrators + concurrency guard |
| 14 | `tests/v3-engine-pro.test.ts` | 7 | v3.0 Parity & Pro Verification: 150-query Columnar fuzz vs `filterMediaSinglePass`, online MIH parity, `ComputeWorkerPool` CSP fallback, Chunked IDB v2 + v1 compat, Multi-Account Diff, Burst & ROI Triage, Automation Playbooks (`stopEpoch` abort & custom rules) |
| 15 | `tests/wasm-accel.test.ts` | 12 | Rust/WASM Parity & Ponytail Regression: Pure-TS/WASM parity across MIH, exact duplicates, E7 GPS bucketing, Takeout fuzzy reconcile, quota burn forecast + CSV newline/zero-width/BOM guard, single-pass manifest preflight, inverted-index merge, concurrent IDB cache race & RFC 4180 CSV |
| | **Total** | **235** | **100% deterministic, zero live network dependencies** |

---

## 4. Requirements Traceability Matrix (`REQ-01` – `REQ-28`)

| Req ID | Requirement Summary | Source Module(s) | Vitest Suite(s) | E2E / Stress / Bench Verification |
| :--- | :--- | :--- | :--- | :--- |
| **REQ-01** | Authenticated `batchexecute` RPC transport, 20× multiplexing, and AIMD adaptive concurrency | `src/api/batchexecute.ts`, `src/api/aimd.ts`, `src/api/client.ts`, `src/api/rpc-ids.ts` | `tests/batchexecute.test.ts` | `benchmarks/bench.mjs` (`batchexecute_mux_1k`) |
| **REQ-02** | Wire-format parsing & defensive schema guards for all 32 Google Photos RPC IDs | `src/api/parser.ts`, `src/api/rpc-ids.ts` | `tests/parser.test.ts` (+ 16 fixtures in `tests/fixtures/parser/`) | — |
| **REQ-03** | Account-isolated IndexedDB cache (`gptb_index_v1`) with prefix-safe isolation & memory fallback | `src/storage/idb-index.ts` | `tests/storage-sync.test.ts`, `tests/istqb-core-integration.test.ts` | `tests/e2e/playwright.spec.mjs` (5k IDB reload), `tests/e2e/stress-100k.mjs` (25k IDB) |
| **REQ-04** | Incremental delta sync with early termination & enriched metadata preservation | `src/storage/delta-sync.ts`, `src/engine/core.ts` | `tests/storage-sync.test.ts`, `tests/executor.test.ts` | — |
| **REQ-05** | Single-pass zero-copy multi-predicate filter engine & deterministic sorting | `src/engine/filters.ts` | `tests/filters.test.ts` | `playwright.spec.mjs` (50k Dry-Run), `stress-100k.mjs` (100k filter), `benchmarks/bench.mjs` |
| **REQ-06** | Exact duplicate clustering & 64-bit dHash Pigeonhole Multi-Index Hashing (MIH) | `src/engine/similarity.ts` | `tests/similarity.test.ts` | `playwright.spec.mjs` (50k live MIH parity), `stress-100k.mjs` (20k MIH), `benchmarks/bench.mjs` |
| **REQ-07** | Curated Smart Cleanup Recipes & O(n) library storage breakdown | `src/engine/recipes.ts` | `tests/executor.test.ts` | `playwright.spec.mjs` (Smart Recipe 50k Dry-Run), `stress-100k.mjs` (100k Storage Analysis) |
| **REQ-08** | Filename-to-capture-date heuristic extraction & calendar validation | `src/engine/date-parser.ts` | `tests/date-parser.test.ts` | — |
| **REQ-09** | Safe bulk Action Executor (Canary mode, recursive bisection, rejection cap, Wake Lock, checkpoints) | `src/engine/executor.ts`, `src/engine/core.ts` | `tests/executor.test.ts` | `playwright.spec.mjs` (Actions Canary + inline 2-step confirm) |
| **REQ-10** | Resumable checkpointed JSON Date Restorer with mandatory account-mismatch guard | `src/engine/date-restorer.ts`, `src/ui/components/date-restorer-panel.ts` | `tests/executor.test.ts`, `tests/ui-dom.test.ts`, `tests/istqb-core-integration.test.ts` | `playwright.spec.mjs` (Date Restorer tab mount) |
| **REQ-11** | Isolated Shadow DOM UI (Desktop drawer, Mobile bottom sheet, SPA `/lockedfolder` unlock, bounded `RingLog`) | `src/ui/app.ts`, `src/ui/dom-helpers.ts`, `src/ui/ring-log.ts`, `src/ui/styles.ts`, `src/ui/components/*.ts` | `tests/ui-dom.test.ts` | `playwright.spec.mjs` (Desktop 1440×900, Mobile 390px, SPA nav), `stress-100k.mjs` (50k RingLog) |
| **REQ-12** | Strict Trusted Types CSP compliance & zero unsafe DOM/JS execution sinks | `src/ui/dom-helpers.ts`, `src/ui/app.ts`, `src/platforms/bootstrap.ts` | `tests/ui-dom.test.ts`, `tests/cws-policy.test.ts` | `playwright.spec.mjs` (Strict Trusted Types CSP: 0 violations) |
| **REQ-13** | Multi-platform distribution builds & bit-for-bit SHA-256 build manifest | `scripts/build.mjs`, `src/platforms/*` | `tests/builds.test.ts` | `playwright.spec.mjs` (Chromium MV3 extension + Bookmarklet) |
| **REQ-14** | Chrome Web Store MV3 & Firefox AMO least-privilege, icon, archive & privacy compliance | `src/platforms/extension-chromium/*`, `src/platforms/extension-firefox/*`, `docs/PRIVACY_POLICY.md`, `docs/privacy.html`, `docs/CHROME_WEB_STORE.md` | `tests/cws-policy.test.ts` | `playwright.spec.mjs` (Chromium MV3 `world=MAIN` auto-injection, hosted `/privacy.html`) |
| **REQ-15** | **v2.0 Pro:** Migration Bridge (`immich` + Node 22+ `immichSyncScript`, `photoprism-exiftool`, `portable-json`, `portable-csv`, preflight & multi-page album membership) | `src/engine/migration-bridge.ts`, `src/engine/core.ts`, `src/ui/components/pro-tools-panel.ts` | `tests/istqb-migration-takeout.test.ts`, `tests/istqb-core-integration.test.ts`, `tests/ui-dom.test.ts` | `playwright.spec.mjs` (Pro Tools Immich export), `stress-100k.mjs` (50k Immich + ExifTool) |
| **REQ-16** | **v2.0 Pro:** Export security hardening (OWASP CSV formula neutralization, ExifTool leading-`-` guard, control-char stripping) | `src/engine/migration-bridge.ts`, `src/engine/shared-audit.ts` | `tests/istqb-migration-takeout.test.ts`, `tests/istqb-pro-analytics-merge.test.ts`, `tests/istqb-core-integration.test.ts` | — |
| **REQ-17** | **v2.0 Pro:** Takeout Reconciler 5-format parser & collision-safe cloud matcher (`-edited` fallback, 24h/UTC-day disambiguation, ambiguity safe-skip) | `src/engine/takeout-reconciler.ts`, `src/engine/core.ts`, `src/ui/components/pro-tools-panel.ts` | `tests/istqb-migration-takeout.test.ts`, `tests/istqb-core-integration.test.ts`, `tests/ui-dom.test.ts` | `playwright.spec.mjs` (Takeout sample -> diff), `stress-100k.mjs` (10k vs 50k cloud) |
| **REQ-18** | **v2.0 Pro:** Takeout Apply pipeline (Canary mode, 20× multiplexed description backfill, cooperative `stop()`, IndexedDB reconciliation) | `src/engine/takeout-reconciler.ts`, `src/engine/date-restorer.ts`, `src/engine/core.ts` | `tests/istqb-migration-takeout.test.ts`, `tests/istqb-core-integration.test.ts` | `playwright.spec.mjs` (Takeout canary apply) |
| **REQ-19** | **v2.0 Pro:** Non-lossy Duplicate Merger (winner metadata union before trash, per-cluster spare-on-failure invariant, Canary & cooperative `stop()`) | `src/engine/duplicate-merger.ts`, `src/engine/core.ts`, `src/ui/components/pro-tools-panel.ts` | `tests/istqb-pro-analytics-merge.test.ts`, `tests/istqb-core-integration.test.ts`, `tests/ui-dom.test.ts` | `playwright.spec.mjs` (Duplicate Merge plan -> canary), `stress-100k.mjs` (1k-cluster plan) |
| **REQ-20** | **v2.0 Pro:** Storage Quota Burn-Rate Forecasting, 12-month UTC series, dynamic recipe runway & 5-dimension Library Health Score | `src/engine/quota-forecast.ts`, `src/engine/core.ts`, `src/ui/components/storage-dashboard.ts` | `tests/istqb-pro-analytics-merge.test.ts`, `tests/istqb-core-integration.test.ts`, `tests/ui-dom.test.ts` | `playwright.spec.mjs` (Dashboard Forecast/Chart/Health), `stress-100k.mjs` (100k forecast) |
| **REQ-21** | **v2.0 Pro:** Shared-Library & Partner-Shared Quota Audit (shared-only album & partner pagination, cross-source deduplication, fault resilience, safe CSV) | `src/engine/shared-audit.ts`, `src/engine/core.ts`, `src/ui/components/pro-tools-panel.ts` | `tests/istqb-pro-analytics-merge.test.ts`, `tests/istqb-core-integration.test.ts`, `tests/ui-dom.test.ts` | `playwright.spec.mjs` (Desktop + Mobile Shared Audit), `stress-100k.mjs` (100k audit) |
| **REQ-22** | **v2.0 Pro:** Strict Run-Isolation & Concurrency Guard (mutual exclusion across mutating Pro/core jobs & guaranteed lock release on error) | `src/engine/core.ts` | `tests/executor.test.ts`, `tests/istqb-core-integration.test.ts`, `tests/v3-engine-pro.test.ts` | — |
| **REQ-23** | **v3.0 Core:** `ColumnarMediaIndex` SoA bitsets, 256-item zone maps, prefix/extension bitsets & `analyzeStorageFast` parity | `src/engine/columnar-index.ts`, `src/storage/idb-index.ts`, `src/engine/core.ts` | `tests/v3-engine-pro.test.ts`, `tests/filters.test.ts` | `bench.mjs` (`columnar_filter_50k`), `stress-500k.mjs`, `playwright.spec.mjs` |
| **REQ-24** | **v3.0 Core:** Online 4×16 64-bit MIH + exact-hash collapse & Trusted-Types Transferable `ComputeWorkerPool` with CSP fallback | `src/engine/similarity.ts`, `src/engine/worker-pool.ts`, `src/ui/app.ts` | `tests/v3-engine-pro.test.ts`, `tests/similarity.test.ts` | `bench.mjs` (`mih_similarity_10k`), `stress-500k.mjs`, `playwright.spec.mjs` (Web Worker in 3 browsers) |
| **REQ-25** | **v3.0 Storage:** Chunked page-packed IDB v2 (`media_chunks` 2048, `hash_chunks` 4096), transparent v1 read compat, $O(1)$ delete & `listIndexedAccounts` | `src/storage/idb-index.ts` | `tests/v3-engine-pro.test.ts`, `tests/storage-sync.test.ts` | `bench.mjs` (`idb_chunked_25k`), `stress-500k.mjs`, `playwright.spec.mjs` |
| **REQ-26** | **v3.0 Pro:** Multi-Account Diff (`AccountSnapshot` v1, 3-tier `dedupKey`/dHash/filename-meta matching, gap backfills & safe CSV) | `src/engine/multi-account-diff.ts`, `src/engine/core.ts`, `src/ui/components/pro-tools-panel.ts` | `tests/v3-engine-pro.test.ts`, `tests/ui-dom.test.ts` | `bench.mjs`, `stress-500k.mjs`, `playwright.spec.mjs` (3 browsers) |
| **REQ-27** | **v3.0 Pro:** Burst Group detector (best keeper preserved) & 6-Bucket Storage ROI Triage (`bytesPerItem` sort, Top-100 Pareto share) | `src/engine/burst-triage.ts`, `src/engine/core.ts`, `src/ui/components/pro-tools-panel.ts` | `tests/v3-engine-pro.test.ts`, `tests/ui-dom.test.ts` | `bench.mjs`, `stress-500k.mjs`, `playwright.spec.mjs` (3 browsers) |
| **REQ-28** | **v3.0 Pro:** Automation Playbooks & Rules Engine (`4` built-ins + custom JSON, Columnar dry-run sim, `stopEpoch` abort, Canary mode) | `src/engine/playbooks.ts`, `src/engine/core.ts`, `src/ui/components/pro-tools-panel.ts` | `tests/v3-engine-pro.test.ts`, `tests/ui-dom.test.ts` | `bench.mjs`, `stress-500k.mjs`, `playwright.spec.mjs` (3 browsers) |

---

## 5. Risk-Based Prioritization & Mandatory Safety Invariants

| Priority | Risk / Hazard | Mitigation & Enforced Invariant | Automated Verification |
| :---: | :--- | :--- | :--- |
| **P0 (Critical)** | **Irreversible metadata loss during duplicate deletion** | **Non-Lossy Duplicate Merge Invariant:** Winner metadata upgrades (description, favorite, private/shared album links, earliest date) MUST execute before `moveItemsToTrash`. If *any* metadata write fails for a cluster, 100% of that cluster's losers are spared (never passed to `moveItemsToTrash` and retained in IndexedDB) while healthy sibling clusters proceed independently. | `tests/istqb-pro-analytics-merge.test.ts` (6 fault-injection tests), `tests/istqb-core-integration.test.ts` |
| **P0 (Critical)** | **Cross-account timestamp corruption** | **Account Mismatch Guard:** `DateRestorerEngine.validatePayload()` compares `payload.targetAccount` against active `core.account` (case-insensitive) and aborts with zero RPC mutations on mismatch, releasing `core.isBusy`. | `tests/executor.test.ts`, `tests/istqb-migration-takeout.test.ts`, `tests/istqb-core-integration.test.ts` |
| **P0 (Critical)** | **Wrong photo overwritten on colliding filenames** | **Takeout Ambiguity Safe-Skip:** When multiple cloud items share a filename without unique 24h `creationTimestamp` or same-UTC-day disambiguation, the entry is classified `ambiguous` and strictly excluded from `dateRestorePayload`. | `tests/istqb-migration-takeout.test.ts`, `tests/istqb-core-integration.test.ts` |
| **P0 (Critical)** | **Concurrent mutating jobs racing on IndexedDB / RPCs** | **Strict Run-Isolation Guard:** `ToolboxCore.beginRun()` throws `Another task is already running` if any mutating job is active; `finally { finishRun(runId) }` guarantees `core.isBusy === false` even on exception or cooperative `stop()`. | `tests/executor.test.ts`, `tests/istqb-core-integration.test.ts` |
| **P0 (Critical)** | **Trusted Types CSP breakage or XSS injection on Google Photos** | **Zero `defaultPolicy` Clobber & Zero HTML Sinks:** Exclusively DOM APIs (`createElement`, `textContent`, `createElementNS`); static guards reject `innerHTML`, `eval`, `new Function`, remote `<script>`, and `createPolicy('default')`. | `tests/ui-dom.test.ts`, `tests/cws-policy.test.ts`, `tests/e2e/playwright.spec.mjs` |
| **P1 (High)** | **Spreadsheet formula injection in exported CSVs** | **OWASP CSV Formula Neutralization:** Untrusted text fields starting with `=`, `+`, `-`, `@`, `\t`, `\r` (including after leading whitespace) are prefixed with `'` prior to RFC 4180 quoting in `migration-bridge.ts` and `shared-audit.ts`. | `tests/istqb-migration-takeout.test.ts`, `tests/istqb-pro-analytics-merge.test.ts`, `tests/istqb-core-integration.test.ts` |
| **P1 (High)** | **ExifTool CLI argument spoofing via leading `-` filenames** | **ExifTool Leading-`-` Guard:** `sanitizeExifSourceFile()` prefixes filenames beginning with `-` with `./` (e.g., `-clip.mp4` -> `./-clip.mp4`) and strips ASCII control chars. | `tests/istqb-migration-takeout.test.ts`, `tests/istqb-core-integration.test.ts` |
| **P1 (High)** | **Partner-sharing or quota RPC unavailability crashing UI/analytics** | **Graceful Degradation:** `getQuotaForecast()` catches `EzwWhf` rejections (`status: 'no-data'`); `auditSharedQuota()` catches `getPartnerSharedMedia` errors while preserving shared-album & non-owned audit results. | `tests/istqb-core-integration.test.ts` |

---

## 6. Entry & Exit Criteria

### 6.1 Entry Criteria
1. Clean dependency lockfile (`pnpm install --frozen-lockfile`) with zero runtime dependencies (`dependencies: {}`).
2. `src/` compiles with zero TypeScript errors (`pnpm typecheck`) and zero ESLint errors (`pnpm lint`).
3. Fresh build artifacts generated via `pnpm build` (`dist/` and `docs/demo-bundle.js` + `docs/bookmarklet.js`).

### 6.2 Release Exit Criteria (All Mandatory)
| Gate | Command / Evidence | Pass Threshold |
| :--- | :--- | :--- |
| **Type Safety** | `pnpm typecheck` | **0 errors** (strict TypeScript) |
| **Static Lint** | `pnpm lint` | **0 errors** across `src/`, `scripts/`, `benchmarks/`, `tests/` |
| **Automated Unit, ISTQB & Integration Tests** | `pnpm test` | **100% pass rate** (235/235 tests across 15 suites, 0 skipped, 0 unhandled rejections) |
| **CWS MV3 & Firefox AMO Policy Compliance** | `pnpm vitest run tests/cws-policy.test.ts` | **100% pass rate** (9/9 policy, icon, archive, remote-code & privacy checks) |
| **Deterministic Build & SHA-256 Verification** | `pnpm build && pnpm vitest run tests/builds.test.ts` | **Bit-for-bit verified** `dist/build-manifest.json` & `dist/SHA256SUMS.txt` |
| **Real Multi-Engine Browser E2E** | `tests/e2e/playwright.spec.mjs` (`benchmarks/e2e-verification.json`) | **73/73 checks passing** (including real Transferable Web Worker offload & all 7 Pro Tools across Chromium + MV3 extension [25], Firefox [24], and WebKit [24]) with **0 console/page/CSP errors** |
| **100k & 500k Scale Performance Stress** | `node tests/e2e/stress-100k.mjs`, `node tests/e2e/stress-500k.mjs` | **10/10 100k checks** + **500k scale stress assertions passing** within interactive budgets |
| **Visual QA Audit** | Independent inspection of desktop (`1440×900`) & mobile (`390px`) captures | **100% pass** — zero clipping, zero horizontal overflow, clean dark-mode contrast |
