export interface EulerState {
  thetaDeg: number;
  thetaRad: number;
  cosTheta: number;
  sinTheta: number;
  mode: 'auto' | 'manual';
  equation: string;
}

export interface ParabolaParams {
  h: number;
  k: number;
  p: number; // focal parameter
}

export interface FinanceFeedItem {
  symbol: string;
  /** Null when no verified live source exists for this instrument — the UI
   *  must render an explicit unavailable state, never a placeholder number. */
  price: number | null;
  change24h: number | null;
  volume: string;
  status: string;
  /** Provenance for live quotes, e.g. 'dexscreener'. */
  source?: string;
  /** ISO timestamp of the quote when sourced live. */
  asOf?: string;
  unavailable?: boolean;
}

export interface NewsFeedItem {
  id: string;
  headline: string;
  region: string;
  sector: string;
  impact: 'High' | 'Medium' | 'Low';
  time: string;
}

export interface SportsFeedItem {
  id: string;
  event: string;
  score: string;
  prediction: string;
  momentum: string;
  status: string;
}

export interface AcademicFeedItem {
  id: string;
  title: string;
  field: string;
  arxiv: string;
  keyFinding: string;
}

export interface ShoppingFeedItem {
  id: string;
  item: string;
  amazonPrice: number;
  bestBuyPrice: number;
  bhPrice: number;
  sentiment: string;
  valueScore: number;
}

export interface FeedsData {
  finance: FinanceFeedItem[];
  news: NewsFeedItem[];
  sports: SportsFeedItem[];
  academic: AcademicFeedItem[];
  shopping: ShoppingFeedItem[];
}

export interface L1Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  eulerPhase?: {
    theta: number;
    realWeight: number;
    imagWeight: number;
  };
  telemetry?: MessageTelemetry;
}

export interface L2Summary {
  id: string;
  timestamp: string;
  summary: string;
  feedDeltas: string[];
}

export interface L3Fact {
  id: string;
  category: 'entity' | 'ticker' | 'preference' | 'academic' | 'market';
  key: string;
  value: string;
  weight: number;
  extractedAt: string;
  relevanceScore?: number;
}

export interface MessageTelemetry {
  eulerGovernor: {
    phaseDeg: number;
    cosTheta: number;
    sinTheta: number;
    phaseMode: 'auto' | 'manual';
    equation: string;
  };
  parabolicBridge: {
    h: number;
    k: number;
    p: number;
    verticalFocalPoint: { x: number; y: number };
    verticalEquation: string;
    horizontalFocalPoint: { x: number; y: number };
    horizontalEquation: string;
    ingestedFeedCounts: {
      vertical: number;
      horizontal: number;
    };
  };
  chatSorter: {
    preGenCheck: {
      timestamp: string;
      eulerAlignment: {
        theta: string;
        realBias: string;
        imagBias: string;
      };
      verticalFocusTarget: { x: number; y: number };
      horizontalFocusTarget: { x: number; y: number };
      retrievedL3FactCount: number;
      retrievedFacts: L3Fact[];
      l1BufferContextLength: number;
      preCheckStatus: string;
    };
    l1BufferSize: number;
    l2SummaryCount: number;
    l3FactCount: number;
  };
}

export interface DeskConfig {
  model: string;
  paper: boolean;
  ticketUsd: number;
  maxOpen: number;
  maxEntriesPerDay: number;
  dailyLossHaltUsd: number;
  cooldownHours: number;
  minConfidence: number;
  facts: {
    maxRiskScore: number;
    minLpLockedPct: number;
    maxTop10Pct: number;
    maxDevPct: number;
    maxInsiders: number;
    minLiquidityUsd: number;
    maxTicketShare: number;
    minAgeMin: number;
    maxAgeHours: number;
  };
  exit: {
    stopPct: number;
    ladder: [number, number][]; // [[+100, 0.50], [+200, 0.25]]
    trailPct: number;
    timeStopHours: number;
    timeStopMinPct: number;
    liqDropPct: number;
  };
}

export interface CheckStepDetail {
  id: number;
  name: string;
  stage: 'limits' | 'facts' | 'pool' | 'judge';
  passed: boolean;
  value: string | number | boolean;
  threshold: string | number | boolean;
  reason?: string;
  critical?: boolean;
  /** Standardized verification status (Phase 2). `passed` stays for dashboard
   *  compatibility: passed === (status === 'PASS') when status is present. */
  status?: 'PASS' | 'FAIL' | 'UNKNOWN' | 'ERROR';
  reasonCode?: string;
  /** Supporting evidence observed for this check (never invented). */
  evidence?: Record<string, unknown>;
}

import type { VerificationReport } from '../server/verification/types';
import type { PipelineRun } from '../server/pipeline/types';

export interface TokenAuditResult {
  mint: string;
  symbol: string;
  timestamp: string;
  stage: 'limits' | 'facts' | 'pool' | 'grok' | 'passed';
  verdict: 'BUY' | 'SKIP';
  confidence: number;
  reason: string;
  /** Standardized Phase 2 verification report (checks 1–14 with
   *  PASS/FAIL/UNKNOWN/ERROR + reason codes). Additive; `verdict` above stays
   *  the dashboard-facing BUY/SKIP summary. */
  verification?: VerificationReport;
  /** Full Phase 3 pipeline run (stage records for every stage, governor and
   *  bridge outputs, gate decision). Additive; present on all checks that
   *  reach the verification stage. */
  pipeline?: PipelineRun;
  /** Risk-governor config identity that produced this result (Phase 4). */
  configVersion?: string;
  configHash?: string;
  /** Phase 10: the desk mode the check ran under, and what execution (if
   *  any) the desk performed on a BUY verdict:
   *    'paper-order'           — a simulated position was opened (paper mode)
   *    'research-only'         — no order of any kind (research mode)
   *    'live-assisted-pending' — recommendation only; a position is recorded
   *                              solely from a user-confirmed verified fill
   *    'none'                  — verdict was not BUY, or desk limits blocked */
  mode?: string;
  execution?: 'paper-order' | 'research-only' | 'live-assisted-pending' | 'none';
  /** True when the result was produced from a preset synthetic fixture. */
  synthetic?: boolean;
  why?: string;
  x_read?: string;
  main_risk?: string;
  price?: number;
  liq_usd?: number;
  url?: string;
  action?: string;
  steps: CheckStepDetail[];
  tokenData?: {
    name?: string;
    supply?: number;
    holders?: number;
    mintAuthority?: string | null;
    freezeAuthority?: string | null;
    riskScore?: number;
    lpLockedPct?: number;
    top10Pct?: number;
    devPct?: number;
    insiders?: number;
    ageMin?: number;
    buys1h?: number;
    sells1h?: number;
    vol1h?: number;
  };
}

export interface OpenPosition {
  mint: string;
  symbol: string;
  entry: number;
  qty0: number;
  qty: number;
  peak: number;
  liq0: number;
  opened: number;
  steps: number;
  currentPrice: number;
  currentLiqUsd: number;
  pnlPct: number;
  unrealizedUsd: number;
  trailingArmed: boolean;
  hoursOpen: number;
  /** True when the last live price refresh failed — price/P&L are frozen at
   *  the last verified values and exit rules are not evaluated. */
  priceStale?: boolean;
  /** ms epoch of the last successful live price observation. */
  lastPriceAt?: number;
  priceSource?: string;
  /** Phase 4 fill accounting: remaining cost basis of the remaining qty
   *  (entry ticket + entry fee/slippage), accumulated realized P&L net of
   *  fees, and accumulated fees paid. Realized and unrealized stay separate:
   *  unrealizedUsd above is derived from qty x (currentPrice - entry) only. */
  costBasisUsd?: number;
  realizedPnlUsd?: number;
  feesPaidUsd?: number;
  /** Phase 7 ledger identity: the positions.id UUID assigned at open and the
   *  count of exit fills recorded so far. Together they derive every exit
   *  fill's idempotency key (`fill:exit:{id}:{fillSeq}`), so a replayed write
   *  unit can never double-apply a fill. */
  id?: string;
  fillSeq?: number;
  /** Phase 10 provenance: 'paper' = simulated by the desk (default);
   *  'live-assisted' = a real position the user filled in their own wallet
   *  and confirmed with verified fill details. Rule exits NEVER execute
   *  fills on live-assisted positions — they raise exit-condition alerts
   *  and wait for a user-confirmed exit fill. */
  origin?: 'paper' | 'live-assisted';
  /** External transaction reference of the confirmed entry fill. */
  externalTxRef?: string | null;
  /** Transaction references of confirmed live-assisted exit fills, so a
   *  re-submitted confirmation is recognized and never double-applied. */
  liveExitTxRefs?: string[];
}

export interface TradeRecord {
  time: string;
  mint: string;
  symbol: string;
  action: 'open' | 'partial' | 'close';
  usd: number;
  pnl: number;
  reason: string;
}

export interface CheckLogItem {
  time: string;
  mint: string;
  symbol: string;
  stage: string;
  verdict: 'BUY' | 'SKIP';
  confidence: number;
  reason: string;
  /** Synthetic-fixture results are logged for visibility but excluded from
   *  evening-report statistics. */
  synthetic?: boolean;
}

export interface EveningReport {
  day: string;
  paper: boolean;
  checkedCount: number;
  byStage: {
    limits: number;
    facts: number;
    pool: number;
    grok: number;
  };
  boughtCount: number;
  openCount: number;
  realizedPnlToday: number;
  greenExits: {
    wins: number;
    total: number;
    winRate: number;
  };
  bestTrade: { symbol: string; pnl: number } | null;
  worstTrade: { symbol: string; pnl: number } | null;
  mostCommonKill: { reason: string; count: number } | null;
}
