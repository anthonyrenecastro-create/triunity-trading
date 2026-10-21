// Desk console API client (Phase 8).
//
// - The operator/analyst token lives ONLY in localStorage and is sent as an
//   Authorization: Bearer header. It is never rendered into the page, never
//   sent anywhere but this server's /api routes.
// - Every failure is an ApiError carrying the HTTP status and the server's
//   own error message, so views can render 401/403/500 states explicitly
//   instead of silently showing stale or empty data.

import type {
  CheckLogItem,
  EveningReport,
  OpenPosition,
  TokenAuditResult,
  TradeRecord,
} from '../types/triunity';
import type { TradingConfig } from '../server/risk/config';
import type { RiskStatus } from '../server/risk/governor';
import type { ModeStatus } from '../server/security/mode';
import type { AuthStatus } from '../server/security/auth';
import type { PersistenceStatus } from '../server/db/persist';
import type {
  ConfigSnapshotRecord,
  DailyReportRecord,
  DecisionDetailRecord,
  DecisionSummaryRecord,
  DiscoveryRecord,
  FillRecord,
  JobRunRecord,
  OrderRecord,
  RiskEventRecord,
} from '../server/db/repository';
import type { JobsStatusInfo } from '../server/jobs/index';
import type { AlertRecord } from '../server/jobs/alerts';
import type { BacktestMetrics } from '../server/backtest/metrics';
import type { BacktestRunResult, PeriodResult } from '../server/backtest/types';
import type { PaperFill } from '../server/paper/engine';

export type {
  ConfigSnapshotRecord,
  DailyReportRecord,
  DecisionDetailRecord,
  DecisionSummaryRecord,
  DiscoveryRecord,
  FillRecord,
  JobRunRecord,
  OrderRecord,
  RiskEventRecord,
  AlertRecord,
  PersistenceStatus,
  ModeStatus,
  AuthStatus,
  JobsStatusInfo,
};

const TOKEN_KEY = 'triunity.apiToken';

export function getStoredToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function storeToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage unavailable (private mode): the token simply won't persist.
  }
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
  get isAuth(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

let currentToken = getStoredToken();

export function setApiToken(token: string): void {
  currentToken = token.trim();
  storeToken(currentToken);
}

export function getApiToken(): string {
  return currentToken;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { ...(init?.headers as Record<string, string> | undefined) };
  if (init?.body) headers['Content-Type'] = 'application/json';
  if (currentToken) headers['Authorization'] = `Bearer ${currentToken}`;
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers });
  } catch (err: any) {
    throw new ApiError(0, `Network error reaching ${path}: ${err?.message || 'server unreachable'}`);
  }
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.error) message = body.error;
    } catch {
      // Non-JSON error body: the status line is the message.
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}

const get = <T>(path: string) => request<T>(path);
const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

// --- Response shapes --------------------------------------------------------

export interface LimitsStatus {
  todayPnl: number;
  haltFloorUsd: number;
  isHalted: boolean;
  openSlots: number;
  maxSlots: number;
  entriesToday: number;
  maxEntriesPerDay: number;
}

export interface TradingStatusResponse {
  config: TradingConfig;
  mode: ModeStatus;
  auth: AuthStatus;
  persistence: PersistenceStatus;
  positions: OpenPosition[];
  trades: TradeRecord[];
  checkLogs: CheckLogItem[];
  events: string[];
  todayPnl: number;
  risk: RiskStatus;
  limitsStatus: LimitsStatus;
  jobs: JobsStatusInfo | null;
  alerts: AlertRecord[];
}

export interface StoredBacktestSummary {
  id: string;
  datasetLabel: string;
  dataClass: 'historical' | 'synthetic';
  config: BacktestRunResult['config'];
  tradingConfigVersion: string | null;
  tradingConfigHash: string | null;
  metrics: { overall: BacktestMetrics; periods: PeriodResult[] };
  notes: string[];
  /** Phase 11: set when the run belongs to an A/B/C/D comparison group. */
  variant?: string | null;
  comparisonGroupId?: string | null;
}

export interface StoredBacktestDetail extends StoredBacktestSummary {
  fills: PaperFill[];
  equityCurve: Array<{ at: number; equityUsd: number }>;
}

// Phase 11 strategy comparison (A/B/C/D ablation over a matched dataset).
export interface ComparisonVariantReport {
  variant: 'A' | 'B' | 'C' | 'D';
  description: string;
  runId: string;
  decisions: Array<{
    mint: string;
    at: number;
    recordedVerdict: string;
    rederivedVerdict: string | null;
    action: 'BUY' | 'SKIP';
    reasonCode: string;
    reason: string;
    providerConfidence: number | null;
    effectiveConfidence: number | null;
    evidenceSufficiency: number | null;
  }>;
  metrics: BacktestMetrics;
  periods: PeriodResult[];
  sample: { entries: number; closedPositions: number; totalFills: number };
}

export interface ComparisonReport {
  groupId: string;
  createdAt: string;
  dataset: {
    label: string;
    dataClass: 'historical' | 'synthetic';
    observations: number;
    mints: number;
    snapshots: number;
    from: number;
    to: number;
  };
  config: {
    tradingConfigVersion: string;
    tradingConfigHash: string;
    startingCapitalUsd: number;
    trainEnd: number | null;
    optimizeEnd: number | null;
  };
  variants: ComparisonVariantReport[];
  decisionDiffs: Array<{
    a: string;
    b: string;
    differing: number;
    total: number;
    examples: Array<{
      mint: string;
      at: number;
      aAction: string;
      aReasonCode: string;
      bAction: string;
      bReasonCode: string;
    }>;
  }>;
  narrative: string[];
}

export interface StoredComparisonSummary {
  id: string;
  createdAt: string;
  datasetLabel: string;
  dataClass: 'historical' | 'synthetic';
  config: ComparisonReport['config'];
}

export interface ConfirmLivePayload {
  side: 'buy' | 'sell';
  mint: string;
  priceUsd: number;
  qty?: number;
  txRef: string;
  feeUsd?: number;
  symbol?: string;
}

export interface ConfirmLiveResponse {
  success: boolean;
  message: string;
  applied?: boolean;
  position?: OpenPosition | null;
}

// --- Endpoints ---------------------------------------------------------------

export const api = {
  getStatus: () => get<TradingStatusResponse>('/api/trading/status'),
  getReport: () => get<EveningReport & { alerts: AlertRecord[] }>('/api/trading/report'),
  getAlerts: (limit = 50) => get<{ alerts: AlertRecord[] }>(`/api/trading/alerts?limit=${limit}`),

  runCheck: (mint: string, scenario?: string) =>
    post<TokenAuditResult>('/api/trading/check', { mint, scenario }),
  runScan: () => post<{ candidates: TokenAuditResult[] }>('/api/trading/scan', {}),
  runWatch: () => post<{ events: string[]; status: TradingStatusResponse }>('/api/trading/watch', {}),

  positionAction: (mint: string, action: string, value?: number) =>
    post<{ success: boolean; message: string; pnl?: number }>('/api/trading/positions/action', { mint, action, value }),
  confirmLive: (payload: ConfirmLivePayload) =>
    post<ConfirmLiveResponse>('/api/trading/positions/confirm-live', payload),

  getConfig: () => get<TradingConfig>('/api/trading/config'),
  updateConfig: (patch: Record<string, unknown>) => post<TradingConfig>('/api/trading/config', patch),
  setMode: (mode: string) => post<{ success: boolean }>('/api/trading/mode', { mode }),
  emergencyStop: (active: boolean, reason?: string) =>
    post<{ success: boolean; status: TradingStatusResponse }>('/api/trading/emergency-stop', { active, reason }),
  resetDesk: () => post<{ success: boolean; status: TradingStatusResponse }>('/api/trading/reset', {}),

  getPresets: () => get<Record<string, { label: string }>>('/api/trading/presets'),

  getDiscoveries: (mint?: string, limit = 100) =>
    get<{ discoveries: DiscoveryRecord[]; persistence: PersistenceStatus }>(
      `/api/trading/discoveries?limit=${limit}${mint ? `&mint=${encodeURIComponent(mint)}` : ''}`,
    ),
  getReports: (limit = 30) =>
    get<{ reports: DailyReportRecord[]; persistence: PersistenceStatus }>(`/api/trading/reports?limit=${limit}`),
  getConfigs: (limit = 50) =>
    get<{ configs: ConfigSnapshotRecord[]; persistence: PersistenceStatus }>(`/api/trading/configs?limit=${limit}`),

  getDecisions: (mint?: string, limit = 100) =>
    get<{ decisions: DecisionSummaryRecord[]; persistence: PersistenceStatus }>(
      `/api/trading/audit/decisions?limit=${limit}${mint ? `&mint=${encodeURIComponent(mint)}` : ''}`,
    ),
  getDecision: (id: string) =>
    get<{ decision: DecisionDetailRecord; persistence: PersistenceStatus }>(`/api/trading/audit/decisions/${id}`),
  getOrders: (mint?: string, limit = 100) =>
    get<{ orders: OrderRecord[]; persistence: PersistenceStatus }>(
      `/api/trading/audit/orders?limit=${limit}${mint ? `&mint=${encodeURIComponent(mint)}` : ''}`,
    ),
  getFills: (mint?: string, limit = 100) =>
    get<{ fills: FillRecord[]; persistence: PersistenceStatus }>(
      `/api/trading/audit/fills?limit=${limit}${mint ? `&mint=${encodeURIComponent(mint)}` : ''}`,
    ),
  getRiskEvents: (mint?: string, limit = 100) =>
    get<{ riskEvents: RiskEventRecord[]; persistence: PersistenceStatus }>(
      `/api/trading/audit/risk-events?limit=${limit}${mint ? `&mint=${encodeURIComponent(mint)}` : ''}`,
    ),

  getJobs: () => get<JobsStatusInfo>('/api/trading/jobs'),
  getJobRuns: (job?: string, limit = 100) =>
    get<{ runs: JobRunRecord[] }>(`/api/trading/jobs/runs?limit=${limit}${job ? `&job=${encodeURIComponent(job)}` : ''}`),
  runJob: (name: string) => post<{ success: boolean }>(`/api/trading/jobs/${encodeURIComponent(name)}/run`, {}),
  pauseJob: (name: string) => post<{ success: boolean }>(`/api/trading/jobs/${encodeURIComponent(name)}/pause`, {}),
  resumeJob: (name: string) => post<{ success: boolean }>(`/api/trading/jobs/${encodeURIComponent(name)}/resume`, {}),

  getBacktestFixtures: () => get<{ fixtures: string[] }>('/api/trading/backtest/fixtures'),
  runBacktest: (body: Record<string, unknown>) => post<BacktestRunResult>('/api/trading/backtest', body),
  getBacktests: () => get<{ runs: StoredBacktestSummary[] }>('/api/trading/backtests'),
  getBacktest: (id: string) => get<StoredBacktestDetail>(`/api/trading/backtest/${id}`),

  runComparison: (body: Record<string, unknown>) => post<ComparisonReport>('/api/trading/compare', body),
  getComparisons: () => get<{ comparisons: StoredComparisonSummary[] }>('/api/trading/comparisons'),
  getComparison: (groupId: string) => get<ComparisonReport>(`/api/trading/comparisons/${groupId}`),
};
