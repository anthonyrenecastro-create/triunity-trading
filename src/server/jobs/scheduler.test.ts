// Phase 9 scheduler tests: slot idempotency (a scheduled slot runs exactly
// once — even when forced or ticked repeatedly), the overlap lock, retry
// with exponential backoff recorded on the run row, failure recording, and
// pause/resume. Runs against the in-memory repository; the PostgreSQL
// claim path is covered in db/jobRuns.test.ts.

import { describe, it, expect } from 'vitest';
import { JobScheduler } from './scheduler';
import { MemoryBookRepository } from '../db/repository';

const T0 = 1_700_000_000_000; // aligned-ish epoch ms for slot math

function harness() {
  const repo = new MemoryBookRepository();
  const sleeps: number[] = [];
  const failures: Array<{ jobName: string; attempts: number; error: string }> = [];
  let nowMs = T0;
  const scheduler = new JobScheduler(repo, {
    now: () => nowMs,
    sleep: async (ms) => { sleeps.push(ms); },
    onJobFailure: (info) => { failures.push(info); },
  });
  return {
    repo, scheduler, sleeps, failures,
    advance: (ms: number) => { nowMs += ms; },
  };
}

describe('JobScheduler slot idempotency', () => {
  it('runs a scheduled slot exactly once; the next slot runs again', async () => {
    const { scheduler, advance } = harness();
    let calls = 0;
    scheduler.register({ name: 'job-a', intervalMs: 60_000, run: async () => { calls += 1; return { calls }; } });

    const first = await scheduler.runScheduled('job-a');
    expect(first?.status).toBe('succeeded');
    expect(calls).toBe(1);

    // Same slot again — plain and forced — is a no-op (claim already taken).
    expect(await scheduler.runScheduled('job-a')).toBeNull();
    expect(await scheduler.runScheduled('job-a', { force: true })).toBeNull();
    expect(calls).toBe(1);

    // Next slot: runs again.
    advance(60_000);
    const second = await scheduler.runScheduled('job-a');
    expect(second?.status).toBe('succeeded');
    expect(calls).toBe(2);
  });

  it('a daily-keyed job runs once per day even when ticked hourly', async () => {
    const { scheduler, advance } = harness();
    let calls = 0;
    scheduler.register({
      name: 'daily-report',
      intervalMs: 3_600_000,
      slotKey: (now) => `daily-report:${new Date(now).toISOString().slice(0, 10)}`,
      slotStart: (now) => {
        const d = new Date(now);
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      },
      run: async () => { calls += 1; return {}; },
    });
    await scheduler.runScheduled('daily-report', { force: true });
    expect(calls).toBe(1);
    advance(3 * 3_600_000); // +3h, same UTC day (T0 = 2023-11-14T22:13Z -> +3h crosses midnight!)
    // T0 + 3h lands on the next UTC day, so compute expectations from the clock instead:
    const runs = await scheduler.runScheduled('daily-report');
    expect(calls).toBe(2); // crossed into a new day -> a new slot ran
    expect(runs?.status).toBe('succeeded');
    // Same (new) day again: no re-run.
    expect(await scheduler.runScheduled('daily-report')).toBeNull();
    expect(calls).toBe(2);
  });

  it('records every run in job_runs, manual triggers included', async () => {
    const { scheduler, repo } = harness();
    scheduler.register({ name: 'job-b', intervalMs: 60_000, run: async () => ({ ok: true }) });
    await scheduler.trigger('job-b');
    await scheduler.trigger('job-b');
    const runs = await repo.listJobRuns({ jobName: 'job-b' });
    expect(runs).toHaveLength(2);
    expect(runs.every((r) => r.status === 'succeeded' && r.trigger === 'manual')).toBe(true);
    expect(new Set(runs.map((r) => r.idempotencyKey)).size).toBe(2);
  });
});

describe('JobScheduler overlap lock', () => {
  it('a second execution cannot start while the job is running', async () => {
    const { scheduler } = harness();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    scheduler.register({
      name: 'slow',
      intervalMs: 60_000,
      run: async () => { await gate; return { done: true }; },
    });
    const pending = scheduler.trigger('slow');
    // While it runs: manual re-trigger rejects, scheduled tick skips.
    await expect(scheduler.trigger('slow')).rejects.toThrow(/already running/);
    expect(await scheduler.runScheduled('slow')).toBeNull();
    release();
    const record = await pending;
    expect(record.status).toBe('succeeded');
    // And afterwards the job is free again.
    const again = await scheduler.trigger('slow');
    expect(again.status).toBe('succeeded');
  });
});

describe('JobScheduler retries and failure recording', () => {
  it('retries with exponential backoff inside one run row, then succeeds', async () => {
    const { scheduler, sleeps, repo } = harness();
    let attempts = 0;
    scheduler.register({
      name: 'flaky',
      intervalMs: 60_000,
      maxAttempts: 3,
      backoffBaseMs: 100,
      run: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error(`provider down (attempt ${attempts})`);
        return { attempts };
      },
    });
    const record = await scheduler.trigger('flaky');
    expect(record.status).toBe('succeeded');
    expect(record.attempts).toBe(3);
    expect(sleeps).toEqual([100, 200]); // base x 2^0, base x 2^1
    const runs = await repo.listJobRuns({ jobName: 'flaky' });
    expect(runs).toHaveLength(1); // one run row despite three attempts
  });

  it('records the failure on the run row and fires the failure hook once', async () => {
    const { scheduler, failures, repo } = harness();
    scheduler.register({
      name: 'broken',
      intervalMs: 60_000,
      maxAttempts: 2,
      backoffBaseMs: 10,
      run: async () => { throw new Error('rugcheck unreachable'); },
    });
    const record = await scheduler.trigger('broken');
    expect(record.status).toBe('failed');
    expect(record.attempts).toBe(2);
    expect(record.error).toContain('rugcheck unreachable');
    expect(record.finishedAt).not.toBeNull();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ jobName: 'broken', attempts: 2 });
    const runs = await repo.listJobRuns({ jobName: 'broken' });
    expect(runs[0].status).toBe('failed');
  });
});

describe('JobScheduler pause/resume', () => {
  it('paused jobs neither tick nor trigger until resumed', async () => {
    const { scheduler } = harness();
    let calls = 0;
    scheduler.register({ name: 'pausable', intervalMs: 1000, run: async () => { calls += 1; return {}; } });
    expect(scheduler.pause('pausable')).toBe(true);
    expect(await scheduler.runScheduled('pausable')).toBeNull();
    await expect(scheduler.trigger('pausable')).rejects.toThrow(/paused/);
    expect(calls).toBe(0);
    expect(scheduler.resume('pausable')).toBe(true);
    const record = await scheduler.trigger('pausable');
    expect(record.status).toBe('succeeded');
    expect(calls).toBe(1);
    expect(scheduler.pause('nonexistent')).toBe(false);
  });

  it('status reports pause state and the last run', async () => {
    const { scheduler } = harness();
    scheduler.register({ name: 'stat', intervalMs: 5000, run: async () => ({ v: 1 }) });
    await scheduler.trigger('stat');
    const [s] = await scheduler.status();
    expect(s.name).toBe('stat');
    expect(s.paused).toBe(false);
    expect(s.lastRun?.status).toBe('succeeded');
  });
});
