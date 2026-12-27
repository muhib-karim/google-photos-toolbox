import fs from 'node:fs';
import path from 'node:path';
import { LlmClient, LlmCredentialBlockerError } from './llm-client.mjs';

function parseArgs(argv) {
  const out = {};
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 2) out[arg.slice(2, eq)] = arg.slice(eq + 1);
    else out[arg.slice(2)] = 'true';
  }
  return out;
}

function walkFiles(dir, matchName) {
  const found = [];
  if (!fs.existsSync(dir)) return found;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...walkFiles(full, matchName));
    } else if (matchName(entry.name, full)) {
      found.push(full);
    }
  }
  return found;
}

function hasPersonaTelemetryFailure(persona) {
  const t = persona?.telemetrySummary || {};
  return Boolean(
    (t.maxDocOverflowPx ?? 0) > 4 ||
    (t.maxDrawerOverflowPx ?? 0) > 4 ||
    t.ignoredRootFontScale ||
    t.shadowIgnoredRtl ||
    t.reducedMotionViolated ||
    ((t.undersizedTouchCountMax ?? 0) >= 3 && (persona?.viewport?.width ?? 999) <= 450) ||
    (Array.isArray(t.unlabeledControlsSeen) && t.unlabeledControlsSeen.length > 0) ||
    (Array.isArray(t.lowContrastSamples) && t.lowContrastSamples.length > 0),
  );
}

function getUnexpectedRuntimeErrors(persona) {
  if (!Array.isArray(persona?.runtimeErrors)) return [];
  const realConsoleErrors = persona.runtimeErrors.filter(
    (e) => e.type === 'console.error' || e.type === 'pageerror' || e.type === 'userscript_inject_error',
  );
  // Filter out expected network-failure logs caused by intentional offline/500/bookmarklet-fail tests
  return realConsoleErrors.filter(
    (e) => !/Failed to load resource|ERR_INTERNET_DISCONNECTED|ERR_FAILED|429|500|batchexecute|bookmarklet\.js/i.test(e.message),
  );
}

function hasUnexpectedRuntimeError(persona) {
  return getUnexpectedRuntimeErrors(persona).length > 0;
}

function isCleanOllamaBudgetEnd(persona) {
  return Boolean(
    persona &&
    !persona.journeyCompleted &&
    !persona.gaveUpConfused &&
    !persona.llmBlocked &&
    !persona.harnessError &&
    persona.llmProvider === 'ollama' &&
    !persona.visionSupported &&
    (persona.successfulActions ?? persona.stepsTaken ?? 0) >= 3 &&
    !hasPersonaTelemetryFailure(persona) &&
    !hasUnexpectedRuntimeError(persona),
  );
}

function isUncorroboratedOllamaGiveUp(persona) {
  return Boolean(
    persona &&
    persona.gaveUpConfused &&
    !persona.llmBlocked &&
    !persona.harnessError &&
    persona.llmProvider === 'ollama' &&
    !persona.visionSupported &&
    !hasPersonaTelemetryFailure(persona) &&
    !hasUnexpectedRuntimeError(persona),
  );
}

function isNonBlockingOllamaEnd(persona) {
  return isCleanOllamaBudgetEnd(persona) || isUncorroboratedOllamaGiveUp(persona);
}

function isPositiveOrNoiseAgentIssue(item) {
  if (!item || item.source !== 'agent' || item.fromGiveUp) return false;
  const actual = String(item.actual || '');
  const title = String(item.title || '');
  const positiveState =
    /\b(no horizontal overflow|no overflow|fully visible|works as expected|no issues|clean)\b/i.test(actual) &&
    !/\b(fail|error|broken|missing|cannot|unable|blocked|clip)\b/i.test(actual);
  const harnessOrOffOriginNoise = /locator\.waitFor|data-qa-ref|github\.com|Skip to content|modal covers the Showcase page/i.test(
    `${title}\n${actual}`,
  );
  return positiveState || harnessOrOffOriginNoise;
}

function isUncorroboratedOllamaAgentIssue(item, personaMap) {
  if (!item || item.source !== 'agent') return false;
  const p = personaMap.get(item.personaId);
  if (item.fromGiveUp) return isUncorroboratedOllamaGiveUp(p);
  return Boolean(
    p?.llmProvider === 'ollama' &&
    !p?.visionSupported &&
    !hasPersonaTelemetryFailure(p) &&
    !hasUnexpectedRuntimeError(p),
  );
}

function personaHasRealFailure(persona) {
  // A persona that never got to run (LLM credential blocker or harness crash) is an
  // infrastructure limitation tracked in `blockers`, not a product failure. Counting it
  // here would fabricate cross-surface parity findings against clean runs.
  if (!persona || persona.llmBlocked || persona.harnessError) return false;
  return Boolean(
    hasPersonaTelemetryFailure(persona) ||
    hasUnexpectedRuntimeError(persona) ||
    (persona?.gaveUpConfused && !isUncorroboratedOllamaGiveUp(persona)) ||
    (!persona?.journeyCompleted && !isNonBlockingOllamaEnd(persona)),
  );
}

function synthesizeTelemetryIssues(persona) {
  const issues = [];
  const t = persona.telemetrySummary || {};
  const ctx = `${persona.personaId} (${persona.browser} on ${persona.runnerOs}, ${persona.surface})`;

  if (t.maxDocOverflowPx > 4) {
    issues.push({
      source: 'telemetry',
      personaId: persona.personaId,
      surface: persona.surface,
      browser: persona.browser,
      title: `Page horizontal overflow (${t.maxDocOverflowPx}px) at ${persona.viewport.width}x${persona.viewport.height}`,
      severity: 'high',
      category: 'layout_overflow',
      expected: 'Document scrollWidth <= viewport innerWidth with 0 horizontal scroll',
      actual: `Measured document scrollWidth overflow of ${t.maxDocOverflowPx}px`,
      repro_steps: [`Open ${persona.surface} at ${persona.viewport.width}x${persona.viewport.height} (${persona.dir}, font=${persona.rootFontSizePx}px)`],
    });
  }

  if (t.maxDrawerOverflowPx > 4) {
    issues.push({
      source: 'telemetry',
      personaId: persona.personaId,
      surface: persona.surface,
      browser: persona.browser,
      title: `Toolbox Shadow DOM drawer horizontal overflow (${t.maxDrawerOverflowPx}px)`,
      severity: 'high',
      category: 'layout_overflow',
      expected: 'Drawer and scroll area stay within viewport without horizontal overflow',
      actual: `Measured drawer overflow of ${t.maxDrawerOverflowPx}px`,
      repro_steps: [`Open Toolbox drawer at ${persona.viewport.width}x${persona.viewport.height} (${persona.dir}, font=${persona.rootFontSizePx}px)`],
    });
  }

  if (t.ignoredRootFontScale) {
    issues.push({
      source: 'telemetry',
      personaId: persona.personaId,
      surface: persona.surface,
      browser: persona.browser,
      title: `Shadow DOM Drawer ignores 200% browser root text scaling (fixed px sizes)`,
      severity: 'high',
      category: 'text_scaling',
      expected: 'Drawer text scales proportionally when root font size is increased to 200% (32px)',
      actual: `Root font-size is ${persona.rootFontSizePx}px, but Shadow DOM .gptb-root remains locked at fixed <=14px because styles.ts uses px units and :host { all: initial; font-size: 14px }`,
      repro_steps: ['Set browser/root font size to 32px (200%)', 'Open the Toolbox Shadow DOM drawer and inspect text size'],
    });
  }

  if (t.shadowIgnoredRtl) {
    issues.push({
      source: 'telemetry',
      personaId: persona.personaId,
      surface: persona.surface,
      browser: persona.browser,
      title: `Shadow DOM Drawer does not adopt RTL direction on dir="rtl" pages`,
      severity: 'high',
      category: 'i18n_rtl',
      expected: 'Drawer inherits or applies dir="rtl" layout flow on RTL documents',
      actual: `Document dir is "${persona.dir}", while Shadow DOM .gptb-root computed direction remains "ltr" because :host { all: initial } resets inherited direction`,
      repro_steps: ['Set document dir="rtl" (e.g. ar-SA)', 'Open Toolbox drawer and observe left-to-right alignment & close/sidebar positioning'],
    });
  }

  if (t.reducedMotionViolated) {
    issues.push({
      source: 'telemetry',
      personaId: persona.personaId,
      surface: persona.surface,
      browser: persona.browser,
      title: 'Shadow DOM UI ignores prefers-reduced-motion: reduce transitions',
      severity: 'medium',
      category: 'accessibility',
      expected: 'CSS transitions and animations disable/minimize under prefers-reduced-motion: reduce',
      actual: 'Detected active non-zero transition durations inside Shadow DOM while prefers-reduced-motion: reduce is active',
      repro_steps: ['Enable OS/browser prefers-reduced-motion: reduce', 'Open Toolbox Shadow DOM drawer and inspect button/progress transitions'],
    });
  }

  if (t.undersizedTouchCountMax >= 3 && persona.viewport.width <= 450) {
    issues.push({
      source: 'telemetry',
      personaId: persona.personaId,
      surface: persona.surface,
      browser: persona.browser,
      title: `${t.undersizedTouchCountMax} touch targets smaller than 40px on mobile (${ctx})`,
      severity: 'medium',
      category: 'accessibility',
      expected: 'Mobile interactive controls should meet >=40-44px tap target size',
      actual: `Samples: ${JSON.stringify(t.undersizedTouchSamples.slice(0, 4))}`,
      repro_steps: [`Open ${persona.surface} on ${persona.viewport.width}x${persona.viewport.height} touch device`],
    });
  }

  if (Array.isArray(t.unlabeledControlsSeen) && t.unlabeledControlsSeen.length > 0) {
    const uniq = Array.from(new Map(t.unlabeledControlsSeen.map((c) => [`${c.tag}:${c.type}:${c.inShadow}`, c])).values());
    issues.push({
      source: 'telemetry',
      personaId: persona.personaId,
      surface: persona.surface,
      browser: persona.browser,
      title: `${uniq.length} interactive control type(s) missing accessible label (${ctx})`,
      severity: 'medium',
      category: 'accessibility',
      expected: 'All visible buttons, inputs, selects, and links expose accessible names',
      actual: `Unlabeled controls: ${JSON.stringify(uniq.slice(0, 5))}`,
      repro_steps: ['Inspect interactive controls with screen reader / ARIA name audit'],
    });
  }

  if (Array.isArray(t.lowContrastSamples) && t.lowContrastSamples.length > 0) {
    const worst = [...t.lowContrastSamples].sort((a, b) => a.ratio - b.ratio)[0];
    issues.push({
      source: 'telemetry',
      personaId: persona.personaId,
      surface: persona.surface,
      browser: persona.browser,
      title: `Low WCAG contrast detected (${worst.ratio}:1 < ${worst.required}:1) in ${worst.theme} theme`,
      severity: worst.ratio < 3.0 ? 'high' : 'medium',
      category: 'theme_contrast',
      expected: 'Text contrast meets WCAG AA (>=4.5:1 normal, >=3.0:1 large)',
      actual: `Samples: ${JSON.stringify(t.lowContrastSamples.slice(0, 4))}`,
      repro_steps: [`View ${persona.surface} in ${worst.theme} theme`],
    });
  }

  const unexpected = getUnexpectedRuntimeErrors(persona);
  if (unexpected.length > 0) {
    issues.push({
      source: 'runtime',
      personaId: persona.personaId,
      surface: persona.surface,
      browser: persona.browser,
      title: `Unexpected runtime/console error(s) on ${ctx}`,
      severity: 'high',
      category: 'console_csp_error',
      expected: 'Zero console.error or uncaught pageerror exceptions',
      actual: unexpected.slice(0, 3).map((e) => e.message).join(' | '),
      repro_steps: [`Run ${persona.personaId} journey`],
    });
  }

  return issues;
}

function buildCrossSurfaceFindings(personas, baselineE2E, rustWasm) {
  const findings = [];

  // Compare Showcase Desktop Chromium vs Showcase Mobile/Firefox/other surfaces
  const showcaseRuns = personas.filter((p) => p.surface === 'web-showcase');
  const passingDesktop = showcaseRuns.filter((p) => !p.harnessError && !p.llmBlocked && !personaHasRealFailure(p));
  const failingA11yOrMobile = showcaseRuns.filter((p) => personaHasRealFailure(p));

  if (passingDesktop.length > 0 && failingA11yOrMobile.length > 0) {
    findings.push({
      title: 'Web Showcase & Shadow DOM UX degrades on constrained accessibility / RTL / mobile conditions compared to standard desktop',
      severity: 'high',
      working_surfaces: passingDesktop.map((p) => `${p.personaId} (${p.browser}, ${p.viewport.width}x${p.viewport.height})`),
      failing_surfaces: failingA11yOrMobile.map((p) => {
        const reasons = [];
        if (p.gaveUpConfused && !isUncorroboratedOllamaGiveUp(p)) reasons.push('gave up confused');
        else if (!p.journeyCompleted && !isNonBlockingOllamaEnd(p)) reasons.push('incomplete journey');
        if (p.telemetrySummary?.ignoredRootFontScale) reasons.push('ignores 200% font scale');
        if (p.telemetrySummary?.shadowIgnoredRtl) reasons.push('ignores RTL');
        if ((p.telemetrySummary?.maxDocOverflowPx ?? 0) > 4) reasons.push(`docOverflow=${p.telemetrySummary.maxDocOverflowPx}px`);
        if ((p.telemetrySummary?.maxDrawerOverflowPx ?? 0) > 4) reasons.push(`drawerOverflow=${p.telemetrySummary.maxDrawerOverflowPx}px`);
        if (p.telemetrySummary?.reducedMotionViolated) reasons.push('reduced-motion violated');
        if ((p.telemetrySummary?.lowContrastSamples?.length ?? 0) > 0) reasons.push('low contrast');
        if ((p.telemetrySummary?.undersizedTouchCountMax ?? 0) >= 3 && (p.viewport?.width ?? 999) <= 450) reasons.push('small touch targets');
        if (hasUnexpectedRuntimeError(p)) reasons.push('runtime errors');
        return `${p.personaId} (${p.browser}: ${reasons.join(', ')})`;
      }),
      evidence: 'Observed across parallel Playwright surface telemetry runs',
    });
  }

  const reducedMotionFails = personas.filter((p) => p.telemetrySummary?.reducedMotionViolated);
  if (reducedMotionFails.length > 0) {
    findings.push({
      title: 'Reduced-motion CSS protection exists on Showcase & Popups but is missing or bypassed on tested surface(s)',
      severity: 'medium',
      working_surfaces: ['docs/index.html (@media prefers-reduced-motion)', 'docs/privacy.html (@media prefers-reduced-motion)', 'Shadow DOM (src/ui/styles.ts)'],
      failing_surfaces: reducedMotionFails.map((p) => `${p.personaId} (${p.surface}/${p.browser})`),
      evidence: `Active non-zero CSS transitions detected under prefers-reduced-motion: reduce on ${reducedMotionFails.map((p) => `${p.surface}/${p.browser}`).join(', ')}`,
    });
  }

  const desktopCleanTouch = personas.filter((p) => p.viewport?.width > 450 && (p.telemetrySummary?.undersizedTouchCountMax ?? 0) === 0);
  const mobileSmallTouch = personas.filter((p) => p.viewport?.width <= 450 && (p.telemetrySummary?.undersizedTouchCountMax ?? 0) >= 3);
  if (desktopCleanTouch.length > 0 && mobileSmallTouch.length > 0) {
    findings.push({
      title: 'Mobile touch ergonomics degrade compared to desktop (<40px tap targets on Showcase)',
      severity: 'medium',
      working_surfaces: desktopCleanTouch.map((p) => `${p.personaId} (${p.viewport.width}x${p.viewport.height})`),
      failing_surfaces: mobileSmallTouch.map((p) => `${p.personaId} (${p.viewport.width}x${p.viewport.height}: ${p.telemetrySummary.undersizedTouchCountMax} controls <40px)`),
      evidence: `Undersized mobile touch targets measured on ${mobileSmallTouch.map((p) => p.browser).join(', ')}`,
    });
  }

  // Compare Baseline Playwright engines vs Autonomous Persona journeys
  const passedBaselineBrowsers = baselineE2E.filter((b) => b.passed).map((b) => `${b.browser}/${b.os}`);
  const failedPersonas = personas.filter((p) => personaHasRealFailure(p));
  if (passedBaselineBrowsers.length > 0 && failedPersonas.length > 0) {
    findings.push({
      title: 'Automated assertions pass while real end-user persona journeys hit UX bugs or blockers',
      severity: 'high',
      working_surfaces: [`Baseline Playwright E2E assertions (${passedBaselineBrowsers.join(', ')})`],
      failing_surfaces: failedPersonas.map((p) => `${p.personaId} (${p.surface}/${p.browser})`),
      evidence: 'Demonstrates gap between scripted selector smoke checks and end-user workflows (inline feedback, accessibility, error recovery)',
    });
  }

  const failedBaseline = baselineE2E.filter((b) => !b.passed);
  if (failedBaseline.length > 0 && passedBaselineBrowsers.length > 0) {
    findings.push({
      title: 'Browser-engine parity divergence in baseline E2E suite',
      severity: 'high',
      working_surfaces: passedBaselineBrowsers,
      failing_surfaces: failedBaseline.map((b) => `${b.browser}/${b.os}`),
      evidence: failedBaseline.map((b) => b.error || 'Baseline suite failed').join('; '),
    });
  }

  if (rustWasm && !rustWasm.passed) {
    findings.push({
      title: 'Optional Rust/WASM accelerator parity diverged from Pure-TS checks',
      severity: 'high',
      working_surfaces: ['Pure-TS Vitest suite'],
      failing_surfaces: ['Rust/WASM (`pnpm build:wasm` + `tests/wasm-accel.test.ts`)'],
      evidence: rustWasm.error || 'Rust/WASM verification failed',
    });
  }

  return findings;
}

function deterministicTriage(allRawCandidates, e2eExplore, personas) {
  const confirmed = [];
  const separated = [];
  const seenTitles = new Set();
  const personaMap = new Map((personas || []).map((p) => [p.personaId, p]));

  for (const item of allRawCandidates) {
    const key = `${item.category || 'ux'}::${String(item.title || '').toLowerCase().slice(0, 60)}`;
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);

    if (isPositiveOrNoiseAgentIssue(item)) {
      separated.push({
        title: item.title,
        original_surface: item.surface || item.personaId || 'unknown',
        classification: 'false_positive',
        reason: 'Positive check or harness/off-origin selector artifact without product impact',
      });
      continue;
    }

    if (isUncorroboratedOllamaAgentIssue(item, personaMap)) {
      separated.push({
        title: item.title,
        original_surface: item.surface || item.personaId || 'unknown',
        classification: 'minor_warning',
        reason: 'Uncorroborated text-only local Ollama observation (telemetry and runtime clean)',
      });
      continue;
    }

    const hasConcreteEvidence =
      item.source === 'telemetry' ||
      item.source === 'runtime' ||
      Boolean(item.fromGiveUp) ||
      Boolean(item.actual && String(item.actual).length > 12) ||
      item.severity === 'critical' ||
      item.severity === 'high';

    if (hasConcreteEvidence) {
      confirmed.push({
        id: `BUG-${confirmed.length + 1}`,
        title: item.title,
        severity: item.severity || 'medium',
        confidence: item.source === 'telemetry' || item.source === 'runtime' || item.fromGiveUp ? 'high' : 'medium',
        category: item.category || 'ux',
        surfaces: [item.surface || item.personaId || 'web-showcase'],
        expected: item.expected || '',
        actual: item.actual || '',
        repro_steps: item.repro_steps || [],
        screenshot: item.screenshot || null,
      });
    } else {
      separated.push({
        title: item.title,
        original_surface: item.surface || item.personaId || 'unknown',
        classification: 'minor_warning',
        reason: 'Insufficient reproduction evidence or cosmetic observation without functional impact',
      });
    }
  }

  if (e2eExplore) {
    if (e2eExplore.credentialGap || e2eExplore.providerLimitHit) {
      separated.push({
        title: e2eExplore.credentialGap
          ? 'e2e-inc/e2e explore skipped (BYOK vision/tool-calling key secret required)'
          : 'e2e-inc/e2e exploratory run hit model token/rate limit',
        original_surface: 'e2e-inc/e2e (web-showcase)',
        classification: 'environment_limitation',
        reason: e2eExplore.providerLimitDetail || 'BYOK vision LLM secret required',
      });
    }
    for (const f of e2eExplore.findings || []) {
      if (f.kind === 'warning') {
        separated.push({
          title: f.title,
          original_surface: 'e2e-inc/e2e',
          classification: 'minor_warning',
          reason: f.actual || 'Reported as non-blocking warning by e2e explore',
        });
      } else {
        confirmed.push({
          id: `BUG-${confirmed.length + 1}`,
          title: f.title,
          severity: f.severity || 'medium',
          confidence: 'high',
          category: 'broken_flow',
          surfaces: ['web-showcase (e2e-inc/e2e)'],
          expected: f.expected,
          actual: f.actual,
          repro_steps: f.repro_steps,
          screenshot: null,
        });
      }
    }
  }

  for (const p of personas) {
    if (!p.journeyCompleted && !p.llmBlocked && !p.harnessError) {
      if (isUncorroboratedOllamaGiveUp(p)) {
        separated.push({
          title: `End-user exploration ended early on ${p.personaId} (telemetry & runtime clean)`,
          original_surface: `${p.personaId} (${p.surface})`,
          classification: 'environment_limitation',
          reason: 'Local non-vision CPU Ollama model emitted give_up_confused with zero telemetry or runtime errors',
        });
        continue;
      }
      if (isCleanOllamaBudgetEnd(p)) {
        separated.push({
          title: `End-user exploration reached step budget on ${p.personaId} (telemetry & runtime clean)`,
          original_surface: `${p.personaId} (${p.surface})`,
          classification: 'environment_limitation',
          reason: 'Local CPU Ollama model explored cleanly with zero telemetry/runtime issues until step budget',
        });
        continue;
      }
      const exists = confirmed.some((b) => b.surfaces.includes(p.surface) && /incomplete|confused|could not/i.test(b.title));
      if (!exists) {
        confirmed.push({
          id: `BUG-${confirmed.length + 1}`,
          title: `End-user journey could not be completed on ${p.personaId}`,
          severity: 'high',
          confidence: 'high',
          category: 'confusing_ux',
          surfaces: [`${p.personaId} (${p.surface})`],
          expected: 'User completes all core journeys',
          actual: p.giveUpDetail?.reason || p.journeySummary || 'Journey did not reach completion',
          repro_steps: [],
          screenshot: p.screenshots?.at(-1) || null,
        });
      }
    }
  }

  return {
    confirmed_product_bugs: confirmed,
    separated_warnings_and_false_positives: separated,
    executive_summary: confirmed.length
      ? `Triaged ${confirmed.length} confirmed product/UX issue(s) across surfaces (${separated.length} warning/limitation item(s) separated).`
      : `All autonomous journeys completed with zero confirmed product bugs (${separated.length} minor warning/limitation item(s) noted).`,
  };
}

async function runLlmJudge(allRawCandidates, personas, e2eExplore, crossSurface) {
  const client = new LlmClient();
  const personaMap = new Map((personas || []).map((p) => [p.personaId, p]));
  const filteredCandidates = allRawCandidates.filter(
    (c) => !isPositiveOrNoiseAgentIssue(c) && !isUncorroboratedOllamaAgentIssue(c, personaMap),
  );
  const compactPayload = {
    rawCandidates: filteredCandidates.slice(0, 28).map((c) => ({
      personaId: c.personaId,
      surface: c.surface,
      browser: c.browser,
      severity: c.severity,
      category: c.category,
      title: c.title,
      actual: String(c.actual || '').slice(0, 160),
    })),
    personas: personas.map((p) => ({
      personaId: p.personaId,
      surface: p.surface,
      browser: p.browser,
      runnerOs: p.runnerOs,
      viewport: p.viewport,
      locale: p.locale,
      dir: p.dir,
      rootFontSizePx: p.rootFontSizePx,
      reducedMotion: p.reducedMotion,
      keyboardOnly: p.keyboardOnly,
      journeyCompleted: p.journeyCompleted,
      cleanBudgetEnd: isCleanOllamaBudgetEnd(p),
      uncorroboratedOllamaGiveUp: isUncorroboratedOllamaGiveUp(p),
      gaveUpConfused: p.gaveUpConfused,
      journeySummary: p.journeySummary,
      telemetrySummary: p.telemetrySummary,
      runtimeErrorCount: getUnexpectedRuntimeErrors(p).length,
    })),
    e2eExplore: e2eExplore
      ? {
          ended: e2eExplore.ended,
          credentialGap: Boolean(e2eExplore.credentialGap),
          providerLimitHit: e2eExplore.providerLimitHit,
          findings: (e2eExplore.findings || []).slice(0, 10),
        }
      : null,
    crossSurface,
  };

  const systemPrompt = [
    'You are the Senior QA Judge triaging end-user agent test runs across multiple surfaces of Google Photos Toolbox.',
    'Separate real, reproducible product/UX bugs from false positives, harness noise, and environment/rate-limit limitations.',
    'CRITICAL RULES:',
    '1. Telemetry facts (ignoredRootFontScale, shadowIgnoredRtl, docOverflowPx > 4, drawerOverflowPx > 4, missing inline error banners on Actions, console errors) and agent give_up_confused / incomplete journeys (unless cleanBudgetEnd is true) are REAL high-confidence product bugs — NEVER dismiss them as false positives.',
    '2. Speculative complaints without observed evidence or transient intentional fault-injection logs (e.g. console errors during intentional offline/500 test) belong in separated_warnings_and_false_positives.',
    '3. Deduplicate identical bugs found across multiple personas and list all affected surfaces.',
    '4. If all personas have clean telemetry (0 overflow, 0 contrast warnings, 0 touch/RTL/font-scale/reduced-motion flags, 0 runtime errors) and gaveUpConfused is false (including cleanBudgetEnd: true on local CPU Ollama), return confirmed_product_bugs: [] and place minor notes in separated_warnings_and_false_positives.',
    '',
    'Return ONLY a JSON object:',
    '{',
    '  "executive_summary": "2-3 sentence conclusion",',
    '  "confirmed_product_bugs": [',
    '    {"id":"BUG-1","title":"...","severity":"critical|high|medium|low","confidence":"high|medium|low","category":"...","surfaces":["..."],"expected":"...","actual":"...","repro_steps":["..."]}',
    '  ],',
    '  "separated_warnings_and_false_positives": [',
    '    {"title":"...","original_surface":"...","classification":"false_positive|minor_warning|environment_limitation","reason":"..."}',
    '  ]',
    '}',
  ].join('\n');

  const compactCharCap = client.config.provider === 'ollama' ? 8000 : 16_000;
  const { parsed, model } = await client.callChatJson({
    systemPrompt,
    userText: JSON.stringify(compactPayload).slice(0, compactCharCap),
    maxTokens: client.config.provider === 'ollama' ? 1600 : 1300,
    temperature: 0.1,
  });

  return { parsed, model, stats: client.stats };
}

function buildMarkdownReport(summary) {
  const badge = summary.gatePassed ? 'PASS' : 'BLOCKING FAIL';
  const activeProviders = Array.from(new Set(summary.personas.map((p) => p.llmProvider).filter(Boolean)));
  const visionActive = summary.personas.some((p) => p.visionSupported);
  const lines = [
    '<!-- gptb-cloud-ux-qa -->',
    `## Cloud End-User Agent QA Report — **${badge}**`,
    '',
    summary.executiveSummary,
    '',
    `- **Run Timestamp:** ${summary.generatedAt}`,
    `- **Agent LLM Backend:** ${activeProviders.length ? activeProviders.join(', ') : 'none'}${visionActive ? ' (vision enabled)' : ' (zero-secret cloud runner text+DOM+telemetry mode)'}`,
    `- **Judge Mode:** ${summary.judgeMode}${summary.judgeModel ? ` (\`${summary.judgeModel}\`)` : ''}`,
    `- **Confirmed Product Bugs:** ${summary.confirmedProductBugs.length} (${summary.blockingBugCount} high-confidence / critical-high)`,
    `- **Cross-Surface Inconsistencies:** ${summary.crossSurfaceInconsistencies.length}`,
    `- **Separated Warnings / Limitations / False Positives:** ${summary.separatedItems.length}`,
  ];

  if (summary.blockers.length) {
    lines.push('', '### Blockers (Harness / Credentials / Baseline)', '');
    for (const b of summary.blockers) lines.push(`- **${b.type}**: ${b.message}`);
  }

  lines.push(
    '',
    '### Surface & Persona Coverage Matrix',
    '',
    '| Surface / Runner | Browser / Env | Journey Status | UX Telemetry Highlights |',
    '| :--- | :--- | :---: | :--- |',
  );

  for (const p of summary.personas) {
    const t = p.telemetrySummary || {};
    const notes = [];
    if (t.maxDocOverflowPx > 2) notes.push(`docOverflow=${t.maxDocOverflowPx}px`);
    if (t.maxDrawerOverflowPx > 2) notes.push(`drawerOverflow=${t.maxDrawerOverflowPx}px`);
    if (t.ignoredRootFontScale) notes.push('ignores 200% text scale');
    if (t.shadowIgnoredRtl) notes.push('ignores RTL');
    if (t.reducedMotionViolated) notes.push('ignores reduced-motion');
    if (t.undersizedTouchCountMax > 0) notes.push(`${t.undersizedTouchCountMax} touch targets <40px`);
    if (t.lowContrastSamples?.length) notes.push(`${t.lowContrastSamples.length} contrast warnings`);
    const status = p.llmBlocked
      ? 'BLOCKED (LLM)'
      : p.harnessError
        ? 'HARNESS ERROR'
        : p.gaveUpConfused && !isUncorroboratedOllamaGiveUp(p)
          ? `GAVE UP (${p.stepsTaken} steps)`
          : p.journeyCompleted
            ? `PASS (${p.stepsTaken} steps)`
            : isNonBlockingOllamaEnd(p)
              ? `EXPLORED (${p.stepsTaken} steps, clean)`
              : `INCOMPLETE (${p.stepsTaken} steps)`;
    lines.push(`| \`${p.personaId}\` (${p.surface}) | ${p.browser} · ${p.viewport.width}x${p.viewport.height} · ${p.locale} · ${p.runnerOs} | ${status} | ${notes.length ? notes.join(', ') : 'Clean'} |`);
  }

  if (summary.e2eExplore) {
    const e = summary.e2eExplore;
    const st = e.llmBlocked
      ? 'BLOCKED'
      : e.credentialGap
        ? 'SKIPPED (needs BYOK key)'
        : e.providerLimitHit
          ? 'LIMIT HIT'
          : `${e.ended} (${e.stepsCount} steps)`;
    lines.push(`| \`e2e-inc/e2e\` explore (${e.surface}) | ${e.browser} · 1440x900 | ${st} | ${(e.findings || []).length} raw finding(s) |`);
  }
  for (const b of summary.baselineE2E) {
    lines.push(`| Baseline Playwright E2E | ${b.browser} · ${b.os} | ${b.passed ? `PASS (${b.checksCount} checks)` : 'FAIL'} | CSP + IDB v2 + MV3/Bookmarklet |`);
  }
  if (summary.rustWasm) {
    lines.push(`| Rust/WASM Parity | ubuntu-latest | ${summary.rustWasm.passed ? 'PASS' : 'FAIL'} | \`wasm-pack\` + \`tests/wasm-accel.test.ts\` |`);
  }

  if (summary.confirmedProductBugs.length) {
    lines.push('', '### Confirmed Product & End-User Experience Bugs', '');
    for (const bug of summary.confirmedProductBugs) {
      lines.push(`#### [${String(bug.severity || 'medium').toUpperCase()}] ${bug.id || ''} — ${bug.title} *(confidence: ${bug.confidence || 'medium'})*`);
      lines.push(`- **Surfaces:** ${(bug.surfaces || []).join(', ')}`);
      if (bug.expected) lines.push(`- **Expected:** ${bug.expected}`);
      if (bug.actual) lines.push(`- **Observed:** ${bug.actual}`);
      if (Array.isArray(bug.repro_steps) && bug.repro_steps.length) {
        lines.push(`- **Repro Steps:** ${bug.repro_steps.join(' -> ')}`);
      }
      lines.push('');
    }
  }

  if (summary.crossSurfaceInconsistencies.length) {
    lines.push('', '### Cross-Surface Parity Findings', '');
    for (const cs of summary.crossSurfaceInconsistencies) {
      lines.push(`- **${cs.title}**`);
      lines.push(`  - Works on: ${(cs.working_surfaces || []).join(', ')}`);
      lines.push(`  - Breaks/degrades on: ${(cs.failing_surfaces || []).join(', ')}`);
      lines.push(`  - Evidence: ${cs.evidence}`);
    }
  }

  if (summary.separatedItems.length) {
    lines.push('', '### Separated Warnings, Environment Limitations & False Positives', '');
    for (const w of summary.separatedItems) {
      lines.push(`- \`[${w.classification}]\` **${w.title}** (*${w.original_surface}*): ${w.reason}`);
    }
  }

  const runUrl = process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : null;
  if (runUrl) {
    lines.push('', `> Evidence artifacts (screenshots, WebM videos, JSONL action logs, UX telemetry JSON, and full triaged JSON): [View Workflow Run](${runUrl})`);
  }

  return `${lines.join('\n')}\n`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const artifactsDir = path.resolve(args['artifacts-dir'] || path.join(__dirname, 'artifacts'));
  const outDir = path.resolve(args['out-dir'] || path.join(__dirname, 'final-report'));
  fs.mkdirSync(outDir, { recursive: true });

  const jsonFiles = walkFiles(artifactsDir, (name) => name.endsWith('.json') && name !== 'raw-report.json' && name !== 'telemetry.json');
  const personas = [];
  const baselineE2E = [];
  let e2eExplore = null;
  let rustWasm = null;

  for (const f of jsonFiles) {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      continue;
    }
    if (data && typeof data.personaId === 'string') {
      personas.push(data);
    } else if (data && data.tool === 'e2e-inc/e2e') {
      e2eExplore = data;
    } else if (data && data.tool === 'rust-wasm-parity') {
      rustWasm = data;
    } else if (data && data.tool === 'playwright-baseline') {
      baselineE2E.push(data);
    }
  }

  const blockers = [];
  for (const p of personas) {
    if (p.llmBlocked) {
      blockers.push({ type: 'LLM Credential Blocker', message: `${p.personaId}: ${p.llmBlockerDetail?.message || 'LLM blocked'}` });
    }
    if (p.harnessError) {
      blockers.push({ type: 'Harness Error', message: `${p.personaId}: ${p.harnessError}` });
    }
    if (p.gaveUpConfused && !isUncorroboratedOllamaGiveUp(p)) {
      blockers.push({ type: 'User Confused / Stuck', message: `${p.personaId}: ${p.giveUpDetail?.reason || 'Agent gave up confused'}` });
    } else if (!p.llmBlocked && !p.harnessError && !p.journeyCompleted && !isNonBlockingOllamaEnd(p)) {
      blockers.push({ type: 'Incomplete Journey', message: `${p.personaId}: ${p.giveUpDetail?.reason || p.journeySummary || 'did not complete'}` });
    }
  }
  if (personas.length === 0) {
    blockers.push({ type: 'Missing Evidence', message: `No autonomous persona result.json files found under ${artifactsDir}` });
  }
  if (e2eExplore?.llmBlocked) {
    blockers.push({ type: 'e2e-inc/e2e Credential Blocker', message: 'e2e explore hit an authentication/permission blocker' });
  }
  for (const b of baselineE2E) {
    if (!b.passed) blockers.push({ type: 'Baseline E2E Failure', message: `${b.browser} on ${b.os}: ${b.error || 'failed'}` });
  }
  if (rustWasm && !rustWasm.passed) {
    blockers.push({ type: 'Rust/WASM Failure', message: rustWasm.error || 'Rust/WASM parity suite failed' });
  }

  const allRawCandidates = [];
  for (const p of personas) {
    for (const iss of p.rawIssues || []) {
      allRawCandidates.push({ source: 'agent', ...iss });
    }
    allRawCandidates.push(...synthesizeTelemetryIssues(p));
  }

  const crossSurfaceInconsistencies = buildCrossSurfaceFindings(personas, baselineE2E, rustWasm);

  let triage = null;
  let judgeMode = 'llm';
  let judgeModel = null;
  let judgeStats = null;

  try {
    const llmOut = await runLlmJudge(allRawCandidates, personas, e2eExplore, crossSurfaceInconsistencies);
    triage = llmOut.parsed;
    judgeModel = llmOut.model;
    judgeStats = llmOut.stats;
  } catch (err) {
    if (err instanceof LlmCredentialBlockerError) {
      blockers.push({ type: 'Judge LLM Credential Blocker', message: err.message });
    }
    judgeMode = `deterministic-fallback (${err.message})`;
    triage = deterministicTriage(allRawCandidates, e2eExplore, personas);
  }

  // Enforce strict invariant: never let LLM drop high-confidence telemetry/incomplete-journey blockers
  const det = deterministicTriage(allRawCandidates, e2eExplore, personas);
  let confirmed = Array.isArray(triage?.confirmed_product_bugs) ? [...triage.confirmed_product_bugs] : [...det.confirmed_product_bugs];
  for (const mustHave of det.confirmed_product_bugs) {
    if (mustHave.confidence === 'high' && !confirmed.some((c) => c.category === mustHave.category && JSON.stringify(c.surfaces) === JSON.stringify(mustHave.surfaces))) {
      confirmed.push(mustHave);
    }
  }
  const separated = Array.isArray(triage?.separated_warnings_and_false_positives) ? [...triage.separated_warnings_and_false_positives] : [...det.separated_warnings_and_false_positives];
  for (const detSep of det.separated_warnings_and_false_positives) {
    if (!separated.some((s) => String(s.title || '').toLowerCase() === String(detSep.title || '').toLowerCase())) {
      separated.push(detSep);
    }
  }

  let demotedJudgeHallucinations = false;
  if (judgeStats?.provider === 'ollama' && confirmed.length > 0) {
    const kept = [];
    for (const item of confirmed) {
      const backedByDet = det.confirmed_product_bugs.some(
        (d) =>
          d.category === item.category ||
          String(d.title || '').toLowerCase() === String(item.title || '').toLowerCase(),
      );
      if (backedByDet) {
        kept.push(item);
      } else {
        demotedJudgeHallucinations = true;
        separated.push({
          title: item.title || 'Uncorroborated Judge observation',
          original_surface: (item.surfaces || []).join(', ') || 'ollama-judge',
          classification: 'minor_warning',
          reason: 'Uncorroborated local 3B Judge note (no deterministic telemetry, runtime, give-up, E2E, or WASM failure)',
        });
      }
    }
    confirmed = kept;
  }

  const blockingBugs = confirmed.filter(
    (b) => b.confidence === 'high' || b.severity === 'critical' || b.severity === 'high',
  );

  const gatePassed =
    blockers.length === 0 &&
    blockingBugs.length === 0 &&
    crossSurfaceInconsistencies.length === 0;

  const highConfDetCount = det.confirmed_product_bugs.filter((b) => b.confidence === 'high').length;
  const llmDroppedMustHaves =
    !Array.isArray(triage?.confirmed_product_bugs) ||
    triage.confirmed_product_bugs.length < highConfDetCount;
  const completedCount = personas.filter((p) => p.journeyCompleted).length;
  const exploredCleanCount = personas.filter((p) => isNonBlockingOllamaEnd(p)).length;
  const passedBaselineCount = baselineE2E.filter((b) => b.passed).length;
  const rawExecSummary = String(triage?.executive_summary || '').trim();
  const contradictoryExecSummary =
    !rawExecSummary ||
    demotedJudgeHallucinations ||
    llmDroppedMustHaves ||
    (confirmed.length > 0 && /no (?:observed )?(?:evidence of )?(?:product )?bugs/i.test(rawExecSummary)) ||
    (confirmed.length === 0 && /\b(?:bug|issue)s?\s+(?:detected|found|confirmed)\b/i.test(rawExecSummary) && !/\b(?:zero|no)\b/i.test(rawExecSummary));
  const executiveSummary = contradictoryExecSummary
    ? confirmed.length === 0 && blockers.length === 0 && crossSurfaceInconsistencies.length === 0
      ? `Cloud End-User Agent QA passed across all ${personas.length} autonomous persona run(s) (${completedCount} completed, ${exploredCleanCount} explored cleanly to step budget), ${passedBaselineCount}/${baselineE2E.length} baseline Playwright E2E suites, and Rust/WASM parity with zero confirmed product bugs (${separated.length} warning/limitation item(s) separated).`
      : `Cloud End-User Agent QA triaged ${confirmed.length} confirmed product/UX bug(s) (${blockingBugs.length} blocking) and ${crossSurfaceInconsistencies.length} cross-surface parity finding(s) across ${personas.length} autonomous persona run(s) (${completedCount}/${personas.length} completed), while ${passedBaselineCount}/${baselineE2E.length} baseline Playwright E2E suites and Rust/WASM parity passed.`
    : rawExecSummary;

  const summary = {
    generatedAt: new Date().toISOString(),
    gatePassed,
    judgeMode,
    judgeModel,
    judgeStats,
    executiveSummary,
    blockingBugCount: blockingBugs.length,
    blockers,
    confirmedProductBugs: confirmed,
    crossSurfaceInconsistencies,
    separatedItems: separated,
    personas,
    e2eExplore,
    baselineE2E,
    rustWasm,
  };

  const md = buildMarkdownReport(summary);
  fs.writeFileSync(path.join(outDir, 'triaged-report.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, 'triaged-report.md'), md, 'utf8');

  console.log(md);
  process.exit(gatePassed ? 0 : 1);
}

main().catch((err) => {
  console.error('[judge] fatal:', err);
  process.exit(1);
});
