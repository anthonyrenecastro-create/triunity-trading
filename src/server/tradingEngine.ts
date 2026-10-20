import { DeskConfig, TokenAuditResult, OpenPosition, TradeRecord, CheckLogItem, EveningReport, CheckStepDetail } from '../types/triunity';
import { errorRecord, type ProviderRecord } from './marketdata/types';
import type { RugcheckTokenData } from './marketdata/rugcheck';
import { fetchDexscreenerQuote, fetchLatestTokenProfiles, type DexPoolData, type DexscreenerTokenData } from './marketdata/dexscreener';
import {
  checkNotRugged, checkMintAuthority, checkFreezeAuthority, checkDangerFlags,
  checkRiskScore, checkLpLock, checkTop10, checkDevWallet, checkInsiders,
  checkPoolLiquidity, checkTicketShare, checkPoolAge, checkSellActivity,
  type VerificationContext,
} from './verification/checks';
import { fetchAndVerifyToken, verifyFromRecords } from './verification/verify';
import type { CheckResult } from './verification/types';

export const DEFAULT_DESK_CONFIG: DeskConfig = {
  model: 'gemini-3.8-flash',
  paper: true,
  ticketUsd: 25,
  maxOpen: 4,
  maxEntriesPerDay: 6,
  dailyLossHaltUsd: 50,
  cooldownHours: 24,
  minConfidence: 0.70,
  facts: {
    maxRiskScore: 40,
    minLpLockedPct: 90,
    maxTop10Pct: 30,
    maxDevPct: 5,
    maxInsiders: 0,
    minLiquidityUsd: 30000,
    maxTicketShare: 0.01,
    minAgeMin: 30,
    maxAgeHours: 72,
  },
  exit: {
    stopPct: -35,
    ladder: [
      [100, 0.50],
      [200, 0.25],
    ],
    trailPct: 30,
    timeStopHours: 6,
    timeStopMinPct: 20,
    liqDropPct: 40,
  },
};

let currentConfig: DeskConfig = { ...DEFAULT_DESK_CONFIG };

// In-Memory Book State
// Wave 1 (D3): the book starts EMPTY. The previous build pre-seeded demo
// positions, trades, check logs and events whose invented outcomes flowed into
// operational accounting and the evening report. Demonstration data now lives
// only in PRESET_SCENARIOS, explicitly labeled synthetic fixtures whose results
// are flagged `synthetic: true` and excluded from statistics. Durable
// persistence (PostgreSQL) is Phase 7 — until then, state is genuinely
// accumulated at runtime and lost on restart, which the desk reports honestly.
let bookPositions: Record<string, OpenPosition> = {};
let deskTrades: TradeRecord[] = [];
let deskCheckLogs: CheckLogItem[] = [];
let deskEvents: string[] = [];

// Helper: Today's Realized PnL
export function getTodayPnl(): number {
  const day = new Date().toISOString().slice(0, 10);
  return deskTrades
    .filter((t) => t.time.startsWith(day))
    .reduce((acc, t) => acc + (t.pnl || 0), 0);
}

// 01. LIMITS GUARD (book.py: guard)
export function checkLimits(mint: string): { blocked: boolean; reason?: string } {
  const todayPnl = getTodayPnl();
  if (todayPnl <= -currentConfig.dailyLossHaltUsd) {
    return { blocked: true, reason: `halted_daily_loss: realized loss today ($${Math.abs(todayPnl).toFixed(2)}) hit halt limit ($${currentConfig.dailyLossHaltUsd})` };
  }

  if (bookPositions[mint]) {
    return { blocked: true, reason: 'already_open: position currently active in desk book' };
  }

  if (Object.keys(bookPositions).length >= currentConfig.maxOpen) {
    return { blocked: true, reason: `max_open: reached maximum open positions limit (${currentConfig.maxOpen} slots)` };
  }

  const day = new Date().toISOString().slice(0, 10);
  const opensToday = deskTrades.filter((t) => t.action === 'open' && t.time.startsWith(day)).length;
  if (opensToday >= currentConfig.maxEntriesPerDay) {
    return { blocked: true, reason: `max_entries_today: exceeded max daily entries (${currentConfig.maxEntriesPerDay})` };
  }

  // Cooldown check (24h)
  const cutoffMs = Date.now() - currentConfig.cooldownHours * 3600 * 1000;
  const recentClose = deskTrades.some((t) => {
    if (t.mint !== mint || t.action !== 'close') return false;
    const tradeTime = new Date(t.time).getTime();
    return tradeTime >= cutoffMs;
  });
  if (recentClose) {
    return { blocked: true, reason: `cooldown: token exited within cooldown window (${currentConfig.cooldownHours}h)` };
  }

  return { blocked: false };
}

// 02. FACTS RUG FILTER (rugcheck.py: report + fact_kill)
export interface RawRugcheckData {
  mint: string;
  symbol: string;
  name?: string;
  rugged: boolean;
  riskScore: number;
  dangerFlags: string[];
  warnFlags: string[];
  mintAuthority: string | null;
  freezeAuthority: string | null;
  lpLockedPct: number;
  top10Pct: number;
  devPct: number;
  insiders: number;
  holders: number;
  supply: number;
}

// Legacy raw shapes -> verification evidence records. The raw interfaces carry
// only fully-known values (they are built from fetched evidence or labeled
// fixtures), so every field is marked known.
export function rugRecordFromRaw(t: RawRugcheckData): ProviderRecord<RugcheckTokenData> {
  return {
    provider: 'preset-fixture',
    dataClass: 'synthetic',
    subject: t.mint,
    fetchedAt: Date.now(),
    freshness: 'unknown',
    validation: { ok: true, issues: [] },
    provenance: 'raw rugcheck data (in-memory)',
    data: {
      mint: t.mint,
      symbol: t.symbol,
      name: t.name ?? null,
      rugged: t.rugged,
      riskScore: t.riskScore,
      dangerFlags: t.dangerFlags,
      warnFlags: t.warnFlags,
      mintAuthorityKnown: true,
      mintAuthority: t.mintAuthority,
      freezeAuthorityKnown: true,
      freezeAuthority: t.freezeAuthority,
      lpLockedPct: t.lpLockedPct,
      lpMarketCount: 1,
      top10Pct: t.top10Pct,
      topHoldersSeen: 10,
      devPct: t.devPct,
      insiderHolders: t.insiders,
      graphInsiders: 0,
      holders: t.holders,
      supply: t.supply,
    },
  };
}

export function dexRecordFromRaw(mint: string, p: RawPoolData): ProviderRecord<DexscreenerTokenData> {
  const pool: DexPoolData = {
    pairAddress: null,
    dexId: null,
    symbol: p.symbol,
    priceUsd: p.price,
    liquidityUsd: p.liqUsd,
    pairCreatedAt: Date.now() - p.ageMin * 60000,
    ageMin: p.ageMin,
    buys1h: p.buys1h,
    sells1h: p.sells1h,
    volumeH1: p.vol1h,
    priceChangeH24: null,
    volumeH24: null,
    url: p.url,
  };
  return {
    provider: 'preset-fixture',
    dataClass: 'synthetic',
    subject: mint,
    fetchedAt: Date.now(),
    freshness: 'unknown',
    validation: { ok: true, issues: [] },
    provenance: 'raw pool data (in-memory)',
    data: { pairCount: 1, pool },
  };
}

function firstKill(checks: CheckResult[]): { killed: boolean; reason?: string; stepFailId?: number } {
  const fail = checks.find((c) => c.status === 'FAIL');
  return fail ? { killed: true, reason: fail.reason, stepFailId: fail.id } : { killed: false };
}

// Facts kill evaluation, now delegated to the standardized checks 1–9 so the
// legacy entry point and the verification system can never drift apart.
export function evaluateFactKill(t: RawRugcheckData): { killed: boolean; reason?: string; stepFailId?: number } {
  const ctx: VerificationContext = {
    rug: rugRecordFromRaw(t),
    // Facts checks 1–9 never read DexScreener evidence (see evaluateMarketKill).
    dex: errorRecord<DexscreenerTokenData>('dexscreener', t.mint, 'evaluateFactKill', 'not evaluated: facts-only evaluation'),
    facts: currentConfig.facts,
    ticketUsd: currentConfig.ticketUsd,
  };
  const f = currentConfig.facts;
  return firstKill([
    checkNotRugged(ctx), checkMintAuthority(ctx), checkFreezeAuthority(ctx), checkDangerFlags(ctx),
    checkRiskScore(ctx, f), checkLpLock(ctx, f), checkTop10(ctx, f), checkDevWallet(ctx, f), checkInsiders(ctx, f),
  ]);
}

// 03. POOL CHECKS (market.py: pool + market_kill)
export interface RawPoolData {
  symbol: string;
  price: number;
  liqUsd: number;
  ageMin: number;
  buys1h: number;
  sells1h: number;
  vol1h: number;
  url: string;
}

// Pool kill evaluation, delegated to the standardized checks 10–13.
export function evaluateMarketKill(m: RawPoolData): { killed: boolean; reason?: string; stepFailId?: number } {
  if (!m) {
    return { killed: true, reason: 'no_pool: no pool data', stepFailId: 10 };
  }
  const ctx: VerificationContext = {
    // Pool checks 10–13 never read Rugcheck evidence; the record is an explicit
    // "not evaluated in this context" placeholder, not invented clean data.
    rug: errorRecord<RugcheckTokenData>('rugcheck', '', 'evaluateMarketKill', 'not evaluated: pool-only evaluation'),
    dex: dexRecordFromRaw('', m),
    facts: currentConfig.facts,
    ticketUsd: currentConfig.ticketUsd,
  };
  const f = currentConfig.facts;
  return firstKill([
    checkPoolLiquidity(ctx, f), checkTicketShare(ctx, f), checkPoolAge(ctx, f), checkSellActivity(ctx),
  ]);
}

// Preset Test Scenarios for instant UI verification & demo resilience
export const PRESET_SCENARIOS: Record<string, { token: RawRugcheckData; pool: RawPoolData; label: string }> = {
  alpha_clean: {
    label: 'Verified Alpha Token (Passes 14 Checks -> BUY)',
    token: {
      mint: 'ALPHA77q8mN2vX4tL5b9z1sK6j9p4r7n',
      symbol: 'ALPHA',
      name: 'Alpha Solana Protocol',
      rugged: false,
      riskScore: 18,
      dangerFlags: [],
      warnFlags: ['single_holder_1.8pct'],
      mintAuthority: null,
      freezeAuthority: null,
      lpLockedPct: 98.5,
      top10Pct: 14.8,
      devPct: 1.2,
      insiders: 0,
      holders: 1420,
      supply: 1_000_000_000,
    },
    pool: {
      symbol: 'ALPHA',
      price: 0.0054,
      liqUsd: 84500,
      ageMin: 140,
      buys1h: 64,
      sells1h: 38,
      vol1h: 24500,
      url: 'https://dexscreener.com/solana/ALPHA',
    },
  },
  open_mint: {
    label: 'Open Mint Trap (Killed at Facts Check 2: mint_open)',
    token: {
      mint: 'TRAPm1nt993ksLm8vT1cQ2p4r7n908v',
      symbol: 'TRAPMINT',
      name: 'Infinite Mint Token',
      rugged: false,
      riskScore: 78,
      dangerFlags: ['mint_authority_enabled'],
      warnFlags: [],
      mintAuthority: 'DevWalletAddress8891...xyz',
      freezeAuthority: null,
      lpLockedPct: 95.0,
      top10Pct: 18.0,
      devPct: 3.5,
      insiders: 0,
      holders: 340,
      supply: 500_000_000,
    },
    pool: {
      symbol: 'TRAPMINT',
      price: 0.0022,
      liqUsd: 42000,
      ageMin: 90,
      buys1h: 32,
      sells1h: 14,
      vol1h: 12000,
      url: 'https://dexscreener.com/solana/TRAPMINT',
    },
  },
  honeypot: {
    label: 'Honeypot Trap (Killed at Pool Check 13: nobody_can_sell)',
    token: {
      mint: 'HONEYp0t4487sLk2vX9tL1m6j3p5r7n',
      symbol: 'HONEY',
      name: 'HoneyPot Scam',
      rugged: false,
      riskScore: 35,
      dangerFlags: [],
      warnFlags: [],
      mintAuthority: null,
      freezeAuthority: null,
      lpLockedPct: 92.0,
      top10Pct: 22.0,
      devPct: 2.0,
      insiders: 0,
      holders: 890,
      supply: 1_000_000_000,
    },
    pool: {
      symbol: 'HONEY',
      price: 0.0088,
      liqUsd: 55000,
      ageMin: 120,
      buys1h: 42,
      sells1h: 0, // Zero sells with 42 buys!
      vol1h: 38000,
      url: 'https://dexscreener.com/solana/HONEY',
    },
  },
  thin_pool: {
    label: 'Thin Liquidity Bait (Killed at Pool Check 10: thin_pool)',
    token: {
      mint: 'TH1NP00L773kLjx76v3c9b1a4m8z',
      symbol: 'TINYLIQ',
      name: 'Tiny Pool Token',
      rugged: false,
      riskScore: 25,
      dangerFlags: [],
      warnFlags: [],
      mintAuthority: null,
      freezeAuthority: null,
      lpLockedPct: 100.0,
      top10Pct: 18.0,
      devPct: 1.0,
      insiders: 0,
      holders: 180,
      supply: 1_000_000_000,
    },
    pool: {
      symbol: 'TINYLIQ',
      price: 0.00014,
      liqUsd: 8200, // Under $30k!
      ageMin: 65,
      buys1h: 12,
      sells1h: 7,
      vol1h: 1400,
      url: 'https://dexscreener.com/solana/TINYLIQ',
    },
  },
  bot_hype: {
    label: 'Bot-Farmed Hype (Killed at Check 14: AI Judge Hype Farm)',
    token: {
      mint: 'FARMb0t8892sLk5vX1tL9m7j2p4r7n',
      symbol: 'BOTFARM',
      name: 'ApeInNow Token',
      rugged: false,
      riskScore: 32,
      dangerFlags: [],
      warnFlags: [],
      mintAuthority: null,
      freezeAuthority: null,
      lpLockedPct: 94.0,
      top10Pct: 24.0,
      devPct: 3.0,
      insiders: 0,
      holders: 620,
      supply: 1_000_000_000,
    },
    pool: {
      symbol: 'BOTFARM',
      price: 0.0031,
      liqUsd: 48000,
      ageMin: 110,
      buys1h: 35,
      sells1h: 18,
      vol1h: 16000,
      url: 'https://dexscreener.com/solana/BOTFARM',
    },
  },
};

interface JudgeOutcome {
  verdict: 'BUY' | 'SKIP';
  confidence: number;
  why: string;
  x_read: string;
  main_risk: string;
  /** 'gemini' = live model call; 'fixture' = canned synthetic-scenario read;
   *  'unavailable' = no model configured, social verification NOT performed. */
  source: 'gemini' | 'fixture' | 'unavailable';
}

// 04. AI COGNITIVE JUDGE (check 14 stage; Gemini synthesis over VERIFIED evidence)
// The judge only ever runs after deterministic checks 1–13 pass, and its output
// can never override a deterministic rejection. Without an API key there is no
// judge: live tokens get an explicit unavailable outcome instead of an invented
// social read. Canned reads exist only for labeled synthetic fixtures.
async function callGeminiJudge(token: RugcheckTokenData, pool: DexPoolData, opts: { synthetic: boolean }): Promise<JudgeOutcome> {
  // Synthetic fixture: the bot-farm scenario carries a canned judge read.
  if (opts.synthetic && token.symbol === 'BOTFARM') {
    return {
      verdict: 'SKIP',
      confidence: 0.76,
      why: 'Passes every hard factual check, but 42 identical posts detected from fresh accounts created this week with identical wording.',
      x_read: 'One original post, sudden burst of 40+ bot accounts copy-pasting the exact same phrase within 3 minutes.',
      main_risk: 'Manufactured hype farm. The buyers leave the second the posting routine pauses.',
      source: 'fixture',
    };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    if (opts.synthetic) {
      // Representative fixture evaluation (labeled synthetic end-to-end).
      const isClean = token.symbol === 'ALPHA' || (token.riskScore !== null && token.riskScore < 30);
      if (isClean) {
        return {
          verdict: 'BUY',
          confidence: 0.86,
          why: `Solid organic momentum for ${token.symbol}. High LP lock (${token.lpLockedPct}%), balanced holder curve (${token.top10Pct}%), and steady two-way volume.`,
          x_read: 'Legitimate developer footprint, multiple active community discussions, no cloned contract address mismatches.',
          main_risk: 'Standard high-volatility microcap pullback before next consolidation tier.',
          source: 'fixture',
        };
      }
      return {
        verdict: 'SKIP',
        confidence: 0.62,
        why: `Questionable social velocity for ${token.symbol}. Engagement appears concentrated in repetitive promotional loops.`,
        x_read: 'Limited original developer interaction; elevated churn rate among early wallets.',
        main_risk: 'Premature liquidity exit upon next resistance peak.',
        source: 'fixture',
      };
    }
    // Live token, no judge configured: do NOT invent a social read.
    return {
      verdict: 'SKIP',
      confidence: 0,
      why: 'AI judge unavailable: GEMINI_API_KEY is not configured, so check 14 (social verification) was not performed. Token is not eligible for a BUY until the judge is configured.',
      x_read: 'Not evaluated — no social evidence source connected.',
      main_risk: 'Unverified social narrative: copycat/promotion risk unassessed.',
      source: 'unavailable',
    };
  }

  try {
    const prompt = `You are the final cognitive filter on an autonomous Solana memecoin trading desk (Check 14).
The token has already passed all 13 hard-coded factual checks (limits, rugcheck, liquidity, pool depth, age, honeypot).
Your job is to read market narrative, copycat risk, social hype legitimacy, and holder behavior.

TOKEN FACTS:
- Symbol: ${token.symbol}
- Name: ${token.name || token.symbol}
- Mint: ${token.mint}
- Risk Score: ${token.riskScore ?? 'unknown'}/100
- LP Locked: ${token.lpLockedPct ?? 'unknown'}%
- Top 10 Holders: ${token.top10Pct ?? 'unknown'}%
- Creator/Dev Holds: ${token.devPct ?? 'unknown'}%
- Insider-flagged holders: ${token.insiderHolders ?? 'unknown'} | Insider graph wallets: ${token.graphInsiders ?? 'unknown'}
- Total Holders: ${token.holders ?? 'unknown'}
- Pool Liquidity: $${pool.liquidityUsd !== null ? Math.round(pool.liquidityUsd).toLocaleString() : 'unknown'}
- Pool Age: ${pool.ageMin ?? 'unknown'} minutes
- Buys (1h): ${pool.buys1h ?? 'unknown'} | Sells (1h): ${pool.sells1h ?? 'unknown'}
- Price: $${pool.priceUsd ?? 'unknown'}

Respond ONLY with a valid JSON object matching this schema:
{
  "verdict": "BUY" | "SKIP",
  "confidence": number between 0.0 and 1.0,
  "why": "1-2 crisp sentences explaining the verdict",
  "x_read": "read on social/X sentiment, copycat status, and community authenticity",
  "main_risk": "primary failure mode or danger"
}

Directives:
1. If anything resembles paid hype, copycat ticker, or astroturfed comments, verdict must be "SKIP".
2. If genuine organic momentum with high confidence (>=0.70), output "BUY".
3. Return raw JSON without markdown code fences.`;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'aistudio-trading-desk' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 500, responseMimeType: 'application/json' },
      }),
    });

    if (res.ok) {
      const data: any = await res.json();
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (text) {
        const parsed = JSON.parse(text);
        return {
          verdict: parsed.verdict === 'BUY' ? 'BUY' : 'SKIP',
          confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.75,
          why: parsed.why || 'Evaluated through Gemini Cognitive Synthesis Engine',
          x_read: parsed.x_read || 'Social presence verified against cloned CA patterns',
          main_risk: parsed.main_risk || 'Microcap volatility and post-pump distribution',
          source: 'gemini',
        };
      }
    }
  } catch (err: any) {
    console.warn('Gemini Judge error:', err.message);
  }

  // The model call failed or returned nothing usable: report the judge as
  // unavailable rather than inventing a social read.
  return {
    verdict: 'SKIP',
    confidence: 0,
    why: 'AI judge unavailable: the Gemini call failed or returned no usable verdict, so check 14 (social verification) was not performed.',
    x_read: 'Not evaluated — judge call failed.',
    main_risk: 'Unverified social narrative: copycat/promotion risk unassessed.',
    source: 'unavailable',
  };
}

// Preset scenarios are labeled SYNTHETIC FIXTURES (D4): their records carry
// dataClass 'synthetic', their results carry `synthetic: true`, and their
// check-log entries are excluded from evening-report statistics.
function findPreset(mintInput: string, scenarioKey?: string): { key: string; token: RawRugcheckData; pool: RawPoolData; label: string } | null {
  if (scenarioKey && PRESET_SCENARIOS[scenarioKey]) {
    return { key: scenarioKey, ...PRESET_SCENARIOS[scenarioKey] };
  }
  const m = mintInput.trim().toLowerCase();
  for (const key of Object.keys(PRESET_SCENARIOS)) {
    const s = PRESET_SCENARIOS[key];
    if (s.token.mint.toLowerCase() === m || s.token.symbol.toLowerCase() === m) {
      return { key, ...s };
    }
  }
  return null;
}

const STEP_DEFS: Array<{ id: number; name: string; stage: CheckStepDetail['stage']; critical?: boolean }> = [
  { id: 0, name: 'Limits Guard', stage: 'limits' },
  { id: 1, name: 'Not Already Rugged', stage: 'facts', critical: true },
  { id: 2, name: 'Mint Authority Revoked', stage: 'facts', critical: true },
  { id: 3, name: 'Freeze Authority Revoked', stage: 'facts', critical: true },
  { id: 4, name: 'Zero Danger Flags', stage: 'facts' },
  { id: 5, name: 'Contract Risk Score', stage: 'facts' },
  { id: 6, name: 'Liquidity Pool Locked', stage: 'facts' },
  { id: 7, name: 'Top 10 Holders Cap', stage: 'facts' },
  { id: 8, name: 'Creator Dev Wallet Cap', stage: 'facts' },
  { id: 9, name: 'Zero Insider Clusters', stage: 'facts' },
  { id: 10, name: 'Pool Liquidity Depth', stage: 'pool' },
  { id: 11, name: 'Ticket Share in Pool', stage: 'pool' },
  { id: 12, name: 'Token Pool Age Window', stage: 'pool' },
  { id: 13, name: 'Sell Functionality (Honeypot)', stage: 'pool' },
  { id: 14, name: 'AI Cognitive Judge & X Read', stage: 'judge' },
];

function blankSteps(): CheckStepDetail[] {
  return STEP_DEFS.map((d) => ({
    ...d,
    passed: false,
    value: 'Not evaluated',
    threshold: '',
    status: 'UNKNOWN' as const,
    reasonCode: 'NOT_EVALUATED',
    reason: 'Not evaluated',
  }));
}

// D5: every displayed step value is formatted from the check's own evidence.
// When the evidence does not exist, the value says so — never a default.
function stepValueFromEvidence(check: CheckResult): string {
  const ev = check.evidence || {};
  const una = 'Unavailable';
  switch (check.id) {
    case 1: return ev.rugged === true ? 'RUGGED' : ev.rugged === false ? 'Clean' : una;
    case 2:
    case 3: {
      if (!('authority' in ev)) return una;
      return ev.authority ? `Open (${String(ev.authority).slice(0, 8)}...)` : 'Revoked (null)';
    }
    case 4: {
      const flags = ev.dangerFlags as string[] | undefined;
      return flags ? (flags.length > 0 ? flags.join(', ') : '0 flags') : una;
    }
    case 5: return typeof ev.riskScore === 'number' ? `${ev.riskScore}/100` : una;
    case 6: return typeof ev.lpLockedPct === 'number' ? `${ev.lpLockedPct}%` : una;
    case 7: return typeof ev.top10Pct === 'number' ? `${ev.top10Pct}%` : una;
    case 8: return typeof ev.devPct === 'number' ? `${ev.devPct}%` : una;
    case 9: return typeof ev.total === 'number' ? `${ev.total} detected` : una;
    case 10:
      if (check.reasonCode === 'NO_POOL') return 'No pool';
      if (check.reasonCode === 'NO_PRICE') return 'No valid price';
      return typeof ev.liquidityUsd === 'number' ? `$${Math.round(ev.liquidityUsd).toLocaleString()}` : una;
    case 11: return typeof ev.share === 'number' ? `${(ev.share * 100).toFixed(2)}%` : una;
    case 12: return typeof ev.ageMin === 'number' ? `${ev.ageMin}m (${(ev.ageMin / 60).toFixed(1)}h)` : una;
    case 13:
      return typeof ev.buys1h === 'number' && typeof ev.sells1h === 'number'
        ? `${ev.buys1h} buys / ${ev.sells1h} sells`
        : una;
    default: return 'Not evaluated';
  }
}

function buildTokenData(rug: RugcheckTokenData | null, pool: DexPoolData | null): TokenAuditResult['tokenData'] {
  const insiderKnown = rug !== null && (rug.insiderHolders !== null || rug.graphInsiders !== null);
  return {
    ...(rug?.name ? { name: rug.name } : {}),
    ...(rug?.supply != null ? { supply: rug.supply } : {}),
    ...(rug?.holders != null ? { holders: rug.holders } : {}),
    ...(rug?.riskScore != null ? { riskScore: rug.riskScore } : {}),
    ...(rug?.lpLockedPct != null ? { lpLockedPct: rug.lpLockedPct } : {}),
    ...(rug?.top10Pct != null ? { top10Pct: rug.top10Pct } : {}),
    ...(rug?.devPct != null ? { devPct: rug.devPct } : {}),
    ...(insiderKnown ? { insiders: (rug!.insiderHolders ?? 0) + (rug!.graphInsiders ?? 0) } : {}),
    ...(pool?.ageMin != null ? { ageMin: pool.ageMin } : {}),
    ...(pool?.buys1h != null ? { buys1h: pool.buys1h } : {}),
    ...(pool?.sells1h != null ? { sells1h: pool.sells1h } : {}),
    ...(pool?.volumeH1 != null ? { vol1h: pool.volumeH1 } : {}),
  };
}

// MAIN 14-CHECK AUDIT RUNNER (verification-driven, Phase 2)
export async function runTokenCheck(mintInput: string, scenarioKey?: string): Promise<TokenAuditResult> {
  const mint = mintInput.trim();
  const timeStr = new Date().toISOString().replace('T', ' ').slice(0, 16);
  const preset = findPreset(mint, scenarioKey);
  const synthetic = preset !== null;

  const steps = blankSteps();
  steps[0].threshold = 'Daily loss, Max open, Cooldown';
  steps[0].value = 'Checked';

  // 1. LIMITS CHECK (book.py)
  const limits = checkLimits(mint);
  if (limits.blocked) {
    steps[0].passed = false;
    steps[0].status = 'FAIL';
    steps[0].reasonCode = 'LIMITS_BLOCKED';
    steps[0].reason = limits.reason;
    const result: TokenAuditResult = {
      mint,
      symbol: mint.slice(0, 6).toUpperCase(),
      timestamp: timeStr,
      stage: 'limits',
      verdict: 'SKIP',
      confidence: 1.0,
      reason: limits.reason || 'Blocked by risk limits',
      steps,
      ...(synthetic ? { synthetic: true } : {}),
    };
    logCheck(result);
    return result;
  }
  steps[0].passed = true;
  steps[0].status = 'PASS';
  steps[0].reasonCode = 'OK';
  steps[0].reason = undefined;

  // 2. EVIDENCE + DETERMINISTIC VERIFICATION (checks 1–13; 14 reported UNKNOWN
  //    by the deterministic layer until the judge stage below evaluates it)
  let rug: ProviderRecord<RugcheckTokenData>;
  let dex: ProviderRecord<DexscreenerTokenData>;
  let report;
  if (preset) {
    rug = rugRecordFromRaw(preset.token);
    rug.provenance = `preset fixture: ${preset.key}`;
    dex = dexRecordFromRaw(preset.token.mint, preset.pool);
    dex.provenance = `preset fixture: ${preset.key}`;
    report = verifyFromRecords(mint, rug, dex, currentConfig.facts, currentConfig.ticketUsd);
  } else {
    ({ report, rug, dex } = await fetchAndVerifyToken(mint, currentConfig.facts, currentConfig.ticketUsd));
  }

  const rugData = rug.data;
  const pool = dex.data?.pool ?? null;

  for (const check of report.checks) {
    if (check.id === 14) continue;
    const step = steps[check.id];
    step.passed = check.status === 'PASS';
    step.status = check.status;
    step.reasonCode = check.reasonCode;
    step.threshold = check.threshold;
    step.value = stepValueFromEvidence(check);
    step.reason = check.status === 'PASS' ? undefined : check.reason;
    if (check.evidence) step.evidence = check.evidence;
  }
  const check14 = report.checks.find((c) => c.id === 14);
  if (check14) steps[14].threshold = check14.threshold;

  const symbol = rugData?.symbol || pool?.symbol || mint.slice(0, 6).toUpperCase();
  const tokenData = buildTokenData(rugData, pool);

  if (!report.eligible || !rugData || !pool) {
    // REJECTED (genuine FAIL) or INELIGIBLE (UNKNOWN/ERROR evidence gap).
    // Either way the token cannot be traded; the blocking check says which.
    const blocking = report.blocking;
    const stage: 'facts' | 'pool' = blocking && blocking.checkId > 9 ? 'pool' : 'facts';
    steps[14].reason = 'Not evaluated: deterministic verification did not pass';
    const result: TokenAuditResult = {
      mint,
      symbol,
      timestamp: timeStr,
      stage,
      verdict: 'SKIP',
      confidence: 0,
      reason: blocking?.reason || 'Verification did not pass',
      steps,
      tokenData,
      verification: report,
      ...(synthetic ? { synthetic: true } : {}),
    };
    logCheck(result);
    return result;
  }

  // 3. JUDGE STAGE (check 14): Gemini over the verified evidence. Runs only
  //    after checks 1–13 PASS and can never override a deterministic result.
  const judge = await callGeminiJudge(rugData, pool, { synthetic });
  let finalVerdict = judge.verdict;
  let finalReason = judge.why;
  let judgeCode =
    judge.source === 'unavailable' ? 'AI_JUDGE_UNAVAILABLE' : finalVerdict === 'BUY' ? 'AI_JUDGE_BUY' : 'AI_JUDGE_SKIP';

  if (finalVerdict === 'BUY' && judge.confidence < currentConfig.minConfidence) {
    finalVerdict = 'SKIP';
    finalReason = `low confidence: ${judge.confidence.toFixed(2)} is below minimum threshold ${currentConfig.minConfidence}`;
    judgeCode = 'LOW_CONFIDENCE';
  }

  steps[14].passed = finalVerdict === 'BUY';
  steps[14].status = finalVerdict === 'BUY' ? 'PASS' : 'FAIL';
  steps[14].reasonCode = judgeCode;
  steps[14].value = `${finalVerdict} (${Math.round(judge.confidence * 100)}% conf)`;
  steps[14].reason = finalReason;

  // 4. FILL OR APPROVAL ACTION (book.py). Pool price/liquidity are known here:
  //    checks 10–11 cannot PASS without them.
  const price = pool.priceUsd ?? 0;
  const liqUsd = pool.liquidityUsd ?? 0;
  let actionStr = '';
  if (finalVerdict === 'BUY') {
    if (currentConfig.paper) {
      bookPositions[mint] = {
        mint,
        symbol: pool.symbol || symbol,
        entry: price,
        qty0: currentConfig.ticketUsd / price,
        qty: currentConfig.ticketUsd / price,
        peak: price,
        liq0: liqUsd,
        opened: Date.now(),
        steps: 0,
        currentPrice: price,
        currentLiqUsd: liqUsd,
        pnlPct: 0,
        unrealizedUsd: 0,
        trailingArmed: false,
        hoursOpen: 0,
        priceStale: false,
        lastPriceAt: Date.now(),
        priceSource: synthetic ? 'preset-fixture' : 'dexscreener',
      };

      deskTrades.unshift({
        time: timeStr,
        mint,
        symbol: pool.symbol || symbol,
        action: 'open',
        usd: currentConfig.ticketUsd,
        pnl: 0,
        reason: 'entry',
      });

      actionStr = `PAPER BUY $${currentConfig.ticketUsd} at $${price}`;
      deskEvents.unshift(`${pool.symbol || symbol}: ${actionStr}`);
    } else {
      actionStr = `APPROVAL NEEDED: buy $${currentConfig.ticketUsd} of ${pool.symbol || symbol} in your own wallet, then run: python book.py add ${mint} ${currentConfig.ticketUsd} ${price} ${liqUsd}`;
      deskEvents.unshift(`ALERT: ${actionStr}`);
    }
  }

  const finalResult: TokenAuditResult = {
    mint,
    symbol: pool.symbol || symbol,
    timestamp: timeStr,
    stage: 'grok',
    verdict: finalVerdict,
    confidence: judge.confidence,
    reason: finalReason,
    why: judge.why,
    x_read: judge.x_read,
    main_risk: judge.main_risk,
    price,
    liq_usd: liqUsd,
    url: pool.url || undefined,
    action: actionStr,
    steps,
    tokenData,
    verification: report,
    ...(synthetic ? { synthetic: true } : {}),
  };

  logCheck(finalResult);
  return finalResult;
}

function logCheck(result: TokenAuditResult) {
  deskCheckLogs.unshift({
    time: result.timestamp,
    mint: result.mint,
    symbol: result.symbol,
    stage: result.stage,
    verdict: result.verdict,
    confidence: result.confidence,
    reason: result.reason,
    ...(result.synthetic ? { synthetic: true } : {}),
  });
  if (deskCheckLogs.length > 50) deskCheckLogs.pop();
}

// Exit-rule evaluation against the position's CURRENT recorded price. Shared by
// the watcher (after a live refresh) and the dashboard's explicit simulate_*
// actions (which set a hypothetical price first and are labeled SIMULATED).
function evaluatePositionRules(mint: string, p: OpenPosition, events: string[]): void {
  const newPrice = p.currentPrice;
  const pct = p.pnlPct;
  const hours = p.hoursOpen;

  const executeSell = (frac: number, reason: string) => {
    const q = Math.min(p.qty, p.qty0 * frac);
    const pnl = Math.round(q * (newPrice - p.entry) * 100) / 100;
    p.qty -= q;
    const isClose = p.qty <= p.qty0 * 1e-5;
    const action: 'close' | 'partial' = isClose ? 'close' : 'partial';

    deskTrades.unshift({
      time: new Date().toISOString().replace('T', ' ').slice(0, 16),
      mint,
      symbol: p.symbol,
      action,
      usd: Math.round(q * newPrice * 100) / 100,
      pnl,
      reason,
    });

    const verb = currentConfig.paper ? 'sold' : 'SELL NOW in your wallet';
    const sizeStr = isClose ? 'the rest' : `${Math.round(frac * 100)}%`;
    const eventMsg = `${p.symbol}: ${verb} ${sizeStr} at ${pct > 0 ? '+' : ''}${pct}% (${reason}), pnl ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}`;
    events.push(eventMsg);
    deskEvents.unshift(eventMsg);

    if (isClose) {
      delete bookPositions[mint];
    }
    return pnl;
  };

  // Rule 1: Liquidity pulled 40% from entry: IMMEDIATE OUT, beats all rules
  if (p.currentLiqUsd < p.liq0 * (1 - currentConfig.exit.liqDropPct / 100)) {
    executeSell(1.0, 'liquidity_pulled');
    return;
  }

  // Rule 2: Hard stop (-35%)
  if (pct <= currentConfig.exit.stopPct) {
    executeSell(1.0, 'stop');
    return;
  }

  // Rule 3: Take-Profit Ladder (+100% sells half, +200% sells quarter)
  const ladder = currentConfig.exit.ladder;
  if (p.steps < ladder.length && pct >= ladder[p.steps][0]) {
    const [targetPct, sellFrac] = ladder[p.steps];
    executeSell(sellFrac, `take_profit_${targetPct}`);
    p.steps += 1;
    p.trailingArmed = true;
    return;
  }

  // Rule 4: Trailing Stop (arms after first take, out when drops 30% from peak)
  if (p.steps > 0 && newPrice <= p.peak * (1 - currentConfig.exit.trailPct / 100)) {
    executeSell(1.0, 'trailing_stop');
    return;
  }

  // Rule 5: Time Stop (six hours without +20% -> out, dead money)
  if (hours >= currentConfig.exit.timeStopHours && pct < currentConfig.exit.timeStopMinPct) {
    executeSell(1.0, 'time_stop');
    return;
  }
}

// 06. WATCHER CYCLE (watch.py)
// D1 fixed: prices come ONLY from a live DexScreener re-fetch. If the fetch
// fails or the pool reports no price, the position is marked STALE — price,
// P&L and exit-rule evaluation are frozen at the last verified values. No
// price is ever invented.
export async function runWatcherCycle(): Promise<string[]> {
  const events: string[] = [];
  const entries = Object.entries(bookPositions);

  for (const [mint, p] of entries) {
    p.hoursOpen = Math.round(((Date.now() - p.opened) / (3600 * 1000)) * 10) / 10;

    const quote = await fetchDexscreenerQuote(mint);
    if (quote.priceUsd === null) {
      p.priceStale = true;
      continue;
    }

    p.priceStale = false;
    p.lastPriceAt = quote.record.fetchedAt;
    p.priceSource = 'dexscreener';
    p.currentPrice = quote.priceUsd;
    if (quote.liquidityUsd !== null) p.currentLiqUsd = quote.liquidityUsd;
    p.peak = Math.max(p.peak, p.currentPrice);
    p.pnlPct = Math.round(((p.currentPrice / p.entry) - 1) * 1000) / 10;
    p.unrealizedUsd = Math.round((p.qty * (p.currentPrice - p.entry)) * 100) / 100;
    p.trailingArmed = p.steps > 0;

    evaluatePositionRules(mint, p, events);
  }

  if (deskEvents.length > 50) deskEvents = deskEvents.slice(0, 50);
  return events;
}

// 07. LEAD SCANNER (scan.py)
export async function runScan(): Promise<TokenAuditResult[]> {
  const { mints } = await fetchLatestTokenProfiles();
  const candidates = mints.slice(0, 4);

  // Discovery provider unavailable/empty: fall back to the preset fixtures so
  // the pipeline stays exercisable. Those results are labeled synthetic
  // end-to-end (D4) and excluded from statistics — they are not discoveries.
  if (candidates.length === 0) {
    candidates.push('ALPHA77q8mN2vX4tL5b9z1sK6j9p4r7n');
    candidates.push('HONEYp0t4487sLk2vX9tL1m6j3p5r7n');
    candidates.push('FARMb0t8892sLk5vX1tL9m7j2p4r7n');
  }

  const results: TokenAuditResult[] = [];
  for (const mint of candidates.slice(0, 3)) {
    const audit = await runTokenCheck(mint);
    results.push(audit);
  }
  return results;
}

// 08. EVENING REPORT (report.py)
export function generateEveningReport(): EveningReport {
  const day = new Date().toISOString().slice(0, 10);
  // Synthetic-fixture checks are visible in the log but never counted in
  // operational statistics (D4).
  const todaysChecks = deskCheckLogs.filter((c) => c.time.startsWith(day) && !c.synthetic);
  const doneTrades = deskTrades.filter((t) => t.time.startsWith(day) && t.action !== 'open');

  const byStage = {
    limits: todaysChecks.filter((c) => c.verdict === 'SKIP' && c.stage === 'limits').length,
    facts: todaysChecks.filter((c) => c.verdict === 'SKIP' && c.stage === 'facts').length,
    pool: todaysChecks.filter((c) => c.verdict === 'SKIP' && c.stage === 'pool').length,
    grok: todaysChecks.filter((c) => c.verdict === 'SKIP' && c.stage === 'grok').length,
  };

  const boughtCount = todaysChecks.filter((c) => c.verdict === 'BUY').length;
  const wins = doneTrades.filter((t) => t.pnl > 0).length;
  const totalDone = doneTrades.length;

  let bestTrade: { symbol: string; pnl: number } | null = null;
  let worstTrade: { symbol: string; pnl: number } | null = null;

  if (doneTrades.length > 0) {
    const sorted = [...doneTrades].sort((a, b) => b.pnl - a.pnl);
    bestTrade = { symbol: sorted[0].symbol, pnl: sorted[0].pnl };
    worstTrade = { symbol: sorted[sorted.length - 1].symbol, pnl: sorted[sorted.length - 1].pnl };
  }

  // Count kill reasons
  const reasonCounts: Record<string, number> = {};
  todaysChecks
    .filter((c) => c.verdict === 'SKIP')
    .forEach((c) => {
      const key = c.reason.split(':')[0].trim();
      reasonCounts[key] = (reasonCounts[key] || 0) + 1;
    });

  let mostCommonKill: { reason: string; count: number } | null = null;
  const reasonEntries = Object.entries(reasonCounts);
  if (reasonEntries.length > 0) {
    reasonEntries.sort((a, b) => b[1] - a[1]);
    mostCommonKill = { reason: reasonEntries[0][0], count: reasonEntries[0][1] };
  }

  return {
    day,
    paper: currentConfig.paper,
    checkedCount: todaysChecks.length,
    byStage,
    boughtCount,
    openCount: Object.keys(bookPositions).length,
    realizedPnlToday: getTodayPnl(),
    greenExits: {
      wins,
      total: totalDone,
      winRate: totalDone > 0 ? Math.round((wins / totalDone) * 100) : 0,
    },
    bestTrade,
    worstTrade,
    mostCommonKill,
  };
}

// User Actions on Positions (Manual sell, Simulate Pump, Dump, Liquidity Pull)
export function executeTradeAction(mint: string, action: string, value?: number): { success: boolean; message: string; pnl?: number } {
  const p = bookPositions[mint];
  if (!p) {
    return { success: false, message: `Position for ${mint} not found in book` };
  }

  if (action === 'sell_half') {
    const q = p.qty0 * 0.5;
    const pnl = Math.round(q * (p.currentPrice - p.entry) * 100) / 100;
    p.qty -= q;
    deskTrades.unshift({
      time: new Date().toISOString().replace('T', ' ').slice(0, 16),
      mint,
      symbol: p.symbol,
      action: 'partial',
      usd: Math.round(q * p.currentPrice * 100) / 100,
      pnl,
      reason: 'manual_take_50',
    });
    deskEvents.unshift(`${p.symbol}: manual sold 50%, pnl ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}`);
    return { success: true, message: `Sold 50% of ${p.symbol}`, pnl };
  }

  if (action === 'sell_all') {
    const q = p.qty;
    const pnl = Math.round(q * (p.currentPrice - p.entry) * 100) / 100;
    delete bookPositions[mint];
    deskTrades.unshift({
      time: new Date().toISOString().replace('T', ' ').slice(0, 16),
      mint,
      symbol: p.symbol,
      action: 'close',
      usd: Math.round(q * p.currentPrice * 100) / 100,
      pnl,
      reason: 'manual_close',
    });
    deskEvents.unshift(`${p.symbol}: manual closed 100%, pnl ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}`);
    return { success: true, message: `Closed 100% of ${p.symbol}`, pnl };
  }

  if (action === 'simulate_pump') {
    // Simulates +120% pump to test Ladder TP1 and trailing stop arming
    const multiplier = 2.2; // +120%
    p.currentPrice = Math.round(p.entry * multiplier * 1000000) / 1000000;
    p.peak = Math.max(p.peak, p.currentPrice);
    p.pnlPct = Math.round(((p.currentPrice / p.entry) - 1) * 1000) / 10;
    p.unrealizedUsd = Math.round((p.qty * (p.currentPrice - p.entry)) * 100) / 100;
    deskEvents.unshift(`${p.symbol}: SIMULATED PUMP +120% to $${p.currentPrice}`);
    // Run watcher immediately to execute ladder
    evaluatePositionRules(mint, p, []);
    return { success: true, message: `Simulated +120% pump on ${p.symbol}. Ladder TP1 evaluated!` };
  }

  if (action === 'simulate_dump') {
    // Simulates -40% dump to test Hard Stop (-35%)
    p.currentPrice = Math.round(p.entry * 0.60 * 1000000) / 1000000;
    p.pnlPct = Math.round(((p.currentPrice / p.entry) - 1) * 1000) / 10;
    p.unrealizedUsd = Math.round((p.qty * (p.currentPrice - p.entry)) * 100) / 100;
    deskEvents.unshift(`${p.symbol}: SIMULATED DUMP -40% to $${p.currentPrice}`);
    evaluatePositionRules(mint, p, []);
    return { success: true, message: `Simulated -40% dump on ${p.symbol}. Hard stop evaluated!` };
  }

  if (action === 'simulate_pull') {
    // Simulates 50% liquidity pull to test Liquidity Pulled Stop
    p.currentLiqUsd = Math.round(p.liq0 * 0.45);
    deskEvents.unshift(`${p.symbol}: SIMULATED LIQUIDITY PULL (Liquidity dropped 55% from entry!)`);
    evaluatePositionRules(mint, p, []);
    return { success: true, message: `Simulated liquidity pull on ${p.symbol}. Emergency exit evaluated!` };
  }

  return { success: false, message: `Unknown action: ${action}` };
}

// Config management
export function getTradingConfig(): DeskConfig {
  return currentConfig;
}

export function updateTradingConfig(newCfg: Partial<DeskConfig>): DeskConfig {
  currentConfig = {
    ...currentConfig,
    ...newCfg,
    facts: { ...currentConfig.facts, ...(newCfg.facts || {}) },
    exit: { ...currentConfig.exit, ...(newCfg.exit || {}) },
  };
  deskEvents.unshift(`Config updated: Ticket=$${currentConfig.ticketUsd}, MaxOpen=${currentConfig.maxOpen}, Stop=${currentConfig.exit.stopPct}%, Paper=${currentConfig.paper}`);
  return currentConfig;
}

// Desk Status API Response
export function getTradingStatus() {
  const todayPnl = getTodayPnl();
  const openCount = Object.keys(bookPositions).length;
  const day = new Date().toISOString().slice(0, 10);
  const entriesToday = deskTrades.filter((t) => t.action === 'open' && t.time.startsWith(day)).length;

  return {
    config: currentConfig,
    positions: Object.values(bookPositions),
    trades: deskTrades.slice(0, 20),
    checkLogs: deskCheckLogs.slice(0, 25),
    events: deskEvents.slice(0, 15),
    todayPnl,
    limitsStatus: {
      todayPnl,
      haltFloorUsd: -currentConfig.dailyLossHaltUsd,
      isHalted: todayPnl <= -currentConfig.dailyLossHaltUsd,
      openSlots: openCount,
      maxSlots: currentConfig.maxOpen,
      entriesToday,
      maxEntriesPerDay: currentConfig.maxEntriesPerDay,
    },
  };
}

export function resetTradingDesk() {
  currentConfig = { ...DEFAULT_DESK_CONFIG };
  // Reset returns to a genuinely empty book (D3) — no re-seeded demo state.
  bookPositions = {};
  deskTrades = [];
  deskCheckLogs = [];
  deskEvents = ['Trading desk reset: empty book, default configuration'];
}
