// Backtest runner tests (Phase 6): replay determinism, the no-look-ahead
// guarantee, failed-exit retention across observation gaps, liquidity-capped
// partial entries, and declared period separation. Datasets here are small
// synthetic fixtures, labeled as such.

import { describe, expect, it } from 'vitest';
import { defaultTradingConfig } from '../risk/config';
import { loadFixtureDataset, validateDataset } from './datasets';
import { runBacktest, verifiedPassPolicy } from './runner';
import type { BacktestDataset, EntryPolicy } from './types';

const H = 3600000;
const T0 = 1700000000000;
const cfg = { runId: 'test-run', createdAt: '2026-10-20T00:00:00.000Z' };

describe('sample-pump fixture replay', () => {
  it('produces the ladder + trailing-stop lifecycle, deterministically', () => {
    const dataset = loadFixtureDataset('sample-pump');
    const a = runBacktest(dataset, cfg);
    const b = runBacktest(dataset, cfg);

    // Byte-for-byte reproducibility: same dataset + config = same fills.
    expect(b.fills).toEqual(a.fills);
    expect(b.equityCurve).toEqual(a.equityCurve);
    expect(b.metrics).toEqual(a.metrics);

    const sells = a.fills.filter((f) => f.side === 'sell');
    expect(a.fills.filter((f) => f.side === 'buy')).toHaveLength(1);
    expect(sells.map((f) => f.reason)).toEqual(['take_profit_100', 'take_profit_200', 'trailing_stop']);
    expect(sells[2].isClose).toBe(true);

    expect(a.metrics.closedPositions).toBe(1);
    expect(a.metrics.winRatePct).toBe(100);
    expect(a.metrics.netRealizedPnlUsd).toBeGreaterThan(0);
    // Book fully closed: final equity is cash only = capital + realized P&L.
    const finalEquity = a.equityCurve[a.equityCurve.length - 1].equityUsd;
    expect(finalEquity).toBeCloseTo(1000 + a.metrics.netRealizedPnlUsd, 1);
    expect(a.dataClass).toBe('synthetic');
  });

  it('attributes fills to the declared train / optimize / out-of-sample periods', () => {
    const dataset = loadFixtureDataset('sample-pump');
    const result = runBacktest(dataset, { ...cfg, trainEnd: T0 + 2 * H, optimizeEnd: T0 + 3 * H });
    expect(result.periods.map((p) => p.period)).toEqual(['train', 'optimize', 'out_of_sample']);
    const [train, optimize, oos] = result.periods;
    // Train [t0, t2): only the entry fill.
    expect(train.metrics.totalFills).toBe(1);
    expect(train.metrics.closedPositions).toBe(0);
    // Optimize [t2, t3): the +100% ladder partial (not a close).
    expect(optimize.metrics.totalFills).toBe(1);
    expect(optimize.metrics.closedPositions).toBe(0);
    expect(optimize.metrics.netRealizedPnlUsd).toBeGreaterThan(0);
    // Out-of-sample [t3, end]: +200% partial and the trailing-stop close.
    expect(oos.metrics.totalFills).toBe(2);
    expect(oos.metrics.closedPositions).toBe(1);
  });
});

describe('no look-ahead', () => {
  it('a policy cannot see observations or verifications from the future', () => {
    const seen: Array<{ now: number; maxObsAt: number; maxVerAt: number }> = [];
    const spy: EntryPolicy = (ctx) => {
      seen.push({
        now: ctx.now,
        maxObsAt: ctx.observations.reduce((m, o) => Math.max(m, o.at), 0),
        maxVerAt: ctx.verifications.reduce((m, v) => Math.max(m, v.at), 0),
      });
      return verifiedPassPolicy(ctx);
    };
    const dataset: BacktestDataset = {
      label: 'look-ahead probe (synthetic)',
      dataClass: 'synthetic',
      observations: [0, 1, 2, 3, 4, 5].map((h) => ({
        mint: 'LATE',
        symbol: 'LATE',
        at: T0 + h * H,
        priceUsd: 1.0,
        liquidityUsd: 100_000,
      })),
      // The PASS only exists from t+5h. A look-ahead leak would buy at t0.
      verifications: [{ mint: 'LATE', at: T0 + 5 * H, verdict: 'PASS' }],
    };
    const result = runBacktest(dataset, { ...cfg, policy: spy, policyName: 'spy' });
    for (const s of seen) {
      expect(s.maxObsAt).toBeLessThanOrEqual(s.now);
      expect(s.maxVerAt).toBeLessThanOrEqual(s.now);
    }
    const entries = result.fills.filter((f) => f.side === 'buy');
    expect(entries).toHaveLength(1);
    expect(entries[0].at).toBe(T0 + 5 * H);
  });

  it('rejects unlabeled datasets instead of assuming a class', () => {
    expect(() => validateDataset({ label: 'x', observations: [{ mint: 'M', at: 1, priceUsd: 1, liquidityUsd: 1 }] })).toThrow(
      /dataClass/,
    );
    expect(() =>
      runBacktest({ label: 'x', dataClass: 'live' as never, observations: [] }, cfg),
    ).toThrow(/dataClass/);
  });
});

describe('observation gaps and thin pools', () => {
  it('retains a position across an observation gap instead of force-closing it', () => {
    const dataset: BacktestDataset = {
      label: 'gap retention (synthetic)',
      dataClass: 'synthetic',
      observations: [
        { mint: 'GAP', symbol: 'GAP', at: T0, priceUsd: 1.0, liquidityUsd: 100_000 },
        // DRIVER mints hourly timestamps; GAP itself is unobserved until t+10h.
        ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((h) => ({
          mint: 'DRIVER',
          symbol: 'DRV',
          at: T0 + h * H,
          priceUsd: 5.0,
          liquidityUsd: 100_000,
        })),
        { mint: 'GAP', symbol: 'GAP', at: T0 + 10 * H, priceUsd: 0.5, liquidityUsd: 100_000 },
      ],
      verifications: [{ mint: 'GAP', at: T0, verdict: 'PASS' }],
    };
    const result = runBacktest(dataset, cfg);
    const gapFills = result.fills.filter((f) => f.mint === 'GAP');
    expect(gapFills.filter((f) => f.side === 'buy')).toHaveLength(1);
    const sells = gapFills.filter((f) => f.side === 'sell');
    // Exactly one sell, at the first post-gap observation (the -50% stop).
    expect(sells).toHaveLength(1);
    expect(sells[0].at).toBe(T0 + 10 * H);
    expect(sells[0].reason).toBe('stop');
    expect(result.notes.some((n) => n.includes('failed safely'))).toBe(true);
  });

  it('partially fills an entry when pool liquidity caps the ticket', () => {
    const dataset: BacktestDataset = {
      label: 'thin pool (synthetic)',
      dataClass: 'synthetic',
      observations: [{ mint: 'THIN', symbol: 'THIN', at: T0, priceUsd: 2.0, liquidityUsd: 1000 }],
      verifications: [{ mint: 'THIN', at: T0, verdict: 'PASS' }],
    };
    const result = runBacktest(dataset, cfg);
    const buy = result.fills.find((f) => f.side === 'buy');
    expect(buy).toBeDefined();
    expect(buy!.partial).toBe(true);
    // cap = 1% of $1,000 = $10 of the $25 ticket -> 5 units @ $2.00
    expect(buy!.qty).toBeCloseTo(5, 8);
  });

  it('runs under the desk risk governor: a second entry is blocked while maxOpen is exhausted', () => {
    const tight = defaultTradingConfig();
    const mints = ['A1', 'A2', 'A3', 'A4', 'A5'];
    const dataset: BacktestDataset = {
      label: 'governor gate (synthetic)',
      dataClass: 'synthetic',
      observations: mints.map((mint) => ({ mint, symbol: mint, at: T0, priceUsd: 1.0, liquidityUsd: 100_000 })),
      verifications: mints.map((mint) => ({ mint, at: T0, verdict: 'PASS' as const })),
    };
    const result = runBacktest(dataset, { ...cfg, tradingConfig: tight });
    // Default maxOpen is 4: the fifth simultaneous entry must be guard-blocked.
    expect(result.fills.filter((f) => f.side === 'buy')).toHaveLength(4);
    expect(result.notes.some((n) => n.includes('entry blocked'))).toBe(true);
  });
});
