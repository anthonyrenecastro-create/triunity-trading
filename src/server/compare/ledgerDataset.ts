// Recorded-historical dataset assembly (Phase 11): build a replayable
// 'historical' dataset from the desk ledger's own market_observations and
// verification_reports — the observations the desk actually recorded while
// checking live tokens, paired with the verdicts it actually returned.
//
// Sufficiency is gated, not assumed. A mint qualifies only with a real
// price series (>= MIN_OBSERVATIONS recorded dexscreener observations
// spanning >= MIN_SPAN_MS) and at least one recorded verification report;
// the dataset assembles only with >= MIN_MINTS qualifying mints. Rows the
// ledger marks synthetic (preset fixtures, smoke traffic) are excluded —
// a "historical" dataset built from invented rows would be fabrication.
// When the gate fails, the assembler returns the dataset as null plus the
// exact reasons, and callers surface them instead of a dataset.

import type { BookRepository, DatasetSourceRows } from '../db/repository';
import type { BacktestDataset, BacktestObservation, VerificationSnapshot } from '../backtest/types';
import { normalizePool, normalizeRug } from './evidence';

export const MIN_OBSERVATIONS_PER_MINT = 4;
export const MIN_SPAN_MS = 2 * 3600_000;
export const MIN_MINTS = 2;
/** Recorded provider payloads pair with a verification report when they
 *  were fetched within this window of the check. */
export const EVIDENCE_PAIRING_WINDOW_MS = 15 * 60_000;

export interface AssemblyOutcome {
  dataset: BacktestDataset | null;
  reasons: string[];
  stats: {
    observationRows: number;
    syntheticRowsExcluded: number;
    reportRows: number;
    qualifyingMints: string[];
    rejectedMints: Array<{ mint: string; reason: string }>;
  };
}

export function assembleFromRows(rows: DatasetSourceRows): AssemblyOutcome {
  const reasons: string[] = [];
  const real = rows.observations.filter((o) => o.dataClass !== 'synthetic');
  const syntheticRowsExcluded = rows.observations.length - real.length;

  const byMint = new Map<string, DatasetSourceRows['observations']>();
  for (const o of real) {
    const list = byMint.get(o.subject) ?? [];
    list.push(o);
    byMint.set(o.subject, list);
  }
  const reportsByMint = new Map<string, DatasetSourceRows['reports']>();
  for (const r of rows.reports) {
    if (r.synthetic) continue;
    const list = reportsByMint.get(r.mint) ?? [];
    list.push(r);
    reportsByMint.set(r.mint, list);
  }

  const qualifyingMints: string[] = [];
  const rejectedMints: Array<{ mint: string; reason: string }> = [];
  const observations: BacktestObservation[] = [];
  const verifications: VerificationSnapshot[] = [];

  for (const [mint, mintRows] of byMint) {
    const priceRows = mintRows
      .filter((o) => o.provider === 'dexscreener' && o.priceUsd !== null)
      .sort((a, b) => a.observedAtMs - b.observedAtMs);
    const reports = (reportsByMint.get(mint) ?? []).sort((a, b) => a.checkedAtMs - b.checkedAtMs);
    if (priceRows.length < MIN_OBSERVATIONS_PER_MINT) {
      rejectedMints.push({
        mint,
        reason: `only ${priceRows.length} recorded price observation(s); ${MIN_OBSERVATIONS_PER_MINT} required`,
      });
      continue;
    }
    const span = priceRows[priceRows.length - 1].observedAtMs - priceRows[0].observedAtMs;
    if (span < MIN_SPAN_MS) {
      rejectedMints.push({
        mint,
        reason: `price series spans ${Math.round(span / 60000)}min; ${MIN_SPAN_MS / 3600000}h required`,
      });
      continue;
    }
    if (reports.length === 0) {
      rejectedMints.push({ mint, reason: 'no recorded verification reports for this mint' });
      continue;
    }
    qualifyingMints.push(mint);
    for (const o of priceRows) {
      observations.push({
        mint,
        at: o.observedAtMs,
        priceUsd: o.priceUsd,
        liquidityUsd: o.liquidityUsd,
        buys1h: o.buys1h,
        sells1h: o.sells1h,
      });
    }
    for (const report of reports) {
      const nearest = (provider: string): DatasetSourceRows['observations'][number] | null => {
        let best: DatasetSourceRows['observations'][number] | null = null;
        for (const o of mintRows) {
          if (o.provider !== provider) continue;
          if (Math.abs(o.observedAtMs - report.checkedAtMs) > EVIDENCE_PAIRING_WINDOW_MS) continue;
          if (!best || Math.abs(o.observedAtMs - report.checkedAtMs) < Math.abs(best.observedAtMs - report.checkedAtMs)) {
            best = o;
          }
        }
        return best;
      };
      const rugRow = nearest('rugcheck');
      const dexRow = nearest('dexscreener');
      verifications.push({
        mint,
        at: report.checkedAtMs,
        verdict: report.verdict,
        evidence: {
          rug: rugRow ? normalizeRug(rugRow.payload, mint) : null,
          pool: dexRow ? normalizePool((dexRow.payload as { pool?: unknown } | null)?.pool) : null,
        },
      });
    }
  }

  const stats: AssemblyOutcome['stats'] = {
    observationRows: rows.observations.length,
    syntheticRowsExcluded,
    reportRows: rows.reports.length,
    qualifyingMints,
    rejectedMints,
  };

  if (qualifyingMints.length < MIN_MINTS) {
    reasons.push(
      `recorded ledger data is insufficient for a historical dataset: ${qualifyingMints.length} mint(s) qualify, ${MIN_MINTS} required`,
    );
    for (const r of rejectedMints) reasons.push(`${r.mint}: ${r.reason}`);
    if (byMint.size === 0) reasons.push('no non-synthetic market observations are recorded in the ledger');
    return { dataset: null, reasons, stats };
  }

  observations.sort((a, b) => a.at - b.at);
  verifications.sort((a, b) => a.at - b.at);
  return {
    dataset: {
      label: 'ledger-recorded (assembled from recorded market observations + verification reports)',
      dataClass: 'historical',
      observations,
      verifications,
    },
    reasons: [],
    stats,
  };
}

export async function assembleLedgerDataset(repo: BookRepository): Promise<AssemblyOutcome> {
  return assembleFromRows(await repo.listDatasetSourceRows());
}
