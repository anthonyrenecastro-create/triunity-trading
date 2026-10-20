// Verification system (Phase 2): standardized per-check results for the
// 14-point token verification. Status semantics are fail-closed:
//   PASS    — evidence was fetched and satisfies the threshold
//   FAIL    — evidence was fetched and violates the threshold (genuine finding)
//   UNKNOWN — the provider responded but did not report the needed evidence
//   ERROR   — the provider call itself failed (HTTP error, timeout, bad payload)
// UNKNOWN and ERROR are NOT passes and NOT genuine negatives: on any mandatory
// check they make the token INELIGIBLE until reliable evidence exists.

export type CheckStatus = 'PASS' | 'FAIL' | 'UNKNOWN' | 'ERROR';
export type CheckStage = 'facts' | 'pool' | 'judge';

export interface CheckResult {
  /** 1..14 per the Trade 01 check table. */
  id: number;
  name: string;
  stage: CheckStage;
  status: CheckStatus;
  /** Mandatory checks gate eligibility (1–13). Check 14 is evaluated by the AI
   *  stage in a later wave, so it is reported but non-blocking here. */
  mandatory: boolean;
  reasonCode: string;
  reason: string;
  /** Human threshold description, e.g. "score <= 40/100". */
  threshold: string;
  /** Supporting evidence actually observed (never invented). */
  evidence?: Record<string, unknown>;
}

export interface VerificationReport {
  mint: string;
  checkedAt: string;
  /** True when any input record is a synthetic fixture (presets). */
  synthetic: boolean;
  checks: CheckResult[];
  /** PASS = all mandatory checks passed. REJECTED = a genuine FAIL.
   *  INELIGIBLE = evidence missing/failed (UNKNOWN/ERROR) on a mandatory check. */
  verdict: 'PASS' | 'REJECTED' | 'INELIGIBLE';
  /** Deterministic eligibility (checks 1–13). The AI judge (check 14) and the
   *  limits guard still apply downstream before any trade recommendation. */
  eligible: boolean;
  blocking: { checkId: number; status: CheckStatus; reasonCode: string; reason: string } | null;
  providers: Array<{ name: string; ok: boolean; provenance: string; error?: string }>;
}
