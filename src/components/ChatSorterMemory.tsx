import React, { useState } from 'react';
import { L1Message, L2Summary, L3Fact, EulerState, ParabolaParams } from '../types/triunity';
import { Database, Search, HardDrive, Cpu, Terminal, CheckCircle2, History, Tag, SlidersHorizontal } from 'lucide-react';

interface ChatSorterMemoryProps {
  l1Buffer: L1Message[];
  l2Summaries: L2Summary[];
  l3Facts: L3Fact[];
  eulerState: EulerState;
  parabolaParams: ParabolaParams;
  onManualPreGenCheck?: (query: string) => Promise<any>;
}

export const ChatSorterMemory: React.FC<ChatSorterMemoryProps> = ({
  l1Buffer,
  l2Summaries,
  l3Facts,
  eulerState,
  parabolaParams,
  onManualPreGenCheck,
}) => {
  const [activeTab, setActiveTab] = useState<'l1' | 'l2' | 'l3' | 'pregen'>('pregen');
  const [testSearchQuery, setTestSearchQuery] = useState('Analyze BTC volatility vs GPU compute demand');
  const [searchResult, setSearchResult] = useState<any>(null);
  const [isSearching, setIsSearching] = useState(false);

  const handleTestSearch = async () => {
    setIsSearching(true);
    try {
      const res = await fetch('/api/chatsorter/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: testSearchQuery, eulerPhase: eulerState }),
      });
      const data = await res.json();
      setSearchResult(data);
    } catch (err) {
      console.error('ChatSorter search error:', err);
    }
    setIsSearching(false);
  };

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-5 shadow-xl backdrop-blur-md flex flex-col justify-between">
      <div>
        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="p-2 bg-indigo-500/10 border border-indigo-500/30 rounded-lg text-indigo-400">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                ChatSorter API Memory Interface
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-indigo-950/80 border border-indigo-500/40 text-indigo-300 font-mono">
                  3-Layer Cognitive Cache
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                Continuous entity extraction, delta tracking, and pre-generation verification
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 text-xs font-mono">
            <span className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-slate-300">
              L1: <strong className="text-cyan-400">{l1Buffer.length}/10</strong>
            </span>
            <span className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-slate-300">
              L2: <strong className="text-amber-400">{l2Summaries.length}</strong>
            </span>
            <span className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-slate-300">
              L3: <strong className="text-emerald-400">{l3Facts.length}</strong>
            </span>
          </div>
        </div>

        {/* Tab Switcher */}
        <div className="grid grid-cols-4 gap-1.5 p-1 bg-slate-950/80 rounded-lg border border-slate-800 mb-4 text-xs">
          <button
            onClick={() => setActiveTab('pregen')}
            className={`py-1.5 px-2 rounded-md font-medium transition-all flex items-center justify-center gap-1.5 ${
              activeTab === 'pregen'
                ? 'bg-indigo-600 text-white font-semibold shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            Pre-Gen Check
          </button>
          <button
            onClick={() => setActiveTab('l1')}
            className={`py-1.5 px-2 rounded-md font-medium transition-all flex items-center justify-center gap-1.5 ${
              activeTab === 'l1'
                ? 'bg-cyan-600 text-white font-semibold shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5" />
            L1 Buffer (10)
          </button>
          <button
            onClick={() => setActiveTab('l2')}
            className={`py-1.5 px-2 rounded-md font-medium transition-all flex items-center justify-center gap-1.5 ${
              activeTab === 'l2'
                ? 'bg-amber-600 text-white font-semibold shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            L2 Summaries
          </button>
          <button
            onClick={() => setActiveTab('l3')}
            className={`py-1.5 px-2 rounded-md font-medium transition-all flex items-center justify-center gap-1.5 ${
              activeTab === 'l3'
                ? 'bg-emerald-600 text-white font-semibold shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Tag className="w-3.5 h-3.5" />
            L3 Permanent
          </button>
        </div>

        {/* TAB 1: PRE-GENERATION CHECK */}
        {activeTab === 'pregen' && (
          <div className="space-y-3">
            <div className="bg-slate-950/70 p-3 rounded-lg border border-indigo-950/80">
              <div className="flex items-center justify-between text-xs mb-2">
                <span className="font-semibold text-indigo-300 flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5" />
                  Simulate ChatSorter POST /search Inspection
                </span>
                <span className="text-[10px] text-emerald-400 bg-emerald-950/60 px-2 py-0.5 rounded border border-emerald-900 font-mono">
                  Active Security Gate
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mb-2.5">
                Before Gemini generates any token, ChatSorter simulates a <code className="text-cyan-300">POST /search</code> call, cross-referencing L3 permanent facts with incoming Parabolic feeds under Euler Governor routing to eliminate hallucination.
              </p>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={testSearchQuery}
                  onChange={(e) => setTestSearchQuery(e.target.value)}
                  placeholder="Enter test prompt to audit memory banks..."
                  className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500 font-mono"
                />
                <button
                  onClick={handleTestSearch}
                  disabled={isSearching}
                  className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5"
                >
                  <Search className="w-3.5 h-3.5" />
                  {isSearching ? 'Auditing...' : 'Run Audit'}
                </button>
              </div>
            </div>

            {/* Display Pre-Gen Check Telemetry */}
            <div className="bg-slate-950/90 rounded-lg border border-slate-800 p-3 font-mono text-xs">
              <div className="flex items-center justify-between text-[11px] pb-2 border-b border-slate-800 text-slate-400">
                <span>Protocol: POST /api/chatsorter/search</span>
                <span className="text-emerald-400 font-bold">Status: VERIFIED_READY</span>
              </div>

              <div className="grid grid-cols-2 gap-3 mt-2 text-[11px]">
                <div>
                  <span className="text-slate-500 block">Euler Phase Modulation:</span>
                  <span className="text-cyan-300 font-bold">
                    θ = {eulerState.thetaDeg}° (cos: {eulerState.cosTheta}, sin: {eulerState.sinTheta})
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Dual Parabola Convergence:</span>
                  <span className="text-amber-300 font-bold">
                    V({parabolaParams.h}, {(parabolaParams.k + parabolaParams.p).toFixed(1)}) • H({(parabolaParams.h + parabolaParams.p).toFixed(1)}, {parabolaParams.k})
                  </span>
                </div>
              </div>

              {searchResult && (
                <div className="mt-3 pt-2 border-t border-slate-800 space-y-2">
                  <div className="text-[11px] text-indigo-300 font-semibold flex items-center justify-between">
                    <span>Retrieved L3 Fact Matches ({searchResult.retrievedFacts?.length || 0}):</span>
                    <span className="text-slate-400 text-[10px]">Latency: {searchResult.telemetry?.searchLatencyMs}ms</span>
                  </div>
                  <div className="max-h-28 overflow-y-auto space-y-1.5 pr-1">
                    {searchResult.retrievedFacts?.slice(0, 3).map((f: any) => (
                      <div key={f.id} className="bg-slate-900/80 p-2 rounded border border-slate-800 flex items-center justify-between">
                        <div>
                          <span className="text-cyan-300 font-bold mr-2">[{f.category.toUpperCase()}] {f.key}</span>
                          <span className="text-slate-400 text-[10px]">{f.value.slice(0, 50)}...</span>
                        </div>
                        <span className="text-emerald-400 font-bold">{(f.relevanceScore * 100).toFixed(0)}%</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: L1 BUFFER (SLIDING 10-SLOT WINDOW) */}
        {activeTab === 'l1' && (
          <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
            <div className="text-[11px] text-slate-400 flex items-center justify-between mb-1">
              <span>Immediate Conversational Awareness Window</span>
              <span className="font-mono text-cyan-400">Strict Capacity: 10 Turns</span>
            </div>
            {l1Buffer.length === 0 ? (
              <div className="text-center py-8 text-xs text-slate-500">
                L1 buffer is empty. Send a message to start conversational buffering.
              </div>
            ) : (
              l1Buffer.slice(-10).map((msg, idx) => (
                <div
                  key={msg.id}
                  className={`p-2.5 rounded-lg border text-xs font-sans ${
                    msg.role === 'user'
                      ? 'bg-slate-950/80 border-cyan-900/50 text-slate-200'
                      : 'bg-indigo-950/30 border-indigo-900/50 text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1 font-mono text-[10px]">
                    <span className={`font-bold ${msg.role === 'user' ? 'text-cyan-400' : 'text-indigo-400'}`}>
                      SLOT {idx + 1}/10 • [{msg.role.toUpperCase()}]
                    </span>
                    {msg.eulerPhase && (
                      <span className="text-slate-400">
                        θ = {msg.eulerPhase.theta}°
                      </span>
                    )}
                  </div>
                  <p className="line-clamp-2 text-slate-300 text-[11px]">{msg.content}</p>
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 3: L2 DYNAMIC SUMMARIES & DELTAS */}
        {activeTab === 'l2' && (
          <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
            <div className="text-[11px] text-slate-400 flex items-center justify-between mb-1">
              <span>Periodic Compression & Feed Delta Ledger</span>
              <span className="font-mono text-amber-400">{l2Summaries.length} Records</span>
            </div>
            {l2Summaries.map((summary) => (
              <div key={summary.id} className="bg-slate-950/80 border border-slate-800 p-3 rounded-lg text-xs">
                <div className="flex items-center justify-between font-mono text-[10px] text-slate-400 mb-1">
                  <span className="text-amber-400 font-semibold">{summary.id}</span>
                  <span>{new Date(summary.timestamp).toLocaleTimeString()}</span>
                </div>
                <p className="text-slate-300 text-[11px] mb-2">{summary.summary}</p>
                {summary.feedDeltas && summary.feedDeltas.length > 0 && (
                  <div className="bg-slate-900/90 p-1.5 rounded border border-slate-800/80 text-[10px] font-mono text-slate-400">
                    <span className="text-cyan-400 font-bold block mb-0.5">Stream Deltas:</span>
                    {summary.feedDeltas.map((d, i) => (
                      <div key={i}>• {d}</div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* TAB 4: L3 PERMANENT FACTS & WEIGHTS */}
        {activeTab === 'l3' && (
          <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
            <div className="text-[11px] text-slate-400 flex items-center justify-between mb-1">
              <span>Continuously Extracted Entities with Permanent Vector Weights</span>
              <span className="font-mono text-emerald-400">{l3Facts.length} Entities</span>
            </div>
            {l3Facts.map((fact) => (
              <div key={fact.id} className="bg-slate-950/80 border border-slate-800 p-2.5 rounded-lg text-xs">
                <div className="flex items-center justify-between font-mono mb-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-950 border border-emerald-800 text-emerald-300 font-bold">
                      {fact.category.toUpperCase()}
                    </span>
                    <span className="text-slate-200 font-bold">{fact.key}</span>
                  </div>
                  <span className="text-emerald-400 font-bold text-[11px]">Weight: {fact.weight}</span>
                </div>
                <p className="text-[11px] text-slate-400">{fact.value}</p>
                <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden mt-2">
                  <div className="bg-emerald-400 h-full rounded-full" style={{ width: `${fact.weight * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
