# Contributing to Google Photos Toolbox

Thanks for contributing! Google Photos Toolbox is a **zero-runtime-dependency** TypeScript project built for speed, safety, and ergonomics across both Desktop and Mobile browsers.

Read [`ARCHITECTURE.md`](ARCHITECTURE.md) for system internals and [`SECURITY.md`](SECURITY.md) for our privacy and Trusted Types rules before making large changes.

---

## Prerequisites

- **Node.js 22+**
- **pnpm 11+**

> **Zero runtime dependencies policy:** `package.json` `"dependencies"` must remain `{}`. All code bundled into `dist/` and `docs/` must be first-party TypeScript.

---

## Development Setup & Verification

```bash
pnpm install
pnpm verify      # Full CI gate: typecheck + lint + test + build
```

Individual commands:

| Command | Purpose |
| --- | --- |
| `pnpm typecheck` | Strict TypeScript check (`tsc --noEmit`) |
| `pnpm lint` | ESLint across `src/`, `scripts/`, `benchmarks/`, `tests/` |
| `pnpm test` | Vitest unit, integration, UI, and build artifact tests |
| `pnpm test:watch` | Vitest in interactive watch mode |
| `pnpm build` | Builds all 5 targets into `dist/` and `docs/` + `SHA256SUMS.txt` |
| `pnpm bench` | Runs reproducible head-to-head benchmarks → `benchmarks/results.json` |
| `pnpm verify` | Runs `typecheck`, `lint`, `test`, and `build` in sequence |

---

## Multi-Browser Playwright E2E Verification

Real-browser E2E tests live in [`tests/e2e/playwright.spec.mjs`](tests/e2e/playwright.spec.mjs) and exercise:
- Desktop (`1440×900`) and Mobile touch (`390×844`) layouts + Shadow DOM drawer/bottom sheet
- Live 50,000-item in-browser benchmarks and Dry-Run previews
- Inline 2-step Arm/Confirm + 1-Item Canary (verifying zero native `window.confirm` dialogs)
- Strict `require-trusted-types-for 'script'` CSP + real browser IndexedDB persistence across page reloads
- Live SPA `/lockedfolder` route unlock and Bookmarklet auto-open
- Real unpacked Chromium MV3 `--load-extension` injection (`world: "MAIN"`)

Run locally after `pnpm build` (requires Playwright and its browser binaries installed):

```bash
pnpm build
node tests/e2e/playwright.spec.mjs --browser=chromium --test-extension=true
node tests/e2e/playwright.spec.mjs --browser=firefox
node tests/e2e/playwright.spec.mjs --browser=webkit
```

Optional flags: `--screenshots-dir=<dir>` and `--report-json=<path>`.

---

## Code & Ergonomics Standards

- **Trusted Types & CSP clean:** Never overwrite `trustedTypes.defaultPolicy`, never inject HTML via `innerHTML`, and never use `eval` or `new Function`. Build DOM via `src/ui/dom-helpers.ts`.
- **Desktop + Mobile first:** Keep Shadow DOM UI responsive (`>= 768px` drawer, `< 768px` bottom sheet with `44px+` touch targets) and free of horizontal overflow.
- **Destructive action safety:** Never use native `window.confirm()` / `window.alert()`. Use inline 2-step **Arm → Confirm** flows and preserve **1-Item Canary** support.
- **Performance changes:** If you optimize filtering, hashing, RPC batching, or logging, run `pnpm bench` and include before/after numbers in your PR description.

---

## Parser Fixture Privacy Rules (Strictly Enforced)

When adding or updating RPC response fixtures under `tests/fixtures/parser/`:

- **NEVER commit real Google Photos tokens, cookies, or session fields** (`SNlM0e` / `at`, `FdrFJe` / `f.sid`, `Dbw5Ud` / `rapt`, `Cookie`, `Authorization`).
- **NEVER commit real Google account emails (`oPEP7c`), Gaia IDs, actor IDs, or personal share links.**
- **NEVER commit personal `lh3.googleusercontent.com` media URLs, real GPS coordinates, private album titles, descriptions, or personal filenames.**
- **Anonymize every fixture before staging:** keep only the structural JSON array layout needed by `src/api/parser.ts`, replace identifiers/emails/URLs/strings with synthetic placeholders, and verify with `pnpm test`.

If you accidentally commit sensitive data in a fork or branch, do not open a PR with that history — rewrite/squash the commit and rotate any exposed session immediately.

---

## Pull Request Checklist

- [ ] `pnpm verify` passes with zero errors or warnings
- [ ] New or changed behavior includes unit tests (`tests/`) and, where applicable, E2E checks
- [ ] All parser fixtures are fully anonymized (no tokens, account IDs, or personal data)
- [ ] No runtime npm dependencies added
- [ ] User-facing docs (`docs/INSTALL.md`, `docs/TROUBLESHOOTING.md`, `CHANGELOG.md`) updated if relevant

---

## License

By contributing to Google Photos Toolbox, you agree that your contributions will be licensed under the [MIT License](LICENSE).
