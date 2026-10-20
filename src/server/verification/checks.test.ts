import { describe, it, expect } from 'vitest';
import {
  checkNotRugged, checkMintAuthority, checkFreezeAuthority, checkDangerFlags,
  checkRiskScore, checkLpLock, checkTop10, checkDevWallet, checkInsiders,
  checkPoolLiquidity, checkTicketShare, checkPoolAge, checkSellActivity,
  checkSocialEvidence, runAllChecks,
} from './checks';
import { basePool, baseRug, ctx, dexRecord, okCtx, rugRecord, FACTS } from './testkit';

const rugErr = () => ctx(rugRecord(null, 'rugcheck HTTP 400: {"error":"invalid token mint"}'), dexRecord(basePool()));
const dexErr = () => ctx(rugRecord(baseRug()), dexRecord(null, 'dexscreener request failed: timeout'));

describe('check 1 — not already rugged', () => {
  it('PASS when rugged === false', () => {
    expect(checkNotRugged(okCtx()).status).toBe('PASS');
  });
  it('FAIL ALREADY_RUGGED when rugged', () => {
    const r = checkNotRugged(okCtx({ rugged: true }));
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('ALREADY_RUGGED');
  });
  it('UNKNOWN when the report does not state rugged status', () => {
    expect(checkNotRugged(okCtx({ rugged: null })).status).toBe('UNKNOWN');
  });
  it('ERROR when the provider call failed', () => {
    const r = checkNotRugged(rugErr());
    expect(r.status).toBe('ERROR');
    expect(r.reasonCode).toBe('PROVIDER_ERROR');
  });
});

describe('checks 2/3 — mint & freeze authority', () => {
  it('PASS when both authorities are revoked (null)', () => {
    expect(checkMintAuthority(okCtx()).status).toBe('PASS');
    expect(checkFreezeAuthority(okCtx()).status).toBe('PASS');
  });
  it('FAIL when mint authority is still open', () => {
    const r = checkMintAuthority(okCtx({ mintAuthority: 'DevWallet111' }));
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('MINT_AUTHORITY_OPEN');
  });
  it('FAIL when freeze authority is still open', () => {
    const r = checkFreezeAuthority(okCtx({ freezeAuthority: 'DevWallet111' }));
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('FREEZE_AUTHORITY_OPEN');
  });
  it('UNKNOWN when the authority field is not reported at all', () => {
    expect(checkMintAuthority(okCtx({ mintAuthorityKnown: false })).status).toBe('UNKNOWN');
    expect(checkFreezeAuthority(okCtx({ freezeAuthorityKnown: false })).status).toBe('UNKNOWN');
  });
  it('ERROR when the provider call failed', () => {
    expect(checkMintAuthority(rugErr()).status).toBe('ERROR');
  });
});

describe('check 4 — danger flags', () => {
  it('PASS with zero danger flags (warn flags do not kill)', () => {
    expect(checkDangerFlags(okCtx({}, {}), ).status).toBe('PASS');
    expect(checkDangerFlags(okCtx({ warnFlags: ['mutable_metadata'] })).status).toBe('PASS');
  });
  it('FAIL naming the first danger flag', () => {
    const r = checkDangerFlags(okCtx({ dangerFlags: ['mint_authority_enabled'] }));
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('DANGER_FLAG');
    expect(r.reason).toContain('mint_authority_enabled');
  });
  it('UNKNOWN when the risks array is missing', () => {
    expect(checkDangerFlags(okCtx({ dangerFlags: null })).status).toBe('UNKNOWN');
  });
  it('ERROR when the provider call failed', () => {
    expect(checkDangerFlags(rugErr()).status).toBe('ERROR');
  });
});

describe('check 5 — risk score', () => {
  it('PASS at or below the cap', () => {
    expect(checkRiskScore(okCtx({ riskScore: 40 }), FACTS).status).toBe('PASS');
  });
  it('FAIL above the cap', () => {
    const r = checkRiskScore(okCtx({ riskScore: 41 }), FACTS);
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('RISK_SCORE_TOO_HIGH');
  });
  it('UNKNOWN when score_normalised is absent — never defaulted', () => {
    const r = checkRiskScore(okCtx({ riskScore: null }), FACTS);
    expect(r.status).toBe('UNKNOWN');
    expect(r.reasonCode).toBe('RISK_SCORE_UNAVAILABLE');
  });
  it('ERROR when the provider call failed', () => {
    expect(checkRiskScore(rugErr(), FACTS).status).toBe('ERROR');
  });
});

describe('check 6 — LP lock', () => {
  it('PASS at or above 90% locked', () => {
    expect(checkLpLock(okCtx({ lpLockedPct: 90 }), FACTS).status).toBe('PASS');
  });
  it('FAIL below 90% locked', () => {
    const r = checkLpLock(okCtx({ lpLockedPct: 50 }), FACTS);
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('LP_INSUFFICIENTLY_LOCKED');
  });
  it('UNKNOWN when no market reports LP lock data', () => {
    expect(checkLpLock(okCtx({ lpLockedPct: null, lpMarketCount: 0 }), FACTS).status).toBe('UNKNOWN');
  });
  it('ERROR when the provider call failed', () => {
    expect(checkLpLock(rugErr(), FACTS).status).toBe('ERROR');
  });
});

describe('check 7 — top-10 holder concentration', () => {
  it('PASS at or below 30%', () => {
    expect(checkTop10(okCtx({ top10Pct: 30 }), FACTS).status).toBe('PASS');
  });
  it('FAIL above 30%', () => {
    const r = checkTop10(okCtx({ top10Pct: 30.5 }), FACTS);
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('TOP10_CONCENTRATION');
  });
  it('UNKNOWN when top-holder data is insufficient', () => {
    expect(checkTop10(okCtx({ top10Pct: null, topHoldersSeen: 0 }), FACTS).status).toBe('UNKNOWN');
  });
  it('ERROR when the provider call failed', () => {
    expect(checkTop10(rugErr(), FACTS).status).toBe('ERROR');
  });
});

describe('check 8 — dev wallet concentration', () => {
  it('PASS at or below 5%', () => {
    expect(checkDevWallet(okCtx({ devPct: 5 }), FACTS).status).toBe('PASS');
  });
  it('FAIL above 5%', () => {
    const r = checkDevWallet(okCtx({ devPct: 5.1 }), FACTS);
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('DEV_CONCENTRATION');
  });
  it('UNKNOWN when creator balance or supply is unreported', () => {
    expect(checkDevWallet(okCtx({ devPct: null }), FACTS).status).toBe('UNKNOWN');
  });
  it('ERROR when the provider call failed', () => {
    expect(checkDevWallet(rugErr(), FACTS).status).toBe('ERROR');
  });
});

describe('check 9 — insiders', () => {
  it('PASS with zero insider holders and zero graph hits', () => {
    expect(checkInsiders(okCtx(), FACTS).status).toBe('PASS');
  });
  it('FAIL on insider-flagged holders', () => {
    const r = checkInsiders(okCtx({ insiderHolders: 1 }), FACTS);
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('INSIDERS_DETECTED');
  });
  it('FAIL on insider graph hits alone, with components in evidence', () => {
    const r = checkInsiders(okCtx({ graphInsiders: 48 }), FACTS);
    expect(r.status).toBe('FAIL');
    expect(r.evidence).toMatchObject({ insiderHolders: 0, graphInsiders: 48, total: 48 });
  });
  it('UNKNOWN when neither component is reported', () => {
    expect(checkInsiders(okCtx({ insiderHolders: null, graphInsiders: null }), FACTS).status).toBe('UNKNOWN');
  });
  it('ERROR when the provider call failed', () => {
    expect(checkInsiders(rugErr(), FACTS).status).toBe('ERROR');
  });
});

describe('check 10 — pool liquidity depth', () => {
  it('PASS with deep liquidity and a valid price', () => {
    expect(checkPoolLiquidity(okCtx(), FACTS).status).toBe('PASS');
  });
  it('FAIL NO_POOL when DexScreener reports no pair (a genuine finding, not an error)', () => {
    const r = checkPoolLiquidity(ctx(rugRecord(baseRug()), dexRecord(null, undefined, 0)), FACTS);
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('NO_POOL');
  });
  it('FAIL NO_PRICE when the pool has no usable quote', () => {
    const r = checkPoolLiquidity(okCtx({}, { priceUsd: 0 }), FACTS);
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('NO_PRICE');
  });
  it('FAIL THIN_POOL below $30k', () => {
    const r = checkPoolLiquidity(okCtx({}, { liquidityUsd: 29999 }), FACTS);
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('THIN_POOL');
  });
  it('UNKNOWN when the pool reports no USD liquidity', () => {
    expect(checkPoolLiquidity(okCtx({}, { liquidityUsd: null }), FACTS).status).toBe('UNKNOWN');
  });
  it('ERROR when the provider call failed', () => {
    expect(checkPoolLiquidity(dexErr(), FACTS).status).toBe('ERROR');
  });
});

describe('check 11 — ticket share', () => {
  it('PASS when the $25 ticket is <= 1% of the pool', () => {
    expect(checkTicketShare(okCtx({}, { liquidityUsd: 100000 }), FACTS).status).toBe('PASS');
  });
  it('FAIL when the ticket exceeds 1% of the pool', () => {
    const r = checkTicketShare(okCtx({}, { liquidityUsd: 2000 }), FACTS);
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('TICKET_SHARE_TOO_HIGH');
  });
  it('UNKNOWN when there is no pool or no liquidity figure', () => {
    expect(checkTicketShare(ctx(rugRecord(baseRug()), dexRecord(null, undefined, 0)), FACTS).status).toBe('UNKNOWN');
    expect(checkTicketShare(okCtx({}, { liquidityUsd: null }), FACTS).status).toBe('UNKNOWN');
  });
  it('ERROR when the provider call failed', () => {
    expect(checkTicketShare(dexErr(), FACTS).status).toBe('ERROR');
  });
});

describe('check 12 — pool age window', () => {
  it('PASS inside 30m–72h', () => {
    expect(checkPoolAge(okCtx({}, { ageMin: 120 }), FACTS).status).toBe('PASS');
  });
  it('FAIL TOO_FRESH under 30 minutes', () => {
    const r = checkPoolAge(okCtx({}, { ageMin: 10 }), FACTS);
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('TOO_FRESH');
  });
  it('FAIL TOO_OLD beyond 72 hours', () => {
    const r = checkPoolAge(okCtx({}, { ageMin: 73 * 60 }), FACTS);
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('TOO_OLD');
  });
  it('UNKNOWN when the pool reports no creation timestamp', () => {
    expect(checkPoolAge(okCtx({}, { ageMin: null, pairCreatedAt: null }), FACTS).status).toBe('UNKNOWN');
  });
  it('ERROR when the provider call failed', () => {
    expect(checkPoolAge(dexErr(), FACTS).status).toBe('ERROR');
  });
});

describe('check 13 — sell activity / honeypot', () => {
  it('PASS with two-way flow', () => {
    expect(checkSellActivity(okCtx({}, { buys1h: 50, sells1h: 30 })).status).toBe('PASS');
  });
  it('PASS when buys are below the 20 threshold even with zero sells', () => {
    expect(checkSellActivity(okCtx({}, { buys1h: 10, sells1h: 0 })).status).toBe('PASS');
  });
  it('FAIL NO_SELLS on the honeypot signature (20+ buys, 0 sells)', () => {
    const r = checkSellActivity(okCtx({}, { buys1h: 42, sells1h: 0 }));
    expect(r.status).toBe('FAIL');
    expect(r.reasonCode).toBe('NO_SELLS');
  });
  it('UNKNOWN when transaction counts are not reported', () => {
    expect(checkSellActivity(okCtx({}, { buys1h: null, sells1h: null })).status).toBe('UNKNOWN');
  });
  it('ERROR when the provider call failed', () => {
    expect(checkSellActivity(dexErr()).status).toBe('ERROR');
  });
});

describe('check 14 — social evidence', () => {
  it('UNKNOWN with SOCIAL_EVIDENCE_UNAVAILABLE — never fabricated, non-blocking', () => {
    const r = checkSocialEvidence();
    expect(r.status).toBe('UNKNOWN');
    expect(r.reasonCode).toBe('SOCIAL_EVIDENCE_UNAVAILABLE');
    expect(r.mandatory).toBe(false);
  });
});

describe('runAllChecks', () => {
  it('returns 14 checks in Trade 01 order', () => {
    const all = runAllChecks(okCtx());
    expect(all.map((c) => c.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  });
});
