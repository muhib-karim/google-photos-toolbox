# Cloud End-User Agent QA (`qa-agent/`)

Autonomous multi-browser, multi-surface end-user QA harness executed exclusively in GitHub Actions via [`.github/workflows/cloud-ux-qa.yml`](../.github/workflows/cloud-ux-qa.yml).

## Pipeline Overview

1. **Build Surfaces (`build-artifacts`)**: Compiles all extension, userscript, bookmarklet, and `docs/` Showcase bundles on `ubuntu-latest` (`pnpm install --frozen-lockfile && pnpm build`), resolves target URL + persona matrix, and uploads `gptb-built-artifacts`.
2. **Baseline Browser E2E (`playwright-baseline-e2e`)**: Executes `tests/e2e/playwright.spec.mjs` across `ubuntu-latest` (`chromium` with real `--load-extension` MV3, `firefox`, `webkit`) and `macos-latest` (`webkit`).
3. **Autonomous End-User Personas (`autonomous-persona-qa`)**: Runs real browser journeys from `personas.mjs` with live DOM, UX/accessibility telemetry, console/CSP monitoring, screenshots, and WebM video recording.
4. **Exploratory Agent (`e2e-inc-explore`)**: Runs `e2e-inc/e2e` (`0.26.1`) against the Showcase when a vision + tool-calling BYOK secret is configured (otherwise records `skipped-missing-vision-key` cleanly).
5. **Rust/WASM Parity (`rust-wasm-parity`)**: Compiles `rust/gptb-wasm` with `wasm-pack` and runs `GPTB_GLOBAL_WASM=1 pnpm test && pnpm bench:rust`.
6. **Cross-Surface Judge & Release Gate (`judge-and-report`)**: Aggregates all job artifacts, triages real product bugs vs noise/environment limitations, publishes `final-report/triaged-report.{md,json}`, updates the sticky PR comment (`<!-- gptb-cloud-ux-qa -->`), and exits non-zero if any blocking issue or telemetry failure exists.

## LLM Backends & Zero-Secret Default

`llm-client.mjs` (and `e2e.config.ts` for BYOK providers) resolves LLM credentials in the following order:

| Priority | Env Vars / Secrets | Default Models | Mode |
| :-: | :--- | :--- | :--- |
| 1 | `QA_LLM_API_KEY` + `QA_LLM_BASE_URL` | `QA_LLM_MODEL` or `gpt-4.1-mini` | Vision + JSON (`QA_LLM_VISION=false` to disable images) |
| 2 | `OPENAI_API_KEY` (optional `QA_LLM_BASE_URL`) | `QA_LLM_MODEL`, `gpt-4.1-mini`, `gpt-4o-mini` | Vision + JSON |
| 3 | `OPENROUTER_API_KEY` (optional `QA_LLM_BASE_URL`) | `QA_LLM_MODEL`, `openai/gpt-4.1-mini`, `openai/gpt-4o-mini` | Vision + JSON |
| 4 | `GEMINI_API_KEY` (optional `QA_LLM_BASE_URL`) | `QA_LLM_MODEL`, `gemini-2.5-flash`, `gemini-2.0-flash` | Vision + JSON |
| 5 | `OLLAMA_BASE_URL` (+ `OLLAMA_MODEL`) | `QA_LLM_MODEL` or `OLLAMA_MODEL` (`qwen2.5:3b` Linux, `qwen2.5:1.5b` macOS) | Zero-secret text + DOM + UX telemetry (`supportsVision: false`) |

> **Note:** GitHub Models (`models.github.ai`) was retired on July 30, 2026 (`HTTP 200 text/plain OK`). When no BYOK repository secret is configured, `.github/workflows/cloud-ux-qa.yml` automatically provisions an ephemeral Cloud-Runner Ollama instance (cached at `~/.ollama/models`) so PR and `main` QA runs work with **zero secrets**.

## Scripts (`qa-agent/package.json`)

- `npm --prefix qa-agent run persona -- --persona=<id> --out-dir=qa-agent/artifacts/<id> [--target-url=<url>]` — runs `agent-runner.mjs` for one persona.
- `npm --prefix qa-agent run explore -- --out-dir=qa-agent/artifacts/e2e-explore [--target-url=<url>]` — runs `run-e2e-explore.mjs` (`e2e-inc/e2e`).
- `npm --prefix qa-agent run judge -- --artifacts-dir=collected-artifacts --out-dir=final-report` — runs `judge.mjs` cross-surface triage and exit-code gate.

## Persona Scopes (`personas.mjs`)

- **`scope: 'pr'` (5 core personas — `pull_request`, `push`, `deployment_status`, default `workflow_dispatch`)**:
  - `desktop-first-time-chromium` (`ubuntu-latest`, Chromium, `1440x900`, Showcase + Shadow DOM)
  - `mobile-safari-commuter-webkit` (`macos-latest`, WebKit, `390x844` touch, slow network, Showcase + Mobile Bottom Sheet)
  - `a11y-rtl-largetext-firefox` (`ubuntu-latest`, Firefox, `1280x800`, `ar-SA`, `dir="rtl"`, `32px` 200% root font, `prefers-reduced-motion: reduce`, keyboard-only)
  - `power-user-mv3-extension` (`ubuntu-latest`, Chromium, `1366x768`, real `--load-extension` MV3 popup + `photos.google.com` dual CSP + Pro Tools + Date Restorer)
  - `userscript-bookmarklet-harsh-net` (`ubuntu-latest`, Chromium, `1280x800`, empty library, offline IDB fallback, `/lockedfolder` SPA, HTTP 500 recovery, 1-Tap Bookmarklet loader)
- **`scope: 'full'` (all 12 personas — `schedule` and `workflow_dispatch` with `matrix_scope=full`)**:
  - Adds `desktop-de-locale-firefox`, `desktop-ja-locale-chromium`, `mobile-se-largetext-webkit`, `mobile-android-chromium`, `tablet-ipad-webkit`, `windows-chromium-desktop`, and `firefox-extension-popup`.

## Telemetry, Scope Guards & Triage Rules

- **`observer.mjs`**: Audits **all** visible interactive controls (including links) for mobile `<40px` touch targets and missing accessible labels, measures document/drawer horizontal overflow, clipped text, 200% root font scaling inside Shadow DOM, RTL inheritance, `prefers-reduced-motion` transition durations, and Shadow-DOM-crossing alpha-composited WCAG contrast, while keeping off-origin external links, disabled buttons, and already-selected tabs out of the clickable `data-qa-ref` action list.
- **`agent-runner.mjs`**: Enforces `isInScopeUrl` across clicks, navigations, and popup tabs (closing off-origin tabs and gating telemetry accumulation to in-scope product URLs), waits for async Shadow DOM tasks via `waitForDrawerIdle`, recovers stale `data-qa-ref` attributes after re-renders, and enforces `minStepsBeforeFinish`.
- **`judge.mjs`**: Treats all UX telemetry regressions, unexpected runtime/console/CSP errors, `give_up_confused` agent failures, baseline Playwright failures, Rust/WASM parity failures, LLM credential blockers, and harness errors as strictly blocking (`gatePassed: false`), while separating off-origin noise and clean local-Ollama step-budget explorations.

## Artifact Layout

```text
persona-<id>/
  result.json           # Journey summary, telemetrySummary, rawIssues, runtimeErrors, llmStats
  telemetry.json        # Per-step UX telemetry snapshots (with inScope flag)
  actions.jsonl         # Step-by-step agent thought, action, and execution outcome
  screenshots/*.jpg     # Step 1, issue steps, finish/final screenshots
  videos/*.webm         # Full Playwright session recording
baseline-e2e-<os>-<browser>/
  playwright-e2e-*.json, raw-report.json, stdout.log, screenshots/*.png
e2e-explore-evidence/
  result.json, e2e-explore.log, e2e-run/
rust-wasm-parity/
  rust-wasm-result.json, rust-wasm.log
cloud-ux-qa-report/
  final-report/triaged-report.{json,md}
  collected-artifacts/...
```
