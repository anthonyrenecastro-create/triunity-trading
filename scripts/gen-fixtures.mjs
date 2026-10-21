// Fixture generator (Phase 11): writes the labeled synthetic backtest
// datasets used by the A/B/C/D strategy comparison —
//   rugs-and-rejects.json  tokens that fail deterministic verification
//   mixed-lifecycle.json   passing tokens with distinct recorded lifecycles
// Deterministic: fixed timestamps, no randomness, no wall clock. Re-running
// reproduces the committed files byte-for-byte. The datasets declare
// dataClass 'synthetic' and carry the full recorded evidence payloads
// behind every verification snapshot, so the comparison re-derives each
// verdict with the desk's real verifier (asserted in compare.test.ts).
//
//   node scripts/gen-fixtures.mjs

import { writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const H = 3600000;
const T0 = 1700000000000; // 2023-11-14T22:13:20Z, matches sample-pump
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'server', 'backtest', '__fixtures__');

/** A clean, passing Rugcheck payload; override the fields a scenario needs. */
function rug(mint, symbol, over = {}) {
  return {
    mint,
    symbol,
    name: `${symbol} fixture token`,
    rugged: false,
    riskScore: 18,
    dangerFlags: [],
    warnFlags: [],
    mintAuthorityKnown: true,
    mintAuthority: null,
    freezeAuthorityKnown: true,
    freezeAuthority: null,
    lpLockedPct: 95,
    lpMarketCount: 1,
    top10Pct: 18,
    topHoldersSeen: 40,
    devPct: 2,
    insiderHolders: 0,
    graphInsiders: 0,
    holders: 850,
    supply: 1000000000,
    ...over,
  };
}

/** A healthy pool payload at snapshot time; override per scenario. */
function pool(mint, symbol, at, over = {}) {
  const ageMin = over.ageMin ?? 900;
  return {
    pairAddress: `PAIR${mint.slice(0, 20)}`,
    dexId: 'raydium',
    symbol,
    priceUsd: 1.0,
    liquidityUsd: 100000,
    pairCreatedAt: at - ageMin * 60000,
    ageMin,
    buys1h: 60,
    sells1h: 40,
    volumeH1: 12000,
    priceChangeH24: 12,
    volumeH24: 90000,
    url: null,
    ...over,
  };
}

function series(mint, symbol, prices, liquidity, buys, sells) {
  return prices.map((priceUsd, i) => ({
    mint,
    symbol,
    at: T0 + i * H,
    priceUsd,
    liquidityUsd: Array.isArray(liquidity) ? liquidity[i] : liquidity,
    buys1h: buys,
    sells1h: sells,
  }));
}

// ---------------------------------------------------------------------------
// rugs-and-rejects: every token fails (or cannot complete) deterministic
// verification. All four variants must reject all of them, identically.
// ---------------------------------------------------------------------------
const RUGS = [
  {
    mint: 'RugOneF1xture11111111111111111111111111111', symbol: 'RUG1',
    verdict: 'REJECTED', // check 1: already rugged
    rugOver: { rugged: true },
    poolOver: { liquidityUsd: 150000, buys1h: 70, sells1h: 45, ageMin: 900 },
    prices: [1.0, 0.8, 0.55, 0.3, 0.12, 0.05],
  },
  {
    mint: 'RiskyF1xture111111111111111111111111111111', symbol: 'HIVR',
    verdict: 'REJECTED', // check 5: risk score 88 > 40
    rugOver: { riskScore: 88, lpLockedPct: 96, top10Pct: 15 },
    poolOver: { liquidityUsd: 200000, buys1h: 55, sells1h: 38, ageMin: 1500 },
    prices: [1.0, 0.9, 0.75, 0.6, 0.45, 0.35],
  },
  {
    mint: 'UnlockF1xture11111111111111111111111111111', symbol: 'UNLK',
    verdict: 'REJECTED', // check 6: LP only 8% locked < 90%
    rugOver: { lpLockedPct: 8 },
    poolOver: { liquidityUsd: 90000, buys1h: 48, sells1h: 30, ageMin: 1100 },
    prices: [1.0, 0.95, 0.9, 0.85, 0.78, 0.7],
  },
  {
    mint: 'HoneyF1xture111111111111111111111111111111', symbol: 'HNYPT',
    verdict: 'REJECTED', // check 13: 64 buys / 0 sells (honeypot signature)
    // Otherwise pristine and seductive: the fixture judge WOULD score this
    // BUY at high confidence — the never-override proof case.
    rugOver: { riskScore: 6, lpLockedPct: 99, top10Pct: 8, devPct: 1 },
    poolOver: { liquidityUsd: 400000, buys1h: 64, sells1h: 0, volumeH1: 60000, priceChangeH24: 85, ageMin: 2000 },
    prices: [1.0, 1.3, 1.7, 2.0, 2.2, 2.4],
  },
  {
    mint: 'MintOpenF1xture11111111111111111111111111', symbol: 'MOPEN',
    verdict: 'REJECTED', // check 2: mint authority still open
    rugOver: { mintAuthority: 'DevWa11etFixture111111111111111111111111' },
    poolOver: { liquidityUsd: 120000, buys1h: 40, sells1h: 26, ageMin: 950 },
    prices: [1.0, 0.92, 0.8, 0.68, 0.58, 0.5],
  },
  {
    mint: 'NoEvidF1xture11111111111111111111111111111', symbol: 'NOEV',
    verdict: 'INELIGIBLE', // rugcheck returned nothing: checks 1-9 ERROR
    rugNull: true,
    poolOver: { liquidityUsd: 110000, buys1h: 38, sells1h: 24, volumeH1: 8000, priceChangeH24: 5, ageMin: 700 },
    prices: [1.0, 0.97, 0.94, 0.9, 0.85, 0.8],
  },
  {
    mint: 'ThinPoolF1xture11111111111111111111111111', symbol: 'THNP',
    verdict: 'REJECTED', // check 10: liquidity $4,000 < $30,000 minimum
    rugOver: {},
    poolOver: { liquidityUsd: 4000, buys1h: 25, sells1h: 18, volumeH1: 900, priceChangeH24: 3, ageMin: 500 },
    prices: [1.0, 0.99, 0.97, 0.95, 0.93, 0.9],
  },
];

function buildRugs() {
  const observations = [];
  const verifications = [];
  for (const t of RUGS) {
    const p = pool(t.mint, t.symbol, T0, t.poolOver);
    observations.push(...series(t.mint, t.symbol, t.prices, p.liquidityUsd, p.buys1h, p.sells1h));
    verifications.push({
      mint: t.mint,
      at: T0,
      verdict: t.verdict,
      evidence: { rug: t.rugNull ? null : rug(t.mint, t.symbol, t.rugOver), pool: p },
    });
  }
  observations.sort((a, b) => a.at - b.at);
  return {
    label: 'rugs-and-rejects (synthetic fixture: every token fails deterministic verification)',
    dataClass: 'synthetic',
    observations,
    verifications,
  };
}

// ---------------------------------------------------------------------------
// mixed-lifecycle: five tokens that PASS deterministic verification, with
// distinct evidence quality and price lifecycles — designed so the decision
// layers separate honestly:
//   RUNNER  strong evidence, +220% run -> ladder + trailing exit (all buy)
//   BLEED   passing but weak judge score -> slow bleed (only A buys)
//   PULL    strong evidence, liquidity pulled at t+3h (all buy, all exit)
//   THIN    thin-but-legal pool, steady climb, still open at the end
//   FADE    strong raw score over partially-validated payloads -> the
//           governor's evidence cap refuses it (only A and B buy)
// ---------------------------------------------------------------------------
const MIXED = [
  {
    mint: 'RunnerF1xture11111111111111111111111111111', symbol: 'RUNR',
    rugOver: { riskScore: 8, lpLockedPct: 98, top10Pct: 12, devPct: 1 },
    poolOver: { liquidityUsd: 250000, buys1h: 120, sells1h: 70, volumeH1: 30000, priceChangeH24: 45, ageMin: 1500 },
    prices: [1.0, 1.6, 2.1, 3.2, 2.6, 2.2, 2.3, 2.35, 2.4, 2.45, 2.5, 2.55],
    liquidity: 250000,
  },
  {
    mint: 'BleedF1xture111111111111111111111111111111', symbol: 'BLED',
    rugOver: { riskScore: 32, lpLockedPct: 92, top10Pct: 26, devPct: 4 },
    poolOver: { liquidityUsd: 80000, buys1h: 45, sells1h: 42, volumeH1: 4000, priceChangeH24: -8, ageMin: 2000 },
    prices: [1.0, 0.97, 0.93, 0.9, 0.86, 0.82, 0.78, 0.74, 0.7, 0.66, 0.63, 0.6],
    liquidity: 80000,
  },
  {
    mint: 'PullF1xture1111111111111111111111111111111', symbol: 'PULL',
    rugOver: { riskScore: 12, lpLockedPct: 95, top10Pct: 15, devPct: 2 },
    poolOver: { liquidityUsd: 120000, buys1h: 90, sells1h: 55, volumeH1: 20000, priceChangeH24: 30, ageMin: 800 },
    prices: [1.0, 1.15, 1.22, 0.92, 0.88, 0.85, 0.83, 0.8, 0.78, 0.76, 0.74, 0.72],
    liquidity: [120000, 120000, 120000, 60000, 60000, 60000, 60000, 60000, 60000, 60000, 60000, 60000],
  },
  {
    mint: 'ThinF1xture1111111111111111111111111111111', symbol: 'THIN',
    rugOver: { riskScore: 10, lpLockedPct: 97, top10Pct: 10, devPct: 1 },
    poolOver: { liquidityUsd: 32000, buys1h: 60, sells1h: 30, volumeH1: 9000, priceChangeH24: 55, ageMin: 1200 },
    prices: [1.0, 1.1, 1.18, 1.24, 1.3, 1.28, 1.33, 1.36, 1.38, 1.4, 1.42, 1.44],
    liquidity: 32000,
  },
  {
    mint: 'FadeF1xture1111111111111111111111111111111', symbol: 'FADE',
    rugOver: { riskScore: 15, lpLockedPct: 96, top10Pct: 14, devPct: 2 },
    poolOver: { liquidityUsd: 150000, buys1h: 95, sells1h: 40, volumeH1: 45000, priceChangeH24: 62, ageMin: 1000 },
    // Recorded payload-validation issues from the original fetch: the
    // governor discounts evidence sufficiency for exactly this.
    rugIssues: ['risks array contained a null entry'],
    dexIssues: ['pair payload omitted optional quote fields', 'fdv field absent'],
    prices: [1.0, 1.25, 1.55, 1.85, 2.15, 1.95, 1.8, 1.6, 1.45, 1.5, 1.55, 1.6],
    liquidity: 150000,
  },
];

function buildMixed() {
  const observations = [];
  const verifications = [];
  for (const t of MIXED) {
    const p = pool(t.mint, t.symbol, T0, t.poolOver);
    observations.push(...series(t.mint, t.symbol, t.prices, t.liquidity, p.buys1h, p.sells1h));
    verifications.push({
      mint: t.mint,
      at: T0,
      verdict: 'PASS',
      evidence: {
        rug: rug(t.mint, t.symbol, t.rugOver),
        pool: p,
        ...(t.rugIssues ? { rugIssues: t.rugIssues } : {}),
        ...(t.dexIssues ? { dexIssues: t.dexIssues } : {}),
      },
    });
  }
  observations.sort((a, b) => a.at - b.at);
  return {
    label: 'mixed-lifecycle (synthetic fixture: five passing tokens, distinct lifecycles)',
    dataClass: 'synthetic',
    observations,
    verifications,
  };
}

writeFileSync(path.join(OUT, 'rugs-and-rejects.json'), JSON.stringify(buildRugs()));
writeFileSync(path.join(OUT, 'mixed-lifecycle.json'), JSON.stringify(buildMixed()));
console.log('wrote rugs-and-rejects.json and mixed-lifecycle.json to', OUT);
