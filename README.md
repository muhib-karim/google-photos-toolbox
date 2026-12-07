<p align="center">
  <img src="docs/assets/banner.svg" alt="Google Photos Toolbox Banner" width="100%" />
</p>

<p align="center">
  <a href="https://muhib-karim.github.io/google-photos-toolbox/">
    <img src="https://img.shields.io/badge/Live_Demo-50k_Photo_Sandbox-4f8cff?style=for-the-badge" alt="Live 50k Photo Demo" />
  </a>
  <a href="https://github.com/muhib-karim/google-photos-toolbox/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/muhib-karim/google-photos-toolbox/ci.yml?branch=main&style=for-the-badge&label=CI" alt="CI Status" />
  </a>
  <a href="https://github.com/muhib-karim/google-photos-toolbox/releases/latest">
    <img src="https://img.shields.io/github/v/release/muhib-karim/google-photos-toolbox?style=for-the-badge&color=34d399" alt="Latest Release" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-fbbf24?style=for-the-badge" alt="MIT License" />
  </a>
</p>

# Google Photos Toolbox

**Ultra-fast, zero-dependency, 100% client-side bulk organizer, local delta indexer, visual deduplicator, and date restorer for Google Photos — built for Desktop AND Mobile browsers.**

> **[Try the Live 50,000-Photo Interactive Sandbox →](https://muhib-karim.github.io/google-photos-toolbox/)**
> Open the real Shadow DOM Toolbox drawer right in your browser (Desktop or Mobile Sheet Preview) and benchmark 50,000 synthetic photos on your own CPU — no sign-in required.

---

## Why Google Photos Toolbox?

Managing 20,000–200,000+ photos in Google Photos shouldn't take 15 seconds of re-pagination on every filter click, burn mobile battery, or require sketchy third-party cloud tokens.

Google Photos Toolbox fixes the architectural bottlenecks from the ground up:

- **Account-Partitioned Local Delta Index (`IndexedDB`)**: Syncs your library once (`gptb_index_v1`), caches `EWgK9e` extended metadata and 64-bit perceptual hashes locally per Google account, and pulls only new items on subsequent runs.
- **Single-Pass Fused Filter Compiler**: Compiles dates, byte sizes, regexes, GPS bounding boxes, quality/quota flags, and album sets into one tight closure — filtering **50,000 items in ~18 ms** (mobile ARM64) with zero object cloning.
- **Multi-Index Hashing (MIH) Visual Deduplication**: 64-bit dHash packed in `Uint32Array` + pigeonhole band indexing delivers **100% exact parity** with $O(N^2)$ brute-force scanning while caching hashes in IndexedDB and ranking the best keeper automatically.
- **20× Multiplexed `batchexecute` RPC Transport**: Packs up to 20 independent per-item RPCs (`fDcn4b`, `AQNOFd`, `DaSgWe`) into a single HTTP POST and batches `QD9nKf` album reorders up to 500 items per call, guarded by AIMD adaptive concurrency.
- **True Desktop + Mobile Ergonomics**: Zero-leak Shadow DOM UI switches seamlessly between a desktop command drawer and a thumb-friendly mobile bottom sheet with `44px+` tap targets and Screen Wake Lock protection.
- **Defense-in-Depth Safety**: Dry-Run previews with byte impact, **1-Item Canary Mode**, account-verified `gptk-date-restorer` JSON imports, resumable IndexedDB checkpoints, and zero `trustedTypes.defaultPolicy` clobbering.

---

## Install Matrix (Desktop & Mobile)

Every build artifact is compiled from one audited TypeScript codebase with zero runtime dependencies and verified `SHA256SUMS.txt` on [GitHub Releases](https://github.com/muhib-karim/google-photos-toolbox/releases/latest).

| Platform / Browser | Recommended Install Method | Artifact |
| --- | --- | --- |
| **Desktop Chrome, Edge, Brave, Arc, Vivaldi, Opera** | Native Manifest V3 Extension (`world: "MAIN"`) or Tampermonkey / Violentmonkey | [`google-photos-toolbox-chromium-mv3.zip`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-chromium-mv3.zip) · [`.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) |
| **Firefox Desktop & Firefox for Android (≥ 128)** | Native Firefox WebExtension (`.xpi`) or Violentmonkey / Tampermonkey | [`google-photos-toolbox-firefox.xpi`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-firefox.xpi) · [`.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) |
| **Android Chromium (Kiwi, Quetta, Lemur, Mises, Edge Canary)** | Native Chromium MV3 Extension (load `.zip` directly in Extensions) | [`google-photos-toolbox-chromium-mv3.zip`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-chromium-mv3.zip) |
| **iOS / iPadOS / macOS Safari** | Free open-source **Userscripts** app or **Stay** app | [`google-photos-toolbox.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) |
| **Stock Mobile Chrome & Stock Mobile Safari** | Zero-extension 1-Tap Bookmarklet (<350B loader or self-contained inline) | [`bookmarklet-loader.txt`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/bookmarklet-loader.txt) · [`bookmarklet-inline.txt`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/bookmarklet-inline.txt) |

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

## Reproducible Head-to-Head Benchmarks

Run `pnpm bench` locally to regenerate [`benchmarks/results.json`](benchmarks/results.json) on your own hardware.

<!-- BENCHMARK_TABLE_START -->
| Benchmark (Measured on Node v24.22.1, arm64) | Baseline (GPTK v3.3.1 / Brute) | Google Photos Toolbox | Measured Gain |
| --- | ---: | ---: | ---: |
| Repeat Multi-Filter Query (50,000 items, 9 filters, 80 ms RTT floor) | 8,440.18 ms | **17.85 ms** | **472.8× faster** |
| Pure CPU Multi-Filter Pipeline (50,000 items, 9 filters, exact parity) | 120.18 ms | **17.85 ms** | **6.7× faster** |
| 64-bit dHash Similarity Clustering (10,000 images, 0.95 threshold, exact parity) | 1,245.58 ms | **86.83 ms** | **14.3× faster** |
| Album Ordering Network Calls (`QD9nKf`, 1,000 items) | 1,000 HTTP POSTs | **2 HTTP POSTs** | **500× fewer requests** |
| Per-Item Metadata RPCs (`fDcn4b` + `AQNOFd`, 1,000 items) | 2,000 HTTP POSTs | **100 multiplexed POSTs** | **20× fewer requests** |
| UI Log Throughput (10,000 entries, capped RingLog vs unbounded) | 5,100.42 ms | **15.17 ms** | **336.2× faster** |
<!-- BENCHMARK_TABLE_END -->

### Verified Artifact Weights (`pnpm build`)

| Target | File | Raw Size | Gzipped / Archive |
| --- | --- | ---: | ---: |
| **Universal Userscript** | `dist/google-photos-toolbox.user.js` | 205.95 KB | **57.26 KB gzip** |
| **Chromium MV3 Extension** | `dist/google-photos-toolbox-chromium-mv3.zip` | 67.18 KB | Complete `.zip` w/ PNG icons |
| **Firefox Desktop + Android** | `dist/google-photos-toolbox-firefox.xpi` | 67.80 KB | Complete `.xpi` w/ `gecko_android` |
| **Stock Mobile Bookmarklet** | `dist/bookmarklet-loader.txt` | **0.32 KB** | 332 bytes (1-tap loader) |
| **Live 50k Showcase Bundle** | `docs/demo-bundle.js` | 213.86 KB | **60.74 KB gzip** |

> **Honest Engineering Note:** Client-side filtering, IndexedDB local queries, MIH perceptual clustering, RingLog rendering, and HTTP multiplexing deliver real, reproducible 10×–1,000×+ gains. However, **cold first-time library ingestion** and **bulk server mutations** (trashing, archiving, timestamp updates) remain fundamentally bounded by Google Photos' own server processing time and per-account rate limits. Toolbox uses AIMD adaptive concurrency and jittered backoff to run right at Google's safe throughput ceiling without triggering 429 failures.

---

## Feature Comparison

| Capability | Google Photos Toolbox | GPTK v3.3.1 | MGP (Morphe Android) |
| --- | :---: | :---: | :---: |
| Desktop Browsers (Chrome, Firefox, Edge, Safari) | ✅ Native MV3 / XPI / Userscript | ✅ Userscript only | ❌ Android APK only |
| Mobile Browsers (Android + iOS) | ✅ Bottom Sheet + Wake Lock + Bookmarklet | ⚠️ Desktop modal | ✅ Native Android UI |
| Zero APK Patching / No Device Spoofing Risk | ✅ Standard `photos.google.com` session | ✅ Standard web session | ❌ Patched APK + MicroG |
| Local Library Index | ✅ Persistent per-account IndexedDB delta sync | ❌ Re-fetches every run | ✅ Reads app SQLite DB directly |
| Single-Pass Zero-Clone Filter Engine | ✅ ~18 ms on 50k items (arm64) | ⚠️ Multi-pass `.filter()` + spread clone | ✅ Local SQLite WHERE |
| Visual Similarity Deduplication | ✅ Cached Uint32 dHash MIH + streaming O(1) RAM + Keep Best | ✅ Uncached Blob-buffered dHash + pigeonhole | ⚠️ O(n²) brute-force dHash |
| Exact Duplicate Detection | ✅ Key + file signature + quality keeper rank | ❌ No | ✅ Basic local dedup |
| 20× Multiplexed `batchexecute` RPCs | ✅ Yes (`fDcn4b`, `AQNOFd`) | ❌ 1 RPC / POST | N/A (native Android RPC) |
| Batched Album Ordering (`QD9nKf`, 500/req) | ✅ 500× fewer HTTP calls | ❌ 1 item / POST | ❌ No |
| Smart Storage Quota Recipes & Top-20 Hogs | ✅ 8 curated 1-click recipes + quota bar | ❌ Manual filters | ✅ Storage breakdown |
| Dry-Run Preview + 1-Item Canary Mode | ✅ Built-in visual preview & 1-item test | ❌ No | ✅ Preview list |
| Resumable Job Checkpoints | ✅ IndexedDB per-key recovery | ❌ Lost on refresh | ❌ No |
| `gptk-date-restorer` JSON Import + Account Guard | ✅ Native panel w/ Before/After canary | ❌ External userscript | ❌ No |
| Trusted Types Clean (No `defaultPolicy` hijack) | ✅ Pure DOM APIs + Shadow DOM | ❌ Overwrites default policy | N/A |
| Zero Runtime Dependencies | ✅ 100% first-party TS (57 KB gzip) | ✅ Zero runtime deps | ❌ Native APK + GmsCore |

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

## Development

Requires **Node.js 22+** and **pnpm 11+**.

```bash
pnpm install
pnpm typecheck   # Strict TypeScript check (tsc --noEmit)
pnpm lint        # ESLint across src/, scripts/, benchmarks/, tests/
pnpm test        # Vitest unit, integration, UI & build verification suite
pnpm build       # Builds all 5 targets into dist/ and docs/
pnpm bench       # Runs head-to-head benchmark suite -> benchmarks/results.json
pnpm verify      # Full CI pipeline: typecheck + lint + test + build
```

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for deep technical internals and [`SECURITY.md`](SECURITY.md) for our threat model and vulnerability disclosure policy.

---

## Credits & License

Licensed under the [MIT License](LICENSE) © 2026 Muhib Karim.

Google Photos `batchexecute` RPC endpoint conventions and anonymized parser test fixtures in `tests/fixtures/parser/` are derived from [xob0t/Google-Photos-Toolkit](https://github.com/xob0t/Google-Photos-Toolkit) under the MIT License.
