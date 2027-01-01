# Chrome Web Store & Firefox AMO Production Submission Pack

This document contains the complete, ready-to-submit listing copy, privacy certifications, permission justifications, reviewer walkthrough, promotional asset specifications, and reproducible build instructions for publishing **Google Photos Toolbox** to:

1. **Chrome Web Store** (`dist/google-photos-toolbox-chromium-mv3.zip`)
2. **Mozilla Add-ons / Firefox AMO** (`dist/google-photos-toolbox-firefox.xpi`, Desktop + Firefox for Android ≥ 128)

Pre-submission automated validation gate:

```bash
pnpm verify && pnpm vitest run tests/builds.test.ts tests/cws-policy.test.ts
```

---

## 1. Store Listing Copy (Chrome Web Store)

| Dashboard Field | Value |
| --- | --- |
| **Name** | `Google Photos Toolbox` |
| **Short Name** | `Photos Toolbox` |
| **Short Description** *(127 / 132 chars — exact `manifest.json` match)* | `Fast local indexer, bulk organizer, visual deduplicator, and date restorer for Google Photos. 100% client-side, zero telemetry.` |
| **Category** | `Productivity` |
| **Language** | `English` |
| **Official Website / Homepage URL** | `https://muhib-karim.github.io/google-photos-toolbox/` |
| **Support URL** | `https://github.com/muhib-karim/google-photos-toolbox/issues` |
| **Privacy Policy URL** | `https://muhib-karim.github.io/google-photos-toolbox/privacy.html` |
| **Minimum Chrome Version** | `111` *(required for MV3 `world: "MAIN"` content scripts)* |
| **Offline Enabled** | `false` *(requires live `https://photos.google.com/*` session)* |

### Detailed Description (Copy-Paste Ready)

```text
Organize, deduplicate, and clean up large Google Photos libraries in milliseconds — 100% locally inside your browser with zero external servers and zero telemetry.

Google Photos Toolbox adds a compact, responsive Shadow DOM drawer directly inside photos.google.com built to handle 100,000+ item libraries smoothly on both Desktop and Mobile Chromium browsers.

KEY FEATURES
• Account-Partitioned Local Delta Index (IndexedDB): Syncs your Google Photos library once into local origin-scoped storage (gptb_index_v1), partitioned per Google account so multi-account profiles never mix, and pulls only newly added items on subsequent visits.
• Instant Single-Pass Filtering & Smart Storage Recipes: Filter 50,000+ photos in milliseconds by media type, quota consumption, file size, resolution, album membership, filename/regex, date range, favorites, archive status, and missing GPS. Includes one-click recipes for Space Hogs (>10 MB counting against quota), Large Videos, Screenshots & PNGs, Non-Owned Shared Media, Missing GPS, and Partial Uploads.
• Visual & Exact Deduplication (64-bit dHash MIH): Finds burst shots and re-compressed duplicates locally on your device using Multi-Index Hashing with exact mathematical parity to brute-force comparison — automatically selecting the highest-quality keeper.
• Bulk Organization Actions: Bulk add to or create albums, archive/unarchive, favorite/unfavorite, lock to Locked Folder, strip GPS location metadata, or move selected items to Trash with adaptive rate-limiting (AIMD) and 20× multiplexed same-origin RPCs.
• Date Restorer (gptk-date-restorer): Import standard JSON timestamp restoration files locally with active-account verification and resumable checkpoints.

BUILT-IN SAFETY SAFEGUARDS
• Dry-Run Preview First: Inspect exact matched counts, byte savings, and sample thumbnails before modifying a single item.
• 1-Item Canary Mode: Verify any bulk action on 1 single item before running it across thousands.
• Resumable Checkpoints & Instant Abort: Cancel mid-run at any moment and safely resume from the last saved IndexedDB checkpoint.

PRIVACY & SECURITY BY DESIGN
• 100% Client-Side: Zero backend servers, zero analytics, zero tracking, zero remote code.
• Least-Privilege Permissions: Scoped strictly to https://photos.google.com/* with only activeTab and scripting permissions.
• Open Source (MIT License): Audited first-party TypeScript source with zero runtime npm dependencies and reproducible SHA-256 release builds.

Try the interactive 50,000-photo sandbox (no sign-in required) at:
https://muhib-karim.github.io/google-photos-toolbox/

Disclaimer: Google Photos Toolbox is an independent open-source project and is not affiliated with, endorsed by, or sponsored by Google LLC.
```

---

## 2. Single Purpose Description (CWS Privacy Practices Tab)

Copy-paste directly into the Chrome Web Store **Single purpose description** field:

```text
Google Photos Toolbox has a single purpose: to provide local library indexing, fast filtering, exact and visual deduplication, bulk organization, and timestamp restoration for a user's own Google Photos library exclusively on https://photos.google.com/*.
```

---

## 3. Exact Permission Justifications (CWS Privacy Practices Tab)

### `activeTab`

```text
Used strictly when the user clicks the extension's toolbar icon to open the popup (popup.html / popup.js). It checks whether the currently active tab is on https://photos.google.com/* so the popup can display the connection status and either toggle the Toolbox drawer on the active Google Photos tab or offer a button to open https://photos.google.com/.
```

### `scripting` *(Chromium MV3 & Firefox ≥ 128)*

```text
Used solely when the user clicks "Toggle Toolbox Drawer" in the extension popup while viewing https://photos.google.com/*. popup.js calls chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func }) with a fixed local arrow function that dispatches a window CustomEvent ('gptb:toggle') to the already-bundled MAIN-world content script. It never evaluates dynamic strings or loads remote code.
```

### `host_permissions`: `https://photos.google.com/*`

```text
Restricts the extension exclusively to Google Photos. The bundled MAIN-world content script (content-main.js) mounts the Shadow DOM Toolbox UI on https://photos.google.com/*, reads Google Photos' in-page session context (WIZ_global_data) strictly in transient memory, caches library metadata in origin-scoped IndexedDB (gptb_index_v1), and executes user-initiated same-origin batchexecute RPCs using the user's existing authenticated browser session.
```

### Why Broad Permissions Are Intentionally Omitted

| Omitted Permission | Reason Omitted |
| --- | --- |
| `"tabs"` | Toolbox never inspects URLs, titles, or state across background or unrelated tabs; `activeTab` + `host_permissions` for `https://photos.google.com/*` is strictly sufficient. |
| `"storage"` | Local library caches and resumable checkpoints are stored inside `https://photos.google.com`'s native origin-scoped `IndexedDB` (`gptb_index_v1`), partitioned per Google account and clearable via either the in-app **Clear Cache** button or standard browser site-data controls. |
| `"<all_urls>"` / `"http://*/*"` / `"https://*/*"` | Zero access is requested or needed on any website outside `https://photos.google.com/*`. |
| `"cookies"` / `"webRequest"` / `"background"` | Same-origin `fetch(..., { credentials: 'include' })` uses the browser's native session handling directly without reading raw cookies, intercepting network traffic, or running persistent background workers. |

---

## 4. Remote Code Declaration (CWS Privacy Practices Tab)

- **Are you using remote code?** → **`No, I am not using remote code`**

**Technical Justification:**

- 100% of executable JavaScript, CSS, HTML, and PNG icons inside `google-photos-toolbox-chromium-mv3.zip` and `google-photos-toolbox-firefox.xpi` are compiled and bundled locally at build time via `esbuild` from audited first-party TypeScript source (`src/`) with **zero runtime `npm` dependencies**.
- Automated compliance tests (`tests/cws-policy.test.ts`) verify that the built extension bundles contain:
  - **Zero** `eval(`
  - **Zero** `new Function(`
  - **Zero** `innerHTML`, `outerHTML`, or `insertAdjacentHTML`
  - **Zero** `trustedTypes.createPolicy('default', ...)` overrides
  - **Zero** external `<script src="https://...">` or remote code loaders
- *(Note: The repository separately builds an optional standalone mobile web bookmarklet for stock mobile browsers that do not support extensions; that bookmarklet loader is **not** included in either the Chrome Web Store `.zip` or Firefox AMO `.xpi` package.)*

---

## 5. Data Usage Certification (CWS Privacy Practices Tab)

### User Data Collection Disclosures — **ALL UNCHECKED**

Because Google Photos Toolbox collects, harvests, and transmits **zero** data to the developer or any third party, leave **every** data collection checkbox unchecked:

- [ ] Personally identifiable information *(Not collected)*
- [ ] Health information *(Not collected)*
- [ ] Financial and payment information *(Not collected)*
- [ ] Authentication information *(Not collected)*
- [ ] Personal communications *(Not collected)*
- [ ] Location *(Not collected)*
- [ ] Web history *(Not collected)*
- [ ] User activity *(Not collected)*
- [ ] Website content *(Not collected)*

### Mandatory Limited Use Certifications — **ALL CHECKED**

- [x] I do not sell or transfer user data to third parties, outside of the approved use cases.
- [x] I do not use or transfer user data for purposes that are unrelated to the item's single purpose.
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy Policy URL:** `https://muhib-karim.github.io/google-photos-toolbox/privacy.html`

---

## 6. Step-by-Step Reviewer Test Guide (CWS & AMO Review Teams)

> **Account / Test Credentials Note:** Google Photos Toolbox has **no** developer account, API key, or login wall. It works directly on any signed-in `https://photos.google.com/` test account, and can also be evaluated immediately with zero sign-in using the hosted 50,000-photo interactive sandbox.

### Part A — Instant Functional Demo (No Sign-In Required)

1. Visit **`https://muhib-karim.github.io/google-photos-toolbox/`**.
2. Click **Launch Live 50,000-Photo Demo** to open the identical Shadow DOM Toolbox UI wired to an in-memory mock RPC client and 50,000 synthetic media items.
3. Verify core workflows without modifying any real account:
   - Run a Smart Storage Recipe (e.g., **Space Hogs**) and inspect the instant Dry-Run preview count and byte estimate.
   - Open **Duplicates** to run 64-bit dHash MIH clustering.
   - Toggle **1-Item Canary Mode** and trigger a simulated action to inspect the checkpoint/log output.
   - Click **Mobile Sheet Preview** to inspect the responsive mobile bottom-sheet layout.

### Part B — Live Extension Verification on `https://photos.google.com/`

1. Install the submitted package (`google-photos-toolbox-chromium-mv3.zip` in Chrome/Chromium or `google-photos-toolbox-firefox.xpi` in Firefox).
2. **Non-Google-Photos Tab Check:** On any tab other than `photos.google.com`, click the extension's toolbar icon. Confirm the popup displays *"Not currently on Google Photos"* and offers an **Open Google Photos** button, with zero content scripts injected into unrelated sites.
3. **Google Photos Activation:** Navigate to **`https://photos.google.com/`** signed into any test Google account.
4. Click the toolbar icon (confirm status displays *"Ready on photos.google.com"*) and click **Toggle Toolbox Drawer** (or click the floating **Toolbox** pill button).
5. **Local Index Sync:** Click **Sync Library** and confirm media metadata loads into local IndexedDB (`DevTools → Application/Storage → IndexedDB → gptb_index_v1`), scoped to the active account.
6. **Safe Dry-Run & Canary Verification:** Select a filter or Smart Recipe and click **Preview (Dry-Run)** to confirm zero write mutations occur until explicitly confirmed. Optionally enable **1-Item Canary Mode** to verify single-item execution (e.g., Favorite / Add to Album).
7. **Zero-Telemetry Network Audit:** Keep **DevTools → Network** open during all steps above. Confirm that every request goes exclusively to Google origins (`photos.google.com` and `lh3.googleusercontent.com` for thumbnails) with **zero** requests to any developer or third-party domain.
8. **1-Click Cache Wipe:** Click **Clear Cache** inside the Toolbox UI and confirm `gptb_index_v1` records for the active account are cleared immediately.

---

## 7. Promotional Asset Specification Checklist

| Asset | Required Dimensions | Format / Constraints | Source / Status |
| --- | --- | --- | --- |
| **Extension Icons (Bundled)** | `16×16`, `32×32`, `48×48`, `128×128` px | PNG (RGBA, crisp antialiased vector-rendered) | Auto-generated deterministically in `dist/extension-chromium/icons/` & `dist/extension-firefox/icons/` |
| **Store Icon (CWS & AMO)** | `128×128` px | PNG (96×96 artwork with 16 px padding, or crisp rounded icon) | Ready: `dist/extension-chromium/icons/icon128.png` (vector master `docs/assets/brand/logo.svg`) |
| **Store Screenshots (1–5)** | `1280×800` px *(or `640×400`)* | 24-bit RGB PNG, **no alpha channel** | Ready: `docs/assets/store/cws-screenshot-1280x800.png`, `cws-screenshot-2-pro-tools-1280x800.png`, `cws-screenshot-3-filter-preview-1280x800.png`, `cws-screenshot-4-actions-canary-1280x800.png`, `cws-screenshot-5-mobile-1280x800.png` (all generated by `node scripts/render-brand.mjs`) |
| **Small Promo Tile** | `440×280` px | 24-bit RGB PNG, **no alpha channel** | Ready: `docs/assets/store/cws-small-440x280.png` |
| **Marquee Promo Tile** | `1400×560` px | 24-bit RGB PNG, **no alpha channel** | Ready: `docs/assets/store/cws-marquee-1400x560.png` |
| **Repository Banner / Poster / Social Card** | `2560×840`, `2560×1360`, `1280×640` | PNG | Ready: `docs/assets/brand/banner.png`, `poster.png`, `og-image.png`, `logo-lockup-dark.png`, `logo-lockup-light.png`, `logo-mark.svg` |

### Visual Quality Checklist Before Upload

- [ ] All store screenshots flattened to 24-bit RGB (`1280×800`, no transparency) with zero real personal photos or private email addresses visible.
- [ ] Small tile (`440×280`) and Marquee tile (`1400×560`) contain clean typography, dark-mode contrast matching `docs/index.html`, and zero misleading UI chrome or fake badges.
- [ ] `128×128` store icon matches the bundled `icons/icon128.png` inside the uploaded archive.

---

## 8. Firefox AMO (`addons.mozilla.org`) Submission & Build Reproducibility

### AMO Extension Metadata

- **Gecko Add-on ID:** `google-photos-toolbox@muhib-karim.dev`
- **Minimum Versions:** Firefox Desktop `128.0` (`gecko.strict_min_version`) and Firefox for Android `128.0` (`gecko_android.strict_min_version`)
- **Permissions:** `["activeTab", "scripting"]` + `host_permissions: ["https://photos.google.com/*"]`
- **Architecture Note for AMO Reviewers:** Firefox `128.0+` (Desktop & Android) natively supports MV3 `content_scripts[].world = "MAIN"` and `browser.scripting.executeScript({ world: "MAIN" })`. The extension injects the locally bundled `content-main.js` directly into Google Photos' `MAIN` world with zero `web_accessible_resources`, zero inline `<script>` injection, and full compliance with Google Photos' live `'strict-dynamic'` + Trusted Types CSP.
- **Data Collection Declaration (AMO):** No personal, technical, or interaction data is collected or transmitted.

### Reproducible Build Instructions for AMO Source Review

Because `content-main.js` is bundled and minified from TypeScript via `esbuild`, upload a clean source archive alongside `dist/google-photos-toolbox-firefox.xpi` during AMO submission.

#### 1. Generate Clean Source Archive (Maintainer Step)

```bash
git archive --format=zip -o google-photos-toolbox-source.zip HEAD
```

#### 2. Reviewer Build Environment & Exact Reproduction Steps

- **Operating System:** Linux, macOS, or Windows
- **Node.js:** `>= 20.x` (LTS recommended)
- **Package Manager:** `pnpm` (matching `pnpm-lock.yaml`; install via `corepack enable`)

Run from the extracted source archive root:

```bash
pnpm install --frozen-lockfile && pnpm build
```

#### 3. Deterministic Verification

`scripts/build.mjs` walks directory entries in deterministic sorted order and stamps every ZIP/XPI entry with a fixed DOS timestamp (`2026-01-01 00:00:00`), ensuring byte-for-byte reproducibility across builds:

- **Rebuilt Firefox XPI:** `dist/google-photos-toolbox-firefox.xpi`
- **Rebuilt Chromium ZIP:** `dist/google-photos-toolbox-chromium-mv3.zip`
- **SHA-256 Checksums:** `dist/SHA256SUMS.txt` and `dist/build-manifest.json`

Verify the rebuilt archive hash matches the submitted `.xpi`:

```bash
sha256sum dist/google-photos-toolbox-firefox.xpi
```


---

## 9. Submission Status & One-Click Automation

Everything needed to submit is committed: listing copy (sections 1–3), privacy policy URL, permission justifications, 24-bit RGB promo tiles + five 1280×800 screenshots, and reproducible build artifacts. The final press of **Submit** requires the maintainer's store accounts, which are not stored in the repository.

### Required secrets (GitHub → Settings → Secrets and variables → Actions)

| Secret | Where to obtain |
| --- | --- |
| `CHROME_EXTENSION_ID` | Chrome Web Store Developer Dashboard → your item → item ID (32 lowercase chars) |
| `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN` | Google Cloud OAuth 2.0 Desktop client with the Chrome Web Store API enabled, then a one-time refresh-token exchange (`chrome-webstore-upload refresh-token` helper or OAuth Playground) |
| `AMO_JWT_ISSUER`, `AMO_JWT_SECRET` | addons.mozilla.org → Developer Hub → API Keys |

Once added, run **Actions → “Publish to Chrome Web Store & Firefox AMO” → Run workflow** (or simply publish a GitHub Release). The workflow `.github/workflows/publish-stores.yml` builds from the tagged commit, uploads `google-photos-toolbox-chromium-mv3.zip` to CWS and publishes it, and signs + submits `dist/extension-firefox` to AMO as a listed add-on. Jobs skip with a notice when their secrets are absent.

### Manual fallback (no secrets configured)

1. **Chrome Web Store:** https://chrome.google.com/webstore/devconsole → *New item* → upload `dist/google-photos-toolbox-chromium-mv3.zip`; paste listing copy from section 1; upload `cws-screenshot*.png` (5 screenshots), `cws-small-440x280.png`, optional `cws-marquee-1400x560.png`, `icon128.png`; set privacy questionnaire to *No user data collected*; submit for review (one-time US$5 developer registration).
2. **Firefox AMO:** https://addons.mozilla.org/developers/ → *Submit a New Add-on* → upload `dist/google-photos-toolbox-firefox.xpi` (or the release XPI); paste section 1 copy adapted to AMO fields; attach the source archive (`git archive --format=zip -o google-photos-toolbox-source.zip HEAD`) when prompted for minified-source review; declare no data collection; submit for review.
3. **Edge Add-ons / Opera Add-ons (optional):** reuse the same Chromium MV3 `.zip` for extra discovery; no code changes required.
