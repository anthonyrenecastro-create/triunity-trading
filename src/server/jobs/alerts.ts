// Alert generation (Phase 9). Alerts are the desk's attention surface for
// this wave — there are deliberately NO external notification channels (no
// webhooks carrying secrets). An alert is:
//   1. a persisted risk_events row (kind = 'alert:<kind>') — durable in
//      PostgreSQL mode, in-process in ephemeral mode; and
//   2. an entry in the in-process ring served by GET /api/trading/alerts
//      and merged into the trading status/report responses.
// Detectors are pure functions over before/after snapshots so they are
// unit-testable without the scheduler; the emit path dedupes per
// (kind, mint) inside a cooldown window so a persistent condition alerts
// once, not on every monitoring tick.

import { enqueuePersist } from '../db/persist';
import type { OpenPosition, TokenAuditResult, TradeRecord } from '../../types/triunity';
import type { RiskStatus } from '../risk/governor';

export type AlertKind =
  | 'screening_failure_spike'
  | 'liquidity_deterioration'
  | 'risk_limit_breach'
  | 'exit_condition'
  | 'market_data_unavailable'
  | 'job_failure';

export type AlertSeverity = 'info' | 'warning' | 'critical';

export interface AlertRecord {
  id: string;
  kind: AlertKind;
  severity: AlertSeverity;
  mint: string | null;
  detail: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export const ALERT_DEDUPE_COOLDOWN_MS = 30 * 60 * 1000;

const MAX_RING = 200;
const ring: AlertRecord[] = [];
const lastEmittedAt = new Map<string, number>();
let alertSeq = 0;
let clock: () => number = () => Date.now();

/** Test hook: inject a deterministic clock. */
export function __setAlertClockForTests(fn: (() => number) | null): void {
  clock = fn ?? (() => Date.now());
}

/** Test hook: clear ring + dedupe state. */
export function __resetAlertsForTests(): void {
  ring.length = 0;
  lastEmittedAt.clear();
}

function dedupeKey(kind: AlertKind, mint: string | null): string {
  return `${kind}:${mint ?? '-'}`;
}

/**
 * Emit an alert (persist + ring). Returns the record, or null when the same
 * (kind, mint) alert fired inside the cooldown window.
 */
export function emitAlert(input: {
  kind: AlertKind;
  severity: AlertSeverity;
  mint?: string | null;
  detail: string;
  data?: Record<string, unknown>;
  cooldownMs?: number;
}): AlertRecord | null {
  const now = clock();
  const key = dedupeKey(input.kind, input.mint ?? null);
  const cooldown = input.cooldownMs ?? ALERT_DEDUPE_COOLDOWN_MS;
  const last = lastEmittedAt.get(key);
  if (last !== undefined && now - last < cooldown) return null;
  lastEmittedAt.set(key, now);

  const record: AlertRecord = {
    id: `alert-${++alertSeq}`,
    kind: input.kind,
    severity: input.severity,
    mint: input.mint ?? null,
    detail: input.detail,
    data: input.data ?? {},
    createdAt: new Date(now).toISOString(),
  };
  ring.unshift(record);
  if (ring.length > MAX_RING) ring.length = MAX_RING;
  enqueuePersist((repo) =>
    repo.recordRiskEvent({
      kind: `alert:${input.kind}`,
      mint: input.mint ?? null,
      detail: input.detail,
      data: { severity: input.severity, ...(input.data ?? {}) },
    }),
  );
  return record;
}

export function listAlerts(limit = 25): AlertRecord[] {
  return ring.slice(0, limit);
}

// --- Pure detectors ---------------------------------------------------------

export interface LiquiditySnapshot {
  mint: string;
  symbol: string;
  liq0: number;
  currentLiqUsd: number;
}

/**
 * Liquidity deterioration on open positions: compares entry liquidity with
 * the latest observed liquidity. A drop at/above the exit-rule threshold is
 * critical (the pull-exit condition); half of it is a warning.
 */
export function detectLiquidityAlerts(
  positions: Array<Pick<OpenPosition, 'mint' | 'symbol' | 'liq0' | 'currentLiqUsd'>>,
  liqDropPct: number,
): Array<Omit<AlertRecord, 'id' | 'createdAt'>> {
  const out: Array<Omit<AlertRecord, 'id' | 'createdAt'>> = [];
  for (const p of positions) {
    if (!(p.liq0 > 0)) continue;
    const dropPct = ((p.liq0 - p.currentLiqUsd) / p.liq0) * 100;
    if (dropPct >= liqDropPct) {
      out.push({
        kind: 'liquidity_deterioration',
        severity: 'critical',
        mint: p.mint,
        detail: `${p.symbol}: liquidity down ${dropPct.toFixed(1)}% from entry ($${Math.round(p.liq0).toLocaleString()} → $${Math.round(p.currentLiqUsd).toLocaleString()}) — at/above the ${liqDropPct}% pull threshold`,
        data: { liq0: p.liq0, currentLiqUsd: p.currentLiqUsd, dropPct: Math.round(dropPct * 10) / 10, thresholdPct: liqDropPct },
      });
    } else if (dropPct >= liqDropPct / 2) {
      out.push({
        kind: 'liquidity_deterioration',
        severity: 'warning',
        mint: p.mint,
        detail: `${p.symbol}: liquidity down ${dropPct.toFixed(1)}% from entry ($${Math.round(p.liq0).toLocaleString()} → $${Math.round(p.currentLiqUsd).toLocaleString()})`,
        data: { liq0: p.liq0, currentLiqUsd: p.currentLiqUsd, dropPct: Math.round(dropPct * 10) / 10, thresholdPct: liqDropPct },
      });
    }
  }
  return out;
}

/** Positions whose live price could not be refreshed (market data gap). */
export function detectStaleAlerts(
  positions: Array<Pick<OpenPosition, 'mint' | 'symbol' | 'priceStale'>>,
): Array<Omit<AlertRecord, 'id' | 'createdAt'>> {
  return positions
    .filter((p) => p.priceStale === true)
    .map((p) => ({
      kind: 'market_data_unavailable' as const,
      severity: 'warning' as const,
      mint: p.mint,
      detail: `${p.symbol}: live price unavailable — position frozen at last verified price; exit rules not evaluated`,
      data: {},
    }));
}

/**
 * Exit conditions met: fills the watcher executed during this cycle (paper)
 * plus the EXIT CONDITION notices raised for live-assisted positions.
 */
export function detectExitConditionAlerts(input: {
  tradesBefore: number;
  tradesAfter: TradeRecord[];
  watcherEvents: string[];
}): Array<Omit<AlertRecord, 'id' | 'createdAt'>> {
  const out: Array<Omit<AlertRecord, 'id' | 'createdAt'>> = [];
  const fresh = input.tradesAfter.slice(0, Math.max(0, input.tradesAfter.length - input.tradesBefore));
  for (const t of fresh) {
    if (t.action === 'close' || t.action === 'partial') {
      out.push({
        kind: 'exit_condition',
        severity: 'info',
        mint: t.mint,
        detail: `${t.symbol}: exit executed (${t.reason}) — ${t.action}, net $${t.usd.toFixed(2)}, P&L ${t.pnl >= 0 ? '+' : ''}$${t.pnl.toFixed(2)}`,
        data: { reason: t.reason, action: t.action, netUsd: t.usd, pnl: t.pnl },
      });
    }
  }
  for (const ev of input.watcherEvents) {
    if (ev.includes('EXIT CONDITION')) {
      out.push({
        kind: 'exit_condition',
        severity: 'warning',
        mint: null,
        detail: ev,
        data: { liveAssisted: true },
      });
    }
  }
  return out;
}

/**
 * Risk-limit breaches, edge-triggered: the caller passes the set of breach
 * keys active on the previous check; only NEW breaches produce alerts.
 * Returns the alerts plus the updated active set.
 */
export function detectRiskBreachAlerts(
  status: { risk: RiskStatus; todayPnl: number; isHalted: boolean; consecutiveLossLimit: number },
  previouslyActive: Set<string>,
): { alerts: Array<Omit<AlertRecord, 'id' | 'createdAt'>>; active: Set<string> } {
  const active = new Set<string>();
  const candidates: Array<{ key: string; detail: string; data: Record<string, unknown> }> = [];
  if (status.risk.emergencyStop.active) {
    candidates.push({
      key: 'emergency_stop',
      detail: `Emergency stop is ENGAGED (${status.risk.emergencyStop.reason || 'no reason recorded'}) — all new entries blocked`,
      data: { since: status.risk.emergencyStop.since },
    });
  }
  if (status.isHalted) {
    candidates.push({
      key: 'daily_loss_halt',
      detail: `Daily loss halt: today's realized P&L $${status.todayPnl.toFixed(2)} is at/past the effective limit of $${status.risk.effectiveDailyLossLimitUsd.toFixed(2)}`,
      data: { todayPnl: status.todayPnl, limitUsd: status.risk.effectiveDailyLossLimitUsd },
    });
  }
  if (status.risk.consecutiveLosses >= status.consecutiveLossLimit) {
    candidates.push({
      key: 'consecutive_losses',
      detail: `Consecutive-loss halt: ${status.risk.consecutiveLosses} losses in a row (limit ${status.consecutiveLossLimit})`,
      data: { consecutiveLosses: status.risk.consecutiveLosses, limit: status.consecutiveLossLimit },
    });
  }
  if (status.risk.exposureUsd >= status.risk.maxExposureUsd && status.risk.maxExposureUsd > 0) {
    candidates.push({
      key: 'max_exposure',
      detail: `Exposure at the cap: $${status.risk.exposureUsd.toFixed(2)} of $${status.risk.maxExposureUsd.toFixed(2)} max`,
      data: { exposureUsd: status.risk.exposureUsd, maxExposureUsd: status.risk.maxExposureUsd },
    });
  }
  if (status.risk.stalePositionCount > 0) {
    candidates.push({
      key: 'stale_positions',
      detail: `${status.risk.stalePositionCount} open position(s) have stale prices — exit rules are frozen on them`,
      data: { stalePositionCount: status.risk.stalePositionCount },
    });
  }
  const alerts: Array<Omit<AlertRecord, 'id' | 'createdAt'>> = [];
  for (const c of candidates) {
    active.add(c.key);
    if (!previouslyActive.has(c.key)) {
      alerts.push({ kind: 'risk_limit_breach', severity: 'critical', mint: null, detail: c.detail, data: c.data });
    }
  }
  return { alerts, active };
}

/**
 * Screening outcomes of one scan: a spike of deterministic REJECTIONS is a
 * screening-failure spike (the funnel is seeing rugs); a scan dominated by
 * INELIGIBLE results means provider evidence is missing — market data
 * trouble, not token quality.
 */
export function detectScreeningAlerts(
  results: TokenAuditResult[],
  spikeThreshold = 3,
): Array<Omit<AlertRecord, 'id' | 'createdAt'>> {
  const real = results.filter((r) => !r.synthetic);
  if (real.length === 0) return [];
  const rejected = real.filter((r) => r.verification?.verdict === 'REJECTED');
  const ineligible = real.filter((r) => r.verification?.verdict === 'INELIGIBLE');
  const out: Array<Omit<AlertRecord, 'id' | 'createdAt'>> = [];
  if (rejected.length >= spikeThreshold) {
    out.push({
      kind: 'screening_failure_spike',
      severity: 'warning',
      mint: null,
      detail: `Screening spike: ${rejected.length} of ${real.length} scanned tokens were REJECTED by deterministic verification in one scan (${rejected.map((r) => r.symbol).join(', ')})`,
      data: { rejected: rejected.length, scanned: real.length, mints: rejected.map((r) => r.mint) },
    });
  }
  if (ineligible.length >= spikeThreshold) {
    out.push({
      kind: 'market_data_unavailable',
      severity: 'warning',
      mint: null,
      detail: `Market-data gap: ${ineligible.length} of ${real.length} scanned tokens were INELIGIBLE — provider evidence missing or failed (fail-closed, not traded)`,
      data: { ineligible: ineligible.length, scanned: real.length, mints: ineligible.map((r) => r.mint) },
    });
  }
  return out;
}

/** Convenience: emit every detector-produced alert through the dedupe path. */
export function emitDetected(alerts: Array<Omit<AlertRecord, 'id' | 'createdAt'>>): AlertRecord[] {
  const emitted: AlertRecord[] = [];
  for (const a of alerts) {
    const rec = emitAlert(a);
    if (rec) emitted.push(rec);
  }
  return emitted;
}
