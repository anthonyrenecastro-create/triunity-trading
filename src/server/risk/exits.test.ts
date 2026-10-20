import { describe, it, expect } from 'vitest';
import { evaluatePositionExits, executeSell, executeManualSell, type ExitPositionState } from './exits';
import { defaultTradingConfig } from './config';

// Default config: fee 0.25%, simulated slippage 1% on exit fills.
// Fixture position: 1000 tokens bought at $0.025 = $25 ticket; entry costs
// ($25 * 1.25%) folded into the basis by the engine -> basis $25.3125.
const cfg = defaultTradingConfig();
const openedAt = Date.now() - 3600_000;

function pos(over: Partial<ExitPositionState> = {}): ExitPositionState {
  return {
    mint: 'MintX', symbol: 'TEST',
    entry: 0.025, qty0: 1000, qty: 1000, peak: 0.025, liq0: 100000,
    opened: openedAt, steps: 0,
    currentPrice: 0.025, currentLiqUsd: 100000, pnlPct: 0, hoursOpen: 1,
    trailingArmed: false,
    costBasisUsd: 25.3125, realizedPnlUsd: 0, feesPaidUsd: 0.3125,
    ...over,
  };
}

describe('exit ladder accounting (Phase 4)', () => {
  it('no rule fires inside the neutral zone', () => {
    const p = pos({ pnlPct: 10, hoursOpen: 1 });
    const r = evaluatePositionExits(p, cfg);
    expect(r.fills).toHaveLength(0);
    expect(r.closed).toBe(false);
    expect(p.qty).toBe(1000);
  });

  it('TP1 sells 50% of the ORIGINAL quantity with fees and slippage applied', () => {
    const p = pos({ currentPrice: 0.05, pnlPct: 100 });
    const r = evaluatePositionExits(p, cfg);
    expect(r.fills).toHaveLength(1);
    const f = r.fills[0];
    expect(f.reason).toBe('take_profit_100');
    expect(f.qty).toBe(500); // 50% of original 1000, not of remaining
    expect(f.fractionOfOriginal).toBe(0.5);
    // Slipped fill: 0.05 * (1 - 1%) = 0.0495; gross $24.75.
    expect(f.fillPrice).toBe(0.0495);
    expect(f.grossUsd).toBe(24.75);
    // Fee: 0.25% of gross.
    expect(f.feeUsd).toBeCloseTo(0.06, 2);
    expect(f.netUsd).toBeCloseTo(24.69, 2);
    // Cost released pro-rata: 500 * ($25.3125 / 1000) = $12.66.
    expect(f.costReleasedUsd).toBeCloseTo(12.66, 2);
    expect(f.realizedPnlUsd).toBeCloseTo(12.03, 2);
    // Position state: remainder kept, step advanced, trailing armed, accounting accumulated.
    expect(p.qty).toBe(500);
    expect(p.steps).toBe(1);
    expect(p.trailingArmed).toBe(true);
    expect(r.closed).toBe(false);
    expect(p.realizedPnlUsd).toBeCloseTo(12.03, 2);
    expect(p.feesPaidUsd).toBeCloseTo(0.3125 + 0.06, 2);
    // Unrealized is NOT the realized figure: the remaining 500 tokens at the
    // fill price minus remaining basis is a separate quantity.
    expect(p.costBasisUsd).toBeCloseTo(12.66, 2);
  });

  it('TP2 sells 25% of the ORIGINAL quantity (not of the remainder)', () => {
    const p = pos({ currentPrice: 0.05, pnlPct: 100 });
    evaluatePositionExits(p, cfg); // TP1
    p.currentPrice = 0.075;
    p.pnlPct = 200;
    const r = evaluatePositionExits(p, cfg);
    expect(r.fills).toHaveLength(1);
    expect(r.fills[0].reason).toBe('take_profit_200');
    expect(r.fills[0].qty).toBe(250);
    expect(p.qty).toBe(250);
    expect(p.steps).toBe(2);
  });

  it('the full lifecycle sums correctly: realized total = total net proceeds - original basis', () => {
    const p = pos({ currentPrice: 0.05, pnlPct: 100 });
    const f1 = evaluatePositionExits(p, cfg).fills[0];
    p.currentPrice = 0.075; p.pnlPct = 200; p.peak = 0.08;
    const f2 = evaluatePositionExits(p, cfg).fills[0];
    // Price falls more than 30% from peak -> trailing stop closes the last 25%.
    p.currentPrice = 0.055; p.pnlPct = 120;
    const r3 = evaluatePositionExits(p, cfg);
    expect(r3.fills[0].reason).toBe('trailing_stop');
    expect(r3.closed).toBe(true);
    expect(p.qty).toBe(0);
    const totalNet = f1.netUsd + f2.netUsd + r3.fills[0].netUsd;
    expect(p.realizedPnlUsd).toBeCloseTo(totalNet - 25.3125, 1);
    expect(p.costBasisUsd).toBeCloseTo(0, 6);
  });

  it('trailing stop is NOT armed before the first take-profit', () => {
    // Peak was 2x entry but no ladder step has executed yet (steps: 0) —
    // rule order means TP1 fires first, never the trailing stop.
    const p = pos({ currentPrice: 0.035, pnlPct: 40, peak: 0.05 });
    const r = evaluatePositionExits(p, cfg);
    expect(r.fills.every((f) => f.reason !== 'trailing_stop')).toBe(true);
  });

  it('stop-loss closes everything at the slipped price and books the loss net of fees', () => {
    const p = pos({ currentPrice: 0.01625, pnlPct: -35 });
    const r = evaluatePositionExits(p, cfg);
    expect(r.closed).toBe(true);
    const f = r.fills[0];
    expect(f.reason).toBe('stop');
    expect(f.qty).toBe(1000);
    // fill 0.01625*0.99 = 0.0160875; gross 16.0875; net ~16.05; realized ~ -9.27.
    expect(f.realizedPnlUsd).toBeLessThan(0);
    expect(f.realizedPnlUsd).toBeCloseTo(-9.27, 1);
  });

  it('liquidity deterioration outranks the stop-loss', () => {
    const p = pos({ currentPrice: 0.015, pnlPct: -40, currentLiqUsd: 55000 }); // -45% liquidity
    const r = evaluatePositionExits(p, cfg);
    expect(r.fills[0].reason).toBe('liquidity_pulled');
    expect(r.closed).toBe(true);
  });

  it('time stop fires at 6h without +20%, and not when the gain threshold was met', () => {
    const flat = pos({ pnlPct: 10, hoursOpen: 6.1 });
    const r = evaluatePositionExits(flat, cfg);
    expect(r.fills[0].reason).toBe('time_stop');
    expect(r.closed).toBe(true);

    const gained = pos({ pnlPct: 25, hoursOpen: 6.1 });
    expect(evaluatePositionExits(gained, cfg).fills).toHaveLength(0);
  });

  it('manual sells use the same accounting path (half of original, then all)', () => {
    const p = pos({ currentPrice: 0.03, pnlPct: 20 });
    const half = executeManualSell(p, cfg, 'half_original', 'manual_take_50');
    expect(half).not.toBeNull();
    expect(half!.qty).toBe(500);
    expect(half!.isClose).toBe(false);
    expect(p.realizedPnlUsd).toBe(half!.realizedPnlUsd);
    const all = executeManualSell(p, cfg, 'all', 'manual_close');
    expect(all!.qty).toBe(500);
    expect(all!.isClose).toBe(true);
    expect(p.qty).toBe(0);
    // Selling a closed/empty position returns null instead of inventing a fill.
    expect(executeSell(p, 10, 'manual_close', cfg)).toBeNull();
  });
});
