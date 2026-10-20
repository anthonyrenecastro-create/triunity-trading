// Risk governor (Phase 4): portfolio-level entry guards. The desk's original
// `checkLimits` covered daily-loss, already-open, max-open, daily-entries and
// cooldown; the governor keeps all of those and adds the portfolio controls
// the brief requires:
//
//   - emergency stop        — a global flag that blocks ALL new entries until
//                             explicitly cleared (desk reset also clears it)
//   - equity-relative loss  — the daily-loss halt is min(fixed USD cap,
//                             dailyLossMaxPctEquity % of equity), so the bound
//                             tightens as the account shrinks instead of
//                             letting a fixed $50 be an ever-larger share
//   - max exposure          — total open cost basis may not exceed
//                             maxExposurePctEquity % of equity
//   - consecutive losses    — entries halt after N consecutive losing closes
//                             (full closes only; a position is not finished
//                             until it closes — partial ladder takes are not
//                             streak events). The halt lifts when a profitable
//                             close breaks the streak, the config changes the
//                             threshold, or the desk is reset.
//   - stale prices          — if any held position's last verified price is
//                             stale (watcher flagged it, or older than
//                             stalePriceMaxAgeMs), the desk cannot trust its
//                             own book state and takes no new entries
//
// Equity is defined as startingEquityUsd + all-time realized P&L (the sum of
// every recorded trade's P&L). Unrealized P&L is deliberately excluded: risk
// limits bind on money actually made/lost, not on marks that may be stale.

import type { OpenPosition, TradeRecord } from '../../types/triunity';
import type { TradingConfig } from './config';

export interface DeskStateView {
  positions: OpenPosition[];
  trades: TradeRecord[];
  now: number;
}

export interface EntryGuardResult {
  blocked: boolean;
  /** Machine-readable guard that fired, e.g. 'daily_loss' | 'emergency_stop'. */
  guard?: string;
  reason?: string;
}

// --- Emergency stop (module state; the desk is a single-process book) ---

let emergencyStop: { active: boolean; reason: string | null; since: string | null } = {
  active: false,
  reason: null,
  since: null,
};

export function setEmergencyStop(active: boolean, reason?: string): void {
  emergencyStop = {
    active,
    reason: active ? reason ?? 'manual emergency stop' : null,
    since: active ? new Date().toISOString() : null,
  };
}

export function getEmergencyStop(): { active: boolean; reason: string | null; since: string | null } {
  return { ...emergencyStop };
}

// --- Derived book metrics ---

export function accountEquityUsd(state: DeskStateView, cfg: TradingConfig): number {
  const realized = state.trades.reduce((acc, t) => acc + (t.pnl || 0), 0);
  return Math.round((cfg.risk.startingEquityUsd + realized) * 100) / 100;
}

/** The binding daily-loss limit: the tighter of the fixed cap and the
 *  equity-relative bound (see config README for the reassessment). */
export function effectiveDailyLossLimitUsd(state: DeskStateView, cfg: TradingConfig): number {
  const equityBound = (cfg.risk.dailyLossMaxPctEquity / 100) * accountEquityUsd(state, cfg);
  return Math.round(Math.min(cfg.dailyLossHaltUsd, equityBound) * 100) / 100;
}

export function todayRealizedPnl(state: DeskStateView): number {
  const day = new Date(state.now).toISOString().slice(0, 10);
  return state.trades
    .filter((t) => t.time.startsWith(day))
    .reduce((acc, t) => acc + (t.pnl || 0), 0);
}

/** Trailing streak of consecutive losing FULL closes, most recent first.
 *  Trades are stored newest-first in the desk book. */
export function consecutiveLosses(state: DeskStateView): number {
  let streak = 0;
  for (const t of state.trades) {
    if (t.action !== 'close') continue;
    if (t.pnl < 0) streak += 1;
    else break;
  }
  return streak;
}

/** Open exposure: cost basis still at risk (remaining qty x entry price). */
export function openExposureUsd(state: DeskStateView): number {
  return Math.round(state.positions.reduce((acc, p) => acc + p.qty * p.entry, 0) * 100) / 100;
}

export function stalePositions(state: DeskStateView, cfg: TradingConfig): OpenPosition[] {
  return state.positions.filter(
    (p) => p.priceStale === true || (p.lastPriceAt !== undefined && state.now - p.lastPriceAt > cfg.risk.stalePriceMaxAgeMs),
  );
}

export interface RiskStatus {
  equityUsd: number;
  effectiveDailyLossLimitUsd: number;
  consecutiveLosses: number;
  exposureUsd: number;
  maxExposureUsd: number;
  stalePositionCount: number;
  emergencyStop: { active: boolean; reason: string | null; since: string | null };
}

export function riskStatus(state: DeskStateView, cfg: TradingConfig): RiskStatus {
  const equity = accountEquityUsd(state, cfg);
  return {
    equityUsd: equity,
    effectiveDailyLossLimitUsd: effectiveDailyLossLimitUsd(state, cfg),
    consecutiveLosses: consecutiveLosses(state),
    exposureUsd: openExposureUsd(state),
    maxExposureUsd: Math.round(((cfg.risk.maxExposurePctEquity / 100) * equity) * 100) / 100,
    stalePositionCount: stalePositions(state, cfg).length,
    emergencyStop: getEmergencyStop(),
  };
}

// --- Entry guards ---

/**
 * Evaluate every entry guard for a candidate mint. Guard order is deliberate:
 * desk-wide halts first (emergency stop, daily loss, losing streak, stale
 * book), then per-token/portfolio limits (already open, slots, exposure,
 * daily entries, cooldown). The first blocking guard wins and is named in
 * the reason so reports can attribute the kill.
 */
export function evaluateEntryGuards(
  mint: string,
  state: DeskStateView,
  cfg: TradingConfig,
): EntryGuardResult {
  if (emergencyStop.active) {
    return {
      blocked: true,
      guard: 'emergency_stop',
      reason: `emergency_stop: desk halted (${emergencyStop.reason || 'no reason recorded'}) — no new entries until cleared`,
    };
  }

  const todayPnl = todayRealizedPnl(state);
  const lossLimit = effectiveDailyLossLimitUsd(state, cfg);
  if (todayPnl <= -lossLimit) {
    return {
      blocked: true,
      guard: 'daily_loss',
      reason: `halted_daily_loss: realized loss today ($${Math.abs(todayPnl).toFixed(2)}) hit the effective halt limit ($${lossLimit.toFixed(2)} = min of fixed $${cfg.dailyLossHaltUsd} and ${cfg.risk.dailyLossMaxPctEquity}% of equity)`,
    };
  }

  const streak = consecutiveLosses(state);
  if (streak >= cfg.risk.consecutiveLossHalt) {
    return {
      blocked: true,
      guard: 'consecutive_losses',
      reason: `consecutive_loss_halt: ${streak} consecutive losing closes (halt at ${cfg.risk.consecutiveLossHalt}) — entries resume after a profitable close, a config change, or a desk reset`,
    };
  }

  const stale = stalePositions(state, cfg);
  if (stale.length > 0) {
    return {
      blocked: true,
      guard: 'stale_price',
      reason: `stale_price_halt: ${stale.length} held position(s) have no verified price within ${Math.round(cfg.risk.stalePriceMaxAgeMs / 1000)}s (${stale.map((p) => p.symbol).join(', ')}) — book state cannot be trusted for new entries`,
    };
  }

  if (state.positions.some((p) => p.mint === mint)) {
    return { blocked: true, guard: 'already_open', reason: 'already_open: position currently active in desk book' };
  }

  if (state.positions.length >= cfg.maxOpen) {
    return {
      blocked: true,
      guard: 'max_open',
      reason: `max_open: reached maximum open positions limit (${cfg.maxOpen} slots)`,
    };
  }

  const equity = accountEquityUsd(state, cfg);
  const exposureAfter = openExposureUsd(state) + cfg.ticketUsd;
  const maxExposure = (cfg.risk.maxExposurePctEquity / 100) * equity;
  if (exposureAfter > maxExposure) {
    return {
      blocked: true,
      guard: 'max_exposure',
      reason: `max_exposure: open exposure would be $${exposureAfter.toFixed(2)}, above ${cfg.risk.maxExposurePctEquity}% of equity ($${maxExposure.toFixed(2)})`,
    };
  }

  const day = new Date(state.now).toISOString().slice(0, 10);
  const opensToday = state.trades.filter((t) => t.action === 'open' && t.time.startsWith(day)).length;
  if (opensToday >= cfg.maxEntriesPerDay) {
    return {
      blocked: true,
      guard: 'max_entries',
      reason: `max_entries_today: exceeded max daily entries (${cfg.maxEntriesPerDay})`,
    };
  }

  const cutoffMs = state.now - cfg.cooldownHours * 3600 * 1000;
  const recentClose = state.trades.some((t) => {
    if (t.mint !== mint || t.action !== 'close') return false;
    return new Date(t.time).getTime() >= cutoffMs;
  });
  if (recentClose) {
    return {
      blocked: true,
      guard: 'cooldown',
      reason: `cooldown: token exited within cooldown window (${cfg.cooldownHours}h)`,
    };
  }

  return { blocked: false };
}
