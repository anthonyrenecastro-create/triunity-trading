// The 14 verification checks (Phase 2). Checks 1–9 read Rugcheck evidence,
// 10–13 read DexScreener evidence, 14 is social/AI evidence which this layer
// never fabricates: it returns UNKNOWN until an intelligence provider supplies
// real social evidence (later wave). Thresholds come from DeskConfig.facts —
// the deterministic layer stays independent of any AI output.

import type { ProviderRecord } from '../marketdata/types';
import type { RugcheckTokenData } from '../marketdata/rugcheck';
import type { DexscreenerTokenData } from '../marketdata/dexscreener';
import type { DeskConfig } from '../../types/triunity';
import type { CheckResult, CheckStatus } from './types';

export interface VerificationContext {
  rug: ProviderRecord<RugcheckTokenData>;
  dex: ProviderRecord<DexscreenerTokenData>;
  facts: DeskConfig['facts'];
  ticketUsd: number;
}

type Facts = DeskConfig['facts'];

function result(
  id: number,
  name: string,
  stage: CheckResult['stage'],
  status: CheckStatus,
  reasonCode: string,
  reason: string,
  threshold: string,
  evidence?: Record<string, unknown>,
  mandatory = true,
): CheckResult {
  return { id, name, stage, status, mandatory, reasonCode, reason, threshold, evidence };
}

function rugError(id: number, name: string, threshold: string, ctx: VerificationContext): CheckResult {
  return result(id, name, 'facts', 'ERROR', 'PROVIDER_ERROR',
    `Rugcheck evidence unavailable: ${ctx.rug.error || 'no data returned'}`, threshold);
}

function dexError(id: number, name: string, threshold: string, ctx: VerificationContext): CheckResult {
  return result(id, name, 'pool', 'ERROR', 'PROVIDER_ERROR',
    `DexScreener evidence unavailable: ${ctx.dex.error || 'no data returned'}`, threshold);
}

// ---------- Checks 1–9: contract & holder security (Rugcheck) ----------

export function checkNotRugged(ctx: VerificationContext): CheckResult {
  const name = 'Not Already Rugged';
  const th = 'Rugcheck status != rugged';
  if (!ctx.rug.data) return rugError(1, name, th, ctx);
  const v = ctx.rug.data.rugged;
  if (v === null) return result(1, name, 'facts', 'UNKNOWN', 'RUGGED_STATUS_UNAVAILABLE', 'Rugcheck report does not state rugged status', th);
  return v
    ? result(1, name, 'facts', 'FAIL', 'ALREADY_RUGGED', 'already_rugged: Rugcheck marks this contract as rugged', th, { rugged: true })
    : result(1, name, 'facts', 'PASS', 'OK', 'Rugcheck does not mark this contract as rugged', th, { rugged: false });
}

function authorityCheck(
  ctx: VerificationContext,
  id: 2 | 3,
): CheckResult {
  const isMint = id === 2;
  const name = isMint ? 'Mint Authority Revoked' : 'Freeze Authority Revoked';
  const th = isMint ? 'mintAuthority == null' : 'freezeAuthority == null';
  if (!ctx.rug.data) return rugError(id, name, th, ctx);
  const known = isMint ? ctx.rug.data.mintAuthorityKnown : ctx.rug.data.freezeAuthorityKnown;
  const value = isMint ? ctx.rug.data.mintAuthority : ctx.rug.data.freezeAuthority;
  const code = isMint ? 'MINT_AUTHORITY' : 'FREEZE_AUTHORITY';
  if (!known) {
    return result(id, name, 'facts', 'UNKNOWN', `${code}_UNREPORTED`,
      `Rugcheck report does not state the ${isMint ? 'mint' : 'freeze'} authority; cannot verify it is revoked`, th);
  }
  if (value) {
    return result(id, name, 'facts', 'FAIL', `${code}_OPEN`,
      isMint
        ? 'mint_open: dev can print unlimited new supply into your bag'
        : 'freeze_open: dev can freeze token accounts, preventing selling',
      th, { authority: value });
  }
  return result(id, name, 'facts', 'PASS', 'OK', `${isMint ? 'Mint' : 'Freeze'} authority is revoked (null)`, th, { authority: null });
}

export function checkMintAuthority(ctx: VerificationContext): CheckResult {
  return authorityCheck(ctx, 2);
}

export function checkFreezeAuthority(ctx: VerificationContext): CheckResult {
  return authorityCheck(ctx, 3);
}

export function checkDangerFlags(ctx: VerificationContext): CheckResult {
  const name = 'Zero Danger Flags';
  const th = 'dangerFlags.length == 0';
  if (!ctx.rug.data) return rugError(4, name, th, ctx);
  const flags = ctx.rug.data.dangerFlags;
  if (flags === null) return result(4, name, 'facts', 'UNKNOWN', 'RISK_FLAGS_UNAVAILABLE', 'Rugcheck report contains no risks array', th);
  return flags.length > 0
    ? result(4, name, 'facts', 'FAIL', 'DANGER_FLAG', `danger_flag: ${flags[0]}`, th, { dangerFlags: flags })
    : result(4, name, 'facts', 'PASS', 'OK', 'No danger-level risk flags reported', th, { dangerFlags: [], warnFlags: ctx.rug.data.warnFlags ?? [] });
}

export function checkRiskScore(ctx: VerificationContext, facts: Facts): CheckResult {
  const name = 'Contract Risk Score';
  const th = `score <= ${facts.maxRiskScore}/100`;
  if (!ctx.rug.data) return rugError(5, name, th, ctx);
  const s = ctx.rug.data.riskScore;
  if (s === null) return result(5, name, 'facts', 'UNKNOWN', 'RISK_SCORE_UNAVAILABLE', 'Rugcheck report has no score_normalised; small warnings cannot be assessed', th);
  return s > facts.maxRiskScore
    ? result(5, name, 'facts', 'FAIL', 'RISK_SCORE_TOO_HIGH', `risk_score: ${s}/100 exceeds max allowed (${facts.maxRiskScore})`, th, { riskScore: s })
    : result(5, name, 'facts', 'PASS', 'OK', `Risk score ${s}/100 within limit`, th, { riskScore: s });
}

export function checkLpLock(ctx: VerificationContext, facts: Facts): CheckResult {
  const name = 'Liquidity Pool Locked';
  const th = `>= ${facts.minLpLockedPct}% locked/burned (largest pool)`;
  if (!ctx.rug.data) return rugError(6, name, th, ctx);
  const pct = ctx.rug.data.lpLockedPct;
  if (pct === null) {
    return result(6, name, 'facts', 'UNKNOWN', 'LP_LOCK_UNAVAILABLE',
      `Rugcheck reports no LP lock data (${ctx.rug.data.lpMarketCount} markets seen)`, th, { markets: ctx.rug.data.lpMarketCount });
  }
  return pct < facts.minLpLockedPct
    ? result(6, name, 'facts', 'FAIL', 'LP_INSUFFICIENTLY_LOCKED', `lp_unlocked: ${pct}% locked/burned is under minimum ${facts.minLpLockedPct}%`, th, { lpLockedPct: pct })
    : result(6, name, 'facts', 'PASS', 'OK', `Largest pool is ${pct}% locked/burned`, th, { lpLockedPct: pct });
}

export function checkTop10(ctx: VerificationContext, facts: Facts): CheckResult {
  const name = 'Top 10 Holders Cap';
  const th = `<= ${facts.maxTop10Pct}% of supply (excl. AMM/lockers)`;
  if (!ctx.rug.data) return rugError(7, name, th, ctx);
  const pct = ctx.rug.data.top10Pct;
  if (pct === null) {
    return result(7, name, 'facts', 'UNKNOWN', 'TOP_HOLDERS_UNAVAILABLE',
      `Rugcheck top-holder data insufficient (${ctx.rug.data.topHoldersSeen} holders reported)`, th, { holdersSeen: ctx.rug.data.topHoldersSeen });
  }
  return pct > facts.maxTop10Pct
    ? result(7, name, 'facts', 'FAIL', 'TOP10_CONCENTRATION', `top10_heavy: top 10 holders control ${pct}% of supply (max ${facts.maxTop10Pct}%)`, th, { top10Pct: pct })
    : result(7, name, 'facts', 'PASS', 'OK', `Top 10 holders control ${pct}% of supply`, th, { top10Pct: pct });
}

export function checkDevWallet(ctx: VerificationContext, facts: Facts): CheckResult {
  const name = 'Creator Dev Wallet Cap';
  const th = `<= ${facts.maxDevPct}% in dev wallet`;
  if (!ctx.rug.data) return rugError(8, name, th, ctx);
  const pct = ctx.rug.data.devPct;
  if (pct === null) return result(8, name, 'facts', 'UNKNOWN', 'DEV_BALANCE_UNAVAILABLE', 'Creator balance or total supply not reported; dev concentration cannot be computed', th);
  return pct > facts.maxDevPct
    ? result(8, name, 'facts', 'FAIL', 'DEV_CONCENTRATION', `dev_holds: creator still holds ${pct}% of supply (max ${facts.maxDevPct}%)`, th, { devPct: pct })
    : result(8, name, 'facts', 'PASS', 'OK', `Creator holds ${pct}% of supply`, th, { devPct: pct });
}

export function checkInsiders(ctx: VerificationContext, facts: Facts): CheckResult {
  const name = 'Zero Insider Clusters';
  const th = `<= ${facts.maxInsiders} insider wallets`;
  if (!ctx.rug.data) return rugError(9, name, th, ctx);
  const holders = ctx.rug.data.insiderHolders;
  const graph = ctx.rug.data.graphInsiders;
  if (holders === null && graph === null) {
    return result(9, name, 'facts', 'UNKNOWN', 'INSIDER_DATA_UNAVAILABLE', 'No insider holder flags or insider-graph data in the Rugcheck report', th);
  }
  const total = (holders ?? 0) + (graph ?? 0);
  const ev = { insiderHolders: holders, graphInsiders: graph, total };
  return total > facts.maxInsiders
    ? result(9, name, 'facts', 'FAIL', 'INSIDERS_DETECTED', `insiders: detected ${total} insider-flagged wallets or graph bundles (max ${facts.maxInsiders})`, th, ev)
    : result(9, name, 'facts', 'PASS', 'OK', 'No insider-flagged holders or insider graph hits', th, ev);
}

// ---------- Checks 10–13: market safety (DexScreener) ----------

export function checkPoolLiquidity(ctx: VerificationContext, facts: Facts): CheckResult {
  const name = 'Pool Liquidity Depth';
  const th = `>= $${facts.minLiquidityUsd.toLocaleString()}`;
  if (!ctx.dex.data) return dexError(10, name, th, ctx);
  const pool = ctx.dex.data.pool;
  if (!pool) {
    return result(10, name, 'pool', 'FAIL', 'NO_POOL', 'no_pool: DexScreener reports no pair with this token as base', th, { pairCount: 0 });
  }
  if (pool.priceUsd === null || pool.priceUsd <= 0) {
    return result(10, name, 'pool', 'FAIL', 'NO_PRICE', 'no_price: pool has no valid quote or price is zero', th, { priceUsd: pool.priceUsd });
  }
  if (pool.liquidityUsd === null) {
    return result(10, name, 'pool', 'UNKNOWN', 'LIQUIDITY_UNAVAILABLE', 'Pool exists but reports no USD liquidity figure', th, { pairAddress: pool.pairAddress });
  }
  return pool.liquidityUsd < facts.minLiquidityUsd
    ? result(10, name, 'pool', 'FAIL', 'THIN_POOL', `thin_pool: liquidity $${Math.round(pool.liquidityUsd).toLocaleString()} is below $${facts.minLiquidityUsd.toLocaleString()}`, th, { liquidityUsd: pool.liquidityUsd })
    : result(10, name, 'pool', 'PASS', 'OK', `Pool liquidity $${Math.round(pool.liquidityUsd).toLocaleString()}`, th, { liquidityUsd: pool.liquidityUsd, priceUsd: pool.priceUsd });
}

export function checkTicketShare(ctx: VerificationContext, facts: Facts): CheckResult {
  const name = 'Ticket Share in Pool';
  const th = `<= ${facts.maxTicketShare * 100}% of pool`;
  if (!ctx.dex.data) return dexError(11, name, th, ctx);
  const pool = ctx.dex.data.pool;
  if (!pool) return result(11, name, 'pool', 'UNKNOWN', 'NO_POOL', 'No pool exists to size the ticket against', th);
  if (pool.liquidityUsd === null) return result(11, name, 'pool', 'UNKNOWN', 'LIQUIDITY_UNAVAILABLE', 'Pool liquidity not reported; ticket share cannot be computed', th);
  const share = ctx.ticketUsd / pool.liquidityUsd;
  return share > facts.maxTicketShare
    ? result(11, name, 'pool', 'FAIL', 'TICKET_SHARE_TOO_HIGH', `ticket_too_big: ticket size $${ctx.ticketUsd} is ${(share * 100).toFixed(2)}% of pool (max ${facts.maxTicketShare * 100}%)`, th, { share, liquidityUsd: pool.liquidityUsd })
    : result(11, name, 'pool', 'PASS', 'OK', `Ticket is ${(share * 100).toFixed(2)}% of pool`, th, { share, liquidityUsd: pool.liquidityUsd });
}

export function checkPoolAge(ctx: VerificationContext, facts: Facts): CheckResult {
  const name = 'Token Pool Age Window';
  const th = `Between ${facts.minAgeMin}m and ${facts.maxAgeHours}h`;
  if (!ctx.dex.data) return dexError(12, name, th, ctx);
  const pool = ctx.dex.data.pool;
  if (!pool) return result(12, name, 'pool', 'UNKNOWN', 'NO_POOL', 'No pool exists whose age can be verified', th);
  if (pool.ageMin === null) return result(12, name, 'pool', 'UNKNOWN', 'POOL_AGE_UNAVAILABLE', 'Pool reports no creation timestamp', th, { pairAddress: pool.pairAddress });
  if (pool.ageMin < facts.minAgeMin) {
    return result(12, name, 'pool', 'FAIL', 'TOO_FRESH', `too_fresh: token is ${pool.ageMin}m old (minimum ${facts.minAgeMin}m required for indexing)`, th, { ageMin: pool.ageMin });
  }
  if (pool.ageMin > facts.maxAgeHours * 60) {
    return result(12, name, 'pool', 'FAIL', 'TOO_OLD', `too_old: token is ${Math.round(pool.ageMin / 60)}h old (exceeds ${facts.maxAgeHours}h launch window)`, th, { ageMin: pool.ageMin });
  }
  return result(12, name, 'pool', 'PASS', 'OK', `Pool age ${pool.ageMin}m within window`, th, { ageMin: pool.ageMin });
}

export function checkSellActivity(ctx: VerificationContext): CheckResult {
  const name = 'Sell Functionality (Honeypot)';
  const th = 'sells > 0 when buys >= 20';
  if (!ctx.dex.data) return dexError(13, name, th, ctx);
  const pool = ctx.dex.data.pool;
  if (!pool) return result(13, name, 'pool', 'UNKNOWN', 'NO_POOL', 'No pool exists whose trading activity can be verified', th);
  if (pool.buys1h === null || pool.sells1h === null) {
    return result(13, name, 'pool', 'UNKNOWN', 'TXN_DATA_UNAVAILABLE', 'Pool reports no 1h transaction counts', th, { pairAddress: pool.pairAddress });
  }
  return pool.buys1h >= 20 && pool.sells1h === 0
    ? result(13, name, 'pool', 'FAIL', 'NO_SELLS', `nobody_can_sell: ${pool.buys1h} buys and 0 sells in last hour (honeypot signature)`, th, { buys1h: pool.buys1h, sells1h: pool.sells1h })
    : result(13, name, 'pool', 'PASS', 'OK', `${pool.buys1h} buys / ${pool.sells1h} sells in the last hour`, th, { buys1h: pool.buys1h, sells1h: pool.sells1h });
}

// ---------- Check 14: social verification (AI-supplied evidence) ----------

export function checkSocialEvidence(): CheckResult {
  // No social evidence source is wired into the deterministic layer, and this
  // layer never invents one. An intelligence provider supplies social evidence
  // in a later wave; until then the honest result is UNKNOWN.
  return result(14, 'Social / X Evidence (AI)', 'judge', 'UNKNOWN', 'SOCIAL_EVIDENCE_UNAVAILABLE',
    'No verifiable social-media evidence source is connected; social verification has not been performed',
    'Verified social evidence required (copycat CA, coordinated promotion, narrative checks)',
    undefined, false);
}

/** Run all 14 checks in Trade 01 order. */
export function runAllChecks(ctx: VerificationContext): CheckResult[] {
  const f = ctx.facts;
  return [
    checkNotRugged(ctx),
    checkMintAuthority(ctx),
    checkFreezeAuthority(ctx),
    checkDangerFlags(ctx),
    checkRiskScore(ctx, f),
    checkLpLock(ctx, f),
    checkTop10(ctx, f),
    checkDevWallet(ctx, f),
    checkInsiders(ctx, f),
    checkPoolLiquidity(ctx, f),
    checkTicketShare(ctx, f),
    checkPoolAge(ctx, f),
    checkSellActivity(ctx),
    checkSocialEvidence(),
  ];
}
