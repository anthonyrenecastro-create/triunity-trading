// Backtest service glue (Phase 6): run a replay, store the whole run
// (config, fills, equity curve, metrics) in the ledger, and read runs back.
// In ephemeral mode runs live in the repository's process-local map — the
// API behaves identically, the status endpoint's persistence block says the
// mode out loud.

import { randomUUID } from 'crypto';
import type { StoredBacktestRun } from '../db/repository';
import { flushPersistence, getRepository } from '../db/persist';
import { runBacktest } from './runner';
import type { BacktestDataset, BacktestRunConfig, BacktestRunResult } from './types';

export async function runAndStoreBacktest(
  dataset: BacktestDataset,
  cfg: Omit<BacktestRunConfig, 'runId' | 'createdAt'> & {
    runId?: string;
    createdAt?: string;
    /** Phase 11: comparison identity stamped on the stored run. */
    variant?: string;
    comparisonGroupId?: string;
  },
): Promise<BacktestRunResult> {
  const result = runBacktest(dataset, {
    ...cfg,
    runId: cfg.runId ?? randomUUID(),
    createdAt: cfg.createdAt ?? new Date().toISOString(),
  });
  const stored: StoredBacktestRun = {
    id: result.id,
    datasetLabel: result.datasetLabel,
    dataClass: result.dataClass,
    config: result.config,
    tradingConfigVersion: result.config.tradingConfigVersion,
    tradingConfigHash: result.config.tradingConfigHash,
    metrics: { overall: result.metrics, periods: result.periods },
    fills: result.fills,
    equityCurve: result.equityCurve,
    notes: result.notes,
    variant: cfg.variant ?? null,
    comparisonGroupId: cfg.comparisonGroupId ?? null,
  };
  const repo = getRepository();
  await repo.recordBacktestRun(stored);
  await flushPersistence();
  return result;
}

export async function getStoredBacktest(runId: string): Promise<StoredBacktestRun | null> {
  return getRepository().getBacktestRun(runId);
}

export async function listStoredBacktests(limit = 20): Promise<Array<Omit<StoredBacktestRun, 'fills' | 'equityCurve'>>> {
  return getRepository().listBacktestRuns(limit);
}
