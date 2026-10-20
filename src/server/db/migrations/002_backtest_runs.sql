-- Triunity Trading — backtest run records (Phase 6), migration 002.
--
-- A backtest run is stored whole: the dataset identity and its data class
-- (historical vs synthetic — synthetic runs are labeled and must never be
-- presented as production statistics), the run configuration including the
-- declared train / optimization / out-of-sample boundaries, the fills the
-- replay produced, the equity curve, and the metrics computed from those
-- fills. Metrics are never stored without the fills they were computed from.

CREATE TABLE IF NOT EXISTS backtest_runs (
  id UUID PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  dataset_label TEXT NOT NULL,
  data_class TEXT NOT NULL CHECK (data_class IN ('historical', 'synthetic')),
  config JSONB NOT NULL,
  trading_config_version TEXT,
  trading_config_hash TEXT,
  metrics JSONB NOT NULL,
  fills JSONB NOT NULL,
  equity_curve JSONB NOT NULL,
  notes JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_backtest_runs_created ON backtest_runs (created_at DESC);
