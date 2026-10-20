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
  price: number;
  change24h: number;
  volume: string;
  status: string;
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
}

export interface TokenAuditResult {
  mint: string;
  symbol: string;
  timestamp: string;
  stage: 'limits' | 'facts' | 'pool' | 'grok' | 'passed';
  verdict: 'BUY' | 'SKIP';
  confidence: number;
  reason: string;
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
