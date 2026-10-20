// Intelligence pipeline (Phase 3): the staged decision service.
//
//   discovery -> verification -> euler-governor -> parabolic-bridge ->
//   intelligence -> risk-gate -> recommendation
//
// STRUCTURAL SAFETY INVARIANT: the intelligence provider is invoked only
// when the deterministic verification verdict is PASS. On REJECTED or
// INELIGIBLE the intelligence stage is recorded as 'skipped' and the
// provider object is never called — this is control flow, not a prompt
// instruction, so no model output can exist that could override a
// deterministic rejection. Governor and bridge still run on failed tokens:
// they are pure functions of the evidence and their outputs are useful
// ablation data, but they cannot change the verdict either — the risk gate
// checks deterministic eligibility before it looks at anything else.

import type { ProviderRecord } from '../marketdata/types';
import type { RugcheckTokenData } from '../marketdata/rugcheck';
import type { DexPoolData, DexscreenerTokenData } from '../marketdata/dexscreener';
import { verifyFromRecords } from '../verification/verify';
import type { CheckResult, VerificationReport } from '../verification/types';
import type { TradingConfig } from '../risk/config';
import { runEulerGovernor, MIN_EVIDENCE_SUFFICIENCY, type GovernorOutput } from './eulerGovernor';
import { runParabolicBridge, type BridgeOutput } from './parabolicBridge';
import {
  GeminiIntelligenceProvider,
  type IntelligenceInput,
  type IntelligenceOutput,
  type IntelligenceProvider,
  type SocialEvidence,
} from './providers';
import type { PipelineRun, StageRecord, TradeRecommendation } from './types';

export interface PipelineInput {
  mint: string;
  /** How the candidate arrived: direct check, scanner, or preset fixture. */
  source: 'direct' | 'scan' | 'preset-fixture';
  rug: ProviderRecord<RugcheckTokenData>;
  dex: ProviderRecord<DexscreenerTokenData>;
  config: TradingConfig;
}

export interface PipelineDeps {
  /** Intelligence provider override (tests inject spies). Defaults:
   *  FixtureIntelligenceProvider for synthetic inputs (selected by the
   *  caller), otherwise Gemini. The pipeline never silently swaps a live
   *  token onto the fixture provider — provider selection is the caller's
   *  explicit choice, recorded in the intelligence stage record. */
  provider?: IntelligenceProvider;
  socialEvidence?: SocialEvidence | null;
}

function stageRecord(
  stage: StageRecord['stage'],
  startedAt: number,
  status: StageRecord['status'],
  inputs: Record<string, unknown>,
  outputs: Record<string, unknown>,
  notes: string[],
): StageRecord {
  return {
    stage,
    status,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Math.max(0, Math.round(Date.now() - startedAt)),
    inputs,
    outputs,
    notes,
  };
}

/** Derive check 14 from the provider's structured output. Social PASS/FAIL
 *  exists only when social evidence was actually assessed; a provider that
 *  analyzed market narrative without social evidence leaves check 14
 *  UNKNOWN — the desk does not pretend a social read happened. */
export function deriveCheck14(intel: IntelligenceOutput): CheckResult {
  const base = {
    id: 14,
    name: 'Social / X Evidence (AI)',
    stage: 'judge' as const,
    mandatory: false,
    threshold: 'Verified social evidence required (copycat CA, coordinated promotion, narrative checks)',
  };
  if (intel.status === 'unavailable') {
    return {
      ...base,
      status: 'UNKNOWN',
      reasonCode: 'AI_PROVIDER_UNAVAILABLE',
      reason: intel.error || 'AI provider unavailable; social verification was not performed',
    };
  }
  if (intel.status === 'error') {
    return {
      ...base,
      status: 'ERROR',
      reasonCode: 'AI_PROVIDER_ERROR',
      reason: `AI provider error: ${intel.error || 'malformed or failed response'}; social verification was not performed`,
    };
  }
  if (intel.social.status === 'unavailable') {
    return {
      ...base,
      status: 'UNKNOWN',
      reasonCode: 'SOCIAL_EVIDENCE_UNAVAILABLE',
      reason: 'The AI stage analyzed verified market evidence, but no social evidence source is connected; social verification has not been performed',
      evidence: { provider: intel.provider },
    };
  }
  if (intel.social.verdict === 'suspect') {
    return {
      ...base,
      status: 'FAIL',
      reasonCode: 'SOCIAL_RISK_DETECTED',
      reason: `social_risk: ${intel.social.narrative}`,
      evidence: { provider: intel.provider, socialVerdict: 'suspect' },
    };
  }
  return {
    ...base,
    status: 'PASS',
    reasonCode: 'OK',
    reason: 'Social evidence assessed: no copycat or coordinated-promotion signals',
    evidence: { provider: intel.provider, socialVerdict: 'clean' },
  };
}

export async function runPipeline(input: PipelineInput, deps: PipelineDeps = {}): Promise<PipelineRun> {
  const { mint, config } = input;
  const stages: StageRecord[] = [];
  const identity = { configVersion: config.configVersion, configHash: config.configHash };

  // --- Stage 1: discovery (record how the candidate arrived) ---
  let t = Date.now();
  const synthetic = input.rug.dataClass === 'synthetic' || input.dex.dataClass === 'synthetic';
  stages.push(
    stageRecord('discovery', t, 'ok',
      { mint, source: input.source },
      {
        synthetic,
        rugcheckProvenance: input.rug.provenance,
        dexscreenerProvenance: input.dex.provenance,
      },
      synthetic ? ['Candidate is a labeled synthetic fixture, not a live discovery.'] : []),
  );

  // --- Stage 2: deterministic verification (checks 1–13 + 14 placeholder) ---
  t = Date.now();
  const report: VerificationReport = verifyFromRecords(mint, input.rug, input.dex, config.facts, config.ticketUsd);
  stages.push(
    stageRecord('verification', t, 'ok',
      { mint, facts: config.facts, ticketUsd: config.ticketUsd },
      {
        verdict: report.verdict,
        eligible: report.eligible,
        blocking: report.blocking,
        checks: report.checks.map((c) => ({ id: c.id, status: c.status, reasonCode: c.reasonCode })),
      },
      []),
  );

  const rugData = input.rug.data;
  const pool: DexPoolData | null = input.dex.data?.pool ?? null;

  // --- Stage 3: Euler Governor (pure function of the evidence) ---
  t = Date.now();
  const governor: GovernorOutput = runEulerGovernor({
    report,
    rug: rugData,
    pool,
    minLiquidityUsd: config.facts.minLiquidityUsd,
    maxTop10Pct: config.facts.maxTop10Pct,
    evidenceMeta: {
      rugIssues: input.rug.validation.issues.length,
      dexIssues: input.dex.validation.issues.length,
      rugDataClass: input.rug.dataClass,
      dexDataClass: input.dex.dataClass,
      rugFreshness: input.rug.freshness,
      dexFreshness: input.dex.freshness,
      oldestFetchAgeMs: Math.max(0, Date.now() - Math.min(input.rug.fetchedAt, input.dex.fetchedAt)),
    },
  });
  stages.push(
    stageRecord('euler-governor', t, 'ok',
      { verdict: report.verdict },
      { ...governor },
      governor.contradictions.map((c) => `${c.code} (${c.severity}): ${c.detail}`)),
  );

  // --- Stage 4: Parabolic Bridge (pure function of the evidence) ---
  t = Date.now();
  const bridge: BridgeOutput = runParabolicBridge({ rug: rugData, pool, minLiquidityUsd: config.facts.minLiquidityUsd });
  stages.push(
    stageRecord('parabolic-bridge', t, 'ok',
      { verdict: report.verdict },
      { ...bridge },
      bridge.interpretations),
  );

  // --- Stage 5: intelligence (AI) — ONLY after deterministic PASS ---
  const provider: IntelligenceProvider = deps.provider ?? new GeminiIntelligenceProvider();
  let intel: IntelligenceOutput | null = null;
  t = Date.now();
  if (report.verdict !== 'PASS') {
    stages.push(
      stageRecord('intelligence', t, 'skipped',
        { provider: provider.name },
        { invoked: false },
        [`Provider not invoked: deterministic verification verdict is ${report.verdict}. AI output cannot override a deterministic rejection or an evidence gap.`]),
    );
  } else {
    const intelInput: IntelligenceInput = {
      mint,
      symbol: rugData?.symbol ?? pool?.symbol ?? null,
      synthetic,
      verification: report,
      rug: rugData,
      pool,
      governor,
      bridge,
      socialEvidence: deps.socialEvidence ?? null,
    };
    try {
      intel = await provider.analyze(intelInput);
    } catch (err: any) {
      intel = {
        provider: provider.name,
        status: 'error',
        recommendation: null,
        confidence: null,
        narrative: '',
        mainRisk: '',
        uncertainty: [],
        contradictions: [],
        social: { status: 'unavailable', verdict: null, narrative: 'Not evaluated — provider threw.' },
        error: `provider threw: ${err?.message || String(err)}`,
      };
    }
    stages.push(
      stageRecord('intelligence', t, intel.status === 'error' ? 'error' : 'ok',
        { provider: provider.name, socialEvidenceSupplied: intelInput.socialEvidence !== null },
        {
          invoked: true,
          status: intel.status,
          recommendation: intel.recommendation,
          confidence: intel.confidence,
          narrative: intel.narrative,
          mainRisk: intel.mainRisk,
          uncertainty: intel.uncertainty,
          contradictions: intel.contradictions,
          social: intel.social,
          ...(intel.error ? { error: intel.error } : {}),
        },
        []),
    );
  }

  // --- Stage 6: final risk gate ---
  t = Date.now();
  const check14: CheckResult = intel ? deriveCheck14(intel) : report.checks.find((c) => c.id === 14)!;
  const providerConfidence = intel?.confidence ?? null;
  const effectiveConfidence =
    providerConfidence !== null ? Math.round(providerConfidence * governor.influenceFactor * 1000) / 1000 : 0;
  const liquidity = pool?.liquidityUsd ?? null;
  const ticketShare = liquidity !== null && liquidity > 0 ? config.ticketUsd / liquidity : null;
  const estimatedSlippagePct =
    ticketShare !== null ? Math.round((config.risk.slippagePct + ticketShare * 100) * 100) / 100 : null;

  let recommendation: TradeRecommendation;
  const gateNotes: string[] = [];
  if (report.verdict === 'REJECTED') {
    recommendation = {
      action: 'SKIP', eligibility: 'REJECTED', confidence: 0, providerConfidence,
      reason: report.blocking?.reason || 'Deterministic verification rejected this token',
      reasonCode: 'DETERMINISTIC_REJECTION', check14, ...identity,
    };
  } else if (report.verdict === 'INELIGIBLE') {
    recommendation = {
      action: 'SKIP', eligibility: 'INELIGIBLE', confidence: 0, providerConfidence,
      reason: report.blocking?.reason || 'Verification evidence is missing or failed',
      reasonCode: 'INSUFFICIENT_EVIDENCE', check14, ...identity,
    };
  } else if (governor.evidenceSufficiency < MIN_EVIDENCE_SUFFICIENCY) {
    recommendation = {
      action: 'SKIP', eligibility: 'INELIGIBLE', confidence: effectiveConfidence, providerConfidence,
      reason: `insufficient_evidence: evidence sufficiency ${governor.evidenceSufficiency} is below the ${MIN_EVIDENCE_SUFFICIENCY} floor for an AI-assisted decision`,
      reasonCode: 'INSUFFICIENT_EVIDENCE', check14, ...identity,
    };
  } else if (!intel || intel.status === 'unavailable') {
    recommendation = {
      action: 'SKIP', eligibility: 'INELIGIBLE', confidence: 0, providerConfidence,
      reason: intel?.error || 'AI provider unavailable; check 14 was not performed, so no BUY is possible',
      reasonCode: 'AI_PROVIDER_UNAVAILABLE', check14, ...identity,
    };
  } else if (intel.status === 'error') {
    recommendation = {
      action: 'SKIP', eligibility: 'INELIGIBLE', confidence: 0, providerConfidence,
      reason: `AI provider error (fail-closed): ${intel.error || 'malformed or failed response'}`,
      reasonCode: 'AI_PROVIDER_ERROR', check14, ...identity,
    };
  } else if (intel.recommendation !== 'BUY') {
    recommendation = {
      action: 'SKIP', eligibility: 'ELIGIBLE', confidence: effectiveConfidence, providerConfidence,
      reason: intel.narrative || 'AI assessment recommends against this token',
      reasonCode: 'AI_ASSESSMENT_SKIP', check14, ...identity,
    };
  } else if (effectiveConfidence < config.minConfidence) {
    recommendation = {
      action: 'SKIP', eligibility: 'ELIGIBLE', confidence: effectiveConfidence, providerConfidence,
      reason: `low confidence: provider confidence ${providerConfidence} capped by evidence factor ${governor.influenceFactor} gives ${effectiveConfidence}, below minimum threshold ${config.minConfidence}`,
      reasonCode: 'LOW_CONFIDENCE', check14, ...identity,
    };
  } else if (estimatedSlippagePct !== null && estimatedSlippagePct > config.risk.maxSlippagePct) {
    recommendation = {
      action: 'SKIP', eligibility: 'ELIGIBLE', confidence: effectiveConfidence, providerConfidence,
      reason: `excessive_slippage: estimated entry slippage ${estimatedSlippagePct}% (configured ${config.risk.slippagePct}% + pool impact) exceeds max ${config.risk.maxSlippagePct}%`,
      reasonCode: 'EXCESSIVE_SLIPPAGE', check14, ...identity,
    };
  } else {
    recommendation = {
      action: 'BUY', eligibility: 'ELIGIBLE', confidence: effectiveConfidence, providerConfidence,
      reason: intel.narrative || 'AI assessment supports this token',
      reasonCode: 'AI_ASSESSMENT_BUY', check14, ...identity,
    };
  }
  if (check14.status === 'UNKNOWN' && recommendation.action === 'BUY') {
    gateNotes.push('BUY issued on verified market evidence; social verification (check 14) remains UNKNOWN — no social evidence source is connected.');
  }
  stages.push(
    stageRecord('risk-gate', t, 'ok',
      {
        verdict: report.verdict,
        evidenceSufficiency: governor.evidenceSufficiency,
        influenceFactor: governor.influenceFactor,
        providerStatus: intel?.status ?? 'not-invoked',
        providerConfidence,
        minConfidence: config.minConfidence,
        estimatedSlippagePct,
        maxSlippagePct: config.risk.maxSlippagePct,
      },
      { action: recommendation.action, eligibility: recommendation.eligibility, reasonCode: recommendation.reasonCode, confidence: recommendation.confidence },
      gateNotes),
  );

  // --- Stage 7: recommendation record ---
  t = Date.now();
  const finalVerification: VerificationReport = intel
    ? { ...report, checks: report.checks.map((c) => (c.id === 14 ? check14 : c)) }
    : report;
  stages.push(
    stageRecord('recommendation', t, 'ok',
      { mint },
      { ...recommendation, check14: undefined, check14Status: check14.status, check14ReasonCode: check14.reasonCode },
      []),
  );

  return {
    mint,
    runAt: new Date().toISOString(),
    synthetic,
    ...identity,
    verification: finalVerification,
    stages,
    intelligence: intel,
    recommendation,
  };
}
