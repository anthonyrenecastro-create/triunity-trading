import React, { useState } from 'react';
import { FeedsData } from '../types/triunity';
import {
  TrendingUp,
  Globe,
  Trophy,
  BookOpen,
  ShoppingBag,
  Plus,
  RefreshCw,
  ExternalLink,
  Zap,
  ArrowUpRight,
  ArrowDownRight,
  Check,
} from 'lucide-react';

interface FeedsMonitorProps {
  feeds: FeedsData;
  onInjectFeed: (type: keyof FeedsData, item: any) => Promise<void>;
  onRefresh: () => void;
}

export const FeedsMonitor: React.FC<FeedsMonitorProps> = ({
  feeds,
  onInjectFeed,
  onRefresh,
}) => {
  const [activeTab, setActiveTab] = useState<keyof FeedsData>('finance');
  const [showInjectModal, setShowInjectModal] = useState(false);
  const [injectType, setInjectType] = useState<keyof FeedsData>('news');
  const [injectData, setInjectData] = useState({
    titleOrHeadline: '',
    symbolOrItem: '',
    valueOrPrice: '',
    details: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [injectedSuccess, setInjectedSuccess] = useState(false);

  const handleInjectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);

    let itemPayload: any = null;
    if (injectType === 'finance') {
      itemPayload = {
        symbol: injectData.symbolOrItem.toUpperCase() || 'CUSTOM/USD',
        price: parseFloat(injectData.valueOrPrice) || 100.0,
        change24h: 5.4,
        volume: '$12.4M',
        status: injectData.details || 'Breakout Injected',
      };
    } else if (injectType === 'news') {
      itemPayload = {
        id: `n-${Date.now()}`,
        headline: injectData.titleOrHeadline || 'Injected Breaking Tech Announcement',
        region: 'Global Macro',
        sector: injectData.details || 'Semiconductors & AI',
        impact: 'High',
        time: 'Just now',
      };
    } else if (injectType === 'sports') {
      itemPayload = {
        id: `s-${Date.now()}`,
        event: injectData.titleOrHeadline || 'Championship Match',
        score: injectData.valueOrPrice || '3 - 2',
        prediction: injectData.details || 'Projected 68% probability of victory',
        momentum: 'High Pace Attack',
        status: 'Injected Live Event',
      };
    } else if (injectType === 'academic') {
      itemPayload = {
        id: `a-${Date.now()}`,
        title: injectData.titleOrHeadline || 'Empirical Study on Parabolic Cognitive Architectures',
        field: injectData.details || 'Computational Neuroscience',
        arxiv: 'arXiv:2610.19842',
        keyFinding: 'Demonstrates 4x signal-to-noise ratio in multi-stream synthesis',
      };
    } else if (injectType === 'shopping') {
      const p = parseFloat(injectData.valueOrPrice) || 499;
      itemPayload = {
        id: `p-${Date.now()}`,
        item: injectData.titleOrHeadline || 'Next-Gen VR Quantum Headset',
        amazonPrice: p,
        bestBuyPrice: p + 30,
        bhPrice: p - 20,
        sentiment: '95% Positive (High performance praise)',
        valueScore: 9.3,
      };
    }

    if (itemPayload) {
      await onInjectFeed(injectType, itemPayload);
      setInjectedSuccess(true);
      setTimeout(() => {
        setInjectedSuccess(false);
        setShowInjectModal(false);
        setInjectData({ titleOrHeadline: '', symbolOrItem: '', valueOrPrice: '', details: '' });
      }, 1000);
    }
    setIsSubmitting(false);
  };

  const tabs: Array<{ key: keyof FeedsData; label: string; icon: React.ReactNode; routing: string; color: string }> = [
    { key: 'finance', label: 'Finance', icon: <TrendingUp className="w-4 h-4" />, routing: 'Vertical Parabola (x-h)²=4p(y-k)', color: 'text-emerald-400 border-emerald-500/30' },
    { key: 'news', label: 'News', icon: <Globe className="w-4 h-4" />, routing: 'Vertical Parabola (x-h)²=4p(y-k)', color: 'text-cyan-400 border-cyan-500/30' },
    { key: 'sports', label: 'Sports', icon: <Trophy className="w-4 h-4" />, routing: 'Horizontal Parabola (y-k)²=4p(x-h)', color: 'text-amber-400 border-amber-500/30' },
    { key: 'academic', label: 'Academic', icon: <BookOpen className="w-4 h-4" />, routing: 'Vertical Parabola (x-h)²=4p(y-k)', color: 'text-indigo-400 border-indigo-500/30' },
    { key: 'shopping', label: 'Shopping', icon: <ShoppingBag className="w-4 h-4" />, routing: 'Horizontal Parabola (y-k)²=4p(x-h)', color: 'text-rose-400 border-rose-500/30' },
  ];

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-5 shadow-xl backdrop-blur-md flex flex-col justify-between">
      <div>
        {/* Header with quick inject & refresh */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="p-2 bg-slate-800 border border-slate-700 rounded-lg text-cyan-400">
              <Zap className="w-5 h-5 text-amber-400 animate-pulse" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                External Feed Ingestion Protocols
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-950/80 border border-emerald-500/40 text-emerald-300 font-mono flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                  Live Continuous
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                Continuous telemetry streams routed through Parabolic focal mirrors
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={onRefresh}
              title="Refresh Feeds"
              className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg transition-colors border border-slate-700"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setShowInjectModal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-slate-950 font-semibold text-xs rounded-lg transition-colors shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              Inject Stream Event
            </button>
          </div>
        </div>

        {/* Feed Tabs */}
        <div className="flex gap-1.5 overflow-x-auto pb-2 border-b border-slate-800 mb-4 scrollbar-none">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap ${
                activeTab === tab.key
                  ? 'bg-slate-800 text-white border border-slate-600 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-950/60'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
              <span className="text-[10px] bg-slate-950 px-1.5 py-0.2 rounded font-mono text-slate-400">
                {feeds[tab.key]?.length || 0}
              </span>
            </button>
          ))}
        </div>

        {/* Current Tab Routing Banner */}
        <div className="text-[11px] font-mono mb-3 px-3 py-1.5 bg-slate-950/70 rounded-md border border-slate-800 text-slate-400 flex items-center justify-between">
          <span className="text-slate-300">
            Routing Destination: <span className="text-cyan-400 font-semibold">{tabs.find(t => t.key === activeTab)?.routing}</span>
          </span>
          <span className="text-emerald-400 text-[10px]">Autonomic Polling Active</span>
        </div>

        {/* Tab Contents */}
        <div className="min-h-[220px] max-h-[300px] overflow-y-auto space-y-2 pr-1">
          {/* FINANCE FEED */}
          {activeTab === 'finance' && (
            <div className="space-y-2">
              {feeds.finance.map((item, idx) => (
                <div
                  key={`fin-${idx}`}
                  className="bg-slate-950/70 border border-slate-800/80 p-3 rounded-lg flex items-center justify-between hover:border-slate-700 transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <span className="w-8 h-8 rounded-lg bg-emerald-950/60 border border-emerald-500/30 text-emerald-400 flex items-center justify-center font-mono font-bold text-xs">
                      {item.symbol.slice(0, 3)}
                    </span>
                    <div>
                      <div className="text-xs font-semibold text-slate-200 font-mono flex items-center gap-2">
                        {item.symbol}
                        <span className="text-[10px] text-slate-400 font-normal">Vol: {item.volume}</span>
                      </div>
                      <div className="text-[11px] text-slate-400">{item.status}</div>
                    </div>
                  </div>

                  <div className="text-right font-mono">
                    {item.price !== null ? (
                      <>
                        <div className="text-xs font-bold text-slate-100">
                          ${item.price.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </div>
                        {item.change24h !== null && (
                          <div
                            className={`text-[11px] flex items-center justify-end gap-0.5 ${
                              item.change24h >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {item.change24h >= 0 ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownRight className="w-3 h-3" />}
                            {item.change24h > 0 ? '+' : ''}{item.change24h}%
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="text-[11px] font-semibold text-amber-400">UNAVAILABLE</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* NEWS FEED */}
          {activeTab === 'news' && (
            <div className="space-y-2">
              {feeds.news.map((item) => (
                <div
                  key={item.id}
                  className="bg-slate-950/70 border border-slate-800/80 p-3 rounded-lg hover:border-slate-700 transition-colors"
                >
                  <div className="flex items-center justify-between text-[11px] mb-1.5">
                    <span className="px-2 py-0.5 rounded bg-cyan-950/80 text-cyan-300 font-medium border border-cyan-800/50">
                      {item.sector}
                    </span>
                    <div className="flex items-center gap-2 text-slate-400">
                      <span>{item.region}</span>
                      <span>•</span>
                      <span>{item.time}</span>
                    </div>
                  </div>
                  <h3 className="text-xs font-medium text-slate-200 leading-snug">
                    {item.headline}
                  </h3>
                  <div className="mt-2 flex items-center gap-2 text-[10px]">
                    <span className="text-slate-400">Parabolic Collimation:</span>
                    <span className="font-mono text-cyan-400 font-semibold">Macro Ray Matrix</span>
                    <span className={`px-1.5 py-0.2 rounded font-bold ${
                      item.impact === 'High' ? 'bg-rose-950 text-rose-300' : 'bg-slate-800 text-slate-300'
                    }`}>
                      {item.impact} Impact
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* SPORTS FEED */}
          {activeTab === 'sports' && (
            <div className="space-y-2">
              {feeds.sports.map((item) => (
                <div
                  key={item.id}
                  className="bg-slate-950/70 border border-slate-800/80 p-3 rounded-lg hover:border-slate-700 transition-colors"
                >
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-semibold text-slate-200">{item.event}</span>
                    <span className="font-mono font-bold text-amber-400 bg-amber-950/60 px-2 py-0.5 rounded border border-amber-900/40">
                      {item.score}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-300 mt-1 flex items-center gap-1.5">
                    <span className="text-slate-500 font-semibold">Predictive Model:</span>
                    <span className="text-slate-300">{item.prediction}</span>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[10px] text-slate-400 font-mono">
                    <span>Momentum: <strong className="text-amber-300">{item.momentum}</strong></span>
                    <span className="text-emerald-400">{item.status}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* ACADEMIC FEED */}
          {activeTab === 'academic' && (
            <div className="space-y-2">
              {feeds.academic.map((item) => (
                <div
                  key={item.id}
                  className="bg-slate-950/70 border border-slate-800/80 p-3 rounded-lg hover:border-slate-700 transition-colors"
                >
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <span className="text-indigo-400 font-mono font-medium">{item.arxiv}</span>
                    <span className="text-slate-400">{item.field}</span>
                  </div>
                  <h3 className="text-xs font-semibold text-slate-200">{item.title}</h3>
                  <p className="text-[11px] text-slate-300 mt-1 bg-slate-900/60 p-2 rounded border border-slate-800 font-sans">
                    <strong className="text-indigo-300">Key Finding:</strong> {item.keyFinding}
                  </p>
                </div>
              ))}
            </div>
          )}

          {/* SHOPPING FEED */}
          {activeTab === 'shopping' && (
            <div className="space-y-2">
              {feeds.shopping.map((item) => (
                <div
                  key={item.id}
                  className="bg-slate-950/70 border border-slate-800/80 p-3 rounded-lg hover:border-slate-700 transition-colors"
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <h3 className="text-xs font-semibold text-slate-200">{item.item}</h3>
                    <span className="text-[11px] font-mono text-rose-300 bg-rose-950/60 px-2 py-0.5 rounded border border-rose-900/50">
                      Value: {item.valueScore}/10
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center text-xs font-mono bg-slate-900/60 p-2 rounded border border-slate-800 mb-2">
                    <div>
                      <span className="text-[10px] text-slate-500 block">Amazon</span>
                      <span className="text-slate-200 font-bold">${item.amazonPrice}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 block">Best Buy</span>
                      <span className="text-slate-200 font-bold">${item.bestBuyPrice}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 block">B&H Photo</span>
                      <span className="text-emerald-400 font-bold">${item.bhPrice}</span>
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    <strong className="text-slate-300">Sentiment Analysis:</strong> {item.sentiment}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Modal for Custom Ingestion */}
      {showInjectModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl max-w-md w-full p-5 shadow-2xl relative">
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2 mb-3">
              <Plus className="w-4 h-4 text-cyan-400" />
              Inject Continuous Stream Event
            </h3>

            <p className="text-xs text-slate-400 mb-4">
              Manually inject telemetry into the Triunity stream. This will update the parabolic focal points and log an L2 delta summary in ChatSorter.
            </p>

            <form onSubmit={handleInjectSubmit} className="space-y-3">
              <div>
                <label className="text-[11px] font-medium text-slate-300 block mb-1">Target Feed</label>
                <select
                  value={injectType}
                  onChange={(e) => setInjectType(e.target.value as keyof FeedsData)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
                >
                  <option value="news">News (Vertical Macro Focus)</option>
                  <option value="finance">Finance (Ticker / Macro Trend)</option>
                  <option value="sports">Sports (Live Score & Predictive)</option>
                  <option value="academic">Academic (Peer-Reviewed Paper)</option>
                  <option value="shopping">Shopping (Cross-Market Differential)</option>
                </select>
              </div>

              <div>
                <label className="text-[11px] font-medium text-slate-300 block mb-1">Headline / Item / Title</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. AI Quantum Compute Breakthrough announced"
                  value={injectData.titleOrHeadline}
                  onChange={(e) => setInjectData({ ...injectData, titleOrHeadline: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] font-medium text-slate-300 block mb-1">Symbol / Entity (Optional)</label>
                  <input
                    type="text"
                    placeholder="e.g. QNTM / AAPL"
                    value={injectData.symbolOrItem}
                    onChange={(e) => setInjectData({ ...injectData, symbolOrItem: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-slate-300 block mb-1">Value / Price / Score</label>
                  <input
                    type="text"
                    placeholder="e.g. 142.50 or 4 - 1"
                    value={injectData.valueOrPrice}
                    onChange={(e) => setInjectData({ ...injectData, valueOrPrice: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              <div>
                <label className="text-[11px] font-medium text-slate-300 block mb-1">Key Context / Sector / Finding</label>
                <textarea
                  rows={2}
                  placeholder="Additional context or finding to route through parabola"
                  value={injectData.details}
                  onChange={(e) => setInjectData({ ...injectData, details: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowInjectModal(false)}
                  className="px-3 py-1.5 text-xs text-slate-400 hover:text-slate-200 rounded-lg transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="flex items-center gap-1.5 px-4 py-1.5 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs rounded-lg transition-colors"
                >
                  {injectedSuccess ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Injected to Stream!
                    </>
                  ) : (
                    'Inject & Recalibrate'
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
