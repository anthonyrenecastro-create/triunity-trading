// Strategy variants (Phase 11): the A/B/C/D ablation ladder over one
// recorded dataset. All four variants share the backtest runner, the paper
// engine, the exit rules and the desk's entry guards — the ONLY thing that
// differs is the decision layer that turns a recorded verification snapshot
// into an entry decision:
//
//   A  deterministic Trade 01 screening only. Recorded PASS = candidate.
//      No AI stage exists; the desk risk governor's entry guards (limits,
//      cooldown, exposure — shared by every variant) are the only filter.
//   B  A + the intelligence judgment used AS-IS: the deterministic fixture
//      judge's raw confidence must clear the config's minConfidence. No
//      governor adjustment of any kind.
//   C  B + Parabolic Bridge features feeding the judge, with the Euler
//      Governor's evidence cap applied: below the evidence-sufficiency
//      floor the token is INELIGIBLE; otherwise the judge's confidence is
//      multiplied by the governor's influence factor before the gate.
//   D  full Triunity: the desk's real pipeline (runPipeline) with the
//      fixture judge behind the provider interface — verification is
//      re-derived from the recorded evidence, and the recommendation is
//      whatever the real final risk gate returns (slippage gate, provider
//      status handling, check-14 derivation included).
//
// Structural invariant, shared by B/C/D and inherited from the pipeline:
// the judge is only ever consulted after a PASS. On a recorded REJECTED or
// INELIGIBLE snapshot every variant returns SKIP without invoking the
// judge — an AI score, however favorable, cannot override a deterministic
// rejection. Variant D gets this from the pipeline's control flow; B and C
// check the recorded verdict before scoring, by construction here.

import { runEulerGovernor, MIN_EVIDENCE_SUFFICIENCY, type EvidenceMeta } from '../pipeline/eulerGovernor';
import { runParabolicBridge } from '../pipeline/parabolicBridge';
import { runPipeline } from '../pipeline/pipeline';
import type { TradingConfig } from '../risk/config';
import type { BacktestDataset, EntryPolicy, VerificationSnapshot } from '../backtest/types';
import { recordsForSnapshot, verifyRecorded } from './evidence';
import { FixtureScoringProvider, scoreFixtureEvidence } from './fixtureJudge';

export type VariantId = 'A' | 'B' | 'C' | 'D';
export const VARIANT_IDS: VariantId[] = ['A', 'B', 'C', 'D'];

export const VARIANT_DESCRIPTIONS: Record<VariantId, string> = {
  A: 'Deterministic Trade 01 screening only (recorded verdict decides; no AI stage)',
  B: 'Deterministic screening + fixture-judge confidence used as-is (no governor adjustment)',
  C: 'Deterministic screening + Bridge/Governor: evidence-sufficiency floor and governor confidence cap over the fixture judge',
  D: 'Full Triunity pipeline (real risk gate) with the fixture judge as the intelligence provider',
};

export interface VariantDecision {
  mint: string;
  /** Snapshot time (ms epoch) the decision belongs to. */
  at: number;
  variant: VariantId;
  recordedVerdict: VerificationSnapshot['verdict'];
  /** Verdict re-derived from the recorded evidence by the real verifier.
   *  Null for variant A, which by definition does not re-derive. */
  rederivedVerdict: VerificationSnapshot['verdict'] | null;
  action: 'BUY' | 'SKIP';
  reasonCode: string;
  reason: string;
  /** The fixture judge's own confidence (B/C/D after a PASS; null when the
   *  judge was never invoked or the variant has no judge). */
  providerConfidence: number | null;
  /** Confidence after the variant's adjustments — what the gate compared
   *  against minConfidence. Equals the raw confidence for A and B. */
  effectiveConfidence: number | null;
  evidenceSufficiency: number | null;
  detail: Record<string, unknown>;
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

function deterministicSkip(
  variant: VariantId,
  snap: VerificationSnapshot,
  rederived: VerificationSnapshot['verdict'] | null,
): VariantDecision {
  const rejected = snap.verdict === 'REJECTED';
  return {
    mint: snap.mint,
    at: snap.at,
    variant,
    recordedVerdict: snap.verdict,
    rederivedVerdict: rederived,
    action: 'SKIP',
    reasonCode: rejected ? 'DETERMINISTIC_REJECTION' : 'INSUFFICIENT_EVIDENCE',
    reason: rejected
      ? 'Deterministic verification rejected this token; the intelligence stage is never invoked on a rejection.'
      : 'Verification evidence was missing or failed; the token is ineligible and the intelligence stage is never invoked.',
    providerConfidence: null,
    effectiveConfidence: null,
    evidenceSufficiency: null,
    detail: { judgeInvoked: false },
  };
}

/** Evidence meta exactly as the live pipeline would build it from these
 *  reconstructed records (freshness 'unknown', evidence age ~0 at decision
 *  time), so variants C and D feed the governor identical inputs. */
function evidenceMetaFor(dataset: BacktestDataset, rugIssues: number, dexIssues: number): EvidenceMeta {
  return {
    rugIssues,
    dexIssues,
    rugDataClass: dataset.dataClass,
    dexDataClass: dataset.dataClass,
    rugFreshness: 'unknown',
    dexFreshness: 'unknown',
    oldestFetchAgeMs: 0,
  };
}

async function decideVariantD(
  dataset: BacktestDataset,
  snap: VerificationSnapshot,
  config: TradingConfig,
): Promise<VariantDecision> {
  const { rug, dex } = recordsForSnapshot(dataset, snap);
  const run = await runPipeline(
    { mint: snap.mint, source: 'direct', rug, dex, config },
    { provider: new FixtureScoringProvider() },
  );
  const rec = run.recommendation;
  const governorStage = run.stages.find((s) => s.stage === 'euler-governor');
  const sufficiency =
    typeof governorStage?.outputs.evidenceSufficiency === 'number'
      ? (governorStage.outputs.evidenceSufficiency as number)
      : null;
  return {
    mint: snap.mint,
    at: snap.at,
    variant: 'D',
    recordedVerdict: snap.verdict,
    rederivedVerdict: run.verification.verdict,
    action: rec.action,
    reasonCode: rec.reasonCode,
    reason: rec.reason,
    providerConfidence: rec.providerConfidence,
    effectiveConfidence: rec.confidence,
    evidenceSufficiency: sufficiency,
    detail: {
      check14Status: rec.check14.status,
      check14ReasonCode: rec.check14.reasonCode,
      stages: run.stages.map((s) => ({ stage: s.stage, status: s.status })),
    },
  };
}

export async function computeVariantDecisions(
  dataset: BacktestDataset,
  variant: VariantId,
  config: TradingConfig,
): Promise<VariantDecision[]> {
  const snapshots = [...(dataset.verifications ?? [])].sort((a, b) => a.at - b.at || (a.mint < b.mint ? -1 : 1));
  const decisions: VariantDecision[] = [];

  for (const snap of snapshots) {
    if (variant === 'A') {
      decisions.push(
        snap.verdict === 'PASS'
          ? {
              mint: snap.mint,
              at: snap.at,
              variant,
              recordedVerdict: snap.verdict,
              rederivedVerdict: null,
              action: 'BUY',
              reasonCode: 'DETERMINISTIC_PASS',
              reason: 'Deterministic verification PASS; variant A has no AI stage to consult.',
              providerConfidence: null,
              effectiveConfidence: null,
              evidenceSufficiency: null,
              detail: { judgeInvoked: false },
            }
          : deterministicSkip(variant, snap, null),
      );
      continue;
    }

    if (variant === 'D') {
      decisions.push(await decideVariantD(dataset, snap, config));
      continue;
    }

    // B and C: reconstruct evidence, re-derive the report, run governor +
    // bridge, score with the fixture judge. The recorded verdict gates the
    // judge: it is consulted only after a recorded PASS.
    const { report, reconstructed } = verifyRecorded(dataset, snap, config);
    if (snap.verdict !== 'PASS') {
      decisions.push(deterministicSkip(variant, snap, report.verdict));
      continue;
    }
    const rugData = reconstructed.rug.data;
    const pool = reconstructed.dex.data?.pool ?? null;
    const governor = runEulerGovernor({
      report,
      rug: rugData,
      pool,
      minLiquidityUsd: config.facts.minLiquidityUsd,
      maxTop10Pct: config.facts.maxTop10Pct,
      evidenceMeta: evidenceMetaFor(
        dataset,
        reconstructed.rug.validation.issues.length,
        reconstructed.dex.validation.issues.length,
      ),
    });
    const bridge = runParabolicBridge({ rug: rugData, pool, minLiquidityUsd: config.facts.minLiquidityUsd });
    const judge = scoreFixtureEvidence({ governor, bridge });
    const detail: Record<string, unknown> = {
      judgeInvoked: true,
      judgeComponents: judge.components,
      governor: {
        evidenceScore: governor.evidenceScore,
        momentumScore: governor.momentumScore,
        influenceFactor: governor.influenceFactor,
        contradictions: governor.contradictions.map((c) => c.code),
      },
      bridge: bridge.features,
      poolSource: reconstructed.poolSource,
    };

    if (variant === 'B') {
      if (judge.recommendation !== 'BUY') {
        decisions.push({
          mint: snap.mint, at: snap.at, variant, recordedVerdict: snap.verdict,
          rederivedVerdict: report.verdict, action: 'SKIP', reasonCode: 'AI_ASSESSMENT_SKIP',
          reason: judge.narrative, providerConfidence: judge.confidence,
          effectiveConfidence: judge.confidence, evidenceSufficiency: governor.evidenceSufficiency, detail,
        });
      } else if (judge.confidence < config.minConfidence) {
        decisions.push({
          mint: snap.mint, at: snap.at, variant, recordedVerdict: snap.verdict,
          rederivedVerdict: report.verdict, action: 'SKIP', reasonCode: 'LOW_CONFIDENCE',
          reason: `Fixture-judge confidence ${judge.confidence} (used as-is) is below the minimum ${config.minConfidence}.`,
          providerConfidence: judge.confidence, effectiveConfidence: judge.confidence,
          evidenceSufficiency: governor.evidenceSufficiency, detail,
        });
      } else {
        decisions.push({
          mint: snap.mint, at: snap.at, variant, recordedVerdict: snap.verdict,
          rederivedVerdict: report.verdict, action: 'BUY', reasonCode: 'AI_ASSESSMENT_BUY',
          reason: judge.narrative, providerConfidence: judge.confidence,
          effectiveConfidence: judge.confidence, evidenceSufficiency: governor.evidenceSufficiency, detail,
        });
      }
      continue;
    }

    // Variant C: the governor's evidence discipline applies.
    const effective = round3(judge.confidence * governor.influenceFactor);
    if (governor.evidenceSufficiency < MIN_EVIDENCE_SUFFICIENCY) {
      decisions.push({
        mint: snap.mint, at: snap.at, variant, recordedVerdict: snap.verdict,
        rederivedVerdict: report.verdict, action: 'SKIP', reasonCode: 'INSUFFICIENT_EVIDENCE',
        reason: `Evidence sufficiency ${governor.evidenceSufficiency} is below the ${MIN_EVIDENCE_SUFFICIENCY} floor for an AI-assisted decision.`,
        providerConfidence: judge.confidence, effectiveConfidence: effective,
        evidenceSufficiency: governor.evidenceSufficiency, detail,
      });
    } else if (judge.recommendation !== 'BUY') {
      decisions.push({
        mint: snap.mint, at: snap.at, variant, recordedVerdict: snap.verdict,
        rederivedVerdict: report.verdict, action: 'SKIP', reasonCode: 'AI_ASSESSMENT_SKIP',
        reason: judge.narrative, providerConfidence: judge.confidence,
        effectiveConfidence: effective, evidenceSufficiency: governor.evidenceSufficiency, detail,
      });
    } else if (effective < config.minConfidence) {
      decisions.push({
        mint: snap.mint, at: snap.at, variant, recordedVerdict: snap.verdict,
        rederivedVerdict: report.verdict, action: 'SKIP', reasonCode: 'LOW_CONFIDENCE',
        reason: `Fixture-judge confidence ${judge.confidence} capped by governor influence ${governor.influenceFactor} gives ${effective}, below the minimum ${config.minConfidence}.`,
        providerConfidence: judge.confidence, effectiveConfidence: effective,
        evidenceSufficiency: governor.evidenceSufficiency, detail,
      });
    } else {
      decisions.push({
        mint: snap.mint, at: snap.at, variant, recordedVerdict: snap.verdict,
        rederivedVerdict: report.verdict, action: 'BUY', reasonCode: 'AI_ASSESSMENT_BUY',
        reason: judge.narrative, providerConfidence: judge.confidence,
        effectiveConfidence: effective, evidenceSufficiency: governor.evidenceSufficiency, detail,
      });
    }
  }

  return decisions;
}

/** Entry policy for the shared backtest runner: at decision time t, the
 *  latest decision at or before t for each mint governs — the same
 *  "latest recorded verdict" semantics as the desk's default policy, so a
 *  decision can never leak backward in time. */
export function decisionPolicy(decisions: VariantDecision[]): EntryPolicy {
  const byMint = new Map<string, VariantDecision[]>();
  for (const d of decisions) {
    const list = byMint.get(d.mint) ?? [];
    list.push(d);
    byMint.set(d.mint, list);
  }
  for (const list of byMint.values()) list.sort((a, b) => a.at - b.at);
  return (ctx) => {
    const out: Array<{ mint: string; usd?: number }> = [];
    for (const [mint, list] of byMint) {
      let latest: VariantDecision | null = null;
      for (const d of list) {
        if (d.at <= ctx.now) latest = d;
        else break;
      }
      if (latest && latest.action === 'BUY' && !ctx.openMints.includes(mint)) {
        out.push({ mint, usd: ctx.config.ticketUsd });
      }
    }
    return out;
  };
}
