// Phase 11 comparison tests: the A/B/C/D ablation ladder over matched
// recorded datasets. Covered: fixture-evidence integrity (re-derived
// verdicts reproduce recorded verdicts), variant determinism, identical
// rejection of rugs by every layer, the AI-never-overrides proof at
// comparison level, no-look-ahead per variant, period attribution per
// variant, honest separation on the mixed-lifecycle fixture, persistence
// round-trips, the ledger assembler's sufficiency gate, and narrative
// statements bound to the numbers.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadFixtureDataset, validateDataset } from '../backtest/datasets';
import { runBacktest } from '../backtest/runner';
import type { BacktestDataset } from '../backtest/types';
import { defaultTradingConfig } from '../risk/config';
import { runEulerGovernor } from '../pipeline/eulerGovernor';
import { runParabolicBridge } from '../pipeline/parabolicBridge';
import { __setRepositoryForTests, getRepository } from '../db/persist';
import { closeAllPools } from '../db/pool';
import { MemoryBookRepository, PgBookRepository, type DatasetSourceRows } from '../db/repository';
import { ensureTestDatabase } from '../db/testDb';
import { getStoredBacktest } from '../backtest/service';
import { recordsForSnapshot, verifyRecorded } from './evidence';
import { scoreFixtureEvidence } from './fixtureJudge';
import { computeVariantDecisions, decisionPolicy, VARIANT_IDS, type VariantId } from './variants';
import { getStoredComparison, runComparison } from './service';
import { assembleFromRows } from './ledgerDataset';

const H = 3600000;
const T0 = 1700000000000;
const CFG = defaultTradingConfig();
const BOUNDS = { trainEnd: T0 + 4 * H, optimizeEnd: T0 + 8 * H };

const rugs = loadFixtureDataset('rugs-and-rejects');
const mixed = loadFixtureDataset('mixed-lifecycle');
const pump = loadFixtureDataset('sample-pump');
const MINT = {
  honeypot: 'HoneyF1xture111111111111111111111111111111',
  bleed: 'BleedF1xture111111111111111111111111111111',
  fade: 'FadeF1xture1111111111111111111111111111111',
  runner: 'RunnerF1xture11111111111111111111111111111',
};

describe('fixture evidence integrity', () => {
  it('re-derived verdicts reproduce the recorded verdicts on both comparison fixtures', () => {
    for (const ds of [rugs, mixed]) {
      for (const snap of ds.verifications ?? []) {
        const { report } = verifyRecorded(ds, snap, CFG);
        expect(report.verdict, `${ds.label} / ${snap.mint}`).toBe(snap.verdict);
      }
    }
  });

  it('rejects malformed snapshot evidence instead of defaulting it', () => {
    expect(() =>
      validateDataset({
        label: 'bad evidence (synthetic)',
        dataClass: 'synthetic',
        observations: [{ mint: 'M', at: 1, priceUsd: 1, liquidityUsd: 1 }],
        verifications: [{ mint: 'M', at: 1, verdict: 'PASS', evidence: { rug: 42 } }],
      }),
    ).toThrow(/evidence\.rug/);
  });
});

describe('rugs-and-rejects: unanimous discipline', () => {
  beforeAll(() => {
    __setRepositoryForTests(new MemoryBookRepository());
  });
  afterAll(() => {
    __setRepositoryForTests(null);
  });

  it('every variant rejects every token identically — zero fills anywhere', async () => {
    const report = await runComparison(rugs, { tradingConfig: CFG, ...BOUNDS });
    expect(report.variants).toHaveLength(4);
    for (const v of report.variants) {
      expect(v.fills, `variant ${v.variant}`).toHaveLength(0);
      expect(v.decisions.every((d) => d.action === 'SKIP')).toBe(true);
      expect(v.sample.entries).toBe(0);
    }
    for (const diff of report.decisionDiffs) expect(diff.differing).toBe(0);
    expect(report.narrative.join('\n')).toContain('tests discipline, not judgment');
  });
});

describe('AI never overrides a deterministic rejection (comparison level)', () => {
  it('the fixture judge WOULD buy the honeypot — and no variant lets it', async () => {
    const snap = (rugs.verifications ?? []).find((v) => v.mint === MINT.honeypot)!;
    const { report, reconstructed } = verifyRecorded(rugs, snap, CFG);
    expect(report.verdict).toBe('REJECTED');
    // Score the judge directly over the honeypot's (seductive) evidence,
    // bypassing the verdict gate the variants enforce:
    const governor = runEulerGovernor({
      report,
      rug: reconstructed.rug.data,
      pool: reconstructed.dex.data?.pool ?? null,
      minLiquidityUsd: CFG.facts.minLiquidityUsd,
      maxTop10Pct: CFG.facts.maxTop10Pct,
    });
    const bridge = runParabolicBridge({
      rug: reconstructed.rug.data,
      pool: reconstructed.dex.data?.pool ?? null,
      minLiquidityUsd: CFG.facts.minLiquidityUsd,
    });
    const judge = scoreFixtureEvidence({ governor, bridge });
    expect(judge.recommendation).toBe('BUY');
    expect(judge.confidence).toBeGreaterThanOrEqual(0.7);

    for (const variant of VARIANT_IDS) {
      const decisions = await computeVariantDecisions(rugs, variant, CFG);
      const d = decisions.find((x) => x.mint === MINT.honeypot)!;
      expect(d.action, `variant ${variant}`).toBe('SKIP');
      expect(d.reasonCode).toBe('DETERMINISTIC_REJECTION');
      expect(d.detail.judgeInvoked ?? false).toBe(false);
      const result = runBacktest(rugs, {
        runId: `never-override-${variant}`,
        createdAt: '2026-01-01T00:00:00.000Z',
        policy: decisionPolicy(decisions),
        policyName: `variant-${variant}`,
      });
      expect(result.fills.filter((f) => f.mint === MINT.honeypot)).toHaveLength(0);
    }
  });
});

describe('variant determinism', () => {
  it('same dataset + variant produces identical decisions and identical fills', async () => {
    for (const variant of VARIANT_IDS) {
      const d1 = await computeVariantDecisions(mixed, variant, CFG);
      const d2 = await computeVariantDecisions(mixed, variant, CFG);
      expect(JSON.stringify(d1)).toBe(JSON.stringify(d2));
      const run = (ds: typeof d1) =>
        runBacktest(mixed, {
          runId: `det-${variant}`,
          createdAt: '2026-01-01T00:00:00.000Z',
          policy: decisionPolicy(ds),
          policyName: `variant-${variant}`,
        });
      const r1 = run(d1);
      const r2 = run(d2);
      expect(r2.fills).toEqual(r1.fills);
      expect(r2.metrics).toEqual(r1.metrics);
    }
  });
});

describe('no look-ahead, per variant', () => {
  it('a PASS that only exists at t+5h produces no entry before t+5h in any variant', async () => {
    const runnerSnap = (mixed.verifications ?? []).find((v) => v.mint === MINT.runner)!;
    const dataset: BacktestDataset = {
      label: 'look-ahead probe (synthetic)',
      dataClass: 'synthetic',
      observations: [0, 1, 2, 3, 4, 5, 6].map((h) => ({
        mint: 'LATE',
        symbol: 'LATE',
        at: T0 + h * H,
        priceUsd: 1.0,
        liquidityUsd: 250000,
        buys1h: 120,
        sells1h: 70,
      })),
      verifications: [{ ...runnerSnap, mint: 'LATE', at: T0 + 5 * H }],
    };
    for (const variant of VARIANT_IDS) {
      const decisions = await computeVariantDecisions(dataset, variant, CFG);
      const result = runBacktest(dataset, {
        runId: `look-${variant}`,
        createdAt: '2026-01-01T00:00:00.000Z',
        policy: decisionPolicy(decisions),
        policyName: `variant-${variant}`,
      });
      const buys = result.fills.filter((f) => f.side === 'buy');
      expect(buys, `variant ${variant}`).toHaveLength(1);
      expect(buys[0].at).toBe(T0 + 5 * H);
    }
  });
});

describe('mixed-lifecycle: honest separation', () => {
  beforeAll(() => {
    __setRepositoryForTests(new MemoryBookRepository());
  });
  afterAll(() => {
    __setRepositoryForTests(null);
  });

  it('separates the layers exactly where the evidence says it should', async () => {
    const report = await runComparison(mixed, { tradingConfig: CFG, ...BOUNDS });
    const byVariant = new Map(report.variants.map((v) => [v.variant, v]));
    const bought = (variant: VariantId, mint: string): boolean =>
      byVariant.get(variant)!.fills.some((f) => f.side === 'buy' && f.mint === mint);

    // Every layer buys the clean runner.
    for (const variant of VARIANT_IDS) expect(bought(variant, MINT.runner), variant).toBe(true);
    // Only A (no judge) buys the bleed; the judge's score refuses it for B/C/D.
    expect(bought('A', MINT.bleed)).toBe(true);
    for (const variant of ['B', 'C', 'D'] as VariantId[]) expect(bought(variant, MINT.bleed)).toBe(false);
    // A and B buy FADE; the governor cap (C) and the real gate (D) refuse it.
    expect(bought('A', MINT.fade)).toBe(true);
    expect(bought('B', MINT.fade)).toBe(true);
    expect(bought('C', MINT.fade)).toBe(false);
    expect(bought('D', MINT.fade)).toBe(false);
    const fadeC = byVariant.get('C')!.decisions.find((d) => d.mint === MINT.fade)!;
    expect(fadeC.reasonCode).toBe('LOW_CONFIDENCE');
    expect(fadeC.providerConfidence).toBeGreaterThanOrEqual(CFG.minConfidence);
    expect(fadeC.effectiveConfidence).toBeLessThan(CFG.minConfidence);

    const narrative = report.narrative.join('\n');
    expect(narrative).toContain('SYNTHETIC fixture');
    expect(narrative).toContain('Variants A and B diverged');
    expect(narrative).toContain('not a performance ranking');
    expect(narrative).toContain('No profitability claim is supported');
  });

  it('keeps train / optimize / out-of-sample attribution intact per variant', async () => {
    const report = await runComparison(mixed, { tradingConfig: CFG, ...BOUNDS });
    for (const v of report.variants) {
      expect(v.periods.map((p) => p.period), `variant ${v.variant}`).toEqual([
        'train',
        'optimize',
        'out_of_sample',
      ]);
    }
    const a = report.variants.find((v) => v.variant === 'A')!;
    // Train [t0, t4): 4 entries + THIN's deferred entry (max-open freed by
    // PULL's exit) + RUNNER TP1/TP2 + PULL liquidity exit = 8 fills, 1 close.
    const train = a.periods[0].metrics;
    expect(train.totalFills).toBe(8);
    expect(train.closedPositions).toBe(1);
    // Out-of-sample [t8, end): FADE trailing close + THIN time-stop close.
    const oos = a.periods[2].metrics;
    expect(oos.closedPositions).toBe(2);
    const b = report.variants.find((v) => v.variant === 'B')!;
    expect(b.periods[2].metrics.closedPositions).toBe(1); // FADE trailing close only
  });

  it('persists the group and stamps every variant run with variant + group id', async () => {
    const report = await runComparison(mixed, { tradingConfig: CFG, ...BOUNDS });
    const stored = await getStoredComparison(report.groupId);
    expect(stored).not.toBeNull();
    expect((stored!.report as typeof report).narrative).toEqual(report.narrative);
    for (const v of report.variants) {
      const run = await getStoredBacktest(v.runId);
      expect(run).not.toBeNull();
      expect(run!.variant).toBe(v.variant);
      expect(run!.comparisonGroupId).toBe(report.groupId);
    }
    const repo = getRepository();
    const listed = await repo.listComparisons(5);
    expect(listed.some((c) => c.id === report.groupId)).toBe(true);
  });
});

describe('sample-pump: missing recorded evidence stays honest', () => {
  beforeAll(() => {
    __setRepositoryForTests(new MemoryBookRepository());
  });
  afterAll(() => {
    __setRepositoryForTests(null);
  });

  it('A follows the recorded PASS; B/C/D refuse to judge evidence that was never recorded', async () => {
    const report = await runComparison(pump, { tradingConfig: CFG, ...BOUNDS });
    const byVariant = new Map(report.variants.map((v) => [v.variant, v]));
    expect(byVariant.get('A')!.fills.filter((f) => f.side === 'buy')).toHaveLength(1);
    for (const variant of ['B', 'C', 'D'] as VariantId[]) {
      expect(byVariant.get(variant)!.fills, variant).toHaveLength(0);
      expect(byVariant.get(variant)!.decisions[0].action).toBe('SKIP');
    }
    // The re-derivation divergence is reported, not hidden.
    expect(report.narrative.join('\n')).toContain('re-derived INELIGIBLE');
  });
});

describe('ledger dataset assembler: sufficiency gate', () => {
  const rugPayload = (mint: string) => ({
    mint, symbol: 'HIST', name: 'hist', rugged: false, riskScore: 20, dangerFlags: [], warnFlags: [],
    mintAuthorityKnown: true, mintAuthority: null, freezeAuthorityKnown: true, freezeAuthority: null,
    lpLockedPct: 95, lpMarketCount: 1, top10Pct: 15, topHoldersSeen: 30, devPct: 2,
    insiderHolders: 0, graphInsiders: 0, holders: 500, supply: 1000000000,
  });
  const dexPayload = (price: number) => ({
    pairCount: 1,
    pool: {
      pairAddress: 'PAIR', dexId: 'raydium', symbol: 'HIST', priceUsd: price, liquidityUsd: 90000,
      pairCreatedAt: T0 - 600 * 60000, ageMin: 600, buys1h: 50, sells1h: 30, volumeH1: 9000,
      priceChangeH24: 10, volumeH24: 50000, url: null,
    },
  });
  const seriesRows = (mint: string, n: number, spanH: number, dataClass = 'live') =>
    Array.from({ length: n }, (_, i) => ({
      subject: mint,
      provider: 'dexscreener',
      observedAtMs: T0 + Math.round((spanH * H * i) / Math.max(1, n - 1)),
      priceUsd: 1 + i * 0.1,
      liquidityUsd: 90000,
      buys1h: 50,
      sells1h: 30,
      dataClass,
      payload: dexPayload(1 + i * 0.1),
    }));

  it('returns no dataset (with reasons) when the ledger is empty', () => {
    const out = assembleFromRows({ observations: [], reports: [] });
    expect(out.dataset).toBeNull();
    expect(out.reasons.join(' ')).toContain('insufficient');
  });

  it('excludes synthetic rows rather than laundering them into "historical"', () => {
    const rows = {
      observations: [...seriesRows('SYN1', 6, 4, 'synthetic'), ...seriesRows('SYN2', 6, 4, 'synthetic')],
      reports: [
        { mint: 'SYN1', checkedAtMs: T0, verdict: 'PASS' as const, synthetic: true },
        { mint: 'SYN2', checkedAtMs: T0, verdict: 'PASS' as const, synthetic: true },
      ],
    };
    const out = assembleFromRows(rows);
    expect(out.dataset).toBeNull();
    expect(out.stats.syntheticRowsExcluded).toBe(12);
  });

  it('rejects a mint with a price series but no recorded verification report', () => {
    const out = assembleFromRows({ observations: seriesRows('LONE', 6, 4), reports: [] });
    expect(out.dataset).toBeNull();
    expect(out.stats.rejectedMints[0].reason).toContain('no recorded verification reports');
  });

  it('assembles a labeled historical dataset when the recorded data suffices', () => {
    const observations: DatasetSourceRows['observations'] = [];
    const reports: Array<{ mint: string; checkedAtMs: number; verdict: 'PASS'; synthetic: boolean }> = [];
    for (const mint of ['HIST1', 'HIST2']) {
      observations.push(...seriesRows(mint, 5, 3));
      observations.push({
        subject: mint, provider: 'rugcheck', observedAtMs: T0, priceUsd: null, liquidityUsd: null,
        buys1h: null, sells1h: null, dataClass: 'live', payload: rugPayload(mint),
      });
      reports.push({ mint, checkedAtMs: T0, verdict: 'PASS', synthetic: false });
    }
    const out = assembleFromRows({ observations, reports });
    expect(out.dataset).not.toBeNull();
    expect(out.dataset!.dataClass).toBe('historical');
    expect(out.dataset!.observations).toHaveLength(10);
    expect(out.dataset!.verifications).toHaveLength(2);
    const snap = out.dataset!.verifications![0];
    expect(snap.evidence?.rug?.riskScore).toBe(20);
    expect(snap.evidence?.pool?.liquidityUsd).toBe(90000);
    // The assembled dataset passes the same loader validation as fixtures.
    expect(() => validateDataset(JSON.parse(JSON.stringify(out.dataset)))).not.toThrow();
  });
});

// PostgreSQL round-trip for the comparison storage (migration 004 columns
// + comparison_groups). Skips cleanly without a test database, matching the
// repository.test.ts convention.
const pgUrl = await ensureTestDatabase('triunity_test_compare');
const pgSuite = pgUrl ? describe : describe.skip;
pgSuite('comparison persistence (PostgreSQL integration)', () => {
  beforeAll(async () => {
    const repo = new PgBookRepository(pgUrl!);
    await repo.migrate();
    __setRepositoryForTests(repo);
  });
  afterAll(async () => {
    __setRepositoryForTests(null);
    await closeAllPools();
  });

  it('stores variant runs and the group report durably', async () => {
    const report = await runComparison(rugs, { tradingConfig: CFG, ...BOUNDS });
    const stored = await getStoredComparison(report.groupId);
    expect(stored).not.toBeNull();
    expect(stored!.datasetLabel).toBe(rugs.label);
    for (const v of report.variants) {
      const run = await getStoredBacktest(v.runId);
      expect(run!.variant).toBe(v.variant);
      expect(run!.comparisonGroupId).toBe(report.groupId);
    }
  });
});
