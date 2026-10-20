// Phase 9 job facade: enablement decision, the desk's job definitions, and
// the control surface used by the API routes.
//
// Enablement (TRIUNITY_JOBS_ENABLED):
//   'true'/'false' — explicit override, always honored.
//   unset (default) — ON when persistence is PostgreSQL, OFF in ephemeral
//     mode. Rationale: durable scheduling needs the ledger. In ephemeral
//     mode every restart wipes job_runs, so slot claims can't be honored
//     across restarts and run history would silently vanish — scheduling
//     that pretends to be durable but isn't. An explicit 'true' still
//     forces jobs on (runs are then recorded in-process only).
//
// Provider citizenship: DexScreener/Rugcheck are keyless public APIs. The
// jobs reuse the engine's cached/single-flight fetch paths where they
// exist, run at conservative intervals, and failed runs back off inside
// the scheduler instead of hammering.

import { getRepository } from '../db/persist';
import type { JobRunRecord } from '../db/repository';
import {
  generateEveningReport, getTradingConfig, getTradingStatus, runScan, runWatcherCycle,
} from '../tradingEngine';
import { fetchDexscreenerQuote } from '../marketdata/dexscreener';
import { fetchRugcheckReport } from '../marketdata/rugcheck';
import { JobScheduler, type JobRuntimeStatus } from './scheduler';
import {
  detectExitConditionAlerts, detectLiquidityAlerts, detectRiskBreachAlerts,
  detectScreeningAlerts, detectStaleAlerts, emitAlert, emitDetected,
} from './alerts';

export interface JobsStatusInfo {
  enabled: boolean;
  reason: string;
  persistenceMode: 'postgres' | 'ephemeral';
  jobs: JobRuntimeStatus[];
}

const SOL_MINT = 'So11111111111111111111111111111111111111112';
const MINUTE = 60_000;

function envInterval(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 1000 ? Math.floor(v) : fallback;
}

export function jobsEnabledDecision(persistenceMode: 'postgres' | 'ephemeral'): { enabled: boolean; reason: string } {
  const raw = (process.env.TRIUNITY_JOBS_ENABLED || '').trim().toLowerCase();
  if (raw === 'true' || raw === '1' || raw === 'on' || raw === 'yes') {
    return { enabled: true, reason: 'TRIUNITY_JOBS_ENABLED explicitly enabled' };
  }
  if (raw === 'false' || raw === '0' || raw === 'off' || raw === 'no') {
    return { enabled: false, reason: 'TRIUNITY_JOBS_ENABLED explicitly disabled' };
  }
  if (persistenceMode === 'postgres') {
    return {
      enabled: true,
      reason: 'default: DATABASE_URL is set — durable scheduling against the PostgreSQL ledger (job_runs claims survive restarts)',
    };
  }
  return {
    enabled: false,
    reason: 'default: ephemeral persistence (no DATABASE_URL) — durable scheduling needs the ledger, so jobs stay OFF; set TRIUNITY_JOBS_ENABLED=true to force in-process scheduling',
  };
}

let scheduler: JobScheduler | null = null;
let enabledFlag = false;
let enableReason = 'jobs not initialized';
let initPromise: Promise<JobsStatusInfo> | null = null;
let activeBreaches = new Set<string>();

function registerJobs(s: JobScheduler): void {
  s.register({
    name: 'discovery-scan',
    intervalMs: envInterval('TRIUNITY_JOB_SCAN_MS', 30 * MINUTE),
    run: async () => {
      const results = await runScan();
      const alerts = emitDetected(detectScreeningAlerts(results));
      return {
        scanned: results.length,
        buys: results.filter((r) => r.verdict === 'BUY').length,
        rejected: results.filter((r) => r.verification?.verdict === 'REJECTED').length,
        ineligible: results.filter((r) => r.verification?.verdict === 'INELIGIBLE').length,
        synthetic: results.filter((r) => r.synthetic).length,
        alertsEmitted: alerts.length,
      };
    },
  });

  s.register({
    name: 'position-monitoring',
    intervalMs: envInterval('TRIUNITY_JOB_MONITOR_MS', 10 * MINUTE),
    run: async () => {
      const before = getTradingStatus();
      const beforeMints = new Set(before.positions.map((p) => p.mint));
      const events = await runWatcherCycle();
      const after = getTradingStatus();
      const cfg = getTradingConfig();

      const detected = [
        ...detectLiquidityAlerts(after.positions, cfg.exit.liqDropPct),
        ...detectStaleAlerts(after.positions),
        ...detectExitConditionAlerts({ tradesBefore: 0, tradesAfter: [], watcherEvents: events }),
      ];
      // Positions that disappeared during the cycle were closed by rules.
      for (const mint of beforeMints) {
        if (!after.positions.some((p) => p.mint === mint)) {
          detected.push({
            kind: 'exit_condition',
            severity: 'info',
            mint,
            detail: 'Position closed by exit rules during monitoring cycle',
            data: { closedDuringMonitoring: true },
          });
        }
      }
      const alerts = emitDetected(detected);
      return {
        positionsChecked: before.positions.length,
        watcherEvents: events.length,
        closed: [...beforeMints].filter((m) => !after.positions.some((p) => p.mint === m)),
        alertsEmitted: alerts.length,
      };
    },
  });

  s.register({
    name: 'daily-report',
    intervalMs: envInterval('TRIUNITY_JOB_REPORT_TICK_MS', 60 * MINUTE),
    // Once per UTC day regardless of tick cadence: the slot key is the day.
    slotKey: (nowMs) => `daily-report:${new Date(nowMs).toISOString().slice(0, 10)}`,
    slotStart: (nowMs) => {
      const d = new Date(nowMs);
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    },
    run: async () => {
      const report = generateEveningReport();
      return {
        day: report.day,
        checkedCount: report.checkedCount,
        boughtCount: report.boughtCount,
        openCount: report.openCount,
        realizedPnlToday: report.realizedPnlToday,
      };
    },
  });

  s.register({
    name: 'provider-health',
    intervalMs: envInterval('TRIUNITY_JOB_HEALTH_MS', 15 * MINUTE),
    run: async () => {
      const probe = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<{ ok: boolean; ms: number; error?: string }> => {
        const started = Date.now();
        try {
          const v = await fn();
          return { ok: ok(v), ms: Date.now() - started };
        } catch (err) {
          return { ok: false, ms: Date.now() - started, error: err instanceof Error ? err.message : String(err) };
        }
      };
      const [dex, rug] = await Promise.all([
        probe(() => fetchDexscreenerQuote(SOL_MINT), (q) => q.priceUsd !== null),
        probe(() => fetchRugcheckReport(SOL_MINT), (r) => r.data !== null),
      ]);
      const detail = {
        dexscreener: dex,
        rugcheck: rug,
        degraded: !(dex.ok && rug.ok),
      };
      if (!dex.ok && !rug.ok) {
        emitAlert({
          kind: 'market_data_unavailable',
          severity: 'critical',
          detail: 'Both market-data providers are unreachable (DexScreener quote and Rugcheck report failed for the SOL probe) — checks fail closed and positions freeze at last verified prices',
          data: detail as unknown as Record<string, unknown>,
        });
        throw new Error('provider-health: DexScreener and Rugcheck both unreachable');
      }
      if (detail.degraded) {
        emitAlert({
          kind: 'market_data_unavailable',
          severity: 'warning',
          detail: `One market-data provider is degraded: DexScreener ${dex.ok ? 'ok' : 'FAILING'}, Rugcheck ${rug.ok ? 'ok' : 'FAILING'}`,
          data: detail as unknown as Record<string, unknown>,
        });
      }
      return detail as unknown as Record<string, unknown>;
    },
  });

  s.register({
    name: 'risk-check',
    intervalMs: envInterval('TRIUNITY_JOB_RISK_MS', 10 * MINUTE),
    run: async () => {
      const status = getTradingStatus();
      const cfg = getTradingConfig();
      const { alerts, active } = detectRiskBreachAlerts(
        {
          risk: status.risk,
          todayPnl: status.todayPnl,
          isHalted: status.limitsStatus.isHalted,
          consecutiveLossLimit: cfg.risk.consecutiveLossHalt,
        },
        activeBreaches,
      );
      activeBreaches = active;
      const emitted = emitDetected(alerts);
      return {
        activeBreaches: [...active],
        alertsEmitted: emitted.length,
        equityUsd: status.risk.equityUsd,
        exposureUsd: status.risk.exposureUsd,
      };
    },
  });
}

/** Initialize (once) and start the scheduler when enabled. Never throws. */
export function initJobs(): Promise<JobsStatusInfo> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const repo = getRepository();
      const decision = jobsEnabledDecision(repo.mode);
      enableReason = decision.reason;
      if (!decision.enabled) {
        enabledFlag = false;
        return await getJobsStatus();
      }
      scheduler = new JobScheduler(repo, {
        onJobFailure: (info) => {
          emitAlert({
            kind: 'job_failure',
            severity: 'critical',
            detail: `Job ${info.jobName} failed after ${info.attempts} attempt(s): ${info.error}`,
            data: { runId: info.runId, attempts: info.attempts },
          });
        },
      });
      registerJobs(scheduler);
      scheduler.start();
      enabledFlag = true;
      console.log(`[jobs] scheduler started (${enableReason})`);
    } catch (err) {
      enabledFlag = false;
      enableReason = `scheduler failed to start: ${err instanceof Error ? err.message : String(err)}`;
      console.error('[jobs] failed to start scheduler:', err);
    }
    return await getJobsStatus();
  })();
  return initPromise;
}

export async function getJobsStatus(): Promise<JobsStatusInfo> {
  const repo = getRepository();
  return {
    enabled: enabledFlag,
    reason: enableReason,
    persistenceMode: repo.mode,
    jobs: scheduler ? await scheduler.status() : [],
  };
}

export async function listJobRuns(jobName?: string, limit = 50): Promise<JobRunRecord[]> {
  return getRepository().listJobRuns({ jobName, limit });
}

export async function triggerJob(name: string): Promise<JobRunRecord> {
  if (!scheduler) throw new Error('Job scheduler is not enabled on this server.');
  return scheduler.trigger(name);
}

export function pauseJob(name: string): boolean {
  return scheduler ? scheduler.pause(name) : false;
}

export function resumeJob(name: string): boolean {
  return scheduler ? scheduler.resume(name) : false;
}

export function jobExists(name: string): boolean {
  return scheduler ? scheduler.hasJob(name) : false;
}

/** Stop the scheduler and reset the facade (graceful shutdown / tests). */
export function shutdownJobs(): void {
  scheduler?.stop();
  scheduler = null;
  enabledFlag = false;
  enableReason = 'jobs not initialized';
  initPromise = null;
  activeBreaches = new Set<string>();
}
