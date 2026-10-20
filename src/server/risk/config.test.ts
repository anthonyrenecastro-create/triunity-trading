import { describe, it, expect } from 'vitest';
import {
  defaultTradingConfig, mergeTradingConfig, configHashOf, canonicalStringify,
  DEFAULT_TRADING_CONFIG_BODY, CONFIG_SCHEMA_VERSION,
} from './config';

describe('versioned trading config (Phase 4)', () => {
  it('carries the Trade 01 experimental defaults, unchanged', () => {
    const cfg = defaultTradingConfig();
    expect(cfg.ticketUsd).toBe(25);
    expect(cfg.maxOpen).toBe(4);
    expect(cfg.maxEntriesPerDay).toBe(6);
    expect(cfg.dailyLossHaltUsd).toBe(50);
    expect(cfg.cooldownHours).toBe(24);
    expect(cfg.minConfidence).toBe(0.7);
    expect(cfg.facts.minLiquidityUsd).toBe(30000);
    expect(cfg.facts.minLpLockedPct).toBe(90);
    expect(cfg.facts.maxTop10Pct).toBe(30);
    expect(cfg.facts.maxDevPct).toBe(5);
    expect(cfg.facts.minAgeMin).toBe(30);
    expect(cfg.facts.maxAgeHours).toBe(72);
    expect(cfg.facts.maxRiskScore).toBe(40);
    expect(cfg.exit.stopPct).toBe(-35);
    expect(cfg.exit.ladder).toEqual([
      [100, 0.5],
      [200, 0.25],
    ]);
    expect(cfg.exit.trailPct).toBe(30);
    expect(cfg.exit.timeStopHours).toBe(6);
    expect(cfg.exit.timeStopMinPct).toBe(20);
    expect(cfg.exit.liqDropPct).toBe(40);
  });

  it('has a semver version and a content hash that matches its body', () => {
    const cfg = defaultTradingConfig();
    expect(cfg.configVersion).toBe(CONFIG_SCHEMA_VERSION);
    expect(cfg.configVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(cfg.configHash).toBe(configHashOf(DEFAULT_TRADING_CONFIG_BODY));
    expect(cfg.configHash).toHaveLength(16);
  });

  it('hash is content-derived: same content, same hash, regardless of key order', () => {
    const a = configHashOf(DEFAULT_TRADING_CONFIG_BODY);
    const reorder = (v: any): any => {
      if (Array.isArray(v)) return v.map(reorder);
      if (v && typeof v === 'object') {
        return Object.fromEntries(Object.entries(v).reverse().map(([k, val]) => [k, reorder(val)]));
      }
      return v;
    };
    const shuffled = reorder(JSON.parse(JSON.stringify(DEFAULT_TRADING_CONFIG_BODY)));
    expect(canonicalStringify(shuffled)).toBe(canonicalStringify(DEFAULT_TRADING_CONFIG_BODY));
    expect(configHashOf(shuffled)).toBe(a);
  });

  it('any parameter change produces a new hash; the version stays the schema release', () => {
    const base = defaultTradingConfig();
    const changed = mergeTradingConfig(base, { ticketUsd: 50 });
    expect(changed.ticketUsd).toBe(50);
    expect(changed.configHash).not.toBe(base.configHash);
    expect(changed.configVersion).toBe(base.configVersion);
    // Untouched parameters are preserved by the merge.
    expect(changed.maxOpen).toBe(base.maxOpen);
    expect(changed.facts).toEqual(base.facts);
    expect(changed.risk).toEqual(base.risk);
  });

  it('nested partial updates merge deeply (facts / exit / risk)', () => {
    const base = defaultTradingConfig();
    const changed = mergeTradingConfig(base, {
      facts: { ...base.facts, maxRiskScore: 30 },
      risk: { ...base.risk, consecutiveLossHalt: 5 },
    });
    expect(changed.facts.maxRiskScore).toBe(30);
    expect(changed.facts.minLiquidityUsd).toBe(30000);
    expect(changed.risk.consecutiveLossHalt).toBe(5);
    expect(changed.risk.feePct).toBe(base.risk.feePct);
    expect(changed.configHash).not.toBe(base.configHash);
  });
});
