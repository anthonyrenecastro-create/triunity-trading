// Exit engine (Phase 4): the Trade 01 exit rules with rigorous fill
// accounting. Extracted from the Wave-1 engine's `evaluatePositionRules` —
// same rule order and thresholds, but every fill now goes through one
// accounting path:
//
//   fillPrice   = observed price moved adversely by config slippagePct
//   gross       = qty x fillPrice
//   fee         = gross x feePct
//   net         = gross - fee                       (cash actually received)
//   costReleased= qty x (remaining cost basis / remaining qty)
//   realized    = net - costReleased                (this fill's realized P&L)
//
// Partial-exit fractions apply to the ORIGINAL quantity (qty0), per Trade 01:
// the ladder sells 50% of original at +100%, then 25% of original at +200%.
// Realized P&L accumulates on the position and in the fill records; unrealized
// P&L is never touched here — it is derived by callers from remaining qty and
// current price, so the two can never be conflated.
//
// Stops are evaluated against observed prices. A simulated fill is an
// estimate, not a guaranteed execution: illiquid tokens may be impossible to
// exit at the requested price, and the slippage model here is deliberately
// simple (flat % + fee). Fills whose estimated slippage exceeds the configured
// maximum still execute (an exit must never be blocked) and are flagged
// `slippageExceeded` on the fill.

import type { TradingConfig } from './config';

/** Position state the exit engine needs. The desk's OpenPosition satisfies
 *  this once its accounting fields are initialized at open. */
export interface ExitPositionState {
  mint: string;
  symbol: string;
  entry: number;
  qty0: number;
  qty: number;
  peak: number;
  liq0: number;
  opened: number;
  steps: number;
  currentPrice: number;
  currentLiqUsd: number;
  pnlPct: number;
  hoursOpen: number;
  trailingArmed: boolean;
  /** Remaining cost basis (USD) of the remaining quantity, incl. entry costs. */
  costBasisUsd: number;
  /** Accumulated realized P&L (USD, net of fees) from this position's fills. */
  realizedPnlUsd: number;
  /** Accumulated fees + entry slippage cost (USD) paid on this position. */
  feesPaidUsd: number;
}

export interface ExitFill {
  mint: string;
  symbol: string;
  /** Quantity sold (token units). */
  qty: number;
  /** Observed market price the fill was evaluated at. */
  price: number;
  /** Slipped execution price actually credited. */
  fillPrice: number;
  grossUsd: number;
  feeUsd: number;
  /** Cash received after fees. */
  netUsd: number;
  costReleasedUsd: number;
  /** Net realized P&L of this fill. */
  realizedPnlUsd: number;
  /** Quantity sold as a fraction of the ORIGINAL quantity (qty0). */
  fractionOfOriginal: number;
  reason: string;
  isClose: boolean;
  slippageExceeded: boolean;
}

export interface ExitEvaluation {
  fills: ExitFill[];
  events: string[];
  closed: boolean;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Entry-side costs folded into a new position's cost basis: the desk pays
 *  fee + slippage on the ticket, so the position's break-even reflects them. */
export function entryCostsUsd(ticketUsd: number, cfg: TradingConfig): number {
  return round2((ticketUsd * (cfg.risk.feePct + cfg.risk.slippagePct)) / 100);
}

/** Execute one sell against the position state, applying slippage + fees and
 *  updating remaining qty / cost basis / realized accumulators. */
export function executeSell(
  pos: ExitPositionState,
  qtyRequested: number,
  reason: string,
  cfg: TradingConfig,
): ExitFill | null {
  const qty = Math.min(pos.qty, qtyRequested);
  if (qty <= 0 || pos.currentPrice <= 0) return null;

  const fillPrice = pos.currentPrice * (1 - cfg.risk.slippagePct / 100);
  const grossUsd = qty * fillPrice;
  const feeUsd = (grossUsd * cfg.risk.feePct) / 100;
  const netUsd = grossUsd - feeUsd;
  const unitCost = pos.qty > 0 ? pos.costBasisUsd / pos.qty : pos.entry;
  const costReleasedUsd = qty * unitCost;
  const realizedPnlUsd = netUsd - costReleasedUsd;
  const isClose = pos.qty - qty <= pos.qty0 * 1e-5;
  const estimatedSlippagePct = cfg.risk.slippagePct; // flat model on exits

  const fill: ExitFill = {
    mint: pos.mint,
    symbol: pos.symbol,
    qty,
    price: pos.currentPrice,
    fillPrice,
    grossUsd: round2(grossUsd),
    feeUsd: round2(feeUsd),
    netUsd: round2(netUsd),
    costReleasedUsd: round2(costReleasedUsd),
    realizedPnlUsd: round2(realizedPnlUsd),
    fractionOfOriginal: pos.qty0 > 0 ? qty / pos.qty0 : 0,
    reason,
    isClose,
    slippageExceeded: estimatedSlippagePct > cfg.risk.maxSlippagePct,
  };

  pos.qty -= qty;
  pos.costBasisUsd = Math.max(0, pos.costBasisUsd - costReleasedUsd);
  pos.realizedPnlUsd = round2(pos.realizedPnlUsd + realizedPnlUsd);
  pos.feesPaidUsd = round2(pos.feesPaidUsd + feeUsd);
  if (isClose) pos.qty = 0;

  return fill;
}

function fillEvent(pos: ExitPositionState, fill: ExitFill, cfg: TradingConfig): string {
  const verb = cfg.paper ? 'sold' : 'SELL NOW in your wallet';
  const sizeStr = fill.isClose ? 'the rest' : `${Math.round(fill.fractionOfOriginal * 100)}%`;
  const pct = pos.pnlPct;
  return `${pos.symbol}: ${verb} ${sizeStr} at ${pct > 0 ? '+' : ''}${pct}% (${fill.reason}), pnl ${fill.realizedPnlUsd >= 0 ? '+' : ''}$${fill.realizedPnlUsd.toFixed(2)} net of fees`;
}

/**
 * Evaluate the Trade 01 exit rules against the position's CURRENT recorded
 * price/liquidity. At most one rule fires per evaluation (the watcher
 * re-evaluates on the next verified quote), in priority order:
 *   1. liquidity pulled >= liqDropPct from entry -> sell everything
 *   2. hard stop (pnlPct <= stopPct)             -> sell everything
 *   3. take-profit ladder step (fraction of ORIGINAL qty), arms trailing
 *   4. trailing stop (only after a ladder step)  -> sell everything
 *   5. time stop (hoursOpen, never reached timeStopMinPct) -> sell everything
 *
 * Phase 6 addition — `opts.maxSellQty`: a liquidity constraint on this
 * evaluation's fill (the pool cannot absorb more than this many units in one
 * fill). When the cap binds, the fill is PARTIAL: the un-sold remainder stays
 * in the position and the rule re-fires on the next evaluation. A capped
 * ladder fill does NOT advance the ladder step until the step's full
 * fraction has been sold, and a capped full-exit rule leaves the position
 * open (never marked closed on a partial fill).
 */
export function evaluatePositionExits(
  pos: ExitPositionState,
  cfg: TradingConfig,
  opts?: { maxSellQty?: number },
): ExitEvaluation {
  const fills: ExitFill[] = [];
  const events: string[] = [];
  const fire = (qty: number, reason: string): number => {
    const capped = opts?.maxSellQty !== undefined ? Math.min(qty, Math.max(0, opts.maxSellQty)) : qty;
    const fill = executeSell(pos, capped, reason, cfg);
    if (fill) {
      fills.push(fill);
      events.push(fillEvent(pos, fill, cfg) + (capped < qty ? ' (liquidity-capped partial fill)' : ''));
      return fill.qty;
    }
    return 0;
  };

  // Rule 1: Liquidity pulled from entry: IMMEDIATE OUT, beats all rules.
  if (pos.liq0 > 0 && pos.currentLiqUsd < pos.liq0 * (1 - cfg.exit.liqDropPct / 100)) {
    fire(pos.qty, 'liquidity_pulled');
    return { fills, events, closed: fills.some((f) => f.isClose) };
  }

  // Rule 2: Hard stop.
  if (pos.pnlPct <= cfg.exit.stopPct) {
    fire(pos.qty, 'stop');
    return { fills, events, closed: fills.some((f) => f.isClose) };
  }

  // Rule 3: Take-profit ladder on ORIGINAL quantity. A liquidity-capped
  // partial fill does not advance the step — the remainder of this step's
  // fraction is retried on the next evaluation.
  const ladder = cfg.exit.ladder;
  if (pos.steps < ladder.length && pos.pnlPct >= ladder[pos.steps][0]) {
    const [targetPct, sellFrac] = ladder[pos.steps];
    const want = pos.qty0 * sellFrac;
    const sold = fire(want, `take_profit_${targetPct}`);
    if (sold >= want - 1e-9) {
      pos.steps += 1;
      pos.trailingArmed = pos.steps > 0;
    }
    return { fills, events, closed: fills.some((f) => f.isClose) };
  }

  // Rule 4: Trailing stop, armed only after the first take-profit.
  if (pos.steps > 0 && pos.peak > 0 && pos.currentPrice <= pos.peak * (1 - cfg.exit.trailPct / 100)) {
    fire(pos.qty, 'trailing_stop');
    return { fills, events, closed: fills.some((f) => f.isClose) };
  }

  // Rule 5: Time stop — dead money out.
  if (pos.hoursOpen >= cfg.exit.timeStopHours && pos.pnlPct < cfg.exit.timeStopMinPct) {
    fire(pos.qty, 'time_stop');
    return { fills, events, closed: fills.some((f) => f.isClose) };
  }

  return { fills, events, closed: false };
}

/** Manual desk actions (dashboard sell buttons), same accounting path. */
export function executeManualSell(
  pos: ExitPositionState,
  cfg: TradingConfig,
  mode: 'half_original' | 'all',
  reason: string,
): ExitFill | null {
  const qty = mode === 'all' ? pos.qty : pos.qty0 * 0.5;
  return executeSell(pos, qty, reason, cfg);
}
