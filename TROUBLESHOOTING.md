# Troubleshooting & FAQ

Quick fixes for real Google Photos scenarios across Desktop and Mobile browsers.

---

## 1. "`WIZ_global_data` is not available yet" / Toolbox won't connect

**Why it happens:** Toolbox reads your live Google Photos session tokens from `window.WIZ_global_data` (`SNlM0e`, `FdrFJe`, `cfb2h`, `eptZe`, `oPEP7c`) directly in the page. On boot it waits up to 12 seconds for Google Photos to finish hydrating.

**Fixes:**
- Make sure you are **signed in** at `https://photos.google.com` and your photo grid has finished loading (not stuck on a Google login or promo page).
- **Reload the tab once.** If you just installed the Firefox or Chromium extension while Google Photos was already open, the content script needs one refresh to attach.
- **Multi-account URLs (`/u/1/`, `/u/2/`):** If you switched Google accounts inside the tab, reload once so Google Photos refreshes `WIZ_global_data` for the active account.
- **Userscript managers (Tampermonkey / Violentmonkey):** Make sure `@match *://photos.google.com/*` is enabled and **Allow User Scripts** / **Developer mode** is enabled in Chrome/Edge extension settings.

---

## 2. Locked Folder is disabled or fails with an auth / `rapt` error

**Why it happens:** Google Photos only grants the re-authentication token (`Dbw5Ud` / `rapt`) after you explicitly unlock your Locked Folder. Without `rapt`, Google rejects Locked Folder RPCs.

**Fixes:**
1. Navigate directly to **`https://photos.google.com/lockedfolder`** and unlock it with your Google password or passkey.
2. Open Toolbox — it watches live SPA navigation (`pushState` / `popstate`) and automatically unlocks the **Locked Folder** source button once `/lockedfolder` is detected.
3. If your `rapt` token expires after sitting idle, reload `https://photos.google.com/lockedfolder`, re-unlock, and retry.
4. **Good to know:** Running a mutating action (like *Add to Album* or *Trash*) on Locked Folder items automatically runs a preparatory **Move out of Locked Folder (`unLock`)** step first in batches of 100 (`lockedFolderOpSize`), while read-only exports (`Export CSV` / `Export JSON`) leave items locked.

---

## 3. Mobile screen sleeps or app switches mid-job (Wake Lock & Checkpoint Resume)

**How Toolbox protects long mobile runs:**
- **Screen Wake Lock:** Enabled by default (**Logs & Settings → Keep Screen Awake during long jobs**). Uses the browser's `navigator.wakeLock` API to keep your screen awake during syncs, bulk actions, and Date Restorer runs.
- **Automatic IndexedDB Checkpoints:** Every bulk action and Date Restorer run saves completed/failed item keys into IndexedDB (`gptb_index_v1` → `checkpoints`) after every chunk.

**If your phone locks or Android/iOS suspends the tab:**
- Note that mobile browsers automatically release Wake Lock the moment you switch apps or press the power button.
- Reopen `https://photos.google.com` and open Toolbox:
  - **Date Restorer:** Load the same JSON fix file and run again — Toolbox automatically resumes from the saved cursor (`date-restore-v1`) and skips already-restored items. Click **Reset Checkpoint** only when you intentionally want to start over from item 0.
  - **Library Sync:** Tap **Delta Sync** on the Dashboard to finish syncing without re-fetching already indexed items.
  - **Bulk Actions:** Re-run your preview/action — items already moved/trashed/updated in Google Photos won't be processed twice.
- **Tips for 50k+ mobile libraries:** Keep the tab in the foreground, plug into power, and consider **Firefox for Android** or **Kiwi/Quetta** (or Desktop) if iOS Safari aggressively reclaims background tabs.

---

## 4. HTTP 429 Rate Limits or Slow Throughput (AIMD Pacing)

**Why it happens:** Google Photos enforces per-account server rate limits on `batchexecute` requests. Toolbox runs an **AIMD (Additive-Increase / Multiplicative-Decrease)** controller automatically:
- Starts conservatively at **4** concurrent requests (ramping up by `+1` after 6 consecutive fast responses under 4 s, up to 12).
- On any **HTTP 429**, immediately **halves concurrency** and backs off exponentially with random jitter (1.5 s base, up to 30 s cap).
- Retries transient transport/429 errors cleanly without bisecting batches; only non-retryable per-item API rejections trigger recursive bisection (with an automatic circuit breaker after 50 consecutive rejections without a success).

**If you still hit persistent 429s:**
1. Pause for **5–15 minutes** so Google's per-account quota window recovers.
2. Open **Logs & Settings → Engine Settings** and lower throughput temporarily:
   - **Multiplex Batch Size:** `20` → `8` (or `10`)
   - **Parallel Time Slices:** `4` → `1` (or `2`)
   - **Operation Chunk Size:** `250` → `50` (or `100`)
3. Click **Save Settings** (you can click **Reset Defaults** anytime).

---

## 5. Bookmarklet does nothing on `photos.google.com` (Strict CSP / Trusted Types)

**Why it happens:** Google Photos enforces strict `require-trusted-types-for 'script'` and `Content-Security-Policy` headers. Toolbox never overwrites `trustedTypes.defaultPolicy` — its 432-byte CSP-nonce loader copies the page's active script nonce and caches a dedicated `gptb_l` policy. However, some browsers or enterprise profiles block loading external `<script>` tags from `muhib-karim.github.io`.

**Fixes (check in order):**
1. **Check the `javascript:` prefix:** Edit your bookmark URL and confirm it still starts with `javascript:` (iOS/Android clipboards and editors often strip it).
2. **Launch from the address bar on Mobile Chrome:** Tap the URL bar while on `photos.google.com`, type the bookmark name (e.g. `Photos Toolbox`), and tap the starred suggestion. Launching from Chrome's Bookmarks menu will not execute bookmarklets on the current page.
3. **Use the self-contained inline fallback:** Copy [`bookmarklet-inline.txt`](https://github.com/muhib-karim/google-photos-toolbox/releases/latest/download/bookmarklet-inline.txt) into the bookmark URL instead — it makes zero external script requests.
4. **If your mobile browser truncates long bookmark URLs:** Switch to **Firefox for Android**, **Kiwi / Quetta**, or **iOS Safari + Userscripts** ([Install Guide](INSTALL.md)), which bypass page `script-src` bookmarklet limits completely.

---

## 6. Clearing the Local IndexedDB Cache (`gptb_index_v1`)

Toolbox caches your media index, albums, perceptual dHashes, and checkpoints per Google account in your browser's `IndexedDB` database **`gptb_index_v1`** (partitioned by account email so `/u/0/` and `/u/1/` never mix).

**When to clear it:** You bulk-deleted or uploaded thousands of photos outside Toolbox (e.g., from the native phone app) and want a completely fresh scan.

- **Option A — Inside Toolbox (current account only, recommended):**
  Open **Dashboard → Local Index → Clear Index**, then tap **Full Sync**.
- **Option B — Browser DevTools Console (current account only):**
  ```js
  await window.gptb.store.clearAccount();
  ```
- **Option C — Full database wipe (all accounts on `photos.google.com`):**
  - Chrome / Edge: Open DevTools (`F12`) → **Application → Storage → IndexedDB → `gptb_index_v1`** → **Delete database**, then reload.
  - Firefox: Open DevTools (`F12`) → **Storage → IndexedDB → `photos.google.com` → `gptb_index_v1`** → right-click **Delete**, then reload.
  - Or run `indexedDB.deleteDatabase('gptb_index_v1')` in DevTools Console and refresh.

> **Why does the Dashboard badge say `Memory` instead of `IndexedDB`?**
> Your browser blocked IndexedDB (usually Private/Incognito mode or strict site-data blocking). Toolbox automatically falls back to RAM so it never crashes, but the index resets when you close the tab.

---

## 7. Date Restorer says "Account mismatch!" and refuses to run

**Why it happens:** Before sending any `DaSgWe` timestamp updates, `DateRestorerEngine` compares `"targetAccount"` in your `gptk-date-restorer` JSON file against the active Google Photos account (`WIZ_global_data.oPEP7c`). If they don't match, Toolbox aborts automatically so you can't overwrite timestamps on the wrong account.

**Fixes:**
1. Switch Google Photos to the matching Google account (check `/u/0/`, `/u/1/`, etc.), reload the tab, and re-select your JSON file — the banner will turn green (**"Account verified"**).
2. Always click **Test 1 Item (Canary)** first to confirm the **Before → After** date and timezone offset on a single photo. If the local time shifts in the wrong direction, check **Flip timezone sign** and re-test Canary.
3. If the JSON file lists an older alias for the exact same account you are signed into, verify your active account carefully, then edit `"targetAccount"` in the JSON file to match (or remove that optional key).

---

## 8. Other Common Questions

### How do I open or move the Toolbox button?
- **Move it:** Drag the floating **Toolbox** button anywhere on screen (works with both mouse and touch).
- **Open/close it:** Click the floating button, click the toolbar extension icon, choose **Toggle Google Photos Toolbox** in Tampermonkey/Violentmonkey, press `Esc` to close, or run `window.dispatchEvent(new CustomEvent('gptb:toggle'))` in DevTools.

### Does Toolbox ever delete photos permanently?
- **Trash** moves items to Google Photos' standard Trash, where Google keeps them recoverable for **60 days** unless you manually empty Trash.
- Every destructive action (**Trash**, **Lock**, **Clear GPS**) requires an inline 2-step **Arm → Confirm** click (and supports **Test 1 Item (Canary)**).

### How do I export logs for a bug report?
1. Open the **Logs & Settings** tab.
2. Click **Copy JSONL** or **Download JSONL**.
3. **Redact personal filenames, album names, and email addresses** before pasting into a [GitHub Issue](https://github.com/muhib-karim/google-photos-toolbox/issues/new/choose).
