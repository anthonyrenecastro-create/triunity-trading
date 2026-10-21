-- Triunity Trading — strategy comparison identity (Phase 11), migration 004.
--
-- A/B/C/D comparison runs are ordinary backtest runs plus two identity
-- columns: which decision-layer variant produced the run, and which
-- comparison group it belongs to. The group record itself stores the full
-- comparison report (dataset identity, per-variant decisions and metrics,
-- decision diffs, and the generated narrative) as one JSONB document,
-- mirroring how backtest_runs store a whole run.

ALTER TABLE backtest_runs ADD COLUMN IF NOT EXISTS variant TEXT;
ALTER TABLE backtest_runs ADD COLUMN IF NOT EXISTS comparison_group_id UUID;
CREATE INDEX IF NOT EXISTS idx_backtest_runs_group ON backtest_runs (comparison_group_id);

CREATE TABLE IF NOT EXISTS comparison_groups (
  id UUID PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  dataset_label TEXT NOT NULL,
  data_class TEXT NOT NULL CHECK (data_class IN ('historical', 'synthetic')),
  config JSONB NOT NULL,
  report JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comparison_groups_created ON comparison_groups (created_at DESC);
