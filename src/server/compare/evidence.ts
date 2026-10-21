// Evidence reconstruction (Phase 11): turn a dataset's recorded
// verification snapshots back into the ProviderRecords the live pipeline
// consumes, so the A/B/C/D strategy variants re-derive verdicts and re-run
// the governor / bridge / judge stages over EXACTLY the evidence that was
// recorded — never over values invented at replay time.
//
// Discipline:
//  - Field-by-field normalization mirrors the market-data parsers: a field
//    that is missing or mistyped in the record is "not reported" (null),
//    never a favorable default.
//  - A snapshot whose evidence leg is explicitly null reconstructs a failed
//    provider record (data null + recorded error) — the INELIGIBLE path.
//  - A snapshot with NO recorded pool falls back to the latest dataset
//    observation at or before the snapshot time (price / liquidity / flow
//    are recorded facts of the dataset); fields the observation does not
//    carry (pool age, 24h change, volume) stay null.
//  - `fetchedAt` on reconstructed records is the reconstruction time: the
//    pipeline computes evidence age against wall-clock now, and a replayed
//    decision is made "now" over evidence that was fresh at its snapshot
//    time. The snapshot time itself is preserved in the provenance string
//    and in the decision table, so nothing about the record is hidden.

import type { ProviderRecord } from '../marketdata/types';
import type { RugcheckTokenData } from '../marketdata/rugcheck';
import type { DexPoolData, DexscreenerTokenData } from '../marketdata/dexscreener';
import { verifyFromRecords } from '../verification/verify';
import type { VerificationReport } from '../verification/types';
import type { TradingConfig } from '../risk/config';
import type { BacktestDataset, BacktestObservation, VerificationSnapshot } from '../backtest/types';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const strArray = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null;

/** Normalize a recorded rugcheck payload. Returns null only when the
 *  record itself is absent/null (provider returned nothing). */
export function normalizeRug(raw: unknown, mint: string): RugcheckTokenData | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const authority = (knownKey: string, valueKey: string): { known: boolean; value: string | null } => {
    const known = r[knownKey];
    if (typeof known !== 'boolean') return { known: false, value: null };
    return { known, value: str(r[valueKey]) };
  };
  const mintAuth = authority('mintAuthorityKnown', 'mintAuthority');
  const freezeAuth = authority('freezeAuthorityKnown', 'freezeAuthority');
  return {
    mint: str(r.mint) ?? mint,
    symbol: str(r.symbol),
    name: str(r.name),
    rugged: bool(r.rugged),
    riskScore: num(r.riskScore),
    dangerFlags: strArray(r.dangerFlags),
    warnFlags: strArray(r.warnFlags),
    mintAuthorityKnown: mintAuth.known,
    mintAuthority: mintAuth.value,
    freezeAuthorityKnown: freezeAuth.known,
    freezeAuthority: freezeAuth.value,
    lpLockedPct: num(r.lpLockedPct),
    lpMarketCount: num(r.lpMarketCount) ?? 0,
    top10Pct: num(r.top10Pct),
    topHoldersSeen: num(r.topHoldersSeen) ?? 0,
    devPct: num(r.devPct),
    insiderHolders: num(r.insiderHolders),
    graphInsiders: num(r.graphInsiders),
    holders: num(r.holders),
    supply: num(r.supply),
  };
}

/** Normalize a recorded pool payload. Null when the record says no pool. */
export function normalizePool(raw: unknown): DexPoolData | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  return {
    pairAddress: str(p.pairAddress),
    dexId: str(p.dexId),
    symbol: str(p.symbol),
    priceUsd: num(p.priceUsd),
    liquidityUsd: num(p.liquidityUsd),
    pairCreatedAt: num(p.pairCreatedAt),
    ageMin: num(p.ageMin),
    buys1h: num(p.buys1h),
    sells1h: num(p.sells1h),
    volumeH1: num(p.volumeH1),
    priceChangeH24: num(p.priceChangeH24),
    volumeH24: num(p.volumeH24),
    url: str(p.url),
  };
}

export function latestObservationAt(
  dataset: BacktestDataset,
  mint: string,
  at: number,
): BacktestObservation | null {
  let best: BacktestObservation | null = null;
  for (const obs of dataset.observations) {
    if (obs.mint !== mint || obs.at > at) continue;
    if (!best || obs.at >= best.at) best = obs;
  }
  return best;
}

/** Build a pool from a recorded observation when the snapshot preserved no
 *  pool payload: only the fields an observation actually carries. */
function poolFromObservation(obs: BacktestObservation): DexPoolData {
  return {
    pairAddress: null,
    dexId: null,
    symbol: obs.symbol ?? null,
    priceUsd: obs.priceUsd,
    liquidityUsd: obs.liquidityUsd,
    pairCreatedAt: null,
    ageMin: null,
    buys1h: obs.buys1h ?? null,
    sells1h: obs.sells1h ?? null,
    volumeH1: null,
    priceChangeH24: null,
    volumeH24: null,
    url: null,
  };
}

export interface ReconstructedEvidence {
  rug: ProviderRecord<RugcheckTokenData>;
  dex: ProviderRecord<DexscreenerTokenData>;
  /** Where the pool came from: the recorded payload, an observation
   *  fallback, or no pool was recorded at all. */
  poolSource: 'recorded' | 'observation' | 'none';
}

export function recordsForSnapshot(
  dataset: BacktestDataset,
  snapshot: VerificationSnapshot,
): ReconstructedEvidence {
  const ev = snapshot.evidence;
  const provenance = `comparison-replay:${dataset.label}@${new Date(snapshot.at).toISOString()}`;
  const fetchedAt = Date.now();

  const rugIssues = ev?.rugIssues ?? [];
  let rugData: RugcheckTokenData | null = null;
  let rugError: string | undefined;
  if (ev && ev.rug !== undefined) {
    rugData = ev.rug === null ? null : normalizeRug(ev.rug, snapshot.mint);
    if (rugData === null) rugError = 'recorded rugcheck evidence is empty (provider returned nothing)';
  } else {
    rugError = 'no rugcheck evidence recorded in this dataset';
  }
  const rug: ProviderRecord<RugcheckTokenData> = {
    provider: 'rugcheck',
    dataClass: dataset.dataClass,
    subject: snapshot.mint,
    fetchedAt,
    freshness: 'unknown',
    validation: { ok: rugIssues.length === 0 && rugData !== null, issues: rugIssues },
    provenance,
    data: rugData,
    ...(rugError ? { error: rugError } : {}),
  };

  const dexIssues = ev?.dexIssues ?? [];
  let pool: DexPoolData | null = null;
  let poolSource: ReconstructedEvidence['poolSource'] = 'none';
  if (ev && ev.pool !== undefined) {
    pool = ev.pool === null ? null : normalizePool(ev.pool);
    poolSource = pool ? 'recorded' : 'none';
  } else {
    const obs = latestObservationAt(dataset, snapshot.mint, snapshot.at);
    if (obs) {
      pool = poolFromObservation(obs);
      poolSource = 'observation';
    }
  }
  const dex: ProviderRecord<DexscreenerTokenData> = {
    provider: 'dexscreener',
    dataClass: dataset.dataClass,
    subject: snapshot.mint,
    fetchedAt,
    freshness: 'unknown',
    validation: { ok: dexIssues.length === 0, issues: dexIssues },
    provenance,
    data: { pairCount: pool ? 1 : 0, pool },
  };

  return { rug, dex, poolSource };
}

/** Re-derive the deterministic verdict from the recorded evidence with the
 *  desk's real verifier. On faithfully recorded datasets this reproduces
 *  the snapshot's recorded verdict exactly; the comparison service reports
 *  any divergence instead of hiding it. */
export function verifyRecorded(
  dataset: BacktestDataset,
  snapshot: VerificationSnapshot,
  config: TradingConfig,
): { report: VerificationReport; reconstructed: ReconstructedEvidence } {
  const reconstructed = recordsForSnapshot(dataset, snapshot);
  const report = verifyFromRecords(snapshot.mint, reconstructed.rug, reconstructed.dex, config.facts, config.ticketUsd);
  return { report, reconstructed };
}
