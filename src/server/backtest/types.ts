// Backtesting types (Phase 6). A backtest replays RECORDED market
// observations in chronological order. Datasets must declare their data
// class: 'historical' (recorded from real providers) or 'synthetic'
// (invented fixtures — always labeled, never presented as production
// statistics). Unlabeled data is rejected by the loader, not assumed.

import type { TradingConfig } from '../risk/config';
import type { PaperFill } from '../paper/engine';
import type { BacktestMetrics } from './metrics';

export type BacktestDataClass = 'historical' | 'synthetic';

export interface BacktestObservation {
  mint: string;
  symbol?: string;
  /** ms epoch. */
  at: number;
  priceUsd: number | null;
  liquidityUsd: number | null;
  buys1h?: number | null;
  sells1h?: number | null;
}

/** A recorded deterministic-verification outcome for a mint at a time.
 *  Policies may only ever see snapshots with at <= decision time. */
export interface VerificationSnapshot {
  mint: string;
  at: number;
  verdict: 'PASS' | 'REJECTED' | 'INELIGIBLE';
  /** The recorded provider evidence the verdict was computed from (Phase 11).
   *  Carrying the payloads — not just the verdict — is what lets the A/B/C/D
   *  comparison re-derive the verdict and re-run the governor/bridge/judge
   *  stages over exactly the evidence the desk saw. Absent evidence is NOT
   *  defaulted: variants that need it score the token as unevaluable. */
  evidence?: SnapshotEvidence;
}

/** Recorded provider payloads behind a verification snapshot. `rug`/`pool`
 *  are the parsed provider payloads (same shapes the live desk consumes);
 *  null means the provider returned nothing for that leg (the recorded
 *  failure that produced an INELIGIBLE verdict). Issue lists are the
 *  recorded payload-validation issues from the original fetch. */
export interface SnapshotEvidence {
  rug?: import('../marketdata/rugcheck').RugcheckTokenData | null;
  pool?: import('../marketdata/dexscreener').DexPoolData | null;
  rugIssues?: string[];
  dexIssues?: string[];
}

export interface BacktestDataset {
  label: string;
  dataClass: BacktestDataClass;
  observations: BacktestObservation[];
  verifications?: VerificationSnapshot[];
}

/** What an entry policy is allowed to see at decision time t: ONLY data
 *  with timestamps <= t. The runner builds this view from the recorded
 *  stream; there is no accessor for future data, which is what makes the
 *  no-look-ahead guarantee structural rather than conventional. */
export interface EntryPolicyContext {
  now: number;
  observations: ReadonlyArray<Readonly<BacktestObservation>>;
  verifications: ReadonlyArray<Readonly<VerificationSnapshot>>;
  openMints: ReadonlyArray<string>;
  closedMints: ReadonlyArray<string>;
  config: TradingConfig;
}

export interface EntryCandidate {
  mint: string;
  symbol?: string;
  /** Defaults to the config ticket size. */
  usd?: number;
}

export type EntryPolicy = (ctx: EntryPolicyContext) => EntryCandidate[];

export interface BacktestRunConfig {
  /** Run identity — supplied by the caller so stored runs are addressable. */
  runId: string;
  createdAt: string;
  startingCapitalUsd?: number;
  from?: number;
  to?: number;
  /** Period boundaries (ms epoch). Declared, never inferred: fills are
   *  attributed to the period containing their timestamp; positions are
   *  carried across boundaries (state is continuous). */
  trainEnd?: number;
  optimizeEnd?: number;
  tradingConfig?: TradingConfig;
  policy?: EntryPolicy;
  policyName?: string;
}

export interface PeriodResult {
  period: 'train' | 'optimize' | 'out_of_sample';
  from: number;
  to: number;
  metrics: BacktestMetrics;
}

export interface BacktestRunResult {
  id: string;
  createdAt: string;
  datasetLabel: string;
  dataClass: BacktestDataClass;
  config: {
    from: number;
    to: number;
    trainEnd: number | null;
    optimizeEnd: number | null;
    startingCapitalUsd: number;
    policyName: string;
    tradingConfigVersion: string;
    tradingConfigHash: string;
  };
  metrics: BacktestMetrics;
  periods: PeriodResult[];
  fills: PaperFill[];
  equityCurve: Array<{ at: number; equityUsd: number }>;
  notes: string[];
}
