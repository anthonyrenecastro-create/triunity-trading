// In-process job scheduler (Phase 9).
//
// Mutual exclusion is the job_runs table itself: before a job body runs,
// the scheduler CLAIMS a row whose idempotency key names the scheduled slot
// (`<job>:<slot start ms>`, or `<job>:<yyyy-mm-dd>` for daily jobs, or
// `<job>:manual:<uuid>` for manual triggers). The UNIQUE key means exactly
// one claimant wins — an overlapping tick, a second process sharing the
// ledger, or a restart mid-slot all resolve to a single execution. An
// in-process running-set adds a fast local guard on top.
//
// Failures retry inside the same run row with exponential backoff
// (base × 2^(attempt-1), capped); the final outcome — succeeded / failed,
// attempts, detail, error — is written back to the row, and failures are
// also recorded in operational_errors and reported to the onJobFailure hook
// (the alert layer). Every run is therefore auditable after the fact.
//
// The clock and sleep are injectable so the scheduling semantics are
// unit-testable without real timers.

import { randomUUID } from 'node:crypto';

import type { BookRepository, JobRunRecord } from '../db/repository';

export type JobDetail = Record<string, unknown>;

export interface JobDefinition {
  name: string;
  intervalMs: number;
  /** Execute the job; resolve with a detail object recorded on the run row. Throw to fail the run. */
  run: () => Promise<JobDetail>;
  /** Total attempts per run including the first (default 3). */
  maxAttempts?: number;
  /** Backoff base in ms (default 1000); attempt n waits base × 2^(n-1), capped at 30s. */
  backoffBaseMs?: number;
  /** Idempotency key for a scheduled slot. Default: slot start from the interval. */
  slotKey?: (nowMs: number) => string;
  /** Scheduled-for timestamp recorded on the claim. Default: the slot start. */
  slotStart?: (nowMs: number) => number;
}

export interface JobRuntimeStatus {
  name: string;
  intervalMs: number;
  paused: boolean;
  running: boolean;
  lastRun: JobRunRecord | null;
  nextDueAt: string | null;
}

export interface SchedulerOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Fired once per finally-failed run (alert hook). */
  onJobFailure?: (info: { jobName: string; runId: string; error: string; attempts: number }) => void;
}

const MAX_BACKOFF_MS = 30_000;

export class JobScheduler {
  private readonly defs = new Map<string, JobDefinition>();
  private readonly running = new Set<string>();
  private readonly paused = new Set<string>();
  private readonly lastStartedSlot = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly repo: BookRepository,
    private readonly opts: SchedulerOptions = {},
  ) {
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  register(def: JobDefinition): void {
    this.defs.set(def.name, def);
  }

  jobNames(): string[] {
    return [...this.defs.keys()];
  }

  hasJob(name: string): boolean {
    return this.defs.has(name);
  }

  pause(name: string): boolean {
    if (!this.defs.has(name)) return false;
    this.paused.add(name);
    return true;
  }

  resume(name: string): boolean {
    if (!this.defs.has(name)) return false;
    this.paused.delete(name);
    return true;
  }

  isPaused(name: string): boolean {
    return this.paused.has(name);
  }

  private slotFor(def: JobDefinition, nowMs: number): { key: string; startMs: number } {
    if (def.slotKey && def.slotStart) {
      return { key: def.slotKey(nowMs), startMs: def.slotStart(nowMs) };
    }
    const startMs = Math.floor(nowMs / def.intervalMs) * def.intervalMs;
    return { key: `${def.name}:${startMs}`, startMs };
  }

  /**
   * Run one scheduled slot if it is due and unclaimed. Returns the run
   * record when this call executed (or attempted) the job, and null when
   * the slot was already claimed / the job is running / paused / not due.
   * `force` runs the current slot even if the interval has not elapsed
   * (the claim still guarantees once-per-slot).
   */
  async runScheduled(name: string, opts?: { force?: boolean }): Promise<JobRunRecord | null> {
    const def = this.defs.get(name);
    if (!def) return null;
    if (this.paused.has(name) || this.running.has(name)) return null;
    const nowMs = this.now();
    const { key, startMs } = this.slotFor(def, nowMs);
    if (!opts?.force) {
      const last = this.lastStartedSlot.get(name);
      if (last !== undefined && startMs <= last) return null; // slot already handled by this process
      if (last === undefined && nowMs - startMs < 0) return null;
    }
    this.running.add(name);
    try {
      const claim = await this.repo.claimJobRun({
        id: randomUUID(),
        jobName: name,
        idempotencyKey: key,
        trigger: 'scheduled',
        scheduledFor: new Date(startMs).toISOString(),
      });
      this.lastStartedSlot.set(name, startMs);
      if (!claim.claimed) return null; // another claimant owns this slot
      return await this.executeClaimed(def, claim.runId);
    } finally {
      this.running.delete(name);
    }
  }

  /** Manual trigger: always a fresh idempotency key, so it runs exactly once per call. */
  async trigger(name: string): Promise<JobRunRecord> {
    const def = this.defs.get(name);
    if (!def) throw new Error(`Unknown job: ${name}`);
    if (this.paused.has(name)) throw new Error(`Job ${name} is paused; resume it before triggering.`);
    if (this.running.has(name)) throw new Error(`Job ${name} is already running.`);
    this.running.add(name);
    try {
      const claim = await this.repo.claimJobRun({
        id: randomUUID(),
        jobName: name,
        idempotencyKey: `${name}:manual:${randomUUID()}`,
        trigger: 'manual',
        scheduledFor: null,
      });
      return await this.executeClaimed(def, claim.runId);
    } finally {
      this.running.delete(name);
    }
  }

  private async executeClaimed(def: JobDefinition, runId: string): Promise<JobRunRecord> {
    const maxAttempts = Math.max(1, def.maxAttempts ?? 3);
    const base = Math.max(0, def.backoffBaseMs ?? 1000);
    let attempts = 0;
    let lastError: unknown = null;
    while (attempts < maxAttempts) {
      attempts += 1;
      try {
        const detail = await def.run();
        await this.repo.finishJobRun(runId, { status: 'succeeded', attempts, detail });
        const runs = await this.repo.listJobRuns({ jobName: def.name, limit: 50 });
        return runs.find((r) => r.id === runId) ?? this.fallbackRecord(def, runId, 'succeeded', attempts, detail, null);
      } catch (err) {
        lastError = err;
        if (attempts < maxAttempts) {
          const delay = Math.min(MAX_BACKOFF_MS, base * 2 ** (attempts - 1));
          if (delay > 0) await this.sleep(delay);
        }
      }
    }
    const message = lastError instanceof Error ? lastError.message : String(lastError);
    await this.repo.finishJobRun(runId, { status: 'failed', attempts, error: message });
    try {
      await this.repo.recordError('jobs', `job ${def.name} failed after ${attempts} attempt(s): ${message}`, { runId, jobName: def.name });
    } catch {
      /* the failure record itself must not mask the job failure */
    }
    if (this.opts.onJobFailure) {
      try {
        this.opts.onJobFailure({ jobName: def.name, runId, error: message, attempts });
      } catch {
        /* alert hook must never break the scheduler */
      }
    }
    const runs = await this.repo.listJobRuns({ jobName: def.name, limit: 50 });
    return runs.find((r) => r.id === runId) ?? this.fallbackRecord(def, runId, 'failed', attempts, {}, message);
  }

  private fallbackRecord(
    def: JobDefinition,
    runId: string,
    status: 'succeeded' | 'failed',
    attempts: number,
    detail: JobDetail,
    error: string | null,
  ): JobRunRecord {
    const nowIso = new Date(this.now()).toISOString();
    return {
      id: runId,
      jobName: def.name,
      idempotencyKey: '',
      trigger: 'scheduled',
      scheduledFor: null,
      startedAt: nowIso,
      finishedAt: nowIso,
      status,
      attempts,
      detail,
      error,
    };
  }

  /** One scheduler tick: run every job whose current slot is unclaimed. */
  async tick(): Promise<void> {
    for (const name of this.defs.keys()) {
      try {
        await this.runScheduled(name);
      } catch (err) {
        // A bookkeeping failure (e.g. ledger hiccup) must not stop the tick
        // for the remaining jobs; the run itself records job-body failures.
        console.error(`[jobs] tick failed for ${name}:`, err instanceof Error ? err.message : err);
      }
    }
  }

  start(tickMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, tickMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async status(): Promise<JobRuntimeStatus[]> {
    const out: JobRuntimeStatus[] = [];
    for (const def of this.defs.values()) {
      const runs = await this.repo.listJobRuns({ jobName: def.name, limit: 1 });
      const lastRun = runs[0] ?? null;
      const lastSlot = this.lastStartedSlot.get(def.name);
      const nextDue = this.paused.has(def.name)
        ? null
        : lastSlot !== undefined
          ? new Date(lastSlot + def.intervalMs).toISOString()
          : new Date(this.now()).toISOString(); // never run in this process: due on the next tick
      out.push({
        name: def.name,
        intervalMs: def.intervalMs,
        paused: this.paused.has(def.name),
        running: this.running.has(def.name),
        lastRun,
        nextDueAt: nextDue,
      });
    }
    return out;
  }
}
