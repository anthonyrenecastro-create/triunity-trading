// Overview (Phase 8): system status, desk mode, portfolio summary with
// realized and unrealized P&L kept strictly separate, risk-governor state,
// recent decisions, and active alerts.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { OctagonX, PlayCircle, RotateCcw } from 'lucide-react';
import { ApiError, api, type TradingStatusResponse } from '../../lib/api';
import type { EveningReport } from '../../types/triunity';
import { fmtPct, fmtTime, fmtUsd, shortMint } from '../../lib/format';
import {
  EmptyState,
  ErrorBox,
  ModeBadge,
  Panel,
  Pnl,
  SeverityBadge,
  Stat,
  SyntheticBadge,
  VerdictBadge,
  WarnBox,
  tdCls,
  thCls,
} from './ui';
import type { ConsoleView, Notice } from './DeskConsole';

export function OverviewView({
  status,
  statusError,
  goTo,
  notify,
}: {
  status: TradingStatusResponse | null;
  statusError: ApiError | null;
  goTo: (v: ConsoleView) => void;
  onInspect: (r: import('../../types/triunity').TokenAuditResult) => void;
  notify: (n: Notice) => void;
}) {
  const [report, setReport] = useState<EveningReport | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const loadReport = useCallback(async () => {
    try {
      const r = await api.getReport();
      setReport(r);
      setReportError(null);
    } catch (err: any) {
      setReportError(err?.message || 'report fetch failed');
    }
  }, []);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const pnlSplit = useMemo(() => {
    const positions = status?.positions ?? [];
    const sum = (list: typeof positions, pick: (p: (typeof positions)[number]) => number | undefined) =>
      Math.round(list.reduce((a, p) => a + (pick(p) ?? 0), 0) * 100) / 100;
    const paper = positions.filter((p) => p.origin !== 'live-assisted');
    const live = positions.filter((p) => p.origin === 'live-assisted');
    return {
      paperRealizedOpen: sum(paper, (p) => p.realizedPnlUsd),
      liveRealizedOpen: sum(live, (p) => p.realizedPnlUsd),
      paperUnrealized: sum(paper, (p) => p.unrealizedUsd),
      liveUnrealized: sum(live, (p) => p.unrealizedUsd),
      exposurePaper: sum(paper, (p) => p.qty * p.entry),
      exposureLive: sum(live, (p) => p.qty * p.entry),
    };
  }, [status]);

  if (!status) {
    return statusError ? (
      <ErrorBox error={`Desk status unavailable (${statusError.status || 'network'}): ${statusError.message}`} />
    ) : (
      <EmptyState>Loading desk status…</EmptyState>
    );
  }

  const { risk, limitsStatus } = status;
  const entriesBlockedReasons: string[] = [];
  if (risk.emergencyStop.active) entriesBlockedReasons.push(`emergency stop engaged${risk.emergencyStop.reason ? `: ${risk.emergencyStop.reason}` : ''}`);
  if (status.todayPnl <= -risk.effectiveDailyLossLimitUsd) entriesBlockedReasons.push('daily loss halt reached');
  if (risk.stalePositionCount > 0) entriesBlockedReasons.push(`${risk.stalePositionCount} position(s) with stale prices`);
  if (limitsStatus.openSlots >= limitsStatus.maxSlots) entriesBlockedReasons.push('all position slots are open');
  if (limitsStatus.entriesToday >= limitsStatus.maxEntriesPerDay) entriesBlockedReasons.push('daily entry limit reached');
  const entriesAllowed = !limitsStatus.isHalted && risk.stalePositionCount === 0 && limitsStatus.openSlots < limitsStatus.maxSlots;

  const runWatch = async () => {
    setBusy('watch');
    try {
      const r = await api.runWatch();
      notify({ kind: 'ok', text: r.events.length ? `Watcher cycle ran: ${r.events.length} event(s).` : 'Watcher cycle ran: no exit events.' });
    } catch (err: any) {
      notify({ kind: 'err', text: `Watcher cycle failed: ${err?.message || err}` });
    } finally {
      setBusy(null);
    }
  };

  const reset = async () => {
    if (!window.confirm('Reset the desk? Open positions and session trades are cleared; the audit ledger (decisions, reports, risk events) is preserved.')) return;
    setBusy('reset');
    try {
      await api.resetDesk();
      notify({ kind: 'ok', text: 'Desk reset: empty book, default configuration.' });
    } catch (err: any) {
      notify({ kind: 'err', text: `Reset failed: ${err?.message || err}` });
    } finally {
      setBusy(null);
    }
  };

  const providerHealthJob = status.jobs?.jobs.find((j) => j.name === 'provider-health');

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label="Desk mode" sub={status.mode.source === 'runtime' ? 'changed at runtime' : 'from environment'}>
          <ModeBadge mode={status.mode.mode} />
        </Stat>
        <Stat
          label="Open positions"
          sub={`${limitsStatus.entriesToday}/${limitsStatus.maxEntriesPerDay} entries today`}
        >
          {status.positions.length} / {limitsStatus.maxSlots} slots
        </Stat>
        <Stat label="Equity (governor view)" sub="starting equity + realized P&L">
          {fmtUsd(risk.equityUsd)}
        </Stat>
        <Stat
          label="Exposure"
          sub={`cap ${fmtUsd(risk.maxExposureUsd)}`}
        >
          {fmtUsd(risk.exposureUsd)}
        </Stat>
      </div>

      {/* P&L — realized and unrealized are separate quantities and are never summed here. */}
      <Panel title="Profit & loss — realized and unrealized, reported separately">
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs">
          <div className="bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2.5">
            <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Realized today (desk trades)</div>
            <div className="mt-1"><Pnl value={status.todayPnl} className="text-base font-bold" /></div>
            <div className="text-[11px] text-slate-500 mt-0.5">Closed/partial exits booked today. The Audit view splits the ledger by origin.</div>
          </div>
          <div className="bg-slate-950/60 border border-cyan-500/20 rounded-lg px-3 py-2.5">
            <div className="text-[10px] uppercase tracking-wider text-cyan-400/80 font-semibold">Realized on open positions · paper</div>
            <div className="mt-1"><Pnl value={pnlSplit.paperRealizedOpen} className="text-base font-bold" /></div>
            <div className="text-[11px] text-slate-500 mt-0.5">From ladder partial exits on simulated positions.</div>
          </div>
          <div className="bg-slate-950/60 border border-amber-500/30 rounded-lg px-3 py-2.5">
            <div className="text-[10px] uppercase tracking-wider text-amber-400/80 font-semibold">Realized on open positions · live-assisted</div>
            <div className="mt-1"><Pnl value={pnlSplit.liveRealizedOpen} className="text-base font-bold" /></div>
            <div className="text-[11px] text-slate-500 mt-0.5">From your confirmed exit fills on real positions only.</div>
          </div>
          <div className="bg-slate-950/60 border border-cyan-500/20 rounded-lg px-3 py-2.5">
            <div className="text-[10px] uppercase tracking-wider text-cyan-400/80 font-semibold">Unrealized · paper</div>
            <div className="mt-1"><Pnl value={pnlSplit.paperUnrealized} className="text-base font-bold" /></div>
            <div className="text-[11px] text-slate-500 mt-0.5">Open simulated positions at last verified prices. Not booked P&L.</div>
          </div>
          <div className="bg-slate-950/60 border border-amber-500/30 rounded-lg px-3 py-2.5">
            <div className="text-[10px] uppercase tracking-wider text-amber-400/80 font-semibold">Unrealized · live-assisted</div>
            <div className="mt-1"><Pnl value={pnlSplit.liveUnrealized} className="text-base font-bold" /></div>
            <div className="text-[11px] text-slate-500 mt-0.5">Open real positions marked to last verified prices. Not booked P&L.</div>
          </div>
          <div className="bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2.5">
            <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Exposure by origin</div>
            <div className="mt-1 text-slate-200 font-mono text-[13px]">
              paper {fmtUsd(pnlSplit.exposurePaper)} · live {fmtUsd(pnlSplit.exposureLive)}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">Remaining quantity × entry price, per origin — shown side by side, never blended.</div>
          </div>
        </div>
      </Panel>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel
          title="Risk governor"
          right={
            entriesAllowed ? (
              <span className="text-[11px] font-semibold text-emerald-400">ENTRIES ALLOWED</span>
            ) : (
              <span className="text-[11px] font-semibold text-red-400">ENTRIES BLOCKED</span>
            )
          }
        >
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
            <dt className="text-slate-500">Daily realized P&L</dt>
            <dd><Pnl value={status.todayPnl} /></dd>
            <dt className="text-slate-500">Effective daily-loss limit</dt>
            <dd className="font-mono text-slate-200">-{fmtUsd(risk.effectiveDailyLossLimitUsd)}</dd>
            <dt className="text-slate-500">Configured halt (DeskConfig)</dt>
            <dd className="font-mono text-slate-200">-{fmtUsd(status.config.dailyLossHaltUsd)} (governor takes the tighter, equity-relative bound)</dd>
            <dt className="text-slate-500">Consecutive losses</dt>
            <dd className="font-mono text-slate-200">{risk.consecutiveLosses} / halt at {status.config.risk.consecutiveLossHalt}</dd>
            <dt className="text-slate-500">Stale positions</dt>
            <dd className="font-mono text-slate-200">{risk.stalePositionCount}</dd>
            <dt className="text-slate-500">Emergency stop</dt>
            <dd className="text-slate-200">
              {risk.emergencyStop.active ? (
                <span className="text-red-300">ENGAGED since {fmtTime(risk.emergencyStop.since)}{risk.emergencyStop.reason ? ` — ${risk.emergencyStop.reason}` : ''}</span>
              ) : (
                'not engaged'
              )}
            </dd>
            <dt className="text-slate-500">Config identity</dt>
            <dd className="font-mono text-slate-200">v{status.config.configVersion} · #{status.config.configHash}</dd>
          </dl>
          {!entriesAllowed && entriesBlockedReasons.length > 0 && (
            <div className="mt-3"><WarnBox>New entries are blocked: {entriesBlockedReasons.join('; ')}.</WarnBox></div>
          )}
          <div className="flex gap-2 mt-3">
            <button
              onClick={runWatch}
              disabled={busy !== null}
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200 hover:text-cyan-300 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <PlayCircle className="w-3.5 h-3.5" /> Run watcher cycle (operator)
            </button>
            <button
              onClick={reset}
              disabled={busy !== null}
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200 hover:text-red-300 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset desk (operator)
            </button>
          </div>
        </Panel>

        <Panel title="System status">
          <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-xs">
            <dt className="text-slate-500">Persistence</dt>
            <dd className="text-slate-200">{status.persistence.detail}</dd>
            <dt className="text-slate-500">Authentication</dt>
            <dd className="text-slate-200">{status.auth.note}</dd>
            <dt className="text-slate-500">Background jobs</dt>
            <dd className="text-slate-200">
              {status.jobs ? (
                <>
                  {status.jobs.enabled ? 'enabled' : 'disabled'} — {status.jobs.reason}
                </>
              ) : (
                'job status unavailable in this response'
              )}
            </dd>
            <dt className="text-slate-500">Provider health job</dt>
            <dd className="text-slate-200">
              {providerHealthJob ? (
                providerHealthJob.lastRun ? (
                  <>last run {providerHealthJob.lastRun.status} at {fmtTime(providerHealthJob.lastRun.startedAt)}
                    {providerHealthJob.lastRun.error ? <span className="text-red-300"> — {providerHealthJob.lastRun.error}</span> : ''}
                  </>
                ) : (
                  'has not run yet'
                )
              ) : (
                'not scheduled'
              )}
            </dd>
            <dt className="text-slate-500">Jobs scheduled</dt>
            <dd className="text-slate-200">
              {status.jobs?.jobs.length
                ? status.jobs.jobs.map((j) => `${j.name}${j.paused ? ' (paused)' : ''}`).join(', ')
                : 'none'}
            </dd>
          </dl>
          {reportError && <div className="mt-3"><ErrorBox error={`Today's report failed to load: ${reportError}`} onRetry={loadReport} /></div>}
          {report && (
            <div className="mt-3 text-xs text-slate-400 border-t border-slate-800 pt-3">
              Today so far: <span className="text-slate-200 font-medium">{report.checkedCount}</span> tokens checked,{' '}
              <span className="text-slate-200 font-medium">{report.boughtCount}</span> buys, kills — limits {report.byStage.limits},
              facts {report.byStage.facts}, pool {report.byStage.pool}, judge {report.byStage.grok}.
              {report.mostCommonKill && <> Most common kill: {report.mostCommonKill.reason} (×{report.mostCommonKill.count}).</>}
            </div>
          )}
        </Panel>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel
          title="Recent decisions"
          right={
            <button onClick={() => goTo('intelligence')} className="text-[11px] text-cyan-400 hover:underline cursor-pointer">
              Open Intelligence →
            </button>
          }
        >
          {status.checkLogs.length === 0 ? (
            <EmptyState>No checks recorded yet this session.</EmptyState>
          ) : (
            <div className="overflow-x-auto -m-4 p-4">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-800">
                    <th className={thCls}>Time</th>
                    <th className={thCls}>Token</th>
                    <th className={thCls}>Verdict</th>
                    <th className={thCls}>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {status.checkLogs.slice(0, 10).map((c, i) => (
                    <tr key={`${c.mint}-${i}`} className="border-b border-slate-800/50">
                      <td className={`${tdCls} whitespace-nowrap font-mono`}>{c.time}</td>
                      <td className={tdCls}>
                        <span className="font-semibold text-slate-100">{c.symbol}</span>{' '}
                        <span className="font-mono text-slate-500">{shortMint(c.mint)}</span>
                        {c.synthetic && <span className="ml-1.5"><SyntheticBadge /></span>}
                      </td>
                      <td className={tdCls}><VerdictBadge verdict={c.verdict} /></td>
                      <td className={`${tdCls} max-w-[260px] truncate`} title={c.reason}>{c.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel title="Active alerts" right={<span className="text-[11px] text-slate-500">{status.alerts.length} recent</span>}>
          {status.alerts.length === 0 ? (
            <EmptyState>No alerts in the current ring.</EmptyState>
          ) : (
            <ul className="space-y-2">
              {status.alerts.slice(0, 8).map((a) => (
                <li key={a.id} className="flex items-start gap-2 text-xs border-b border-slate-800/50 pb-2">
                  <SeverityBadge severity={a.severity} />
                  <div className="flex-1">
                    <div className="text-slate-200">{a.detail}</div>
                    <div className="text-slate-500 font-mono text-[10px]">
                      {a.kind}
                      {a.mint ? ` · ${shortMint(a.mint)}` : ''} · {fmtTime(a.createdAt)}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {status.events.length > 0 && (
            <div className="mt-3 border-t border-slate-800 pt-3">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold mb-1.5">Desk events</div>
              <ul className="space-y-1 text-[11px] text-slate-400">
                {status.events.slice(0, 6).map((e, i) => (
                  <li key={i} className="flex gap-1.5"><OctagonX className="w-3 h-3 mt-0.5 text-slate-600 shrink-0" />{e}</li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
