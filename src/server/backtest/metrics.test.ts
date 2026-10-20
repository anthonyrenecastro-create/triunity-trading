// Metrics tests (Phase 6): every expected number below was computed by hand
// from the fixture fills — the test exists to catch accounting drift, so it
// must not derive expectations from the code under test.

import { describe, expect, it } from 'vitest';
import type { PaperFill } from '../paper/engine';
import { computeMetrics, type MetricsInput } from './metrics';

let seq = 0;
function fill(over: Partial<PaperFill>): PaperFill {
  seq += 1;
  return {
    id: `f${seq}`,
    idempotencyKey: `k${seq}`,
    orderId: `o${seq}`,
    positionId: 'p',
    mint: 'M',
    symbol: 'M',
    side: 'sell',
    at: 0,
    qty: 1,
    price: 1,
    fillPrice: 1,
    grossUsd: 0,
    feeUsd: 0,
    netUsd: 0,
    costReleasedUsd: 0,
    realizedPnlUsd: 0,
    fractionOfOriginal: 0,
    isClose: false,
    slippageExceeded: false,
    reason: 'test',
    partial: false,
    ...over,
  };
}

// Hand-computed fixture:
//   Position A: buy 25 @1.00 (fill 1.01, fee 0.31); sell close realized +50 (fee 0.19)
//   Position B: buy 12.5 @2.00 (fill 2.02, fee 0.31); sell close realized -20 (fee 0.10)
//   Position C: buy 25 @1.00 (fill 1.01, fee 0.31); sell partial realized +10 (fee 0.05), still open, unrealized +5
// Equity curve: 1000 -> 1080 -> 1030 -> 1090
//   net realized = 50 - 20 + 10 = 40; total P&L = 45; return = 4.5%
//   win rate 1/2 = 50%; profit factor 50/20 = 2.5; expectancy (50-20)/2 = 15
//   max drawdown = 1080 -> 1030 = $50 = 4.6296%
//   durations A 2h, B 4h -> avg 3h
//   fees = 0.31+0.19+0.31+0.10+0.31+0.05 = 1.27
//   slippage = .25 + .75 + .25 + .15 + .25 + .1875 = 1.8375 -> 1.84
//   cost impact = (1.27 + 1.84) / 1000 = 0.311%
const input: MetricsInput = {
  startingCapitalUsd: 1000,
  fills: [
    fill({ side: 'buy', positionId: 'A', qty: 25, price: 1.0, fillPrice: 1.01, feeUsd: 0.31, reason: 'entry' }),
    fill({ side: 'sell', positionId: 'A', qty: 25, price: 3.0, fillPrice: 2.97, feeUsd: 0.19, realizedPnlUsd: 50, isClose: true }),
    fill({ side: 'buy', positionId: 'B', qty: 12.5, price: 2.0, fillPrice: 2.02, feeUsd: 0.31, reason: 'entry' }),
    fill({ side: 'sell', positionId: 'B', qty: 12.5, price: 1.2, fillPrice: 1.188, feeUsd: 0.1, realizedPnlUsd: -20, isClose: true }),
    fill({ side: 'buy', positionId: 'C', qty: 25, price: 1.0, fillPrice: 1.01, feeUsd: 0.31, reason: 'entry' }),
    fill({ side: 'sell', positionId: 'C', qty: 12.5, price: 1.5, fillPrice: 1.485, feeUsd: 0.05, realizedPnlUsd: 10 }),
  ],
  closedPositions: [
    { positionId: 'A', mint: 'M', symbol: 'M', realizedPnlUsd: 50, openedAt: 0, closedAt: 2 * 3600000 },
    { positionId: 'B', mint: 'M', symbol: 'M', realizedPnlUsd: -20, openedAt: 0, closedAt: 4 * 3600000 },
  ],
  openPositions: [{ positionId: 'C', realizedPnlUsd: 10, unrealizedPnlUsd: 5 }],
  equityCurve: [
    { at: 0, equityUsd: 1000 },
    { at: 1, equityUsd: 1080 },
    { at: 2, equityUsd: 1030 },
    { at: 3, equityUsd: 1090 },
  ],
};

describe('computeMetrics (hand-computed fixture)', () => {
  const m = computeMetrics(input);

  it('computes P&L, return, win rate, profit factor, expectancy', () => {
    expect(m.netRealizedPnlUsd).toBe(40);
    expect(m.netUnrealizedPnlUsd).toBe(5);
    expect(m.totalPnlUsd).toBe(45);
    expect(m.returnOnCapitalPct).toBeCloseTo(4.5, 6);
    expect(m.closedPositions).toBe(2);
    expect(m.wins).toBe(1);
    expect(m.losses).toBe(1);
    expect(m.winRatePct).toBe(50);
    expect(m.profitFactor).toBe(2.5);
    expect(m.avgWinUsd).toBe(50);
    expect(m.avgLossUsd).toBe(-20);
    expect(m.expectancyUsd).toBe(15);
  });

  it('computes drawdown, duration, and transaction-cost impact', () => {
    expect(m.maxDrawdownUsd).toBe(50);
    expect(m.maxDrawdownPct).toBeCloseTo(4.6296, 3);
    expect(m.avgPositionDurationHours).toBe(3);
    expect(m.totalFeesUsd).toBeCloseTo(1.27, 6);
    expect(m.totalSlippageCostUsd).toBeCloseTo(1.84, 6);
    expect(m.transactionCostImpactPct).toBeCloseTo(0.311, 3);
    expect(m.totalFills).toBe(6);
  });

  it('computes a per-step Sharpe from the equity curve', () => {
    // returns: +0.08, -0.046296, +0.058252 -> mean 0.030652, sample stdev 0.067521
    expect(m.sharpeRatio).not.toBeNull();
    expect(m.sharpeRatio!).toBeCloseTo(0.454, 2);
    expect(m.sharpeNote).toBeNull();
  });

  it('reports Sharpe as null with a reason when the curve cannot support it', () => {
    const thin = computeMetrics({ ...input, equityCurve: [{ at: 0, equityUsd: 1000 }, { at: 1, equityUsd: 1010 }] });
    expect(thin.sharpeRatio).toBeNull();
    expect(thin.sharpeNote).toContain('at least 3');
    const flat = computeMetrics({
      ...input,
      equityCurve: [
        { at: 0, equityUsd: 1000 },
        { at: 1, equityUsd: 1000 },
        { at: 2, equityUsd: 1000 },
        { at: 3, equityUsd: 1000 },
      ],
    });
    expect(flat.sharpeRatio).toBeNull();
    expect(flat.sharpeNote).toContain('zero variance');
  });

  it('handles an empty book without inventing ratios', () => {
    const empty = computeMetrics({ startingCapitalUsd: 1000, fills: [], closedPositions: [], openPositions: [], equityCurve: [] });
    expect(empty.netRealizedPnlUsd).toBe(0);
    expect(empty.winRatePct).toBeNull();
    expect(empty.profitFactor).toBeNull();
    expect(empty.expectancyUsd).toBeNull();
    expect(empty.maxDrawdownUsd).toBe(0);
  });
});
