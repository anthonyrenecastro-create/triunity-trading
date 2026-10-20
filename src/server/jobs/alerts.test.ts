// Phase 9 alert tests: pure detectors over snapshots + the emit path's
// (kind, mint) dedupe cooldown.

import { describe, it, expect, beforeEach } from 'vitest';
import {
  __resetAlertsForTests, __setAlertClockForTests, detectExitConditionAlerts,
  detectLiquidityAlerts, detectRiskBreachAlerts, detectScreeningAlerts,
  detectStaleAlerts, emitAlert, listAlerts,
} from './alerts';
import type { RiskStatus } from '../risk/governor';
import type { TokenAuditResult, TradeRecord } from '../../types/triunity';

beforeEach(() => {
  __resetAlertsForTests();
  __setAlertClockForTests(null);
});

describe('liquidity deterioration detector', () => {
  const pos = (liq0: number, currentLiqUsd: number) => ({
    mint: 'MINT1', symbol: 'TOK', liq0, currentLiqUsd,
  });

  it('critical at/above the pull threshold, warning at half, silent below', () => {
    expect(detectLiquidityAlerts([pos(100_000, 55_000)], 40)[0]?.severity).toBe('critical'); // -45%
    expect(detectLiquidityAlerts([pos(100_000, 60_000)], 40)[0]?.severity).toBe('critical'); // exactly -40%
    expect(detectLiquidityAlerts([pos(100_000, 75_000)], 40)[0]?.severity).toBe('warning'); // -25%
    expect(detectLiquidityAlerts([pos(100_000, 90_000)], 40)).toHaveLength(0); // -10%
  });

  it('never fabricates a drop when entry liquidity is unknown (liq0 = 0)', () => {
    expect(detectLiquidityAlerts([pos(0, 0)], 40)).toHaveLength(0);
  });

  it('alert carries the observed numbers', () => {
    const [a] = detectLiquidityAlerts([pos(100_000, 55_000)], 40);
    expect(a.kind).toBe('liquidity_deterioration');
    expect(a.data.dropPct).toBe(45);
    expect(a.detail).toContain('TOK');
  });
});

describe('stale / market-data detector', () => {
  it('flags stale-priced positions only', () => {
    const alerts = detectStaleAlerts([
      { mint: 'A', symbol: 'AAA', priceStale: true },
      { mint: 'B', symbol: 'BBB', priceStale: false },
    ]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].kind).toBe('market_data_unavailable');
    expect(alerts[0].mint).toBe('A');
  });
});

describe('exit-condition detector', () => {
  const closeTrade: TradeRecord = {
    time: '2026-10-20 12:00', mint: 'M', symbol: 'TOK', action: 'close', usd: 40.5, pnl: 12.25, reason: 'stop_loss',
  } as TradeRecord;

  it('reports fills executed during the cycle and live-assisted EXIT CONDITION notices', () => {
    const alerts = detectExitConditionAlerts({
      tradesBefore: 1,
      tradesAfter: [closeTrade, { ...closeTrade, action: 'open', reason: 'entry' }],
      watcherEvents: ['TOK: EXIT CONDITION (hard_stop) on live-assisted position — NO fill executed.'],
    });
    expect(alerts).toHaveLength(2);
    expect(alerts[0].kind).toBe('exit_condition');
    expect(alerts[0].severity).toBe('info');
    expect(alerts[1].severity).toBe('warning');
    expect(alerts[1].data.liveAssisted).toBe(true);
  });

  it('is quiet when nothing happened', () => {
    expect(detectExitConditionAlerts({ tradesBefore: 0, tradesAfter: [], watcherEvents: [] })).toHaveLength(0);
  });
});

describe('risk-limit breach detector (edge-triggered)', () => {
  const baseRisk: RiskStatus = {
    equityUsd: 1000, effectiveDailyLossLimitUsd: 50, consecutiveLosses: 0,
    exposureUsd: 10, maxExposureUsd: 500, stalePositionCount: 0,
    emergencyStop: { active: false, reason: null, since: null },
  };

  it('alerts when a breach newly activates, then stays quiet while it persists', () => {
    const status = {
      risk: { ...baseRisk, emergencyStop: { active: true, reason: 'manual', since: '2026-10-20T00:00:00Z' } },
      todayPnl: 0, isHalted: false, consecutiveLossLimit: 3,
    };
    const first = detectRiskBreachAlerts(status, new Set());
    expect(first.alerts).toHaveLength(1);
    expect(first.alerts[0].kind).toBe('risk_limit_breach');
    const second = detectRiskBreachAlerts(status, first.active);
    expect(second.alerts).toHaveLength(0);
  });

  it('detects the consecutive-loss halt and the daily-loss halt', () => {
    const status = {
      risk: { ...baseRisk, consecutiveLosses: 3 },
      todayPnl: -55, isHalted: true, consecutiveLossLimit: 3,
    };
    const { alerts, active } = detectRiskBreachAlerts(status, new Set());
    expect(active.has('consecutive_losses')).toBe(true);
    expect(active.has('daily_loss_halt')).toBe(true);
    expect(alerts).toHaveLength(2);
  });
});

describe('screening detector', () => {
  const result = (verdict: string, synthetic = false): TokenAuditResult => ({
    mint: `MINT-${verdict}-${Math.random()}`,
    symbol: 'TOK',
    synthetic,
    verification: { verdict },
  } as unknown as TokenAuditResult);

  it('spike of deterministic rejections -> screening_failure_spike', () => {
    const alerts = detectScreeningAlerts([result('REJECTED'), result('REJECTED'), result('REJECTED'), result('PASS')]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].kind).toBe('screening_failure_spike');
  });

  it('evidence gaps -> market_data_unavailable, and synthetic fixtures never count', () => {
    const alerts = detectScreeningAlerts([
      result('INELIGIBLE'), result('INELIGIBLE'), result('INELIGIBLE'),
      result('REJECTED', true), result('REJECTED', true), result('REJECTED', true),
    ]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].kind).toBe('market_data_unavailable');
  });

  it('below the spike threshold stays quiet', () => {
    expect(detectScreeningAlerts([result('REJECTED'), result('REJECTED')])).toHaveLength(0);
  });
});

describe('emit path + dedupe', () => {
  it('emits once per (kind, mint) inside the cooldown, then again after it', () => {
    let nowMs = 1_000_000;
    __setAlertClockForTests(() => nowMs);
    const input = { kind: 'job_failure' as const, severity: 'critical' as const, detail: 'job x failed' };
    const first = emitAlert(input);
    expect(first).not.toBeNull();
    expect(emitAlert(input)).toBeNull(); // deduped
    // A different mint is a different alert.
    expect(emitAlert({ ...input, kind: 'liquidity_deterioration', mint: 'M1' })).not.toBeNull();
    expect(emitAlert({ ...input, kind: 'liquidity_deterioration', mint: 'M1' })).toBeNull();
    nowMs += 31 * 60 * 1000; // past the 30-minute cooldown
    expect(emitAlert(input)).not.toBeNull();
    expect(listAlerts(10).length).toBeGreaterThanOrEqual(3);
  });
});
