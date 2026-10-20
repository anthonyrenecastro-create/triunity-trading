// Intelligence pipeline types (Phase 3). The pipeline is a staged service:
//
//   Market Discovery -> Data Verification -> Euler Governor ->
//   Parabolic Bridge -> Gemini Analysis -> Final Risk Gate ->
//   Trade Recommendation
//
// Every stage emits a StageRecord with its inputs and outputs. These records
// are the raw material for the Phase 11 ablation studies (A/B/C/D strategy
// comparison) and the Phase 7 audit ledger, so they must stay plain
// JSON-serializable data — no functions, no class instances.
//
// Structural safety invariant: when Data Verification returns REJECTED or
// INELIGIBLE, the intelligence stage is SKIPPED — the AI provider is never
// invoked. That is enforced by the pipeline's control flow, not by asking
// the model nicely.

import type { VerificationReport, CheckResult } from '../verification/types';
import type { IntelligenceOutput } from './providers';

export type PipelineStageName =
  | 'discovery'
  | 'verification'
  | 'euler-governor'
  | 'parabolic-bridge'
  | 'intelligence'
  | 'risk-gate'
  | 'recommendation';

export interface StageRecord {
  stage: PipelineStageName;
  status: 'ok' | 'skipped' | 'error';
  startedAt: string;
  durationMs: number;
  inputs: Record<string, unknown>;
  outputs: Record<string, unknown>;
  notes: string[];
}

export type RecommendationAction = 'BUY' | 'SKIP';

export interface TradeRecommendation {
  action: RecommendationAction;
  /** Deterministic eligibility carried from the verification verdict. */
  eligibility: 'ELIGIBLE' | 'REJECTED' | 'INELIGIBLE';
  /** Effective confidence after the Euler Governor's evidence cap. A BUY
   *  requires this to meet the config's minConfidence. */
  confidence: number;
  /** The AI provider's own confidence, before the governor cap (null when
   *  the provider never ran). */
  providerConfidence: number | null;
  reason: string;
  reasonCode: string;
  /** Check 14 derived from the provider's structured social assessment.
   *  UNKNOWN whenever no social evidence was actually available. */
  check14: CheckResult;
  configVersion: string;
  configHash: string;
}

export interface PipelineRun {
  mint: string;
  runAt: string;
  /** True when the run was produced from synthetic preset fixtures. */
  synthetic: boolean;
  configVersion: string;
  configHash: string;
  /** The verification report, with check 14 replaced by the derived result
   *  once the intelligence stage has run (checks 1–13 untouched). */
  verification: VerificationReport;
  stages: StageRecord[];
  /** The intelligence provider's structured output, or null when the stage
   *  was skipped (deterministic REJECTED/INELIGIBLE). */
  intelligence: IntelligenceOutput | null;
  recommendation: TradeRecommendation;
}
