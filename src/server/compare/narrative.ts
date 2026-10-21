// Comparison narrative (Phase 11): the written summary of an A/B/C/D run.
//  Every sentence is generated from the run's own numbers — dataset
//  identity, decision diffs, fills, period metrics. The generator's job is
//  to say ONLY what the evidence supports, including when that is "the
//  layers did not separate" or "the sample is too small to rank anything".
//  It never upgrades a fixture result into a performance claim.

import type { BacktestDataset, BacktestRunResult } from '../backtest/types';
import type { VariantDecision, VariantId } from './variants';
import { VARIANT_DESCRIPTIONS } from './variants';

export interface DecisionDiff {
  a: VariantId;
  b: VariantId;
  /** Snapshots where the two variants' actions differ. */
  differing: number;
  total: number;
  examples: Array<{
    mint: string;
    at: number;
    aAction: 'BUY' | 'SKIP';
    aReasonCode: string;
    bAction: 'BUY' | 'SKIP';
    bReasonCode: string;
  }>;
}

export function diffDecisions(a: VariantDecision[], b: VariantDecision[]): DecisionDiff {
  const key = (d: VariantDecision): string => `${d.mint}@${d.at}`;
  const bMap = new Map(b.map((d) => [key(d), d]));
  let differing = 0;
  const examples: DecisionDiff['examples'] = [];
  for (const da of a) {
    const db = bMap.get(key(da));
    if (!db) continue;
    if (da.action !== db.action) {
      differing += 1;
      if (examples.length < 5) {
        examples.push({
          mint: da.mint,
          at: da.at,
          aAction: da.action,
          aReasonCode: da.reasonCode,
          bAction: db.action,
          bReasonCode: db.reasonCode,
        });
      }
    }
  }
  return {
    a: a[0]?.variant ?? 'A',
    b: b[0]?.variant ?? 'B',
    differing,
    total: Math.min(a.length, b.length),
    examples,
  };
}

export interface VariantOutcome {
  variant: VariantId;
  decisions: VariantDecision[];
  result: BacktestRunResult;
}

const usd = (n: number): string => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;
const fillsKey = (r: BacktestRunResult): string =>
  JSON.stringify(r.fills.map((f) => [f.mint, f.side, f.at, f.qty, f.price, f.reason]));

function oosMetrics(r: BacktestRunResult) {
  return r.periods.find((p) => p.period === 'out_of_sample')?.metrics ?? null;
}

export function buildComparisonNarrative(args: {
  dataset: BacktestDataset;
  outcomes: VariantOutcome[];
  diffs: DecisionDiff[];
  startingCapitalUsd: number;
}): string[] {
  const { dataset, outcomes, diffs } = args;
  const lines: string[] = [];
  const mints = new Set(dataset.observations.map((o) => o.mint));
  const snapshots = dataset.verifications ?? [];
  const times = dataset.observations.map((o) => o.at);
  const windowH =
    times.length > 0 ? Math.round(((Math.max(...times) - Math.min(...times)) / 3600000) * 10) / 10 : 0;
  const first = outcomes[0]?.result;

  lines.push(
    `Dataset "${dataset.label}" (${dataset.dataClass}): ${dataset.observations.length} observations across ${mints.size} mint(s), ` +
      `${snapshots.length} recorded verification snapshot(s), ${windowH}h window. ` +
      (first
        ? `Config v${first.config.tradingConfigVersion} #${first.config.tradingConfigHash}; starting capital ${usd(args.startingCapitalUsd)}; ` +
          'fees, slippage, exit rules and entry guards identical for every variant — only the decision layer differs.'
        : ''),
  );
  if (dataset.dataClass === 'synthetic') {
    lines.push(
      'This dataset is a SYNTHETIC fixture. These numbers exercise the machinery on invented data; they are not evidence about live-market profitability, for any variant.',
    );
  }

  for (const o of outcomes) {
    const m = o.result.metrics;
    const oos = oosMetrics(o.result);
    const entries = o.result.fills.filter((f) => f.side === 'buy').length;
    lines.push(
      `Variant ${o.variant} — ${VARIANT_DESCRIPTIONS[o.variant]}: ${entries} entr${entries === 1 ? 'y' : 'ies'}, ` +
        `${m.closedPositions} closed, net realized ${usd(m.netRealizedPnlUsd)} overall` +
        (oos
          ? `; out-of-sample: ${oos.closedPositions} closed, net realized ${usd(oos.netRealizedPnlUsd)}, expectancy ${
              oos.expectancyUsd === null ? 'n/a' : usd(oos.expectancyUsd)
            } (n=${oos.closedPositions}).`
          : ' (no period boundaries were declared for this run).'),
    );
  }

  // Re-derivation divergence: recorded vs re-derived verdicts.
  const diverged: Array<{ mint: string; recorded: string; rederived: string }> = [];
  for (const o of outcomes) {
    for (const d of o.decisions) {
      if (d.rederivedVerdict && d.rederivedVerdict !== d.recordedVerdict) {
        diverged.push({ mint: d.mint, recorded: d.recordedVerdict, rederived: d.rederivedVerdict });
      }
    }
  }
  const uniqueDiverged = [...new Map(diverged.map((d) => [`${d.mint}:${d.recorded}:${d.rederived}`, d])).values()];
  if (uniqueDiverged.length > 0) {
    const ex = uniqueDiverged[0];
    lines.push(
      `Re-derivation note: on ${uniqueDiverged.length} snapshot(s) the verdict re-derived from the recorded evidence differs from the recorded verdict ` +
        `(e.g. ${ex.mint}: recorded ${ex.recorded}, re-derived ${ex.rederived}) — the dataset did not preserve the full evidence for those snapshots. ` +
        'Variants A–C follow the recorded verdict for eligibility; variant D follows the pipeline’s re-derived verdict.',
    );
  }

  const totalEntries = outcomes.reduce((a, o) => a + o.result.fills.filter((f) => f.side === 'buy').length, 0);
  if (totalEntries === 0) {
    lines.push(
      'No variant took any position: every recorded token was rejected or ineligible, and the layers agreed. ' +
        'This dataset tests discipline, not judgment — it cannot rank the decision layers.',
    );
  } else {
    const keys = outcomes.map((o) => fillsKey(o.result));
    const allIdentical = keys.every((k) => k === keys[0]);
    if (allIdentical) {
      lines.push(
        'No variant separation on this dataset: all four decision layers produced identical fills. The recorded cases did not distinguish the layers.',
      );
    } else {
      for (const diff of diffs) {
        if (diff.differing === 0) continue;
        const ex = diff.examples[0];
        lines.push(
          `Variants ${diff.a} and ${diff.b} diverged on ${diff.differing} of ${diff.total} snapshot(s)` +
            (ex
              ? ` (e.g. ${ex.mint}: ${diff.a}=${ex.aAction} [${ex.aReasonCode}] vs ${diff.b}=${ex.bAction} [${ex.bReasonCode}]).`
              : '.'),
        );
      }
      // Factual P&L ordering on the out-of-sample period, when it exists.
      const withOos = outcomes
        .map((o) => ({ variant: o.variant, oos: oosMetrics(o.result) }))
        .filter((x): x is { variant: VariantId; oos: NonNullable<ReturnType<typeof oosMetrics>> } => x.oos !== null);
      if (withOos.length === outcomes.length && withOos.length > 1) {
        const sorted = [...withOos].sort((x, y) => y.oos.netRealizedPnlUsd - x.oos.netRealizedPnlUsd);
        const best = sorted[0];
        const worst = sorted[sorted.length - 1];
        if (best.variant !== worst.variant && best.oos.netRealizedPnlUsd !== worst.oos.netRealizedPnlUsd) {
          lines.push(
            `Out-of-sample realized P&L in this replay: variant ${best.variant} finished highest (${usd(best.oos.netRealizedPnlUsd)}, n=${best.oos.closedPositions} closed) ` +
              `and variant ${worst.variant} lowest (${usd(worst.oos.netRealizedPnlUsd)}, n=${worst.oos.closedPositions} closed). ` +
              'That is an ordering of this replay’s fills, not a performance ranking.',
          );
        }
      }
    }
  }

  const maxOosClosed = Math.max(0, ...outcomes.map((o) => oosMetrics(o.result)?.closedPositions ?? 0));
  if (outcomes.some((o) => o.result.periods.length > 0) && maxOosClosed < 5) {
    lines.push(
      `Out-of-sample sample size is small (largest variant sample: n=${maxOosClosed} closed position(s)). ` +
        'No profitability claim is supported by this run; a defensible ranking needs materially more recorded out-of-sample trades.',
    );
  }

  return lines;
}
