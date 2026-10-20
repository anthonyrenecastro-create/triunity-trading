// Parabolic Bridge (Phase 3): bounded, interpretable analytical features
// computed from VERIFIED indicators only, using the desk's established dual
// parabola parameterization (the same h/k/p the chat telemetry path uses):
//
//   vertical   (x - h)^2 = 4p(y - k)   structural plane: liquidity, LP lock,
//                                      holder dispersion
//   horizontal (y - k)^2 = 4p(x - h)   flow plane: buy/sell balance, turnover,
//                                      price momentum
//
// The vertex (h, k) is the centroid of the two indicator planes; p scales
// with the dispersion of the full indicator set (a tight, agreeing indicator
// set gives a narrow, focused bridge; a scattered set widens it). Features
// are descriptive geometry over verified numbers — they summarize how the
// structural and flow planes relate, and the stage record keeps every
// intermediate value so Phase 11 ablations can test whether they carry any
// signal at all. No feature is computed from an invented input: a missing
// indicator is excluded and reported, never defaulted.

import type { RugcheckTokenData } from '../marketdata/rugcheck';
import type { DexPoolData } from '../marketdata/dexscreener';

export interface BridgeInput {
  rug: RugcheckTokenData | null;
  pool: DexPoolData | null;
  minLiquidityUsd: number;
}

export interface BridgeOutput {
  /** Normalized indicators actually used (null = not reported by provider). */
  indicators: {
    liquidityAdequacy: number | null;
    lpLock: number | null;
    holderDispersion: number | null;
    buyBalance: number | null;
    turnover: number | null;
    momentum: number | null;
  };
  h: number | null;
  k: number | null;
  p: number | null;
  verticalFocalPoint: { x: number; y: number } | null;
  horizontalFocalPoint: { x: number; y: number } | null;
  verticalEquation: string | null;
  horizontalEquation: string | null;
  features: {
    /** Mean structural-plane strength, 0..1. */
    structuralSupport: number | null;
    /** Mean flow-plane pressure, 0..1. */
    flowPressure: number | null;
    /** exp(-squared distance of the two anchor indicators from the vertex),
     *  (0,1]: 1 when structure and flow sit exactly on the bridge vertex. */
    focusAlignment: number | null;
    /** tanh(|vertical focal eval - horizontal focal eval|), [0,1): how far
     *  the two planes' focal evaluations disagree. */
    divergence: number | null;
  };
  interpretations: string[];
}

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
const round3 = (n: number): number => Math.round(n * 1000) / 1000;

function meanOf(values: Array<number | null>): number | null {
  const known = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (known.length === 0) return null;
  return known.reduce((a, b) => a + b, 0) / known.length;
}

export function runParabolicBridge(input: BridgeInput): BridgeOutput {
  const { rug, pool } = input;

  const indicators: BridgeOutput['indicators'] = {
    liquidityAdequacy:
      pool?.liquidityUsd != null ? clamp01(pool.liquidityUsd / (4 * input.minLiquidityUsd)) : null,
    lpLock: rug?.lpLockedPct != null ? clamp01(rug.lpLockedPct / 100) : null,
    holderDispersion: rug?.top10Pct != null ? clamp01(1 - rug.top10Pct / 100) : null,
    buyBalance:
      pool?.buys1h != null && pool?.sells1h != null && pool.buys1h + pool.sells1h > 0
        ? pool.buys1h / (pool.buys1h + pool.sells1h)
        : null,
    turnover:
      pool?.volumeH1 != null && pool?.liquidityUsd != null && pool.liquidityUsd > 0
        ? clamp01(pool.volumeH1 / pool.liquidityUsd)
        : null,
    momentum: pool?.priceChangeH24 != null ? clamp01((pool.priceChangeH24 + 50) / 150) : null,
  };

  const structural = [indicators.liquidityAdequacy, indicators.lpLock, indicators.holderDispersion];
  const flow = [indicators.buyBalance, indicators.turnover, indicators.momentum];
  const h = meanOf(structural);
  const k = meanOf(flow);

  const all = [...structural, ...flow].filter((v): v is number => v !== null);
  let p: number | null = null;
  if (all.length >= 2) {
    const mean = all.reduce((a, b) => a + b, 0) / all.length;
    const variance = all.reduce((a, v) => a + (v - mean) * (v - mean), 0) / all.length;
    p = round3(0.5 + 2 * Math.sqrt(variance));
  }

  const empty: BridgeOutput = {
    indicators,
    h: null,
    k: null,
    p: null,
    verticalFocalPoint: null,
    horizontalFocalPoint: null,
    verticalEquation: null,
    horizontalEquation: null,
    features: { structuralSupport: null, flowPressure: null, focusAlignment: null, divergence: null },
    interpretations: ['Bridge not computable: too few verified indicators were reported.'],
  };
  if (h === null || k === null || p === null) return empty;

  const hr = round3(h);
  const kr = round3(k);
  const verticalFocalPoint = { x: hr, y: round3(k + p) };
  const horizontalFocalPoint = { x: round3(h + p), y: kr };

  // Focal evaluations: where each plane's anchor indicator lands on the
  // other plane's parabola.
  const anchorX = indicators.liquidityAdequacy ?? h;
  const anchorY = indicators.buyBalance ?? k;
  const verticalEval = k + ((anchorX - h) * (anchorX - h)) / (4 * p);
  const horizontalEval = h + ((anchorY - k) * (anchorY - k)) / (4 * p);
  const focusAlignment = Math.exp(-((anchorX - h) * (anchorX - h) + (anchorY - k) * (anchorY - k)));
  const divergence = Math.tanh(Math.abs(verticalEval - horizontalEval));

  const interpretations: string[] = [];
  interpretations.push(
    h >= 0.66
      ? `Structural support is strong (${hr}): liquidity, LP lock and holder dispersion all verify above the midpoint.`
      : h >= 0.4
        ? `Structural support is middling (${hr}): the contract/pool structure verifies but without headroom.`
        : `Structural support is weak (${hr}): structure is the desk's concern for this token.`,
  );
  interpretations.push(
    k >= 0.66
      ? `Flow pressure is high (${kr}): buying balance, turnover and momentum are elevated.`
      : k >= 0.4
        ? `Flow pressure is moderate (${kr}).`
        : `Flow pressure is low (${kr}): little traded energy behind this token right now.`,
  );
  if (divergence >= 0.3) {
    interpretations.push(
      `The structural and flow planes disagree (divergence ${round3(divergence)}): focal evaluations diverge, so treat any single-plane narrative with suspicion.`,
    );
  } else {
    interpretations.push(
      `The structural and flow planes roughly agree (divergence ${round3(divergence)}).`,
    );
  }

  return {
    indicators,
    h: hr,
    k: kr,
    p,
    verticalFocalPoint,
    horizontalFocalPoint,
    verticalEquation: `(x - ${hr})^2 = 4(${p})(y - ${kr})`,
    horizontalEquation: `(y - ${kr})^2 = 4(${p})(x - ${hr})`,
    features: {
      structuralSupport: hr,
      flowPressure: kr,
      focusAlignment: round3(focusAlignment),
      divergence: round3(divergence),
    },
    interpretations,
  };
}
