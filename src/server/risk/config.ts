// Risk governor configuration (Phase 4): the desk's trading parameters as a
// typed, VERSIONED configuration. Every recommendation and decision record
// carries `configVersion` + `configHash`, so any historical decision can be
// reproduced against the exact parameters that produced it.
//
// - `version` identifies the config schema/defaults release (semver). It bumps
//   when this module's schema or shipped defaults change in a code release.
// - `hash` is a content hash of the full effective configuration. Any runtime
//   edit (POST /api/trading/config) produces a new hash, so two decisions made
//   under different parameter sets are always distinguishable even within one
//   schema version.
//
// Thresholds are the Trade 01 experimental defaults. They are NOT proven
// optimal and must not be silently changed — edit them deliberately, in code
// or via the config API, and the hash will say so.

import { createHash } from 'crypto';
import type { DeskConfig } from '../../types/triunity';

export interface RiskGovernorConfig {
  /** Paper account equity baseline (USD). Equity = this + all-time realized P&L. */
  startingEquityUsd: number;
  /** Equity-relative daily-loss bound (% of equity). The effective daily-loss
   *  halt is min(dailyLossHaltUsd, this % of equity) — see README. */
  dailyLossMaxPctEquity: number;
  /** Maximum total open exposure (sum of remaining qty x entry) as % of equity. */
  maxExposurePctEquity: number;
  /** Halt new entries after this many consecutive losing full closes. */
  consecutiveLossHalt: number;
  /** A held position whose last verified price is older than this (ms) makes
   *  its price stale and blocks new entries. */
  stalePriceMaxAgeMs: number;
  /** Simulated commission/fee, % of fill notional, applied to every fill. */
  feePct: number;
  /** Simulated adverse slippage, % of observed price, applied to every fill. */
  slippagePct: number;
  /** Entry fills whose estimated total slippage (configured slippage +
   *  pool-impact estimate) exceed this % are rejected. Exits are never
   *  rejected — they execute at the slipped price and flag the breach. */
  maxSlippagePct: number;
}

export interface TradingConfig extends DeskConfig {
  configVersion: string;
  configHash: string;
  risk: RiskGovernorConfig;
}

/** Semver of the config schema/defaults shipped in this build. */
export const CONFIG_SCHEMA_VERSION = '2.0.0';

export const DEFAULT_RISK_CONFIG: RiskGovernorConfig = {
  startingEquityUsd: 1000,
  dailyLossMaxPctEquity: 5,
  maxExposurePctEquity: 50,
  consecutiveLossHalt: 3,
  stalePriceMaxAgeMs: 120_000,
  feePct: 0.25,
  slippagePct: 1,
  maxSlippagePct: 5,
};

/** The Trade 01 experimental defaults (unchanged thresholds). */
export const DEFAULT_TRADING_CONFIG_BODY: Omit<TradingConfig, 'configVersion' | 'configHash'> = {
  model: 'gemini-3.8-flash',
  paper: true,
  ticketUsd: 25,
  maxOpen: 4,
  maxEntriesPerDay: 6,
  dailyLossHaltUsd: 50,
  cooldownHours: 24,
  minConfidence: 0.70,
  facts: {
    maxRiskScore: 40,
    minLpLockedPct: 90,
    maxTop10Pct: 30,
    maxDevPct: 5,
    maxInsiders: 0,
    minLiquidityUsd: 30000,
    maxTicketShare: 0.01,
    minAgeMin: 30,
    maxAgeHours: 72,
  },
  exit: {
    stopPct: -35,
    ladder: [
      [100, 0.50],
      [200, 0.25],
    ],
    trailPct: 30,
    timeStopHours: 6,
    timeStopMinPct: 20,
    liqDropPct: 40,
  },
  risk: { ...DEFAULT_RISK_CONFIG },
};

/** Deterministic JSON (sorted keys) so the hash depends only on content. */
export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`;
}

/** Content hash of a config body (everything except version/hash themselves). */
export function configHashOf(body: Omit<TradingConfig, 'configVersion' | 'configHash'>): string {
  return createHash('sha256').update(canonicalStringify(body)).digest('hex').slice(0, 16);
}

function withIdentity(body: Omit<TradingConfig, 'configVersion' | 'configHash'>): TradingConfig {
  return { ...body, configVersion: CONFIG_SCHEMA_VERSION, configHash: configHashOf(body) };
}

export function defaultTradingConfig(): TradingConfig {
  return withIdentity(structuredClone(DEFAULT_TRADING_CONFIG_BODY));
}

/** Deep-merge a partial update over a base config and re-issue its identity. */
export function mergeTradingConfig(base: TradingConfig, update: Partial<TradingConfig>): TradingConfig {
  const { configVersion: _v, configHash: _h, ...baseBody } = base;
  const body: Omit<TradingConfig, 'configVersion' | 'configHash'> = {
    ...baseBody,
    ...update,
    facts: { ...baseBody.facts, ...(update.facts || {}) },
    exit: { ...baseBody.exit, ...(update.exit || {}) },
    risk: { ...baseBody.risk, ...(update.risk || {}) },
  };
  return withIdentity(body);
}
