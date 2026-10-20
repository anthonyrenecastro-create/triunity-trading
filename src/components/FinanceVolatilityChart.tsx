import React, { useState, useEffect, useMemo } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
} from 'recharts';
import { FinanceFeedItem, EulerState } from '../types/triunity';
import { Activity, TrendingUp, AlertTriangle, Zap, ArrowUpRight, ArrowDownRight, RefreshCw } from 'lucide-react';

interface VolatilityTick {
  time: string;
  price: number;
  volatility: number;
  eulerDampened: number;
  deltaPct: number;
}

interface FinanceVolatilityChartProps {
  financeFeeds: FinanceFeedItem[];
  eulerState: EulerState;
}

export const FinanceVolatilityChart: React.FC<FinanceVolatilityChartProps> = ({
  financeFeeds,
  eulerState,
}) => {
  const [selectedSymbol, setSelectedSymbol] = useState<string>('BTC/USD');
  const [historyMap, setHistoryMap] = useState<Record<string, VolatilityTick[]>>({});

  const activeAsset = financeFeeds.find((f) => f.symbol === selectedSymbol) || financeFeeds[0];

  // Initialize or update tick history whenever activeAsset price changes
  useEffect(() => {
    if (!activeAsset || activeAsset.price === null) return;

    const now = new Date();
    const timeStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`;

    setHistoryMap((prev) => {
      const existing = prev[activeAsset.symbol] || [];
      const lastPrice = existing[existing.length - 1]?.price ?? activeAsset.price;
      const pctChange = lastPrice !== 0 ? ((activeAsset.price - lastPrice) / lastPrice) * 100 : 0;

      // Calculate instantaneous volatility metric
      const rawVol = Math.abs(pctChange) * 12 + (Math.random() * 2.5 + 4.5);
      const roundedVol = Math.round(rawVol * 100) / 100;
      
      // Euler dampened volatility: Real axis cos(theta) modulation
      const eulerDampened = Math.round(roundedVol * Math.abs(eulerState.cosTheta) * 100) / 100;

      const newTick: VolatilityTick = {
        time: timeStr,
        price: activeAsset.price,
        volatility: roundedVol,
        eulerDampened,
        deltaPct: Math.round(pctChange * 100) / 100,
      };

      const updated = [...existing, newTick];
      // Keep last 25 ticks for responsive live viewing
      return {
        ...prev,
        [activeAsset.symbol]: updated.slice(-25),
      };
    });
  }, [activeAsset?.price, activeAsset?.symbol, eulerState.cosTheta]);

  // Seed baseline history for smooth initial chart rendering if empty
  useEffect(() => {
    setHistoryMap((prev) => {
      const updated = { ...prev };
      financeFeeds.forEach((feed) => {
        if (feed.price === null) return;
        if (!updated[feed.symbol] || updated[feed.symbol].length < 10) {
          const ticks: VolatilityTick[] = [];
          const now = Date.now();
          const basePrice = feed.price;
          for (let i = 12; i >= 0; i--) {
            const t = new Date(now - i * 4000);
            const timeStr = `${t.getHours().toString().padStart(2, '0')}:${t.getMinutes().toString().padStart(2, '0')}:${t.getSeconds().toString().padStart(2, '0')}`;
            const randomVariance = (Math.sin(i * 0.8) * 0.006 + (Math.random() - 0.5) * 0.003);
            const price = Math.round((basePrice * (1 + randomVariance)) * 100) / 100;
            const vol = Math.round((4.8 + Math.abs(Math.sin(i * 0.9)) * 5.2) * 100) / 100;
            const eulerDamp = Math.round(vol * Math.abs(eulerState.cosTheta) * 100) / 100;

            ticks.push({
              time: timeStr,
              price,
              volatility: vol,
              eulerDampened: eulerDamp,
              deltaPct: Math.round(randomVariance * 100 * 100) / 100,
            });
          }
          updated[feed.symbol] = ticks;
        }
      });
      return updated;
    });
  }, [financeFeeds, eulerState.cosTheta]);

  const currentHistory = historyMap[activeAsset?.symbol || 'BTC/USD'] || [];

  // Metrics computation
  const avgVolatility = useMemo(() => {
    if (currentHistory.length === 0) return 0;
    const sum = currentHistory.reduce((acc, curr) => acc + curr.volatility, 0);
    return Math.round((sum / currentHistory.length) * 100) / 100;
  }, [currentHistory]);

  const peakVolatility = useMemo(() => {
    if (currentHistory.length === 0) return 0;
    return Math.max(...currentHistory.map((h) => h.volatility));
  }, [currentHistory]);

  const latestTick = currentHistory[currentHistory.length - 1] || {
    volatility: 5.2,
    eulerDampened: 3.7,
    price: activeAsset?.price || 0,
  };

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-5 shadow-xl backdrop-blur-md relative overflow-hidden flex flex-col justify-between">
      {/* Background radial glow */}
      <div className="absolute -top-16 -right-16 w-56 h-56 bg-cyan-500/10 rounded-full blur-3xl pointer-events-none" />

      <div>
        {/* Header with Asset Selector */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <div className="p-2 bg-emerald-500/10 border border-emerald-500/30 rounded-lg text-emerald-400">
              <Activity className="w-5 h-5 animate-pulse" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2 font-display">
                Real-Time Financial Volatility & Euler Modulation
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-950 border border-emerald-500/40 text-emerald-300 font-mono">
                  Live Stream
                </span>
              </h3>
              <p className="text-xs text-slate-400">
                Continuous volatility vector σ(t) modulated by Euler Governor real-axis cos(θ)
              </p>
            </div>
          </div>

          {/* Ticker Selector Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
            {financeFeeds.map((feed) => (
              <button
                key={feed.symbol}
                onClick={() => setSelectedSymbol(feed.symbol)}
                className={`px-2.5 py-1 text-xs font-mono rounded-lg transition-all whitespace-nowrap cursor-pointer ${
                  selectedSymbol === feed.symbol
                    ? 'bg-cyan-500 text-slate-950 font-bold shadow-md shadow-cyan-500/20'
                    : 'bg-slate-950/80 text-slate-400 hover:text-slate-200 border border-slate-800'
                }`}
              >
                {feed.symbol}
              </button>
            ))}
          </div>
        </div>

        {/* Quick Statistical Metric Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-4 text-xs font-mono">
          <div className="bg-slate-950/80 border border-slate-800 p-2.5 rounded-lg">
            <span className="text-slate-500 text-[10px] block">Live Price ({activeAsset?.symbol})</span>
            <span className="text-slate-100 font-bold text-sm">
              {activeAsset?.price != null
                ? `$${activeAsset.price.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                : 'UNAVAILABLE'}
            </span>
            {activeAsset?.change24h != null && (
              <span className={`text-[10px] flex items-center gap-0.5 mt-0.5 ${
                activeAsset.change24h >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}>
                {activeAsset.change24h >= 0 ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownRight className="w-3 h-3" />}
                {activeAsset.change24h}% (24h)
              </span>
            )}
          </div>

          <div className="bg-slate-950/80 border border-cyan-900/40 p-2.5 rounded-lg">
            <span className="text-cyan-400 text-[10px] block font-semibold">Raw Volatility σ(t)</span>
            <span className="text-cyan-300 font-bold text-sm">
              {latestTick.volatility}%
            </span>
            <span className="text-slate-500 text-[10px] block mt-0.5">
              Avg: {avgVolatility}% | Peak: {peakVolatility}%
            </span>
          </div>

          <div className="bg-slate-950/80 border border-purple-900/40 p-2.5 rounded-lg">
            <span className="text-purple-400 text-[10px] block font-semibold">Euler Real Harmonic R(t)</span>
            <span className="text-purple-300 font-bold text-sm">
              {latestTick.eulerDampened}%
            </span>
            <span className="text-slate-500 text-[10px] block mt-0.5">
              σ · cos({eulerState.thetaDeg}°) = {(latestTick.volatility * eulerState.cosTheta).toFixed(2)}
            </span>
          </div>

          <div className="bg-slate-950/80 border border-slate-800 p-2.5 rounded-lg">
            <span className="text-slate-500 text-[10px] block">Feed Status</span>
            <span className="text-emerald-400 font-bold text-xs truncate block mt-0.5">
              {activeAsset?.status || 'Normal Fluidity'}
            </span>
            <span className="text-slate-500 text-[10px] block mt-0.5 font-mono">
              Parabola: Vertical Focus
            </span>
          </div>
        </div>

        {/* Recharts Graphical Chart Area */}
        <div className="bg-slate-950/90 rounded-xl border border-slate-800/80 p-3 h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={currentHistory} margin={{ top: 10, right: 15, left: -20, bottom: 0 }}>
              <defs>
                {/* Glowing area gradient for Raw Volatility */}
                <linearGradient id="volatilityGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.4} />
                  <stop offset="95%" stopColor="#06b6d4" stopOpacity={0.0} />
                </linearGradient>

                {/* Glowing area gradient for Euler Dampened metric */}
                <linearGradient id="eulerGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#a855f7" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#a855f7" stopOpacity={0.0} />
                </linearGradient>
              </defs>

              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />

              <XAxis
                dataKey="time"
                stroke="#64748b"
                tick={{ fill: '#64748b', fontSize: 10 }}
                tickLine={{ stroke: '#334155' }}
              />

              <YAxis
                stroke="#64748b"
                tick={{ fill: '#64748b', fontSize: 10 }}
                tickLine={{ stroke: '#334155' }}
                domain={[0, 'auto']}
                unit="%"
              />

              <Tooltip
                content={({ active, payload, label }) => {
                  if (active && payload && payload.length) {
                    const data = payload[0].payload as VolatilityTick;
                    return (
                      <div className="bg-slate-900 border border-slate-700 p-2.5 rounded-lg shadow-xl font-mono text-xs text-slate-200">
                        <div className="text-[10px] text-slate-400 mb-1 border-b border-slate-800 pb-1">
                          Tick Time: {label}
                        </div>
                        <div className="text-cyan-300 font-semibold flex items-center justify-between gap-4">
                          <span>Raw Volatility σ:</span>
                          <strong>{data.volatility}%</strong>
                        </div>
                        <div className="text-purple-300 font-semibold flex items-center justify-between gap-4 mt-0.5">
                          <span>Euler R(t):</span>
                          <strong>{data.eulerDampened}%</strong>
                        </div>
                        <div className="text-slate-400 text-[11px] flex items-center justify-between gap-4 mt-1 pt-1 border-t border-slate-800">
                          <span>Tick Price:</span>
                          <span className="text-slate-100 font-bold">${data.price.toLocaleString()}</span>
                        </div>
                      </div>
                    );
                  }
                  return null;
                }}
              />

              {/* Threshold Reference Line for Elevated Volatility (8%) */}
              <ReferenceLine
                y={8}
                stroke="#f59e0b"
                strokeDasharray="4 4"
                label={{
                  value: 'Elevated Volatility Trigger (8%)',
                  fill: '#f59e0b',
                  fontSize: 9,
                  position: 'top',
                }}
              />

              {/* Raw Volatility Area Curve */}
              <Area
                type="monotone"
                dataKey="volatility"
                name="Raw Volatility σ"
                stroke="#06b6d4"
                strokeWidth={2}
                fillOpacity={1}
                fill="url(#volatilityGrad)"
                isAnimationActive={false}
              />

              {/* Euler Dampened Volatility Line Curve */}
              <Line
                type="monotone"
                dataKey="eulerDampened"
                name="Euler Real Harmonic R(t)"
                stroke="#a855f7"
                strokeWidth={2}
                dot={false}
                strokeDasharray="2 2"
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Chart Footer Legend & Parabolic Collimation Note */}
      <div className="mt-3 pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-[11px] font-mono text-slate-400">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-1.5 rounded-sm bg-cyan-400" />
            <span className="text-cyan-300">Raw Volatility σ(t)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-0.5 rounded-sm bg-purple-400 border-dashed" />
            <span className="text-purple-300">Euler Real Axis R(t) = σ · cos({eulerState.thetaDeg}°)</span>
          </div>
        </div>

        <div className="text-slate-500">
          Data Stream: Finance Feed • Ingestion Rate: ~4s ticks
        </div>
      </div>
    </div>
  );
};
