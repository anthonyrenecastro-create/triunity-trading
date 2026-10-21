// Comparison service (Phase 11): run the A/B/C/D variants over one dataset
// through the shared backtest runner, persist every variant run (stamped
// with its variant + group id) and the group report, and read groups back.
//
// Matched conditions are the whole point: same dataset, same window, same
// declared period boundaries, same trading config, same starting capital —
// and inside the runner, the same paper engine, exit rules and entry
// guards. Only the decision layer differs, so any separation in the output
// is attributable to the layer, not to the harness.

import { randomUUID } from 'crypto';
import type { StoredComparison } from '../db/repository';
import { flushPersistence, getRepository } from '../db/persist';
import { runAndStoreBacktest } from '../backtest/service';
import type { BacktestDataset } from '../backtest/types';
import type { BacktestMetrics } from '../backtest/metrics';
import type { PeriodResult } from '../backtest/types';
import type { PaperFill } from '../paper/engine';
import { defaultTradingConfig, type TradingConfig } from '../risk/config';
import {
  computeVariantDecisions,
  decisionPolicy,
  VARIANT_DESCRIPTIONS,
  VARIANT_IDS,
  type VariantDecision,
  type VariantId,
} from './variants';
import { buildComparisonNarrative, diffDecisions, type DecisionDiff, type VariantOutcome } from './narrative';

export interface ComparisonRequest {
  startingCapitalUsd?: number;
  from?: number;
  to?: number;
  trainEnd?: number;
  optimizeEnd?: number;
  tradingConfig?: TradingConfig;
  variants?: VariantId[];
  groupId?: string;
  createdAt?: string;
}

export interface ComparisonVariantReport {
  variant: VariantId;
  description: string;
  runId: string;
  decisions: VariantDecision[];
  metrics: BacktestMetrics;
  periods: PeriodResult[];
  fills: PaperFill[];
  sample: { entries: number; closedPositions: number; totalFills: number };
}

export interface ComparisonReport {
  groupId: string;
  createdAt: string;
  dataset: {
    label: string;
    dataClass: 'historical' | 'synthetic';
    observations: number;
    mints: number;
    snapshots: number;
    from: number;
    to: number;
  };
  config: {
    tradingConfigVersion: string;
    tradingConfigHash: string;
    startingCapitalUsd: number;
    trainEnd: number | null;
    optimizeEnd: number | null;
  };
  variants: ComparisonVariantReport[];
  decisionDiffs: DecisionDiff[];
  narrative: string[];
}

export async function runComparison(
  dataset: BacktestDataset,
  req: ComparisonRequest = {},
): Promise<ComparisonReport> {
  if (!dataset || (dataset.dataClass !== 'historical' && dataset.dataClass !== 'synthetic')) {
    throw new Error('comparison dataset must declare dataClass "historical" or "synthetic"');
  }
  const config = req.tradingConfig ?? defaultTradingConfig();
  const groupId = req.groupId ?? randomUUID();
  const createdAt = req.createdAt ?? new Date().toISOString();
  const variants = req.variants ?? VARIANT_IDS;
  const startingCapitalUsd = req.startingCapitalUsd ?? config.risk.startingEquityUsd;

  const outcomes: VariantOutcome[] = [];
  const variantReports: ComparisonVariantReport[] = [];
  for (const variant of variants) {
    const decisions = await computeVariantDecisions(dataset, variant, config);
    const result = await runAndStoreBacktest(dataset, {
      runId: randomUUID(),
      createdAt,
      startingCapitalUsd: req.startingCapitalUsd,
      from: req.from,
      to: req.to,
      trainEnd: req.trainEnd,
      optimizeEnd: req.optimizeEnd,
      tradingConfig: config,
      policy: decisionPolicy(decisions),
      policyName: `triunity-variant-${variant}`,
      variant,
      comparisonGroupId: groupId,
    });
    outcomes.push({ variant, decisions, result });
    variantReports.push({
      variant,
      description: VARIANT_DESCRIPTIONS[variant],
      runId: result.id,
      decisions,
      metrics: result.metrics,
      periods: result.periods,
      fills: result.fills,
      sample: {
        entries: result.fills.filter((f) => f.side === 'buy').length,
        closedPositions: result.metrics.closedPositions,
        totalFills: result.fills.length,
      },
    });
  }

  const diffs: DecisionDiff[] = [];
  for (let i = 0; i < outcomes.length; i++) {
    for (let j = i + 1; j < outcomes.length; j++) {
      diffs.push(diffDecisions(outcomes[i].decisions, outcomes[j].decisions));
    }
  }

  const narrative = buildComparisonNarrative({ dataset, outcomes, diffs, startingCapitalUsd });
  const times = dataset.observations.map((o) => o.at);
  const report: ComparisonReport = {
    groupId,
    createdAt,
    dataset: {
      label: dataset.label,
      dataClass: dataset.dataClass,
      observations: dataset.observations.length,
      mints: new Set(dataset.observations.map((o) => o.mint)).size,
      snapshots: (dataset.verifications ?? []).length,
      from: times.length > 0 ? Math.min(...times) : 0,
      to: times.length > 0 ? Math.max(...times) : 0,
    },
    config: {
      tradingConfigVersion: config.configVersion,
      tradingConfigHash: config.configHash,
      startingCapitalUsd,
      trainEnd: req.trainEnd ?? null,
      optimizeEnd: req.optimizeEnd ?? null,
    },
    variants: variantReports,
    decisionDiffs: diffs,
    narrative,
  };

  const repo = getRepository();
  await repo.recordComparison({
    id: groupId,
    createdAt,
    datasetLabel: dataset.label,
    dataClass: dataset.dataClass,
    config: report.config,
    report,
  });
  await flushPersistence();
  return report;
}

export async function getStoredComparison(groupId: string): Promise<StoredComparison | null> {
  return getRepository().getComparison(groupId);
}

export async function listStoredComparisons(
  limit = 20,
): Promise<Array<Omit<StoredComparison, 'report'>>> {
  return getRepository().listComparisons(limit);
}
