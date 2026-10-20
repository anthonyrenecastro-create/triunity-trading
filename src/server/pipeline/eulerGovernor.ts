// Euler Governor (Phase 3): allocates analysis attention across signal
// families, activates strategy lenses, flags contradictory indicators, and —
// most importantly — caps how much influence the AI stage may exert when the
// verified evidence underneath it is thin.
//
// The mathematics is the desk's established Euler-identity governor
// (e^{iθ} = cos θ + i·sin θ, the same parameterization the chat/telemetry
// path uses): the REAL axis (cos θ) is verified-evidence strength, the
// IMAGINARY axis (sin θ) is momentum/narrative pressure. θ = atan2(momentum,
// evidence): strong evidence with weak momentum keeps θ near 0 (real-weighted,
// AI influence high); weak evidence with strong momentum swings θ toward 90°
// (imaginary-weighted, AI influence collapses). No new gimmick — the trading
// governor feeds the same dial with verified trading indicators instead of
// chat keyword counts.
//
// Influence cap: effectiveConfidence = providerConfidence x influenceFactor,
// where influenceFactor = evidenceSufficiency². The quadratic is deliberate:
// near-complete evidence (s >= 0.9) barely dents the provider's confidence,
// while patchy evidence (s = 0.5) quarters it. Below s = 0.5 the risk gate
// returns INELIGIBLE outright — there is not enough verified evidence for an
// AI-assisted decision at all.

import type { VerificationReport } from '../verification/types';
import type { RugcheckTokenData } from '../marketdata/rugcheck';
import type { DexPoolData } from '../marketdata/dexscreener';
import type { DataClass, Freshness } from '../marketdata/types';

/** Provenance quality of the underlying provider records, fed from the
 *  market-data layer. Sufficiency is not just "the checks had values": stale,
 *  recorded (historical), or partially-validated evidence must cap AI
 *  influence even when every check could be evaluated. */
export interface EvidenceMeta {
  rugIssues: number;
  dexIssues: number;
  rugDataClass: DataClass;
  dexDataClass: DataClass;
  rugFreshness: Freshness;
  dexFreshness: Freshness;
  /** Age of the oldest record at pipeline time. */
  oldestFetchAgeMs: number;
}

export interface ContradictionFlag {
  code: string;
  severity: 'info' | 'warn' | 'high';
  detail: string;
}

export interface GovernorInput {
  report: VerificationReport;
  rug: RugcheckTokenData | null;
  pool: DexPoolData | null;
  /** Minimum liquidity threshold from config, for relative comparisons. */
  minLiquidityUsd: number;
  /** Top-10 holder cap from config, for relative comparisons. */
  maxTop10Pct: number;
  /** Record provenance quality; absent meta is treated as fresh/live/clean
   *  only by direct unit callers — the pipeline always supplies it. */
  evidenceMeta?: EvidenceMeta;
}

export interface GovernorOutput {
  thetaDeg: number;
  thetaRad: number;
  cosTheta: number;
  sinTheta: number;
  equation: string;
  /** Real-axis strength: quality of the verified safety evidence, 0..1. */
  evidenceScore: number;
  /** Imaginary-axis pressure: momentum/flow intensity, 0..1. */
  momentumScore: number;
  /** Completeness/freshness of the mandatory-check evidence, 0..1. */
  evidenceSufficiency: number;
  /** Routing weight assigned to the intelligence stage, 0..1. */
  aiWeight: number;
  /** Multiplier applied to the provider's confidence at the risk gate. */
  influenceFactor: number;
  /** Attention allocation across signal families; sums to 1. */
  attention: {
    contractSafety: number;
    holderStructure: number;
    liquidity: number;
    momentum: number;
    social: number;
  };
  activeStrategies: string[];
  contradictions: ContradictionFlag[];
}

/** Evidence sufficiency below this makes the risk gate return INELIGIBLE. */
export const MIN_EVIDENCE_SUFFICIENCY = 0.5;

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
const round3 = (n: number): number => Math.round(n * 1000) / 1000;

/** Mean of the components that are actually known; null when none are. */
function meanOf(values: Array<number | null>): number | null {
  const known = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (known.length === 0) return null;
  return known.reduce((a, b) => a + b, 0) / known.length;
}

export function computeEvidenceSufficiency(report: VerificationReport, meta?: EvidenceMeta): number {
  const mandatory = report.checks.filter((c) => c.mandatory);
  if (mandatory.length === 0) return 0;
  const withEvidence = mandatory.filter(
    (c) => c.status === 'PASS' && c.evidence && Object.keys(c.evidence).length > 0,
  ).length;
  let sufficiency = withEvidence / mandatory.length;
  if (meta) {
    // Partially-validated payloads: the values parsed, but the provider's
    // response had structural issues — discount trust accordingly.
    if (meta.rugIssues > 0) sufficiency -= 0.05;
    if (meta.dexIssues > 0) sufficiency -= 0.05;
    // Stale evidence: the market may have moved since the observation.
    if (meta.rugFreshness === 'stale' || meta.dexFreshness === 'stale') sufficiency -= 0.15;
    // Recorded (historical) evidence is not a live observation; decisions
    // replayed over it (backtests) must not inherit full live influence.
    if (meta.rugDataClass === 'historical' || meta.dexDataClass === 'historical') sufficiency -= 0.1;
    // Aging evidence: fetched over a minute ago in a live pipeline.
    if (meta.oldestFetchAgeMs > 60_000) sufficiency -= 0.05;
  }
  return round3(clamp01(sufficiency));
}

export function runEulerGovernor(input: GovernorInput): GovernorOutput {
  const { report, rug, pool } = input;

  // --- Evidence score (real axis): quality of verified safety evidence ---
  const evidenceScore = clamp01(
    meanOf([
      rug?.riskScore != null ? 1 - rug.riskScore / 100 : null,
      rug?.lpLockedPct != null ? rug.lpLockedPct / 100 : null,
      rug?.top10Pct != null ? 1 - rug.top10Pct / 100 : null,
      rug?.devPct != null ? 1 - rug.devPct / 20 : null, // 20% dev = zero credit
      rug?.insiderHolders != null && rug?.graphInsiders != null
        ? rug.insiderHolders + rug.graphInsiders === 0
          ? 1
          : 0
        : null,
    ]) ?? 0,
  );

  // --- Momentum score (imaginary axis): flow/price pressure ---
  const buyRatio =
    pool?.buys1h != null && pool?.sells1h != null && pool.buys1h + pool.sells1h > 0
      ? pool.buys1h / (pool.buys1h + pool.sells1h)
      : null;
  const turnover =
    pool?.volumeH1 != null && pool?.liquidityUsd != null && pool.liquidityUsd > 0
      ? Math.min(pool.volumeH1 / pool.liquidityUsd, 1)
      : null;
  const momentumScore = clamp01(
    meanOf([
      pool?.priceChangeH24 != null ? clamp01((pool.priceChangeH24 + 50) / 150) : null,
      buyRatio,
      turnover,
    ]) ?? 0,
  );

  // --- Euler phase from the two axes (same dial as the chat governor) ---
  const thetaRad = Math.atan2(momentumScore, Math.max(evidenceScore, 1e-6));
  const thetaDeg = round3((thetaRad * 180) / Math.PI);
  const cosTheta = round3(Math.cos(thetaRad));
  const sinTheta = round3(Math.sin(thetaRad));

  const evidenceSufficiency = computeEvidenceSufficiency(report, input.evidenceMeta);
  const aiWeight = round3(cosTheta * evidenceSufficiency);
  const influenceFactor = round3(evidenceSufficiency * evidenceSufficiency);

  // --- Attention: families with weaker verified scores draw more scrutiny ---
  const familyScores = {
    contractSafety: meanOf([
      rug?.riskScore != null ? 1 - rug.riskScore / 100 : null,
      rug?.dangerFlags != null ? (rug.dangerFlags.length === 0 ? 1 : 0) : null,
    ]),
    holderStructure: meanOf([
      rug?.top10Pct != null ? 1 - rug.top10Pct / 100 : null,
      rug?.devPct != null ? 1 - rug.devPct / 20 : null,
    ]),
    liquidity: meanOf([
      pool?.liquidityUsd != null ? Math.min(pool.liquidityUsd / (4 * input.minLiquidityUsd), 1) : null,
      rug?.lpLockedPct != null ? rug.lpLockedPct / 100 : null,
    ]),
    momentum: momentumScore,
  };
  const rawAttention = {
    contractSafety: 0.25 + (1 - (familyScores.contractSafety ?? 0.5)),
    holderStructure: 0.25 + (1 - (familyScores.holderStructure ?? 0.5)),
    liquidity: 0.25 + (1 - (familyScores.liquidity ?? 0.5)),
    momentum: 0.25 + (1 - familyScores.momentum),
    // No social evidence source is connected; social keeps a fixed minimal
    // share so the allocation honestly sums to 1 without pretending the
    // desk is watching social signals it cannot see.
    social: 0.05,
  };
  const attentionTotal = Object.values(rawAttention).reduce((a, b) => a + b, 0);
  const attention = {
    contractSafety: round3(rawAttention.contractSafety / attentionTotal),
    holderStructure: round3(rawAttention.holderStructure / attentionTotal),
    liquidity: round3(rawAttention.liquidity / attentionTotal),
    momentum: round3(rawAttention.momentum / attentionTotal),
    social: round3(rawAttention.social / attentionTotal),
  };

  // --- Strategy activation ---
  const activeStrategies: string[] = [];
  if (momentumScore >= 0.6) activeStrategies.push('momentum-continuation');
  if (buyRatio !== null && buyRatio >= 0.4 && buyRatio <= 0.65 && turnover !== null && turnover >= 0.05) {
    activeStrategies.push('organic-flow');
  }
  if (pool?.liquidityUsd != null && pool.liquidityUsd < 2 * input.minLiquidityUsd) {
    activeStrategies.push('liquidity-guard');
  }
  if (rug?.top10Pct != null && rug.top10Pct > 0.66 * input.maxTop10Pct) {
    activeStrategies.push('concentration-watch');
  }
  if (activeStrategies.length === 0) activeStrategies.push('baseline-watch');

  // --- Contradiction detection (verified indicators only) ---
  const contradictions: ContradictionFlag[] = [];
  if (
    pool?.priceChangeH24 != null &&
    pool.priceChangeH24 >= 50 &&
    pool.liquidityUsd != null &&
    pool.liquidityUsd < 1.5 * input.minLiquidityUsd
  ) {
    contradictions.push({
      code: 'MOMENTUM_VS_LIQUIDITY',
      severity: 'high',
      detail: `Price is up ${pool.priceChangeH24}% in 24h but pool liquidity ($${Math.round(pool.liquidityUsd).toLocaleString()}) is under 1.5x the desk minimum — momentum is running on a thin exit.`,
    });
  }
  if (buyRatio !== null && buyRatio > 0.85 && pool?.buys1h != null && pool.buys1h >= 20) {
    contradictions.push({
      code: 'ONE_SIDED_FLOW',
      severity: 'warn',
      detail: `Buy/sell flow is ${(buyRatio * 100).toFixed(0)}% buys over the last hour — one-sided flow can reverse without warning.`,
    });
  }
  if (
    pool?.priceChangeH24 != null &&
    Math.abs(pool.priceChangeH24) >= 30 &&
    turnover !== null &&
    turnover < 0.01
  ) {
    contradictions.push({
      code: 'PRICE_VS_VOLUME',
      severity: 'warn',
      detail: `Price moved ${pool.priceChangeH24}% in 24h on turnover under 1% of liquidity — the move has almost no traded volume behind it.`,
    });
  }
  if (rug?.top10Pct != null && rug.top10Pct > 0.8 * input.maxTop10Pct && momentumScore > 0.6) {
    contradictions.push({
      code: 'CONCENTRATION_VS_MOMENTUM',
      severity: 'warn',
      detail: `Strong momentum (score ${momentumScore.toFixed(2)}) into concentrated supply: top 10 holders control ${rug.top10Pct}% (cap ${input.maxTop10Pct}%).`,
    });
  }
  if (rug?.riskScore != null && rug.riskScore <= 15 && rug.warnFlags != null && rug.warnFlags.length >= 3) {
    contradictions.push({
      code: 'SCORE_VS_WARNINGS',
      severity: 'info',
      detail: `Rugcheck score is low (${rug.riskScore}/100) yet the report carries ${rug.warnFlags.length} warnings: ${rug.warnFlags.join(', ')}.`,
    });
  }

  return {
    thetaDeg,
    thetaRad: round3(thetaRad),
    cosTheta,
    sinTheta,
    equation: `e^{i(${thetaDeg}°)} = ${cosTheta} + i(${sinTheta})`,
    evidenceScore: round3(evidenceScore),
    momentumScore: round3(momentumScore),
    evidenceSufficiency,
    aiWeight,
    influenceFactor,
    attention,
    activeStrategies,
    contradictions,
  };
}
