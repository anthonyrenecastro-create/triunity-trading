// Backtest metrics (Phase 6): computed ONLY from recorded fills and the
// equity curve the replay actually produced. Nothing here estimates,
// annualizes silently, or fills gaps: when the data cannot support a metric
// (e.g. Sharpe with too few equity points), the metric is null and the note
// says why.

import type { PaperFill } from '../paper/engine';

export interface ClosedPositionSummary {
  positionId: string;
  mint: string;
  symbol: string;
  /** Net realized P&L of the whole position (exit fills' accounting, which
   *  nets exit fees and releases cost basis including entry costs). */
  realizedPnlUsd: number;
  openedAt: number;
  closedAt: number;
}

export interface OpenPositionSummary {
  positionId: string;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
}

export interface MetricsInput {
  startingCapitalUsd: number;
  fills: PaperFill[];
  closedPositions: ClosedPositionSummary[];
  openPositions: OpenPositionSummary[];
  equityCurve: Array<{ at: number; equityUsd: number }>;
}

export interface BacktestMetrics {
  netRealizedPnlUsd: number;
  netUnrealizedPnlUsd: number;
  totalPnlUsd: number;
  returnOnCapitalPct: number;
  closedPositions: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  profitFactor: number | null;
  avgWinUsd: number | null;
  /** Mean losing position P&L (a negative number), null when no losses. */
  avgLossUsd: number | null;
  /** Mean realized P&L per closed position. */
  expectancyUsd: number | null;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  /** Per-step Sharpe from equity-curve returns (NOT annualized). Null when
   *  the curve cannot support it; sharpeNote explains. */
  sharpeRatio: number | null;
  sharpeNote: string | null;
  avgPositionDurationHours: number | null;
  totalFeesUsd: number;
  totalSlippageCostUsd: number;
  transactionCostImpactPct: number | null;
  totalFills: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 10000) / 10000;

export function computeMetrics(input: MetricsInput): BacktestMetrics {
  const sellFills = input.fills.filter((f) => f.side === 'sell');
  const netRealized = round2(sellFills.reduce((a, f) => a + f.realizedPnlUsd, 0));
  const netUnrealized = round2(input.openPositions.reduce((a, p) => a + p.unrealizedPnlUsd, 0));
  const totalPnl = round2(netRealized + netUnrealized);
  const returnOnCapitalPct =
    input.startingCapitalUsd > 0 ? round4((totalPnl / input.startingCapitalUsd) * 100) : 0;

  const closed = input.closedPositions;
  const wins = closed.filter((p) => p.realizedPnlUsd > 0);
  const losses = closed.filter((p) => p.realizedPnlUsd < 0);
  const grossWin = wins.reduce((a, p) => a + p.realizedPnlUsd, 0);
  const grossLoss = Math.abs(losses.reduce((a, p) => a + p.realizedPnlUsd, 0));

  // Maximum drawdown over the equity curve.
  let peak = -Infinity;
  let maxDdUsd = 0;
  let maxDdPct = 0;
  for (const point of input.equityCurve) {
    if (point.equityUsd > peak) peak = point.equityUsd;
    if (peak > 0) {
      const dd = peak - point.equityUsd;
      if (dd > maxDdUsd) {
        maxDdUsd = dd;
        maxDdPct = (dd / peak) * 100;
      }
    }
  }

  // Per-step Sharpe from equity-curve returns. Needs at least 3 returns and
  // non-zero variance; anything else is reported, not invented.
  let sharpe: number | null = null;
  let sharpeNote: string | null = null;
  const returns: number[] = [];
  for (let i = 1; i < input.equityCurve.length; i++) {
    const prev = input.equityCurve[i - 1].equityUsd;
    if (prev > 0) returns.push(input.equityCurve[i].equityUsd / prev - 1);
  }
  if (returns.length < 3) {
    sharpeNote = `Sharpe not computed: only ${returns.length} equity-curve return(s); at least 3 are required`;
  } else {
    const mean = returns.reduce((a, r) => a + r, 0) / returns.length;
    const variance = returns.reduce((a, r) => a + (r - mean) ** 2, 0) / (returns.length - 1);
    const stdev = Math.sqrt(variance);
    if (stdev === 0) {
      sharpeNote = 'Sharpe not computed: equity-curve returns have zero variance';
    } else {
      sharpe = round4(mean / stdev);
    }
  }

  const durations = closed.map((p) => (p.closedAt - p.openedAt) / 3600000);
  const totalFees = round2(input.fills.reduce((a, f) => a + f.feeUsd, 0));
  const totalSlippage = round2(
    input.fills.reduce((a, f) => a + Math.abs(f.fillPrice - f.price) * f.qty, 0),
  );

  return {
    netRealizedPnlUsd: netRealized,
    netUnrealizedPnlUsd: netUnrealized,
    totalPnlUsd: totalPnl,
    returnOnCapitalPct,
    closedPositions: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: closed.length > 0 ? round4((wins.length / closed.length) * 100) : null,
    profitFactor: grossLoss > 0 ? round4(grossWin / grossLoss) : null,
    avgWinUsd: wins.length > 0 ? round2(grossWin / wins.length) : null,
    avgLossUsd: losses.length > 0 ? round2(losses.reduce((a, p) => a + p.realizedPnlUsd, 0) / losses.length) : null,
    expectancyUsd:
      closed.length > 0 ? round2(closed.reduce((a, p) => a + p.realizedPnlUsd, 0) / closed.length) : null,
    maxDrawdownUsd: round2(maxDdUsd),
    maxDrawdownPct: round4(maxDdPct),
    sharpeRatio: sharpe,
    sharpeNote,
    avgPositionDurationHours:
      durations.length > 0 ? round2(durations.reduce((a, d) => a + d, 0) / durations.length) : null,
    totalFeesUsd: totalFees,
    totalSlippageCostUsd: totalSlippage,
    transactionCostImpactPct:
      input.startingCapitalUsd > 0
        ? round4(((totalFees + totalSlippage) / input.startingCapitalUsd) * 100)
        : null,
    totalFills: input.fills.length,
  };
}
