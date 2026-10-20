import { describe, it, expect } from 'vitest';
import { runPipeline } from './pipeline';
import type { IntelligenceProvider, IntelligenceOutput } from './providers';
import { defaultTradingConfig, mergeTradingConfig } from '../risk/config';
import { baseRug, basePool, rugRecord, dexRecord } from '../verification/testkit';
import { errorRecord } from '../marketdata/types';
import type { DexscreenerTokenData } from '../marketdata/dexscreener';

const MINT = 'PipelineMint1111111111111111111111111111111';
const cfg = defaultTradingConfig();

function socialClean(): IntelligenceOutput['social'] {
  return { status: 'assessed', verdict: 'clean', narrative: 'No coordinated promotion detected.' };
}
function socialUnavailable(): IntelligenceOutput['social'] {
  return { status: 'unavailable', verdict: null, narrative: 'No social evidence source is connected.' };
}

interface SpyProvider extends IntelligenceProvider {
  calls: number;
}

function spyProvider(output: Partial<IntelligenceOutput>): SpyProvider {
  const provider: SpyProvider = {
    name: 'spy',
    calls: 0,
    isConfigured: () => true,
    analyze: async () => {
      provider.calls += 1;
      return {
        provider: 'spy',
        status: 'ok',
        recommendation: 'BUY',
        confidence: 0.9,
        narrative: 'Verified evidence supports an entry.',
        mainRisk: 'Thin exit depth.',
        uncertainty: [],
        contradictions: [],
        social: socialClean(),
        ...output,
      } as IntelligenceOutput;
    },
  };
  return provider;
}

function run(rug: any, dex: any, provider: IntelligenceProvider, config = cfg) {
  return runPipeline(
    { mint: MINT, source: 'direct', rug, dex, config },
    { provider },
  );
}

describe('Triunity pipeline (Phase 3)', () => {
  it('structural guarantee: the AI provider is NEVER invoked on a deterministic REJECTION', async () => {
    const rug = rugRecord(baseRug());
    // Honeypot pattern: buys but zero sells -> mandatory check FAIL -> REJECTED.
    const dex = dexRecord(basePool({ buys1h: 42, sells1h: 0 }));
    const spy = spyProvider({});
    const result = await run(rug, dex, spy);

    expect(spy.calls).toBe(0);
    expect(result.recommendation.action).toBe('SKIP');
    expect(result.recommendation.eligibility).toBe('REJECTED');
    expect(result.intelligence).toBeNull();
    const intelStage = result.stages.find((s) => s.stage === 'intelligence');
    expect(intelStage?.status).toBe('skipped');
    expect(intelStage?.outputs).toMatchObject({ invoked: false });
    // Check 14 stays the pre-AI UNKNOWN placeholder; nothing fabricated a verdict.
    expect(result.verification.checks.find((c) => c.id === 14)?.status).toBe('UNKNOWN');
  });

  it('structural guarantee: the AI provider is NEVER invoked when evidence is INELIGIBLE', async () => {
    const rug = rugRecord(baseRug());
    const dexError = errorRecord<DexscreenerTokenData>(
      'dexscreener', MINT, 'test', 'DexScreener request failed with HTTP 500',
    );
    const spy = spyProvider({});
    const result = await run(rug, dexError, spy);

    expect(spy.calls).toBe(0);
    expect(result.recommendation.eligibility).toBe('INELIGIBLE');
    expect(result.recommendation.reasonCode).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('runs all seven stages in order on the pass path and records them', async () => {
    const spy = spyProvider({});
    const result = await run(rugRecord(baseRug()), dexRecord(basePool()), spy);
    expect(spy.calls).toBe(1);
    expect(result.stages.map((s) => s.stage)).toEqual([
      'discovery', 'verification', 'euler-governor', 'parabolic-bridge',
      'intelligence', 'risk-gate', 'recommendation',
    ]);
    expect(result.recommendation.action).toBe('BUY');
    expect(result.recommendation.check14.status).toBe('PASS'); // social assessed clean
    expect(result.configVersion).toBe(cfg.configVersion);
    expect(result.configHash).toBe(cfg.configHash);
  });

  it('AI cannot talk its way past the gate: provider SKIP stays SKIP', async () => {
    const spy = spyProvider({ recommendation: 'SKIP' });
    const result = await run(rugRecord(baseRug()), dexRecord(basePool()), spy);
    expect(result.recommendation.action).toBe('SKIP');
    expect(result.recommendation.reasonCode).toBe('AI_ASSESSMENT_SKIP');
    expect(result.recommendation.eligibility).toBe('ELIGIBLE');
  });

  it('provider unavailability makes the run INELIGIBLE rather than falling back to a guess', async () => {
    const spy = spyProvider({ status: 'unavailable', recommendation: null, confidence: null });
    const result = await run(rugRecord(baseRug()), dexRecord(basePool()), spy);
    expect(result.recommendation.eligibility).toBe('INELIGIBLE');
    expect(result.recommendation.reasonCode).toBe('AI_PROVIDER_UNAVAILABLE');
    expect(result.recommendation.check14.status).toBe('UNKNOWN');
    expect(result.recommendation.check14.reasonCode).toBe('AI_PROVIDER_UNAVAILABLE');
  });

  it('malformed provider output is an ERROR and fails closed (INELIGIBLE)', async () => {
    const spy = spyProvider({ status: 'error', recommendation: null, confidence: null });
    const result = await run(rugRecord(baseRug()), dexRecord(basePool()), spy);
    expect(result.recommendation.eligibility).toBe('INELIGIBLE');
    expect(result.recommendation.reasonCode).toBe('AI_PROVIDER_ERROR');
    expect(result.recommendation.check14.status).toBe('ERROR');
  });

  it('check 14 is UNKNOWN when the provider ran but no social evidence existed', async () => {
    const spy = spyProvider({ social: socialUnavailable() });
    const result = await run(rugRecord(baseRug()), dexRecord(basePool()), spy);
    expect(result.recommendation.action).toBe('BUY');
    expect(result.recommendation.check14.status).toBe('UNKNOWN');
    expect(result.recommendation.check14.reasonCode).toBe('SOCIAL_EVIDENCE_UNAVAILABLE');
  });

  it('check 14 FAILs when assessed social evidence shows coordinated promotion', async () => {
    const spy = spyProvider({
      social: { status: 'assessed', verdict: 'suspect', narrative: 'Bot-like amplification.' },
    });
    const result = await run(rugRecord(baseRug()), dexRecord(basePool()), spy);
    expect(result.recommendation.check14.status).toBe('FAIL');
    expect(result.recommendation.check14.reasonCode).toBe('SOCIAL_RISK_DETECTED');
  });

  it('raw provider confidence below the configured minimum is rejected at the gate', async () => {
    const spy = spyProvider({ confidence: 0.6 });
    const result = await run(rugRecord(baseRug()), dexRecord(basePool()), spy);
    expect(result.recommendation.action).toBe('SKIP');
    expect(result.recommendation.reasonCode).toBe('LOW_CONFIDENCE');
    expect(result.recommendation.providerConfidence).toBe(0.6);
  });

  it('stale evidence caps AI influence through the Euler Governor (sufficiency^2)', async () => {
    const rug = { ...rugRecord(baseRug()), freshness: 'stale' as const };
    const dex = { ...dexRecord(basePool()), freshness: 'stale' as const };
    const spy = spyProvider({ confidence: 0.95 });
    const result = await run(rug, dex, spy);
    const govStage = result.stages.find((s) => s.stage === 'euler-governor');
    expect(govStage?.outputs).toMatchObject({ evidenceSufficiency: 0.85, influenceFactor: 0.722 });
    // Effective confidence 0.95 * 0.722 = 0.686 < 0.70 minimum -> no entry.
    expect(result.recommendation.action).toBe('SKIP');
    expect(result.recommendation.reasonCode).toBe('LOW_CONFIDENCE');
    expect(result.recommendation.providerConfidence).toBe(0.95);
    expect(result.recommendation.confidence).toBeCloseTo(0.686, 3);
  });

  it('historical replay evidence is discounted further than stale live evidence', async () => {
    const rug = { ...rugRecord(baseRug()), freshness: 'stale' as const, dataClass: 'historical' as const };
    const dex = { ...dexRecord(basePool()), freshness: 'stale' as const, dataClass: 'historical' as const };
    const spy = spyProvider({ confidence: 1.0 });
    const result = await run(rug, dex, spy);
    const govStage = result.stages.find((s) => s.stage === 'euler-governor');
    expect(govStage?.outputs).toMatchObject({ evidenceSufficiency: 0.75 });
    expect(result.recommendation.action).toBe('SKIP');
    expect(result.recommendation.reasonCode).toBe('LOW_CONFIDENCE');
  });

  it('excessive estimated slippage is rejected at the final gate', async () => {
    const tight = mergeTradingConfig(cfg, { risk: { ...cfg.risk, maxSlippagePct: 1.01 } });
    const spy = spyProvider({ confidence: 0.95 });
    const result = await run(rugRecord(baseRug()), dexRecord(basePool()), spy, tight);
    // Estimate: 1% configured slippage + ticket/liquidity ~0.017% > 1.01% cap.
    expect(result.recommendation.action).toBe('SKIP');
    expect(result.recommendation.reasonCode).toBe('EXCESSIVE_SLIPPAGE');
  });
});
