// Backtest runner (Phase 6): chronological replay of recorded observations
// through the paper engine under the desk's risk governor.
//
// NO LOOK-AHEAD, STRUCTURALLY: the runner walks a merged timeline of the
// dataset's own timestamps. At time t, exit evaluation uses only the
// observation AT t for that mint; the entry policy receives a context whose
// observations and verification snapshots are filtered to at <= t and
// frozen. There is no code path by which a decision at t can read data from
// after t — the future is simply never handed over.
//
// Prices are never invented: a position whose mint has no observation at t
// keeps its last observed mark; when its last observation ages past the
// configured stale limit, exit evaluation fails safely (position flagged,
// never force-closed) exactly as in live operation.

import { PaperEngine, type PaperPosition } from '../paper/engine';
import { defaultTradingConfig, type TradingConfig } from '../risk/config';
import { evaluateEntryGuards, type DeskStateView } from '../risk/governor';
import type { OpenPosition, TradeRecord } from '../../types/triunity';
import { computeMetrics, type ClosedPositionSummary, type MetricsInput } from './metrics';
import type {
  BacktestDataset,
  BacktestObservation,
  BacktestRunConfig,
  BacktestRunResult,
  EntryCandidate,
  EntryPolicy,
  EntryPolicyContext,
  PeriodResult,
  VerificationSnapshot,
} from './types';

const fmtTime = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(0, 16);

/** Default entry policy: enter mints whose LATEST verification snapshot at
 *  or before now is a PASS, that are not already open. This mirrors the live
 *  desk's shape (deterministic verification gates entry) without claiming
 *  any strategy edge. */
export const verifiedPassPolicy: EntryPolicy = (ctx) => {
  const latest = new Map<string, VerificationSnapshot>();
  for (const v of ctx.verifications) {
    const prev = latest.get(v.mint);
    if (!prev || v.at >= prev.at) latest.set(v.mint, v);
  }
  const out: EntryCandidate[] = [];
  for (const [mint, snap] of latest) {
    if (snap.verdict === 'PASS' && !ctx.openMints.includes(mint)) {
      out.push({ mint, usd: ctx.config.ticketUsd });
    }
  }
  return out;
};

/** Adapt the paper engine's book to the risk governor's view of the desk,
 *  so backtests enforce exactly the same entry guards as live trading. */
export function paperToDeskState(engine: PaperEngine, now: number): DeskStateView {
  const positions: OpenPosition[] = engine.openPositions().map((p) => ({
    mint: p.mint,
    symbol: p.symbol,
    entry: p.state.entry,
    qty0: p.state.qty0,
    qty: p.state.qty,
    peak: p.state.peak,
    liq0: p.state.liq0,
    opened: p.openedAt,
    steps: p.state.steps,
    currentPrice: p.state.currentPrice,
    currentLiqUsd: p.state.currentLiqUsd,
    pnlPct: p.state.pnlPct,
    unrealizedUsd: Math.round(p.state.qty * ((p.lastPrice ?? p.state.entry) - p.state.entry) * 100) / 100,
    trailingArmed: p.state.trailingArmed,
    hoursOpen: p.state.hoursOpen,
    priceStale: p.exitFailed,
    lastPriceAt: p.lastObservedAt ?? undefined,
    priceSource: 'backtest-replay',
    costBasisUsd: p.state.costBasisUsd,
    realizedPnlUsd: p.state.realizedPnlUsd,
    feesPaidUsd: p.state.feesPaidUsd,
  }));
  const trades: TradeRecord[] = engine.fills
    .map((f) => ({
      time: fmtTime(f.at),
      mint: f.mint,
      symbol: f.symbol,
      action: (f.side === 'buy' ? 'open' : f.isClose ? 'close' : 'partial') as TradeRecord['action'],
      usd: f.netUsd,
      pnl: f.side === 'buy' ? 0 : f.realizedPnlUsd,
      reason: f.reason,
      _at: f.at,
    }))
    .sort((a, b) => b._at - a._at)
    .map(({ _at, ...rest }) => rest);
  return { positions, trades, now };
}

function closedSummaries(engine: PaperEngine): ClosedPositionSummary[] {
  return engine.closedPositions.map((p) => ({
    positionId: p.id,
    mint: p.mint,
    symbol: p.symbol,
    realizedPnlUsd: p.state.realizedPnlUsd,
    openedAt: p.openedAt,
    closedAt: p.closedAt ?? p.openedAt,
  }));
}

function metricsFor(
  engine: PaperEngine,
  startingCapitalUsd: number,
  range: { from: number; to: number } | null,
): MetricsInput {
  const inRange = (at: number): boolean => !range || (at >= range.from && at < range.to);
  return {
    startingCapitalUsd,
    fills: engine.fills.filter((f) => inRange(f.at)),
    closedPositions: closedSummaries(engine).filter((p) => inRange(p.closedAt)),
    openPositions: range
      ? []
      : engine.openPositions().map((p) => ({
          positionId: p.id,
          realizedPnlUsd: p.state.realizedPnlUsd,
          unrealizedPnlUsd:
            Math.round((p.state.qty * (p.lastPrice ?? p.state.entry) - p.state.costBasisUsd) * 100) / 100,
        })),
    equityCurve: [], // filled by caller where relevant
  };
}

export function runBacktest(dataset: BacktestDataset, cfg: BacktestRunConfig): BacktestRunResult {
  if (!dataset || (dataset.dataClass !== 'historical' && dataset.dataClass !== 'synthetic')) {
    throw new Error('backtest dataset must declare dataClass "historical" or "synthetic" — unlabeled data is not replayed');
  }
  if (!dataset.label) throw new Error('backtest dataset must carry a label');
  const tradingConfig: TradingConfig = cfg.tradingConfig ?? defaultTradingConfig();
  const policy = cfg.policy ?? verifiedPassPolicy;
  const policyName = cfg.policyName ?? 'verifiedPassPolicy';
  const startingCapitalUsd = cfg.startingCapitalUsd ?? tradingConfig.risk.startingEquityUsd;

  const observations = [...dataset.observations].sort((a, b) => a.at - b.at);
  const verifications = [...(dataset.verifications ?? [])].sort((a, b) => a.at - b.at);
  const from = cfg.from ?? (observations.length > 0 ? observations[0].at : 0);
  const to = cfg.to ?? (observations.length > 0 ? observations[observations.length - 1].at : 0);

  const byMintAt = new Map<string, BacktestObservation>();
  const key = (mint: string, at: number): string => `${mint}@${at}`;
  for (const obs of observations) byMintAt.set(key(obs.mint, obs.at), obs);
  const timeline = [...new Set(observations.map((o) => o.at))]
    .filter((t) => t >= from && t <= to)
    .sort((a, b) => a - b);
  const mintsAt = new Map<number, string[]>();
  for (const obs of observations) {
    if (obs.at < from || obs.at > to) continue;
    const list = mintsAt.get(obs.at) ?? [];
    list.push(obs.mint);
    mintsAt.set(obs.at, list);
  }

  const engine = new PaperEngine(tradingConfig, { startingCapitalUsd });
  const notes: string[] = [];
  const equityCurve: Array<{ at: number; equityUsd: number }> = [];

  for (const t of timeline) {
    // 1) Exit evaluation / marking for positions observed at t.
    for (const mint of mintsAt.get(t) ?? []) {
      const positionId = engine.openByMint.get(mint);
      if (!positionId) continue;
      const position = engine.positions.get(positionId)!;
      const obs = byMintAt.get(key(mint, t))!;
      engine.evaluateExits(position, {
        mint,
        at: t,
        priceUsd: obs.priceUsd,
        liquidityUsd: obs.liquidityUsd,
        buys1h: obs.buys1h ?? null,
        sells1h: obs.sells1h ?? null,
        source: dataset.label,
      });
    }
    // 2) Positions with no observation at t whose last mark is stale: exit
    //    evaluation fails safely (flagged, still open) — same as live.
    for (const position of engine.openPositions()) {
      if ((mintsAt.get(t) ?? []).includes(position.mint)) continue;
      const lastSeen = position.lastObservedAt ?? position.openedAt;
      if (t - lastSeen > tradingConfig.risk.stalePriceMaxAgeMs && !position.exitFailed) {
        engine.evaluateExits(position, null);
        notes.push(
          `${position.symbol} (${position.mint}): no observation within the stale limit at ${fmtTime(t)} — exit evaluation failed safely, position retained`,
        );
      }
    }
    // 3) Entries: the policy sees ONLY data at or before t (frozen views).
    const ctx: EntryPolicyContext = {
      now: t,
      observations: Object.freeze(observations.filter((o) => o.at <= t).map((o) => Object.freeze({ ...o }))),
      verifications: Object.freeze(verifications.filter((v) => v.at <= t).map((v) => Object.freeze({ ...v }))),
      openMints: Object.freeze(engine.openPositions().map((p) => p.mint)),
      closedMints: Object.freeze(engine.closedPositions.map((p) => p.mint)),
      config: tradingConfig,
    };
    const candidates = policy(ctx);
    for (const candidate of candidates) {
      const obs = byMintAt.get(key(candidate.mint, t));
      if (!obs) {
        notes.push(`${candidate.mint}: policy candidate skipped at ${fmtTime(t)} — no observation at decision time`);
        continue;
      }
      const guard = evaluateEntryGuards(candidate.mint, paperToDeskState(engine, t), tradingConfig);
      if (guard.blocked) {
        notes.push(`${candidate.mint}: entry blocked at ${fmtTime(t)} — ${guard.reason}`);
        continue;
      }
      const result = engine.executeEntry({
        mint: candidate.mint,
        symbol: candidate.symbol ?? obs.symbol ?? candidate.mint.slice(0, 6).toUpperCase(),
        usd: candidate.usd ?? tradingConfig.ticketUsd,
        observation: {
          mint: candidate.mint,
          at: t,
          priceUsd: obs.priceUsd,
          liquidityUsd: obs.liquidityUsd,
          buys1h: obs.buys1h ?? null,
          sells1h: obs.sells1h ?? null,
          source: dataset.label,
        },
        idempotencyKey: `bt:${cfg.runId}:${candidate.mint}:${t}`,
        at: t,
      });
      if (result.status === 'rejected') {
        notes.push(`${candidate.mint}: entry rejected at ${fmtTime(t)} — ${result.reason}`);
      }
    }
    // 4) Equity mark from last observed prices only.
    equityCurve.push({ at: t, equityUsd: engine.equityUsd() });
  }

  const overallInput = metricsFor(engine, startingCapitalUsd, null);
  overallInput.equityCurve = equityCurve;
  const metrics = computeMetrics(overallInput);

  const periods: PeriodResult[] = [];
  if (cfg.trainEnd !== undefined) {
    const boundaries: Array<{ period: PeriodResult['period']; from: number; to: number }> = [
      { period: 'train', from, to: cfg.trainEnd },
      ...(cfg.optimizeEnd !== undefined
        ? [{ period: 'optimize' as const, from: cfg.trainEnd, to: cfg.optimizeEnd }]
        : []),
      { period: 'out_of_sample', from: cfg.optimizeEnd ?? cfg.trainEnd, to },
    ];
    for (const b of boundaries) {
      const input = metricsFor(engine, startingCapitalUsd, b);
      input.equityCurve = equityCurve.filter((p) => p.at >= b.from && p.at < b.to);
      periods.push({ period: b.period, from: b.from, to: b.to, metrics: computeMetrics(input) });
    }
  }

  return {
    id: cfg.runId,
    createdAt: cfg.createdAt,
    datasetLabel: dataset.label,
    dataClass: dataset.dataClass,
    config: {
      from,
      to,
      trainEnd: cfg.trainEnd ?? null,
      optimizeEnd: cfg.optimizeEnd ?? null,
      startingCapitalUsd,
      policyName,
      tradingConfigVersion: tradingConfig.configVersion,
      tradingConfigHash: tradingConfig.configHash,
    },
    metrics,
    periods,
    fills: engine.fills,
    equityCurve,
    notes,
  };
}
