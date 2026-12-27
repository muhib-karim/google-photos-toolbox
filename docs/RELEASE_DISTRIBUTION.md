# Release and distribution

This runbook applies to `muhib-karim/google-photos-toolbox`.

## Prepare a stable release

- Use the normal repository release process for a `vX.Y.Z` tag. [Release](../.github/workflows/release.yml) runs `pnpm verify`, builds the userscript, Chrome ZIP, Firefox XPI and bookmarklets, and attaches them with `SHA256SUMS.txt` to the GitHub release.
- After the stable release publishes, the release job calls [Preview exact extension release assets](../.github/workflows/store-preflight.yml). It reads the release's metadata and checksums and validates the exact extension files and manifests. This is a preflight, not a Chrome or Firefox submission.
- For an existing release, manually run **Preview exact extension release assets** with its full stable tag. The workflow only needs the built-in, read-scoped GitHub token. It can't publish to stores. If a checksum, version, manifest or stable-release check fails, stop and correct the cause before any external action.

## Distribution status

| Channel | Status |
| --- | --- |
| GitHub Releases | Verified distribution for the userscript, browser packages and bookmarklets. |
| Firefox Add-ons | Not submitted. Before enabling it, validate the Firefox data categories, consent behavior and privacy wording; a same-origin transmission still needs the correct disclosure. |
| Chrome Web Store | No verified listing. Do not start paid registration or enable the uploader under the current policy. |
| Greasy Fork | Not submitted. Create and review a readable, policy-compliant userscript before submitting. |
| Orion | Test browser compatibility with the relevant source package. No separate native store submission path is verified. |

The existing vendor workflows are not invoked by this preflight. Keep optional vendors inactive until the account, package, data policy and live route are independently verified. Store any then-approved credentials only as repository-scoped GitHub Actions secrets owned by this project's publisher. Never commit a value or add it to docs or logs. Report a store receipt as queued until the storefront is verified directly.
