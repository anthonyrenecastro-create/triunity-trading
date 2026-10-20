// Phase 10 engine enforcement tests: the MODE decides what a BUY verdict
// does, and live-assisted positions exist only from user-confirmed verified
// fills. Uses the preset fixtures (synthetic, judge in fixture mode) and a
// mocked DexScreener quote, exactly like tradingEngine.test.ts.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const quoteState = vi.hoisted(() => ({
  current: null as null | { priceUsd: number | null; liquidityUsd: number | null },
}));
vi.mock('../marketdata/dexscreener', async (importActual) => {
  const actual = (await importActual()) as Record<string, unknown>;
  return {
    ...actual,
    fetchDexscreenerQuote: async () => ({
      priceUsd: quoteState.current?.priceUsd ?? null,
      liquidityUsd: quoteState.current?.liquidityUsd ?? null,
      record: {
        provider: 'dexscreener', dataClass: 'live', subject: 'mock', fetchedAt: Date.now(),
        freshness: 'fresh', validation: { ok: true, issues: [] }, provenance: 'mock', data: null,
      },
    }),
  };
});

import {
  confirmLiveEntry, confirmLiveExit, executeTradeAction, flushPersistence,
  getTradingStatus, resetTradingDesk, runTokenCheck, runWatcherCycle, setTradingMode,
} from '../tradingEngine';
import { getRepository } from '../db/persist';
import { __resetModeForTests } from './mode';

const ALPHA_MINT = 'ALPHA77q8mN2vX4tL5b9z1sK6j9p4r7n';
const LIVE_MINT = 'LIVEASSIST1111111111111111111111111111111';

beforeEach(() => {
  vi.stubEnv('GEMINI_API_KEY', ''); // preset judge runs in labeled-fixture mode
  __resetModeForTests(); // back to the env boot mode: paper
  resetTradingDesk();
  quoteState.current = { priceUsd: 1.0, liquidityUsd: 80_000 };
});

describe('mode enforcement in runTokenCheck', () => {
  it('paper (default): a BUY verdict opens a paper position', async () => {
    const r = await runTokenCheck(ALPHA_MINT, 'alpha_clean');
    expect(r.verdict).toBe('BUY');
    expect(r.mode).toBe('paper');
    expect(r.execution).toBe('paper-order');
    const status = getTradingStatus();
    expect(status.positions).toHaveLength(1);
    expect(status.positions[0].origin).toBe('paper');
    expect(status.mode.mode).toBe('paper');
  });

  it('research: a BUY verdict is a recommendation only — no position, ever', async () => {
    setTradingMode('research', 'test');
    const r = await runTokenCheck(ALPHA_MINT, 'alpha_clean');
    expect(r.verdict).toBe('BUY');
    expect(r.mode).toBe('research');
    expect(r.execution).toBe('research-only');
    expect(r.action).toContain('RESEARCH MODE');
    expect(getTradingStatus().positions).toHaveLength(0);
  });

  it('live-assisted: a BUY verdict stays pending — no position until a verified fill is confirmed', async () => {
    setTradingMode('live-assisted', 'test');
    const r = await runTokenCheck(ALPHA_MINT, 'alpha_clean');
    expect(r.verdict).toBe('BUY');
    expect(r.execution).toBe('live-assisted-pending');
    expect(r.action).toContain('confirm-live');
    expect(getTradingStatus().positions).toHaveLength(0);
  });
});

describe('live-assisted confirmed fills', () => {
  it('rejects confirmations outside live-assisted mode', async () => {
    const entry = await confirmLiveEntry({ side: 'buy', mint: LIVE_MINT, priceUsd: 1, qty: 100, txRef: 'tx-1' });
    expect(entry.success).toBe(false);
    expect(entry.message).toContain('live-assisted');
    setTradingMode('research', 'test');
    const entryResearch = await confirmLiveEntry({ side: 'buy', mint: LIVE_MINT, priceUsd: 1, qty: 100, txRef: 'tx-1' });
    expect(entryResearch.success).toBe(false);
    expect(getTradingStatus().positions).toHaveLength(0);
  });

  it('rejects an entry without a transaction reference (no verified fill, no position)', async () => {
    setTradingMode('live-assisted', 'test');
    const r = await confirmLiveEntry({ side: 'buy', mint: LIVE_MINT, priceUsd: 1, qty: 100, txRef: '  ' });
    expect(r.success).toBe(false);
    expect(r.message).toContain('txRef');
    expect(getTradingStatus().positions).toHaveLength(0);
  });

  it('records an entry with live-assisted provenance, idempotent on the tx reference', async () => {
    setTradingMode('live-assisted', 'test');
    const r = await confirmLiveEntry({
      side: 'buy', mint: LIVE_MINT, symbol: 'LIVE', priceUsd: 1.0, qty: 1000, txRef: 'tx-entry-1', feeUsd: 2,
    });
    expect(r.success).toBe(true);
    expect(r.applied).toBe(true);
    const status = getTradingStatus();
    expect(status.positions).toHaveLength(1);
    const pos = status.positions[0];
    expect(pos.origin).toBe('live-assisted');
    expect(pos.externalTxRef).toBe('tx-entry-1');
    expect(pos.entry).toBe(1.0);
    expect(pos.qty).toBe(1000);
    expect(pos.costBasisUsd).toBe(1002); // 1000 x $1.00 + the user's actual $2 fee
    expect(pos.priceSource).toBe('user-verified-fill');
    expect(status.trades[0].reason).toBe('live_entry');

    // Re-submitting the same fill changes nothing.
    const replay = await confirmLiveEntry({
      side: 'buy', mint: LIVE_MINT, symbol: 'LIVE', priceUsd: 1.0, qty: 1000, txRef: 'tx-entry-1', feeUsd: 2,
    });
    expect(replay.success).toBe(true);
    expect(replay.applied).toBe(false);
    expect(getTradingStatus().positions).toHaveLength(1);

    // A DIFFERENT fill for the same mint conflicts with the open position.
    const conflict = await confirmLiveEntry({
      side: 'buy', mint: LIVE_MINT, priceUsd: 1.1, qty: 10, txRef: 'tx-entry-2',
    });
    expect(conflict.success).toBe(false);
  });

  it('applies confirmed exits with real accounting; duplicates never double-apply', async () => {
    setTradingMode('live-assisted', 'test');
    await confirmLiveEntry({
      side: 'buy', mint: LIVE_MINT, symbol: 'LIVE', priceUsd: 1.0, qty: 1000, txRef: 'tx-entry-1', feeUsd: 2,
    });
    const exit = await confirmLiveExit({
      side: 'sell', mint: LIVE_MINT, priceUsd: 2.0, qty: 500, txRef: 'tx-exit-1', feeUsd: 0,
    });
    expect(exit.success).toBe(true);
    expect(exit.applied).toBe(true);
    // gross $1000 - pro-rata cost release $501 (half of $1002) = +$499 realized
    let pos = getTradingStatus().positions[0];
    expect(pos.qty).toBe(500);
    expect(pos.realizedPnlUsd).toBe(499);

    const replay = await confirmLiveExit({
      side: 'sell', mint: LIVE_MINT, priceUsd: 2.0, qty: 500, txRef: 'tx-exit-1', feeUsd: 0,
    });
    expect(replay.success).toBe(true);
    expect(replay.applied).toBe(false);
    pos = getTradingStatus().positions[0];
    expect(pos.qty).toBe(500);
    expect(pos.realizedPnlUsd).toBe(499);

    // Omitting qty sells the full remainder and closes the position.
    const close = await confirmLiveExit({ side: 'sell', mint: LIVE_MINT, priceUsd: 2.0, txRef: 'tx-exit-2' });
    expect(close.success).toBe(true);
    expect(getTradingStatus().positions).toHaveLength(0);
    const closes = getTradingStatus().trades.filter((t) => t.reason === 'live_exit');
    expect(closes).toHaveLength(2);
  });

  it('manual and simulated position actions are refused on live positions', async () => {
    setTradingMode('live-assisted', 'test');
    await confirmLiveEntry({ side: 'buy', mint: LIVE_MINT, symbol: 'LIVE', priceUsd: 1.0, qty: 100, txRef: 'tx-e' });
    for (const action of ['sell_all', 'sell_half', 'simulate_pump', 'simulate_dump', 'simulate_pull']) {
      const r = executeTradeAction(LIVE_MINT, action);
      expect(r.success).toBe(false);
      expect(r.message).toContain('live-assisted');
    }
    expect(getTradingStatus().positions[0].qty).toBe(100);
  });

  it('the watcher raises EXIT CONDITIONs on live positions but never executes fills', async () => {
    setTradingMode('live-assisted', 'test');
    await confirmLiveEntry({ side: 'buy', mint: LIVE_MINT, symbol: 'LIVE', priceUsd: 1.0, qty: 1000, txRef: 'tx-e' });
    // Price crashes through the -35% hard stop.
    quoteState.current = { priceUsd: 0.5, liquidityUsd: 80_000 };
    const events = await runWatcherCycle();
    expect(events.some((e) => e.includes('EXIT CONDITION'))).toBe(true);
    const status = getTradingStatus();
    expect(status.positions).toHaveLength(1);
    expect(status.positions[0].qty).toBe(1000); // untouched — no fill was booked
    expect(status.trades.filter((t) => t.action === 'close' || t.action === 'partial')).toHaveLength(0);
  });
});

describe('mode transition audit log', () => {
  it('records mode transitions as risk events', async () => {
    setTradingMode('research', 'audit-test');
    setTradingMode('live-assisted', 'audit-test');
    await flushPersistence();
    const events = await getRepository().listRiskEvents(100);
    const transitions = events.filter((e) => e.kind === 'mode_transition');
    expect(transitions.length).toBeGreaterThanOrEqual(2);
    expect(transitions.some((e) => e.data.to === 'research')).toBe(true);
    expect(transitions.some((e) => e.data.to === 'live-assisted' && e.data.from === 'research')).toBe(true);
  });
});
