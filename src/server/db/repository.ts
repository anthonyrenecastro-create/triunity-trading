// Repository layer (Phase 7): the only code allowed to talk to the ledger
// tables. Two implementations behind one interface:
//
//   PgBookRepository     — durable PostgreSQL ledger (the source of truth
//                          whenever DATABASE_URL is configured)
//   MemoryBookRepository — explicit ephemeral sink used when no database is
//                          configured. It stores nothing durable; the desk
//                          reports mode 'ephemeral' honestly and state is
//                          lost on restart. Backtest runs are kept in a
//                          process-local map so the API still works.
//
// Transactional guarantees (Pg): opening a position writes order + fill +
// position + snapshot in ONE transaction; recording an exit fill writes
// order + fill + position update + snapshot in ONE transaction. Idempotency
// is enforced inside those transactions: the order insert uses the UNIQUE
// idempotency key with ON CONFLICT DO NOTHING, and when the key already
// exists the whole unit reports { applied: false } without touching the
// position — a replayed fill can never double-apply accounting.

import { randomUUID } from 'crypto';
import type pg from 'pg';
import type { CheckLogItem, OpenPosition, TradeRecord } from '../../types/triunity';
import type { TradingConfig } from '../risk/config';
import type { VerificationReport } from '../verification/types';
import type { PipelineRun } from '../pipeline/types';
import { getPool } from './pool';

// --- Shared input shapes -------------------------------------------------

export interface ObservationInput {
  provider: string;
  subject: string;
  pairAddress: string | null;
  observedAtMs: number;
  priceUsd: number | null;
  liquidityUsd: number | null;
  buys1h: number | null;
  sells1h: number | null;
  freshness: string;
  dataClass: string;
  provenance: string;
  validation: { ok: boolean; issues: string[] };
  payload: unknown;
}

export interface CheckOutcomeInput {
  /** Engine-generated UUID for the verification_reports row. */
  reportId: string | null;
  report: VerificationReport | null;
  /** Full pipeline run (stage records + recommendation), when one ran. */
  run: PipelineRun | null;
  observations: ObservationInput[];
  checkLog: CheckLogItem;
  configVersion: string;
  configHash: string;
}

export interface EntryFillInput {
  qty: number;
  price: number;
  fillPrice: number;
  grossUsd: number;
  feeUsd: number;
  /** Total cash out for the buy (gross + fee). */
  netUsd: number;
}

export interface OpenPositionInput {
  /** Engine-generated position UUID (positions.id, OpenPosition.id). */
  positionId: string;
  position: OpenPosition;
  orderId: string;
  orderIdempotencyKey: string;
  fillIdempotencyKey: string;
  entryFill: EntryFillInput;
  ticketUsd: number;
  verificationReportId: string | null;
  configVersion: string;
  configHash: string;
  snapshot: SnapshotInput;
  /** Phase 10: how this position came to exist. 'paper' (default) is a
   *  simulated fill recorded by the desk itself. 'live-assisted' is a REAL
   *  fill the user executed in their own wallet and confirmed with verified
   *  details — recorded under a distinct order kind so the ledger can never
   *  confuse the two. */
  origin?: 'paper' | 'live-assisted';
  /** External transaction reference for live-assisted entries (public chain
   *  signature). Part of the entry's idempotency story: the same tx can be
   *  confirmed exactly once. */
  externalTxRef?: string | null;
}

export interface JobRunRecord {
  id: string;
  jobName: string;
  idempotencyKey: string;
  trigger: 'scheduled' | 'manual' | 'retry';
  scheduledFor: string | null;
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'succeeded' | 'failed' | 'skipped';
  attempts: number;
  detail: Record<string, unknown>;
  error: string | null;
}

export interface RiskEventRecord {
  id: number;
  occurredAt: string;
  kind: string;
  mint: string | null;
  detail: string;
  data: Record<string, unknown>;
}

export interface ExitFillInput {
  positionId: string;
  /** Position state AFTER the fill was applied (qty/cost basis/realized). */
  position: OpenPosition;
  orderId: string;
  orderIdempotencyKey: string;
  fillId: string;
  fillIdempotencyKey: string;
  fill: {
    qty: number;
    price: number;
    fillPrice: number;
    grossUsd: number;
    feeUsd: number;
    netUsd: number;
    costReleasedUsd: number;
    realizedPnlUsd: number;
    fractionOfOriginal: number;
    isClose: boolean;
    slippageExceeded: boolean;
    reason: string;
  };
  kind: 'exit' | 'manual';
  configVersion: string;
  configHash: string;
  snapshot: SnapshotInput;
}

export interface SnapshotInput {
  equityUsd: number;
  realizedPnlUsd: number;
  openPositions: number;
  exposureUsd: number;
}

export interface BookState {
  positions: OpenPosition[];
  trades: TradeRecord[];
  checkLogs: CheckLogItem[];
  config: TradingConfig | null;
}

export interface StoredBacktestRun {
  id: string;
  datasetLabel: string;
  dataClass: 'historical' | 'synthetic';
  config: unknown;
  tradingConfigVersion: string | null;
  tradingConfigHash: string | null;
  metrics: unknown;
  fills: unknown;
  equityCurve: unknown;
  notes: string[];
  /** Phase 11: decision-layer variant ('A'|'B'|'C'|'D') when this run is
   *  part of a strategy comparison; null for standalone backtests. */
  variant?: string | null;
  /** Phase 11: comparison group the run belongs to; null standalone. */
  comparisonGroupId?: string | null;
}

/** Phase 11: a stored A/B/C/D comparison — the full report document
 *  (dataset identity, per-variant decisions + metrics, decision diffs,
 *  narrative) keyed by group id. */
export interface StoredComparison {
  id: string;
  createdAt: string;
  datasetLabel: string;
  dataClass: 'historical' | 'synthetic';
  config: unknown;
  report: unknown;
}

/** Phase 11: raw ledger rows the recorded-historical dataset assembler
 *  reads. Observations carry the parsed provider payload so a snapshot's
 *  evidence can be rebuilt; reports carry the recorded verdict. */
export interface DatasetSourceRows {
  observations: Array<{
    subject: string;
    provider: string;
    observedAtMs: number;
    priceUsd: number | null;
    liquidityUsd: number | null;
    buys1h: number | null;
    sells1h: number | null;
    dataClass: string;
    payload: unknown;
  }>;
  reports: Array<{
    mint: string;
    checkedAtMs: number;
    verdict: 'PASS' | 'REJECTED' | 'INELIGIBLE';
    synthetic: boolean;
  }>;
}

// --- Phase 8 dashboard/audit read records ---------------------------------
// Read-only projections over the ledger tables (postgres) or the in-process
// stores (ephemeral). They exist so the operations dashboard renders exactly
// what was recorded — the UI never reconstructs history from the live book.

export interface DiscoveryRecord {
  id: number;
  mint: string;
  symbol: string | null;
  source: string;
  discoveredAt: string;
  provenance: string | null;
  /** Latest recorded market observation for the mint, when one exists. */
  latestObservation: {
    provider: string;
    priceUsd: number | null;
    liquidityUsd: number | null;
    observedAt: string;
    freshness: string;
  } | null;
  /** Latest recorded check outcome for the mint, when one exists. */
  lastCheck: { verdict: string; stage: string; at: string; synthetic: boolean } | null;
}

export interface DailyReportRecord {
  day: string;
  report: unknown;
  generatedAt: string;
}

export interface OrderRecord {
  id: string;
  seq: number;
  mint: string;
  symbol: string | null;
  side: 'buy' | 'sell';
  /** Buys: 'entry' (simulated paper) | 'live_entry' (user-confirmed real
   *  fill). Sells: 'exit' (rule-driven) | 'manual'. The kind is the
   *  ledger-level separation between simulated and real fills. */
  kind: string;
  status: string;
  reason: string | null;
  requestedUsd: number | null;
  requestedQty: number | null;
  verificationReportId: string | null;
  configVersion: string | null;
  configHash: string | null;
  createdAt: string;
}

export interface FillRecord {
  id: string;
  seq: number;
  orderId: string;
  /** Kind of the parent order ('entry' | 'live_entry' | 'exit' | 'manual'). */
  orderKind: string;
  mint: string;
  symbol: string | null;
  qty: number;
  price: number;
  fillPrice: number;
  grossUsd: number;
  feeUsd: number;
  netUsd: number;
  costReleasedUsd: number;
  realizedPnlUsd: number;
  fractionOfOriginal: number;
  isClose: boolean;
  slippageExceeded: boolean;
  reason: string;
  createdAt: string;
}

export interface ConfigSnapshotRecord {
  version: string;
  hash: string;
  savedAt: string;
  body: TradingConfig;
}

export interface DecisionSummaryRecord {
  id: string;
  verificationReportId: string | null;
  mint: string;
  runAt: string;
  provider: string | null;
  synthetic: boolean;
  recommendation: PipelineRun['recommendation'];
  configVersion: string;
  configHash: string;
}

export interface DecisionDetailRecord extends DecisionSummaryRecord {
  stages: PipelineRun['stages'];
  intelligence: PipelineRun['intelligence'];
  /** The verification report recorded alongside the decision, when stored. */
  report: VerificationReport | null;
}

export interface BookRepository {
  readonly mode: 'postgres' | 'ephemeral';
  migrate(): Promise<{ applied: string[]; alreadyApplied: string[] }>;
  healthcheck(): Promise<boolean>;
  loadBook(): Promise<BookState>;
  clearBook(): Promise<void>;
  recordCheckOutcome(input: CheckOutcomeInput): Promise<void>;
  recordOpen(input: OpenPositionInput): Promise<{ applied: boolean }>;
  recordExitFill(input: ExitFillInput): Promise<{ applied: boolean }>;
  recordObservation(input: ObservationInput): Promise<void>;
  recordDiscovery(input: { mint: string; symbol: string | null; source: string; provenance?: string }): Promise<void>;
  recordRiskEvent(input: { kind: string; mint?: string | null; detail: string; data?: Record<string, unknown> }): Promise<void>;
  recordError(source: string, message: string, detail?: unknown): Promise<void>;
  saveConfigSnapshot(config: TradingConfig): Promise<void>;
  saveDailyReport(day: string, report: unknown): Promise<void>;
  recordBacktestRun(run: StoredBacktestRun): Promise<void>;
  getBacktestRun(id: string): Promise<StoredBacktestRun | null>;
  listBacktestRuns(limit?: number): Promise<Array<Omit<StoredBacktestRun, 'fills' | 'equityCurve'>>>;
  /** Phase 11: strategy-comparison group records. */
  recordComparison(comparison: StoredComparison): Promise<void>;
  getComparison(id: string): Promise<StoredComparison | null>;
  listComparisons(limit?: number): Promise<Array<Omit<StoredComparison, 'report'>>>;
  /** Phase 11: raw rows for the recorded-historical dataset assembler. */
  listDatasetSourceRows(): Promise<DatasetSourceRows>;
  /** Phase 9: read back recent risk events (alerts live here as
   *  kind = 'alert:<kind>' rows alongside guard/stop events). */
  listRiskEvents(limit?: number, mint?: string): Promise<RiskEventRecord[]>;
  /** Phase 8 dashboard/audit reads: read-only listings over the recorded
   *  ledger (postgres) or the in-process stores (ephemeral). */
  listDiscoveries(opts?: { mint?: string; limit?: number }): Promise<DiscoveryRecord[]>;
  listDailyReports(limit?: number): Promise<DailyReportRecord[]>;
  listOrders(opts?: { mint?: string; limit?: number }): Promise<OrderRecord[]>;
  listFills(opts?: { mint?: string; limit?: number }): Promise<FillRecord[]>;
  listConfigSnapshots(limit?: number): Promise<ConfigSnapshotRecord[]>;
  listDecisions(opts?: { mint?: string; limit?: number }): Promise<DecisionSummaryRecord[]>;
  getDecision(id: string): Promise<DecisionDetailRecord | null>;
  /** Phase 9 job_runs: claim one run row by idempotency key. Exactly one
   *  claimant wins; everyone else gets { claimed: false }. This is the
   *  scheduler's mutual-exclusion primitive. */
  claimJobRun(input: {
    id: string;
    jobName: string;
    idempotencyKey: string;
    trigger: 'scheduled' | 'manual' | 'retry';
    scheduledFor: string | null;
  }): Promise<{ claimed: boolean; runId: string }>;
  finishJobRun(
    runId: string,
    outcome: { status: 'succeeded' | 'failed' | 'skipped'; attempts: number; detail?: Record<string, unknown>; error?: string | null },
  ): Promise<void>;
  listJobRuns(opts?: { jobName?: string; limit?: number }): Promise<JobRunRecord[]>;
}

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const fmtTime = (d: Date): string => d.toISOString().replace('T', ' ').slice(0, 16);

// --- PostgreSQL implementation --------------------------------------------

export class PgBookRepository implements BookRepository {
  readonly mode = 'postgres' as const;
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = getPool(connectionString);
  }

  async migrate(): Promise<{ applied: string[]; alreadyApplied: string[] }> {
    const { runMigrations } = await import('./migrate');
    return runMigrations(this.pool);
  }

  async healthcheck(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async loadBook(): Promise<BookState> {
    const posRes = await this.pool.query<{ state: OpenPosition }>(
      `SELECT state FROM positions WHERE status = 'open' ORDER BY opened_at ASC`,
    );
    const positions = posRes.rows.map((r) => r.state);

    const fillRes = await this.pool.query(
      `SELECT f.seq, f.mint, f.symbol, f.qty, f.net_usd, f.realized_pnl_usd, f.is_close, f.reason, f.created_at,
              o.side AS order_side, o.requested_usd
         FROM paper_fills f
         JOIN paper_orders o ON o.id = f.order_id
        ORDER BY f.seq ASC`,
    );
    const tradesAsc: TradeRecord[] = fillRes.rows.map((r) => {
      const time = fmtTime(new Date(r.created_at));
      if (r.order_side === 'buy') {
        return { time, mint: r.mint, symbol: r.symbol ?? '', action: 'open' as const, usd: num(r.requested_usd), pnl: 0, reason: r.reason };
      }
      return {
        time,
        mint: r.mint,
        symbol: r.symbol ?? '',
        action: r.is_close ? ('close' as const) : ('partial' as const),
        usd: num(r.net_usd),
        pnl: num(r.realized_pnl_usd),
        reason: r.reason,
      };
    });
    const trades = tradesAsc.reverse(); // desk book is newest-first

    const logRes = await this.pool.query(
      `SELECT time_text, mint, symbol, stage, verdict, confidence, reason, synthetic
         FROM check_logs ORDER BY id DESC LIMIT 50`,
    );
    const checkLogs: CheckLogItem[] = logRes.rows.map((r) => ({
      time: r.time_text,
      mint: r.mint,
      symbol: r.symbol,
      stage: r.stage,
      verdict: r.verdict,
      confidence: num(r.confidence),
      reason: r.reason,
      ...(r.synthetic ? { synthetic: true } : {}),
    }));

    const cfgRes = await this.pool.query<{ body: TradingConfig }>(
      `SELECT body FROM strategy_configs ORDER BY id DESC LIMIT 1`,
    );
    const config = cfgRes.rows.length > 0 ? cfgRes.rows[0].body : null;

    return { positions, trades, checkLogs, config };
  }

  async clearBook(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM paper_fills');
      await client.query('DELETE FROM positions');
      await client.query('DELETE FROM paper_orders');
      await client.query('DELETE FROM check_logs');
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async insertObservation(client: pg.PoolClient, o: ObservationInput): Promise<void> {
    await client.query(
      `INSERT INTO market_observations
         (provider, subject, pair_address, observed_at, fetched_at_ms, price_usd, liquidity_usd,
          buys_1h, sells_1h, freshness, data_class, provenance, validation, payload)
       VALUES ($1,$2,$3,to_timestamp($4 / 1000.0),$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        o.provider, o.subject, o.pairAddress, o.observedAtMs, o.observedAtMs,
        o.priceUsd, o.liquidityUsd, o.buys1h, o.sells1h, o.freshness, o.dataClass,
        o.provenance, JSON.stringify(o.validation), o.payload === undefined ? null : JSON.stringify(o.payload),
      ],
    );
  }

  async recordObservation(input: ObservationInput): Promise<void> {
    const client = await this.pool.connect();
    try {
      await this.insertObservation(client, input);
    } finally {
      client.release();
    }
  }

  async recordCheckOutcome(input: CheckOutcomeInput): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const obs of input.observations) {
        await this.insertObservation(client, obs);
      }
      if (input.report && input.reportId) {
        await client.query(
          `INSERT INTO verification_reports
             (id, mint, checked_at, verdict, eligible, synthetic, config_version, config_hash, report)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (id) DO NOTHING`,
          [
            input.reportId, input.report.mint, input.report.checkedAt, input.report.verdict,
            input.report.eligible, input.report.synthetic, input.configVersion, input.configHash,
            JSON.stringify(input.report),
          ],
        );
      }
      if (input.run) {
        await client.query(
          `INSERT INTO ai_decisions
             (id, verification_report_id, mint, run_at, provider, synthetic, stages, intelligence, recommendation, config_version, config_hash)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (id) DO NOTHING`,
          [
            randomUUID(), input.reportId, input.run.mint, input.run.runAt,
            input.run.intelligence?.provider ?? null, input.run.synthetic,
            JSON.stringify(input.run.stages),
            input.run.intelligence ? JSON.stringify(input.run.intelligence) : null,
            JSON.stringify(input.run.recommendation), input.run.configVersion, input.run.configHash,
          ],
        );
      }
      const log = input.checkLog;
      await client.query(
        `INSERT INTO check_logs
           (logged_at, time_text, mint, symbol, stage, verdict, confidence, reason, synthetic, verification_report_id)
         VALUES (now(), $1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          log.time, log.mint, log.symbol, log.stage, log.verdict, log.confidence,
          log.reason, log.synthetic === true, input.reportId,
        ],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async recordOpen(input: OpenPositionInput): Promise<{ applied: boolean }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Phase 10: live-assisted entries are REAL user-executed fills and are
      // recorded under their own order kind so ledger queries can always
      // separate them from simulated paper fills.
      const orderKind = input.origin === 'live-assisted' ? 'live_entry' : 'entry';
      const orderReason = input.origin === 'live-assisted' ? `live-assisted confirmed fill (tx ${input.externalTxRef ?? 'n/a'})` : 'entry';
      const orderRes = await client.query(
        `INSERT INTO paper_orders
           (id, idempotency_key, mint, symbol, side, kind, status, reason, requested_usd, requested_qty,
            verification_report_id, config_version, config_hash)
         VALUES ($1,$2,$3,$4,'buy',$10,'filled',$11,$5,$6,$7,$8,$9)
         ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
        [
          input.orderId, input.orderIdempotencyKey, input.position.mint, input.position.symbol,
          input.ticketUsd, input.entryFill.qty, input.verificationReportId,
          input.configVersion, input.configHash, orderKind, orderReason,
        ],
      );
      if (orderRes.rowCount === 0) {
        // Idempotent replay: this entry was already recorded in full.
        await client.query('COMMIT');
        return { applied: false };
      }
      const f = input.entryFill;
      await client.query(
        `INSERT INTO paper_fills
           (id, order_id, idempotency_key, mint, symbol, qty, price, fill_price, gross_usd, fee_usd,
            net_usd, cost_released_usd, realized_pnl_usd, fraction_of_original, is_close, slippage_exceeded, reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,0,1,false,false,$12)`,
        [
          randomUUID(), input.orderId, input.fillIdempotencyKey, input.position.mint, input.position.symbol,
          f.qty, f.price, f.fillPrice, f.grossUsd, f.feeUsd, f.netUsd, orderReason,
        ],
      );
      const p = input.position;
      await client.query(
        `INSERT INTO positions
           (id, mint, symbol, status, entry_price, qty0, qty, cost_basis_usd, realized_pnl_usd, fees_paid_usd,
            opened_at, entry_order_id, verification_report_id, state)
         VALUES ($1,$2,$3,'open',$4,$5,$6,$7,$8,$9,to_timestamp($10 / 1000.0),$11,$12,$13)`,
        [
          input.positionId, p.mint, p.symbol, p.entry, p.qty0, p.qty,
          p.costBasisUsd ?? 0, p.realizedPnlUsd ?? 0, p.feesPaidUsd ?? 0, p.opened,
          input.orderId, input.verificationReportId, JSON.stringify(p),
        ],
      );
      await this.insertSnapshot(client, input.snapshot);
      await client.query('COMMIT');
      return { applied: true };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async recordExitFill(input: ExitFillInput): Promise<{ applied: boolean }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const orderRes = await client.query(
        `INSERT INTO paper_orders
           (id, idempotency_key, mint, symbol, side, kind, status, reason, requested_qty,
            verification_report_id, config_version, config_hash)
         VALUES ($1,$2,$3,$4,'sell',$5,'filled',$6,$7,NULL,$8,$9)
         ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
        [
          input.orderId, input.orderIdempotencyKey, input.position.mint, input.position.symbol,
          input.kind, input.fill.reason, input.fill.qty, input.configVersion, input.configHash,
        ],
      );
      if (orderRes.rowCount === 0) {
        // Idempotent replay: fill already recorded; position already updated.
        await client.query('COMMIT');
        return { applied: false };
      }
      const f = input.fill;
      await client.query(
        `INSERT INTO paper_fills
           (id, order_id, idempotency_key, mint, symbol, qty, price, fill_price, gross_usd, fee_usd,
            net_usd, cost_released_usd, realized_pnl_usd, fraction_of_original, is_close, slippage_exceeded, reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [
          input.fillId, input.orderId, input.fillIdempotencyKey, input.position.mint, input.position.symbol,
          f.qty, f.price, f.fillPrice, f.grossUsd, f.feeUsd, f.netUsd, f.costReleasedUsd,
          f.realizedPnlUsd, f.fractionOfOriginal, f.isClose, f.slippageExceeded, f.reason,
        ],
      );
      const p = input.position;
      const upd = await client.query(
        `UPDATE positions
            SET qty = $2, cost_basis_usd = $3, realized_pnl_usd = $4, fees_paid_usd = $5,
                status = $6, closed_at = CASE WHEN $6 = 'closed' THEN now() ELSE closed_at END,
                state = $7, updated_at = now()
          WHERE id = $1`,
        [
          input.positionId, p.qty, p.costBasisUsd ?? 0, p.realizedPnlUsd ?? 0, p.feesPaidUsd ?? 0,
          f.isClose ? 'closed' : 'open', JSON.stringify(p),
        ],
      );
      if (upd.rowCount === 0) {
        throw new Error(`recordExitFill: position ${input.positionId} not found in ledger`);
      }
      await this.insertSnapshot(client, input.snapshot);
      await client.query('COMMIT');
      return { applied: true };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async insertSnapshot(client: pg.PoolClient, s: SnapshotInput): Promise<void> {
    await client.query(
      `INSERT INTO portfolio_snapshots (equity_usd, realized_pnl_usd, open_positions, exposure_usd, detail)
       VALUES ($1,$2,$3,$4,'{}'::jsonb)`,
      [s.equityUsd, s.realizedPnlUsd, s.openPositions, s.exposureUsd],
    );
  }

  async recordDiscovery(input: { mint: string; symbol: string | null; source: string; provenance?: string }): Promise<void> {
    await this.pool.query(
      `INSERT INTO token_discoveries (mint, symbol, source, discovered_at, provenance)
       VALUES ($1,$2,$3,now(),$4)`,
      [input.mint, input.symbol, input.source, input.provenance ?? null],
    );
  }

  async recordRiskEvent(input: { kind: string; mint?: string | null; detail: string; data?: Record<string, unknown> }): Promise<void> {
    await this.pool.query(
      `INSERT INTO risk_events (kind, mint, detail, data) VALUES ($1,$2,$3,$4)`,
      [input.kind, input.mint ?? null, input.detail, JSON.stringify(input.data ?? {})],
    );
  }

  async recordError(source: string, message: string, detail?: unknown): Promise<void> {
    await this.pool.query(
      `INSERT INTO operational_errors (source, message, detail) VALUES ($1,$2,$3)`,
      [source, message, detail === undefined ? null : JSON.stringify(detail)],
    );
  }

  async saveConfigSnapshot(config: TradingConfig): Promise<void> {
    await this.pool.query(
      `INSERT INTO strategy_configs (config_version, config_hash, body) VALUES ($1,$2,$3)
       ON CONFLICT (config_version, config_hash) DO NOTHING`,
      [config.configVersion, config.configHash, JSON.stringify(config)],
    );
  }

  async saveDailyReport(day: string, report: unknown): Promise<void> {
    await this.pool.query(
      `INSERT INTO daily_reports (day, report) VALUES ($1,$2)
       ON CONFLICT (day) DO UPDATE SET report = EXCLUDED.report, generated_at = now()`,
      [day, JSON.stringify(report)],
    );
  }

  async recordBacktestRun(run: StoredBacktestRun): Promise<void> {
    await this.pool.query(
      `INSERT INTO backtest_runs
         (id, dataset_label, data_class, config, trading_config_version, trading_config_hash, metrics, fills, equity_curve, notes, variant, comparison_group_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (id) DO NOTHING`,
      [
        run.id, run.datasetLabel, run.dataClass, JSON.stringify(run.config),
        run.tradingConfigVersion, run.tradingConfigHash, JSON.stringify(run.metrics),
        JSON.stringify(run.fills), JSON.stringify(run.equityCurve), JSON.stringify(run.notes),
        run.variant ?? null, run.comparisonGroupId ?? null,
      ],
    );
  }

  async getBacktestRun(id: string): Promise<StoredBacktestRun | null> {
    const res = await this.pool.query(
      `SELECT id, dataset_label, data_class, config, trading_config_version, trading_config_hash,
              metrics, fills, equity_curve, notes, variant, comparison_group_id
         FROM backtest_runs WHERE id = $1`,
      [id],
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      datasetLabel: r.dataset_label,
      dataClass: r.data_class,
      config: r.config,
      tradingConfigVersion: r.trading_config_version,
      tradingConfigHash: r.trading_config_hash,
      metrics: r.metrics,
      fills: r.fills,
      equityCurve: r.equity_curve,
      notes: r.notes ?? [],
      variant: r.variant ?? null,
      comparisonGroupId: r.comparison_group_id ?? null,
    };
  }

  async listBacktestRuns(limit = 20): Promise<Array<Omit<StoredBacktestRun, 'fills' | 'equityCurve'>>> {
    const res = await this.pool.query(
      `SELECT id, dataset_label, data_class, config, trading_config_version, trading_config_hash, metrics, notes, variant, comparison_group_id
         FROM backtest_runs ORDER BY created_at DESC LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      datasetLabel: r.dataset_label,
      dataClass: r.data_class,
      config: r.config,
      tradingConfigVersion: r.trading_config_version,
      tradingConfigHash: r.trading_config_hash,
      metrics: r.metrics,
      notes: r.notes ?? [],
      variant: r.variant ?? null,
      comparisonGroupId: r.comparison_group_id ?? null,
    }));
  }

  async recordComparison(comparison: StoredComparison): Promise<void> {
    await this.pool.query(
      `INSERT INTO comparison_groups (id, created_at, dataset_label, data_class, config, report)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO NOTHING`,
      [
        comparison.id, comparison.createdAt, comparison.datasetLabel, comparison.dataClass,
        JSON.stringify(comparison.config), JSON.stringify(comparison.report),
      ],
    );
  }

  async getComparison(id: string): Promise<StoredComparison | null> {
    const res = await this.pool.query(
      `SELECT id, created_at, dataset_label, data_class, config, report
         FROM comparison_groups WHERE id = $1`,
      [id],
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      createdAt: new Date(r.created_at).toISOString(),
      datasetLabel: r.dataset_label,
      dataClass: r.data_class,
      config: r.config,
      report: r.report,
    };
  }

  async listComparisons(limit = 20): Promise<Array<Omit<StoredComparison, 'report'>>> {
    const res = await this.pool.query(
      `SELECT id, created_at, dataset_label, data_class, config
         FROM comparison_groups ORDER BY created_at DESC LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      createdAt: new Date(r.created_at).toISOString(),
      datasetLabel: r.dataset_label,
      dataClass: r.data_class,
      config: r.config,
    }));
  }

  async listDatasetSourceRows(): Promise<DatasetSourceRows> {
    const obs = await this.pool.query(
      `SELECT subject, provider, fetched_at_ms, price_usd, liquidity_usd, buys_1h, sells_1h, data_class, payload
         FROM market_observations ORDER BY subject, fetched_at_ms`,
    );
    const reps = await this.pool.query(
      `SELECT mint, checked_at, verdict, synthetic FROM verification_reports ORDER BY mint, checked_at`,
    );
    return {
      observations: obs.rows.map((r) => ({
        subject: r.subject,
        provider: r.provider,
        observedAtMs: Number(r.fetched_at_ms),
        priceUsd: numOrNull(r.price_usd),
        liquidityUsd: numOrNull(r.liquidity_usd),
        buys1h: r.buys_1h === null || r.buys_1h === undefined ? null : Number(r.buys_1h),
        sells1h: r.sells_1h === null || r.sells_1h === undefined ? null : Number(r.sells_1h),
        dataClass: r.data_class,
        payload: r.payload ?? null,
      })),
      reports: reps.rows
        .filter((r) => r.verdict === 'PASS' || r.verdict === 'REJECTED' || r.verdict === 'INELIGIBLE')
        .map((r) => ({
          mint: r.mint,
          checkedAtMs: new Date(r.checked_at).getTime(),
          verdict: r.verdict as 'PASS' | 'REJECTED' | 'INELIGIBLE',
          synthetic: r.synthetic === true,
        })),
    };
  }

  async listRiskEvents(limit = 50, mint?: string): Promise<RiskEventRecord[]> {
    const res = await this.pool.query(
      `SELECT id, occurred_at, kind, mint, detail, data FROM risk_events
        WHERE ($2::text IS NULL OR mint = $2)
        ORDER BY id DESC LIMIT $1`,
      [limit, mint ?? null],
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      occurredAt: new Date(r.occurred_at).toISOString(),
      kind: r.kind,
      mint: r.mint ?? null,
      detail: r.detail,
      data: r.data ?? {},
    }));
  }

  async listDiscoveries(opts?: { mint?: string; limit?: number }): Promise<DiscoveryRecord[]> {
    const limit = opts?.limit ?? 50;
    const res = await this.pool.query(
      `SELECT d.id, d.mint, d.symbol, d.source, d.discovered_at, d.provenance,
              o.provider AS obs_provider, o.price_usd AS obs_price, o.liquidity_usd AS obs_liq,
              o.observed_at AS obs_at, o.freshness AS obs_freshness,
              c.verdict AS check_verdict, c.stage AS check_stage, c.logged_at AS check_at,
              c.synthetic AS check_synthetic
         FROM token_discoveries d
         LEFT JOIN LATERAL (
           SELECT provider, price_usd, liquidity_usd, observed_at, freshness
             FROM market_observations
            WHERE subject = d.mint
            ORDER BY observed_at DESC, id DESC
            LIMIT 1
         ) o ON true
         LEFT JOIN LATERAL (
           SELECT verdict, stage, logged_at, synthetic
             FROM check_logs
            WHERE mint = d.mint
            ORDER BY id DESC
            LIMIT 1
         ) c ON true
        WHERE ($1::text IS NULL OR d.mint = $1)
        ORDER BY d.discovered_at DESC, d.id DESC
        LIMIT $2`,
      [opts?.mint ?? null, limit],
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      mint: r.mint,
      symbol: r.symbol ?? null,
      source: r.source,
      discoveredAt: new Date(r.discovered_at).toISOString(),
      provenance: r.provenance ?? null,
      latestObservation: r.obs_at
        ? {
            provider: r.obs_provider,
            priceUsd: numOrNull(r.obs_price),
            liquidityUsd: numOrNull(r.obs_liq),
            observedAt: new Date(r.obs_at).toISOString(),
            freshness: r.obs_freshness,
          }
        : null,
      lastCheck: r.check_verdict
        ? {
            verdict: r.check_verdict,
            stage: r.check_stage,
            at: new Date(r.check_at).toISOString(),
            synthetic: r.check_synthetic === true,
          }
        : null,
    }));
  }

  async listDailyReports(limit = 30): Promise<DailyReportRecord[]> {
    const res = await this.pool.query(
      `SELECT day, report, generated_at FROM daily_reports ORDER BY day DESC LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => ({
      day: r.day,
      report: r.report,
      generatedAt: new Date(r.generated_at).toISOString(),
    }));
  }

  async listOrders(opts?: { mint?: string; limit?: number }): Promise<OrderRecord[]> {
    const limit = opts?.limit ?? 100;
    const res = await this.pool.query(
      `SELECT * FROM paper_orders
        WHERE ($1::text IS NULL OR mint = $1)
        ORDER BY seq DESC LIMIT $2`,
      [opts?.mint ?? null, limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      seq: Number(r.seq),
      mint: r.mint,
      symbol: r.symbol ?? null,
      side: r.side,
      kind: r.kind,
      status: r.status,
      reason: r.reason ?? null,
      requestedUsd: numOrNull(r.requested_usd),
      requestedQty: numOrNull(r.requested_qty),
      verificationReportId: r.verification_report_id ?? null,
      configVersion: r.config_version ?? null,
      configHash: r.config_hash ?? null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async listFills(opts?: { mint?: string; limit?: number }): Promise<FillRecord[]> {
    const limit = opts?.limit ?? 100;
    const res = await this.pool.query(
      `SELECT f.*, o.kind AS order_kind
         FROM paper_fills f
         JOIN paper_orders o ON o.id = f.order_id
        WHERE ($1::text IS NULL OR f.mint = $1)
        ORDER BY f.seq DESC LIMIT $2`,
      [opts?.mint ?? null, limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      seq: Number(r.seq),
      orderId: r.order_id,
      orderKind: r.order_kind,
      mint: r.mint,
      symbol: r.symbol ?? null,
      qty: num(r.qty),
      price: num(r.price),
      fillPrice: num(r.fill_price),
      grossUsd: num(r.gross_usd),
      feeUsd: num(r.fee_usd),
      netUsd: num(r.net_usd),
      costReleasedUsd: num(r.cost_released_usd),
      realizedPnlUsd: num(r.realized_pnl_usd),
      fractionOfOriginal: num(r.fraction_of_original),
      isClose: r.is_close === true,
      slippageExceeded: r.slippage_exceeded === true,
      reason: r.reason,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async listConfigSnapshots(limit = 50): Promise<ConfigSnapshotRecord[]> {
    const res = await this.pool.query(
      `SELECT config_version, config_hash, body, saved_at FROM strategy_configs ORDER BY id DESC LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => ({
      version: r.config_version,
      hash: r.config_hash,
      savedAt: new Date(r.saved_at).toISOString(),
      body: r.body,
    }));
  }

  async listDecisions(opts?: { mint?: string; limit?: number }): Promise<DecisionSummaryRecord[]> {
    const limit = opts?.limit ?? 50;
    const res = await this.pool.query(
      `SELECT id, verification_report_id, mint, run_at, provider, synthetic, recommendation,
              config_version, config_hash
         FROM ai_decisions
        WHERE ($1::text IS NULL OR mint = $1)
        ORDER BY run_at DESC, created_at DESC
        LIMIT $2`,
      [opts?.mint ?? null, limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      verificationReportId: r.verification_report_id ?? null,
      mint: r.mint,
      runAt: new Date(r.run_at).toISOString(),
      provider: r.provider ?? null,
      synthetic: r.synthetic === true,
      recommendation: r.recommendation,
      configVersion: r.config_version,
      configHash: r.config_hash,
    }));
  }

  async getDecision(id: string): Promise<DecisionDetailRecord | null> {
    const res = await this.pool.query(
      `SELECT d.id, d.verification_report_id, d.mint, d.run_at, d.provider, d.synthetic,
              d.stages, d.intelligence, d.recommendation, d.config_version, d.config_hash,
              vr.report AS report_json
         FROM ai_decisions d
         LEFT JOIN verification_reports vr ON vr.id = d.verification_report_id
        WHERE d.id = $1`,
      [id],
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      verificationReportId: r.verification_report_id ?? null,
      mint: r.mint,
      runAt: new Date(r.run_at).toISOString(),
      provider: r.provider ?? null,
      synthetic: r.synthetic === true,
      recommendation: r.recommendation,
      configVersion: r.config_version,
      configHash: r.config_hash,
      stages: r.stages ?? [],
      intelligence: r.intelligence ?? null,
      report: r.report_json ?? null,
    };
  }

  async claimJobRun(input: {
    id: string;
    jobName: string;
    idempotencyKey: string;
    trigger: 'scheduled' | 'manual' | 'retry';
    scheduledFor: string | null;
  }): Promise<{ claimed: boolean; runId: string }> {
    const res = await this.pool.query(
      `INSERT INTO job_runs (id, job_name, idempotency_key, trigger, scheduled_for, status)
       VALUES ($1,$2,$3,$4,$5,'running')
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [input.id, input.jobName, input.idempotencyKey, input.trigger, input.scheduledFor],
    );
    if (res.rowCount && res.rowCount > 0) return { claimed: true, runId: input.id };
    const existing = await this.pool.query<{ id: string }>(
      `SELECT id FROM job_runs WHERE idempotency_key = $1`,
      [input.idempotencyKey],
    );
    return { claimed: false, runId: existing.rows[0]?.id ?? input.id };
  }

  async finishJobRun(
    runId: string,
    outcome: { status: 'succeeded' | 'failed' | 'skipped'; attempts: number; detail?: Record<string, unknown>; error?: string | null },
  ): Promise<void> {
    await this.pool.query(
      `UPDATE job_runs SET status = $2, attempts = $3, detail = $4, error = $5, finished_at = now() WHERE id = $1`,
      [runId, outcome.status, outcome.attempts, JSON.stringify(outcome.detail ?? {}), outcome.error ?? null],
    );
  }

  async listJobRuns(opts?: { jobName?: string; limit?: number }): Promise<JobRunRecord[]> {
    const limit = opts?.limit ?? 50;
    const res = opts?.jobName
      ? await this.pool.query(
          `SELECT * FROM job_runs WHERE job_name = $1 ORDER BY started_at DESC LIMIT $2`,
          [opts.jobName, limit],
        )
      : await this.pool.query(`SELECT * FROM job_runs ORDER BY started_at DESC LIMIT $1`, [limit]);
    return res.rows.map((r) => ({
      id: r.id,
      jobName: r.job_name,
      idempotencyKey: r.idempotency_key,
      trigger: r.trigger,
      scheduledFor: r.scheduled_for ? new Date(r.scheduled_for).toISOString() : null,
      startedAt: new Date(r.started_at).toISOString(),
      finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
      status: r.status,
      attempts: Number(r.attempts),
      detail: r.detail ?? {},
      error: r.error ?? null,
    }));
  }
}

// --- Ephemeral implementation ----------------------------------------------
// Used when DATABASE_URL is unset. Everything is a no-op sink: the desk's
// runtime truth is its in-memory book (exactly the pre-Phase-7 behavior),
// and the status endpoint labels the mode 'ephemeral' so nobody mistakes it
// for durable persistence. Backtest runs live in a process-local map so the
// backtest API works the same way in both modes (still not durable).

export class MemoryBookRepository implements BookRepository {
  readonly mode = 'ephemeral' as const;
  private readonly backtests = new Map<string, StoredBacktestRun>();
  private readonly comparisons = new Map<string, StoredComparison>();
  // Phase 9/10: risk events and job runs are kept in-process so the alerts
  // and jobs surfaces work in ephemeral mode as well. Still NOT durable —
  // they vanish on restart, exactly like the rest of ephemeral state, and
  // the persistence status says so.
  private readonly riskEvents: RiskEventRecord[] = [];
  private readonly jobRuns = new Map<string, JobRunRecord>();
  private riskEventSeq = 0;
  // Phase 8: the dashboard/audit listings are also kept in-process (same
  // honesty rule as above — process-local only, labeled ephemeral by the
  // status surface). Idempotency keys are tracked so a replayed write unit
  // reports { applied: false } exactly like the PostgreSQL ledger.
  private readonly discoveries: DiscoveryRecord[] = [];
  private discoverySeq = 0;
  private readonly latestObservations = new Map<string, NonNullable<DiscoveryRecord['latestObservation']>>();
  private readonly lastChecks = new Map<string, NonNullable<DiscoveryRecord['lastCheck']>>();
  private readonly dailyReports = new Map<string, DailyReportRecord>();
  private readonly configSnapshots: ConfigSnapshotRecord[] = [];
  private readonly orders: OrderRecord[] = [];
  private readonly fills: FillRecord[] = [];
  private orderSeq = 0;
  private fillSeq = 0;
  private readonly appliedIdempotencyKeys = new Set<string>();
  private readonly decisions = new Map<string, DecisionDetailRecord>();

  async migrate(): Promise<{ applied: string[]; alreadyApplied: string[] }> {
    return { applied: [], alreadyApplied: [] };
  }
  async healthcheck(): Promise<boolean> {
    return true;
  }
  async loadBook(): Promise<BookState> {
    return { positions: [], trades: [], checkLogs: [], config: null };
  }
  async clearBook(): Promise<void> {
    this.backtests.clear();
    // Mirror the PostgreSQL clearBook: fills/orders are book state and go;
    // audit records (decisions, daily reports, discoveries, risk events)
    // are history and survive a desk reset.
    this.orders.length = 0;
    this.fills.length = 0;
  }
  async recordCheckOutcome(input: CheckOutcomeInput): Promise<void> {
    const log = input.checkLog;
    this.lastChecks.set(log.mint, {
      verdict: log.verdict,
      stage: log.stage,
      at: log.time,
      synthetic: log.synthetic === true,
    });
    if (input.run) {
      const id = randomUUID();
      this.decisions.set(id, {
        id,
        verificationReportId: input.reportId,
        mint: input.run.mint,
        runAt: input.run.runAt,
        provider: input.run.intelligence?.provider ?? null,
        synthetic: input.run.synthetic,
        recommendation: input.run.recommendation,
        configVersion: input.run.configVersion,
        configHash: input.run.configHash,
        stages: input.run.stages,
        intelligence: input.run.intelligence,
        report: input.report,
      });
    }
  }
  async recordOpen(input: OpenPositionInput): Promise<{ applied: boolean }> {
    if (this.appliedIdempotencyKeys.has(input.orderIdempotencyKey)) return { applied: false };
    this.appliedIdempotencyKeys.add(input.orderIdempotencyKey);
    this.appliedIdempotencyKeys.add(input.fillIdempotencyKey);
    const kind = input.origin === 'live-assisted' ? 'live_entry' : 'entry';
    const reason = input.origin === 'live-assisted'
      ? `live-assisted confirmed fill (tx ${input.externalTxRef ?? 'n/a'})`
      : 'entry';
    const now = new Date().toISOString();
    this.orders.unshift({
      id: input.orderId,
      seq: ++this.orderSeq,
      mint: input.position.mint,
      symbol: input.position.symbol,
      side: 'buy',
      kind,
      status: 'filled',
      reason,
      requestedUsd: input.ticketUsd,
      requestedQty: input.entryFill.qty,
      verificationReportId: input.verificationReportId,
      configVersion: input.configVersion,
      configHash: input.configHash,
      createdAt: now,
    });
    const f = input.entryFill;
    this.fills.unshift({
      id: randomUUID(),
      seq: ++this.fillSeq,
      orderId: input.orderId,
      orderKind: kind,
      mint: input.position.mint,
      symbol: input.position.symbol,
      qty: f.qty,
      price: f.price,
      fillPrice: f.fillPrice,
      grossUsd: f.grossUsd,
      feeUsd: f.feeUsd,
      netUsd: f.netUsd,
      costReleasedUsd: 0,
      realizedPnlUsd: 0,
      fractionOfOriginal: 1,
      isClose: false,
      slippageExceeded: false,
      reason,
      createdAt: now,
    });
    return { applied: true };
  }
  async recordExitFill(input: ExitFillInput): Promise<{ applied: boolean }> {
    if (this.appliedIdempotencyKeys.has(input.orderIdempotencyKey)) return { applied: false };
    this.appliedIdempotencyKeys.add(input.orderIdempotencyKey);
    this.appliedIdempotencyKeys.add(input.fillIdempotencyKey);
    const now = new Date().toISOString();
    const f = input.fill;
    this.orders.unshift({
      id: input.orderId,
      seq: ++this.orderSeq,
      mint: input.position.mint,
      symbol: input.position.symbol,
      side: 'sell',
      kind: input.kind,
      status: 'filled',
      reason: f.reason,
      requestedUsd: null,
      requestedQty: f.qty,
      verificationReportId: null,
      configVersion: input.configVersion,
      configHash: input.configHash,
      createdAt: now,
    });
    this.fills.unshift({
      id: input.fillId,
      seq: ++this.fillSeq,
      orderId: input.orderId,
      orderKind: input.kind,
      mint: input.position.mint,
      symbol: input.position.symbol,
      qty: f.qty,
      price: f.price,
      fillPrice: f.fillPrice,
      grossUsd: f.grossUsd,
      feeUsd: f.feeUsd,
      netUsd: f.netUsd,
      costReleasedUsd: f.costReleasedUsd,
      realizedPnlUsd: f.realizedPnlUsd,
      fractionOfOriginal: f.fractionOfOriginal,
      isClose: f.isClose,
      slippageExceeded: f.slippageExceeded,
      reason: f.reason,
      createdAt: now,
    });
    return { applied: true };
  }
  async recordObservation(input: ObservationInput): Promise<void> {
    this.latestObservations.set(input.subject, {
      provider: input.provider,
      priceUsd: input.priceUsd,
      liquidityUsd: input.liquidityUsd,
      observedAt: new Date(input.observedAtMs).toISOString(),
      freshness: input.freshness,
    });
  }
  async recordDiscovery(input: { mint: string; symbol: string | null; source: string; provenance?: string }): Promise<void> {
    this.discoveries.unshift({
      id: ++this.discoverySeq,
      mint: input.mint,
      symbol: input.symbol,
      source: input.source,
      discoveredAt: new Date().toISOString(),
      provenance: input.provenance ?? null,
      latestObservation: null,
      lastCheck: null,
    });
    if (this.discoveries.length > 500) this.discoveries.length = 500;
  }
  async recordRiskEvent(input: { kind: string; mint?: string | null; detail: string; data?: Record<string, unknown> }): Promise<void> {
    this.riskEvents.unshift({
      id: ++this.riskEventSeq,
      occurredAt: new Date().toISOString(),
      kind: input.kind,
      mint: input.mint ?? null,
      detail: input.detail,
      data: input.data ?? {},
    });
    if (this.riskEvents.length > 500) this.riskEvents.length = 500;
  }
  async recordError(): Promise<void> { /* ephemeral sink */ }
  async saveConfigSnapshot(config: TradingConfig): Promise<void> {
    const key = `${config.configVersion}:${config.configHash}`;
    if (this.configSnapshots.some((s) => `${s.version}:${s.hash}` === key)) return;
    this.configSnapshots.unshift({
      version: config.configVersion,
      hash: config.configHash,
      savedAt: new Date().toISOString(),
      body: structuredClone(config),
    });
  }
  async saveDailyReport(day: string, report: unknown): Promise<void> {
    this.dailyReports.set(day, { day, report, generatedAt: new Date().toISOString() });
  }

  async recordBacktestRun(run: StoredBacktestRun): Promise<void> {
    this.backtests.set(run.id, run);
  }
  async getBacktestRun(id: string): Promise<StoredBacktestRun | null> {
    return this.backtests.get(id) ?? null;
  }
  async listBacktestRuns(limit = 20): Promise<Array<Omit<StoredBacktestRun, 'fills' | 'equityCurve'>>> {
    return [...this.backtests.values()]
      .slice(-limit)
      .reverse()
      .map(({ fills: _f, equityCurve: _e, ...rest }) => rest);
  }

  async recordComparison(comparison: StoredComparison): Promise<void> {
    this.comparisons.set(comparison.id, comparison);
  }
  async getComparison(id: string): Promise<StoredComparison | null> {
    return this.comparisons.get(id) ?? null;
  }
  async listComparisons(limit = 20): Promise<Array<Omit<StoredComparison, 'report'>>> {
    return [...this.comparisons.values()]
      .slice(-limit)
      .reverse()
      .map(({ report: _r, ...rest }) => rest);
  }

  async listDatasetSourceRows(): Promise<DatasetSourceRows> {
    // The ephemeral sink retains only the latest observation per subject
    // and no verification-verdict history, so it can never satisfy the
    // assembler's sufficiency rules — return what exists and let the
    // assembler say exactly that.
    return {
      observations: [...this.latestObservations.entries()].map(([subject, o]) => ({
        subject,
        provider: o.provider,
        observedAtMs: new Date(o.observedAt).getTime(),
        priceUsd: o.priceUsd,
        liquidityUsd: o.liquidityUsd,
        buys1h: null,
        sells1h: null,
        dataClass: 'live',
        payload: null,
      })),
      reports: [],
    };
  }

  async listRiskEvents(limit = 50, mint?: string): Promise<RiskEventRecord[]> {
    return this.riskEvents
      .filter((e) => !mint || e.mint === mint)
      .slice(0, limit)
      .map((e) => ({ ...e }));
  }

  async listDiscoveries(opts?: { mint?: string; limit?: number }): Promise<DiscoveryRecord[]> {
    const limit = opts?.limit ?? 50;
    return this.discoveries
      .filter((d) => !opts?.mint || d.mint === opts.mint)
      .slice(0, limit)
      .map((d) => ({
        ...d,
        latestObservation: this.latestObservations.get(d.mint) ?? null,
        lastCheck: this.lastChecks.get(d.mint) ?? null,
      }));
  }

  async listDailyReports(limit = 30): Promise<DailyReportRecord[]> {
    return [...this.dailyReports.values()]
      .sort((a, b) => (a.day < b.day ? 1 : -1))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async listOrders(opts?: { mint?: string; limit?: number }): Promise<OrderRecord[]> {
    const limit = opts?.limit ?? 100;
    return this.orders
      .filter((o) => !opts?.mint || o.mint === opts.mint)
      .slice(0, limit)
      .map((o) => ({ ...o }));
  }

  async listFills(opts?: { mint?: string; limit?: number }): Promise<FillRecord[]> {
    const limit = opts?.limit ?? 100;
    return this.fills
      .filter((f) => !opts?.mint || f.mint === opts.mint)
      .slice(0, limit)
      .map((f) => ({ ...f }));
  }

  async listConfigSnapshots(limit = 50): Promise<ConfigSnapshotRecord[]> {
    return this.configSnapshots.slice(0, limit).map((s) => ({ ...s }));
  }

  async listDecisions(opts?: { mint?: string; limit?: number }): Promise<DecisionSummaryRecord[]> {
    const limit = opts?.limit ?? 50;
    return [...this.decisions.values()]
      .filter((d) => !opts?.mint || d.mint === opts.mint)
      .sort((a, b) => (a.runAt < b.runAt ? 1 : -1))
      .slice(0, limit)
      .map(({ stages: _s, intelligence: _i, report: _r, ...summary }) => summary);
  }

  async getDecision(id: string): Promise<DecisionDetailRecord | null> {
    const d = this.decisions.get(id);
    return d ? { ...d } : null;
  }

  async claimJobRun(input: {
    id: string;
    jobName: string;
    idempotencyKey: string;
    trigger: 'scheduled' | 'manual' | 'retry';
    scheduledFor: string | null;
  }): Promise<{ claimed: boolean; runId: string }> {
    for (const run of this.jobRuns.values()) {
      if (run.idempotencyKey === input.idempotencyKey) return { claimed: false, runId: run.id };
    }
    const record: JobRunRecord = {
      id: input.id,
      jobName: input.jobName,
      idempotencyKey: input.idempotencyKey,
      trigger: input.trigger,
      scheduledFor: input.scheduledFor,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      status: 'running',
      attempts: 0,
      detail: {},
      error: null,
    };
    this.jobRuns.set(record.id, record);
    return { claimed: true, runId: record.id };
  }

  async finishJobRun(
    runId: string,
    outcome: { status: 'succeeded' | 'failed' | 'skipped'; attempts: number; detail?: Record<string, unknown>; error?: string | null },
  ): Promise<void> {
    const run = this.jobRuns.get(runId);
    if (!run) return;
    run.status = outcome.status;
    run.attempts = outcome.attempts;
    run.detail = outcome.detail ?? {};
    run.error = outcome.error ?? null;
    run.finishedAt = new Date().toISOString();
  }

  async listJobRuns(opts?: { jobName?: string; limit?: number }): Promise<JobRunRecord[]> {
    const limit = opts?.limit ?? 50;
    return [...this.jobRuns.values()]
      .filter((r) => !opts?.jobName || r.jobName === opts.jobName)
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
}
