import { describe, it, expect } from 'vitest';
import { runEulerGovernor, computeEvidenceSufficiency, MIN_EVIDENCE_SUFFICIENCY } from './eulerGovernor';
import { verifyFromRecords } from '../verification/verify';
import { baseRug, basePool, rugRecord, dexRecord, FACTS, TICKET } from '../verification/testkit';

const MINT = 'Mint111';

function reportFor(rugOver = {}, poolOver = {}) {
  return verifyFromRecords(MINT, rugRecord(baseRug(rugOver)), dexRecord(basePool(poolOver)), FACTS, TICKET);
}

function govern(rugOver = {}, poolOver = {}, meta?: any) {
  const report = reportFor(rugOver, poolOver);
  return runEulerGovernor({
    report,
    rug: baseRug(rugOver),
    pool: basePool(poolOver),
    minLiquidityUsd: FACTS.minLiquidityUsd,
    maxTop10Pct: FACTS.maxTop10Pct,
    evidenceMeta: meta,
  });
}

describe('Euler Governor (Phase 3)', () => {
  it('produces bounded Euler state, attention weights summing to 1, and baseline strategy on clean evidence', () => {
    const out = govern();
    expect(out.thetaRad).toBeGreaterThanOrEqual(0);
    expect(out.thetaRad).toBeLessThanOrEqual(Math.PI / 2);
    expect(Math.abs(out.cosTheta ** 2 + out.sinTheta ** 2 - 1)).toBeLessThan(1e-3) // outputs are rounded to 3dp for display;
    const total = Object.values(out.attention).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1, 2);
    // Balanced two-sided flow at real volume activates the organic-flow strategy.
    expect(out.activeStrategies).toContain('organic-flow');
    expect(out.contradictions).toEqual([]);
    expect(out.evidenceSufficiency).toBe(1);
    expect(out.influenceFactor).toBe(1);
  });

  it('flags momentum vs deteriorating liquidity', () => {
    const out = govern({}, { priceChangeH24: 80, liquidityUsd: 40000 });
    expect(out.contradictions.map((c) => c.code)).toContain('MOMENTUM_VS_LIQUIDITY');
    expect(out.attention.liquidity).toBeGreaterThan(0);
  });

  it('flags one-sided order flow', () => {
    const out = govern({}, { buys1h: 95, sells1h: 5 });
    expect(out.contradictions.map((c) => c.code)).toContain('ONE_SIDED_FLOW');
  });

  it('flags price moving without volume', () => {
    const out = govern({}, { priceChangeH24: 60, volumeH1: 500, liquidityUsd: 100000 });
    expect(out.contradictions.map((c) => c.code)).toContain('PRICE_VS_VOLUME');
  });

  it('flags concentration against strong momentum', () => {
    const out = govern(
      { top10Pct: 28 },
      { priceChangeH24: 60, buys1h: 90, sells1h: 10, volumeH1: 60000, liquidityUsd: 100000 },
    );
    expect(out.contradictions.map((c) => c.code)).toContain('CONCENTRATION_VS_MOMENTUM');
  });

  it('sufficiency: full PASS evidence scores 1; each provenance defect discounts it', () => {
    const report = reportFor();
    expect(computeEvidenceSufficiency(report)).toBe(1);
    const base = {
      rugIssues: 0, dexIssues: 0,
      rugDataClass: 'live' as const, dexDataClass: 'live' as const,
      rugFreshness: 'fresh' as const, dexFreshness: 'fresh' as const,
      oldestFetchAgeMs: 1000,
    };
    expect(computeEvidenceSufficiency(report, { ...base, rugFreshness: 'stale' })).toBe(0.85);
    expect(computeEvidenceSufficiency(report, { ...base, rugDataClass: 'historical', rugFreshness: 'stale' })).toBe(0.75);
    expect(computeEvidenceSufficiency(report, { ...base, rugIssues: 2, dexIssues: 1 })).toBe(0.9);
    expect(computeEvidenceSufficiency(report, { ...base, oldestFetchAgeMs: 120_000 })).toBe(0.95);
    // One provider down: 9 of 13 mandatory checks still pass on the other
    // provider's evidence (0.692). Sufficiency alone does not block that run —
    // the pipeline's INELIGIBLE verdict short-circuit does. With BOTH
    // providers down, no mandatory check has passing evidence and sufficiency
    // collapses below the gate floor.
    const oneDown = verifyFromRecords(MINT, rugRecord(baseRug()), dexRecord(null, 'HTTP 500'), FACTS, TICKET);
    expect(computeEvidenceSufficiency(oneDown)).toBe(0.692);
    const bothDown = verifyFromRecords(MINT, rugRecord(null, 'HTTP 500'), dexRecord(null, 'HTTP 500'), FACTS, TICKET);
    expect(computeEvidenceSufficiency(bothDown)).toBeLessThan(MIN_EVIDENCE_SUFFICIENCY);
  });
});
