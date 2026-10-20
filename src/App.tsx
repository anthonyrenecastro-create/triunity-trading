/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import {
  EulerState,
  ParabolaParams,
  FeedsData,
  L1Message,
  L2Summary,
  L3Fact,
} from './types/triunity';
import { EulerGovernor } from './components/EulerGovernor';
import { ParabolicBridge } from './components/ParabolicBridge';
import { FeedsMonitor } from './components/FeedsMonitor';
import { ChatSorterMemory } from './components/ChatSorterMemory';
import { TriunityChat } from './components/TriunityChat';
import { FinanceVolatilityChart } from './components/FinanceVolatilityChart';
import { ArchitectureModal } from './components/ArchitectureModal';
import { DeskConsole } from './components/console/DeskConsole';
import { getApiToken } from './lib/api';
import {
  MessageSquare,
  Sliders,
  Compass,
  Radio,
  Database,
  Info,
  Layers,
  ChevronRight,
  Sparkles,
  TrendingUp,
  CandlestickChart,
} from 'lucide-react';

// When desk API authentication is configured, the chat/memory endpoints
// require the same bearer token the desk console stores (localStorage).
// Open endpoints (/api/health, /api/feeds) ignore the header.
function authHeaders(): Record<string, string> {
  const token = getApiToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export default function App() {
  // 1. Euler Governor State: e^{ix} = cos(x) + i*sin(x)
  const [eulerState, setEulerState] = useState<EulerState>({
    thetaDeg: 45,
    thetaRad: (45 * Math.PI) / 180,
    cosTheta: 0.707,
    sinTheta: 0.707,
    mode: 'auto',
    equation: 'e^{i(45°)} = 0.707 + 0.707i',
  });

  // 2. Parabolic Bridge Parameters: (x-h)^2 = 4p(y-k) & (y-k)^2 = 4p(x-h)
  const [parabolaParams, setParabolaParams] = useState<ParabolaParams>({
    h: 0,
    k: 0,
    p: 2.5,
  });

  // 3. Five Continuous Feeds State
  const [feeds, setFeeds] = useState<FeedsData>({
    finance: [
      { symbol: 'BTC/USD', price: 92450.0, change24h: 3.42, volume: '$42.1B', status: 'Bullish Continuation' },
      { symbol: 'ETH/USD', price: 3410.5, change24h: -0.85, volume: '$18.4B', status: 'Consolidation' },
      { symbol: 'SPY', price: 592.8, change24h: 0.45, volume: '$68.2B', status: 'All-Time Range' },
      { symbol: 'NVDA', price: 148.2, change24h: 2.15, volume: '$31.5B', status: 'Momentum Breakout' },
      { symbol: '10Y-YIELD', price: 4.38, change24h: 0.04, volume: 'Treasury', status: 'Elevated' },
    ],
    news: [
      { id: 'n-1', headline: 'Global Semiconductor Alliance Announces Next-Gen Optical Interconnect Standard', region: 'Global', sector: 'Hardware/Tech', impact: 'High', time: '12m ago' },
      { id: 'n-2', headline: 'Central Banks Formalize Cross-Border Instant Liquidity Rail Architecture', region: 'Europe/Americas', sector: 'Macroeconomics', impact: 'High', time: '28m ago' },
      { id: 'n-3', headline: 'Breakthrough Solid-State Battery Chemistry Reaches 850 Wh/L in Industrial Pilot', region: 'Asia-Pacific', sector: 'Energy & Mobility', impact: 'Medium', time: '1h ago' },
    ],
    sports: [
      { id: 's-1', event: 'UCL Quarter-Final: Real Madrid vs Man City', score: '2 - 2 (78\')', prediction: 'City 54% win prob on expected goals (xG 2.4 vs 1.8)', momentum: 'High Press Madrid', status: 'Live 2nd Half' },
      { id: 's-2', event: 'NBA Finals Rematch: Celtics vs Nuggets', score: '108 - 104 (Q4 2:14)', prediction: 'Celtics 78% win probability given defensive rating', momentum: 'Boston Clutch Runs', status: 'Live Q4' },
      { id: 's-3', event: 'Formula 1 Monaco GP Qualifying', score: 'P1: LEC 1:10.270', prediction: 'Pole position retention probability at Monaco: 84%', momentum: 'Track temp dropping', status: 'Q3 Finished' },
    ],
    academic: [
      { id: 'a-1', title: 'Deep Parabolic Focusing in Continuous Attention Networks', field: 'Machine Learning', arxiv: 'arXiv:2604.09812', keyFinding: 'Collimated focal routing achieves O(N log N) inference with reduced hallucination' },
      { id: 'a-2', title: 'Euler Phase Modulations in Multi-Agent Consensus Protocols', field: 'Complex Systems', arxiv: 'arXiv:2603.11029', keyFinding: 'Orthogonal real-imaginary decomposition guarantees bounded oscillations in noisy feeds' },
      { id: 'a-3', title: 'Non-Euclidean Memory Sorters for High-Dimensional Entity Graphs', field: 'Knowledge Representation', arxiv: 'arXiv:2602.04551', keyFinding: 'Dynamic L1/L2/L3 hierarchical caching reduces memory drift by 74%' },
    ],
    shopping: [
      { id: 'p-1', item: 'Ultra-Wide OLED 49" Curvature Monitor', amazonPrice: 1199, bestBuyPrice: 1249, bhPrice: 1149, sentiment: '94% Positive (Peak contrast, anti-glare praised)', valueScore: 9.1 },
      { id: 'p-2', item: 'Workstation RTX 5090 32GB AI Rig', amazonPrice: 2899, bestBuyPrice: 2799, bhPrice: 2749, sentiment: '88% Positive (Enthusiast demand, limited supply)', valueScore: 8.7 },
      { id: 'p-3', item: 'Noise-Cancelling Studio Reference Headphones', amazonPrice: 348, bestBuyPrice: 379, bhPrice: 329, sentiment: '96% Positive (Exceptional flat curve reproduction)', valueScore: 9.4 },
    ],
  });

  // 4. ChatSorter Memory Interface State
  const [l1Buffer, setL1Buffer] = useState<L1Message[]>([]);
  const [l2Summaries, setL2Summaries] = useState<L2Summary[]>([]);
  const [l3Facts, setL3Facts] = useState<L3Fact[]>([]);
  const [chatMessages, setChatMessages] = useState<L1Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasGeminiKey, setHasGeminiKey] = useState(false);

  // View state: 'chat' (conversational view) vs 'instruments' (inspect backend math)
  // vs 'desk' (Phase 8 operations console for the trading desk)
  const [activeTab, setActiveTab] = useState<'chat' | 'instruments' | 'feeds' | 'memory' | 'desk'>('chat');
  const [isModalOpen, setIsModalOpen] = useState(false);

  // Fetch initial system status
  useEffect(() => {
    const fetchStatus = async () => {
      try {
        const [healthRes, feedsRes, memRes] = await Promise.all([
          fetch('/api/health'),
          fetch('/api/feeds'),
          fetch('/api/memory', { headers: authHeaders() }),
        ]);

        if (healthRes.ok) {
          const hData = await healthRes.json();
          setHasGeminiKey(hData.hasKey);
        }

        if (feedsRes.ok) {
          const fData = await feedsRes.json();
          if (fData.feeds) setFeeds(fData.feeds);
        }

        if (memRes.ok) {
          const mData = await memRes.json();
          if (mData.l1Buffer) setL1Buffer(mData.l1Buffer);
          if (mData.l2Summaries) setL2Summaries(mData.l2Summaries);
          if (mData.l3Facts) setL3Facts(mData.l3Facts);
        }
      } catch (e) {
        console.warn('Initial server state fetch:', e);
      }
    };

    fetchStatus();

    // Periodic feed refresh
    const interval = setInterval(async () => {
      try {
        const res = await fetch('/api/feeds');
        if (res.ok) {
          const data = await res.json();
          if (data.feeds) setFeeds(data.feeds);
        }
      } catch (_) {}
    }, 5000);

    return () => clearInterval(interval);
  }, []);

  // Update Euler Phase handler
  const handlePhaseChange = (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    const cosVal = Math.round(Math.cos(rad) * 1000) / 1000;
    const sinVal = Math.round(Math.sin(rad) * 1000) / 1000;

    setEulerState({
      thetaDeg: deg,
      thetaRad: rad,
      cosTheta: cosVal,
      sinTheta: sinVal,
      mode: 'manual',
      equation: `e^{i(${deg}°)} = ${cosVal} + ${sinVal}i`,
    });
  };

  const handleModeToggle = (mode: 'auto' | 'manual') => {
    setEulerState((prev) => ({ ...prev, mode }));
  };

  // Inject Custom Feed Handler
  const handleInjectFeed = async (type: keyof FeedsData, item: any) => {
    try {
      const res = await fetch('/api/feeds/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ type, item }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.feeds) setFeeds(data.feeds);
        const mRes = await fetch('/api/memory', { headers: authHeaders() });
        if (mRes.ok) {
          const mData = await mRes.json();
          if (mData.l2Summaries) setL2Summaries(mData.l2Summaries);
        }
      }
    } catch (e) {
      console.error('Failed to inject feed:', e);
    }
  };

  // Main Chat Send Handler
  const handleSendMessage = async (promptText: string) => {
    if (!promptText.trim()) return;

    const userMessage: L1Message = {
      id: `msg-${Date.now()}-u`,
      role: 'user',
      content: promptText,
      timestamp: new Date().toISOString(),
      eulerPhase: {
        theta: eulerState.thetaDeg,
        realWeight: eulerState.cosTheta,
        imagWeight: eulerState.sinTheta,
      },
    };

    setChatMessages((prev) => [...prev, userMessage]);
    setIsLoading(true);

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          prompt: promptText,
          manualPhase: eulerState.mode === 'manual' ? eulerState.thetaDeg : undefined,
          focalParams: parabolaParams,
        }),
      });

      if (!res.ok) {
        throw new Error(`Server responded with status ${res.status}`);
      }

      const data = await res.json();

      // Update Euler Governor state if auto modulated
      if (data.telemetry?.eulerGovernor) {
        const eg = data.telemetry.eulerGovernor;
        const rad = (eg.phaseDeg * Math.PI) / 180;
        setEulerState({
          thetaDeg: eg.phaseDeg,
          thetaRad: rad,
          cosTheta: eg.cosTheta,
          sinTheta: eg.sinTheta,
          mode: eg.phaseMode,
          equation: eg.equation,
        });
      }

      const assistantMessage: L1Message = {
        id: `msg-${Date.now()}-a`,
        role: 'assistant',
        content: data.reply,
        timestamp: new Date().toISOString(),
        eulerPhase: {
          theta: data.telemetry?.eulerGovernor?.phaseDeg ?? eulerState.thetaDeg,
          realWeight: data.telemetry?.eulerGovernor?.cosTheta ?? eulerState.cosTheta,
          imagWeight: data.telemetry?.eulerGovernor?.sinTheta ?? eulerState.sinTheta,
        },
        telemetry: data.telemetry,
      };

      setChatMessages((prev) => [...prev, assistantMessage]);

      // Refresh memory buffers
      const memRes = await fetch('/api/memory', { headers: authHeaders() });
      if (memRes.ok) {
        const mData = await memRes.json();
        if (mData.l1Buffer) setL1Buffer(mData.l1Buffer);
        if (mData.l2Summaries) setL2Summaries(mData.l2Summaries);
        if (mData.l3Facts) setL3Facts(mData.l3Facts);
      }
    } catch (err: any) {
      console.error('Chat error:', err);
      const errMsg: L1Message = {
        id: `err-${Date.now()}`,
        role: 'assistant',
        content: `I ran into a temporary issue connecting with the backend streams (${err.message}). Feel free to ask again or check the backend telemetry.`,
        timestamp: new Date().toISOString(),
      };
      setChatMessages((prev) => [...prev, errMsg]);
    }

    setIsLoading(false);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col bg-grid-cyber relative selection:bg-cyan-500/30 selection:text-cyan-200">
      {/* Top Navbar */}
      <header className="sticky top-0 z-40 bg-slate-950/80 backdrop-blur-md border-b border-slate-800/80 px-4 lg:px-8 py-3">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-cyan-500 to-indigo-600 flex items-center justify-center text-white shadow-md shadow-cyan-500/20">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-bold text-slate-100 font-display tracking-wide">
                  Triunity Intelligence
                </h1>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-950/80 border border-cyan-500/30 text-cyan-300 font-mono">
                  e^{`{ix}`} Augmented
                </span>
              </div>
              <p className="text-[11px] text-slate-400 hidden sm:block">
                Conversational Gemini augmented by backend Euler Governor & Dual Parabolas
              </p>
            </div>
          </div>

          {/* Navigation Controls */}
          <div className="flex items-center gap-2">
            <div className="flex items-center bg-slate-900/90 border border-slate-800 rounded-xl p-1 text-xs">
              <button
                onClick={() => setActiveTab('chat')}
                className={`px-3 py-1.5 rounded-lg font-medium transition-all flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'chat'
                    ? 'bg-cyan-500 text-slate-950 font-bold shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Chat</span>
              </button>
              <button
                onClick={() => setActiveTab('instruments')}
                className={`px-3 py-1.5 rounded-lg font-medium transition-all flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'instruments'
                    ? 'bg-cyan-500 text-slate-950 font-bold shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Compass className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Backend Math & Optics</span>
                <span className="sm:hidden">Math</span>
              </button>
              <button
                onClick={() => setActiveTab('feeds')}
                className={`px-3 py-1.5 rounded-lg font-medium transition-all flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'feeds'
                    ? 'bg-cyan-500 text-slate-950 font-bold shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Radio className="w-3.5 h-3.5" />
                <span>5 Feeds</span>
              </button>
              <button
                onClick={() => setActiveTab('memory')}
                className={`px-3 py-1.5 rounded-lg font-medium transition-all flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'memory'
                    ? 'bg-cyan-500 text-slate-950 font-bold shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Database className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Memory</span>
              </button>
              <button
                onClick={() => setActiveTab('desk')}
                className={`px-3 py-1.5 rounded-lg font-medium transition-all flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'desk'
                    ? 'bg-cyan-500 text-slate-950 font-bold shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <CandlestickChart className="w-3.5 h-3.5" />
                <span>Trading Desk</span>
              </button>
            </div>

            <button
              onClick={() => setIsModalOpen(true)}
              className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-cyan-300 transition-colors cursor-pointer"
              title="Mathematical Blueprint Documentation"
            >
              <Info className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main App Body */}
      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6">
        {/* VIEW 1: CONVERSATIONAL CHAT (DEFAULT PRIMARY EXPERIENCE) */}
        {activeTab === 'chat' && (
          <div className="space-y-4">
            <TriunityChat
              messages={chatMessages}
              onSendMessage={handleSendMessage}
              isLoading={isLoading}
              eulerState={eulerState}
              parabolaParams={parabolaParams}
              hasGeminiKey={hasGeminiKey}
            />

            {/* Subtle live market & feed context ticker below chat */}
            <div className="bg-slate-900/60 border border-slate-800/80 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-3 font-mono text-[11px]">
                <span className="flex items-center gap-1.5 text-slate-400">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  Live Feeds:
                </span>
                <span className="text-emerald-400 font-bold">
                  {feeds.finance[0]?.price != null
                    ? `BTC $${feeds.finance[0]!.price!.toLocaleString()} (${feeds.finance[0]!.change24h != null && feeds.finance[0]!.change24h! > 0 ? '+' : ''}${feeds.finance[0]!.change24h ?? '—'}%)`
                    : 'BTC —'}
                </span>
                <span className="text-slate-600 hidden sm:inline">•</span>
                <span className="text-cyan-400 hidden sm:inline">
                  {feeds.finance[3]?.price != null ? `NVDA $${feeds.finance[3]!.price!.toLocaleString()}` : 'NVDA —'}
                </span>
                <span className="text-slate-600 hidden sm:inline">•</span>
                <span className="text-amber-400 hidden sm:inline">
                  {feeds.finance[4]?.price != null ? `10Y ${feeds.finance[4]!.price}%` : '10Y —'}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => setActiveTab('instruments')}
                  className="text-cyan-400 hover:underline flex items-center gap-1 text-[11px] font-medium cursor-pointer"
                >
                  Inspect Euler & Parabolic Bridge Optics
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* VIEW 2: BACKEND MATHEMATICS & OPTICS INSPECTOR */}
        {activeTab === 'instruments' && (
          <div className="space-y-6">
            <div className="bg-slate-900/80 border border-cyan-500/20 rounded-xl p-4 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <Compass className="w-4 h-4 text-cyan-400" />
                  Backend Mathematical Engine & Financial Volatility
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Real-time volatility and mathematical planes operating on the backend to route and focus live data for Gemini synthesis.
                </p>
              </div>
              <button
                onClick={() => setActiveTab('chat')}
                className="px-3 py-1.5 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs rounded-lg transition-colors cursor-pointer"
              >
                Back to Chat →
              </button>
            </div>

            {/* Financial Volatility Real-Time Recharts Component */}
            <FinanceVolatilityChart
              financeFeeds={feeds.finance}
              eulerState={eulerState}
            />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <EulerGovernor
                eulerState={eulerState}
                onPhaseChange={handlePhaseChange}
                onModeToggle={handleModeToggle}
              />
              <ParabolicBridge
                params={parabolaParams}
                onParamsChange={setParabolaParams}
              />
            </div>
          </div>
        )}

        {/* VIEW 3: 5 CONTINUOUS FEEDS */}
        {activeTab === 'feeds' && (
          <div className="space-y-4">
            <FeedsMonitor
              feeds={feeds}
              onInjectFeed={handleInjectFeed}
              onRefresh={async () => {
                const res = await fetch('/api/feeds');
                if (res.ok) {
                  const d = await res.json();
                  if (d.feeds) setFeeds(d.feeds);
                }
              }}
            />
          </div>
        )}

        {/* VIEW 5: TRADING DESK OPERATIONS CONSOLE (PHASE 8) */}
        {activeTab === 'desk' && <DeskConsole />}

        {/* VIEW 4: CHATSORTER 3-TIER MEMORY */}
        {activeTab === 'memory' && (
          <div className="space-y-4">
            <ChatSorterMemory
              l1Buffer={l1Buffer}
              l2Summaries={l2Summaries}
              l3Facts={l3Facts}
              eulerState={eulerState}
              parabolaParams={parabolaParams}
            />
          </div>
        )}
      </main>

      {/* Blueprint Documentation Modal */}
      <ArchitectureModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
      />
    </div>
  );
}
