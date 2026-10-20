import React, { useState } from 'react';
import { ParabolaParams } from '../types/triunity';
import { Target, Layers, ArrowDownCircle, ArrowRightCircle, Sliders } from 'lucide-react';

interface ParabolicBridgeProps {
  params: ParabolaParams;
  onParamsChange: (newParams: ParabolaParams) => void;
  activeFeedCounts?: { vertical: number; horizontal: number };
}

export const ParabolicBridge: React.FC<ParabolicBridgeProps> = ({
  params,
  onParamsChange,
  activeFeedCounts = { vertical: 3, horizontal: 2 },
}) => {
  const { h, k, p } = params;
  const [activeTab, setActiveTab] = useState<'both' | 'vertical' | 'horizontal'>('both');

  // SVG dimensions
  const width = 360;
  const height = 240;
  const originX = width / 2 + h * 12;
  const originY = height / 2 - k * 12;

  // Scale factor: 1 math unit = 14 svg pixels
  const scale = 14;

  // Vertical Parabola: (x - h)^2 = 4p(y - k) => y = (x - h)^2 / (4p) + k
  // In SVG coords: svgY = originY - [((svgX - originX)/scale)^2 / (4p)] * scale
  // Focal Point: (h, k + p) => svg: (originX, originY - p * scale)
  const vertFocalSvg = { x: originX, y: originY - p * scale };

  // Horizontal Parabola: (y - k)^2 = 4p(x - h) => x = (y - k)^2 / (4p) + h
  // In SVG coords: svgX = originX + [((originY - svgY)/scale)^2 / (4p)] * scale
  // Focal Point: (h + p, k) => svg: (originX + p * scale, originY)
  const horizFocalSvg = { x: originX + p * scale, y: originY };

  // Generate vertical parabolic curve path
  const vertPoints: string[] = [];
  for (let sx = originX - 110; sx <= originX + 110; sx += 4) {
    const mathX = (sx - originX) / scale;
    const mathY = (mathX * mathX) / (4 * p);
    const sy = originY - mathY * scale;
    vertPoints.push(`${sx},${sy}`);
  }
  const vertPathD = `M ${vertPoints.join(' L ')}`;

  // Generate horizontal parabolic curve path
  const horizPoints: string[] = [];
  for (let sy = originY - 80; sy <= originY + 80; sy += 4) {
    const mathY = (originY - sy) / scale;
    const mathX = (mathY * mathY) / (4 * p);
    const sx = originX + mathX * scale;
    horizPoints.push(`${sx},${sy}`);
  }
  const horizPathD = `M ${horizPoints.join(' L ')}`;

  // Ray tracing calculations:
  // For Vertical Parabola, incoming vertical parallel rays from top y=10 down to curve, then reflecting to focal point
  const vertRayXOffsets = [-80, -45, -15, 15, 45, 80];
  const vertRays = vertRayXOffsets.map((dx) => {
    const rayX = originX + dx;
    const mathX = dx / scale;
    const mathY = (mathX * mathX) / (4 * p);
    const hitY = originY - mathY * scale;
    return { startX: rayX, startY: 15, hitX: rayX, hitY, focalX: vertFocalSvg.x, focalY: vertFocalSvg.y };
  });

  // For Horizontal Parabola, incoming horizontal parallel rays from right x=width-15 to curve, reflecting to focal point
  const horizRayYOffsets = [-60, -30, -10, 10, 30, 60];
  const horizRays = horizRayYOffsets.map((dy) => {
    const rayY = originY + dy;
    const mathY = -dy / scale;
    const mathX = (mathY * mathY) / (4 * p);
    const hitX = originX + mathX * scale;
    return { startX: width - 15, startY: rayY, hitX, hitY: rayY, focalX: horizFocalSvg.x, focalY: horizFocalSvg.y };
  });

  return (
    <div className="bg-slate-900/90 border border-emerald-500/30 rounded-xl p-5 shadow-xl backdrop-blur-md relative overflow-hidden flex flex-col justify-between">
      {/* Background glowing aura */}
      <div className="absolute -top-12 -left-12 w-48 h-48 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />

      <div>
        {/* Header */}
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <div className="p-2 bg-emerald-500/10 border border-emerald-500/30 rounded-lg text-emerald-400">
              <Target className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                The Cognitive Bridge: Dual Parabolas
                <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-950 border border-emerald-500/40 text-emerald-300 font-mono">
                  4p Focal Optics
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                Funnels parallel macro & lateral data streams directly into synthesis focal points
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 bg-slate-950/80 p-1 rounded-lg border border-slate-800">
            <button
              onClick={() => setActiveTab('both')}
              className={`px-2 py-1 text-xs rounded transition-colors ${
                activeTab === 'both' ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Dual Bridge
            </button>
            <button
              onClick={() => setActiveTab('vertical')}
              className={`px-2 py-1 text-xs rounded transition-colors ${
                activeTab === 'vertical' ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Vertical
            </button>
            <button
              onClick={() => setActiveTab('horizontal')}
              className={`px-2 py-1 text-xs rounded transition-colors ${
                activeTab === 'horizontal' ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Horizontal
            </button>
          </div>
        </div>

        {/* Formulas display */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-3 text-xs font-mono">
          <div className="bg-slate-950/80 border border-cyan-900/50 p-2.5 rounded-lg flex items-center justify-between">
            <div>
              <div className="text-cyan-400 font-semibold flex items-center gap-1">
                <ArrowDownCircle className="w-3.5 h-3.5" />
                Vertical Ingestion (Macro)
              </div>
              <div className="text-slate-300 text-[11px] mt-0.5">
                (x - {h})² = 4({p})(y - {k})
              </div>
            </div>
            <div className="text-right">
              <span className="text-[10px] text-slate-400 block">Focus (h, k+p)</span>
              <span className="text-cyan-300 font-bold">({h}, {(k + p).toFixed(1)})</span>
            </div>
          </div>

          <div className="bg-slate-950/80 border border-amber-900/50 p-2.5 rounded-lg flex items-center justify-between">
            <div>
              <div className="text-amber-400 font-semibold flex items-center gap-1">
                <ArrowRightCircle className="w-3.5 h-3.5" />
                Horizontal Ingestion (Lateral)
              </div>
              <div className="text-slate-300 text-[11px] mt-0.5">
                (y - {k})² = 4({p})(x - {h})
              </div>
            </div>
            <div className="text-right">
              <span className="text-[10px] text-slate-400 block">Focus (h+p, k)</span>
              <span className="text-amber-300 font-bold">({(h + p).toFixed(1)}, {k})</span>
            </div>
          </div>
        </div>

        {/* Interactive Ray Tracing SVG */}
        <div className="relative bg-slate-950/90 rounded-lg border border-slate-800/80 p-2 overflow-hidden flex justify-center">
          <svg width={width} height={height} className="overflow-visible select-none">
            <defs>
              <pattern id="gridPattern" width="20" height="20" patternUnits="userSpaceOnUse">
                <path d="M 20 0 L 0 0 0 20" fill="none" stroke="rgba(255,255,255,0.03)" strokeWidth="1" />
              </pattern>
              <linearGradient id="vertRayGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.8" />
                <stop offset="100%" stopColor="#06b6d4" stopOpacity="0.3" />
              </linearGradient>
              <linearGradient id="horizRayGrad" x1="100%" y1="0%" x2="0%" y2="0%">
                <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.8" />
                <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.3" />
              </linearGradient>
            </defs>

            {/* Grid */}
            <rect width={width} height={height} fill="url(#gridPattern)" />

            {/* Axes */}
            <line x1={0} y1={originY} x2={width} y2={originY} stroke="#1e293b" strokeWidth="1" strokeDasharray="3 3" />
            <line x1={originX} y1={0} x2={originX} y2={height} stroke="#1e293b" strokeWidth="1" strokeDasharray="3 3" />

            {/* VERTICAL PARABOLA & RAYS (Cyan) */}
            {(activeTab === 'both' || activeTab === 'vertical') && (
              <g id="vertical-collimator">
                {/* Parabolic reflector mirror */}
                <path d={vertPathD} fill="none" stroke="#06b6d4" strokeWidth="2.5" />
                
                {/* Incoming parallel rays & reflected rays into focal point */}
                {vertRays.map((ray, i) => (
                  <g key={`v-ray-${i}`} opacity={0.75}>
                    {/* Incoming parallel vertical ray */}
                    <line x1={ray.startX} y1={ray.startY} x2={ray.hitX} y2={ray.hitY} stroke="#38bdf8" strokeWidth="1.5" strokeDasharray="4 2" />
                    {/* Reflected ray to vertical focal point */}
                    <line x1={ray.hitX} y1={ray.hitY} x2={ray.focalX} y2={ray.focalY} stroke="#06b6d4" strokeWidth="1.5" />
                  </g>
                ))}

                {/* Vertical Focal Point */}
                <circle cx={vertFocalSvg.x} cy={vertFocalSvg.y} r="6" fill="#06b6d4" stroke="#ffffff" strokeWidth="2" className="animate-ping" />
                <circle cx={vertFocalSvg.x} cy={vertFocalSvg.y} r="5" fill="#06b6d4" stroke="#ffffff" strokeWidth="2" />
                <text x={vertFocalSvg.x + 8} y={vertFocalSvg.y - 6} fill="#38bdf8" fontSize="9" fontFamily="monospace" fontWeight="bold">
                  Focus (Macro): News, Finance, Academic
                </text>
              </g>
            )}

            {/* HORIZONTAL PARABOLA & RAYS (Amber) */}
            {(activeTab === 'both' || activeTab === 'horizontal') && (
              <g id="horizontal-collimator">
                {/* Horizontal reflector mirror */}
                <path d={horizPathD} fill="none" stroke="#f59e0b" strokeWidth="2.5" />

                {/* Incoming parallel rays & reflected rays into focal point */}
                {horizRays.map((ray, i) => (
                  <g key={`h-ray-${i}`} opacity={0.75}>
                    {/* Incoming lateral ray */}
                    <line x1={ray.startX} y1={ray.startY} x2={ray.hitX} y2={ray.hitY} stroke="#fbbf24" strokeWidth="1.5" strokeDasharray="4 2" />
                    {/* Reflected ray to horizontal focal point */}
                    <line x1={ray.hitX} y1={ray.hitY} x2={ray.focalX} y2={ray.focalY} stroke="#f59e0b" strokeWidth="1.5" />
                  </g>
                ))}

                {/* Horizontal Focal Point */}
                <circle cx={horizFocalSvg.x} cy={horizFocalSvg.y} r="6" fill="#f59e0b" stroke="#ffffff" strokeWidth="2" className="animate-ping" />
                <circle cx={horizFocalSvg.x} cy={horizFocalSvg.y} r="5" fill="#f59e0b" stroke="#ffffff" strokeWidth="2" />
                <text x={horizFocalSvg.x + 8} y={horizFocalSvg.y + 14} fill="#fbbf24" fontSize="9" fontFamily="monospace" fontWeight="bold">
                  Focus (Lateral): Shopping, Sports, Markets
                </text>
              </g>
            )}

            {/* User Context Coordinate (h, k) - Center Core Intersection */}
            <circle cx={originX} cy={originY} r="4" fill="#a855f7" stroke="#ffffff" strokeWidth="1.5" />
            <text x={originX - 35} y={originY + 14} fill="#c084fc" fontSize="9" fontFamily="monospace">
              User Core (h={h}, k={k})
            </text>
          </svg>
        </div>
      </div>

      {/* Interactive Parameter Sliders */}
      <div className="mt-4 pt-3 border-t border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span className="flex items-center gap-1">
            <Sliders className="w-3.5 h-3.5 text-emerald-400" />
            Focal Aperture Parameter (p)
          </span>
          <span className="font-mono text-emerald-300 font-semibold">{p.toFixed(1)} units</span>
        </div>
        <input
          type="range"
          min="1"
          max="5"
          step="0.5"
          value={p}
          onChange={(e) => onParamsChange({ ...params, p: parseFloat(e.target.value) })}
          className="w-full accent-emerald-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
        />

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <div className="flex justify-between text-slate-400 text-[11px] mb-1">
              <span>Context X-Shift (h)</span>
              <span className="font-mono text-cyan-300">{h}</span>
            </div>
            <input
              type="range"
              min="-4"
              max="4"
              step="1"
              value={h}
              onChange={(e) => onParamsChange({ ...params, h: parseInt(e.target.value, 10) })}
              className="w-full accent-cyan-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
            />
          </div>
          <div>
            <div className="flex justify-between text-slate-400 text-[11px] mb-1">
              <span>Context Y-Shift (k)</span>
              <span className="font-mono text-amber-300">{k}</span>
            </div>
            <input
              type="range"
              min="-4"
              max="4"
              step="1"
              value={k}
              onChange={(e) => onParamsChange({ ...params, k: parseInt(e.target.value, 10) })}
              className="w-full accent-amber-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
