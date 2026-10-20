import { describe, it, expect, vi, beforeEach } from 'vitest';

// Controllable DexScreener quote for watcher tests; all other market-data
// functions keep their real implementations.
const quoteState = vi.hoisted(() => ({
  current: null as null | { priceUsd: number | null; liquidityUsd: number | null },
}));
vi.mock('./marketdata/dexscreener', async (importActual) => {
  const actual = (await importActual()) as Record<string, unknown>;
  return {
    ...actual,
    fetchDexscreenerQuote: async () => ({
      priceUsd: quoteState.current?.priceUsd ?? null,
      liquidityUsd: quoteState.current?.liquidityUsd ?? null,
      record: {
        provider: 'dexscreener', dataClass: 'live', subject: 'mock', fetchedAt: Date.now(),
        freshness: 'fresh', validation: { ok: true, issues: [] }, provenance: 'mock', data: null,
      },
    }),
  };
});

import {
  runTokenCheck, runWatcherCycle, generateEveningReport, getTradingStatus, resetTradingDesk,
} from './tradingEngine';

beforeEach(() => {
  vi.stubEnv('GEMINI_API_KEY', ''); // judge runs in labeled-fixture mode for presets
  resetTradingDesk();
  quoteState.current = null;
});

describe('runTokenCheck with preset fixtures (D4: synthetic labeling)', () => {
  it('honeypot fixture: killed at check 13 with standardized FAIL + reason code', async () => {
    const r = await runTokenCheck('HONEYp0t4487sLk2vX9tL1m6j3p5r7n');
    expect(r.verdict).toBe('SKIP');
    expect(r.synthetic).toBe(true);
    expect(r.stage).toBe('pool');
    expect(r.verification?.verdict).toBe('REJECTED');
    const step13 = r.steps.find((s) => s.id === 13);
    expect(step13?.status).toBe('FAIL');
    expect(step13?.reasonCode).toBe('NO_SELLS');
    expect(step13?.value).toBe('42 buys / 0 sells');
  });

  it('open-mint fixture: killed at check 2, stage facts', async () => {
    const r = await runTokenCheck('TRAPm1nt993ksLm8vT1cQ2p4r7n908v', 'open_mint');
    expect(r.verdict).toBe('SKIP');
    expect(r.stage).toBe('facts');
    const step2 = r.steps.find((s) => s.id === 2);
    expect(step2?.status).toBe('FAIL');
    expect(step2?.reasonCode).toBe('MINT_AUTHORITY_OPEN');
  });

  it('clean fixture: passes verification, judge approves, paper position opens labeled as fixture-priced', async () => {
    const r = await runTokenCheck('ALPHA77q8mN2vX4tL5b9z1sK6j9p4r7n', 'alpha_clean');
    expect(r.verdict).toBe('BUY');
    expect(r.synthetic).toBe(true);
    expect(r.verification?.verdict).toBe('PASS');
    expect(r.steps.find((s) => s.id === 14)?.status).toBe('PASS');
    const status = getTradingStatus();
    expect(status.positions).toHaveLength(1);
    expect(status.positions[0].priceSource).toBe('preset-fixture');
  });

  it('unevaluated steps are honest: limits-blocked and not-reached steps are not shown as passed', async () => {
    const r = await runTokenCheck('HONEYp0t4487sLk2vX9tL1m6j3p5r7n');
    const step14 = r.steps.find((s) => s.id === 14);
    expect(step14?.passed).toBe(false);
    expect(step14?.status).toBe('UNKNOWN');
    expect(step14?.reasonCode).toBe('NOT_EVALUATED');
  });

  it('synthetic results are excluded from evening-report statistics (D4)', async () => {
    await runTokenCheck('ALPHA77q8mN2vX4tL5b9z1sK6j9p4r7n', 'alpha_clean');
    await runTokenCheck('HONEYp0t4487sLk2vX9tL1m6j3p5r7n');
    const report = generateEveningReport();
    expect(report.checkedCount).toBe(0);
    expect(report.boughtCount).toBe(0);
  });

  it('the desk starts empty — no seeded demo positions, trades, or logs (D3)', () => {
    const status = getTradingStatus();
    expect(status.positions).toHaveLength(0);
    expect(status.trades).toHaveLength(0);
    expect(status.checkLogs).toHaveLength(0);
  });
});

describe('watcher cycle (D1: live re-fetch or STALE, never invented)', () => {
  it('marks the position STALE and freezes price/P&L when the live quote is unavailable', async () => {
    await runTokenCheck('ALPHA77q8mN2vX4tL5b9z1sK6j9p4r7n', 'alpha_clean');
    quoteState.current = { priceUsd: null, liquidityUsd: null };
    await runWatcherCycle();
    const pos = getTradingStatus().positions[0];
    expect(pos.priceStale).toBe(true);
    expect(pos.currentPrice).toBe(0.0054); // unchanged entry price from the fixture
    expect(pos.pnlPct).toBe(0);
  });

  it('applies a live quote and fires the +100% take-profit ladder step', async () => {
    await runTokenCheck('ALPHA77q8mN2vX4tL5b9z1sK6j9p4r7n', 'alpha_clean');
    quoteState.current = { priceUsd: 0.0108, liquidityUsd: 90000 }; // exactly +100%
    await runWatcherCycle();
    const status = getTradingStatus();
    const pos = status.positions[0];
    expect(pos.priceStale).toBe(false);
    expect(pos.currentPrice).toBe(0.0108);
    expect(pos.pnlPct).toBe(100);
    expect(pos.steps).toBe(1);
    expect(pos.qty).toBeCloseTo(pos.qty0 / 2, 6);
    expect(status.trades.some((t) => t.reason === 'take_profit_100')).toBe(true);
  });
});
