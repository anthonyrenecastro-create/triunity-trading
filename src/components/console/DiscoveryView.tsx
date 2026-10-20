// Discovery (Phase 8): recorded token discoveries with their discovery
// source, first-seen time, latest recorded pool observation, and current
// screening status — plus a live scan action and per-candidate checks.

import React, { useCallback, useEffect, useState } from 'react';
import { Radar, SearchCheck } from 'lucide-react';
import { api, type DiscoveryRecord } from '../../lib/api';
import type { TokenAuditResult } from '../../types/triunity';
import { fmtPrice, fmtTime, fmtUsd, shortMint, timeAgo } from '../../lib/format';
import {
  EmptyState,
  ErrorBox,
  Panel,
  SyntheticBadge,
  VerdictBadge,
  WarnBox,
  tdCls,
  thCls,
} from './ui';
import type { Notice } from './DeskConsole';

export function DiscoveryView({
  onInspect,
  notify,
}: {
  onInspect: (r: TokenAuditResult) => void;
  notify: (n: Notice) => void;
}) {
  const [discoveries, setDiscoveries] = useState<DiscoveryRecord[]>([]);
  const [persistent, setPersistent] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [checkingMint, setCheckingMint] = useState<string | null>(null);
  const [mintFilter, setMintFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.getDiscoveries(mintFilter.trim() || undefined, 100);
      setDiscoveries(r.discoveries);
      setPersistent(r.persistence.persistent);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'discoveries fetch failed');
    } finally {
      setLoading(false);
    }
  }, [mintFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const runScan = async () => {
    setScanning(true);
    try {
      const r = await api.runScan();
      notify({
        kind: 'ok',
        text: `Scan complete: ${r.candidates.length} candidate(s) checked. Results are in Intelligence; discoveries refreshed.`,
      });
      if (r.candidates.length > 0) onInspect(r.candidates[0]);
      await load();
    } catch (err: any) {
      notify({ kind: 'err', text: `Scan failed: ${err?.message || err}` });
    } finally {
      setScanning(false);
    }
  };

  const runCheck = async (mint: string) => {
    setCheckingMint(mint);
    try {
      const result = await api.runCheck(mint);
      onInspect(result);
    } catch (err: any) {
      notify({ kind: 'err', text: `Check failed for ${shortMint(mint)}: ${err?.message || err}` });
    } finally {
      setCheckingMint(null);
    }
  };

  return (
    <div className="space-y-4">
      <Panel
        title="Discovered candidates"
        right={
          <button
            onClick={runScan}
            disabled={scanning}
            className="px-2.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Radar className="w-3.5 h-3.5" /> {scanning ? 'Scanning…' : 'Run discovery scan'}
          </button>
        }
      >
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <input
            value={mintFilter}
            onChange={(e) => setMintFilter(e.target.value)}
            placeholder="Filter by exact mint address"
            className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200 w-80 placeholder:text-slate-600 font-mono"
          />
          {persistent === false && (
            <span className="text-[11px] text-amber-300/90">
              Ephemeral persistence: discoveries are process-local records and vanish on restart.
            </span>
          )}
        </div>

        {error && <ErrorBox error={error} onRetry={load} />}
        {!error && loading && <EmptyState>Loading discoveries…</EmptyState>}
        {!error && !loading && discoveries.length === 0 && (
          <EmptyState>
            No discoveries recorded yet. Run a discovery scan — candidates are recorded with their source and
            first-seen time before any check runs.
          </EmptyState>
        )}
        {!error && discoveries.length > 0 && (
          <div className="overflow-x-auto -m-4 p-4">
            <table className="w-full min-w-[860px]">
              <thead>
                <tr className="border-b border-slate-800">
                  <th className={thCls}>Candidate</th>
                  <th className={thCls}>Source</th>
                  <th className={thCls}>First seen</th>
                  <th className={thCls}>Latest price</th>
                  <th className={thCls}>Liquidity</th>
                  <th className={thCls}>Pool age</th>
                  <th className={thCls}>Screening status</th>
                  <th className={thCls}></th>
                </tr>
              </thead>
              <tbody>
                {discoveries.map((d) => (
                  <tr key={d.id} className="border-b border-slate-800/50">
                    <td className={tdCls}>
                      <div className="font-semibold text-slate-100">{d.symbol || '—'}</div>
                      <div className="font-mono text-[10px] text-slate-500" title={d.mint}>{shortMint(d.mint)}</div>
                    </td>
                    <td className={tdCls}>
                      <div>{d.source}</div>
                      {d.provenance && <div className="text-[10px] text-slate-500 font-mono">{d.provenance}</div>}
                    </td>
                    <td className={`${tdCls} whitespace-nowrap`}>
                      {fmtTime(d.discoveredAt)}
                      <div className="text-[10px] text-slate-500">{timeAgo(d.discoveredAt)}</div>
                    </td>
                    <td className={`${tdCls} font-mono`}>
                      {d.latestObservation ? (
                        <>
                          {fmtPrice(d.latestObservation.priceUsd)}
                          <div className="text-[10px] text-slate-500">
                            {d.latestObservation.provider} · {d.latestObservation.freshness} · {timeAgo(d.latestObservation.observedAt)}
                          </div>
                        </>
                      ) : (
                        <span className="text-slate-500">no observation recorded</span>
                      )}
                    </td>
                    <td className={`${tdCls} font-mono`}>
                      {d.latestObservation ? fmtUsd(d.latestObservation.liquidityUsd, 0) : '—'}
                    </td>
                    <td className={tdCls} title="Pool age is measured at check time and shown in the Intelligence report">—</td>
                    <td className={tdCls}>
                      {d.lastCheck ? (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <VerdictBadge verdict={d.lastCheck.verdict} />
                          <span className="text-[10px] text-slate-500">
                            stage {d.lastCheck.stage} · {timeAgo(d.lastCheck.at)}
                          </span>
                          {d.lastCheck.synthetic && <SyntheticBadge />}
                        </div>
                      ) : (
                        <span className="text-slate-500">not screened yet</span>
                      )}
                    </td>
                    <td className={tdCls}>
                      <button
                        onClick={() => runCheck(d.mint)}
                        disabled={checkingMint === d.mint}
                        className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-[11px] text-slate-200 hover:text-cyan-300 flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <SearchCheck className="w-3 h-3" />
                        {checkingMint === d.mint ? 'Checking…' : 'Run 14-check'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-[11px] text-slate-500 mt-3">
          Pool age is measured by the verification pipeline at check time (DexScreener pair creation) and appears in
          the Intelligence report — the discovery record itself only certifies when the desk first saw the mint, so
          this column stays empty rather than guessing.
        </p>
      </Panel>

      <WarnBox>
        A discovery is not a recommendation. Candidates enter the book only after the deterministic 14-check
        verification passes and — in paper mode — the risk governor allows the entry; in research mode no position
        is ever opened, and in live-assisted mode a position exists only after you confirm your own verified fill.
      </WarnBox>
    </div>
  );
}
