# Security Policy

## Threat Model & Privacy Guarantee

Google Photos Toolbox is a **100% client-side** browser tool.

- **Zero backend servers**: The runtime never transmits photos, filenames, metadata, `WIZ_global_data` tokens, cookies, or telemetry to any third-party host.
- **Same-origin Google Photos RPCs only**: All network calls go directly from your signed-in browser tab to `https://photos.google.com/_/PhotosUi/data/batchexecute` using your existing browser session credentials (`credentials: 'include'`).
- **Local persistence only**: The media index, perceptual hashes, and resumable job checkpoints live strictly in your browser's origin-scoped `IndexedDB` (`gptb_index_v1`), partitioned by Google account email so multi-account switches (`/u/0/`, `/u/1/`) never mix data.
- **Zero runtime dependencies**: Every release bundle is compiled from audited first-party TypeScript source with zero `npm` runtime dependencies.

## Trusted Types & Content Security Policy Hygiene

Google Photos enforces strict Trusted Types and CSP rules. Google Photos Toolbox is engineered to respect them rather than weaken them:

- **No `trustedTypes.defaultPolicy` clobbering**: We never overwrite or hijack Google's default Trusted Types policy.
- **No `innerHTML` HTML injection**: The entire Shadow DOM UI is built via safe DOM APIs (`document.createElement`, `textContent`, `replaceChildren`) and `<style>` text nodes.
- **No `eval` / `new Function`**: Filter predicates are compiled via structured TypeScript closures, never dynamic code evaluation.
- **Isolated `MAIN`-world integration**:
  - **Chromium MV3**: Runs directly in `"world": "MAIN"` via native Manifest V3 content scripts with minimal permissions (`activeTab`, `scripting`, and `host_permissions` scoped strictly to `https://photos.google.com/*`).
  - **Firefox Desktop & Android (≥ 128)**: Runs directly in `"world": "MAIN"` via Firefox 128+ native Manifest V3 content scripts (`activeTab`, `scripting`, `host_permissions: ["https://photos.google.com/*"]`) with zero `web_accessible_resources` and zero inline `<script>` execution.

## Destructive-Action Safeguards

Bulk photo operations carry real user-data risk. Toolbox enforces multiple layers of protection:

1. **Dry-Run Preview First**: Every recipe or filter query previews matched count, reclaimed storage bytes, and item samples before executing any write RPC.
2. **1-Item Canary Mode**: Destructive or bulk actions support a **Canary (1 item)** execution toggle so you can verify exact behavior on a single item before running across thousands of items.
3. **Explicit Confirmation for Destructive Mutations**: Moving items to Trash (`toTrash`), moving to Locked Folder (`lock`), or removing geolocation (`deleteGeoData`) requires explicit user confirmation.
4. **Account Guard for Date Restoration**: `gptk-date-restorer` JSON payloads with `targetAccount` are validated against the active `WIZ_global_data` account before any `DaSgWe` timestamp mutation is sent.
5. **Resumable Checkpoints & Instant Abort**: Every batch job persists completed/failed `mediaKey` checkpoints in IndexedDB and honors `AbortSignal` immediately between batches.
6. **Non-destructive Trash Recovery**: Google Photos Trash retains trashed items for 60 days (unless manually emptied). Toolbox never invokes permanent deletion RPCs automatically without explicit Trash selection.

## Reporting a Vulnerability

If you discover a security issue (for example: XSS in the Shadow DOM renderer, account cross-contamination in IndexedDB, unsafe regex backtracking, or unintended RPC mutation):

1. **Do not** open a public issue with exploit details against live user accounts.
2. Open a private GitHub Security Advisory at:
   `https://github.com/muhib-karim/google-photos-toolbox/security/advisories/new`
3. Include reproduction steps, affected build target (`userscript`, `chromium-mv3`, `firefox-xpi`, or `bookmarklet`), and browser version.

We aim to acknowledge reports within 48 hours and publish verified patches with updated `SHA256SUMS.txt` checksums in the next release.
