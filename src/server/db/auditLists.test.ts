// Phase 8 audit/dashboard listing tests. The same scenario runs against the
// in-process MemoryBookRepository (always) and the PgBookRepository
// (integration; SKIPS CLEANLY when no test database is reachable, matching
// the repository.test.ts convention). The listings are what the operations
// dashboard renders, so they must return exactly what was recorded —
// including the simulated-vs-real order kinds and the synthetic flags.

import { afterAll, describe, expect, it } from 'vitest';
import type { CheckLogItem, OpenPosition } from '../../types/triunity';
import type { PipelineRun } from '../pipeline/types';
import { defaultTradingConfig } from '../risk/config';
import type { VerificationReport } from '../verification/types';
import { closeAllPools } from './pool';
import {
  MemoryBookRepository,
  PgBookRepository,
  type BookRepository,
} from './repository';
import { ensureTestDatabase } from './testDb';

const T0 = 1700000000000;
const MINT = 'AUDITMINT11111111111111111111111111111111';
const OTHER_MINT = 'OTHERMINT22222222222222222222222222222222';
const POS_ID = '11111111-1111-4111-8111-111111111111';
const REPORT_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '55555555-5555-4555-8555-555555555555';
const CFG = defaultTradingConfig();
const SNAPSHOT = { equityUsd: 1000, realizedPnlUsd: 0, openPositions: 1, exposureUsd: 25.31 };

function samplePosition(over: Partial<OpenPosition> = {}): OpenPosition {
  return {
    mint: MINT,
    symbol: 'ADT',
    entry: 1,
    qty0: 25,
    qty: 25,
    peak: 1,
    liq0: 100000,
    opened: T0,
    steps: 0,
    currentPrice: 1,
    currentLiqUsd: 100000,
    pnlPct: 0,
    unrealizedUsd: 0,
    trailingArmed: false,
    hoursOpen: 0,
    priceStale: false,
    lastPriceAt: T0,
    priceSource: 'dexscreener',
    costBasisUsd: 25.31,
    realizedPnlUsd: 0,
    feesPaidUsd: 0.31,
    id: POS_ID,
    fillSeq: 0,
    ...over,
  };
}

function sampleReport(): VerificationReport {
  return {
    mint: MINT,
    checkedAt: new Date(T0).toISOString(),
    synthetic: false,
    checks: [
      {
        id: 1,
        name: 'Real market data',
        stage: 'facts',
        status: 'PASS',
        mandatory: true,
        reasonCode: 'MARKET_DATA_OK',
        reason: 'Live quote present',
        threshold: 'fresh quote required',
      },
    ],
    verdict: 'PASS',
    eligible: true,
    blocking: null,
    providers: [{ name: 'dexscreener', ok: true, provenance: 'dexscreener-public-api' }],
  };
}

function sampleRun(report: VerificationReport): PipelineRun {
  return {
    mint: MINT,
    runAt: new Date(T0).toISOString(),
    synthetic: false,
    configVersion: CFG.configVersion,
    configHash: CFG.configHash,
    verification: report,
    stages: [
      {
        stage: 'verification',
        status: 'ok',
        startedAt: new Date(T0).toISOString(),
        durationMs: 12,
        inputs: { mint: MINT },
        outputs: { verdict: 'PASS' },
        notes: [],
      },
    ],
    intelligence: null,
    recommendation: {
      action: 'BUY',
      eligibility: 'ELIGIBLE',
      confidence: 0.9,
      providerConfidence: 0.9,
      reason: 'all checks passed',
      reasonCode: 'ALL_CHECKS_PASSED',
      check14: {
        id: 14,
        name: 'Bounded AI judge',
        stage: 'judge',
        status: 'PASS',
        mandatory: false,
        reasonCode: 'AI_JUDGE_BUY',
        reason: 'ok',
        threshold: 'confidence >= 0.70',
      },
      configVersion: CFG.configVersion,
      configHash: CFG.configHash,
    },
  };
}

const checkLog: CheckLogItem = {
  time: '2023-11-14 22:13',
  mint: MINT,
  symbol: 'ADT',
  stage: 'recommendation',
  verdict: 'BUY',
  confidence: 0.9,
  reason: 'all checks passed',
};

async function seedScenario(repo: BookRepository): Promise<void> {
  await repo.recordDiscovery({ mint: MINT, symbol: 'ADT', source: 'scan', provenance: 'dexscreener token-profiles/latest' });
  await repo.recordObservation({
    provider: 'dexscreener',
    subject: MINT,
    pairAddress: null,
    observedAtMs: T0,
    priceUsd: 1.5,
    liquidityUsd: 120000,
    buys1h: 40,
    sells1h: 25,
    freshness: 'fresh',
    dataClass: 'live',
    provenance: 'dexscreener-public-api',
    validation: { ok: true, issues: [] },
    payload: null,
  });
  const report = sampleReport();
  await repo.recordCheckOutcome({
    reportId: REPORT_ID,
    report,
    run: sampleRun(report),
    observations: [],
    checkLog,
    configVersion: CFG.configVersion,
    configHash: CFG.configHash,
  });
  await repo.recordOpen({
    positionId: POS_ID,
    position: samplePosition(),
    orderId: ORDER_ID,
    orderIdempotencyKey: `entry-order:${POS_ID}`,
    fillIdempotencyKey: `fill:entry:${POS_ID}`,
    entryFill: { qty: 25, price: 1, fillPrice: 1.01, grossUsd: 25.25, feeUsd: 0.31, netUsd: 25.56 },
    ticketUsd: 25,
    verificationReportId: REPORT_ID,
    configVersion: CFG.configVersion,
    configHash: CFG.configHash,
    snapshot: SNAPSHOT,
  });
  await repo.recordExitFill({
    positionId: POS_ID,
    position: samplePosition({ qty: 12.5, realizedPnlUsd: 12.03 }),
    orderId: '66666666-6666-4666-8666-666666666666',
    orderIdempotencyKey: `exit-order:${POS_ID}:1`,
    fillId: '77777777-7777-4777-8777-777777777777',
    fillIdempotencyKey: `fill:exit:${POS_ID}:1`,
    fill: {
      qty: 12.5,
      price: 2,
      fillPrice: 1.98,
      grossUsd: 24.75,
      feeUsd: 0.06,
      netUsd: 24.69,
      costReleasedUsd: 12.66,
      realizedPnlUsd: 12.03,
      fractionOfOriginal: 0.5,
      isClose: false,
      slippageExceeded: false,
      reason: 'take_profit_100',
    },
    kind: 'exit',
    configVersion: CFG.configVersion,
    configHash: CFG.configHash,
    snapshot: SNAPSHOT,
  });
  await repo.saveConfigSnapshot(CFG);
  await repo.saveDailyReport('2023-11-14', { day: '2023-11-14', checkedCount: 3 });
  await repo.recordRiskEvent({ kind: 'guard_block', mint: MINT, detail: 'limits blocked' });
  await repo.recordRiskEvent({ kind: 'alert:exit_condition', mint: OTHER_MINT, detail: 'stop reached' });
}

function scenarioSuite(name: string, makeRepo: () => Promise<BookRepository>): void {
  describe(name, () => {
    it('lists discoveries enriched with latest observation and last check', async () => {
      const repo = await makeRepo();
      await seedScenario(repo);
      const discoveries = await repo.listDiscoveries({ limit: 10 });
      expect(discoveries).toHaveLength(1);
      const d = discoveries[0];
      expect(d.mint).toBe(MINT);
      expect(d.source).toBe('scan');
      expect(d.latestObservation?.priceUsd).toBe(1.5);
      expect(d.latestObservation?.liquidityUsd).toBe(120000);
      expect(d.lastCheck?.verdict).toBe('BUY');
      expect(d.lastCheck?.synthetic).toBe(false);
      // Mint filter actually filters.
      expect(await repo.listDiscoveries({ mint: OTHER_MINT })).toHaveLength(0);
      expect(await repo.listDiscoveries({ mint: MINT })).toHaveLength(1);
    });

    it('lists orders and fills with simulated kinds and fill accounting intact', async () => {
      const repo = await makeRepo();
      await seedScenario(repo);
      const orders = await repo.listOrders({ mint: MINT });
      expect(orders).toHaveLength(2);
      const kinds = orders.map((o) => o.kind).sort();
      expect(kinds).toEqual(['entry', 'exit']);
      const entry = orders.find((o) => o.kind === 'entry')!;
      expect(entry.side).toBe('buy');
      expect(entry.requestedUsd).toBe(25);

      const fills = await repo.listFills({ mint: MINT });
      expect(fills).toHaveLength(2);
      const exitFillRecord = fills.find((f) => f.orderKind === 'exit')!;
      expect(exitFillRecord.realizedPnlUsd).toBe(12.03);
      expect(exitFillRecord.fractionOfOriginal).toBe(0.5);
      expect(exitFillRecord.isClose).toBe(false);
      expect(await repo.listFills({ mint: OTHER_MINT })).toHaveLength(0);
    });

    it('lists decisions and loads the full decision detail', async () => {
      const repo = await makeRepo();
      await seedScenario(repo);
      const decisions = await repo.listDecisions({ mint: MINT });
      expect(decisions).toHaveLength(1);
      expect(decisions[0].recommendation.action).toBe('BUY');
      expect(decisions[0].synthetic).toBe(false);
      expect(decisions[0].configHash).toBe(CFG.configHash);

      const detail = await repo.getDecision(decisions[0].id);
      expect(detail).not.toBeNull();
      expect(detail!.stages).toHaveLength(1);
      expect(detail!.stages[0].stage).toBe('verification');
      expect(detail!.report?.verdict).toBe('PASS');
      expect(await repo.getDecision('00000000-0000-4000-8000-000000000000')).toBeNull();
    });

    it('lists config snapshots, daily reports, and mint-filtered risk events', async () => {
      const repo = await makeRepo();
      await seedScenario(repo);
      // Re-saving the same config body is a no-op (UNIQUE version+hash).
      await repo.saveConfigSnapshot(CFG);
      const configs = await repo.listConfigSnapshots();
      expect(configs).toHaveLength(1);
      expect(configs[0].version).toBe(CFG.configVersion);
      expect(configs[0].hash).toBe(CFG.configHash);
      expect(configs[0].body.ticketUsd).toBe(CFG.ticketUsd);

      const reports = await repo.listDailyReports();
      expect(reports).toHaveLength(1);
      expect(reports[0].day).toBe('2023-11-14');

      const all = await repo.listRiskEvents(10);
      expect(all.length).toBeGreaterThanOrEqual(2);
      const filtered = await repo.listRiskEvents(10, MINT);
      expect(filtered).toHaveLength(1);
      expect(filtered[0].kind).toBe('guard_block');
    });
  });
}

scenarioSuite('Phase 8 audit listings (memory repository)', async () => new MemoryBookRepository());

const url = await ensureTestDatabase('triunity_test_audit');
const pgRepo = url ? new PgBookRepository(url) : null;
if (pgRepo) {
  await pgRepo.migrate();
}
const pgSuite = pgRepo ? describe : describe.skip;
pgSuite('Phase 8 audit listings (postgres integration)', () => {
  scenarioSuite('postgres scenario', async () => {
    // Fresh tables per test: the scenario asserts exact list lengths.
    const { getPool } = await import('./pool');
    const pool = getPool(url!);
    await pool.query(
      'TRUNCATE token_discoveries, market_observations, check_logs, verification_reports, ai_decisions, paper_orders, paper_fills, positions, strategy_configs, daily_reports, risk_events, portfolio_snapshots RESTART IDENTITY CASCADE',
    );
    return pgRepo!;
  });
});

afterAll(async () => {
  await closeAllPools();
});
