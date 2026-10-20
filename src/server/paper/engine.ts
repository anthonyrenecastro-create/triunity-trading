// Paper execution engine (Phase 6): the formal paper-trading core used by
// the backtester (and available to the live desk). It formalizes execution
// on top of the Wave-2 exit accounting in risk/exits.ts — one accounting
// path, never a parallel invention:
//
//   - Entries: adverse slippage on the observed price, fee on top, both
//     folded into cost basis via entryCostsUsd (same as the live desk).
//     Fills are LIQUIDITY-CONSTRAINED: a single fill may not exceed
//     facts.maxTicketShare of the pool's observed liquidity; when the cap
//     binds the fill is partial. Entries whose estimated total slippage
//     (configured slippage + pool-impact estimate on the filled size)
//     exceeds risk.maxSlippagePct are REJECTED, as are entries with no
//     usable price, a stale observation, or insufficient cash.
//   - Exits: delegated to evaluatePositionExits with the same liquidity cap
//     (Phase 6 maxSellQty support). Exits are never rejected for slippage —
//     they execute at the slipped price and flag the breach, per the desk's
//     standing rule.
//   - Failed exits: when no usable observation exists for a held position,
//     the position STAYS OPEN and is flagged (exitFailed). It is never
//     force-closed at an invented price.
//
// Every order carries an idempotency key. Re-executing an entry with a key
// that was already applied returns the original result as a duplicate and
// changes nothing — replay-safe by construction.
//
// The engine is deterministic and clock-free: every timestamp comes from the
// observations/inputs it is given, which is what makes replay reproducible.

import type { TradingConfig } from '../risk/config';
import {
  entryCostsUsd,
  evaluatePositionExits,
  type ExitFill,
  type ExitPositionState,
} from '../risk/exits';

export interface PaperObservation {
  mint: string;
  /** ms epoch of the observation. */
  at: number;
  priceUsd: number | null;
  liquidityUsd: number | null;
  buys1h?: number | null;
  sells1h?: number | null;
  /** True when the observation is known to be outdated/unusable. */
  stale?: boolean;
  source?: string;
}

export interface PaperFill {
  id: string;
  idempotencyKey: string;
  orderId: string;
  positionId: string;
  mint: string;
  symbol: string;
  side: 'buy' | 'sell';
  at: number;
  qty: number;
  price: number;
  fillPrice: number;
  grossUsd: number;
  feeUsd: number;
  netUsd: number;
  costReleasedUsd: number;
  realizedPnlUsd: number;
  fractionOfOriginal: number;
  isClose: boolean;
  slippageExceeded: boolean;
  reason: string;
  /** True when the order wanted more than liquidity/cash allowed. */
  partial: boolean;
}

export interface PaperOrderResult {
  orderId: string;
  idempotencyKey: string;
  status: 'filled' | 'partial' | 'rejected';
  reason: string;
  fill: PaperFill | null;
  /** True when this key was already applied and nothing changed. */
  duplicate?: boolean;
}

export interface PaperPosition {
  id: string;
  mint: string;
  symbol: string;
  state: ExitPositionState;
  openedAt: number;
  closedAt: number | null;
  /** The last observation time this position was marked at. */
  lastObservedAt: number | null;
  lastPrice: number | null;
  /** Failed-exit flag: set when an exit evaluation found no usable price. */
  exitFailed: boolean;
  exitFailureReason: string | null;
  entryOrderId: string;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
/** Smallest fill the engine will book (USD notional); below this an entry is rejected as dust. */
export const MIN_FILL_USD = 1;

export class PaperEngine {
  readonly cfg: TradingConfig;
  readonly startingCapitalUsd: number;
  cashUsd: number;
  readonly positions = new Map<string, PaperPosition>(); // by position id
  readonly openByMint = new Map<string, string>(); // mint -> position id
  readonly closedPositions: PaperPosition[] = [];
  readonly fills: PaperFill[] = [];
  private readonly appliedEntryKeys = new Map<string, PaperOrderResult>();
  private fillSeq = 0;

  constructor(cfg: TradingConfig, opts?: { startingCapitalUsd?: number }) {
    this.cfg = cfg;
    this.startingCapitalUsd = opts?.startingCapitalUsd ?? cfg.risk.startingEquityUsd;
    this.cashUsd = this.startingCapitalUsd;
  }

  private nextKey(prefix: string): string {
    this.fillSeq += 1;
    return `${prefix}:${this.fillSeq}`;
  }

  /** Liquidity cap for one fill, in USD notional: the desk may not take more
   *  than facts.maxTicketShare of the pool in a single fill. */
  private liquidityCapUsd(liquidityUsd: number | null): number {
    if (liquidityUsd === null || liquidityUsd <= 0) return 0;
    return liquidityUsd * this.cfg.facts.maxTicketShare;
  }

  executeEntry(input: {
    mint: string;
    symbol: string;
    usd: number;
    observation: PaperObservation | null;
    idempotencyKey?: string;
    at?: number;
  }): PaperOrderResult {
    const key = input.idempotencyKey ?? this.nextKey(`entry:${input.mint}`);
    const prior = this.appliedEntryKeys.get(key);
    if (prior) return { ...prior, duplicate: true };

    const orderId = this.nextKey('ord');
    const at = input.at ?? input.observation?.at ?? 0;
    const reject = (reason: string): PaperOrderResult => {
      const result: PaperOrderResult = { orderId, idempotencyKey: key, status: 'rejected', reason, fill: null };
      this.appliedEntryKeys.set(key, result);
      return result;
    };

    if (this.openByMint.has(input.mint)) return reject('already_open');
    const obs = input.observation;
    if (!obs || obs.priceUsd === null || obs.priceUsd <= 0) return reject('no_price: no usable observed price for entry');
    if (obs.stale) return reject('stale_price: observation flagged stale');
    if (obs.liquidityUsd === null || obs.liquidityUsd <= 0) return reject('no_liquidity: pool liquidity not observed');

    const capUsd = this.liquidityCapUsd(obs.liquidityUsd);
    let fillUsd = Math.min(input.usd, capUsd, this.cashUsd);
    // Reserve entry costs (fee + slippage, a fixed % of the fill) inside the
    // cash check: solve fill + costs(fill) <= cash directly, then re-verify
    // against the cent-rounded cost function.
    if (fillUsd > 0 && fillUsd + entryCostsUsd(fillUsd, this.cfg) > this.cashUsd) {
      const costRate = (this.cfg.risk.feePct + this.cfg.risk.slippagePct) / 100;
      fillUsd = Math.floor((this.cashUsd / (1 + costRate)) * 100) / 100;
      if (fillUsd + entryCostsUsd(fillUsd, this.cfg) > this.cashUsd) fillUsd = 0;
    }
    if (fillUsd < MIN_FILL_USD) {
      return reject(
        capUsd < MIN_FILL_USD
          ? `liquidity_cap: pool liquidity $${obs.liquidityUsd.toFixed(2)} caps a single fill at $${capUsd.toFixed(2)} (< $${MIN_FILL_USD} minimum)`
          : 'insufficient_cash: cash cannot cover the minimum fill plus entry costs',
      );
    }

    // Estimated total slippage on the filled size: configured slippage + the
    // pool impact of the fill itself. Above the configured maximum the entry
    // is rejected (exits are never rejected — see the exit path).
    const impactPct = (fillUsd / obs.liquidityUsd) * 100;
    const estimatedSlippagePct = this.cfg.risk.slippagePct + impactPct;
    if (estimatedSlippagePct > this.cfg.risk.maxSlippagePct) {
      return reject(
        `slippage_exceeded: estimated total slippage ${estimatedSlippagePct.toFixed(2)}% (configured ${this.cfg.risk.slippagePct}% + pool impact ${impactPct.toFixed(2)}%) exceeds max ${this.cfg.risk.maxSlippagePct}%`,
      );
    }

    const price = obs.priceUsd;
    const qty = fillUsd / price;
    const entryCosts = entryCostsUsd(fillUsd, this.cfg);
    const fillPrice = price * (1 + this.cfg.risk.slippagePct / 100);
    const grossUsd = qty * fillPrice;
    const feeUsd = (grossUsd * this.cfg.risk.feePct) / 100;

    const positionId = this.nextKey('pos');
    const state: ExitPositionState = {
      mint: input.mint,
      symbol: input.symbol,
      entry: price,
      qty0: qty,
      qty,
      peak: price,
      liq0: obs.liquidityUsd,
      opened: at,
      steps: 0,
      currentPrice: price,
      currentLiqUsd: obs.liquidityUsd,
      pnlPct: 0,
      hoursOpen: 0,
      trailingArmed: false,
      costBasisUsd: round2(fillUsd + entryCosts),
      realizedPnlUsd: 0,
      feesPaidUsd: entryCosts,
    };
    const position: PaperPosition = {
      id: positionId,
      mint: input.mint,
      symbol: input.symbol,
      state,
      openedAt: at,
      closedAt: null,
      lastObservedAt: obs.at,
      lastPrice: price,
      exitFailed: false,
      exitFailureReason: null,
      entryOrderId: orderId,
    };
    this.positions.set(positionId, position);
    this.openByMint.set(input.mint, positionId);
    this.cashUsd = round2(this.cashUsd - fillUsd - entryCosts);

    const fill: PaperFill = {
      id: this.nextKey('fill'),
      idempotencyKey: `fill:${key}`,
      orderId,
      positionId,
      mint: input.mint,
      symbol: input.symbol,
      side: 'buy',
      at,
      qty,
      price,
      fillPrice,
      grossUsd: round2(grossUsd),
      feeUsd: round2(feeUsd),
      netUsd: round2(grossUsd + feeUsd),
      costReleasedUsd: 0,
      realizedPnlUsd: 0,
      fractionOfOriginal: 1,
      isClose: false,
      slippageExceeded: estimatedSlippagePct > this.cfg.risk.maxSlippagePct,
      reason: 'entry',
      partial: fillUsd < input.usd - 1e-9,
    };
    this.fills.push(fill);

    const result: PaperOrderResult = {
      orderId,
      idempotencyKey: key,
      status: fill.partial ? 'partial' : 'filled',
      reason: fill.partial
        ? `partial fill: requested $${input.usd.toFixed(2)}, filled $${fillUsd.toFixed(2)} (liquidity/cash cap)`
        : 'filled',
      fill,
    };
    this.appliedEntryKeys.set(key, result);
    return result;
  }

  /** Mark a position to an observation WITHOUT evaluating exits (used for
   *  equity marks). Returns false when the observation is unusable. */
  markToMarket(position: PaperPosition, observation: PaperObservation | null): boolean {
    if (!observation || observation.priceUsd === null || observation.priceUsd <= 0 || observation.stale) {
      return false;
    }
    const s = position.state;
    s.currentPrice = observation.priceUsd;
    if (observation.liquidityUsd !== null) s.currentLiqUsd = observation.liquidityUsd;
    s.peak = Math.max(s.peak, s.currentPrice);
    s.pnlPct = Math.round(((s.currentPrice / s.entry) - 1) * 1000) / 10;
    s.hoursOpen = Math.round(((observation.at - position.openedAt) / 3600000) * 10) / 10;
    position.lastObservedAt = observation.at;
    position.lastPrice = observation.priceUsd;
    return true;
  }

  /**
   * Evaluate exit rules for a position against an observation. With no
   * usable observation the exit FAILS SAFELY: the position stays open,
   * flagged exitFailed, and no fill is produced — never a forced close at
   * an invented price.
   */
  evaluateExits(
    position: PaperPosition,
    observation: PaperObservation | null,
  ): { fills: PaperFill[]; events: string[]; exitFailed: boolean } {
    if (!this.markToMarket(position, observation)) {
      position.exitFailed = true;
      position.exitFailureReason =
        observation === null
          ? 'no observation available for exit evaluation'
          : 'observation has no usable price (missing, invalid, or stale)';
      return { fills: [], events: [], exitFailed: true };
    }
    position.exitFailed = false;
    position.exitFailureReason = null;

    const s = position.state;
    const capUsd = this.liquidityCapUsd(observation!.liquidityUsd);
    const maxSellQty = s.currentPrice > 0 ? capUsd / s.currentPrice : 0;
    const evaluation = evaluatePositionExits(s, this.cfg, { maxSellQty });
    const at = observation!.at;

    const fills: PaperFill[] = evaluation.fills.map((f: ExitFill) => {
      const fill: PaperFill = {
        id: this.nextKey('fill'),
        idempotencyKey: this.nextKey(`exit:${position.id}`),
        orderId: this.nextKey('ord'),
        positionId: position.id,
        mint: f.mint,
        symbol: f.symbol,
        side: 'sell',
        at,
        qty: f.qty,
        price: f.price,
        fillPrice: f.fillPrice,
        grossUsd: f.grossUsd,
        feeUsd: f.feeUsd,
        netUsd: f.netUsd,
        costReleasedUsd: f.costReleasedUsd,
        realizedPnlUsd: f.realizedPnlUsd,
        fractionOfOriginal: f.fractionOfOriginal,
        isClose: f.isClose,
        slippageExceeded: f.slippageExceeded,
        reason: f.reason,
        partial: false,
      };
      this.fills.push(fill);
      this.cashUsd = round2(this.cashUsd + f.netUsd);
      return fill;
    });

    if (evaluation.closed) {
      position.closedAt = at;
      this.openByMint.delete(position.mint);
      this.closedPositions.push(position);
    }
    return { fills, events: evaluation.events, exitFailed: false };
  }

  /** Equity using each position's last observed price (never an invented one). */
  equityUsd(): number {
    let equity = this.cashUsd;
    for (const position of this.positions.values()) {
      if (position.closedAt !== null) continue;
      const mark = position.lastPrice ?? position.state.entry;
      equity += position.state.qty * mark;
    }
    return round2(equity);
  }

  openPositions(): PaperPosition[] {
    return [...this.positions.values()].filter((p) => p.closedAt === null);
  }
}
