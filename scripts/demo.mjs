// Triunity Trading — reproducible paper demo (Phase 12).
//
// Boots the desk in EPHEMERAL mode (no DATABASE_URL, no auth tokens, no
// jobs) on a scratch port and runs the full operator loop end-to-end:
//
//   1. health + desk status (mode / persistence)
//   2. a deterministic preset check through the full pipeline
//   3. a discovery scan
//   4. a fixture backtest replay (mixed-lifecycle, labeled synthetic)
//   5. the Phase 11 A/B/C/D strategy comparison on the same fixture
//   6. a persistence round-trip of the comparison report
//
// Everything here is paper/synthetic: preset tokens are simulated
// scenarios, the fixture is invented data, and the comparison's
// intelligence is the deterministic fixture judge. No live market data,
// no wallet, no real orders. Prints PASS lines per step and exits
// non-zero on the first failure.
//
// Usage: npm run demo   (or: node scripts/demo.mjs)

import { spawn } from 'node:child_process';

const PORT = Number(process.env.DEMO_PORT || 3199);
const BASE = `http://127.0.0.1:${PORT}`;
const T0 = 1700000000000; // fixture epoch used by the backtest fixtures
const H = 3600000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${json?.error || text.slice(0, 200)}`);
  return json;
}

function step(n, title, detail) {
  console.log(`\n[${n}] ${title}\n    ${detail}`);
}

const server = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
  cwd: new URL('..', import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT), DATABASE_URL: '', TRIUNITY_MODE: 'paper' },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });

let failed = false;
try {
  // Wait for health.
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try {
      const h = await req('GET', '/api/health');
      up = h.status === 'online';
    } catch {
      await sleep(1000);
    }
  }
  if (!up) throw new Error(`server did not come up on ${BASE}\n${serverLog.slice(-2000)}`);
  step(1, 'Boot (ephemeral, paper mode)', `health ok at ${BASE}`);

  const status = await req('GET', '/api/trading/status');
  step(
    1,
    'Desk status',
    `mode=${status.mode?.mode ?? status.mode} persistence=${status.persistence?.backend ?? 'ephemeral'} ` +
      `open positions=${status.positions.length} (all paper or live-assisted records; nothing was signed or sent anywhere)`,
  );

  // The desk restores any restored book state on boot; reset it so the demo
  // is reproducible run-over-run. (No tokens are configured in this boot, so
  // the operator route is in its explicitly-labeled open mode.)
  await req('POST', '/api/trading/reset', {});
  step(1, 'Desk reset', 'book cleared for a reproducible demo run');

  const presets = await req('GET', '/api/trading/presets');
  const firstPreset = Object.entries(presets ?? {})[0];
  if (!firstPreset) throw new Error('no preset scenarios returned');
  const [scenarioKey, preset] = firstPreset;
  const check = await req('POST', '/api/trading/check', { mint: preset.token.mint, scenario: scenarioKey });
  const stages = (check.pipeline?.stages ?? [])
    .map((s) => `${s.stage}:${s.status}`)
    .join(' -> ');
  step(
    2,
    'Preset pipeline check',
    `${preset.label} (${preset.token.mint})\n    verdict=${check.verdict} action=${check.action} ` +
      `confidence=${check.confidence} verification=${check.verification?.verdict} mode=${check.mode?.mode ?? check.mode}\n    stages: ${stages || 'n/a'}\n    reason: ${check.reason}`,
  );

  const scan = await req('POST', '/api/trading/scan', {});
  step(3, 'Discovery scan', `${scan.candidates.length} preset candidate(s) screened through the deterministic layer`);

  const backtest = await req('POST', '/api/trading/backtest', { datasetName: 'mixed-lifecycle' });
  const m = backtest.metrics;
  const entries = backtest.fills.filter((f) => f.side === 'buy').length;
  step(
    4,
    'Fixture backtest — mixed-lifecycle (SYNTHETIC fixture)',
    `entries=${entries} closed=${m.closedPositions} fills=${m.totalFills} net realized=${m.netRealizedPnlUsd} USD ` +
      `win rate=${m.winRatePct ?? 'n/a'}% — replay of invented data; describes the engine, not a market.`,
  );

  const report = await req('POST', '/api/trading/compare', {
    datasetName: 'mixed-lifecycle',
    trainEnd: T0 + 4 * H,
    optimizeEnd: T0 + 8 * H,
  });
  step(
    5,
    'A/B/C/D strategy comparison — same fixture, same engine, decision layer only differs',
    `group=${report.groupId} config v${report.config.tradingConfigVersion} #${report.config.tradingConfigHash}`,
  );
  for (const v of report.variants) {
    const oos = v.periods.find((p) => p.period === 'out_of_sample')?.metrics;
    console.log(
      `    variant ${v.variant}: entries=${v.sample.entries} closed=${v.metrics.closedPositions} ` +
        `net realized=${v.metrics.netRealizedPnlUsd} USD | out-of-sample closed=${oos?.closedPositions ?? 0} ` +
        `realized=${oos?.netRealizedPnlUsd ?? 0} USD`,
    );
  }
  console.log('    narrative (generated from the numbers above):');
  for (const line of report.narrative) console.log(`      - ${line}`);

  const stored = await req('GET', `/api/trading/comparisons/${report.groupId}`);
  if (stored.groupId !== report.groupId || stored.narrative.join('|') !== report.narrative.join('|')) {
    throw new Error('stored comparison does not match the run response');
  }
  step(6, 'Comparison persistence round-trip', `GET /api/trading/comparisons/${report.groupId} matches the run response`);

  console.log('\nDEMO PASS — boot, check, scan, backtest, comparison, and round-trip all succeeded.');
  console.log('Reminder: every number above comes from simulated presets and a labeled synthetic fixture. None of it is market evidence.');
} catch (err) {
  failed = true;
  console.error(`\nDEMO FAIL: ${err.message}`);
  if (serverLog) console.error(`--- server log tail ---\n${serverLog.slice(-1500)}`);
} finally {
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    server.kill('SIGTERM');
  }
  await sleep(500);
  try {
    process.kill(-server.pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
}
process.exit(failed ? 1 : 0);
