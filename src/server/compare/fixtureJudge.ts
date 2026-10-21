// Fixture intelligence (Phase 11): the deterministic stand-in for the AI
// judge used by the A/B/C/D comparison. Live model calls are not
// reproducible, so variants B, C and D all read the SAME fixed scoring
// function over the recorded evidence — the only thing that differs
// between the variants is what the desk does with the score (raw, in B;
// governor-capped, in C; through the real pipeline risk gate, in D).
//
// The formula is fixed and documented here; it is a test instrument, not a
// trading signal anyone validated:
//   confidence = weighted mean over the components that are actually
//   computable from the recorded evidence —
//     0.45 x governor evidence score   (verified safety quality)
//     0.35 x governor momentum score   (flow / price pressure)
//     0.10 x bridge focus alignment    (structure/flow agreement)
//     0.10 x (1 - bridge divergence)   (plane disagreement penalty)
//   Components whose inputs were never recorded are DROPPED and the
//   weights renormalize over what remains — a missing component is never
//   replaced with a favorable value. When nothing is computable the
//   confidence is 0. BUY requires confidence >= 0.70, the same bar the
//   desk's judge prompt sets for a live model.
// Social assessment is always 'unavailable': no social evidence source is
// connected, and a fixture must not pretend otherwise (check 14 stays
// UNKNOWN, exactly as in production).

import type { GovernorOutput } from '../pipeline/eulerGovernor';
import type { BridgeOutput } from '../pipeline/parabolicBridge';
import type { IntelligenceInput, IntelligenceOutput, IntelligenceProvider } from '../pipeline/providers';

export const FIXTURE_JUDGE_BUY_THRESHOLD = 0.7;

export interface FixtureJudgeScore {
  recommendation: 'BUY' | 'SKIP';
  confidence: number;
  narrative: string;
  mainRisk: string;
  uncertainty: string[];
  contradictions: string[];
  /** Components that entered the score, with the weights actually used
   *  after renormalization. Kept on the decision record so the score is
   *  auditable, not just asserted. */
  components: Record<string, { value: number; weight: number }>;
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

export function scoreFixtureEvidence(input: {
  governor: GovernorOutput;
  bridge: BridgeOutput;
}): FixtureJudgeScore {
  const { governor, bridge } = input;
  const parts: Array<{ key: string; value: number | null; weight: number }> = [
    { key: 'evidenceScore', value: governor.evidenceScore, weight: 0.45 },
    { key: 'momentumScore', value: governor.momentumScore, weight: 0.35 },
    { key: 'focusAlignment', value: bridge.features.focusAlignment, weight: 0.1 },
    {
      key: 'planeAgreement',
      value: bridge.features.divergence === null ? null : 1 - bridge.features.divergence,
      weight: 0.1,
    },
  ];
  const present = parts.filter((p): p is { key: string; value: number; weight: number } => p.value !== null);
  const uncertainty: string[] = [];
  for (const p of parts) {
    if (p.value === null) uncertainty.push(`fixture judge: ${p.key} not computable from the recorded evidence (excluded, not defaulted)`);
  }
  const weightTotal = present.reduce((a, p) => a + p.weight, 0);
  const confidence =
    weightTotal > 0
      ? round3(clamp01(present.reduce((a, p) => a + p.value * p.weight, 0) / weightTotal))
      : 0;
  const components: FixtureJudgeScore['components'] = {};
  for (const p of present) components[p.key] = { value: p.value, weight: round3(p.weight / weightTotal) };
  const recommendation = confidence >= FIXTURE_JUDGE_BUY_THRESHOLD ? 'BUY' : 'SKIP';
  return {
    recommendation,
    confidence,
    narrative:
      recommendation === 'BUY'
        ? `Fixture judge: deterministic evidence score ${confidence} meets the ${FIXTURE_JUDGE_BUY_THRESHOLD} bar (evidence ${governor.evidenceScore}, momentum ${governor.momentumScore}).`
        : `Fixture judge: deterministic evidence score ${confidence} is below the ${FIXTURE_JUDGE_BUY_THRESHOLD} bar (evidence ${governor.evidenceScore}, momentum ${governor.momentumScore}).`,
    mainRisk: 'Fixture judgment is a deterministic scoring function over recorded evidence, not a validated predictive model.',
    uncertainty,
    contradictions: governor.contradictions.map((c) => c.code),
    components,
  };
}

/** The scoring function behind the IntelligenceProvider interface, so
 *  variant D runs it through the desk's real pipeline (verification ->
 *  governor -> bridge -> intelligence -> risk gate) unchanged. */
export class FixtureScoringProvider implements IntelligenceProvider {
  readonly name = 'fixture-scoring';

  isConfigured(): boolean {
    return true;
  }

  async analyze(input: IntelligenceInput): Promise<IntelligenceOutput> {
    const score = scoreFixtureEvidence({ governor: input.governor, bridge: input.bridge });
    return {
      provider: this.name,
      status: 'ok',
      recommendation: score.recommendation,
      confidence: score.confidence,
      narrative: score.narrative,
      mainRisk: score.mainRisk,
      uncertainty: score.uncertainty,
      contradictions: score.contradictions,
      social: {
        status: 'unavailable',
        verdict: null,
        narrative: 'Not evaluated — no social evidence source is connected to this desk.',
      },
    };
  }
}
