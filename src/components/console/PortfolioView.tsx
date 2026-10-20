// Portfolio (Phase 8): open positions separated by origin — simulated
// paper positions and user-confirmed real (live-assisted) positions are
// never listed as one undifferentiated book. Paper positions carry the
// desk's simulated actions; real positions can only change through the
// confirm-live flow with a verified fill.

import React, { useMemo, useState } from 'react';
import { BadgeDollarSign, TrendingDown, TrendingUp, Waves } from 'lucide-react';
import { api, type ConfirmLivePayload, type TradingStatusResponse } from '../../lib/api';
import type { OpenPosition } from '../../types/triunity';
import { fmtAgeHours, fmtPct, fmtPrice, fmtTime, shortMint, timeAgo } from '../../lib/format';
import {
  EmptyState,
  ErrorBox,
  OriginBadge,
  Panel,
  Pnl,
  StaleBadge,
  WarnBox,
  tdCls,
  thCls,
} from './ui';
import type { Notice } from './DeskConsole';

function PositionTable({
  positions,
  ladderSteps,
  mode,
  busyMint,
  onAction,
}: {
  positions: OpenPosition[];
  ladderSteps: number;
  mode: string;
  busyMint: string | null;
  onAction: (mint: string, action: string, label: string) => void;
}) {
  if (positions.length === 0) return <EmptyState>No positions in this book.</EmptyState>;
  const research = mode === 'research';
  return (
    <div className="overflow-x-auto -m-4 p-4">
      <table className="w-full min-w-[980px]">
        <thead>
          <tr className="border-b border-slate-800">
            <th className={thCls}>Position</th>
            <th className={thCls}>Entry</th>
            <th className={thCls}>Current</th>
            <th className={thCls}>Qty remaining</th>
            <th className={thCls}>Held</th>
            <th className={thCls}>Ladder</th>
            <th className={thCls}>Realized</th>
            <th className={thCls}>Unrealized</th>
            <th className={thCls}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((p) => {
            const isLive = p.origin === 'live-assisted';
            const heldMs = Date.now() - p.opened;
            return (
              <tr key={p.mint} className="border-b border-slate-800/50">
                <td className={tdCls}>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-semibold text-slate-100">{p.symbol}</span>
                    <OriginBadge origin={p.origin} />
                    {p.priceStale && <StaleBadge />}
                  </div>
                  <div className="font-mono text-[10px] text-slate-500" title={p.mint}>{shortMint(p.mint)}</div>
                  {isLive && p.externalTxRef && (
                    <div className="font-mono text-[10px] text-amber-300/70" title="Confirmed entry transaction reference">
                      tx {shortMint(p.externalTxRef)}
                    </div>
                  )}
                </td>
                <td className={`${tdCls} font-mono`}>
                  {fmtPrice(p.entry)}
                  <div className="text-[10px] text-slate-500">{fmtTime(p.opened)}</div>
                </td>
                <td className={`${tdCls} font-mono`}>
                  {fmtPrice(p.currentPrice)}
                  <div className={p.pnlPct >= 0 ? 'text-emerald-400' : 'text-red-400'}>{fmtPct(p.pnlPct)}</div>
                  <div className="text-[10px] text-slate-500">
                    {p.priceStale ? 'frozen — refresh failed' : `verified ${timeAgo(p.lastPriceAt)}`}
                    {p.priceSource ? ` via ${p.priceSource}` : ''}
                  </div>
                </td>
                <td className={`${tdCls} font-mono`}>
                  {p.qty.toLocaleString(undefined, { maximumFractionDigits: 4 })}
                  <div className="text-[10px] text-slate-500">of {p.qty0.toLocaleString(undefined, { maximumFractionDigits: 4 })} original</div>
                </td>
                <td className={`${tdCls} whitespace-nowrap`}>{fmtAgeHours(heldMs / 3600000)}</td>
                <td className={tdCls}>
                  step {p.steps}/{ladderSteps}
                  <div className="text-[10px] text-slate-500">{p.trailingArmed ? 'trailing stop ARMED' : 'trailing not armed'}</div>
                </td>
                <td className={tdCls}><Pnl value={p.realizedPnlUsd} /></td>
                <td className={tdCls}><Pnl value={p.unrealizedUsd} /></td>
                <td className={tdCls}>
                  {isLive ? (
                    <span className="text-[11px] text-amber-200/80">
                      Real position — the desk never executes here. Record your wallet exit in the confirm-live
                      panel below.
                    </span>
                  ) : research ? (
                    <span className="text-[11px] text-slate-500">Disabled in research mode (no orders of any kind).</span>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      <button
                        onClick={() => onAction(p.mint, 'sell_half', 'Sell 50% (of original)')}
                        disabled={busyMint === p.mint}
                        className="px-1.5 py-1 rounded bg-slate-950 border border-slate-700 text-[10px] text-slate-200 hover:text-cyan-300 cursor-pointer disabled:opacity-50"
                      >
                        Sell 50%
                      </button>
                      <button
                        onClick={() => onAction(p.mint, 'sell_all', 'Sell all')}
                        disabled={busyMint === p.mint}
                        className="px-1.5 py-1 rounded bg-slate-950 border border-slate-700 text-[10px] text-slate-200 hover:text-red-300 cursor-pointer disabled:opacity-50"
                      >
                        Sell all
                      </button>
                      <button
                        onClick={() => onAction(p.mint, 'simulate_pump', 'Simulate +120% pump')}
                        disabled={busyMint === p.mint}
                        title="Simulated price shock — evaluated against the exit ladder with simulated (non-persisted) fills"
                        className="px-1.5 py-1 rounded bg-slate-950 border border-fuchsia-500/30 text-[10px] text-fuchsia-300/90 hover:text-fuchsia-200 cursor-pointer disabled:opacity-50 flex items-center gap-0.5"
                      >
                        <TrendingUp className="w-3 h-3" /> Pump
                      </button>
                      <button
                        onClick={() => onAction(p.mint, 'simulate_dump', 'Simulate −40% dump')}
                        disabled={busyMint === p.mint}
                        title="Simulated price shock — evaluated against the hard stop with simulated (non-persisted) fills"
                        className="px-1.5 py-1 rounded bg-slate-950 border border-fuchsia-500/30 text-[10px] text-fuchsia-300/90 hover:text-fuchsia-200 cursor-pointer disabled:opacity-50 flex items-center gap-0.5"
                      >
                        <TrendingDown className="w-3 h-3" /> Dump
                      </button>
                      <button
                        onClick={() => onAction(p.mint, 'simulate_pull', 'Simulate liquidity pull')}
                        disabled={busyMint === p.mint}
                        title="Simulated liquidity shock — evaluated against the liquidity-pull exit"
                        className="px-1.5 py-1 rounded bg-slate-950 border border-fuchsia-500/30 text-[10px] text-fuchsia-300/90 hover:text-fuchsia-200 cursor-pointer disabled:opacity-50 flex items-center gap-0.5"
                      >
                        <Waves className="w-3 h-3" /> Liq pull
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function PortfolioView({
  status,
  refreshStatus,
  notify,
}: {
  status: TradingStatusResponse | null;
  refreshStatus: () => Promise<void>;
  notify: (n: Notice) => void;
}) {
  const [busyMint, setBusyMint] = useState<string | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [form, setForm] = useState({ side: 'buy' as 'buy' | 'sell', mint: '', symbol: '', priceUsd: '', qty: '', feeUsd: '', txRef: '' });

  const paperPositions = useMemo(
    () => (status?.positions ?? []).filter((p) => p.origin !== 'live-assisted'),
    [status],
  );
  const livePositions = useMemo(
    () => (status?.positions ?? []).filter((p) => p.origin === 'live-assisted'),
    [status],
  );

  if (!status) return <EmptyState>Loading portfolio…</EmptyState>;
  const mode = status.mode.mode;
  const ladderSteps = status.config.exit.ladder.length;

  const onAction = async (mint: string, action: string, label: string) => {
    setBusyMint(mint);
    try {
      const r = await api.positionAction(mint, action);
      notify({ kind: r.success ? 'ok' : 'err', text: `${label}: ${r.message}` });
      await refreshStatus();
    } catch (err: any) {
      notify({ kind: 'err', text: `${label} failed: ${err?.message || err}` });
    } finally {
      setBusyMint(null);
    }
  };

  const submitConfirm = async () => {
    setConfirmError(null);
    const priceUsd = Number(form.priceUsd);
    if (!form.mint.trim()) return setConfirmError('Mint is required.');
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) return setConfirmError('Executed price must be a positive number — the actual fill price from your wallet.');
    if (!form.txRef.trim()) return setConfirmError('Transaction reference is required: a real fill is recorded only from an independently verifiable fill.');
    const payload: ConfirmLivePayload = {
      side: form.side,
      mint: form.mint.trim(),
      priceUsd,
      txRef: form.txRef.trim(),
      ...(form.symbol.trim() ? { symbol: form.symbol.trim() } : {}),
      ...(form.qty.trim() ? { qty: Number(form.qty) } : {}),
      ...(form.feeUsd.trim() ? { feeUsd: Number(form.feeUsd) } : {}),
    };
    if (payload.qty !== undefined && (!Number.isFinite(payload.qty) || payload.qty <= 0)) {
      return setConfirmError('Quantity must be a positive number.');
    }
    if (form.side === 'buy' && payload.qty === undefined) {
      return setConfirmError('Quantity is required for a buy confirmation.');
    }
    setConfirmBusy(true);
    try {
      const r = await api.confirmLive(payload);
      notify({
        kind: r.success ? 'ok' : 'err',
        text: r.message,
      });
      if (r.success) {
        setForm({ side: 'buy', mint: '', symbol: '', priceUsd: '', qty: '', feeUsd: '', txRef: '' });
        await refreshStatus();
      }
    } catch (err: any) {
      setConfirmError(err?.message || 'confirmation failed');
    } finally {
      setConfirmBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {mode === 'research' && (
        <WarnBox>
          <strong>Research mode:</strong> the desk places no orders and records no positions. Trade actions are
          disabled; analysis remains available. Switch the desk mode in the console header (operator) to enable
          paper orders.
        </WarnBox>
      )}

      <Panel
        title="Paper book — simulated positions"
        right={<span className="text-[11px] text-slate-500">{paperPositions.length} open · fills are simulated at observed prices with the desk fee/slippage model</span>}
      >
        <PositionTable positions={paperPositions} ladderSteps={ladderSteps} mode={mode} busyMint={busyMint} onAction={onAction} />
      </Panel>

      <Panel
        title="Live-assisted book — real positions from your confirmed fills"
        right={<span className="text-[11px] text-slate-500">{livePositions.length} open · the desk never signs, executes, or simulates fills on these</span>}
      >
        <PositionTable positions={livePositions} ladderSteps={ladderSteps} mode={mode} busyMint={busyMint} onAction={onAction} />
      </Panel>

      <Panel
        title="Confirm a live fill (live-assisted)"
        right={<BadgeDollarSign className="w-4 h-4 text-amber-400" />}
      >
        {mode !== 'live-assisted' ? (
          <p className="text-xs text-slate-400">
            The desk is in <span className="text-slate-200 font-medium">{mode}</span> mode. Fill confirmations are
            accepted only in live-assisted mode — switch the mode in the console header (operator action) after
            executing a trade in your own wallet.
          </p>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-slate-400">
              Record a trade <em>you</em> executed in your own wallet. The executed price, quantity, and external
              transaction reference come from your verified fill — never from a desk quote — and the same reference
              can be recorded exactly once. Operator token required.
            </p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">Side</label>
                <select
                  value={form.side}
                  onChange={(e) => setForm({ ...form, side: e.target.value as 'buy' | 'sell' })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200 cursor-pointer"
                >
                  <option value="buy">buy (open/add)</option>
                  <option value="sell">sell (exit)</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="text-[11px] text-slate-400 block mb-1">Mint</label>
                <input
                  value={form.mint}
                  onChange={(e) => setForm({ ...form, mint: e.target.value })}
                  placeholder="Token contract address"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200 font-mono placeholder:text-slate-600"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">Symbol (optional)</label>
                <input
                  value={form.symbol}
                  onChange={(e) => setForm({ ...form, symbol: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">Executed price (USD)</label>
                <input
                  value={form.priceUsd}
                  onChange={(e) => setForm({ ...form, priceUsd: e.target.value })}
                  inputMode="decimal"
                  placeholder="actual fill price"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200 font-mono placeholder:text-slate-600"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">
                  Quantity {form.side === 'sell' && <span className="text-slate-500">(blank = full position)</span>}
                </label>
                <input
                  value={form.qty}
                  onChange={(e) => setForm({ ...form, qty: e.target.value })}
                  inputMode="decimal"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200 font-mono"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">Fee paid (USD, optional)</label>
                <input
                  value={form.feeUsd}
                  onChange={(e) => setForm({ ...form, feeUsd: e.target.value })}
                  inputMode="decimal"
                  placeholder="your real fee"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200 font-mono placeholder:text-slate-600"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">Transaction reference</label>
                <input
                  value={form.txRef}
                  onChange={(e) => setForm({ ...form, txRef: e.target.value })}
                  placeholder="chain signature"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-slate-200 font-mono placeholder:text-slate-600"
                />
              </div>
            </div>
            {confirmError && <ErrorBox error={confirmError} />}
            <button
              onClick={submitConfirm}
              disabled={confirmBusy}
              className="px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {confirmBusy ? 'Recording…' : 'Record confirmed fill'}
            </button>
          </div>
        )}
      </Panel>
    </div>
  );
}
