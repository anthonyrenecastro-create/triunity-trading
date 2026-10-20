// Audit & Reports (Phase 8): the recorded trail — pipeline decisions,
// orders, fills, risk events, job runs, and persisted daily reports. Every
// section reads from the ledger endpoints (PostgreSQL when configured,
// process-local stores in ephemeral mode, labeled as such) — never from the
// live in-memory book. Simulated and real fills are separated by order kind
// everywhere they appear.

import React, { useCallback, useEffect, useState } from 'react';
import { Pause, Play, PlayCircle } from 'lucide-react';
import {
  ApiError,
  api,
  type DailyReportRecord,
  type DecisionSummaryRecord,
  type FillRecord,
  type JobRunRecord,
  type OrderRecord,
  type RiskEventRecord,
  type TradingStatusResponse,
} from '../../lib/api';
import type { EveningReport } from '../../types/triunity';
import { fmtNum, fmtPrice, fmtSignedUsd, fmtTime, fmtUsd, shortMint } from '../../lib/format';
import {
  Chip,
  DataClassBadge,
  EmptyState,
  ErrorBox,
  OrderKindBadge,
  Panel,
  Pnl,
  SyntheticBadge,
  VerdictBadge,
  WarnBox,
  tdCls,
  thCls,
} from './ui';
import type { Notice } from './DeskConsole';

type Section = 'decisions' | 'orders' | 'fills' | 'risk' | 'jobs' | 'reports';

const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: 'decisions', label: 'Decision history' },
  { id: 'orders', label: 'Orders' },
  { id: 'fills', label: 'Fills' },
  { id: 'risk', label: 'Risk events' },
  { id: 'jobs', label: 'Job runs' },
  { id: 'reports', label: 'Daily reports' },
];

function JobStatusChip({ status }: { status: string }) {
  if (status === 'succeeded') return <Chip className="bg-emerald-950/80 border-emerald-500/40 text-emerald-300">succeeded</Chip>;
  if (status === 'failed') return <Chip className="bg-red-950/80 border-red-500/50 text-red-300">failed</Chip>;
  if (status === 'running') return <Chip className="bg-sky-950/80 border-sky-500/40 text-sky-300">running</Chip>;
  return <Chip className="bg-slate-900 border-slate-700 text-slate-300">{status}</Chip>;
}

export function AuditView({
  status,
  notify,
}: {
  status: TradingStatusResponse | null;
  notify: (n: Notice) => void;
}) {
  const [section, setSection] = useState<Section>('decisions');
  const [mintInput, setMintInput] = useState('');
  const [mint, setMint] = useState('');

  const [decisions, setDecisions] = useState<DecisionSummaryRecord[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [fills, setFills] = useState<FillRecord[]>([]);
  const [riskEvents, setRiskEvents] = useState<RiskEventRecord[]>([]);
  const [jobRuns, setJobRuns] = useState<JobRunRecord[]>([]);
  const [jobRunsError, setJobRunsError] = useState<string | null>(null);
  const [reports, setReports] = useState<DailyReportRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [jobBusy, setJobBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const m = mint || undefined;
      if (section === 'decisions') setDecisions((await api.getDecisions(m, 100)).decisions);
      else if (section === 'orders') setOrders((await api.getOrders(m, 100)).orders);
      else if (section === 'fills') setFills((await api.getFills(m, 100)).fills);
      else if (section === 'risk') setRiskEvents((await api.getRiskEvents(m, 100)).riskEvents);
      else if (section === 'reports') setReports((await api.getReports(30)).reports);
      else if (section === 'jobs') {
        try {
          setJobRuns((await api.getJobRuns(undefined, 100)).runs);
          setJobRunsError(null);
        } catch (err: any) {
          setJobRuns([]);
          setJobRunsError(
            err instanceof ApiError && err.status === 403
              ? 'Job run history requires the operator token (403). Job status below still comes from the desk status feed.'
              : err?.message || 'job runs fetch failed',
          );
        }
      }
    } catch (err: any) {
      setError(err?.message || 'audit fetch failed');
    } finally {
      setLoading(false);
    }
  }, [section, mint]);

  useEffect(() => {
    load();
  }, [load]);

  const jobAction = async (name: string, action: 'run' | 'pause' | 'resume') => {
    setJobBusy(`${name}:${action}`);
    try {
      if (action === 'run') await api.runJob(name);
      else if (action === 'pause') await api.pauseJob(name);
      else await api.resumeJob(name);
      notify({ kind: 'ok', text: `Job ${name}: ${action} accepted.` });
      if (section === 'jobs') load();
    } catch (err: any) {
      notify({ kind: 'err', text: `Job ${name} ${action} failed: ${err?.message || err}` });
    } finally {
      setJobBusy(null);
    }
  };

  const persistence = status?.persistence;

  return (
    <div className="space-y-4">
      {persistence && !persistence.persistent && (
        <WarnBox>
          Persistence is <strong>ephemeral</strong>: {persistence.detail} The records below are the process-local
          stores — accurate for this session, gone on restart. Configure DATABASE_URL for the durable ledger.
        </WarnBox>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              onClick={() => setSection(s.id)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
                section === s.id
                  ? 'bg-slate-100 text-slate-950 font-bold border-slate-100'
                  : 'bg-slate-900/80 text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
        <input
          value={mintInput}
          onChange={(e) => setMintInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && setMint(mintInput.trim())}
          placeholder="Filter by exact mint (Enter)"
          className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200 w-72 placeholder:text-slate-600 font-mono"
        />
        {mint && (
          <button onClick={() => { setMint(''); setMintInput(''); }} className="text-[11px] text-cyan-400 hover:underline cursor-pointer">
            clear filter: {shortMint(mint)}
          </button>
        )}
        <button onClick={load} className="text-[11px] text-slate-400 hover:text-cyan-300 cursor-pointer ml-auto">
          Refresh section
        </button>
      </div>

      {error && <ErrorBox error={error} onRetry={load} />}

      {section === 'decisions' && (
        <Panel title="Decision history — recorded pipeline recommendations">
          {loading ? <EmptyState>Loading…</EmptyState> : decisions.length === 0 ? (
            <EmptyState>No decisions recorded{mint ? ' for this mint' : ''}.</EmptyState>
          ) : (
            <div className="overflow-x-auto -m-4 p-4">
              <table className="w-full min-w-[820px]">
                <thead>
                  <tr className="border-b border-slate-800">
                    <th className={thCls}>Run at</th>
                    <th className={thCls}>Mint</th>
                    <th className={thCls}>Data class</th>
                    <th className={thCls}>Provider</th>
                    <th className={thCls}>Action</th>
                    <th className={thCls}>Confidence (eff. / raw)</th>
                    <th className={thCls}>Reason</th>
                    <th className={thCls}>Config</th>
                  </tr>
                </thead>
                <tbody>
                  {decisions.map((d) => (
                    <tr key={d.id} className="border-b border-slate-800/50">
                      <td className={`${tdCls} whitespace-nowrap`}>{fmtTime(d.runAt)}</td>
                      <td className={`${tdCls} font-mono`} title={d.mint}>{shortMint(d.mint)}</td>
                      <td className={tdCls}>{d.synthetic ? <SyntheticBadge /> : <DataClassBadge dataClass="historical" />}</td>
                      <td className={tdCls}>{d.provider ?? <span className="text-slate-500">not invoked</span>}</td>
                      <td className={tdCls}><VerdictBadge verdict={d.recommendation.action} /></td>
                      <td className={`${tdCls} font-mono`}>
                        {fmtNum(d.recommendation.confidence, 3)} / {d.recommendation.providerConfidence === null ? '—' : fmtNum(d.recommendation.providerConfidence, 3)}
                      </td>
                      <td className={`${tdCls} max-w-[300px]`}>
                        <span className="font-mono text-[10px] text-slate-500">{d.recommendation.reasonCode}</span>
                        <div className="truncate" title={d.recommendation.reason}>{d.recommendation.reason}</div>
                      </td>
                      <td className={`${tdCls} font-mono text-[11px]`}>v{d.configVersion} · #{d.configHash}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-[11px] text-slate-500 mt-2">Full stage-by-stage detail for any decision: Intelligence view → Recorded decisions → Inspect.</p>
        </Panel>
      )}

      {section === 'orders' && (
        <Panel title="Orders — simulated and real, separated by kind">
          {loading ? <EmptyState>Loading…</EmptyState> : orders.length === 0 ? (
            <EmptyState>No orders recorded{mint ? ' for this mint' : ''}.</EmptyState>
          ) : (
            <div className="overflow-x-auto -m-4 p-4">
              <table className="w-full min-w-[860px]">
                <thead>
                  <tr className="border-b border-slate-800">
                    <th className={thCls}>Seq</th>
                    <th className={thCls}>Created</th>
                    <th className={thCls}>Token</th>
                    <th className={thCls}>Class</th>
                    <th className={thCls}>Side / kind</th>
                    <th className={thCls}>Status</th>
                    <th className={thCls}>Requested</th>
                    <th className={thCls}>Reason</th>
                    <th className={thCls}>Config</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((o) => (
                    <tr key={o.id} className="border-b border-slate-800/50">
                      <td className={`${tdCls} font-mono`}>{o.seq}</td>
                      <td className={`${tdCls} whitespace-nowrap`}>{fmtTime(o.createdAt)}</td>
                      <td className={tdCls}>
                        <span className="font-medium text-slate-100">{o.symbol || '—'}</span>{' '}
                        <span className="font-mono text-[10px] text-slate-500">{shortMint(o.mint)}</span>
                      </td>
                      <td className={tdCls}><OrderKindBadge kind={o.kind} /></td>
                      <td className={`${tdCls} font-mono`}>{o.side} · {o.kind}</td>
                      <td className={tdCls}>{o.status}</td>
                      <td className={`${tdCls} font-mono`}>
                        {o.requestedUsd !== null ? fmtUsd(o.requestedUsd) : o.requestedQty !== null ? `${fmtNum(o.requestedQty, 4)} tokens` : '—'}
                      </td>
                      <td className={`${tdCls} max-w-[240px] truncate`} title={o.reason || ''}>{o.reason || '—'}</td>
                      <td className={`${tdCls} font-mono text-[11px]`}>{o.configVersion ? `v${o.configVersion} · #${o.configHash}` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {section === 'fills' && (
        <Panel title="Fills — executed prices and realized P&L, from the ledger only">
          {loading ? <EmptyState>Loading…</EmptyState> : fills.length === 0 ? (
            <EmptyState>No fills recorded{mint ? ' for this mint' : ''}.</EmptyState>
          ) : (
            <div className="overflow-x-auto -m-4 p-4">
              <table className="w-full min-w-[980px]">
                <thead>
                  <tr className="border-b border-slate-800">
                    <th className={thCls}>Seq</th>
                    <th className={thCls}>Created</th>
                    <th className={thCls}>Token</th>
                    <th className={thCls}>Class</th>
                    <th className={thCls}>Qty</th>
                    <th className={thCls}>Price → fill</th>
                    <th className={thCls}>Gross / fee / net</th>
                    <th className={thCls}>Realized</th>
                    <th className={thCls}>Fraction</th>
                    <th className={thCls}>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {fills.map((f) => (
                    <tr key={f.id} className="border-b border-slate-800/50">
                      <td className={`${tdCls} font-mono`}>{f.seq}</td>
                      <td className={`${tdCls} whitespace-nowrap`}>{fmtTime(f.createdAt)}</td>
                      <td className={tdCls}>
                        <span className="font-medium text-slate-100">{f.symbol || '—'}</span>{' '}
                        <span className="font-mono text-[10px] text-slate-500">{shortMint(f.mint)}</span>
                      </td>
                      <td className={tdCls}><OrderKindBadge kind={f.orderKind} /></td>
                      <td className={`${tdCls} font-mono`}>{fmtNum(f.qty, 4)}</td>
                      <td className={`${tdCls} font-mono`}>{fmtPrice(f.price)} → {fmtPrice(f.fillPrice)}</td>
                      <td className={`${tdCls} font-mono`}>{fmtUsd(f.grossUsd)} / {fmtUsd(f.feeUsd)} / {fmtUsd(f.netUsd)}</td>
                      <td className={tdCls}><Pnl value={f.realizedPnlUsd} /></td>
                      <td className={`${tdCls} font-mono`}>
                        {(f.fractionOfOriginal * 100).toFixed(0)}%{f.isClose ? ' · CLOSE' : ''}
                        {f.slippageExceeded && <span className="text-amber-300"> · slippage cap exceeded</span>}
                      </td>
                      <td className={tdCls}>{f.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {section === 'risk' && (
        <Panel title="Risk events — guards, stops, alerts, auth failures, mode transitions">
          {loading ? <EmptyState>Loading…</EmptyState> : riskEvents.length === 0 ? (
            <EmptyState>No risk events recorded{mint ? ' for this mint' : ''}.</EmptyState>
          ) : (
            <div className="overflow-x-auto -m-4 p-4">
              <table className="w-full min-w-[720px]">
                <thead>
                  <tr className="border-b border-slate-800">
                    <th className={thCls}>Occurred</th>
                    <th className={thCls}>Kind</th>
                    <th className={thCls}>Mint</th>
                    <th className={thCls}>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {riskEvents.map((e) => (
                    <tr key={e.id} className="border-b border-slate-800/50">
                      <td className={`${tdCls} whitespace-nowrap`}>{fmtTime(e.occurredAt)}</td>
                      <td className={`${tdCls} font-mono text-[11px]`}>{e.kind}</td>
                      <td className={`${tdCls} font-mono`} title={e.mint || ''}>{e.mint ? shortMint(e.mint) : '—'}</td>
                      <td className={tdCls}>{e.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {section === 'jobs' && (
        <div className="space-y-4">
          <Panel title="Scheduled jobs">
            {!status?.jobs ? (
              <EmptyState>Job status is unavailable (desk status has not loaded, or the status feed failed).</EmptyState>
            ) : (
              <>
                <p className="text-xs text-slate-400 mb-3">
                  Scheduler: {status.jobs.enabled ? <span className="text-emerald-400 font-medium">enabled</span> : <span className="text-amber-300 font-medium">disabled</span>} — {status.jobs.reason}
                </p>
                <div className="overflow-x-auto -m-4 p-4 pt-0">
                  <table className="w-full min-w-[680px]">
                    <thead>
                      <tr className="border-b border-slate-800">
                        <th className={thCls}>Job</th>
                        <th className={thCls}>Interval</th>
                        <th className={thCls}>State</th>
                        <th className={thCls}>Last run</th>
                        <th className={thCls}>Next due</th>
                        <th className={thCls}>Controls (operator)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {status.jobs.jobs.map((j) => (
                        <tr key={j.name} className="border-b border-slate-800/50">
                          <td className={`${tdCls} font-medium text-slate-100`}>{j.name}</td>
                          <td className={`${tdCls} font-mono`}>{Math.round(j.intervalMs / 1000)}s</td>
                          <td className={tdCls}>{j.paused ? 'paused' : j.running ? 'running' : 'idle'}</td>
                          <td className={tdCls}>
                            {j.lastRun ? (
                              <span className="flex items-center gap-1.5">
                                <JobStatusChip status={j.lastRun.status} /> {fmtTime(j.lastRun.startedAt)}
                              </span>
                            ) : 'never'}
                          </td>
                          <td className={`${tdCls} whitespace-nowrap`}>{j.nextDueAt ? fmtTime(j.nextDueAt) : '—'}</td>
                          <td className={tdCls}>
                            <div className="flex gap-1">
                              <button
                                onClick={() => jobAction(j.name, 'run')}
                                disabled={jobBusy !== null}
                                className="px-1.5 py-1 rounded bg-slate-950 border border-slate-700 text-[10px] text-slate-200 hover:text-cyan-300 cursor-pointer disabled:opacity-50 flex items-center gap-0.5"
                              >
                                <PlayCircle className="w-3 h-3" /> Run
                              </button>
                              {j.paused ? (
                                <button
                                  onClick={() => jobAction(j.name, 'resume')}
                                  disabled={jobBusy !== null}
                                  className="px-1.5 py-1 rounded bg-slate-950 border border-slate-700 text-[10px] text-slate-200 hover:text-emerald-300 cursor-pointer disabled:opacity-50 flex items-center gap-0.5"
                                >
                                  <Play className="w-3 h-3" /> Resume
                                </button>
                              ) : (
                                <button
                                  onClick={() => jobAction(j.name, 'pause')}
                                  disabled={jobBusy !== null}
                                  className="px-1.5 py-1 rounded bg-slate-950 border border-slate-700 text-[10px] text-slate-200 hover:text-amber-300 cursor-pointer disabled:opacity-50 flex items-center gap-0.5"
                                >
                                  <Pause className="w-3 h-3" /> Pause
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </Panel>
          <Panel title="Job run history">
            {jobRunsError && <ErrorBox error={jobRunsError} />}
            {!jobRunsError && loading ? <EmptyState>Loading…</EmptyState> : !jobRunsError && jobRuns.length === 0 ? (
              <EmptyState>No job runs recorded yet.</EmptyState>
            ) : jobRuns.length > 0 ? (
              <div className="overflow-x-auto -m-4 p-4">
                <table className="w-full min-w-[760px]">
                  <thead>
                    <tr className="border-b border-slate-800">
                      <th className={thCls}>Started</th>
                      <th className={thCls}>Job</th>
                      <th className={thCls}>Trigger</th>
                      <th className={thCls}>Status</th>
                      <th className={thCls}>Attempts</th>
                      <th className={thCls}>Error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {jobRuns.map((r) => (
                      <tr key={r.id} className="border-b border-slate-800/50">
                        <td className={`${tdCls} whitespace-nowrap`}>{fmtTime(r.startedAt)}</td>
                        <td className={`${tdCls} font-medium text-slate-100`}>{r.jobName}</td>
                        <td className={tdCls}>{r.trigger}</td>
                        <td className={tdCls}><JobStatusChip status={r.status} /></td>
                        <td className={`${tdCls} font-mono`}>{r.attempts}</td>
                        <td className={`${tdCls} text-red-300`}>{r.error || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </Panel>
        </div>
      )}

      {section === 'reports' && (
        <Panel title="Daily reports — persisted at generation time">
          {loading ? <EmptyState>Loading…</EmptyState> : reports.length === 0 ? (
            <EmptyState>
              No persisted daily reports yet. A report is stored when the evening report is generated (GET
              /api/trading/report or the daily-report job) — in ephemeral mode it is kept for this session only.
            </EmptyState>
          ) : (
            <div className="space-y-3">
              {reports.map((r) => {
                const rep = r.report as EveningReport;
                return (
                  <div key={r.day} className="bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span className="font-semibold text-slate-100">{r.day}</span>
                      <span className="text-slate-500">generated {fmtTime(r.generatedAt)}</span>
                      <span>config paper flag: {rep.paper ? 'on' : 'off'}</span>
                      <span>checked {rep.checkedCount}</span>
                      <span>buys {rep.boughtCount}</span>
                      <span>open at report {rep.openCount}</span>
                      <span className="flex items-center gap-1">realized <Pnl value={rep.realizedPnlToday} /></span>
                      <span>exits {rep.greenExits.wins}/{rep.greenExits.total} green ({rep.greenExits.winRate}%)</span>
                      {rep.mostCommonKill && <span>top kill: {rep.mostCommonKill.reason} ×{rep.mostCommonKill.count}</span>}
                    </div>
                    <div className="text-slate-500 mt-1 font-mono text-[10px]">
                      realized for the day was {fmtSignedUsd(rep.realizedPnlToday)} — a report of that day's recorded
                      activity, not a performance claim.
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}
