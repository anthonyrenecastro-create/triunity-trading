import { TokenAuditResult, OpenPosition, TradeRecord, CheckLogItem, EveningReport, CheckStepDetail } from '../types/triunity';
import { errorRecord, type ProviderRecord } from './marketdata/types';
import { fetchRugcheckReport, type RugcheckTokenData } from './marketdata/rugcheck';
import { fetchDexscreenerQuote, fetchDexscreenerToken, fetchLatestTokenProfiles, type DexPoolData, type DexscreenerTokenData } from './marketdata/dexscreener';
import {
  checkNotRugged, checkMintAuthority, checkFreezeAuthority, checkDangerFlags,
  checkRiskScore, checkLpLock, checkTop10, checkDevWallet, checkInsiders,
  checkPoolLiquidity, checkTicketShare, checkPoolAge, checkSellActivity,
  type VerificationContext,
} from './verification/checks';
import type { CheckResult } from './verification/types';
import {
  defaultTradingConfig, mergeTradingConfig, type TradingConfig,
} from './risk/config';
import {
  evaluateEntryGuards, riskStatus, setEmergencyStop, getEmergencyStop,
  type DeskStateView,
} from './risk/governor';
import {
  evaluatePositionExits, executeManualSell, entryCostsUsd, type ExitPositionState,
} from './risk/exits';
import { runPipeline } from './pipeline/pipeline';
import { FixtureIntelligenceProvider, GeminiIntelligenceProvider } from './pipeline/providers';
import { randomUUID } from 'crypto';
import {
  enqueuePersist, flushPersistence, getPersistenceStatus, initPersistence, getRepository,
} from './db/persist';
import type { ObservationInput, OpenPositionInput, SnapshotInput } from './db/repository';
import { accountEquityUsd, openExposureUsd } from './risk/governor';
import type { ExitFill } from './risk/exits';
import type { PipelineRun } from './pipeline/types';
import {
  getDeskMode, setDeskMode, describeMode,
  type DeskMode, type ModeStatus, type ModeTransition,
} from './security/mode';
import { defaultAuthStatus, type AuthFailureInfo } from './security/auth';
import type { ConfirmLiveBody } from './security/validate';

// Phase 4: the desk config is the versioned TradingConfig (version + content
// hash + risk-governor parameters). DEFAULT_DESK_CONFIG keeps its name for
// existing consumers; it is the same object with its identity attached.
export const DEFAULT_DESK_CONFIG: TradingConfig = defaultTradingConfig();

let currentConfig: TradingConfig = defaultTradingConfig();

function deskStateView(): DeskStateView {
  return { positions: Object.values(bookPositions), trades: deskTrades, now: Date.now() };
}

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

// --- Phase 7 persistence wiring -------------------------------------------
// The in-memory book above is the runtime working set. When DATABASE_URL is
// configured, initTradingEngine() hydrates it from the PostgreSQL ledger
// (the source of truth) and every mutation below writes through
// transactionally via the persist facade. When no database is configured the
// desk runs in explicitly-labeled ephemeral mode (see getTradingStatus).

let engineInitPromise: Promise<void> | null = null;

export function initTradingEngine(): Promise<void> {
  if (engineInitPromise) return engineInitPromise;
  engineInitPromise = (async () => {
    await initPersistence();
    const repo = getRepository();
    deskEvents.unshift(`Desk mode: ${describeMode().mode} — ${describeMode().description}`);
    if (repo.mode !== 'postgres') return;
    const book = await repo.loadBook();
    bookPositions = {};
    for (const p of book.positions) bookPositions[p.mint] = p;
    deskTrades = book.trades;
    deskCheckLogs = book.checkLogs;
    if (book.config) currentConfig = book.config;
    enqueuePersist((r) => r.saveConfigSnapshot(currentConfig));
    await flushPersistence();
    deskEvents.unshift(
      `Desk state hydrated from PostgreSQL ledger: ${book.positions.length} open position(s), ${book.trades.length} recorded fill(s), ${book.checkLogs.length} check log(s)`,
    );
  })();
  return engineInitPromise;
}

function bookSnapshot(): SnapshotInput {
  const view = deskStateView();
  return {
    equityUsd: accountEquityUsd(view, currentConfig),
    realizedPnlUsd: Math.round(view.trades.reduce((a, t) => a + (t.pnl || 0), 0) * 100) / 100,
    openPositions: view.positions.length,
    exposureUsd: openExposureUsd(view),
  };
}

function observationFromDex(rec: ProviderRecord<DexscreenerTokenData>): ObservationInput {
  const pool = rec.data?.pool ?? null;
  return {
    provider: rec.provider,
    subject: rec.subject,
    pairAddress: pool?.pairAddress ?? null,
    observedAtMs: rec.fetchedAt,
    priceUsd: pool?.priceUsd ?? null,
    liquidityUsd: pool?.liquidityUsd ?? null,
    buys1h: pool?.buys1h ?? null,
    sells1h: pool?.sells1h ?? null,
    freshness: rec.freshness,
    dataClass: rec.dataClass,
    provenance: rec.provenance,
    validation: rec.validation,
    payload: rec.data,
  };
}

function observationFromRug(rec: ProviderRecord<RugcheckTokenData>): ObservationInput {
  return {
    provider: rec.provider,
    subject: rec.subject,
    pairAddress: null,
    observedAtMs: rec.fetchedAt,
    priceUsd: null,
    liquidityUsd: null,
    buys1h: null,
    sells1h: null,
    freshness: rec.freshness,
    dataClass: rec.dataClass,
    provenance: rec.provenance,
    validation: rec.validation,
    payload: rec.data,
  };
}

/** Persist one token-check outcome (observations + verification report + AI
 *  decision + check log, and the position open when the check bought) as
 *  ordered write units. The check outcome is enqueued BEFORE the open so the
 *  verification_reports row exists when the position references it. */
function persistCheckOutcome(
  result: TokenAuditResult,
  run: PipelineRun | null,
  rug: ProviderRecord<RugcheckTokenData> | null,
  dex: ProviderRecord<DexscreenerTokenData> | null,
  reportId: string | null,
  pendingOpen: OpenPositionInput | null,
): void {
  const observations: ObservationInput[] = [];
  if (rug) observations.push(observationFromRug(rug));
  if (dex) observations.push(observationFromDex(dex));
  const checkLog: CheckLogItem = {
    time: result.timestamp,
    mint: result.mint,
    symbol: result.symbol,
    stage: result.stage,
    verdict: result.verdict,
    confidence: result.confidence,
    reason: result.reason,
    ...(result.synthetic ? { synthetic: true } : {}),
  };
  const cfg = currentConfig;
  enqueuePersist((repo) =>
    repo.recordCheckOutcome({
      reportId,
      report: run?.verification ?? result.verification ?? null,
      run,
      observations,
      checkLog,
      configVersion: cfg.configVersion,
      configHash: cfg.configHash,
    }),
  );
  if (pendingOpen) {
    enqueuePersist(async (repo) => {
      await repo.recordOpen(pendingOpen);
    });
  }
}

/** Persist one exit/manual fill against a position. Idempotency keys derive
 *  from the position's ledger id + its fill sequence, so replaying this unit
 *  (or the engine restarting mid-flight) can never double-apply the fill. */
function persistExitFill(mint: string, p: OpenPosition, fill: ExitFill, kind: 'exit' | 'manual'): void {
  if (!p.id) return; // position predates ledger ids; nothing durable to attach to
  const positionId = p.id;
  p.fillSeq = (p.fillSeq ?? 0) + 1;
  const seq = p.fillSeq;
  const positionSnapshot = structuredClone(p);
  const cfg = currentConfig;
  const snapshot = bookSnapshot();
  enqueuePersist(async (repo) => {
    await repo.recordExitFill({
      positionId,
      position: positionSnapshot,
      orderId: randomUUID(),
      orderIdempotencyKey: `exit-order:${positionId}:${seq}`,
      fillId: randomUUID(),
      fillIdempotencyKey: `fill:exit:${positionId}:${seq}`,
      fill: {
        qty: fill.qty,
        price: fill.price,
        fillPrice: fill.fillPrice,
        grossUsd: fill.grossUsd,
        feeUsd: fill.feeUsd,
        netUsd: fill.netUsd,
        costReleasedUsd: fill.costReleasedUsd,
        realizedPnlUsd: fill.realizedPnlUsd,
        fractionOfOriginal: fill.fractionOfOriginal,
        isClose: fill.isClose,
        slippageExceeded: fill.slippageExceeded,
        reason: fill.reason,
      },
      kind,
      configVersion: cfg.configVersion,
      configHash: cfg.configHash,
      snapshot,
    });
  });
}

// Helper: Today's Realized PnL
export function getTodayPnl(): number {
  const day = new Date().toISOString().slice(0, 10);
  return deskTrades
    .filter((t) => t.time.startsWith(day))
    .reduce((acc, t) => acc + (t.pnl || 0), 0);
}

// 01. LIMITS GUARD (book.py: guard) — delegated to the Phase 4 risk
// governor, which keeps the original guards (daily loss, already open, max
// open, daily entries, cooldown) and adds the portfolio controls: emergency
// stop, equity-relative daily-loss bound, consecutive-loss halt, stale-price
// halt, and the max-exposure bound.
export function checkLimits(mint: string): { blocked: boolean; reason?: string } {
  const result = evaluateEntryGuards(mint, deskStateView(), currentConfig);
  return result.blocked ? { blocked: true, reason: result.reason } : { blocked: false };
}

/** Emergency stop control (Phase 4): blocks ALL new entries until cleared. */
export function setDeskEmergencyStop(active: boolean, reason?: string): { active: boolean; reason: string | null; since: string | null } {
  setEmergencyStop(active, reason);
  const state = getEmergencyStop();
  deskEvents.unshift(
    state.active ? `EMERGENCY STOP ENGAGED: ${state.reason || 'no reason recorded'} — all new entries blocked` : 'Emergency stop cleared — entries re-enabled',
  );
  enqueuePersist((repo) =>
    repo.recordRiskEvent({
      kind: 'emergency_stop',
      detail: state.active ? `engaged: ${state.reason || 'no reason recorded'}` : 'cleared',
      data: { active: state.active, since: state.since },
    }),
  );
  return state;
}

export { getEmergencyStop };

// Phase 7: server routes that trigger synchronous mutations (manual position
// actions, config posts, resets) await this before responding so the ledger
// write is durable by the time the response is sent.
export { flushPersistence, getPersistenceStatus };

// --- Phase 10: desk mode + auth audit --------------------------------------

/** Current desk mode status (env default TRIUNITY_MODE, default 'paper'). */
export function getTradingMode(): ModeStatus {
  return describeMode();
}

/**
 * Change the desk mode (operator action). Every actual transition is
 * audit-logged as a `mode_transition` risk event; requesting the mode the
 * desk is already in is a no-op.
 */
export function setTradingMode(mode: DeskMode, source: string): { transition: ModeTransition | null; status: ModeStatus } {
  const transition = setDeskMode(mode, source);
  if (transition) {
    deskEvents.unshift(`Desk mode changed: ${transition.from} → ${transition.to} (via ${source}) — ${describeMode().description}`);
    enqueuePersist((repo) =>
      repo.recordRiskEvent({
        kind: 'mode_transition',
        detail: `Desk mode changed ${transition.from} -> ${transition.to} (via ${source})`,
        data: { from: transition.from, to: transition.to, source, at: transition.at },
      }),
    );
  }
  return { transition, status: describeMode() };
}

/** Audit-log an authentication rejection (wired from the auth middleware). */
export function recordAuthFailure(info: AuthFailureInfo): void {
  deskEvents.unshift(`AUTH FAILURE: ${info.method} ${info.path} — ${info.reason} (required scope: ${info.requiredRole})`);
  enqueuePersist((repo) =>
    repo.recordRiskEvent({
      kind: 'auth_failure',
      detail: `${info.method} ${info.path} rejected: ${info.reason} (required scope: ${info.requiredRole}${info.presentedRole ? `, presented: ${info.presentedRole}` : ''})`,
      data: {
        method: info.method, path: info.path, ip: info.ip, reason: info.reason,
        requiredRole: info.requiredRole, presentedRole: info.presentedRole,
      },
    }),
  );
  void flushPersistence();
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
  await initTradingEngine();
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
      configVersion: currentConfig.configVersion,
      configHash: currentConfig.configHash,
      mode: getDeskMode(),
      execution: 'none',
      ...(synthetic ? { synthetic: true } : {}),
    };
    logCheck(result);
    persistCheckOutcome(result, null, null, null, null, null);
    enqueuePersist((repo) =>
      repo.recordRiskEvent({ kind: 'guard_block', mint, detail: limits.reason || 'Blocked by risk limits' }),
    );
    await flushPersistence();
    return result;
  }
  steps[0].passed = true;
  steps[0].status = 'PASS';
  steps[0].reasonCode = 'OK';
  steps[0].reason = undefined;

  // 2. EVIDENCE + PHASE 3 PIPELINE. The pipeline runs deterministic
  //    verification first; the intelligence provider is invoked only when
  //    checks 1–13 PASS (structural — see pipeline/pipeline.ts). Synthetic
  //    fixtures are judged by the labeled fixture provider, never by a live
  //    model call; live tokens go to Gemini.
  let rug: ProviderRecord<RugcheckTokenData>;
  let dex: ProviderRecord<DexscreenerTokenData>;
  if (preset) {
    rug = rugRecordFromRaw(preset.token);
    rug.provenance = `preset fixture: ${preset.key}`;
    dex = dexRecordFromRaw(preset.token.mint, preset.pool);
    dex.provenance = `preset fixture: ${preset.key}`;
  } else {
    [rug, dex] = await Promise.all([fetchRugcheckReport(mint), fetchDexscreenerToken(mint)]);
  }

  const run = await runPipeline(
    { mint, source: preset ? 'preset-fixture' : 'direct', rug, dex, config: currentConfig },
    { provider: preset ? new FixtureIntelligenceProvider() : new GeminiIntelligenceProvider() },
  );
  const report = run.verification;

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
    // The pipeline never invoked the AI provider for this token.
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
      pipeline: run,
      configVersion: currentConfig.configVersion,
      configHash: currentConfig.configHash,
      mode: getDeskMode(),
      execution: 'none',
      ...(synthetic ? { synthetic: true } : {}),
    };
    logCheck(result);
    persistCheckOutcome(result, run, rug, dex, randomUUID(), null);
    await flushPersistence();
    return result;
  }

  // 3. JUDGE STAGE (check 14) + FINAL RISK GATE — both already ran inside the
  //    pipeline. The gate's recommendation is the desk's verdict; step 14
  //    displays the derived check-14 result, gate-adjusted when the gate
  //    itself is what stopped the trade (provider down/error, AI skip, low
  //    confidence, excessive slippage).
  const rec = run.recommendation;
  const intel = run.intelligence;
  const finalVerdict = rec.action;
  const finalReason = rec.action === 'BUY' ? (intel?.narrative || rec.reason) : rec.reason;

  if (finalVerdict === 'BUY') {
    steps[14].status = rec.check14.status;
    steps[14].passed = rec.check14.status === 'PASS';
    steps[14].reasonCode = rec.check14.status === 'PASS' ? 'AI_JUDGE_BUY' : rec.check14.reasonCode;
    steps[14].reason = rec.check14.status === 'PASS' ? undefined : rec.check14.reason;
  } else {
    steps[14].status =
      rec.reasonCode === 'AI_PROVIDER_UNAVAILABLE' ? 'UNKNOWN'
      : rec.reasonCode === 'AI_PROVIDER_ERROR' ? 'ERROR'
      : 'FAIL';
    steps[14].passed = false;
    steps[14].reasonCode = rec.reasonCode;
    steps[14].reason = rec.reason;
  }
  steps[14].value = `${finalVerdict} (${Math.round(rec.confidence * 100)}% conf)`;

  // 4. EXECUTION ACTION (book.py) — Phase 10: what a BUY verdict does is
  //    decided by the desk MODE, enforced here in the engine (never by the
  //    client):
  //      research      → recommendation recorded, NO order of any kind;
  //      live-assisted → recommendation only; a position appears solely via
  //                      a user-confirmed verified fill (confirmLiveEntry);
  //      paper         → simulated order + paper accounting (default).
  //    Pool price/liquidity are known here: checks 10–11 cannot PASS
  //    without them.
  const price = pool.priceUsd ?? 0;
  const liqUsd = pool.liquidityUsd ?? 0;
  let actionStr = '';
  let execution: TokenAuditResult['execution'] = 'none';
  let pendingOpen: OpenPositionInput | null = null;
  const reportId = randomUUID();
  if (finalVerdict === 'BUY') {
    const mode = getDeskMode();
    if (mode === 'research') {
      execution = 'research-only';
      actionStr = `RESEARCH MODE: BUY recommendation for ${pool.symbol || symbol} at $${price} (${Math.round(rec.confidence * 100)}% confidence) — no order placed; research mode records recommendations only.`;
      deskEvents.unshift(`${pool.symbol || symbol}: ${actionStr}`);
    } else if (mode === 'live-assisted') {
      execution = 'live-assisted-pending';
      actionStr = `LIVE-ASSISTED RECOMMENDATION: BUY ${pool.symbol || symbol} at ~$${price}. The desk does not execute trades. If you execute this in your own wallet, confirm the verified fill (executed price, quantity, transaction reference) via POST /api/trading/positions/confirm-live. No position is recorded until then.`;
      deskEvents.unshift(`${pool.symbol || symbol}: ${actionStr}`);
    } else if (currentConfig.paper) {
      execution = 'paper-order';
      // Phase 4 accounting: entry fee + slippage fold into cost basis so the
      // position's break-even reflects what the fill actually cost.
      const entryCosts = entryCostsUsd(currentConfig.ticketUsd, currentConfig);
      const positionId = randomUUID();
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
        costBasisUsd: Math.round((currentConfig.ticketUsd + entryCosts) * 100) / 100,
        realizedPnlUsd: 0,
        feesPaidUsd: entryCosts,
        id: positionId,
        fillSeq: 0,
        origin: 'paper',
        externalTxRef: null,
      };

      // Phase 7: the ledger's entry order + fill for this open. The fill is
      // derived from the same accounting as the position: quantity bought at
      // the observed price, executed at the slipped price, fee on top; total
      // cash out (gross + fee) matches the position's cost basis to first
      // order. Idempotency keys derive from the position id.
      const entryFillPrice = price * (1 + currentConfig.risk.slippagePct / 100);
      const entryGross = bookPositions[mint].qty0 * entryFillPrice;
      const entryFee = (entryGross * currentConfig.risk.feePct) / 100;
      const round2 = (n: number): number => Math.round(n * 100) / 100;
      pendingOpen = {
        positionId,
        position: structuredClone(bookPositions[mint]),
        orderId: randomUUID(),
        orderIdempotencyKey: `entry-order:${positionId}`,
        fillIdempotencyKey: `fill:entry:${positionId}`,
        entryFill: {
          qty: bookPositions[mint].qty0,
          price,
          fillPrice: entryFillPrice,
          grossUsd: round2(entryGross),
          feeUsd: round2(entryFee),
          netUsd: round2(entryGross + entryFee),
        },
        ticketUsd: currentConfig.ticketUsd,
        verificationReportId: reportId,
        configVersion: currentConfig.configVersion,
        configHash: currentConfig.configHash,
        snapshot: bookSnapshot(),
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
    confidence: rec.confidence,
    reason: finalReason,
    why: intel?.narrative || undefined,
    x_read: intel?.social.narrative || undefined,
    main_risk: intel?.mainRisk || undefined,
    price,
    liq_usd: liqUsd,
    url: pool.url || undefined,
    action: actionStr,
    steps,
    tokenData,
    verification: report,
    pipeline: run,
    configVersion: currentConfig.configVersion,
    configHash: currentConfig.configHash,
    mode: getDeskMode(),
    execution,
    ...(synthetic ? { synthetic: true } : {}),
  };

  logCheck(finalResult);
  persistCheckOutcome(finalResult, run, rug, dex, reportId, pendingOpen);
  await flushPersistence();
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

// Exit-rule evaluation against the position's CURRENT recorded price,
// delegated to the Phase 4 exit engine (risk/exits.ts) — one accounting path
// for watcher exits, simulated dashboard actions, and manual sells. The
// adapter converts fills into desk trade records and lifecycle events.
function ensureAccounting(p: OpenPosition): void {
  if (p.costBasisUsd === undefined) p.costBasisUsd = Math.round(p.qty * p.entry * 100) / 100;
  if (p.realizedPnlUsd === undefined) p.realizedPnlUsd = 0;
  if (p.feesPaidUsd === undefined) p.feesPaidUsd = 0;
}

function evaluatePositionRules(mint: string, p: OpenPosition, events: string[], opts?: { persist?: boolean }): void {
  ensureAccounting(p);
  const evaluation = evaluatePositionExits(p as ExitPositionState, currentConfig);
  for (const fill of evaluation.fills) {
    deskTrades.unshift({
      time: new Date().toISOString().replace('T', ' ').slice(0, 16),
      mint,
      symbol: p.symbol,
      action: fill.isClose ? 'close' : 'partial',
      usd: fill.netUsd,
      pnl: fill.realizedPnlUsd,
      reason: fill.reason,
    });
    // Phase 7 write-through. Simulated dashboard actions (pump/dump/pull)
    // pass persist:false — their fills are computed from invented prices and
    // must never enter the ledger as if they were real fills.
    if (opts?.persist !== false) persistExitFill(mint, p, fill, 'exit');
  }
  for (const eventMsg of evaluation.events) {
    events.push(eventMsg);
    deskEvents.unshift(eventMsg);
  }
  if (evaluation.closed) {
    delete bookPositions[mint];
  }
}

// Phase 10: exit rules on a LIVE-ASSISTED position are evaluated against a
// scratch clone and reported as CONDITIONS only. The position is real money
// in the user's own wallet — the desk must never book a fill that did not
// happen. Conditions surface as watcher events + `exit_condition` risk
// events (the Phase 9 alert layer picks them up), and the position changes
// only when the user confirms the actual executed exit fill.
function evaluateLiveExitConditions(mint: string, p: OpenPosition, events: string[]): void {
  ensureAccounting(p);
  const probe = structuredClone(p);
  const evaluation = evaluatePositionExits(probe as ExitPositionState, currentConfig);
  for (const fill of evaluation.fills) {
    const msg =
      `${p.symbol}: EXIT CONDITION (${fill.reason}) on live-assisted position — NO fill executed. ` +
      `Would-be exit: ${fill.qty} tokens @ ~$${fill.fillPrice.toFixed(6)} (est. net $${fill.netUsd.toFixed(2)}). ` +
      `If you sold in your wallet, confirm the verified exit via POST /api/trading/positions/confirm-live.`;
    events.push(msg);
    deskEvents.unshift(msg);
    enqueuePersist((repo) =>
      repo.recordRiskEvent({
        kind: 'exit_condition',
        mint,
        detail: msg,
        data: { reason: fill.reason, qty: fill.qty, estFillPrice: fill.fillPrice, estNetUsd: fill.netUsd, origin: 'live-assisted' },
      }),
    );
  }
}

// 06. WATCHER CYCLE (watch.py)
// D1 fixed: prices come ONLY from a live DexScreener re-fetch. If the fetch
// fails or the pool reports no price, the position is marked STALE — price,
// P&L and exit-rule evaluation are frozen at the last verified values. No
// price is ever invented.
export async function runWatcherCycle(): Promise<string[]> {
  await initTradingEngine();
  const events: string[] = [];
  const entries = Object.entries(bookPositions);

  for (const [mint, p] of entries) {
    p.hoursOpen = Math.round(((Date.now() - p.opened) / (3600 * 1000)) * 10) / 10;

    const quote = await fetchDexscreenerQuote(mint);
    if (quote.priceUsd === null) {
      // Failed exit/price refresh: the position stays open and flagged stale
      // (Phase 6 failed-exit handling) — it is never force-closed at an
      // invented price. The stale transition is a ledger risk event.
      if (p.priceStale !== true) {
        enqueuePersist((repo) =>
          repo.recordRiskEvent({
            kind: 'stale_price',
            mint,
            detail: `${p.symbol}: live price refresh failed (${quote.record.error || 'no price reported'}); position frozen at last verified price`,
          }),
        );
      }
      p.priceStale = true;
      continue;
    }

    // Phase 7: every verified quote becomes a recorded market observation —
    // this is the dataset backtests replay from.
    const observation = observationFromDex(quote.record);
    enqueuePersist((repo) => repo.recordObservation(observation));

    p.priceStale = false;
    p.lastPriceAt = quote.record.fetchedAt;
    p.priceSource = 'dexscreener';
    p.currentPrice = quote.priceUsd;
    if (quote.liquidityUsd !== null) p.currentLiqUsd = quote.liquidityUsd;
    p.peak = Math.max(p.peak, p.currentPrice);
    p.pnlPct = Math.round(((p.currentPrice / p.entry) - 1) * 1000) / 10;
    p.unrealizedUsd = Math.round((p.qty * (p.currentPrice - p.entry)) * 100) / 100;
    p.trailingArmed = p.steps > 0;

    if (p.origin === 'live-assisted') {
      // Real position: rules raise exit CONDITIONS, never fills.
      evaluateLiveExitConditions(mint, p, events);
    } else {
      evaluatePositionRules(mint, p, events);
    }
  }

  if (deskEvents.length > 50) deskEvents = deskEvents.slice(0, 50);
  await flushPersistence();
  return events;
}

// 07. LEAD SCANNER (scan.py)
export async function runScan(): Promise<TokenAuditResult[]> {
  await initTradingEngine();
  const { mints } = await fetchLatestTokenProfiles();
  const candidates = mints.slice(0, 4);
  for (const mint of candidates) {
    enqueuePersist((repo) =>
      repo.recordDiscovery({ mint, symbol: null, source: 'scan', provenance: 'dexscreener token-profiles/latest' }),
    );
  }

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

  const report: EveningReport = {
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
  // Phase 7: the daily report is a ledger record, not just a response body.
  enqueuePersist((repo) => repo.saveDailyReport(report.day, report));
  return report;
}

// User Actions on Positions (Manual sell, Simulate Pump, Dump, Liquidity Pull)
export function executeTradeAction(mint: string, action: string, value?: number): { success: boolean; message: string; pnl?: number } {
  const p = bookPositions[mint];
  if (!p) {
    return { success: false, message: `Position for ${mint} not found in book` };
  }

  // Phase 10: a live-assisted position is a REAL holding. The desk never
  // executes, simulates, or books fills against it — simulated pump/dump
  // actions would fabricate prices for a real asset, and a "manual sell"
  // here would record a sale that never happened. Exits are recorded only
  // from user-confirmed verified fills.
  if (p.origin === 'live-assisted') {
    return {
      success: false,
      message: `${p.symbol} is a live-assisted position: the desk never executes or simulates fills on real positions. If you sold in your wallet, confirm the verified exit via POST /api/trading/positions/confirm-live.`,
    };
  }

  if (action === 'sell_half' || action === 'sell_all') {
    // Manual sells go through the same Phase 4 accounting path as rule exits:
    // slipped fill price, fees, cost-basis release, net realized P&L.
    ensureAccounting(p);
    const isAll = action === 'sell_all';
    const fill = executeManualSell(
      p as ExitPositionState,
      currentConfig,
      isAll ? 'all' : 'half_original',
      isAll ? 'manual_close' : 'manual_take_50',
    );
    if (!fill) {
      return { success: false, message: `Could not execute ${action} for ${p.symbol}: no sellable quantity at a valid price` };
    }
    deskTrades.unshift({
      time: new Date().toISOString().replace('T', ' ').slice(0, 16),
      mint,
      symbol: p.symbol,
      action: fill.isClose ? 'close' : 'partial',
      usd: fill.netUsd,
      pnl: fill.realizedPnlUsd,
      reason: fill.reason,
    });
    persistExitFill(mint, p, fill, 'manual');
    if (fill.isClose) delete bookPositions[mint];
    deskEvents.unshift(
      `${p.symbol}: manual ${isAll ? 'closed 100%' : 'sold 50%'}, pnl ${fill.realizedPnlUsd >= 0 ? '+' : ''}$${fill.realizedPnlUsd.toFixed(2)} net of fees`,
    );
    return { success: true, message: `${isAll ? 'Closed 100%' : 'Sold 50%'} of ${p.symbol}`, pnl: fill.realizedPnlUsd };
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
    evaluatePositionRules(mint, p, [], { persist: false });
    return { success: true, message: `Simulated +120% pump on ${p.symbol}. Ladder TP1 evaluated!` };
  }

  if (action === 'simulate_dump') {
    // Simulates -40% dump to test Hard Stop (-35%)
    p.currentPrice = Math.round(p.entry * 0.60 * 1000000) / 1000000;
    p.pnlPct = Math.round(((p.currentPrice / p.entry) - 1) * 1000) / 10;
    p.unrealizedUsd = Math.round((p.qty * (p.currentPrice - p.entry)) * 100) / 100;
    deskEvents.unshift(`${p.symbol}: SIMULATED DUMP -40% to $${p.currentPrice}`);
    evaluatePositionRules(mint, p, [], { persist: false });
    return { success: true, message: `Simulated -40% dump on ${p.symbol}. Hard stop evaluated!` };
  }

  if (action === 'simulate_pull') {
    // Simulates 50% liquidity pull to test Liquidity Pulled Stop
    p.currentLiqUsd = Math.round(p.liq0 * 0.45);
    deskEvents.unshift(`${p.symbol}: SIMULATED LIQUIDITY PULL (Liquidity dropped 55% from entry!)`);
    evaluatePositionRules(mint, p, [], { persist: false });
    return { success: true, message: `Simulated liquidity pull on ${p.symbol}. Emergency exit evaluated!` };
  }

  return { success: false, message: `Unknown action: ${action}` };
}

// --- Phase 10: live-assisted confirmed fills --------------------------------
// The ONLY way a real position enters or leaves the book. The user executes
// in their own wallet and supplies the verified fill (executed price,
// quantity, external transaction reference). The desk records it with
// origin 'live-assisted' and a distinct ledger order kind ('live_entry' /
// manual exits against it), so real fills can never be confused with paper.
// Idempotency is anchored on the transaction reference: the same reference
// can be recorded exactly once, in memory and in the ledger alike.

const round2 = (n: number): number => Math.round(n * 100) / 100;

export interface ConfirmLiveResult {
  success: boolean;
  message: string;
  /** True when this call recorded the fill; false on an idempotent replay. */
  applied?: boolean;
  position?: OpenPosition;
}

export async function confirmLiveEntry(input: ConfirmLiveBody): Promise<ConfirmLiveResult> {
  await initTradingEngine();
  // Defense in depth (route validation is the first gate): a live fill is
  // recorded ONLY from explicit verified details — never inferred.
  if (!input.txRef || !input.txRef.trim()) {
    return { success: false, message: 'txRef is required: a live-assisted entry is recorded only from an independently verified fill carrying its external transaction reference.' };
  }
  if (!(input.priceUsd > 0) || !(input.qty > 0)) {
    return { success: false, message: 'priceUsd and qty must be positive numbers describing the executed fill.' };
  }
  if (getDeskMode() !== 'live-assisted') {
    return {
      success: false,
      message: `Live fill confirmations are accepted only in live-assisted mode (current mode: ${getDeskMode()}). An operator must switch the desk mode first.`,
    };
  }
  const mint = input.mint;
  const existing = bookPositions[mint];
  if (existing) {
    if (existing.origin === 'live-assisted' && existing.externalTxRef === input.txRef) {
      return {
        success: true,
        applied: false,
        message: `Entry fill ${input.txRef} was already recorded for ${existing.symbol}; nothing was re-applied.`,
        position: existing,
      };
    }
    return {
      success: false,
      message: `A position for ${mint} is already open (${existing.symbol}, origin: ${existing.origin ?? 'paper'}). Close it before confirming a new live entry.`,
    };
  }

  const feeUsd = round2(input.feeUsd ?? 0);
  const grossUsd = round2(input.qty * input.priceUsd);

  // Observation only: a best-effort live quote supplies the position's
  // liquidity baseline and display symbol. The entry price and quantity come
  // EXCLUSIVELY from the user's verified fill — never from this quote, and
  // a failed quote never blocks recording a verified fill (the position is
  // simply flagged stale until the watcher refreshes it).
  let liq0 = 0;
  let symbol = input.symbol?.trim() || mint.slice(0, 6).toUpperCase();
  let quoteSeen = false;
  try {
    const quote = await fetchDexscreenerQuote(mint);
    quoteSeen = quote.priceUsd !== null;
    if (quote.liquidityUsd !== null) liq0 = quote.liquidityUsd;
    if (quote.record.data?.pool?.symbol) symbol = quote.record.data.pool.symbol;
    enqueuePersist((repo) => repo.recordObservation(observationFromDex(quote.record)));
  } catch {
    /* best-effort observation; the verified fill is the record */
  }

  const positionId = randomUUID();
  const filledAtMs = input.filledAt ? Date.parse(input.filledAt) : NaN;
  const position: OpenPosition = {
    mint,
    symbol,
    entry: input.priceUsd,
    qty0: input.qty,
    qty: input.qty,
    peak: input.priceUsd,
    liq0,
    opened: Number.isFinite(filledAtMs) ? filledAtMs : Date.now(),
    steps: 0,
    currentPrice: input.priceUsd,
    currentLiqUsd: liq0,
    pnlPct: 0,
    unrealizedUsd: 0,
    trailingArmed: false,
    hoursOpen: 0,
    priceStale: !quoteSeen,
    lastPriceAt: Date.now(),
    priceSource: 'user-verified-fill',
    costBasisUsd: round2(grossUsd + feeUsd),
    realizedPnlUsd: 0,
    feesPaidUsd: feeUsd,
    id: positionId,
    fillSeq: 0,
    origin: 'live-assisted',
    externalTxRef: input.txRef,
    liveExitTxRefs: [],
  };
  bookPositions[mint] = position;
  const timeStr = new Date().toISOString().replace('T', ' ').slice(0, 16);
  deskTrades.unshift({
    time: timeStr,
    mint,
    symbol,
    action: 'open',
    usd: grossUsd,
    pnl: 0,
    reason: 'live_entry',
  });
  deskEvents.unshift(`${symbol}: LIVE ENTRY CONFIRMED — ${input.qty} tokens @ $${input.priceUsd} (tx ${input.txRef})`);

  // Direct repository call (not the fire-and-forget queue): the caller needs
  // the idempotency verdict. The ledger keys derive from the tx reference,
  // so even a cross-restart replay resolves to applied:false.
  const openResult = await getRepository().recordOpen({
    positionId,
    position: structuredClone(position),
    orderId: randomUUID(),
    orderIdempotencyKey: `live-entry-order:${input.txRef}`,
    fillIdempotencyKey: `fill:live-entry:${input.txRef}`,
    entryFill: {
      qty: input.qty,
      price: input.priceUsd,
      fillPrice: input.priceUsd,
      grossUsd,
      feeUsd,
      netUsd: round2(grossUsd + feeUsd),
    },
    ticketUsd: grossUsd,
    verificationReportId: null,
    configVersion: currentConfig.configVersion,
    configHash: currentConfig.configHash,
    snapshot: bookSnapshot(),
    origin: 'live-assisted',
    externalTxRef: input.txRef,
  });
  enqueuePersist((repo) =>
    repo.recordRiskEvent({
      kind: 'live_entry_confirmed',
      mint,
      detail: `User-confirmed live entry recorded: ${input.qty} ${symbol} @ $${input.priceUsd} (tx ${input.txRef})`,
      data: { txRef: input.txRef, priceUsd: input.priceUsd, qty: input.qty, feeUsd, ledgerApplied: openResult.applied },
    }),
  );
  await flushPersistence();
  return {
    success: true,
    applied: openResult.applied,
    message: openResult.applied
      ? `Live entry recorded for ${symbol}: ${input.qty} tokens @ $${input.priceUsd} (tx ${input.txRef}). Provenance: user-confirmed verified fill — distinct from paper fills in the ledger.`
      : `Entry fill ${input.txRef} already existed in the ledger; the position was restored without double-recording.`,
    position,
  };
}

export async function confirmLiveExit(input: ConfirmLiveBody): Promise<ConfirmLiveResult> {
  await initTradingEngine();
  if (!input.txRef || !input.txRef.trim()) {
    return { success: false, message: 'txRef is required: a live-assisted exit is recorded only from an independently verified fill carrying its external transaction reference.' };
  }
  if (!(input.priceUsd > 0)) {
    return { success: false, message: 'priceUsd must be a positive number describing the executed fill.' };
  }
  if (getDeskMode() !== 'live-assisted') {
    return {
      success: false,
      message: `Live fill confirmations are accepted only in live-assisted mode (current mode: ${getDeskMode()}).`,
    };
  }
  const p = bookPositions[input.mint];
  if (!p) {
    return { success: false, message: `No open position for ${input.mint} to apply an exit fill to.` };
  }
  if (p.origin !== 'live-assisted') {
    return {
      success: false,
      message: `${p.symbol} is a paper position; verified live exit fills apply only to live-assisted positions.`,
    };
  }
  ensureAccounting(p);
  if ((p.liveExitTxRefs ?? []).includes(input.txRef)) {
    return {
      success: true,
      applied: false,
      message: `Exit fill ${input.txRef} was already recorded for ${p.symbol}; nothing was re-applied.`,
      position: p,
    };
  }
  const remaining = p.qty;
  const qtySold = Math.min(input.qty ?? remaining, remaining);
  if (!(qtySold > 0)) {
    return { success: false, message: `Nothing left to sell in ${p.symbol}.` };
  }
  const gross = qtySold * input.priceUsd;
  const fee = input.feeUsd ?? 0;
  const net = gross - fee;
  const isClose = qtySold >= remaining - 1e-12;
  // Pro-rata cost-basis release; a closing fill releases the exact remainder
  // so no rounding residue survives the position.
  const costReleased = isClose ? (p.costBasisUsd ?? 0) : round2(((p.costBasisUsd ?? 0) / remaining) * qtySold);
  const realized = round2(net - costReleased);
  const fill: ExitFill = {
    mint: input.mint,
    symbol: p.symbol,
    qty: qtySold,
    price: input.priceUsd,
    fillPrice: input.priceUsd,
    grossUsd: round2(gross),
    feeUsd: round2(fee),
    netUsd: round2(net),
    costReleasedUsd: costReleased,
    realizedPnlUsd: realized,
    fractionOfOriginal: p.qty0 > 0 ? qtySold / p.qty0 : 0,
    reason: 'live_exit',
    isClose,
    slippageExceeded: false,
  };
  p.qty = isClose ? 0 : remaining - qtySold;
  p.costBasisUsd = round2((p.costBasisUsd ?? 0) - costReleased);
  p.realizedPnlUsd = round2((p.realizedPnlUsd ?? 0) + realized);
  p.feesPaidUsd = round2((p.feesPaidUsd ?? 0) + fee);
  p.liveExitTxRefs = [...(p.liveExitTxRefs ?? []), input.txRef];
  deskTrades.unshift({
    time: new Date().toISOString().replace('T', ' ').slice(0, 16),
    mint: input.mint,
    symbol: p.symbol,
    action: isClose ? 'close' : 'partial',
    usd: fill.netUsd,
    pnl: realized,
    reason: 'live_exit',
  });
  persistExitFill(input.mint, p, fill, 'manual');
  deskEvents.unshift(
    `${p.symbol}: LIVE EXIT CONFIRMED — sold ${qtySold} @ $${input.priceUsd} (tx ${input.txRef}), realized ${realized >= 0 ? '+' : ''}$${realized.toFixed(2)}`,
  );
  enqueuePersist((repo) =>
    repo.recordRiskEvent({
      kind: 'live_exit_confirmed',
      mint: input.mint,
      detail: `User-confirmed live exit recorded: ${qtySold} ${p.symbol} @ $${input.priceUsd} (tx ${input.txRef}), realized $${realized}`,
      data: { txRef: input.txRef, priceUsd: input.priceUsd, qty: qtySold, feeUsd: round2(fee), realizedPnlUsd: realized, isClose },
    }),
  );
  if (isClose) delete bookPositions[input.mint];
  await flushPersistence();
  return {
    success: true,
    applied: true,
    message: `Live exit recorded for ${p.symbol}: sold ${qtySold} tokens @ $${input.priceUsd} (tx ${input.txRef}), realized P&L $${realized.toFixed(2)}${isClose ? ' — position closed' : ''}.`,
    position: isClose ? undefined : p,
  };
}

// Config management (Phase 4: versioned config — every update re-issues the
// content hash, so decisions made under different parameters are always
// distinguishable by configVersion + configHash).
export function getTradingConfig(): TradingConfig {
  return currentConfig;
}

export function updateTradingConfig(newCfg: Partial<TradingConfig>): TradingConfig {
  currentConfig = mergeTradingConfig(currentConfig, newCfg);
  deskEvents.unshift(`Config updated (v${currentConfig.configVersion} #${currentConfig.configHash}): Ticket=$${currentConfig.ticketUsd}, MaxOpen=${currentConfig.maxOpen}, Stop=${currentConfig.exit.stopPct}%, Paper=${currentConfig.paper}`);
  // Phase 7: every distinct config body becomes a versioned ledger snapshot.
  const snapshot = currentConfig;
  enqueuePersist((repo) => repo.saveConfigSnapshot(snapshot));
  return currentConfig;
}

// Desk Status API Response
export function getTradingStatus() {
  const todayPnl = getTodayPnl();
  const openCount = Object.keys(bookPositions).length;
  const day = new Date().toISOString().slice(0, 10);
  const entriesToday = deskTrades.filter((t) => t.action === 'open' && t.time.startsWith(day)).length;
  const risk = riskStatus(deskStateView(), currentConfig);

  return {
    config: currentConfig,
    // Phase 10: the desk's execution posture and auth posture are part of
    // every status response — a client can always see which mode governs
    // execution and whether the API is authenticated or intentionally open.
    mode: describeMode(),
    auth: defaultAuthStatus(),
    // Phase 7: persistence is never silent. In ephemeral mode this says so,
    // verbatim, on every status response.
    persistence: getPersistenceStatus(),
    positions: Object.values(bookPositions),
    trades: deskTrades.slice(0, 20),
    checkLogs: deskCheckLogs.slice(0, 25),
    events: deskEvents.slice(0, 15),
    todayPnl,
    // Phase 4 risk-governor status: equity, the effective (equity-relative)
    // daily-loss limit, exposure headroom, stale book, emergency stop.
    risk,
    limitsStatus: {
      todayPnl,
      haltFloorUsd: -risk.effectiveDailyLossLimitUsd,
      isHalted: todayPnl <= -risk.effectiveDailyLossLimitUsd || risk.emergencyStop.active,
      openSlots: openCount,
      maxSlots: currentConfig.maxOpen,
      entriesToday,
      maxEntriesPerDay: currentConfig.maxEntriesPerDay,
    },
  };
}

export function resetTradingDesk() {
  currentConfig = defaultTradingConfig();
  setEmergencyStop(false);
  // Reset returns to a genuinely empty book (D3) — no re-seeded demo state.
  bookPositions = {};
  deskTrades = [];
  deskCheckLogs = [];
  deskEvents = ['Trading desk reset: empty book, default configuration'];
  // Phase 7: the ledger book is cleared in the same motion (audit tables —
  // verification reports, AI decisions, observations, daily reports, risk
  // events — are history and survive a desk reset by design).
  enqueuePersist((repo) => repo.clearBook());
  const snapshot = currentConfig;
  enqueuePersist((repo) => repo.saveConfigSnapshot(snapshot));
}
