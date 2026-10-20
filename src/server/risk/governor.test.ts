import { describe, it, expect, afterEach } from 'vitest';
import {
  evaluateEntryGuards, setEmergencyStop, getEmergencyStop,
  effectiveDailyLossLimitUsd, consecutiveLosses, accountEquityUsd,
  type DeskStateView,
} from './governor';
import { defaultTradingConfig, mergeTradingConfig, type TradingConfig } from './config';
import type { OpenPosition, TradeRecord } from '../../types/triunity';

const now = Date.now();
const today = new Date(now).toISOString().slice(0, 10);
const timeToday = `${today} 10:00`;

function trade(over: Partial<TradeRecord> = {}): TradeRecord {
  return { time: timeToday, mint: 'OtherMint', symbol: 'OTH', action: 'close', usd: 25, pnl: 0, reason: 'test', ...over };
}

function position(over: Partial<OpenPosition> = {}): OpenPosition {
  return {
    mint: 'HeldMint', symbol: 'HELD', entry: 0.01, qty0: 2500, qty: 2500, peak: 0.01,
    liq0: 100000, opened: now - 3600_000, steps: 0, currentPrice: 0.01, currentLiqUsd: 100000,
    pnlPct: 0, unrealizedUsd: 0, trailingArmed: false, hoursOpen: 1,
    priceStale: false, lastPriceAt: now, priceSource: 'dexscreener', ...over,
  };
}

function state(over: Partial<DeskStateView> = {}): DeskStateView {
  return { positions: [], trades: [], now, ...over };
}

const cfg: TradingConfig = defaultTradingConfig();

afterEach(() => setEmergencyStop(false));

describe('risk governor entry guards (Phase 4)', () => {
  it('allows a clean entry on an empty book', () => {
    expect(evaluateEntryGuards('MintX', state(), cfg).blocked).toBe(false);
  });

  it('daily loss: the fixed $50 cap binds at default equity', () => {
    const s = state({ trades: [trade({ pnl: -55 })] });
    expect(accountEquityUsd(s, cfg)).toBe(945);
    // min($50, 5% of $945 = $47.25): the equity bound is already tighter.
    expect(effectiveDailyLossLimitUsd(s, cfg)).toBe(47.25);
    const r = evaluateEntryGuards('MintX', s, cfg);
    expect(r.blocked).toBe(true);
    expect(r.guard).toBe('daily_loss');
  });

  it('daily loss: the equity-relative bound tightens as the account shrinks', () => {
    const small = mergeTradingConfig(cfg, { risk: { ...cfg.risk, startingEquityUsd: 200 } });
    const s = state({ trades: [trade({ pnl: -15 })] });
    // Fixed cap alone would allow -$15 (limit $50); 5% of $185 equity = $9.25 binds.
    expect(effectiveDailyLossLimitUsd(s, small)).toBe(9.25);
    const r = evaluateEntryGuards('MintX', s, small);
    expect(r.blocked).toBe(true);
    expect(r.guard).toBe('daily_loss');
    // The same -$15 on the default $1000-equity config is allowed.
    expect(evaluateEntryGuards('MintX', s, cfg).blocked).toBe(false);
  });

  it('consecutive-loss halt: 3 losing closes block; a profitable close breaks the streak', () => {
    const losses = state({
      trades: [trade({ pnl: -1 }), trade({ pnl: -2 }), trade({ pnl: -3 })],
    });
    expect(consecutiveLosses(losses)).toBe(3);
    const r = evaluateEntryGuards('MintX', losses, cfg);
    expect(r.blocked).toBe(true);
    expect(r.guard).toBe('consecutive_losses');

    // Trades are stored newest-first: a winning close on top breaks the streak.
    const broken = state({
      trades: [trade({ pnl: 4 }), trade({ pnl: -1 }), trade({ pnl: -2 }), trade({ pnl: -3 })],
    });
    expect(consecutiveLosses(broken)).toBe(0);
    expect(evaluateEntryGuards('MintX', broken, cfg).blocked).toBe(false);

    // Partials do not count toward the streak (a position is not finished).
    const partials = state({
      trades: [trade({ action: 'partial', pnl: -9 }), trade({ pnl: -1 }), trade({ pnl: -2 })],
    });
    expect(consecutiveLosses(partials)).toBe(2);
  });

  it('stale-price halt: a flagged-stale or aged-out held position blocks new entries', () => {
    const flagged = state({ positions: [position({ priceStale: true })] });
    const r1 = evaluateEntryGuards('MintX', flagged, cfg);
    expect(r1.blocked).toBe(true);
    expect(r1.guard).toBe('stale_price');

    const aged = state({ positions: [position({ lastPriceAt: now - 200_000 })] });
    const r2 = evaluateEntryGuards('MintX', aged, cfg);
    expect(r2.blocked).toBe(true);
    expect(r2.guard).toBe('stale_price');

    const fresh = state({ positions: [position()] });
    expect(evaluateEntryGuards('MintX', fresh, cfg).blocked).toBe(false);
  });

  it('max exposure: entries stop when open exposure would exceed the equity bound', () => {
    // $460 exposed of $1000 equity (cap 50% = $500); a $25 ticket still fits.
    const fits = state({ positions: [position({ qty: 11500, qty0: 11500, entry: 0.04 })] });
    expect(evaluateEntryGuards('MintX', fits, cfg).blocked).toBe(false);
    // At $490 exposed the same ticket breaches the bound.
    const breached = state({ positions: [position({ qty: 12250, qty0: 12250, entry: 0.04 })] });
    const r = evaluateEntryGuards('MintX', breached, cfg);
    expect(r.blocked).toBe(true);
    expect(r.guard).toBe('max_exposure');
  });

  it('emergency stop blocks everything, outranks other guards, and clears explicitly', () => {
    setEmergencyStop(true, 'operator decision');
    expect(getEmergencyStop().active).toBe(true);
    const r = evaluateEntryGuards('MintX', state(), cfg);
    expect(r.blocked).toBe(true);
    expect(r.guard).toBe('emergency_stop');
    setEmergencyStop(false);
    expect(evaluateEntryGuards('MintX', state(), cfg).blocked).toBe(false);
  });

  it('keeps the original guards: already-open, max-open, cooldown', () => {
    const open = state({ positions: [position()] });
    expect(evaluateEntryGuards('HeldMint', open, cfg).guard).toBe('already_open');

    const full = state({
      positions: [position(), position({ mint: 'B' }), position({ mint: 'C' }), position({ mint: 'D' })],
    });
    expect(evaluateEntryGuards('MintX', full, cfg).guard).toBe('max_open');

    const cooled = state({ trades: [trade({ mint: 'MintX', pnl: 5 })] });
    expect(evaluateEntryGuards('MintX', cooled, cfg).guard).toBe('cooldown');
  });
});
