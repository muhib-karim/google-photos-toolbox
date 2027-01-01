# Privacy Policy — Google Photos Toolbox

**Last updated:** 2026-04-01  
**Applies to:** Google Photos Toolbox Chrome Web Store Extension (Manifest V3), Firefox Add-ons (AMO) WebExtension for Desktop & Android, Universal Userscript, and the GitHub Pages Interactive Showcase (`https://muhib-karim.github.io/google-photos-toolbox/`).  
**Hosted Privacy Policy URL:** `https://muhib-karim.github.io/google-photos-toolbox/privacy.html`

---

## Executive Summary

Google Photos Toolbox is engineered as a **100% client-side, zero-dependency** browser extension.

- **Zero user data collection:** We do not collect, harvest, store, or transmit any personal data, media files, filenames, albums, metadata, cookies, or authentication tokens.
- **Zero analytics or telemetry:** No Google Analytics, Sentry, Mixpanel, crash reporters, tracking pixels, usage counters, or behavioral beacons exist anywhere in the codebase.
- **Zero remote servers:** There is no developer-operated backend, proxy, API server, or database. All processing happens strictly inside your local browser tab.
- **Zero third-party sharing or sale of data:** Because no user data ever leaves your device, we never sell, rent, trade, or transfer user data to any third party.
- **Account-isolated local storage (`gptb_index_v1`):** Your local library cache lives solely in your browser's origin-scoped `IndexedDB` on `photos.google.com`, partitioned per Google account and clearable in **1 click**.
- **Strict single-origin scope (`https://photos.google.com/*`):** The extension operates exclusively on Google Photos using your own signed-in browser session.

---

## 1. Information We Do Not Collect

Google Photos Toolbox collects **none** of the following categories of information:

- **Personally Identifiable Information (PII):** Name, email address, account ID, physical address, or phone number (your active Google account email is read transiently in-page solely to namespace your local IndexedDB cache and verify `gptk-date-restorer` target accounts; it is never transmitted off-device).
- **Photos, Videos, & Media Metadata:** Media bytes, EXIF metadata, GPS coordinates, filenames, album names, descriptions, or perceptual hashes never leave your browser.
- **Authentication & Credentials:** Cookies, `WIZ_global_data` session tokens (`SNlM0e` / `FdrFJe`), or OAuth credentials are never stored externally or sent to any third party.
- **Web History & User Activity:** Browsing history outside `https://photos.google.com/*`, clickstreams, search queries, or feature usage telemetry are never recorded or transmitted.
- **Device & Diagnostic Telemetry:** IP addresses, browser fingerprints, hardware specs, or error logs are never sent anywhere.

---

## 2. How the Extension Works (Strict Scope to `https://photos.google.com/*`)

Google Photos Toolbox runs exclusively when you visit **`https://photos.google.com/*`**:

1. **Authenticated Same-Origin Requests Only:** When you explicitly trigger a library sync, filter action, bulk organization task, or date restoration, Toolbox sends standard same-origin `batchexecute` RPCs directly from your browser tab to `https://photos.google.com/_/PhotosUi/data/batchexecute` using your own already-authenticated browser session (`credentials: 'include'`).
2. **In-Memory Session Context:** Toolbox reads Google Photos' in-page `WIZ_global_data` object strictly in transient page memory to attach required same-origin XSRF parameters to the RPCs you initiate.
3. **Local Visual Deduplication (64-bit dHash):** When you run the Visual Deduplicator, Toolbox loads thumbnails already provided by Google Photos' own CDN (`lh3.googleusercontent.com`) into an offscreen HTML `<canvas>` inside your browser to compute compact 64-bit perceptual difference hashes locally. Images are never uploaded anywhere.
4. **Local Date Restorer (`gptk-date-restorer`):** Any JSON date-fix file you import is parsed 100% locally in memory, checked against your active Google Photos account to prevent cross-account mistakes, and applied solely via same-origin `DaSgWe` timestamp RPCs to `photos.google.com`.
5. **Interactive Web Sandbox:** The public showcase at `https://muhib-karim.github.io/google-photos-toolbox/` runs entirely in memory on synthetic sample data with zero network requests and requires no sign-in.

---

## 3. Local Browser Storage (`IndexedDB: gptb_index_v1`)

To make filtering, searching, deduplicating, and resuming large bulk operations fast across 100,000+ item libraries without re-downloading your entire timeline on every visit, Toolbox stores a local delta index strictly inside your browser's origin-scoped **IndexedDB** database named **`gptb_index_v1`** under the `https://photos.google.com` origin.

| Object Store | Purpose | Scope & Persistence |
| --- | --- | --- |
| `media` | Cached media item metadata (timestamps, dimensions, byte sizes, quota flags, album links) | Partitioned by Google account (`${account}::${key}`) |
| `albums` | Cached album titles and item counts for the Album Picker | Partitioned by Google account |
| `hashes` | Locally computed 64-bit perceptual dHashes (`dedupKey` → hex hash) | Partitioned by Google account |
| `checkpoints` | Resumable bulk job progress (`completedKeys` / `failedKeys`) so interrupted runs resume safely | Partitioned by Google account |
| `meta` | Delta sync cursor and schema metadata | Partitioned by Google account |

- **Strict Multi-Account Isolation:** Every record is keyed and indexed (`by_account`) by the active Google account email, ensuring multi-account sessions (`/u/0/`, `/u/1/`, etc.) never mix data.
- **Zero Cloud Sync:** This IndexedDB database stays strictly on your local device and is never synchronized to any developer server or external cloud storage.
- **1-Click Deletion:** You can delete your local index at any time in **1 click** using the **Clear Cache** action inside the Toolbox drawer, by clearing site storage for `photos.google.com` in your browser settings, or by running `indexedDB.deleteDatabase('gptb_index_v1')` in DevTools. Uninstalling the extension immediately stops all future access.

---

## 4. Browser Extension Permissions (Principle of Least Privilege)

Google Photos Toolbox requests the strictest minimal permission set required to function:

- **`activeTab`** *(Chromium & Firefox)*: Used solely when you click the toolbar icon popup (`popup.html`) to check whether the active tab is `https://photos.google.com/*` so the popup can toggle the Toolbox drawer or offer a shortcut to open Google Photos.
- **`scripting`** *(Chromium Manifest V3 only)*: Used solely by `popup.js` via `chrome.scripting.executeScript` to dispatch a local `gptb:toggle` `CustomEvent` to the already-bundled `MAIN`-world content script on the active Google Photos tab. No remote or dynamic code is ever loaded or executed.
- **`host_permissions: ["https://photos.google.com/*"]`** *(Chromium & Firefox)*: Restricts the extension exclusively to Google Photos.

We intentionally **do not** request `"tabs"`, `"storage"`, `"<all_urls>"`, `"cookies"`, `"webRequest"`, `"history"`, `"downloads"`, or persistent background service workers.

---

## 5. Chrome Web Store User Data Policy & Limited Use Compliance

Google Photos Toolbox's use of information accessed within your browser session on `https://photos.google.com/*` strictly complies with the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including all **Limited Use** requirements:

1. **Single-Purpose Use Only:** Data accessed on `photos.google.com` is used exclusively to provide the user-facing local library indexing, filtering, deduplication, bulk organization, and date restoration features you explicitly invoke.
2. **No Transfer to Third Parties:** No user data is ever transferred, disclosed, or transmitted to third parties, external servers, analytics vendors, or data brokers.
3. **No Advertising or Profiling:** User data is never used for personalized, retargeted, or interest-based advertising.
4. **No Creditworthiness or Lending Use:** User data is never used to determine creditworthiness or for lending purposes.
5. **No Sale of Data & No AI/ML Training:** User data is never sold, licensed, or used to train machine learning or artificial intelligence models.
6. **No Human Access:** Because all data remains strictly local inside your browser, neither the developer nor any human ever has access to your Google Photos data.

---

## 6. Mozilla Add-ons (Firefox AMO) & Zero Remote Code Disclosure

- **Zero Data Collection:** The Firefox Desktop & Firefox for Android WebExtension (`google-photos-toolbox@muhib-karim.dev`) collects zero personal, technical, or interaction data.
- **Zero Remote Code Execution:** 100% of executable JavaScript and CSS is compiled and bundled at build time from audited, MIT-licensed first-party TypeScript source with zero runtime `npm` dependencies. The extension contains zero `eval()`, zero `new Function()`, zero `innerHTML`/`outerHTML`/`insertAdjacentHTML` injection, and zero remote `<script>` loading.

---

## 7. Open-Source Transparency & Independence

Google Photos Toolbox is free, open-source software released under the **MIT License**. Anyone can audit every line of source code and verify deterministic release checksums (`SHA256SUMS.txt`) at:

- Repository: `https://github.com/muhib-karim/google-photos-toolbox`

Google Photos Toolbox is an independent open-source project and is **not affiliated with, endorsed by, or sponsored by Google LLC**. Google Photos is a trademark of Google LLC.

---

## 8. Changes to This Privacy Policy

If this Privacy Policy is ever updated, the revised version will be published directly in the public Git repository (`docs/PRIVACY_POLICY.md` and `docs/privacy.html`) with an updated "Last updated" date and full public commit history.

---

## 9. Contact & Privacy Inquiries

If you have any questions about this Privacy Policy, local data handling, or browser permissions:

- **Privacy Questions & General Issues:** [GitHub Issues](https://github.com/muhib-karim/google-photos-toolbox/issues) (`https://github.com/muhib-karim/google-photos-toolbox/issues`)
- **Security Vulnerability Reports:** [GitHub Security Advisories](https://github.com/muhib-karim/google-photos-toolbox/security/advisories/new) (`https://github.com/muhib-karim/google-photos-toolbox/security/advisories/new`)
- **Project Homepage:** `https://muhib-karim.github.io/google-photos-toolbox/`
