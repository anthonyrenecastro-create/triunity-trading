// Engine-level persistence integration (Phase 7): the desk opens a position
// against a real PostgreSQL ledger, the modules are then reset (simulating a
// process restart), and a fresh engine instance must hydrate the identical
// book from the database. Skips cleanly when no test database is reachable.

import { afterAll, describe, expect, it, vi } from 'vitest';
import { closeAllPools } from './pool';
import { PgBookRepository } from './repository';
import { ensureTestDatabase } from './testDb';

const url = await ensureTestDatabase('triunity_test_engine');
const suite = url ? describe : describe.skip;

suite('trading engine persistence (integration)', () => {
  afterAll(async () => {
    await closeAllPools();
  });

  it('hydrates positions, trades, and check logs from the ledger after a restart', async () => {
    const repo = new PgBookRepository(url!);
    await repo.migrate();
    await repo.clearBook();

    // Boot 1: inject the postgres repository and run a full check that opens
    // a position (the deterministic ALPHA preset scenario).
    const persist1 = await import('./persist');
    persist1.__setRepositoryForTests(repo);
    const engine1 = await import('../tradingEngine');
    engine1.resetTradingDesk();
    await engine1.flushPersistence();
    await engine1.runTokenCheck('ALPHA77q8mN2vX4tL5b9z1sK6j9p4r7n', 'alpha_clean');
    const before = engine1.getTradingStatus();
    expect(before.positions).toHaveLength(1);
    const opened = before.positions[0];
    expect(before.persistence.mode).toBe('postgres');

    // Simulated restart: drop every module and re-import from scratch.
    vi.resetModules();
    const persist2 = await import('./persist');
    persist2.__setRepositoryForTests(repo);
    const engine2 = await import('../tradingEngine');
    await engine2.initTradingEngine();
    const after = engine2.getTradingStatus();

    expect(after.persistence.mode).toBe('postgres');
    expect(after.positions).toHaveLength(1);
    expect(after.positions[0].id).toBe(opened.id);
    expect(after.positions[0].mint).toBe(opened.mint);
    expect(after.positions[0].qty).toBe(opened.qty);
    expect(after.positions[0].costBasisUsd).toBe(opened.costBasisUsd);
    expect(after.trades.some((t) => t.action === 'open' && t.mint === opened.mint)).toBe(true);
    expect(after.checkLogs.length).toBeGreaterThan(0);
  });
});
