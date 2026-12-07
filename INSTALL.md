# Install Guide (Desktop & Mobile)

Get Google Photos Toolbox running in **under 60 seconds** on any Desktop or Mobile browser.
Everything runs **100% locally in your browser** — no accounts, no external servers, no APK patches.

> **Want to test-drive first?** Try the [Live 50,000-Photo Interactive Sandbox](https://muhib-karim.github.io/google-photos-toolbox/) — no install or sign-in required.

---

## Pick Your Browser

| Your Device & Browser | Best Install Method | Direct Download |
| --- | --- | --- |
| **Desktop Chrome, Edge, Brave, Arc, Vivaldi, Opera** | Unpacked MV3 Extension *(or Tampermonkey / Violentmonkey)* | [`chromium-mv3.zip`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-chromium-mv3.zip) · [`.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) |
| **Firefox Desktop & Firefox for Android (≥ 128)** | Violentmonkey / Tampermonkey *(or native `.xpi`)* | [`.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) · [`firefox.xpi`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-firefox.xpi) |
| **Android Kiwi, Quetta, Lemur, Mises, Edge Canary** | Native MV3 `.zip` Extension | [`chromium-mv3.zip`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-chromium-mv3.zip) |
| **iPhone, iPad & Mac Safari** | **Userscripts** app *(free)* or **Stay** app | [`.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) |
| **Stock Mobile Chrome & Stock Mobile Safari** | 432-byte 1-Tap Bookmarklet *(CSP Nonce + Trusted Types, zero extensions)* | [`bookmarklet-loader.txt`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/bookmarklet-loader.txt) |

All release files and checksums live on [GitHub Releases](https://github.com/muhib-karim/google-photos-toolbox/releases/latest).

---

## 1. Desktop Chrome, Edge, Brave, Arc, Vivaldi & Opera

### Option A: Native Extension (No extra add-on needed)

1. Download [`google-photos-toolbox-chromium-mv3.zip`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-chromium-mv3.zip).
2. **Unzip** it into a permanent folder (for example `Documents/google-photos-toolbox/`). Keep this folder — your browser reads the extension from it.
3. Open your browser's Extensions page:
   - Chrome / Arc: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
   - Vivaldi: `vivaldi://extensions`
4. Turn on **Developer mode** (toggle in the top-right corner).
5. Click **Load unpacked** and select the unzipped folder (the folder that contains `manifest.json`).
6. Open [photos.google.com](https://photos.google.com) — click the floating **Toolbox** button or the extension icon in your toolbar.

> **Permissions check:** Access is restricted strictly to `https://photos.google.com/*`.

### Option B: Userscript with Tampermonkey or Violentmonkey (Auto-updates)

1. Install [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) from the Chrome Web Store.
   - *Chrome / Edge note:* On modern Chrome and Edge, open `chrome://extensions` → click **Details** on Tampermonkey/Violentmonkey → turn on **Allow User Scripts** (or **Developer mode**).
2. Click [`google-photos-toolbox.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js). Your script manager will pop up an install tab — click **Install**.
3. Open or refresh [photos.google.com](https://photos.google.com) and click the floating **Toolbox** button.

---

## 2. Desktop Firefox & Firefox for Android (≥ 128)

### Option A: Violentmonkey or Tampermonkey (Easiest on standard Firefox)

Standard Play Store / release builds of Firefox require extensions from outside Mozilla Add-ons to be signed, so a userscript manager is the fastest 1-minute install with automatic updates:

- **Firefox Desktop:**
  1. Install [Violentmonkey](https://addons.mozilla.org/firefox/addon/violentmonkey/) or [Tampermonkey](https://addons.mozilla.org/firefox/addon/tampermonkey/) from Mozilla Add-ons.
  2. Open [`google-photos-toolbox.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) and click **Install**.
  3. Open [photos.google.com](https://photos.google.com) and click **Toolbox**.
- **Firefox for Android (≥ 128):**
  1. Tap Menu (`⋮`) → **Extensions** → **Extensions Manager**, then install **Tampermonkey** or **Violentmonkey**.
  2. Open [`google-photos-toolbox.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) and tap **Install**.
  3. Open [photos.google.com](https://photos.google.com) and tap the floating **Toolbox** button.

### Option B: Native Firefox WebExtension (`.xpi`)

Download [`google-photos-toolbox-firefox.xpi`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-firefox.xpi) (built with both `gecko` and `gecko_android` ≥ 128 support):

- **Quick test on standard Firefox Desktop (until restart):**
  1. Open `about:debugging#/runtime/this-firefox`.
  2. Click **Load Temporary Add-on…** and pick `google-photos-toolbox-firefox.xpi`.
- **Permanent install on Firefox Developer Edition, Nightly, LibreWolf, Floorp, or Waterfox:**
  1. Open `about:config`, search for `xpinstall.signatures.required`, and set it to `false`.
  2. Open `about:addons` → gear icon (`⚙`) → **Install Add-on From File…** → pick `google-photos-toolbox-firefox.xpi`.
- **Firefox for Android Nightly:**
  1. Enable Developer options: **Settings → About Firefox Nightly → tap the Firefox logo 5 times**.
  2. Back in **Settings**, tap **Install extension from file** and select `google-photos-toolbox-firefox.xpi`.
- Open or reload [photos.google.com](https://photos.google.com) once and tap **Toolbox** (or the extension icon).

---

## 3. Android Chromium Browsers with Extensions

Works on **Kiwi Browser**, **Quetta**, **Lemur**, **Mises**, and **Edge Android Canary**.

1. Download [`google-photos-toolbox-chromium-mv3.zip`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox-chromium-mv3.zip) onto your phone. **Do not unzip it** — mobile Chromium browsers install `.zip` files directly.
2. Load the `.zip` in your browser:
   - **Kiwi / Lemur / Mises:** Tap Menu (`⋮`) → **Extensions** → turn on **Developer mode** → tap **`+ (from .zip/.crx/.user.js)`** → select `google-photos-toolbox-chromium-mv3.zip`.
   - **Quetta:** Tap Menu → **Extensions** → **Load from file** → select `google-photos-toolbox-chromium-mv3.zip`.
   - **Edge Android Canary:** Open **Settings → About Microsoft Edge** → tap the version number 5 times to unlock **Developer options**, then use **Extension install by CRX/ZIP** (or install Tampermonkey from the store and load `google-photos-toolbox.user.js`).
3. Visit [photos.google.com](https://photos.google.com) and tap the floating **Toolbox** pill to open the mobile bottom sheet.

---

## 4. iPhone, iPad & Mac Safari

### Option A: Userscripts App (Free & Open Source — Recommended)

1. Install **Userscripts** (by Justin Wasack) from the App Store.
2. Enable it in Safari:
   - **iPhone / iPad:** **Settings → Apps → Safari → Extensions → Userscripts** → turn **On**, then allow access for `photos.google.com` (or **All Websites**).
   - **Mac:** **Safari → Settings → Extensions** → check **Userscripts** and allow it on `photos.google.com`.
3. Open the **Userscripts** app once to see or choose your scripts folder (e.g., *On My iPhone → Userscripts* or *iCloud Drive*).
4. Download [`google-photos-toolbox.user.js`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js) and move it into that Userscripts folder.
5. Open [photos.google.com](https://photos.google.com) in Safari and tap the floating **Toolbox** button.
   - *iPhone/iPad tip:* If iOS tries to open the native Google Photos app instead of Safari, type `photos.google.com` directly into Safari's address bar (or long-press a link → **Open in New Tab**).

### Option B: Stay App (iPhone / iPad / Mac)

1. Install **Stay** from the App Store and enable its Safari extension in Settings (allowing `photos.google.com`).
2. Open **Stay** → tap **`+`** → **Link** → paste:
   ```text
   https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/google-photos-toolbox.user.js
   ```
   Then tap **Create**.
3. Open [photos.google.com](https://photos.google.com) in Safari and tap **Toolbox**.

---

## 5. Stock Mobile Chrome & Stock Mobile Safari (1-Tap Bookmarklet)

No extensions required — just a single bookmark.

### Standard 432-Byte 1-Tap Loader (Recommended — Live CSP Nonce + Trusted Types)

1. Copy this entire single line (also available in [`bookmarklet-loader.txt`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/bookmarklet-loader.txt)):
   ```text
   javascript:(()=>{if(window.gptb)return dispatchEvent(new CustomEvent('gptb:toggle'));const u='https://muhib-karim.github.io/google-photos-toolbox/bookmarklet.js',s=document.createElement('script'),n=[...document.scripts].find(x=>x.nonce)?.nonce;if(n)s.nonce=n;try{s.src=(window.__gptbTT||(window.__gptbTT=trustedTypes.createPolicy('gptb_l',{createScriptURL:x=>x}))).createScriptURL(u)}catch{s.src=u}document.head.appendChild(s)})();
   ```
2. Bookmark any page (such as `https://photos.google.com`), then **edit** that bookmark:
   - **Name:** `Photos Toolbox`
   - **URL / Address:** clear the old URL and paste the line above.
   - *Double-check:* Make sure the URL still starts with `javascript:` — some phones strip that prefix on paste.
3. Open [photos.google.com](https://photos.google.com) while signed in.
4. Trigger your bookmarklet:
   - **Mobile Chrome (Android / iOS):** Tap the **address bar**, type `Photos Toolbox`, and tap the starred bookmark suggestion. *(Opening it from Chrome's Bookmarks menu does not run bookmarklets on the current tab.)*
   - **Mobile Safari (iOS / iPadOS):** Tap the Bookmarks button (📖) and tap **Photos Toolbox**.
5. The Toolbox bottom sheet opens immediately! Run the bookmarklet again anytime to toggle it.

### Self-Contained Inline Fallback (Strict CSP Networks)

If your browser or managed device blocks loading external scripts from `muhib-karim.github.io`, download [`bookmarklet-inline.txt`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/bookmarklet-inline.txt) and paste its full contents as the bookmark URL instead.

> *Note:* Some mobile browsers truncate very long bookmark URLs. If the inline bookmarklet gets cut off, use **Firefox for Android**, **Kiwi / Quetta**, or **Safari Userscripts** instead.

---

## Your First 60 Seconds

1. Open [photos.google.com](https://photos.google.com) and click/tap **Toolbox** (drag the floating button anywhere if it's in your way; press `Esc` on desktop to close).
2. On the **Dashboard** tab, tap **Delta Sync** to build your local IndexedDB library index once.
3. Pick a **One-Click Smart Recipe** (or switch to **Filter & Preview**) and click **Dry-Run Preview** to inspect exact item counts and reclaimable storage bytes with zero changes made.
4. On the **Actions** tab, leave **Test 1 Item (Canary)** checked for your first run so you can verify the action on a single item before running it across your full selection.

---

## Verifying Download Checksums (`SHA256SUMS.txt`)

Every release includes [`SHA256SUMS.txt`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/SHA256SUMS.txt) containing SHA-256 hashes for all 5 release artifacts. Download `SHA256SUMS.txt` into the same folder as your artifact, then run:

**Linux:**
```bash
sha256sum -c --ignore-missing SHA256SUMS.txt
```

**macOS:**
```bash
# Replace the filename with the artifact you downloaded
grep google-photos-toolbox-chromium-mv3.zip SHA256SUMS.txt | shasum -a 256 -c -
```

**Windows (PowerShell):**
```powershell
# Compare the two SHA-256 hashes (should match identically)
(Get-FileHash .\google-photos-toolbox-chromium-mv3.zip -Algorithm SHA256).Hash.ToLower()
Select-String "google-photos-toolbox-chromium-mv3.zip" .\SHA256SUMS.txt
```

You should see `OK` (Linux/macOS) or an identical 64-character hex string (PowerShell). If the hash does not match, delete the file and re-download from [GitHub Releases](https://github.com/muhib-karim/google-photos-toolbox/releases/latest).

---

Need help with an edge case? See the [Troubleshooting & FAQ](TROUBLESHOOTING.md).
