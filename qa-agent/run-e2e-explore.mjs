import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticDocsServer } from './surfaces.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(REPO_ROOT, 'docs');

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

function hasVisionByokSecret() {
  return Boolean(
    (process.env.QA_LLM_API_KEY && process.env.QA_LLM_BASE_URL) ||
    process.env.OPENAI_API_KEY ||
    process.env.OPENROUTER_API_KEY ||
    process.env.GEMINI_API_KEY,
  );
}

function runProcess(cmd, args, { cwd, env, timeoutMs = 240_000 }) {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGTERM');
    }, timeoutMs);

    proc.stdout.on('data', (d) => {
      const s = d.toString();
      stdout += s;
      process.stdout.write(s);
    });
    proc.stderr.on('data', (d) => {
      const s = d.toString();
      stderr += s;
      process.stderr.write(s);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr, timedOut });
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: `${stderr}\n${err.message}`, timedOut });
    });
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(args['out-dir'] || path.join(__dirname, 'artifacts', 'e2e-explore'));
  const e2eOutDir = path.join(outDir, 'e2e-run');
  fs.mkdirSync(e2eOutDir, { recursive: true });

  if (!hasVisionByokSecret()) {
    const skipped = {
      tool: 'e2e-inc/e2e',
      version: '0.26.1',
      surface: 'web-showcase',
      browser: 'chromium',
      targetUrl: (args['target-url'] || process.env.TARGET_URL || '').trim() || 'ephemeral-docs-server',
      exitCode: 0,
      timedOut: false,
      ended: 'skipped-missing-vision-key',
      assessment: '',
      stepsCount: 0,
      llmBlocked: false,
      credentialGap: true,
      providerLimitHit: false,
      providerLimitDetail:
        'e2e-inc/e2e autonomous explore requires a vision + tool-calling LLM repository secret (OPENAI_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY, or QA_LLM_API_KEY+QA_LLM_BASE_URL). GitHub Models (models.github.ai) was retired July 30, 2026 (HTTP 200 text/plain OK). Cloud-runner Ollama covers autonomous persona QA in the meantime.',
      findings: [],
      logTail: 'Skipped live e2e explore: no BYOK vision/tool-calling LLM secret configured.',
    };
    fs.writeFileSync(path.join(outDir, 'result.json'), `${JSON.stringify(skipped, null, 2)}\n`, 'utf8');
    console.log('[e2e-explore] skipped-missing-vision-key (GitHub Models retired July 30, 2026; no BYOK secret set)');
    return;
  }

  let staticServer = null;
  let targetUrl = (args['target-url'] || process.env.TARGET_URL || '').trim();
  if (!targetUrl) {
    const srv = await startStaticDocsServer(DOCS_DIR);
    staticServer = srv.server;
    targetUrl = srv.baseUrl;
  }

  const goal =
    'Explore Google Photos Toolbox showcase and 50k Shadow DOM drawer as a first-time user: run the live benchmark, launch the drawer, check Dashboard quota forecast, try Filter & Preview, test Actions validation when New Album Name is empty vs filled with Canary, explore Pro Tools, and visit Privacy Policy. Report any broken flows, missing feedback, or layout issues.';

  const binPath = path.join(__dirname, 'node_modules/.bin/e2e');
  const cliArgs = [
    'explore',
    goal,
    '--config', path.join(__dirname, 'e2e.config.ts'),
    '--target', 'web',
    '--max-steps', '5',
    '--timeout', '210000',
    '--reporter', 'list,json,markdown',
    '--output', e2eOutDir,
    '--video', 'on',
  ];

  const env = {
    ...process.env,
    TARGET_URL: targetUrl,
    E2E_TELEMETRY_DISABLED: '1',
    E2E_UPDATE_CHECK_DISABLED: '1',
    NO_COLOR: '1',
  };

  let procRes = { code: 1, stdout: '', stderr: '', timedOut: false };
  try {
    procRes = await runProcess(binPath, cliArgs, { cwd: __dirname, env, timeoutMs: 240_000 });
  } finally {
    if (staticServer) staticServer.close();
  }

  const combinedLog = `${procRes.stdout}\n${procRes.stderr}`;
  fs.writeFileSync(path.join(outDir, 'e2e-explore.log'), combinedLog, 'utf8');

  const reportJsonPath = path.join(e2eOutDir, 'report.json');
  let rawReport = null;
  if (fs.existsSync(reportJsonPath)) {
    try {
      rawReport = JSON.parse(fs.readFileSync(reportJsonPath, 'utf8'));
    } catch {
      rawReport = null;
    }
  }

  const exploreRun = rawReport?.run?.explore || null;
  const rawFindings = Array.isArray(exploreRun?.findings) ? exploreRun.findings : [];

  const isAuthBlocker = /401|403|unauthorized|MODEL_UNAVAILABLE/i.test(combinedLog) && rawFindings.length === 0;
  const isTokenLimitLimitation = /413|tokens_limit_reached|too large|RateLimitReached|429/i.test(combinedLog) && (!exploreRun || exploreRun.ended === 'blocked' || (exploreRun.steps?.length || 0) === 0);

  const normalized = {
    tool: 'e2e-inc/e2e',
    version: '0.26.1',
    surface: 'web-showcase',
    browser: 'chromium',
    targetUrl,
    exitCode: procRes.code,
    timedOut: procRes.timedOut,
    ended: exploreRun?.ended || (procRes.code === 0 ? 'finished' : 'errored'),
    assessment: exploreRun?.assessment || '',
    stepsCount: Array.isArray(exploreRun?.steps) ? exploreRun.steps.length : 0,
    llmBlocked: isAuthBlocker,
    credentialGap: false,
    providerLimitHit: isTokenLimitLimitation,
    providerLimitDetail: isTokenLimitLimitation
      ? 'External e2e-inc/e2e tool exceeded provider token/rate cap on current model tier.'
      : null,
    findings: rawFindings.map((f) => ({
      title: String(f.title || f.summary || 'e2e explore finding'),
      kind: String(f.kind || 'issue'),
      severity: String(f.severity || (f.kind === 'warning' ? 'low' : 'medium')),
      expected: String(f.expected || ''),
      actual: String(f.observed || f.actual || f.description || ''),
      location: String(f.location || targetUrl),
      repro_steps: Array.isArray(f.steps) ? f.steps.map(String) : [],
    })),
    logTail: combinedLog.slice(-1500),
  };

  fs.writeFileSync(path.join(outDir, 'result.json'), `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  console.log(`[e2e-explore] exit=${procRes.code} ended=${normalized.ended} steps=${normalized.stepsCount} findings=${normalized.findings.length} limitHit=${normalized.providerLimitHit}`);

  if (normalized.llmBlocked) process.exit(1);
}

main().catch((err) => {
  console.error('[e2e-explore] fatal:', err);
  process.exit(1);
});
