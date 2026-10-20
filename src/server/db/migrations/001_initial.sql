-- Triunity Trading — ledger schema (Phase 7), migration 001.
--
-- The tables in this file are the desk's financial source of truth. The
-- in-memory book in tradingEngine.ts is a runtime working set that hydrates
-- FROM these tables on boot and writes through to them on every mutation.
-- Conversational (MCAL) memory is never written here and is never financial
-- truth.
--
-- Idempotency: paper_orders.idempotency_key and paper_fills.idempotency_key
-- are UNIQUE. A fill can be recorded exactly once per key; replaying the same
-- key is a no-op that reports "not applied" and never double-applies the
-- position accounting (the check happens inside the same transaction as the
-- position update).

CREATE TABLE IF NOT EXISTS token_discoveries (
  id BIGSERIAL PRIMARY KEY,
  mint TEXT NOT NULL,
  symbol TEXT,
  source TEXT NOT NULL,
  discovered_at TIMESTAMPTZ NOT NULL,
  provenance TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_discoveries_mint ON token_discoveries (mint, discovered_at DESC);

CREATE TABLE IF NOT EXISTS strategy_configs (
  id BIGSERIAL PRIMARY KEY,
  config_version TEXT NOT NULL,
  config_hash TEXT NOT NULL,
  body JSONB NOT NULL,
  saved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (config_version, config_hash)
);

CREATE TABLE IF NOT EXISTS verification_reports (
  id UUID PRIMARY KEY,
  mint TEXT NOT NULL,
  checked_at TIMESTAMPTZ NOT NULL,
  verdict TEXT NOT NULL,
  eligible BOOLEAN NOT NULL,
  synthetic BOOLEAN NOT NULL DEFAULT false,
  config_version TEXT NOT NULL,
  config_hash TEXT NOT NULL,
  report JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_vreports_mint ON verification_reports (mint, checked_at DESC);

CREATE TABLE IF NOT EXISTS ai_decisions (
  id UUID PRIMARY KEY,
  verification_report_id UUID REFERENCES verification_reports (id) ON DELETE SET NULL,
  mint TEXT NOT NULL,
  run_at TIMESTAMPTZ NOT NULL,
  provider TEXT,
  synthetic BOOLEAN NOT NULL DEFAULT false,
  stages JSONB NOT NULL,
  intelligence JSONB,
  recommendation JSONB NOT NULL,
  config_version TEXT NOT NULL,
  config_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_decisions_mint ON ai_decisions (mint, run_at DESC);

CREATE TABLE IF NOT EXISTS market_observations (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  pair_address TEXT,
  observed_at TIMESTAMPTZ NOT NULL,
  fetched_at_ms BIGINT NOT NULL,
  price_usd NUMERIC,
  liquidity_usd NUMERIC,
  buys_1h INTEGER,
  sells_1h INTEGER,
  freshness TEXT NOT NULL,
  data_class TEXT NOT NULL,
  provenance TEXT NOT NULL,
  validation JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_observations_subject ON market_observations (subject, observed_at);

CREATE TABLE IF NOT EXISTS paper_orders (
  id UUID PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY,
  idempotency_key TEXT NOT NULL UNIQUE,
  mint TEXT NOT NULL,
  symbol TEXT,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  requested_usd NUMERIC,
  requested_qty NUMERIC,
  verification_report_id UUID REFERENCES verification_reports (id) ON DELETE SET NULL,
  config_version TEXT,
  config_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS paper_fills (
  id UUID PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY,
  order_id UUID NOT NULL REFERENCES paper_orders (id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL UNIQUE,
  mint TEXT NOT NULL,
  symbol TEXT,
  qty NUMERIC NOT NULL CHECK (qty > 0),
  price NUMERIC NOT NULL,
  fill_price NUMERIC NOT NULL,
  gross_usd NUMERIC NOT NULL,
  fee_usd NUMERIC NOT NULL,
  net_usd NUMERIC NOT NULL,
  cost_released_usd NUMERIC NOT NULL,
  realized_pnl_usd NUMERIC NOT NULL,
  fraction_of_original NUMERIC NOT NULL DEFAULT 0,
  is_close BOOLEAN NOT NULL DEFAULT false,
  slippage_exceeded BOOLEAN NOT NULL DEFAULT false,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fills_mint ON paper_fills (mint, created_at);
CREATE INDEX IF NOT EXISTS idx_fills_order ON paper_fills (order_id);

CREATE TABLE IF NOT EXISTS positions (
  id UUID PRIMARY KEY,
  mint TEXT NOT NULL,
  symbol TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  entry_price NUMERIC NOT NULL,
  qty0 NUMERIC NOT NULL,
  qty NUMERIC NOT NULL,
  cost_basis_usd NUMERIC NOT NULL,
  realized_pnl_usd NUMERIC NOT NULL DEFAULT 0,
  fees_paid_usd NUMERIC NOT NULL DEFAULT 0,
  opened_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ,
  entry_order_id UUID REFERENCES paper_orders (id) ON DELETE SET NULL,
  verification_report_id UUID REFERENCES verification_reports (id) ON DELETE SET NULL,
  state JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- At most one OPEN position per mint, enforced by the database itself.
CREATE UNIQUE INDEX IF NOT EXISTS idx_positions_one_open_per_mint
  ON positions (mint) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_positions_mint ON positions (mint, opened_at DESC);

CREATE TABLE IF NOT EXISTS check_logs (
  id BIGSERIAL PRIMARY KEY,
  logged_at TIMESTAMPTZ NOT NULL,
  time_text TEXT NOT NULL,
  mint TEXT NOT NULL,
  symbol TEXT NOT NULL,
  stage TEXT NOT NULL,
  verdict TEXT NOT NULL,
  confidence NUMERIC NOT NULL,
  reason TEXT NOT NULL,
  synthetic BOOLEAN NOT NULL DEFAULT false,
  verification_report_id UUID REFERENCES verification_reports (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_check_logs_time ON check_logs (logged_at DESC);

CREATE TABLE IF NOT EXISTS portfolio_snapshots (
  id BIGSERIAL PRIMARY KEY,
  taken_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  equity_usd NUMERIC NOT NULL,
  realized_pnl_usd NUMERIC NOT NULL,
  open_positions INTEGER NOT NULL,
  exposure_usd NUMERIC NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS risk_events (
  id BIGSERIAL PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind TEXT NOT NULL,
  mint TEXT,
  detail TEXT NOT NULL,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS daily_reports (
  day TEXT PRIMARY KEY,
  report JSONB NOT NULL,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS operational_errors (
  id BIGSERIAL PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT NOT NULL,
  message TEXT NOT NULL,
  detail JSONB
);
