-- Triunity Trading — background job runs (Phase 9), migration 003.
--
-- Every scheduled or manually-triggered job execution claims exactly one row
-- here BEFORE it runs: the UNIQUE idempotency key (job name + scheduled slot,
-- or job name + day for daily jobs, or job name + a random id for manual
-- triggers) is the mutual-exclusion primitive. A second claimant — an
-- overlapping tick, a restarted process, a double manual trigger — gets a
-- conflict and skips. The row is then finished with the outcome, so the
-- ledger holds the full operational history of the automation layer:
-- successes, failures (with the error), retries (attempts), and skips are
-- all distinguishable after the fact.

CREATE TABLE IF NOT EXISTS job_runs (
  id UUID PRIMARY KEY,
  job_name TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  trigger TEXT NOT NULL CHECK (trigger IN ('scheduled', 'manual', 'retry')),
  scheduled_for TIMESTAMPTZ,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_job_runs_name_time ON job_runs (job_name, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_job_runs_status ON job_runs (status, started_at DESC);
