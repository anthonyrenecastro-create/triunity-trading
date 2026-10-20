// Intelligence (Phase 8): the full verification + pipeline record for a
// token — all 14 checks with standardized statuses, provider provenance,
// Parabolic Bridge outputs, Euler Governor decision, the AI stage's
// structured output, and the final risk-gate recommendation with its exact
// reason. Renders both fresh check results and recorded decision details
// from the audit ledger, labeled by data class.

import React, { useCallback, useEffect, useState } from 'react';
import { BrainCircuit, SearchCheck } from 'lucide-react';
import { api, type DecisionDetailRecord, type DecisionSummaryRecord } from '../../lib/api';
import type { TokenAuditResult } from '../../types/triunity';
import type { VerificationReport } from '../../server/verification/types';
import type { PipelineRun, TradeRecommendation } from '../../server/pipeline/types';
import type { IntelligenceOutput } from '../../server/pipeline/providers';
import type { GovernorOutput } from '../../server/pipeline/eulerGovernor';
import type { BridgeOutput } from '../../server/pipeline/parabolicBridge';
import { fmtNum, fmtPct, fmtPrice, fmtTime, fmtUsd, shortMint } from '../../lib/format';
import {
  CheckStatusChip,
  Chip,
  DataClassBadge,
  EmptyState,
  ErrorBox,
  LiveDataBadge,
  Panel,
  SyntheticBadge,
  VerdictBadge,
  WarnBox,
  tdCls,
  thCls,
} from './ui';
import type { Notice } from './DeskConsole';

interface ReportModel {
  verification: VerificationReport | null;
  stages: PipelineRun['stages'];
  intelligence: IntelligenceOutput | null;
  recommendation: TradeRecommendation | null;
}

function stageOutputs<T>(stages: PipelineRun['stages'], name: string): T | null {
  const s = stages.find((x) => x.stage === name);
  return s ? (s.outputs as unknown as T) : null;
}

function stageNotes(stages: PipelineRun['stages'], name: string): string[] {
  return stages.find((x) => x.stage === name)?.notes ?? [];
}

export function ReportDetail({ model, fallbackSteps }: { model: ReportModel; fallbackSteps?: TokenAuditResult['steps'] }) {
  const { verification, stages, intelligence, recommendation } = model;
  const governor = stageOutputs<GovernorOutput>(stages, 'euler-governor');
  const bridge = stageOutputs<BridgeOutput>(stages, 'parabolic-bridge');
  const intelSkipped = stages.find((s) => s.stage === 'intelligence')?.status === 'skipped';

  return (
    <div className="space-y-4">
      {/* Verification */}
      <Panel
        title="Deterministic verification — checks 1–14"
        right={verification ? <VerdictBadge verdict={verification.verdict} /> : undefined}
      >
        {verification ? (
          <>
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-slate-400 mb-3">
              <span>
                Providers:{' '}
                {verification.providers.map((p) => (
                  <span key={p.name} className="mr-2">
                    <span className={p.ok ? 'text-emerald-400' : 'text-red-400'}>{p.ok ? '●' : '●'}</span>{' '}
                    <span className="text-slate-200">{p.name}</span>
                    <span className="text-slate-500"> ({p.provenance})</span>
                    {p.error && <span className="text-red-300"> — error: {p.error}</span>}
                  </span>
                ))}
              </span>
              {verification.blocking && (
                <span className="text-amber-300">
                  Blocking check #{verification.blocking.checkId}: {verification.blocking.reasonCode}
                </span>
              )}
            </div>
            <div className="overflow-x-auto -m-4 p-4 pt-0">
              <table className="w-full min-w-[820px]">
                <thead>
                  <tr className="border-b border-slate-800">
                    <th className={thCls}>#</th>
                    <th className={thCls}>Check</th>
                    <th className={thCls}>Stage</th>
                    <th className={thCls}>Status</th>
                    <th className={thCls}>Threshold</th>
                    <th className={thCls}>Reason / evidence</th>
                  </tr>
                </thead>
                <tbody>
                  {verification.checks.map((c) => (
                    <tr key={c.id} className="border-b border-slate-800/50">
                      <td className={`${tdCls} font-mono`}>{c.id}</td>
                      <td className={tdCls}>
                        <span className="text-slate-100 font-medium">{c.name}</span>
                        {c.mandatory ? '' : <span className="text-slate-500"> (non-blocking)</span>}
                      </td>
                      <td className={tdCls}>{c.stage}</td>
                      <td className={tdCls}><CheckStatusChip status={c.status} /></td>
                      <td className={`${tdCls} font-mono text-[11px]`}>{c.threshold}</td>
                      <td className={tdCls}>
                        <div className="font-mono text-[10px] text-slate-500">{c.reasonCode}</div>
                        <div>{c.reason}</div>
                        {c.evidence && Object.keys(c.evidence).length > 0 && (
                          <details className="mt-1">
                            <summary className="text-cyan-400 cursor-pointer text-[11px]">evidence</summary>
                            <pre className="mt-1 text-[10px] bg-slate-950/70 border border-slate-800 rounded p-2 overflow-x-auto text-slate-400">
                              {JSON.stringify(c.evidence, null, 1)}
                            </pre>
                          </details>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : fallbackSteps ? (
          <>
            <WarnBox>
              This result was blocked before the verification stage (desk limits), so no verification report
              exists. The step list below is what the desk recorded.
            </WarnBox>
            <div className="overflow-x-auto -m-4 p-4">
              <table className="w-full min-w-[700px]">
                <thead>
                  <tr className="border-b border-slate-800">
                    <th className={thCls}>#</th>
                    <th className={thCls}>Step</th>
                    <th className={thCls}>Status</th>
                    <th className={thCls}>Value</th>
                    <th className={thCls}>Threshold</th>
                    <th className={thCls}>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {fallbackSteps.map((s) => (
                    <tr key={s.id} className="border-b border-slate-800/50">
                      <td className={`${tdCls} font-mono`}>{s.id}</td>
                      <td className={tdCls}>{s.name}</td>
                      <td className={tdCls}>
                        {s.status ? <CheckStatusChip status={s.status} /> : s.passed ? 'PASS' : '—'}
                      </td>
                      <td className={`${tdCls} font-mono`}>{String(s.value)}</td>
                      <td className={`${tdCls} font-mono text-[11px]`}>{String(s.threshold)}</td>
                      <td className={tdCls}>{s.reason || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <EmptyState>No verification report was recorded for this decision.</EmptyState>
        )}
      </Panel>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Euler Governor */}
        <Panel title="Euler Governor — evidence routing">
          {governor ? (
            <div className="space-y-3 text-xs">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                <dt className="text-slate-500">Phase θ</dt>
                <dd className="font-mono text-slate-200">{governor.thetaDeg.toFixed(1)}° — {governor.equation}</dd>
                <dt className="text-slate-500">Evidence score (real)</dt>
                <dd className="font-mono text-slate-200">{governor.evidenceScore.toFixed(3)}</dd>
                <dt className="text-slate-500">Momentum score (imag)</dt>
                <dd className="font-mono text-slate-200">{governor.momentumScore.toFixed(3)}</dd>
                <dt className="text-slate-500">Evidence sufficiency</dt>
                <dd className="font-mono text-slate-200">{governor.evidenceSufficiency.toFixed(3)}</dd>
                <dt className="text-slate-500">AI routing weight</dt>
                <dd className="font-mono text-slate-200">{governor.aiWeight.toFixed(3)}</dd>
                <dt className="text-slate-500">Confidence influence ×</dt>
                <dd className="font-mono text-slate-200">{governor.influenceFactor.toFixed(3)}</dd>
              </dl>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold mb-1">Attention allocation</div>
                {Object.entries(governor.attention).map(([k, v]) => (
                  <div key={k} className="flex items-center gap-2 py-0.5">
                    <span className="w-32 text-slate-400">{k}</span>
                    <div className="flex-1 h-1.5 bg-slate-800 rounded">
                      <div className="h-1.5 bg-cyan-500/70 rounded" style={{ width: `${Math.round(v * 100)}%` }} />
                    </div>
                    <span className="font-mono text-slate-300 w-10 text-right">{v.toFixed(2)}</span>
                  </div>
                ))}
              </div>
              {governor.activeStrategies.length > 0 && (
                <div className="text-slate-400">Active strategies: {governor.activeStrategies.join(', ')}</div>
              )}
              {governor.contradictions.length > 0 && (
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-amber-400/80 font-semibold mb-1">
                    Contradictions detected by the governor
                  </div>
                  <ul className="space-y-1">
                    {governor.contradictions.map((c, i) => (
                      <li key={i} className="text-amber-200/90">
                        <span className="font-mono text-[10px]">{c.code} ({c.severity})</span> — {c.detail}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <EmptyState>The governor stage did not run for this result.</EmptyState>
          )}
        </Panel>

        {/* Parabolic Bridge */}
        <Panel title="Parabolic Bridge — verified-indicator geometry">
          {bridge ? (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                {Object.entries(bridge.indicators).map(([k, v]) => (
                  <React.Fragment key={k}>
                    <dt className="text-slate-500">{k}</dt>
                    <dd className="font-mono text-slate-200">
                      {v === null ? <span className="text-amber-300">not reported by provider</span> : v.toFixed(3)}
                    </dd>
                  </React.Fragment>
                ))}
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 border-t border-slate-800 pt-2">
                <dt className="text-slate-500">Structural support</dt>
                <dd className="font-mono text-slate-200">{bridge.features.structuralSupport?.toFixed(3) ?? '—'}</dd>
                <dt className="text-slate-500">Flow pressure</dt>
                <dd className="font-mono text-slate-200">{bridge.features.flowPressure?.toFixed(3) ?? '—'}</dd>
                <dt className="text-slate-500">Focus alignment</dt>
                <dd className="font-mono text-slate-200">{bridge.features.focusAlignment?.toFixed(3) ?? '—'}</dd>
                <dt className="text-slate-500">Plane divergence</dt>
                <dd className="font-mono text-slate-200">{bridge.features.divergence?.toFixed(3) ?? '—'}</dd>
                <dt className="text-slate-500">Vertical</dt>
                <dd className="font-mono text-slate-200">{bridge.verticalEquation ?? '—'}</dd>
                <dt className="text-slate-500">Horizontal</dt>
                <dd className="font-mono text-slate-200">{bridge.horizontalEquation ?? '—'}</dd>
              </dl>
              {bridge.interpretations.length > 0 && (
                <ul className="space-y-1 text-slate-400 border-t border-slate-800 pt-2">
                  {bridge.interpretations.map((line, i) => (
                    <li key={i}>• {line}</li>
                  ))}
                </ul>
              )}
              <p className="text-[11px] text-slate-500">
                Supporting evidence = the structural plane (liquidity, LP lock, holder dispersion); contradicting
                evidence = divergence between the structural and flow planes and any indicator the provider did
                not report (shown as “not reported”, never defaulted).
              </p>
            </div>
          ) : (
            <EmptyState>The bridge stage did not run for this result.</EmptyState>
          )}
        </Panel>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Intelligence stage */}
        <Panel title="AI intelligence stage (check 14)">
          {intelSkipped || !intelligence ? (
            <div className="space-y-2 text-xs">
              <WarnBox>
                The AI provider was <strong>not invoked</strong>.{' '}
                {stageNotes(stages, 'intelligence')[0] ||
                  'Deterministic verification did not pass, and AI output can never override a deterministic rejection or an evidence gap.'}
              </WarnBox>
            </div>
          ) : (
            <div className="space-y-2.5 text-xs">
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <span>Provider: <span className="text-slate-100 font-medium">{intelligence.provider}</span></span>
                <span>
                  Status:{' '}
                  {intelligence.status === 'ok' ? (
                    <span className="text-emerald-400 font-medium">ok</span>
                  ) : intelligence.status === 'error' ? (
                    <span className="text-orange-300 font-medium">ERROR — provider failed</span>
                  ) : (
                    <span className="text-amber-300 font-medium">UNAVAILABLE</span>
                  )}
                </span>
                <span>
                  Provider confidence:{' '}
                  <span className="font-mono text-slate-100">
                    {intelligence.confidence !== null ? intelligence.confidence.toFixed(2) : '—'}
                  </span>
                </span>
                <span>
                  Provider recommendation:{' '}
                  <span className="font-mono text-slate-100">{intelligence.recommendation ?? '—'}</span>
                </span>
              </div>
              {intelligence.error && (
                <div className="text-orange-300">Provider error: {intelligence.error}</div>
              )}
              {intelligence.narrative && <p className="text-slate-300">{intelligence.narrative}</p>}
              {intelligence.mainRisk && (
                <p><span className="text-slate-500">Main risk:</span> <span className="text-slate-200">{intelligence.mainRisk}</span></p>
              )}
              {intelligence.contradictions.length > 0 && (
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-amber-400/80 font-semibold">Contradicting evidence (from the provider)</div>
                  <ul className="list-disc list-inside text-amber-200/90">
                    {intelligence.contradictions.map((c, i) => <li key={i}>{c}</li>)}
                  </ul>
                </div>
              )}
              {intelligence.uncertainty.length > 0 && (
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Stated uncertainty</div>
                  <ul className="list-disc list-inside text-slate-400">
                    {intelligence.uncertainty.map((c, i) => <li key={i}>{c}</li>)}
                  </ul>
                </div>
              )}
              <div className="border-t border-slate-800 pt-2">
                <span className="text-slate-500">Social assessment (check 14 basis): </span>
                {intelligence.social.status === 'unavailable' ? (
                  <span className="text-amber-300">{intelligence.social.narrative}</span>
                ) : (
                  <span className="text-slate-200">
                    verdict {intelligence.social.verdict ?? '—'} — {intelligence.social.narrative}
                  </span>
                )}
              </div>
            </div>
          )}
        </Panel>

        {/* Final recommendation */}
        <Panel title="Final risk gate — recommendation">
          {recommendation ? (
            <div className="space-y-2.5 text-xs">
              <div className="flex items-center gap-2 flex-wrap">
                <VerdictBadge verdict={recommendation.action} />
                <Chip className="bg-slate-900 border-slate-700 text-slate-300">eligibility: {recommendation.eligibility}</Chip>
                <Chip className="bg-slate-900 border-slate-700 text-slate-300">
                  check 14: {recommendation.check14.status}
                </Chip>
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                <dt className="text-slate-500">Effective confidence (after governor)</dt>
                <dd className="font-mono text-slate-100">{recommendation.confidence.toFixed(3)}</dd>
                <dt className="text-slate-500">Provider confidence (raw)</dt>
                <dd className="font-mono text-slate-200">
                  {recommendation.providerConfidence !== null ? recommendation.providerConfidence.toFixed(3) : '— (provider never ran)'}
                </dd>
                <dt className="text-slate-500">Reason code</dt>
                <dd className="font-mono text-slate-200">{recommendation.reasonCode}</dd>
                <dt className="text-slate-500">Config identity</dt>
                <dd className="font-mono text-slate-200">v{recommendation.configVersion} · #{recommendation.configHash}</dd>
              </dl>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Exact reason</div>
                <p className="text-slate-100 mt-0.5">{recommendation.reason}</p>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Check 14 basis</div>
                <p className="text-slate-300 mt-0.5">
                  <span className="font-mono text-[10px] text-slate-500">{recommendation.check14.reasonCode}</span> —{' '}
                  {recommendation.check14.reason}
                </p>
              </div>
            </div>
          ) : (
            <EmptyState>No risk-gate recommendation was recorded (the run stopped earlier).</EmptyState>
          )}
        </Panel>
      </div>

      {/* Stage timeline */}
      {stages.length > 0 && (
        <Panel title="Pipeline stages">
          <div className="flex flex-wrap gap-2">
            {stages.map((s) => (
              <div key={s.stage} className="bg-slate-950/60 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px]">
                <span className="text-slate-200 font-medium">{s.stage}</span>{' '}
                <span className={s.status === 'ok' ? 'text-emerald-400' : s.status === 'error' ? 'text-orange-300' : 'text-slate-500'}>
                  {s.status}
                </span>{' '}
                <span className="text-slate-500 font-mono">{s.durationMs}ms</span>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}

export function IntelligenceView({
  lastCheck,
  setLastCheck,
  notify,
}: {
  lastCheck: TokenAuditResult | null;
  setLastCheck: (r: TokenAuditResult | null) => void;
  notify: (n: Notice) => void;
}) {
  const [mint, setMint] = useState('');
  const [scenario, setScenario] = useState('');
  const [presets, setPresets] = useState<Record<string, { label: string }>>({});
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);

  const [history, setHistory] = useState<DecisionSummaryRecord[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [detail, setDetail] = useState<DecisionDetailRecord | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  useEffect(() => {
    api.getPresets().then(setPresets).catch(() => setPresets({}));
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      const r = await api.getDecisions(undefined, 50);
      setHistory(r.decisions);
      setHistoryError(null);
    } catch (err: any) {
      setHistoryError(err?.message || 'decision history fetch failed');
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const runCheck = async () => {
    if (!mint.trim()) {
      setCheckError('Enter a token mint address (or pick a preset scenario).');
      return;
    }
    setChecking(true);
    setCheckError(null);
    try {
      const result = await api.runCheck(mint.trim(), scenario || undefined);
      setLastCheck(result);
      setDetail(null);
      notify({ kind: 'ok', text: `Check complete: ${result.symbol} — ${result.verdict}.` });
      loadHistory();
    } catch (err: any) {
      setCheckError(err?.message || 'check failed');
    } finally {
      setChecking(false);
    }
  };

  const openDetail = async (id: string) => {
    setDetailLoading(true);
    setDetailError(null);
    try {
      const r = await api.getDecision(id);
      setDetail(r.decision);
    } catch (err: any) {
      setDetailError(err?.message || 'decision detail fetch failed');
    } finally {
      setDetailLoading(false);
    }
  };

  const liveModel: ReportModel | null = lastCheck
    ? {
        verification: lastCheck.verification ?? null,
        stages: lastCheck.pipeline?.stages ?? [],
        intelligence: lastCheck.pipeline?.intelligence ?? null,
        recommendation: lastCheck.pipeline?.recommendation ?? null,
      }
    : null;

  const detailModel: ReportModel | null = detail
    ? {
        verification: detail.report,
        stages: detail.stages,
        intelligence: detail.intelligence,
        recommendation: detail.recommendation,
      }
    : null;

  return (
    <div className="space-y-4">
      <Panel title="Run a token check">
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex-1 min-w-[280px]">
            <label className="text-[11px] text-slate-400 block mb-1" htmlFor="intel-mint">Token mint (contract address)</label>
            <input
              id="intel-mint"
              value={mint}
              onChange={(e) => setMint(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && runCheck()}
              placeholder="e.g. DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-200 font-mono placeholder:text-slate-600"
            />
          </div>
          <div>
            <label className="text-[11px] text-slate-400 block mb-1" htmlFor="intel-scenario">Preset scenario (synthetic fixture)</label>
            <select
              id="intel-scenario"
              value={scenario}
              onChange={(e) => setScenario(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-xs text-slate-200 cursor-pointer"
            >
              <option value="">— none (live providers) —</option>
              {Object.entries(presets).map(([key, p]) => (
                <option key={key} value={key}>{p.label} [{key}]</option>
              ))}
            </select>
          </div>
          <button
            onClick={runCheck}
            disabled={checking}
            className="px-3 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <SearchCheck className="w-3.5 h-3.5" /> {checking ? 'Running…' : 'Run 14-check'}
          </button>
        </div>
        {scenario && (
          <p className="text-[11px] text-fuchsia-300/90 mt-2">
            A preset scenario is selected: the result will be produced from a labeled synthetic fixture, not live
            providers, and is excluded from desk statistics.
          </p>
        )}
        {checkError && <div className="mt-3"><ErrorBox error={checkError} /></div>}
      </Panel>

      {lastCheck && liveModel && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <BrainCircuit className="w-4 h-4 text-cyan-400" />
            <span className="text-sm font-bold text-slate-100">{lastCheck.symbol}</span>
            <span className="font-mono text-[11px] text-slate-500">{lastCheck.mint}</span>
            <VerdictBadge verdict={lastCheck.verdict} />
            {lastCheck.synthetic ? <SyntheticBadge /> : <LiveDataBadge />}
            {lastCheck.mode && (
              <span className="text-[11px] text-slate-400">
                ran in <span className="text-slate-200 font-medium">{lastCheck.mode}</span> mode · execution:{' '}
                <span className="text-slate-200 font-medium">{lastCheck.execution ?? 'none'}</span>
              </span>
            )}
            <span className="text-[11px] text-slate-500">
              {fmtTime(lastCheck.timestamp)}
              {lastCheck.price !== undefined && <> · price {fmtPrice(lastCheck.price)}</>}
              {lastCheck.liq_usd !== undefined && <> · liquidity {fmtUsd(lastCheck.liq_usd, 0)}</>}
              {lastCheck.url && (
                <> · <a href={lastCheck.url} target="_blank" rel="noreferrer" className="text-cyan-400 hover:underline">DexScreener</a></>
              )}
            </span>
          </div>
          <p className="text-xs text-slate-300 -mt-2">{lastCheck.reason}</p>
          <ReportDetail model={liveModel} fallbackSteps={lastCheck.steps} />
        </div>
      )}

      <Panel title="Recorded decisions (audit ledger)">
        {historyError && <ErrorBox error={historyError} onRetry={loadHistory} />}
        {!historyError && history.length === 0 && (
          <EmptyState>No pipeline decisions recorded yet. Decisions are written when a check reaches the verification stage.</EmptyState>
        )}
        {history.length > 0 && (
          <div className="overflow-x-auto -m-4 p-4">
            <table className="w-full min-w-[760px]">
              <thead>
                <tr className="border-b border-slate-800">
                  <th className={thCls}>Run at</th>
                  <th className={thCls}>Mint</th>
                  <th className={thCls}>Data class</th>
                  <th className={thCls}>Provider</th>
                  <th className={thCls}>Recommendation</th>
                  <th className={thCls}>Confidence</th>
                  <th className={thCls}>Config</th>
                  <th className={thCls}></th>
                </tr>
              </thead>
              <tbody>
                {history.map((d) => (
                  <tr key={d.id} className={`border-b border-slate-800/50 ${detail?.id === d.id ? 'bg-cyan-950/20' : ''}`}>
                    <td className={`${tdCls} whitespace-nowrap`}>{fmtTime(d.runAt)}</td>
                    <td className={`${tdCls} font-mono`} title={d.mint}>{shortMint(d.mint)}</td>
                    <td className={tdCls}>{d.synthetic ? <SyntheticBadge /> : <DataClassBadge dataClass="historical" />}</td>
                    <td className={tdCls}>{d.provider ?? <span className="text-slate-500">not invoked</span>}</td>
                    <td className={tdCls}>
                      <VerdictBadge verdict={d.recommendation.action} />
                      <span className="ml-1.5 font-mono text-[10px] text-slate-500">{d.recommendation.reasonCode}</span>
                    </td>
                    <td className={`${tdCls} font-mono`}>{fmtNum(d.recommendation.confidence, 3)}</td>
                    <td className={`${tdCls} font-mono text-[11px]`}>v{d.configVersion} · #{d.configHash}</td>
                    <td className={tdCls}>
                      <button
                        onClick={() => openDetail(d.id)}
                        className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-[11px] text-slate-200 hover:text-cyan-300 cursor-pointer"
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {detailLoading && <EmptyState>Loading recorded decision…</EmptyState>}
      {detailError && <ErrorBox error={detailError} />}
      {detail && detailModel && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-sm font-bold text-slate-100">Recorded decision</span>
            <span className="font-mono text-[11px] text-slate-500">{detail.mint}</span>
            {detail.synthetic ? <SyntheticBadge /> : <DataClassBadge dataClass="historical" />}
            <span className="text-[11px] text-slate-500">run at {fmtTime(detail.runAt)} · stored in the audit ledger</span>
            <button onClick={() => setDetail(null)} className="text-[11px] text-cyan-400 hover:underline cursor-pointer">
              close
            </button>
          </div>
          <ReportDetail model={detailModel} />
        </div>
      )}
    </div>
  );
}
