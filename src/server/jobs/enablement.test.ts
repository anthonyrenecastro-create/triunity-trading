// Phase 9 enablement tests: the safe default is ON with a durable
// (PostgreSQL) ledger and OFF in ephemeral mode — durable scheduling needs
// the ledger — with TRIUNITY_JOBS_ENABLED as an explicit override.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { getJobsStatus, initJobs, jobsEnabledDecision, shutdownJobs } from './index';

afterEach(() => {
  vi.unstubAllEnvs();
  shutdownJobs();
});

describe('jobsEnabledDecision', () => {
  it('default: ON in postgres mode, OFF in ephemeral mode', () => {
    vi.stubEnv('TRIUNITY_JOBS_ENABLED', '');
    expect(jobsEnabledDecision('postgres').enabled).toBe(true);
    const eph = jobsEnabledDecision('ephemeral');
    expect(eph.enabled).toBe(false);
    expect(eph.reason).toContain('ephemeral');
  });

  it('explicit override wins in both directions', () => {
    vi.stubEnv('TRIUNITY_JOBS_ENABLED', 'true');
    expect(jobsEnabledDecision('ephemeral').enabled).toBe(true);
    vi.stubEnv('TRIUNITY_JOBS_ENABLED', 'false');
    expect(jobsEnabledDecision('postgres').enabled).toBe(false);
  });
});

describe('initJobs in the test environment (no DATABASE_URL => ephemeral)', () => {
  it('does not start the scheduler and reports why', async () => {
    vi.stubEnv('TRIUNITY_JOBS_ENABLED', '');
    const status = await initJobs();
    expect(status.enabled).toBe(false);
    expect(status.persistenceMode).toBe('ephemeral');
    expect(status.reason).toContain('ephemeral');
    expect(status.jobs).toEqual([]);
    const again = await getJobsStatus();
    expect(again.enabled).toBe(false);
  });
});
