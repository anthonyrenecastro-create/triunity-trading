// Operations desk console shell (Phase 8): sub-view navigation, API token
// management, desk mode switching, emergency stop, and the shared status
// poll every view reads from.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BookOpenCheck,
  FlaskConical,
  KeyRound,
  LayoutDashboard,
  OctagonX,
  Radar,
  RefreshCw,
  ScrollText,
  Wallet,
} from 'lucide-react';
import {
  ApiError,
  api,
  getApiToken,
  setApiToken,
  type TradingStatusResponse,
} from '../../lib/api';
import type { TokenAuditResult } from '../../types/triunity';
import { ErrorBox, ModeBadge, WarnBox } from './ui';
import { OverviewView } from './OverviewView';
import { DiscoveryView } from './DiscoveryView';
import { IntelligenceView } from './IntelligenceView';
import { PortfolioView } from './PortfolioView';
import { StrategyLabView } from './StrategyLabView';
import { AuditView } from './AuditView';

export type ConsoleView = 'overview' | 'discovery' | 'intelligence' | 'portfolio' | 'lab' | 'audit';

const VIEWS: Array<{ id: ConsoleView; label: string; icon: React.ReactNode }> = [
  { id: 'overview', label: 'Overview', icon: <LayoutDashboard className="w-3.5 h-3.5" /> },
  { id: 'discovery', label: 'Discovery', icon: <Radar className="w-3.5 h-3.5" /> },
  { id: 'intelligence', label: 'Intelligence', icon: <BookOpenCheck className="w-3.5 h-3.5" /> },
  { id: 'portfolio', label: 'Portfolio', icon: <Wallet className="w-3.5 h-3.5" /> },
  { id: 'lab', label: 'Strategy Lab', icon: <FlaskConical className="w-3.5 h-3.5" /> },
  { id: 'audit', label: 'Audit & Reports', icon: <ScrollText className="w-3.5 h-3.5" /> },
];

export interface Notice {
  kind: 'ok' | 'err';
  text: string;
}

export function DeskConsole() {
  const [view, setView] = useState<ConsoleView>('overview');
  const [status, setStatus] = useState<TradingStatusResponse | null>(null);
  const [statusError, setStatusError] = useState<ApiError | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [lastCheck, setLastCheck] = useState<TokenAuditResult | null>(null);
  const [tokenInput, setTokenInput] = useState('');
  const [tokenSet, setTokenSet] = useState<boolean>(() => getApiToken().length > 0);
  const [modeBusy, setModeBusy] = useState(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNotice = useCallback((n: Notice) => {
    setNotice(n);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 8000);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const s = await api.getStatus();
      setStatus(s);
      setStatusError(null);
    } catch (err: any) {
      setStatusError(err instanceof ApiError ? err : new ApiError(0, err?.message || 'status fetch failed'));
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshStatus();
    const id = setInterval(refreshStatus, 10000);
    return () => clearInterval(id);
  }, [refreshStatus]);

  const inspectResult = useCallback(
    (result: TokenAuditResult) => {
      setLastCheck(result);
      setView('intelligence');
    },
    [],
  );

  const applyToken = () => {
    setApiToken(tokenInput);
    setTokenSet(tokenInput.trim().length > 0);
    setTokenInput('');
    showNotice({ kind: 'ok', text: 'API token saved to this browser (localStorage) and will be sent with desk requests.' });
    refreshStatus();
  };

  const clearToken = () => {
    setApiToken('');
    setTokenSet(false);
    showNotice({ kind: 'ok', text: 'API token cleared from this browser.' });
    refreshStatus();
  };

  const changeMode = async (mode: string) => {
    if (!status || mode === status.mode.mode) return;
    setModeBusy(true);
    try {
      await api.setMode(mode);
      showNotice({ kind: 'ok', text: `Desk mode changed to ${mode}. The transition was audit-logged.` });
      await refreshStatus();
    } catch (err: any) {
      showNotice({ kind: 'err', text: `Mode change failed: ${err?.message || err}` });
    } finally {
      setModeBusy(false);
    }
  };

  const toggleEmergencyStop = async () => {
    if (!status) return;
    const active = !status.risk.emergencyStop.active;
    try {
      await api.emergencyStop(active, active ? 'engaged from desk console' : undefined);
      showNotice({
        kind: 'ok',
        text: active ? 'Emergency stop ENGAGED — all new entries are blocked; exits continue.' : 'Emergency stop released.',
      });
      await refreshStatus();
    } catch (err: any) {
      showNotice({ kind: 'err', text: `Emergency stop failed: ${err?.message || err}` });
    }
  };

  const mode = status?.mode.mode ?? 'paper';
  const needsAuth = statusError?.status === 401;

  return (
    <div className="space-y-4">
      {/* Console header: mode, auth, operator controls */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center gap-3 justify-between">
          <div className="flex items-center gap-2.5 flex-wrap">
            <Activity className="w-4 h-4 text-cyan-400" />
            <span className="text-sm font-bold text-slate-100">Trading Desk Console</span>
            {status ? <ModeBadge mode={mode} /> : null}
            {status?.risk.emergencyStop.active && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border bg-red-950/80 border-red-500/50 text-red-300">
                <OctagonX className="w-3 h-3" /> EMERGENCY STOP ENGAGED
              </span>
            )}
            {status && (
              <span className="text-[11px] text-slate-400">
                Persistence:{' '}
                <span className={status.persistence.persistent ? 'text-emerald-400 font-medium' : 'text-amber-400 font-medium'}>
                  {status.persistence.mode}
                  {status.persistence.persistent ? ' (durable)' : ' (not durable)'}
                </span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <label className="text-[11px] text-slate-400" htmlFor="desk-mode-select">
              Desk mode
            </label>
            <select
              id="desk-mode-select"
              value={mode}
              disabled={!status || modeBusy}
              onChange={(e) => changeMode(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200 cursor-pointer disabled:opacity-50"
              title="Operator action. Research: no orders. Paper: simulated orders. Live-assisted: positions only from your confirmed fills."
            >
              <option value="research">research</option>
              <option value="paper">paper</option>
              <option value="live-assisted">live-assisted</option>
            </select>
            <button
              onClick={toggleEmergencyStop}
              disabled={!status}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer disabled:opacity-50 ${
                status?.risk.emergencyStop.active
                  ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300 hover:bg-emerald-900/60'
                  : 'bg-red-950/60 border-red-500/40 text-red-300 hover:bg-red-900/60'
              }`}
            >
              {status?.risk.emergencyStop.active ? 'Release stop' : 'Emergency stop'}
            </button>
            <button
              onClick={refreshStatus}
              className="p-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-400 hover:text-cyan-300 cursor-pointer"
              title="Refresh desk status"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${statusLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* API token row */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <KeyRound className="w-3.5 h-3.5 text-slate-500" />
          {status?.auth.configured ? (
            <span className="text-slate-400">
              API authentication is <span className="text-slate-200 font-medium">configured</span> — requests require a bearer token.
            </span>
          ) : status ? (
            <span className="text-amber-300/90">API authentication is not configured — the API is OPEN (local development only).</span>
          ) : (
            <span className="text-slate-400">API authentication state unknown until status loads.</span>
          )}
          <span className="text-slate-500">Token in this browser: {tokenSet ? 'set (stored in localStorage)' : 'not set'}</span>
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && applyToken()}
            placeholder="Paste operator or analyst token"
            className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200 w-56 placeholder:text-slate-600"
            autoComplete="off"
          />
          <button
            onClick={applyToken}
            className="px-2.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold cursor-pointer"
          >
            Save token
          </button>
          {tokenSet && (
            <button
              onClick={clearToken}
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-300 hover:text-red-300 text-xs cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>

        {status?.mode.description && <p className="text-[11px] text-slate-500">{status.mode.description}</p>}
      </div>

      {notice && (
        <div
          className={`rounded-lg border px-3 py-2.5 text-xs ${
            notice.kind === 'ok'
              ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
              : 'border-red-500/40 bg-red-950/40 text-red-200'
          }`}
        >
          {notice.text}
        </div>
      )}

      {needsAuth && (
        <WarnBox>
          The desk API returned <strong>401 Unauthorized</strong> — authentication is configured on this server and no valid
          token was supplied. Paste an operator or analyst token above and save it; read views need any valid token,
          mutations need the operator token.
        </WarnBox>
      )}

      {statusError && !needsAuth && (
        <ErrorBox error={`Status fetch failed (${statusError.status || 'network'}): ${statusError.message}`} onRetry={refreshStatus} />
      )}

      {/* Sub-view navigation */}
      <div className="flex items-center gap-1.5 flex-wrap">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            onClick={() => setView(v.id)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border cursor-pointer transition-colors ${
              view === v.id
                ? 'bg-cyan-500 text-slate-950 font-bold border-cyan-400'
                : 'bg-slate-900/80 text-slate-400 border-slate-800 hover:text-slate-200'
            }`}
          >
            {v.icon}
            {v.label}
          </button>
        ))}
      </div>

      {view === 'overview' && (
        <OverviewView status={status} statusError={statusError} goTo={setView} onInspect={inspectResult} notify={showNotice} />
      )}
      {view === 'discovery' && <DiscoveryView onInspect={inspectResult} notify={showNotice} />}
      {view === 'intelligence' && (
        <IntelligenceView lastCheck={lastCheck} setLastCheck={setLastCheck} notify={showNotice} />
      )}
      {view === 'portfolio' && (
        <PortfolioView status={status} refreshStatus={refreshStatus} notify={showNotice} />
      )}
      {view === 'lab' && <StrategyLabView status={status} notify={showNotice} refreshStatus={refreshStatus} />}
      {view === 'audit' && <AuditView status={status} notify={showNotice} />}
    </div>
  );
}
