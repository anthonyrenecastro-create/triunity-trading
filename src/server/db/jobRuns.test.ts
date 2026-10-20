// Phase 9 job_runs + risk-event reads (PostgreSQL integration). Skips
// cleanly when the local test instance is unreachable, like the other
// ledger suites. The claim path is THE scheduler mutual-exclusion
// primitive, so it is exercised across two independent repository
// instances sharing one ledger — the cross-process case.

import { afterAll, describe, expect, it } from 'vitest';
import { closeAllPools, getPool } from './pool';
import { PgBookRepository } from './repository';
import { ensureTestDatabase } from './testDb';
import { randomUUID } from 'node:crypto';

const url = await ensureTestDatabase('triunity_test_jobruns');
const repoA = url ? new PgBookRepository(url) : null;
const repoB = url ? new PgBookRepository(url) : null;
if (repoA) await repoA.migrate();
const suite = repoA ? describe : describe.skip;

suite('job_runs claim/finish/list (integration)', () => {
  afterAll(async () => {
    await closeAllPools();
  });

  it('exactly one claimant wins a slot key — across repository instances', async () => {
    const key = `discovery-scan:${Date.now()}`;
    const first = await repoA!.claimJobRun({
      id: randomUUID(), jobName: 'discovery-scan', idempotencyKey: key, trigger: 'scheduled', scheduledFor: new Date().toISOString(),
    });
    expect(first.claimed).toBe(true);
    const second = await repoB!.claimJobRun({
      id: randomUUID(), jobName: 'discovery-scan', idempotencyKey: key, trigger: 'scheduled', scheduledFor: new Date().toISOString(),
    });
    expect(second.claimed).toBe(false);
    expect(second.runId).toBe(first.runId); // resolves to the winner's row
  });

  it('finish records outcome, attempts and detail; list returns newest first', async () => {
    const id = randomUUID();
    const claim = await repoA!.claimJobRun({
      id, jobName: 'provider-health', idempotencyKey: `provider-health:${Date.now()}`, trigger: 'manual', scheduledFor: null,
    });
    expect(claim.claimed).toBe(true);
    await repoA!.finishJobRun(id, { status: 'failed', attempts: 3, detail: { dexscreener: { ok: false } }, error: 'both providers down' });
    const runs = await repoA!.listJobRuns({ jobName: 'provider-health', limit: 5 });
    const run = runs.find((r) => r.id === id);
    expect(run).toBeDefined();
    expect(run!.status).toBe('failed');
    expect(run!.attempts).toBe(3);
    expect(run!.error).toBe('both providers down');
    expect(run!.detail).toMatchObject({ dexscreener: { ok: false } });
    expect(run!.finishedAt).not.toBeNull();
  });

  it('failures also land in operational_errors via recordError', async () => {
    await repoA!.recordError('jobs', 'job provider-health failed after 3 attempt(s): both providers down', { jobName: 'provider-health' });
    const pool = getPool(url!);
    const res = await pool.query(
      `SELECT COUNT(*)::int AS n FROM operational_errors WHERE source = 'jobs' AND message LIKE 'job provider-health failed%'`,
    );
    expect(res.rows[0].n).toBeGreaterThanOrEqual(1);
  });

  it('a live-assisted entry persists under its own order kind, distinct from paper', async () => {
    // Run-unique tx reference + mint: the ledger is persistent across test
    // runs, enforces one open position per mint, and a replayed reference
    // must (correctly) resolve to applied:false.
    const txRef = `tx-job-test-${Date.now()}`;
    const position: any = {
      mint: `LIVEJOB${Date.now()}`,
      symbol: 'LJOB',
      entry: 2, qty0: 50, qty: 50, peak: 2, liq0: 60000,
      opened: Date.now(), steps: 0, currentPrice: 2, currentLiqUsd: 60000,
      pnlPct: 0, unrealizedUsd: 0, trailingArmed: false, hoursOpen: 0,
      priceStale: false, lastPriceAt: Date.now(), priceSource: 'user-verified-fill',
      costBasisUsd: 101, realizedPnlUsd: 0, feesPaidUsd: 1,
      id: randomUUID(), fillSeq: 0, origin: 'live-assisted', externalTxRef: txRef,
    };
    const applied = await repoA!.recordOpen({
      positionId: position.id,
      position,
      orderId: randomUUID(),
      orderIdempotencyKey: `live-entry-order:${txRef}`,
      fillIdempotencyKey: `fill:live-entry:${txRef}`,
      entryFill: { qty: 50, price: 2, fillPrice: 2, grossUsd: 100, feeUsd: 1, netUsd: 101 },
      ticketUsd: 100,
      verificationReportId: null,
      configVersion: '2.0.0',
      configHash: 'test',
      snapshot: { equityUsd: 1000, realizedPnlUsd: 0, openPositions: 1, exposureUsd: 100 },
      origin: 'live-assisted',
      externalTxRef: txRef,
    });
    expect(applied.applied).toBe(true);
    // Replaying the same confirmed fill is a no-op — the tx can be recorded once.
    const replay = await repoA!.recordOpen({
      positionId: position.id,
      position,
      orderId: randomUUID(),
      orderIdempotencyKey: `live-entry-order:${txRef}`,
      fillIdempotencyKey: `fill:live-entry:${txRef}`,
      entryFill: { qty: 50, price: 2, fillPrice: 2, grossUsd: 100, feeUsd: 1, netUsd: 101 },
      ticketUsd: 100,
      verificationReportId: null,
      configVersion: '2.0.0',
      configHash: 'test',
      snapshot: { equityUsd: 1000, realizedPnlUsd: 0, openPositions: 1, exposureUsd: 100 },
      origin: 'live-assisted',
      externalTxRef: txRef,
    });
    expect(replay.applied).toBe(false);
    const pool = getPool(url!);
    const orders = await pool.query(
      `SELECT kind, reason FROM paper_orders WHERE idempotency_key = $1`,
      [`live-entry-order:${txRef}`],
    );
    expect(orders.rows[0].kind).toBe('live_entry');
    expect(orders.rows[0].reason).toContain(txRef);
    // Hydration preserves the provenance.
    const book = await repoA!.loadBook();
    const loaded = book.positions.find((p) => p.mint === position.mint);
    expect(loaded?.origin).toBe('live-assisted');
    expect(loaded?.externalTxRef).toBe(txRef);
  });

  it('risk events written by one instance are readable by another (alerts surface)', async () => {
    await repoA!.recordRiskEvent({
      kind: 'alert:job_failure', mint: null,
      detail: 'Job provider-health failed after 3 attempt(s)',
      data: { severity: 'critical' },
    });
    const events = await repoB!.listRiskEvents(50);
    const found = events.find((e) => e.kind === 'alert:job_failure');
    expect(found).toBeDefined();
    expect(found!.data.severity).toBe('critical');
  });
});
