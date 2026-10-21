// PgBookRepository integration tests (Phase 7) against the local PostgreSQL
// test instance. The suite SKIPS CLEANLY when no test database is reachable
// (e.g. CI without postgres); when the instance is up, every test runs for
// real: migration idempotency, duplicate-fill rejection, transactional
// rollback, and hydrate equivalence at the repository level.

import { afterAll, describe, expect, it } from 'vitest';
import type { CheckLogItem, OpenPosition } from '../../types/triunity';
import type { PipelineRun } from '../pipeline/types';
import { defaultTradingConfig } from '../risk/config';
import type { VerificationReport } from '../verification/types';
import { closeAllPools, getPool } from './pool';
import { PgBookRepository } from './repository';
import { ensureTestDatabase } from './testDb';

const url = await ensureTestDatabase('triunity_test');
const repo = url ? new PgBookRepository(url) : null;
if (repo) {
  await repo.migrate();
  await repo.clearBook();
}
const suite = repo ? describe : describe.skip;

const T0 = 1700000000000;
const MINT = 'DBMINT1111111111111111111111111111111111';
const POS_ID = '11111111-1111-4111-8111-111111111111';
const REPORT_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '55555555-5555-4555-8555-555555555555';
const CFG = defaultTradingConfig();
const SNAPSHOT = { equityUsd: 1000, realizedPnlUsd: 0, openPositions: 1, exposureUsd: 25.31 };

function samplePosition(over: Partial<OpenPosition> = {}): OpenPosition {
  return {
    mint: MINT,
    symbol: 'DBT',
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
  symbol: 'DBT',
  stage: 'recommendation',
  verdict: 'BUY',
  confidence: 0.9,
  reason: 'all checks passed',
};

const openInput = () => ({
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

const exitFill = {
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
};

const exitInput = (position: OpenPosition, orderId = '66666666-6666-4666-8666-666666666666', fillId = '77777777-7777-4777-8777-777777777777') => ({
  positionId: position.id!,
  position,
  orderId,
  orderIdempotencyKey: `exit-order:${position.id}:1`,
  fillId,
  fillIdempotencyKey: `fill:exit:${position.id}:1`,
  fill: exitFill,
  kind: 'exit' as const,
  configVersion: CFG.configVersion,
  configHash: CFG.configHash,
  snapshot: SNAPSHOT,
});

suite('PgBookRepository (integration)', () => {
  afterAll(async () => {
    await closeAllPools();
  });

  it('migrations are idempotent: a second run applies nothing', async () => {
    const second = await repo!.migrate();
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied.length).toBeGreaterThanOrEqual(2);
    const pool = getPool(url!);
    const res = await pool.query('SELECT COUNT(*)::int AS n FROM schema_migrations');
    expect(res.rows[0].n).toBe(4); // 001_initial + 002_backtest_runs + 003_jobs + 004_comparisons
  });

  it('records a check outcome + entry fill and hydrates an equivalent book', async () => {
    const report = sampleReport();
    await repo!.recordCheckOutcome({
      reportId: REPORT_ID,
      report,
      run: sampleRun(report),
      observations: [
        {
          provider: 'dexscreener',
          subject: MINT,
          pairAddress: 'PAIRDBT111111111111111111111111111111111',
          observedAtMs: T0,
          priceUsd: 1,
          liquidityUsd: 100000,
          buys1h: 10,
          sells1h: 4,
          freshness: 'fresh',
          dataClass: 'live',
          provenance: 'dexscreener-public-api',
          validation: { ok: true, issues: [] },
          payload: { fixture: true },
        },
      ],
      checkLog,
      configVersion: CFG.configVersion,
      configHash: CFG.configHash,
    });
    await repo!.saveConfigSnapshot(CFG);
    const open = await repo!.recordOpen(openInput());
    expect(open.applied).toBe(true);

    const book = await repo!.loadBook();
    expect(book.positions).toHaveLength(1);
    expect(book.positions[0]).toEqual(samplePosition());
    expect(book.trades).toHaveLength(1);
    expect(book.trades[0].action).toBe('open');
    expect(book.trades[0].usd).toBe(25); // requested ticket, not fill gross
    expect(book.trades[0].pnl).toBe(0);
    expect(book.checkLogs).toHaveLength(1);
    expect(book.checkLogs[0].verdict).toBe('BUY');
    expect(book.config?.configHash).toBe(CFG.configHash);

    // The recommendation references its verification report + config version/hash.
    const pool = getPool(url!);
    const dec = await pool.query(
      `SELECT verification_report_id, config_hash, recommendation->>'action' AS action FROM ai_decisions`,
    );
    expect(dec.rows[0].verification_report_id).toBe(REPORT_ID);
    expect(dec.rows[0].config_hash).toBe(CFG.configHash);
    expect(dec.rows[0].action).toBe('BUY');
  });

  it('rejects a duplicate entry: the same idempotency keys change nothing', async () => {
    const again = await repo!.recordOpen(openInput());
    expect(again.applied).toBe(false);
    const book = await repo!.loadBook();
    expect(book.positions).toHaveLength(1);
    expect(book.trades).toHaveLength(1);
  });

  it('applies an exit fill once; a replayed duplicate is a no-op', async () => {
    const afterFirst = samplePosition({ qty: 12.5, costBasisUsd: 12.65, realizedPnlUsd: 12.03, feesPaidUsd: 0.37, fillSeq: 1 });
    const applied = await repo!.recordExitFill(exitInput(afterFirst));
    expect(applied.applied).toBe(true);

    const replay = await repo!.recordExitFill(exitInput(afterFirst));
    expect(replay.applied).toBe(false);

    const book = await repo!.loadBook();
    expect(book.positions[0].qty).toBe(12.5);
    expect(book.trades).toHaveLength(2); // open + one partial sell, not three
    const sell = book.trades.find((t) => t.action === 'partial');
    expect(sell?.usd).toBe(24.69);
    expect(sell?.pnl).toBe(12.03);
  });

  it('rolls back the whole transaction when a fill violates the ledger constraints', async () => {
    const pos2 = samplePosition({ mint: 'DBROLL11111111111111111111111111111111', id: '33333333-3333-4333-8333-333333333333' });
    await repo!.recordOpen({
      ...openInput(),
      positionId: pos2.id!,
      position: pos2,
      orderId: '88888888-8888-4888-8888-888888888888',
      orderIdempotencyKey: `entry-order:${pos2.id}`,
      fillIdempotencyKey: `fill:entry:${pos2.id}`,
      verificationReportId: null,
    });
    const pos2Exit = (fillQty: number) => ({
      ...exitInput(pos2, '99999999-9999-4999-8999-999999999999', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
      fill: { ...exitFill, qty: fillQty },
    });
    // qty <= 0 violates paper_fills' CHECK constraint mid-transaction.
    await expect(repo!.recordExitFill(pos2Exit(-5))).rejects.toThrow();
    // The order row must NOT have survived: retrying with the same keys and a
    // valid fill applies cleanly instead of colliding with a phantom order.
    const retry = await repo!.recordExitFill(pos2Exit(12.5));
    expect(retry.applied).toBe(true);
  });

  it('a desk reset clears the book but never the audit ledger', async () => {
    await repo!.clearBook();
    const book = await repo!.loadBook();
    expect(book.positions).toHaveLength(0);
    expect(book.trades).toHaveLength(0);
    const pool = getPool(url!);
    const reports = await pool.query('SELECT COUNT(*)::int AS n FROM verification_reports');
    expect(reports.rows[0].n).toBeGreaterThanOrEqual(1);
    const obs = await pool.query('SELECT COUNT(*)::int AS n FROM market_observations');
    expect(obs.rows[0].n).toBeGreaterThanOrEqual(1);
  });

  it('round-trips a backtest run record (synthetic class preserved)', async () => {
    await repo!.recordBacktestRun({
      id: '44444444-4444-4444-8444-444444444444',
      datasetLabel: 'round-trip (synthetic)',
      dataClass: 'synthetic',
      config: { startingCapitalUsd: 1000 },
      tradingConfigVersion: CFG.configVersion,
      tradingConfigHash: CFG.configHash,
      metrics: { netRealizedPnlUsd: 12.5 },
      fills: [{ id: 'f1' }],
      equityCurve: [{ at: 1, equityUsd: 1000 }],
      notes: ['fixture'],
    });
    const got = await repo!.getBacktestRun('44444444-4444-4444-8444-444444444444');
    expect(got?.dataClass).toBe('synthetic');
    expect(got?.datasetLabel).toBe('round-trip (synthetic)');
    expect((got?.metrics as any).netRealizedPnlUsd).toBe(12.5);
    const list = await repo!.listBacktestRuns();
    expect(list.some((r) => r.id === '44444444-4444-4444-8444-444444444444')).toBe(true);
  });
});
