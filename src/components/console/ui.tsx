// Shared console primitives (Phase 8). The badge system is the visual
// contract for data classes: simulated (PAPER), user-confirmed real
// (LIVE-ASSISTED), recorded (HISTORICAL) and invented-fixture (SYNTHETIC)
// data each carry a distinct color and label everywhere they appear, so no
// list or total ever blends them silently.

import React from 'react';
import { AlertTriangle, XCircle } from 'lucide-react';
import type { DeskMode } from '../../server/security/mode';

export function Chip({
  children,
  className = '',
  title,
}: {
  children: React.ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border whitespace-nowrap ${className}`}
    >
      {children}
    </span>
  );
}

const MODE_STYLES: Record<DeskMode, string> = {
  research: 'bg-violet-950/80 border-violet-500/40 text-violet-300',
  paper: 'bg-cyan-950/80 border-cyan-500/40 text-cyan-300',
  'live-assisted': 'bg-amber-950/80 border-amber-500/50 text-amber-300',
};

const MODE_LABELS: Record<DeskMode, string> = {
  research: 'RESEARCH — NO ORDERS',
  paper: 'PAPER — SIMULATED',
  'live-assisted': 'LIVE-ASSISTED — REAL FUNDS',
};

export function ModeBadge({ mode }: { mode: DeskMode | string }) {
  const m = (MODE_LABELS[mode as DeskMode] ? mode : 'paper') as DeskMode;
  return <Chip className={MODE_STYLES[m]}>{MODE_LABELS[m]}</Chip>;
}

export function OriginBadge({ origin }: { origin?: 'paper' | 'live-assisted' }) {
  if (origin === 'live-assisted') {
    return (
      <Chip className="bg-amber-950/80 border-amber-500/50 text-amber-300" title="Real position, recorded from a user-confirmed verified fill">
        LIVE-ASSISTED · REAL
      </Chip>
    );
  }
  return (
    <Chip className="bg-cyan-950/80 border-cyan-500/40 text-cyan-300" title="Simulated paper position">
      PAPER · SIMULATED
    </Chip>
  );
}

/** Ledger order kinds: live_entry is a real user fill; everything else is simulated. */
export function OrderKindBadge({ kind }: { kind: string }) {
  if (kind === 'live_entry') {
    return <Chip className="bg-amber-950/80 border-amber-500/50 text-amber-300">LIVE-ASSISTED · REAL FILL</Chip>;
  }
  return <Chip className="bg-cyan-950/80 border-cyan-500/40 text-cyan-300">PAPER · SIMULATED</Chip>;
}

export function DataClassBadge({ dataClass }: { dataClass: 'historical' | 'synthetic' | string }) {
  if (dataClass === 'synthetic') {
    return (
      <Chip className="bg-fuchsia-950/80 border-fuchsia-500/40 text-fuchsia-300" title="Invented fixture data — not production statistics">
        SYNTHETIC FIXTURE
      </Chip>
    );
  }
  return (
    <Chip className="bg-sky-950/80 border-sky-500/40 text-sky-300" title="Recorded from real providers">
      HISTORICAL · RECORDED
    </Chip>
  );
}

export function SyntheticBadge() {
  return <Chip className="bg-fuchsia-950/80 border-fuchsia-500/40 text-fuchsia-300">SYNTHETIC FIXTURE</Chip>;
}

export function LiveDataBadge() {
  return <Chip className="bg-emerald-950/80 border-emerald-500/40 text-emerald-300">LIVE DATA</Chip>;
}

export function CheckStatusChip({ status }: { status: 'PASS' | 'FAIL' | 'UNKNOWN' | 'ERROR' | string }) {
  switch (status) {
    case 'PASS':
      return <Chip className="bg-emerald-950/80 border-emerald-500/40 text-emerald-300">PASS</Chip>;
    case 'FAIL':
      return <Chip className="bg-red-950/80 border-red-500/50 text-red-300">FAIL</Chip>;
    case 'UNKNOWN':
      return (
        <Chip className="bg-amber-950/80 border-amber-500/50 text-amber-300" title="Provider responded but did not report the needed evidence">
          UNKNOWN — NO EVIDENCE
        </Chip>
      );
    case 'ERROR':
      return (
        <Chip className="bg-orange-950/80 border-orange-500/60 text-orange-300" title="The provider call itself failed">
          ERROR — PROVIDER FAILED
        </Chip>
      );
    default:
      return <Chip className="bg-slate-900 border-slate-700 text-slate-300">{status}</Chip>;
  }
}

export function VerdictBadge({ verdict }: { verdict: string }) {
  if (verdict === 'BUY' || verdict === 'PASS') {
    return <Chip className="bg-emerald-950/80 border-emerald-500/40 text-emerald-300">{verdict}</Chip>;
  }
  if (verdict === 'REJECTED') {
    return <Chip className="bg-red-950/80 border-red-500/50 text-red-300">REJECTED</Chip>;
  }
  if (verdict === 'INELIGIBLE') {
    return <Chip className="bg-amber-950/80 border-amber-500/50 text-amber-300">INELIGIBLE</Chip>;
  }
  return <Chip className="bg-slate-900 border-slate-700 text-slate-300">{verdict}</Chip>;
}

export function SeverityBadge({ severity }: { severity: 'info' | 'warning' | 'critical' | string }) {
  if (severity === 'critical') return <Chip className="bg-red-950/80 border-red-500/50 text-red-300">CRITICAL</Chip>;
  if (severity === 'warning') return <Chip className="bg-amber-950/80 border-amber-500/50 text-amber-300">WARNING</Chip>;
  return <Chip className="bg-sky-950/80 border-sky-500/40 text-sky-300">INFO</Chip>;
}

export function StaleBadge() {
  return (
    <Chip className="bg-red-950/80 border-red-500/50 text-red-300" title="Last live price refresh failed — values are frozen at the last verified observation">
      STALE PRICE
    </Chip>
  );
}

export function Panel({
  title,
  right,
  children,
  className = '',
}: {
  title?: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden ${className}`}>
      {title !== undefined && (
        <header className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-800 bg-slate-900/90">
          <h3 className="text-xs font-semibold tracking-wide text-slate-200 uppercase">{title}</h3>
          {right}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="flex items-start gap-2.5 rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2.5 text-xs text-red-200">
      <XCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-400" />
      <div className="flex-1">
        <div className="font-semibold">Request failed</div>
        <div className="text-red-300/90 break-words">{error}</div>
      </div>
      {onRetry && (
        <button
          onClick={onRetry}
          className="px-2 py-1 rounded bg-red-900/60 border border-red-500/40 hover:bg-red-900 text-red-100 font-medium cursor-pointer"
        >
          Retry
        </button>
      )}
    </div>
  );
}

export function WarnBox({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2.5 text-xs text-amber-200">
      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-400" />
      <div className="flex-1">{children}</div>
    </div>
  );
}

export function EmptyState({ children }: { children: React.ReactNode }) {
  return <div className="text-xs text-slate-500 py-6 text-center">{children}</div>;
}

export function Pnl({ value, className = '' }: { value: number | null | undefined; className?: string }) {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return <span className={`font-mono ${className}`}>—</span>;
  }
  const color = value > 0 ? 'text-emerald-400' : value < 0 ? 'text-red-400' : 'text-slate-300';
  return (
    <span className={`font-mono ${color} ${className}`}>
      {value >= 0 ? '+' : '-'}${Math.abs(value).toFixed(2)}
    </span>
  );
}

export function Stat({
  label,
  children,
  sub,
}: {
  label: string;
  children: React.ReactNode;
  sub?: React.ReactNode;
}) {
  return (
    <div className="bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2.5">
      <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">{label}</div>
      <div className="text-sm font-semibold text-slate-100 mt-0.5 flex items-center gap-2 flex-wrap">{children}</div>
      {sub !== undefined && <div className="text-[11px] text-slate-400 mt-0.5">{sub}</div>}
    </div>
  );
}

export const thCls = 'text-left text-[10px] uppercase tracking-wider text-slate-500 font-semibold px-2 py-1.5';
export const tdCls = 'px-2 py-1.5 text-xs text-slate-300 align-top';
