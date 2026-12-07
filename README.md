<p align="center">
  <img src="docs/assets/brand/banner.png" alt="Google Photos Toolbox Banner" width="100%" />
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
  <img src="https://img.shields.io/badge/Bundle-55.0_KB_gzip-34d399?style=flat-square" alt="55.0 KB Gzip" />
  <img src="https://img.shields.io/badge/Real_Browser_E2E-40%2F40_PASS_(Chromium%2FFirefox%2FWebKit)-8b5cf6?style=flat-square" alt="40/40 Real Browser E2E" />
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-fbbf24?style=flat-square" alt="MIT License" />
  </a>
</p>

# Google Photos Toolbox

**Ultra-fast, zero-dependency, 100% client-side bulk organizer, local delta indexer, visual deduplicator, and date restorer for Google Photos — built for Desktop AND Mobile browsers.**

> **[Try the Live 50,000-Photo Interactive Sandbox →](https://muhib-karim.github.io/google-photos-toolbox/)**
> Open the real Shadow DOM Toolbox drawer right in your browser (Desktop or Mobile Sheet Preview) and benchmark 50,000 synthetic photos on your own CPU — no sign-in required.

---

## Why Google Photos Toolbox?

Managing 20,000–200,000+ photos in Google Photos shouldn't take 15 seconds of re-pagination on every filter click, burn phone battery, or require sketchy third-party cloud tokens or patched APKs.

- **Account-Partitioned Local Delta Index (`IndexedDB`)**: Syncs your library once (`gptb_index_v1`), caches `EWgK9e` extended metadata and 64-bit perceptual hashes locally per Google account, and pulls only new items on subsequent runs.
- **Single-Pass Fused Filter Compiler**: Compiles dates, byte sizes, regexes, GPS antimeridian bounding boxes, quality/quota flags, and album sets into one tight closure — filtering **50,000 items in 4.45 ms (ARM64) / 5.93 ms (x86_64)** and **100,000 items in 21.8 ms** with zero object cloning.
- **Multi-Index Hashing (MIH) Visual Deduplication**: 64-bit dHash packed in `Uint32Array` + pigeonhole band indexing delivers **100% mathematical parity** with $O(N^2)$ brute-force scanning while caching hashes in IndexedDB and automatically ranking the highest-quality keeper.
- **20× Multiplexed `batchexecute` RPC Transport**: Packs up to 20 independent per-item RPCs (`fDcn4b`, `AQNOFd`, `DaSgWe`) into a single HTTP POST and batches `QD9nKf` album reorders up to 500 items per call (**500× fewer HTTP calls**), guarded by AIMD adaptive concurrency.
- **True Desktop + Mobile Ergonomics**: Zero-leak Shadow DOM UI switches seamlessly between a desktop command drawer and a thumb-friendly mobile bottom sheet (`44px+` tap targets, safe-area insets, Screen Wake Lock).
- **Defense-in-Depth Safety**: Dry-Run previews with exact byte impact, **1-Item Canary Mode**, inline 2-step Arm → Confirm controls, account-verified `gptk-date-restorer` JSON imports, resumable IndexedDB checkpoints, and zero `trustedTypes.defaultPolicy` clobbering.

<p align="center">
  <img src="docs/assets/brand/poster.png" alt="Google Photos Toolbox Architecture and Performance Evidence" width="100%" />
</p>

---

## Screenshots (Captured Live on Real Chromium, 2× Retina)

<table>
  <tr>
    <td width="50%">
      <img src="docs/assets/screenshots/desktop-dashboard.png" alt="Desktop Storage Dashboard" width="100%" />
      <br /><strong>Desktop Storage Dashboard &amp; Local Index</strong> — Quota progress bar, IndexedDB telemetry, symmetrical 8-metric library breakdown, and 1-click Smart Recipes.
    </td>
    <td width="50%">
      <img src="docs/assets/screenshots/desktop-filter-preview.png" alt="Desktop 50k Dry-Run Filter Preview" width="100%" />
      <br /><strong>50,000-Photo Dry-Run Preview</strong> — Exact matched item count, total &amp; quota-consuming bytes, query timing, and windowed thumbnail cards before any mutation.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/assets/screenshots/desktop-actions-canary.png" alt="Desktop Actions Canary and 2-Step Arm Confirm" width="100%" />
      <br /><strong>1-Item Canary &amp; Inline 2-Step Confirmation</strong> — Test any bulk action on 1 single item first with an explicit inline Arm → Confirm guard (zero native popups).
    </td>
    <td width="50%">
      <img src="docs/assets/screenshots/showcase-hero.png" alt="Live 50,000-Photo Interactive Sandbox" width="100%" />
      <br /><strong>Live 50k Interactive Sandbox &amp; Browser Benchmark</strong> — Test-drive the real UI and run live filter/MIH/RingLog benchmarks right on your own device.
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/assets/screenshots/mobile-bottom-sheet.png" alt="Mobile Touch Bottom Sheet Dashboard (390x844)" width="42%" />
  &nbsp;&nbsp;&nbsp;
  <img src="docs/assets/screenshots/mobile-filter-preview.png" alt="Mobile Filter & Dry-Run Preview (390x844)" width="42%" />
</p>
<p align="center">
  <em>Mobile Touch Bottom Sheet (390×844): zero horizontal overflow, safe-area padding, swipeable tabs, and 50k Dry-Run preview cards.</em>
</p>

---

## 60-Second Install Matrix (Desktop & Mobile)

Every release artifact is compiled from one audited TypeScript codebase with zero runtime dependencies and published `SHA256SUMS.txt` on [GitHub Releases](https://github.com/muhib-karim/google-photos-toolbox/releases/latest).
Need step-by-step screenshots and platform notes? Read the plain-English **[Install Guide (`docs/INSTALL.md`)](docs/INSTALL.md)** and **[Troubleshooting & FAQ (`docs/TROUBLESHOOTING.md`)](docs/TROUBLESHOOTING.md)**.

| Platform / Browser | Recommended Install Method | Artifact |
| --- | --- | --- |
| **Desktop Chrome, Edge, Brave, Arc, Vivaldi, Opera** | Native Manifest V3 Extension (`world: "MAIN"`) or Tampermonkey / Violentmonkey | [`google-photos-toolbox-chromium-mv3.zip`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-chromium-mv3.zip) · [`.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) |
| **Firefox Desktop & Firefox for Android (≥ 128)** | Violentmonkey / Tampermonkey or Native WebExtension (`.xpi`) | [`.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) · [`google-photos-toolbox-firefox.xpi`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-firefox.xpi) |
| **Android Chromium (Kiwi, Quetta, Lemur, Mises, Edge Canary)** | Native Chromium MV3 Extension (load `.zip` directly in Extensions) | [`google-photos-toolbox-chromium-mv3.zip`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-chromium-mv3.zip) |
| **iPhone, iPad & Mac Safari** | Free open-source **Userscripts** app or **Stay** app | [`google-photos-toolbox.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) |
| **Stock Mobile Chrome & Stock Mobile Safari** | Zero-extension 1-Tap Bookmarklet (332 B loader or self-contained inline) | [`bookmarklet-loader.txt`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/bookmarklet-loader.txt) · [`bookmarklet-inline.txt`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/bookmarklet-inline.txt) |

<details>
<summary><strong>Quick 1-Tap Mobile Bookmarklet (Stock Chrome / Safari)</strong></summary>

1. Create any bookmark on your phone and edit its URL to:
   ```text
   javascript:(()=>{if(window.gptb)return dispatchEvent(new CustomEvent('gptb:toggle'));const u='https://muhib-karim.github.io/google-photos-toolbox/bookmarklet.js',s=document.createElement('script');try{s.src=trustedTypes.createPolicy('gptb_l',{createScriptURL:x=>x}).createScriptURL(u)}catch{s.src=u}document.head.appendChild(s)})();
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
| Repeat Multi-Filter Query (50,000 items, 9 filters, 80 ms RTT floor) | 8,346.76 ms → **4.45 ms** | 8,403.42 ms → **5.93 ms** | **1,875.6× / 1,417.5×** |
| Pure CPU Multi-Filter Pipeline (50,000 items, 9 filters, exact parity) | 26.76 ms → **4.45 ms** | 83.42 ms → **5.93 ms** | **6.0× / 14.1×** |
| 64-bit dHash Similarity Clustering (10,000 images @ 0.95, exact parity) | 292.48 ms → **24.11 ms** | 517.47 ms → **95.96 ms** | **12.1× / 5.4×** |
| Album Ordering Network Calls (`QD9nKf`, 1,000 items) | 1,000 → **2 POSTs** | 1,000 → **2 POSTs** | **500× fewer requests** |
| Per-Item Metadata RPCs (`fDcn4b` + `AQNOFd`, 1,000 items) | 2,000 → **100 POSTs** | 2,000 → **100 POSTs** | **20× fewer requests** |
| UI Log Throughput (10,000 entries, 500-cap RingLog vs unbounded) | 1,124.74 ms → **5.69 ms** | 1,500.06 ms → **5.38 ms** | **197.7× / 279.1×** |
<!-- BENCHMARK_TABLE_END -->

### 100,000-Photo Scale Stress Verification (`tests/e2e/stress-100k.mjs`)

| Stress Workload | ARM64 (Mobile Linux) | x86_64 Cloud (Xeon 2.2 GHz) | Status |
| --- | ---: | ---: | :---: |
| 100,000-item 9-predicate fused filter | 95.03 ms | **21.81 ms** | ✅ PASS |
| 100,000-item single-pass $O(n)$ storage analysis | 113.58 ms | **37.71 ms** | ✅ PASS |
| 20,000-image 64-bit dHash MIH clustering (1,000 clusters) | 409.22 ms | **57.53 ms** | ✅ PASS |
| 25,000-item IndexedDB write / full account read | 4,748.9 ms / 2,058.8 ms | **1,016.7 ms / 431.9 ms** | ✅ PASS |
| 50,000-line RingLog throughput (capped at 500 retained) | 69.00 ms | **15.75 ms** | ✅ PASS |

### Multi-Engine Real Browser E2E Verification (`benchmarks/e2e-verification.json`)

Every release is verified empirically across **all 3 major browser engines** (40/40 automated Playwright assertions):

| Real Browser Engine | Desktop 50k Sandbox & Canary | Mobile Touch (`390×844`) | Strict Trusted Types CSP + Real IDB Reload | Native Extension / SPA Lock | Score |
| --- | :---: | :---: | :---: | :---: | :---: |
| **Chromium 134** (Chrome/Edge/Brave/Kiwi) | ✅ PASS | ✅ PASS (`0px` overflow) | ✅ PASS (0 CSP violations) | ✅ Real `--load-extension` MV3 `world: "MAIN"` | **14 / 14** |
| **Firefox 135** (Desktop & Android ≥ 128) | ✅ PASS | ✅ PASS (`0px` overflow) | ✅ PASS (`136 ms` reload query) | ✅ SPA `/lockedfolder` unlock + Userscript | **13 / 13** |
| **WebKit 18.4** (iOS/iPadOS/macOS Safari) | ✅ PASS | ✅ PASS (`0px` overflow) | ✅ PASS (`691 ms` 5k IDB write) | ✅ SPA `/lockedfolder` unlock + Bookmarklet | **13 / 13** |

### Verified Artifact Weights (`pnpm build`)

| Target | File | Raw Size | Gzipped / Archive |
| --- | --- | ---: | ---: |
| **Universal Userscript** | `dist/google-photos-toolbox.user.js` | 185.75 KB | **55.00 KB gzip** |
| **Chromium MV3 Extension** | `dist/google-photos-toolbox-chromium-mv3.zip` | 65.05 KB | Complete `.zip` w/ PNG icons |
| **Firefox Desktop + Android** | `dist/google-photos-toolbox-firefox.xpi` | 65.74 KB | Complete `.xpi` w/ `gecko_android` |
| **Stock Mobile Bookmarklet** | `dist/bookmarklet-loader.txt` | **0.32 KB** | 332 bytes (1-tap loader) |
| **Live 50k Showcase Bundle** | `docs/demo-bundle.js` | 193.63 KB | **58.48 KB gzip** |

> **Honest Engineering Note:** Client-side filtering, IndexedDB local queries, MIH perceptual clustering, RingLog rendering, and HTTP multiplexing deliver real, reproducible 10×–1,800×+ gains. However, **cold first-time library ingestion** and **bulk server mutations** (trashing, archiving, timestamp updates) remain fundamentally bounded by Google Photos' own server processing time and per-account rate limits. Toolbox uses AIMD adaptive concurrency and jittered backoff to run right at Google's safe throughput ceiling without triggering 429 failures.

---

## Feature Comparison

| Capability | Google Photos Toolbox | GPTK v3.3.1 | MGP (Morphe Android) |
| --- | :---: | :---: | :---: |
| Desktop Browsers (Chrome, Firefox, Edge, Safari) | ✅ Native MV3 / XPI / Userscript | ✅ Userscript only | ❌ Android APK only |
| Mobile Browsers (Android + iOS) | ✅ Bottom Sheet + Wake Lock + Bookmarklet | ⚠️ Desktop modal | ✅ Native Android UI |
| Zero APK Patching / No Device Spoofing Risk | ✅ Standard `photos.google.com` session | ✅ Standard web session | ❌ Patched APK + MicroG |
| Local Library Index | ✅ Persistent per-account IndexedDB delta sync | ❌ Re-fetches every run | ✅ Reads app SQLite DB directly |
| Single-Pass Zero-Clone Filter Engine | ✅ ~4.5 ms on 50k items | ⚠️ Multi-pass `.filter()` + spread clone | ✅ Local SQLite WHERE |
| Visual Similarity Deduplication | ✅ Cached Uint32 dHash MIH + streaming O(1) RAM + Keep Best | ✅ Uncached Blob-buffered dHash + pigeonhole | ⚠️ O(n²) brute-force dHash |
| Exact Duplicate Detection | ✅ Key + file signature + quality keeper rank | ❌ No | ✅ Basic local dedup |
| 20× Multiplexed `batchexecute` RPCs | ✅ Yes (`fDcn4b`, `AQNOFd`, `DaSgWe`) | ❌ 1 RPC / POST | N/A (native Android RPC) |
| Batched Album Ordering (`QD9nKf`, 500/req) | ✅ 500× fewer HTTP calls | ❌ 1 item / POST | ❌ No |
| Smart Storage Quota Recipes & Top-20 Hogs | ✅ 8 curated 1-click recipes + quota bar | ❌ Manual filters | ✅ Storage breakdown |
| Dry-Run Preview + 1-Item Canary Mode | ✅ Built-in visual preview & 1-item test | ❌ No | ✅ Preview list |
| Resumable Job Checkpoints | ✅ IndexedDB per-key recovery | ❌ Lost on refresh | ❌ No |
| `gptk-date-restorer` JSON Import + Account Guard | ✅ Native panel w/ Before/After canary | ❌ External userscript | ❌ No |
| Trusted Types Clean (No `defaultPolicy` hijack) | ✅ Pure DOM APIs + Shadow DOM | ❌ Overwrites default policy | N/A |
| Zero Runtime Dependencies | ✅ 100% first-party TS (55.0 KB gzip) | ✅ Zero runtime deps | ❌ Native APK + GmsCore |

---

## Console & Automation API (`window.gptb`)

Toolbox attaches a clean programmatic handle to `window.gptb` (alongside backwards-compatible `window.gptkApi` / `window.gptkCore` aliases for existing scripts & MCP browser workflows):

```js
// 1. Inspect local IndexedDB index stats
await window.gptb.store.getStats();

// 2. Run an instant local Dry-Run preview (zero network calls after sync)
const preview = await window.gptb.core.preview('library', {
  type: 'video',
  lowerBoundarySize: '50MB',
  space: 'consuming',
  sortBy: 'quota-desc',
});
console.log(preview.totalCount, preview.consumingBytes);

// 3. Open or toggle the UI drawer programmatically
window.dispatchEvent(new CustomEvent('gptb:toggle'));
```

---

## Documentation & Development

- **[Install Guide (`docs/INSTALL.md`)](docs/INSTALL.md)** — 60-second walkthrough for Desktop & Mobile browsers + SHA-256 verification
- **[Troubleshooting & FAQ (`docs/TROUBLESHOOTING.md`)](docs/TROUBLESHOOTING.md)** — Quick fixes for Locked Folder, Wake Lock, 429 pacing, CSP & caches
- **[Architecture (`ARCHITECTURE.md`)](ARCHITECTURE.md)** — Deep technical design, IndexedDB schema, RPC wire formats & MIH math
- **[Security Policy (`SECURITY.md`)](SECURITY.md)** — Threat model, Trusted Types discipline & vulnerability disclosure
- **[Contributing (`CONTRIBUTING.md`)](CONTRIBUTING.md)** & **[Changelog (`CHANGELOG.md`)](CHANGELOG.md)**

Requires **Node.js 22+** and **pnpm 11+**:

```bash
pnpm install
pnpm typecheck   # Strict TypeScript check (tsc --noEmit)
pnpm lint        # ESLint across src/, scripts/, benchmarks/, tests/
pnpm test        # Vitest unit, integration, UI & build verification suite (126 tests)
pnpm build       # Builds all 5 targets into dist/ and docs/
pnpm bench       # Runs head-to-head benchmark suite -> benchmarks/results.json
pnpm verify      # Full CI pipeline: typecheck + lint + test + build
```

---

## Credits & License

Licensed under the [MIT License](LICENSE) © 2026 Muhib Karim.

Google Photos `batchexecute` RPC endpoint conventions and anonymized parser test fixtures in `tests/fixtures/parser/` are derived from [xob0t/Google-Photos-Toolkit](https://github.com/xob0t/Google-Photos-Toolkit) under the MIT License.
