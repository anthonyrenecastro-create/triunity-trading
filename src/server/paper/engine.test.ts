// PaperEngine tests (Phase 6): entry accounting, liquidity-constrained
// partial fills, slippage rejection, idempotent entries, and failed-exit
// retention. All observations here are synthetic test inputs — the engine
// itself never invents prices; it only consumes what it is given.

import { describe, expect, it } from 'vitest';
import { defaultTradingConfig } from '../risk/config';
import { PaperEngine, type PaperObservation } from './engine';

const T0 = 1700000000000;
const obs = (over: Partial<PaperObservation> = {}): PaperObservation => ({
  mint: 'MINT1',
  at: T0,
  priceUsd: 1.0,
  liquidityUsd: 100_000,
  ...over,
});

describe('PaperEngine entries', () => {
  it('books an entry with slippage + fee folded into cost basis and cash', () => {
    const engine = new PaperEngine(defaultTradingConfig(), { startingCapitalUsd: 1000 });
    const result = engine.executeEntry({ mint: 'MINT1', symbol: 'ONE', usd: 25, observation: obs() });
    expect(result.status).toBe('filled');
    const pos = engine.openPositions()[0];
    expect(pos.state.qty).toBeCloseTo(25, 8);
    // entry costs: 25 * (0.25% fee + 1% slippage) = 0.3125 -> 0.31 rounded
    expect(pos.state.costBasisUsd).toBeCloseTo(25.31, 2);
    expect(engine.cashUsd).toBeCloseTo(1000 - 25.31, 2);
    expect(result.fill?.side).toBe('buy');
    expect(result.fill?.realizedPnlUsd).toBe(0);
  });

  it('is idempotent: replaying an entry key changes nothing', () => {
    const engine = new PaperEngine(defaultTradingConfig(), { startingCapitalUsd: 1000 });
    const first = engine.executeEntry({ mint: 'MINT1', symbol: 'ONE', usd: 25, observation: obs(), idempotencyKey: 'k-1' });
    const cashAfterFirst = engine.cashUsd;
    const second = engine.executeEntry({ mint: 'MINT1', symbol: 'ONE', usd: 25, observation: obs(), idempotencyKey: 'k-1' });
    expect(second.duplicate).toBe(true);
    expect(second.fill?.id).toBe(first.fill?.id);
    expect(engine.cashUsd).toBe(cashAfterFirst);
    expect(engine.openPositions()).toHaveLength(1);
    expect(engine.fills).toHaveLength(1);
  });

  it('partially fills when the liquidity cap binds', () => {
    const engine = new PaperEngine(defaultTradingConfig(), { startingCapitalUsd: 1000 });
    // cap = 1% of $1,000 pool = $10 < $25 ticket
    const result = engine.executeEntry({ mint: 'MINT1', symbol: 'ONE', usd: 25, observation: obs({ liquidityUsd: 1000 }) });
    expect(result.status).toBe('partial');
    expect(result.fill?.partial).toBe(true);
    expect(result.fill!.qty * result.fill!.price).toBeCloseTo(10, 6);
  });

  it('rejects entries whose estimated total slippage exceeds the configured max', () => {
    const cfg = defaultTradingConfig();
    cfg.facts.maxTicketShare = 0.5;
    cfg.risk.maxSlippagePct = 2;
    const engine = new PaperEngine(cfg, { startingCapitalUsd: 1000 });
    // filled size $25 on a $1,000 pool -> impact 2.5% + configured 1% = 3.5% > 2%
    const result = engine.executeEntry({ mint: 'MINT1', symbol: 'ONE', usd: 25, observation: obs({ liquidityUsd: 1000 }) });
    expect(result.status).toBe('rejected');
    expect(result.reason).toContain('slippage_exceeded');
    expect(engine.openPositions()).toHaveLength(0);
    expect(engine.cashUsd).toBe(1000);
  });

  it('rejects entries with no usable price, stale data, or insufficient cash', () => {
    const engine = new PaperEngine(defaultTradingConfig(), { startingCapitalUsd: 20 });
    expect(engine.executeEntry({ mint: 'A', symbol: 'A', usd: 25, observation: obs({ mint: 'A', priceUsd: null }) }).reason).toContain('no_price');
    expect(engine.executeEntry({ mint: 'B', symbol: 'B', usd: 25, observation: obs({ mint: 'B', stale: true }) }).reason).toContain('stale_price');
    // $20 cash cannot cover a $25 ticket + costs, and the affordable remainder is capped by cash
    const cashResult = engine.executeEntry({ mint: 'C', symbol: 'C', usd: 25, observation: obs({ mint: 'C' }) });
    expect(cashResult.status).toBe('partial');
    expect(engine.cashUsd).toBeGreaterThanOrEqual(0);
  });
});

describe('PaperEngine exits', () => {
  function openedEngine(): { engine: PaperEngine; mint: string } {
    const engine = new PaperEngine(defaultTradingConfig(), { startingCapitalUsd: 1000 });
    engine.executeEntry({ mint: 'MINT1', symbol: 'ONE', usd: 250, observation: obs({ liquidityUsd: 1_000_000 }) });
    return { engine, mint: 'MINT1' };
  }

  it('failed exit: no usable observation keeps the position open and flagged', () => {
    const { engine, mint } = openedEngine();
    const position = engine.openPositions()[0];
    const qtyBefore = position.state.qty;

    const failed = engine.evaluateExits(position, null);
    expect(failed.exitFailed).toBe(true);
    expect(failed.fills).toHaveLength(0);
    expect(position.exitFailed).toBe(true);
    expect(position.exitFailureReason).toBeTruthy();
    expect(position.state.qty).toBe(qtyBefore);
    expect(engine.openByMint.has(mint)).toBe(true);

    // When a real (crashing) observation arrives, the stop executes.
    // (Liquidity held constant so the stop rule — not the liquidity-pull
    // rule, which outranks it — is the one that fires.)
    const crashed = engine.evaluateExits(position, obs({ at: T0 + 3600000, priceUsd: 0.6, liquidityUsd: 1_000_000 }));
    expect(crashed.exitFailed).toBe(false);
    expect(crashed.fills).toHaveLength(1);
    expect(crashed.fills[0].reason).toBe('stop');
    expect(position.exitFailed).toBe(false);
    expect(engine.openPositions()).toHaveLength(0);
  });

  it('liquidity-capped exit fills partially and completes on the next evaluation', () => {
    const { engine } = openedEngine(); // 250 units @ $1.00
    const position = engine.openPositions()[0];
    const thin = obs({ at: T0 + 3600000, priceUsd: 0.6, liquidityUsd: 10_000 });
    // cap = 1% of $10,000 = $100 -> max 166.67 units of the 250
    const first = engine.evaluateExits(position, thin);
    expect(first.fills).toHaveLength(1);
    expect(first.fills[0].qty).toBeCloseTo(100 / 0.6, 4);
    expect(first.fills[0].isClose).toBe(false);
    expect(engine.openPositions()).toHaveLength(1);

    const second = engine.evaluateExits(position, obs({ at: T0 + 7200000, priceUsd: 0.6, liquidityUsd: 10_000 }));
    expect(second.fills).toHaveLength(1);
    expect(second.fills[0].isClose).toBe(true);
    expect(engine.openPositions()).toHaveLength(0);
    expect(engine.closedPositions).toHaveLength(1);
  });

  it('marks equity from last observed prices only', () => {
    const { engine } = openedEngine();
    const position = engine.openPositions()[0];
    engine.evaluateExits(position, obs({ at: T0 + 3600000, priceUsd: 1.5, liquidityUsd: 1_000_000 }));
    // No exit rule fires at +50% before the ladder; equity = cash + 250 * 1.5
    expect(engine.equityUsd()).toBeCloseTo(engine.cashUsd + 375, 2);
  });
});
