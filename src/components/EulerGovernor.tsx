import React from 'react';
import { EulerState } from '../types/triunity';
import { Compass, Sparkles, Activity, ShieldCheck, RefreshCw } from 'lucide-react';

interface EulerGovernorProps {
  eulerState: EulerState;
  onPhaseChange: (deg: number) => void;
  onModeToggle: (mode: 'auto' | 'manual') => void;
}

export const EulerGovernor: React.FC<EulerGovernorProps> = ({
  eulerState,
  onPhaseChange,
  onModeToggle,
}) => {
  const { thetaDeg, thetaRad, cosTheta, sinTheta, mode } = eulerState;

  // Center coordinates for 240x240 SVG
  const cx = 120;
  const cy = 120;
  const radius = 80;

  // In standard math: x = r*cos(theta), y = r*sin(theta)
  // In SVG coords (y inverted): px = cx + r*cos(rad), py = cy - r*sin(rad)
  const px = cx + radius * Math.cos(thetaRad);
  const py = cy - radius * Math.sin(thetaRad);

  // Projections
  const projRealX = px;
  const projRealY = cy;
  const projImagX = cx;
  const projImagY = py;

  const presets = [
    { label: '0° Pure Real', value: 0, desc: 'Empirical Data Focus (News/Finance/Sports)' },
    { label: '45° Harmonized', value: 45, desc: 'Euler Equilibrium (Balanced Synthesis)' },
    { label: '90° Pure Imag', value: 90, desc: 'Abstract/Intent Focus (Academic/Shopping)' },
    { label: '180° Euler Identity', value: 180, desc: 'e^{iπ} + 1 = 0 (Antipodal Inversion)' },
    { label: '270° Negative Imag', value: 270, desc: 'Counter-Hypothesis & Stress Testing' },
  ];

  return (
    <div className="bg-slate-900/90 border border-cyan-500/30 rounded-xl p-5 shadow-xl backdrop-blur-md relative overflow-hidden flex flex-col justify-between">
      {/* Background glowing aura */}
      <div className="absolute -top-12 -right-12 w-48 h-48 bg-cyan-500/10 rounded-full blur-3xl pointer-events-none" />

      {/* Header */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <div className="p-2 bg-cyan-500/10 border border-cyan-500/30 rounded-lg text-cyan-400">
              <Compass className="w-5 h-5 animate-spin-slow" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                The Governor: Euler's Identity
                <span className="text-xs px-2 py-0.5 rounded-full bg-cyan-950 border border-cyan-500/40 text-cyan-300 font-mono">
                  e^{`{iθ}`}
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                API Orchestrator bridging empirical streaming & abstract reasoning
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 bg-slate-950/80 p-1 rounded-lg border border-slate-800">
            <button
              onClick={() => onModeToggle('auto')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-all ${
                mode === 'auto'
                  ? 'bg-cyan-500 text-slate-950 font-bold shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Auto Phase
            </button>
            <button
              onClick={() => onModeToggle('manual')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-all ${
                mode === 'manual'
                  ? 'bg-cyan-500 text-slate-950 font-bold shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Manual
            </button>
          </div>
        </div>

        {/* Mathematical Formula Banner */}
        <div className="bg-slate-950/70 border border-slate-800/80 rounded-lg p-3 font-mono text-xs flex items-center justify-between mb-4">
          <div className="text-cyan-300 flex items-center gap-1.5 font-semibold">
            <span>e^{`{i(${thetaDeg}°)}`}</span>
            <span className="text-slate-500">=</span>
            <span className="text-emerald-400">cos({thetaDeg}°)</span>
            <span className="text-slate-500">+</span>
            <span className="text-purple-400">i·sin({thetaDeg}°)</span>
          </div>
          <div className="text-slate-400 text-right">
            <span className="text-emerald-400 font-bold">{cosTheta}</span>
            <span className="text-slate-500"> + </span>
            <span className="text-purple-400 font-bold">{sinTheta} i</span>
          </div>
        </div>

        {/* Interactive Complex Plane Phasor Visualizer */}
        <div className="flex flex-col sm:flex-row items-center gap-6 justify-center my-2">
          {/* SVG Complex Plane */}
          <div className="relative">
            <svg width={240} height={240} className="overflow-visible select-none">
              <defs>
                <radialGradient id="unitCircleGlow" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.05" />
                  <stop offset="100%" stopColor="#06b6d4" stopOpacity="0.15" />
                </radialGradient>
                <linearGradient id="phasorGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#06b6d4" />
                  <stop offset="100%" stopColor="#a855f7" />
                </linearGradient>
              </defs>

              {/* Background grid markings */}
              <circle cx={cx} cy={cy} r={radius} fill="url(#unitCircleGlow)" stroke="#334155" strokeWidth="1.5" strokeDasharray="3 3" />
              <circle cx={cx} cy={cy} r={radius * 0.5} fill="none" stroke="#1e293b" strokeWidth="1" />

              {/* Real Axis (Horizontal) */}
              <line x1={20} y1={cy} x2={220} y2={cy} stroke="#475569" strokeWidth="1.5" />
              <text x={225} y={cy + 4} fill="#10b981" fontSize="10" fontFamily="monospace" fontWeight="bold">Re (cos)</text>
              <text x={10} y={cy + 4} fill="#64748b" fontSize="9" fontFamily="monospace">-1</text>
              <text x={205} y={cy + 14} fill="#64748b" fontSize="9" fontFamily="monospace">+1</text>

              {/* Imaginary Axis (Vertical) */}
              <line x1={cx} y1={20} x2={cx} y2={220} stroke="#475569" strokeWidth="1.5" />
              <text x={cx - 24} y={16} fill="#c084fc" fontSize="10" fontFamily="monospace" fontWeight="bold">Im (i·sin)</text>
              <text x={cx + 6} y={30} fill="#64748b" fontSize="9" fontFamily="monospace">+i</text>
              <text x={cx + 6} y={215} fill="#64748b" fontSize="9" fontFamily="monospace">-i</text>

              {/* Real Projection (Green segment on horizontal axis) */}
              <line x1={cx} y1={cy} x2={projRealX} y2={cy} stroke="#10b981" strokeWidth="3" strokeLinecap="round" />
              <line x1={px} y1={py} x2={projRealX} y2={cy} stroke="#10b981" strokeWidth="1" strokeDasharray="2 2" opacity="0.6" />

              {/* Imaginary Projection (Purple segment on vertical axis) */}
              <line x1={cx} y1={cy} x2={cx} y2={projImagY} stroke="#a855f7" strokeWidth="3" strokeLinecap="round" />
              <line x1={px} y1={py} x2={cx} y2={projImagY} stroke="#a855f7" strokeWidth="1" strokeDasharray="2 2" opacity="0.6" />

              {/* Angle Arc */}
              {thetaDeg !== 0 && (
                <path
                  d={`M ${cx + 25} ${cy} A 25 25 0 ${thetaDeg > 180 ? 1 : 0} 0 ${
                    cx + 25 * Math.cos(thetaRad)
                  } ${cy - 25 * Math.sin(thetaRad)}`}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="1.5"
                />
              )}

              {/* Euler Phasor Vector */}
              <line
                x1={cx}
                y1={cy}
                x2={px}
                y2={py}
                stroke="url(#phasorGrad)"
                strokeWidth="2.5"
                strokeLinecap="round"
              />

              {/* Phasor Tip Pointer */}
              <circle cx={px} cy={py} r="5" fill="#38bdf8" stroke="#ffffff" strokeWidth="2" className="animate-pulse" />
              
              {/* Origin Center Point */}
              <circle cx={cx} cy={cy} r="3" fill="#94a3b8" />
            </svg>
            <div className="text-center mt-1">
              <span className="text-[11px] font-mono text-cyan-400 bg-slate-950/80 px-2 py-0.5 rounded border border-cyan-900">
                θ = {thetaDeg}° ({(thetaRad).toFixed(2)} rad)
              </span>
            </div>
          </div>

          {/* Component Metrics & Stream Weights */}
          <div className="flex-1 w-full space-y-3">
            {/* Real Axis Weight Gauge */}
            <div className="bg-slate-950/60 p-3 rounded-lg border border-emerald-950/80">
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="text-emerald-400 font-semibold flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5" />
                  Real Axis (cos θ): {Math.round(Math.abs(cosTheta) * 100)}%
                </span>
                <span className="text-slate-400 font-mono text-[11px]">
                  Factual Ingestion
                </span>
              </div>
              <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                <div
                  className="bg-emerald-500 h-full transition-all duration-300 rounded-full"
                  style={{ width: `${Math.min(100, Math.max(0, (cosTheta + 1) * 50))}%` }}
                />
              </div>
              <p className="text-[11px] text-slate-400 mt-1">
                Routes hard-data feeds: <strong>Finance Tickers</strong>, <strong>Global News</strong>, <strong>Live Sports</strong>.
              </p>
            </div>

            {/* Imaginary Axis Weight Gauge */}
            <div className="bg-slate-950/60 p-3 rounded-lg border border-purple-950/80">
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="text-purple-400 font-semibold flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  Imaginary Axis (sin θ): {Math.round(Math.abs(sinTheta) * 100)}%
                </span>
                <span className="text-slate-400 font-mono text-[11px]">
                  Abstract / Intent
                </span>
              </div>
              <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                <div
                  className="bg-purple-500 h-full transition-all duration-300 rounded-full"
                  style={{ width: `${Math.min(100, Math.max(0, (sinTheta + 1) * 50))}%` }}
                />
              </div>
              <p className="text-[11px] text-slate-400 mt-1">
                Routes reasoning feeds: <strong>Academic Papers</strong>, <strong>Shopping Synthesis</strong>, <strong>Hypotheses</strong>.
              </p>
            </div>

            {/* Governor Modulation Summary */}
            <div className="bg-cyan-950/30 border border-cyan-800/40 rounded-lg p-2.5 text-xs text-slate-300 flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold text-cyan-300">Phase Modulation State: </span>
                {thetaDeg < 25 || thetaDeg > 335 ? (
                  <span>Dominant Real mode. Prioritizing verifiable statistics, raw ticker ticks, and direct news facts.</span>
                ) : thetaDeg >= 65 && thetaDeg <= 115 ? (
                  <span>Dominant Imaginary mode. Prioritizing conceptual models, theoretical frameworks, and consumer intent synthesis.</span>
                ) : (
                  <span>Harmonized Euler mode. Balancing quantitative grounding with creative strategic synthesis.</span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Preset Buttons & Slider */}
      <div className="mt-4 pt-3 border-t border-slate-800">
        <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
          <span>Manual Phase Modulation (θ)</span>
          <span className="font-mono text-cyan-300 font-semibold">{thetaDeg}°</span>
        </div>

        <input
          type="range"
          min="0"
          max="360"
          value={thetaDeg}
          onChange={(e) => {
            onPhaseChange(parseInt(e.target.value, 10));
            if (mode === 'auto') onModeToggle('manual');
          }}
          className="w-full accent-cyan-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg mb-3"
        />

        <div className="flex flex-wrap gap-1.5">
          {presets.map((preset) => (
            <button
              key={preset.value}
              onClick={() => {
                onPhaseChange(preset.value);
                if (mode === 'auto') onModeToggle('manual');
              }}
              title={preset.desc}
              className={`text-[11px] px-2 py-1 rounded transition-colors ${
                thetaDeg === preset.value
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/50 font-semibold'
                  : 'bg-slate-950 text-slate-400 hover:text-slate-200 border border-slate-800'
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
