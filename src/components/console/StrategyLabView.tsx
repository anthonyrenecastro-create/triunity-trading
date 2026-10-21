// Strategy Lab (Phase 8): versioned strategy configuration, config edit,
// and backtest runs with train / optimize / out-of-sample separation.
// Every metric block carries its data class and sample size. Metrics
// describe the replayed dataset only — nothing here is a forecast or a
// claim about future performance.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  api,
  type ComparisonReport,
  type ConfigSnapshotRecord,
  type StoredBacktestDetail,
  type StoredBacktestSummary,
  type StoredComparisonSummary,
  type TradingStatusResponse,
} from '../../lib/api';
import type { BacktestMetrics } from '../../server/backtest/metrics';
import { fmtNum, fmtPct, fmtSignedUsd, fmtTime, fmtUsd } from '../../lib/format';
import {
  DataClassBadge,
  EmptyState,
  ErrorBox,
  Panel,
  WarnBox,
  tdCls,
  thCls,
} from './ui';
import type { Notice } from './DeskConsole';

function MetricsGrid({ metrics }: { metrics: BacktestMetrics }) {
  const rows: Array<[string, string]> = [
    ['Net realized P&L', fmtSignedUsd(metrics.netRealizedPnlUsd)],
    ['Net unrealized P&L (open at end)', fmtSignedUsd(metrics.netUnrealizedPnlUsd)],
    ['Return on capital', fmtPct(metrics.returnOnCapitalPct, 2)],
    ['Closed positions (sample size)', String(metrics.closedPositions)],
    ['Total fills', String(metrics.totalFills)],
    ['Wins / losses', `${metrics.wins} / ${metrics.losses}`],
    ['Win rate', metrics.winRatePct === null ? '— (no closed positions)' : `${metrics.winRatePct.toFixed(1)}%`],
    ['Profit factor', metrics.profitFactor === null ? '—' : metrics.profitFactor.toFixed(2)],
    ['Expectancy / closed position', metrics.expectancyUsd === null ? '—' : fmtSignedUsd(metrics.expectancyUsd)],
    ['Avg win', metrics.avgWinUsd === null ? '—' : fmtSignedUsd(metrics.avgWinUsd)],
    ['Avg loss', metrics.avgLossUsd === null ? '—' : fmtSignedUsd(metrics.avgLossUsd)],
    ['Max drawdown', `${fmtUsd(metrics.maxDrawdownUsd)} (${metrics.maxDrawdownPct.toFixed(2)}%)`],
    ['Sharpe (per-step, not annualized)', metrics.sharpeRatio === null ? `— ${metrics.sharpeNote ?? ''}` : metrics.sharpeRatio.toFixed(3)],
    ['Avg position duration', metrics.avgPositionDurationHours === null ? '—' : `${metrics.avgPositionDurationHours.toFixed(1)}h`],
    ['Fees paid', fmtUsd(metrics.totalFeesUsd)],
    ['Slippage cost', fmtUsd(metrics.totalSlippageCostUsd)],
    ['Transaction-cost impact', metrics.transactionCostImpactPct === null ? '—' : `${metrics.transactionCostImpactPct.toFixed(2)}%`],
  ];
  return (
    <dl className="grid grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-2 text-xs">
      {rows.map(([k, v]) => (
        <div key={k} className="bg-slate-950/60 border border-slate-800 rounded-lg px-2.5 py-2">
          <dt className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">{k}</dt>
          <dd className="font-mono text-slate-100 mt-0.5">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function RunDetail({ run }: { run: StoredBacktestDetail }) {
  const chartData = useMemo(
    () => (run.equityCurve ?? []).map((p) => ({ at: p.at, equity: p.equityUsd })),
    [run.equityCurve],
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold text-slate-100">{run.datasetLabel}</span>
        <DataClassBadge dataClass={run.dataClass} />
        <span className="text-slate-400">
          starting capital {fmtUsd(run.config?.startingCapitalUsd)} · config v{run.tradingConfigVersion ?? '?'} #
          {run.tradingConfigHash ?? '?'}
        </span>
        <span className="text-slate-500">
          sample: {run.metrics.overall.closedPositions} closed positions, {run.metrics.overall.totalFills} fills
        </span>
      </div>

      <div>
        <div className="text-[11px] font-semibold text-slate-300 uppercase tracking-wide mb-1.5">Overall (whole replay window)</div>
        <MetricsGrid metrics={run.metrics.overall} />
      </div>

      {run.metrics.periods.length > 0 && (
        <div>
          <div className="text-[11px] font-semibold text-slate-300 uppercase tracking-wide mb-1.5">
            Period separation — declared boundaries, fills attributed by fill time
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px]">
              <thead>
                <tr className="border-b border-slate-800">
                  <th className={thCls}>Period</th>
                  <th className={thCls}>Window</th>
                  <th className={thCls}>Realized</th>
                  <th className={thCls}>Return</th>
                  <th className={thCls}>Closed (n)</th>
                  <th className={thCls}>Win rate</th>
                  <th className={thCls}>Profit factor</th>
                  <th className={thCls}>Expectancy</th>
                  <th className={thCls}>Max DD</th>
                </tr>
              </thead>
              <tbody>
                {run.metrics.periods.map((p) => (
                  <tr key={p.period} className="border-b border-slate-800/50">
                    <td className={`${tdCls} font-semibold text-slate-100`}>
                      {p.period === 'train' ? 'Train' : p.period === 'optimize' ? 'Optimize' : 'Out-of-sample'}
                    </td>
                    <td className={`${tdCls} whitespace-nowrap`}>{fmtTime(p.from)} → {fmtTime(p.to)}</td>
                    <td className={`${tdCls} font-mono`}>{fmtSignedUsd(p.metrics.netRealizedPnlUsd)}</td>
                    <td className={`${tdCls} font-mono`}>{fmtPct(p.metrics.returnOnCapitalPct, 2)}</td>
                    <td className={`${tdCls} font-mono`}>{p.metrics.closedPositions}</td>
                    <td className={`${tdCls} font-mono`}>{p.metrics.winRatePct === null ? '—' : `${p.metrics.winRatePct.toFixed(1)}%`}</td>
                    <td className={`${tdCls} font-mono`}>{p.metrics.profitFactor === null ? '—' : p.metrics.profitFactor.toFixed(2)}</td>
                    <td className={`${tdCls} font-mono`}>{p.metrics.expectancyUsd === null ? '—' : fmtSignedUsd(p.metrics.expectancyUsd)}</td>
                    <td className={`${tdCls} font-mono`}>{fmtUsd(p.metrics.maxDrawdownUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {chartData.length > 1 && (
        <div>
          <div className="text-[11px] font-semibold text-slate-300 uppercase tracking-wide mb-1.5">Equity curve (replay)</div>
          <div className="h-44 bg-slate-950/60 border border-slate-800 rounded-lg p-2">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="at" tickFormatter={(t: number) => new Date(t).toLocaleDateString()} stroke="#64748b" fontSize={10} />
                <YAxis stroke="#64748b" fontSize={10} width={70} tickFormatter={(v: number) => `$${v.toLocaleString()}`} />
                <Tooltip
                  contentStyle={{ background: '#0f172a', border: '1px solid #334155', fontSize: 11 }}
                  labelFormatter={(t: any) => fmtTime(Number(t))}
                  formatter={(v: any) => [fmtUsd(Number(v)), 'equity']}
                />
                <Line type="monotone" dataKey="equity" stroke="#22d3ee" strokeWidth={1.5} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {run.notes.length > 0 && (
        <ul className="text-[11px] text-slate-400 space-y-1">
          {run.notes.map((n, i) => <li key={i}>• {n}</li>)}
        </ul>
      )}
      <p className="text-[11px] text-slate-500">
        These numbers describe this replay over this dataset ({run.dataClass}) only. A backtest result is not a
        forecast, and a synthetic-fixture result says nothing about live markets at all.
      </p>
    </div>
  );
}

function ComparisonDetail({ report }: { report: ComparisonReport }) {
  const rows: Array<{ label: string; pick: (v: ComparisonReport['variants'][number]) => string }> = [
    { label: 'Entries', pick: (v) => String(v.sample.entries) },
    { label: 'Closed positions (n)', pick: (v) => String(v.metrics.closedPositions) },
    { label: 'Total fills', pick: (v) => String(v.metrics.totalFills) },
    { label: 'Net realized P&L', pick: (v) => fmtSignedUsd(v.metrics.netRealizedPnlUsd) },
    { label: 'Return on capital', pick: (v) => fmtPct(v.metrics.returnOnCapitalPct, 2) },
    { label: 'Win rate', pick: (v) => (v.metrics.winRatePct === null ? '—' : `${v.metrics.winRatePct.toFixed(1)}%`) },
    { label: 'Profit factor', pick: (v) => (v.metrics.profitFactor === null ? '—' : v.metrics.profitFactor.toFixed(2)) },
    { label: 'Expectancy', pick: (v) => (v.metrics.expectancyUsd === null ? '—' : fmtSignedUsd(v.metrics.expectancyUsd)) },
    { label: 'Max drawdown', pick: (v) => `${fmtUsd(v.metrics.maxDrawdownUsd)} (${v.metrics.maxDrawdownPct.toFixed(2)}%)` },
    { label: 'Fees + slippage', pick: (v) => fmtUsd(v.metrics.totalFeesUsd + v.metrics.totalSlippageCostUsd) },
  ];
  const oosOf = (v: ComparisonReport['variants'][number]) => v.periods.find((p) => p.period === 'out_of_sample')?.metrics;
  const hasPeriods = report.variants.some((v) => v.periods.length > 0);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold text-slate-100">{report.dataset.label}</span>
        <DataClassBadge dataClass={report.dataset.dataClass} />
        <span className="text-slate-400">
          {report.dataset.observations} observations · {report.dataset.mints} mints · {report.dataset.snapshots} verification
          snapshots · config v{report.config.tradingConfigVersion} #{report.config.tradingConfigHash} · capital{' '}
          {fmtUsd(report.config.startingCapitalUsd)}
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px]">
          <thead>
            <tr className="border-b border-slate-800">
              <th className={thCls}>Overall</th>
              {report.variants.map((v) => (
                <th key={v.variant} className={thCls}>Variant {v.variant}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className="border-b border-slate-800/50">
                <td className={tdCls}>{row.label}</td>
                {report.variants.map((v) => (
                  <td key={v.variant} className={`${tdCls} font-mono`}>{row.pick(v)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {hasPeriods && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px]">
            <thead>
              <tr className="border-b border-slate-800">
                <th className={thCls}>Out-of-sample only</th>
                {report.variants.map((v) => (
                  <th key={v.variant} className={thCls}>Variant {v.variant}</th>
                ))}
              </tr>
            </thead>
          <tbody>
              {[
                { label: 'Closed (n)', pick: (m: ReturnType<typeof oosOf>) => (m ? String(m.closedPositions) : '—') },
                { label: 'Net realized', pick: (m: ReturnType<typeof oosOf>) => (m ? fmtSignedUsd(m.netRealizedPnlUsd) : '—') },
                { label: 'Expectancy', pick: (m: ReturnType<typeof oosOf>) => (m?.expectancyUsd == null ? '—' : fmtSignedUsd(m.expectancyUsd)) },
                { label: 'Win rate', pick: (m: ReturnType<typeof oosOf>) => (m?.winRatePct == null ? '—' : `${m.winRatePct.toFixed(1)}%`) },
              ].map((row) => (
                <tr key={row.label} className="border-b border-slate-800/50">
                  <td className={tdCls}>{row.label}</td>
                  {report.variants.map((v) => (
                    <td key={v.variant} className={`${tdCls} font-mono`}>{row.pick(oosOf(v))}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {report.decisionDiffs.some((d) => d.differing > 0) && (
        <div>
          <div className="text-[11px] font-semibold text-slate-300 uppercase tracking-wide mb-1.5">Decision-layer divergence</div>
          <ul className="text-[11px] text-slate-400 space-y-1">
            {report.decisionDiffs.filter((d) => d.differing > 0).map((d) => (
              <li key={`${d.a}-${d.b}`}>
                • {d.a} vs {d.b}: {d.differing} of {d.total} snapshot(s) decided differently
                {d.examples[0]
                  ? ` — e.g. ${d.examples[0].mint.slice(0, 12)}…: ${d.a}=${d.examples[0].aAction} [${d.examples[0].aReasonCode}] vs ${d.b}=${d.examples[0].bAction} [${d.examples[0].bReasonCode}]`
                  : ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <div className="text-[11px] font-semibold text-slate-300 uppercase tracking-wide mb-1.5">What the evidence supports</div>
        <ul className="text-[11px] text-slate-300 space-y-1.5">
          {report.narrative.map((line, i) => <li key={i}>• {line}</li>)}
        </ul>
      </div>
    </div>
  );
}

const COMPARE_ROWS: Array<{ label: string; pick: (m: BacktestMetrics) => string }> = [
  { label: 'Data class', pick: () => '' }, // replaced by run-level row below
  { label: 'Net realized P&L', pick: (m) => fmtSignedUsd(m.netRealizedPnlUsd) },
  { label: 'Return on capital', pick: (m) => fmtPct(m.returnOnCapitalPct, 2) },
  { label: 'Closed positions (n)', pick: (m) => String(m.closedPositions) },
  { label: 'Total fills', pick: (m) => String(m.totalFills) },
  { label: 'Win rate', pick: (m) => (m.winRatePct === null ? '—' : `${m.winRatePct.toFixed(1)}%`) },
  { label: 'Profit factor', pick: (m) => (m.profitFactor === null ? '—' : m.profitFactor.toFixed(2)) },
  { label: 'Expectancy', pick: (m) => (m.expectancyUsd === null ? '—' : fmtSignedUsd(m.expectancyUsd)) },
  { label: 'Max drawdown', pick: (m) => `${fmtUsd(m.maxDrawdownUsd)} (${m.maxDrawdownPct.toFixed(2)}%)` },
  { label: 'Fees + slippage', pick: (m) => fmtUsd(m.totalFeesUsd + m.totalSlippageCostUsd) },
];

export function StrategyLabView({
  status,
  notify,
  refreshStatus,
}: {
  status: TradingStatusResponse | null;
  notify: (n: Notice) => void;
  refreshStatus: () => Promise<void>;
}) {
  const [snapshots, setSnapshots] = useState<ConfigSnapshotRecord[]>([]);
  const [snapError, setSnapError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [savingCfg, setSavingCfg] = useState(false);

  const [fixtures, setFixtures] = useState<string[]>([]);
  const [fixture, setFixture] = useState('');
  const [capital, setCapital] = useState('1000');
  const [trainEnd, setTrainEnd] = useState('');
  const [optimizeEnd, setOptimizeEnd] = useState('');
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  const [runs, setRuns] = useState<StoredBacktestSummary[]>([]);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<StoredBacktestDetail | null>(null);
  const [compareA, setCompareA] = useState('');
  const [compareB, setCompareB] = useState('');
  const [compareDetails, setCompareDetails] = useState<Record<string, StoredBacktestDetail>>({});

  const [cmpFixture, setCmpFixture] = useState('mixed-lifecycle');
  const [cmpTrainEnd, setCmpTrainEnd] = useState('');
  const [cmpOptimizeEnd, setCmpOptimizeEnd] = useState('');
  const [cmpRunning, setCmpRunning] = useState(false);
  const [cmpError, setCmpError] = useState<string | null>(null);
  const [comparison, setComparison] = useState<ComparisonReport | null>(null);
  const [pastComparisons, setPastComparisons] = useState<StoredComparisonSummary[]>([]);

  const loadComparisons = useCallback(async () => {
    try {
      const r = await api.getComparisons();
      setPastComparisons(r.comparisons);
    } catch {
      setPastComparisons([]);
    }
  }, []);

  const runComparison = async () => {
    setCmpRunning(true);
    setCmpError(null);
    try {
      const body: Record<string, unknown> = { datasetName: cmpFixture };
      if (cmpTrainEnd) body.trainEnd = new Date(cmpTrainEnd).getTime();
      if (cmpOptimizeEnd) body.optimizeEnd = new Date(cmpOptimizeEnd).getTime();
      const report = await api.runComparison(body);
      setComparison(report);
      notify({ kind: 'ok', text: `A/B/C/D comparison complete over "${report.dataset.label}" (${report.dataset.dataClass}).` });
      await loadComparisons();
      await loadRuns();
    } catch (err: any) {
      setCmpError(err?.message || 'comparison failed');
    } finally {
      setCmpRunning(false);
    }
  };

  const openComparison = async (groupId: string) => {
    try {
      setComparison(await api.getComparison(groupId));
    } catch (err: any) {
      notify({ kind: 'err', text: `Failed to load comparison: ${err?.message || err}` });
    }
  };

  const loadSnapshots = useCallback(async () => {
    try {
      const r = await api.getConfigs(50);
      setSnapshots(r.configs);
      setSnapError(null);
    } catch (err: any) {
      setSnapError(err?.message || 'config snapshots fetch failed');
    }
  }, []);

  const loadRuns = useCallback(async () => {
    try {
      const r = await api.getBacktests();
      setRuns(r.runs);
      setRunsError(null);
    } catch (err: any) {
      setRunsError(err?.message || 'backtest list fetch failed');
    }
  }, []);

  useEffect(() => {
    loadSnapshots();
    loadRuns();
    loadComparisons();
    api.getBacktestFixtures().then((r) => {
      setFixtures(r.fixtures);
      if (r.fixtures.length > 0) setFixture(r.fixtures[0]);
    }).catch(() => setFixtures([]));
  }, [loadSnapshots, loadRuns, loadComparisons]);

  const openRun = async (id: string) => {
    setSelectedId(id);
    try {
      setDetail(await api.getBacktest(id));
    } catch (err: any) {
      notify({ kind: 'err', text: `Failed to load backtest run: ${err?.message || err}` });
    }
  };

  const runBacktest = async () => {
    if (!fixture) {
      setRunError('No fixture dataset available to replay.');
      return;
    }
    setRunning(true);
    setRunError(null);
    try {
      const body: Record<string, unknown> = { datasetName: fixture };
      const cap = Number(capital);
      if (Number.isFinite(cap) && cap > 0) body.startingCapitalUsd = cap;
      if (trainEnd) body.trainEnd = new Date(trainEnd).getTime();
      if (optimizeEnd) body.optimizeEnd = new Date(optimizeEnd).getTime();
      const result = await api.runBacktest(body);
      notify({ kind: 'ok', text: `Backtest replay complete over "${result.datasetLabel}" (${result.dataClass}).` });
      await loadRuns();
      await openRun(result.id);
    } catch (err: any) {
      setRunError(err?.message || 'backtest failed');
    } finally {
      setRunning(false);
    }
  };

  const loadCompare = async (slot: 'A' | 'B', id: string) => {
    if (slot === 'A') setCompareA(id);
    else setCompareB(id);
    if (id && !compareDetails[id]) {
      try {
        const d = await api.getBacktest(id);
        setCompareDetails((prev) => ({ ...prev, [id]: d }));
      } catch (err: any) {
        notify({ kind: 'err', text: `Compare load failed: ${err?.message || err}` });
      }
    }
  };

  if (!status) return <EmptyState>Loading strategy lab…</EmptyState>;
  const cfg = status.config;

  const numField = (label: string, key: string, value: number, step = 'any') => (
    <div key={key}>
      <label className="text-[11px] text-slate-400 block mb-1">{label}</label>
      <input
        type="number"
        step={step}
        value={draft[key] ?? String(value)}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
        className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200 font-mono"
      />
    </div>
  );

  const saveConfig = async () => {
    const num = (key: string, fallback: number) => {
      const v = Number(draft[key]);
      return draft[key] !== undefined && Number.isFinite(v) ? v : fallback;
    };
    const patch = {
      ticketUsd: num('ticketUsd', cfg.ticketUsd),
      maxOpen: num('maxOpen', cfg.maxOpen),
      maxEntriesPerDay: num('maxEntriesPerDay', cfg.maxEntriesPerDay),
      dailyLossHaltUsd: num('dailyLossHaltUsd', cfg.dailyLossHaltUsd),
      cooldownHours: num('cooldownHours', cfg.cooldownHours),
      minConfidence: num('minConfidence', cfg.minConfidence),
      facts: {
        maxRiskScore: num('facts.maxRiskScore', cfg.facts.maxRiskScore),
        minLpLockedPct: num('facts.minLpLockedPct', cfg.facts.minLpLockedPct),
        maxTop10Pct: num('facts.maxTop10Pct', cfg.facts.maxTop10Pct),
        maxDevPct: num('facts.maxDevPct', cfg.facts.maxDevPct),
        maxInsiders: num('facts.maxInsiders', cfg.facts.maxInsiders),
        minLiquidityUsd: num('facts.minLiquidityUsd', cfg.facts.minLiquidityUsd),
        minAgeMin: num('facts.minAgeMin', cfg.facts.minAgeMin),
        maxAgeHours: num('facts.maxAgeHours', cfg.facts.maxAgeHours),
      },
      exit: {
        stopPct: num('exit.stopPct', cfg.exit.stopPct),
        trailPct: num('exit.trailPct', cfg.exit.trailPct),
        timeStopHours: num('exit.timeStopHours', cfg.exit.timeStopHours),
        liqDropPct: num('exit.liqDropPct', cfg.exit.liqDropPct),
      },
    };
    setSavingCfg(true);
    try {
      const updated = await api.updateConfig(patch);
      notify({
        kind: 'ok',
        text: `Config updated — new identity v${updated.configVersion} #${updated.configHash}. The previous version remains in the snapshot history and on every decision it produced.`,
      });
      setDraft({});
      await refreshStatus();
      await loadSnapshots();
    } catch (err: any) {
      notify({ kind: 'err', text: `Config update failed: ${err?.message || err}` });
    } finally {
      setSavingCfg(false);
    }
  };

  const cmpA = compareDetails[compareA];
  const cmpB = compareDetails[compareB];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel
          title="Current strategy configuration"
          right={<span className="font-mono text-[11px] text-cyan-300">v{cfg.configVersion} · #{cfg.configHash}</span>}
        >
          <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
            {numField('Ticket (USD)', 'ticketUsd', cfg.ticketUsd)}
            {numField('Max open positions', 'maxOpen', cfg.maxOpen, '1')}
            {numField('Max entries / day', 'maxEntriesPerDay', cfg.maxEntriesPerDay, '1')}
            {numField('Daily loss halt (USD)', 'dailyLossHaltUsd', cfg.dailyLossHaltUsd)}
            {numField('Re-entry cooldown (h)', 'cooldownHours', cfg.cooldownHours)}
            {numField('Min AI confidence', 'minConfidence', cfg.minConfidence, '0.01')}
            {numField('Max Rugcheck score', 'facts.maxRiskScore', cfg.facts.maxRiskScore)}
            {numField('Min LP locked %', 'facts.minLpLockedPct', cfg.facts.minLpLockedPct)}
            {numField('Max top-10 holders %', 'facts.maxTop10Pct', cfg.facts.maxTop10Pct)}
            {numField('Max dev wallet %', 'facts.maxDevPct', cfg.facts.maxDevPct)}
            {numField('Max insiders', 'facts.maxInsiders', cfg.facts.maxInsiders, '1')}
            {numField('Min liquidity (USD)', 'facts.minLiquidityUsd', cfg.facts.minLiquidityUsd)}
            {numField('Min pool age (min)', 'facts.minAgeMin', cfg.facts.minAgeMin)}
            {numField('Max pool age (h)', 'facts.maxAgeHours', cfg.facts.maxAgeHours)}
            {numField('Stop loss %', 'exit.stopPct', cfg.exit.stopPct)}
            {numField('Trailing stop %', 'exit.trailPct', cfg.exit.trailPct)}
            {numField('Time stop (h)', 'exit.timeStopHours', cfg.exit.timeStopHours)}
            {numField('Liquidity drop exit %', 'exit.liqDropPct', cfg.exit.liqDropPct)}
          </div>
          <div className="text-[11px] text-slate-500 mt-2">
            Exit ladder: {cfg.exit.ladder.map(([pct, frac]) => `+${pct}% → sell ${Math.round(frac * 100)}% of original`).join(' · ')}.
            Fee model {cfg.risk.feePct}% · slippage model {cfg.risk.slippagePct}% · max exposure {cfg.risk.maxExposurePctEquity}% of equity.
            Paper fills flag: config.paper = {String(cfg.paper)} (execution posture is governed by the desk mode, not this legacy flag).
          </div>
          <button
            onClick={saveConfig}
            disabled={savingCfg || Object.keys(draft).length === 0}
            className="mt-3 px-3 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {savingCfg ? 'Saving…' : 'Apply config update (operator)'}
          </button>
          <p className="text-[11px] text-slate-500 mt-2">
            Every update re-issues the config hash and stores a snapshot — decisions stay reproducible against the
            exact parameters that produced them. Thresholds are experimental defaults, not proven optima.
          </p>
        </Panel>

        <Panel title="Config version history">
          {snapError && <ErrorBox error={snapError} onRetry={loadSnapshots} />}
          {!snapError && snapshots.length === 0 && (
            <EmptyState>No config snapshots recorded yet. The first snapshot is written when the desk boots with persistence or the config is updated.</EmptyState>
          )}
          {snapshots.length > 0 && (
            <div className="overflow-x-auto -m-4 p-4">
              <table className="w-full min-w-[480px]">
                <thead>
                  <tr className="border-b border-slate-800">
                    <th className={thCls}>Version</th>
                    <th className={thCls}>Hash</th>
                    <th className={thCls}>Saved</th>
                    <th className={thCls}>Ticket / max open / stop</th>
                    <th className={thCls}></th>
                  </tr>
                </thead>
                <tbody>
                  {snapshots.map((s) => (
                    <tr key={`${s.version}-${s.hash}`} className="border-b border-slate-800/50">
                      <td className={`${tdCls} font-mono`}>v{s.version}</td>
                      <td className={`${tdCls} font-mono`}>#{s.hash}</td>
                      <td className={`${tdCls} whitespace-nowrap`}>{fmtTime(s.savedAt)}</td>
                      <td className={`${tdCls} font-mono`}>
                        {fmtUsd(s.body.ticketUsd, 0)} / {s.body.maxOpen} / {s.body.exit.stopPct}%
                      </td>
                      <td className={tdCls}>
                        {s.hash === cfg.configHash ? (
                          <span className="text-emerald-400 font-semibold text-[11px]">CURRENT</span>
                        ) : (
                          <span className="text-slate-500 text-[11px]">superseded</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>

      <Panel title="Run a backtest replay">
        <div className="flex flex-wrap items-end gap-2 text-xs">
          <div>
            <label className="text-[11px] text-slate-400 block mb-1">Fixture dataset</label>
            <select
              value={fixture}
              onChange={(e) => setFixture(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200 cursor-pointer"
            >
              {fixtures.length === 0 && <option value="">no fixtures on disk</option>}
              {fixtures.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </div>
          <div>
            <label className="text-[11px] text-slate-400 block mb-1">Starting capital (USD)</label>
            <input
              value={capital}
              onChange={(e) => setCapital(e.target.value)}
              inputMode="decimal"
              className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200 font-mono w-28"
            />
          </div>
          <div>
            <label className="text-[11px] text-slate-400 block mb-1">Train ends (optional)</label>
            <input
              type="datetime-local"
              value={trainEnd}
              onChange={(e) => setTrainEnd(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200"
            />
          </div>
          <div>
            <label className="text-[11px] text-slate-400 block mb-1">Optimize ends (optional)</label>
            <input
              type="datetime-local"
              value={optimizeEnd}
              onChange={(e) => setOptimizeEnd(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200"
            />
          </div>
          <button
            onClick={runBacktest}
            disabled={running || !fixture}
            className="px-3 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {running ? 'Replaying…' : 'Run replay'}
          </button>
        </div>
        <p className="text-[11px] text-slate-500 mt-2">
          Fixture datasets on this server are labeled synthetic fixtures — invented data used to exercise the
          engine. The replay is chronological with no look-ahead: policies see only observations at or before each
          decision time, and exits fill only on recorded observations.
        </p>
        {runError && <div className="mt-2"><ErrorBox error={runError} /></div>}
      </Panel>

      <Panel title="Backtest runs">
        {runsError && <ErrorBox error={runsError} onRetry={loadRuns} />}
        {!runsError && runs.length === 0 && <EmptyState>No backtest runs stored yet.</EmptyState>}
        {runs.length > 0 && (
          <div className="overflow-x-auto -m-4 p-4">
            <table className="w-full min-w-[760px]">
              <thead>
                <tr className="border-b border-slate-800">
                  <th className={thCls}>Dataset</th>
                  <th className={thCls}>Data class</th>
                  <th className={thCls}>Config</th>
                  <th className={thCls}>Closed (n)</th>
                  <th className={thCls}>Fills</th>
                  <th className={thCls}>Net realized</th>
                  <th className={thCls}>Return</th>
                  <th className={thCls}></th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id} className={`border-b border-slate-800/50 ${selectedId === r.id ? 'bg-cyan-950/20' : ''}`}>
                    <td className={`${tdCls} font-medium text-slate-100`}>{r.datasetLabel}</td>
                    <td className={tdCls}><DataClassBadge dataClass={r.dataClass} /></td>
                    <td className={`${tdCls} font-mono text-[11px]`}>v{r.tradingConfigVersion ?? '?'} · #{r.tradingConfigHash ?? '?'}</td>
                    <td className={`${tdCls} font-mono`}>{r.metrics.overall.closedPositions}</td>
                    <td className={`${tdCls} font-mono`}>{r.metrics.overall.totalFills}</td>
                    <td className={`${tdCls} font-mono`}>{fmtSignedUsd(r.metrics.overall.netRealizedPnlUsd)}</td>
                    <td className={`${tdCls} font-mono`}>{fmtPct(r.metrics.overall.returnOnCapitalPct, 2)}</td>
                    <td className={tdCls}>
                      <button
                        onClick={() => openRun(r.id)}
                        className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-[11px] text-slate-200 hover:text-cyan-300 cursor-pointer"
                      >
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {detail && (
          <div className="mt-4 border-t border-slate-800 pt-4">
            <RunDetail run={detail} />
          </div>
        )}
      </Panel>

      <Panel title="Strategy comparison — A/B/C/D decision-layer ablation (Phase 11)">
        <div className="space-y-4">
          <p className="text-[11px] text-slate-500">
            Same dataset, capital, fees, slippage, exits and entry guards — only the decision layer differs. A:
            verification PASS only, no AI stage. B: + fixture intelligence as-is. C: + Euler Governor evidence cap. D:
            full as-built pipeline (real stages, final gate) with the same recorded fixture intelligence. The
            intelligence used here is a deterministic fixture judge derived from the dataset's own recorded evidence —
            never a live model — so every run is reproducible. This describes a replay over recorded data; it is not a
            forecast.
          </p>
          <div className="flex flex-wrap items-end gap-2 text-xs">
            <div>
              <label className="text-[11px] text-slate-400 block mb-1">Fixture dataset</label>
              <select
                value={cmpFixture}
                onChange={(e) => setCmpFixture(e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200 cursor-pointer"
              >
                {fixtures.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[11px] text-slate-400 block mb-1">Train ends (optional)</label>
              <input
                type="datetime-local"
                value={cmpTrainEnd}
                onChange={(e) => setCmpTrainEnd(e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400 block mb-1">Optimize ends (optional)</label>
              <input
                type="datetime-local"
                value={cmpOptimizeEnd}
                onChange={(e) => setCmpOptimizeEnd(e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200"
              />
            </div>
            <button
              onClick={runComparison}
              disabled={cmpRunning}
              className="px-3 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {cmpRunning ? 'Comparing…' : 'Run A/B/C/D comparison'}
            </button>
          </div>
          <p className="text-[11px] text-slate-500">
            Period attribution (train / optimize / out-of-sample) is per variant when both boundaries are set.
            Deterministic rejections are identical for every variant by construction — a divergence there is a bug,
            and the fixtures prove it.
          </p>
          {cmpError && <ErrorBox error={cmpError} />}
          {comparison ? (
            <ComparisonDetail report={comparison} />
          ) : (
            <EmptyState>No comparison yet. Run one over a fixture dataset to see what each decision layer adds — and what it does not.</EmptyState>
          )}
          {pastComparisons.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold text-slate-300 uppercase tracking-wide mb-1.5">Past comparisons</div>
              <ul className="text-[11px] text-slate-400 space-y-1">
                {pastComparisons.map((c) => (
                  <li key={c.id} className="flex items-center gap-2">
                    <button onClick={() => openComparison(c.id)} className="text-cyan-300 hover:text-cyan-200 underline underline-offset-2">
                      {c.datasetLabel}
                    </button>
                    <DataClassBadge dataClass={c.dataClass} />
                    <span>{fmtTime(c.createdAt)} · config v{c.config.tradingConfigVersion} #{c.config.tradingConfigHash}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Panel>

      {runs.length > 1 && (
        <Panel title="Compare two runs (overall metrics)">
          <div className="flex flex-wrap gap-2 mb-3 text-xs">
            <select
              value={compareA}
              onChange={(e) => loadCompare('A', e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200 cursor-pointer"
            >
              <option value="">Run A…</option>
              {runs.map((r) => <option key={r.id} value={r.id}>{r.datasetLabel} · #{r.id.slice(0, 8)}</option>)}
            </select>
            <select
              value={compareB}
              onChange={(e) => loadCompare('B', e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200 cursor-pointer"
            >
              <option value="">Run B…</option>
              {runs.map((r) => <option key={r.id} value={r.id}>{r.datasetLabel} · #{r.id.slice(0, 8)}</option>)}
            </select>
          </div>
          {cmpA && cmpB ? (
            <div className="overflow-x-auto -m-4 p-4">
              <table className="w-full min-w-[560px]">
                <thead>
                  <tr className="border-b border-slate-800">
                    <th className={thCls}>Metric</th>
                    <th className={thCls}>{cmpA.datasetLabel}</th>
                    <th className={thCls}>{cmpB.datasetLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-slate-800/50">
                    <td className={tdCls}>Data class</td>
                    <td className={tdCls}><DataClassBadge dataClass={cmpA.dataClass} /></td>
                    <td className={tdCls}><DataClassBadge dataClass={cmpB.dataClass} /></td>
                  </tr>
                  {COMPARE_ROWS.slice(1).map((row) => (
                    <tr key={row.label} className="border-b border-slate-800/50">
                      <td className={tdCls}>{row.label}</td>
                      <td className={`${tdCls} font-mono`}>{row.pick(cmpA.metrics.overall)}</td>
                      <td className={`${tdCls} font-mono`}>{row.pick(cmpB.metrics.overall)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState>Select two runs to compare their overall metrics side by side.</EmptyState>
          )}
          <WarnBox>
            Comparing runs over different datasets or different data classes compares the datasets as much as the
            strategy. Only same-dataset, same-window comparisons isolate the configuration change.
          </WarnBox>
        </Panel>
      )}
    </div>
  );
}
