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
  /** Phase 9: read back recent risk events (alerts live here as
   *  kind = 'alert:<kind>' rows alongside guard/stop events). */
  listRiskEvents(limit?: number): Promise<RiskEventRecord[]>;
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
         (id, dataset_label, data_class, config, trading_config_version, trading_config_hash, metrics, fills, equity_curve, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO NOTHING`,
      [
        run.id, run.datasetLabel, run.dataClass, JSON.stringify(run.config),
        run.tradingConfigVersion, run.tradingConfigHash, JSON.stringify(run.metrics),
        JSON.stringify(run.fills), JSON.stringify(run.equityCurve), JSON.stringify(run.notes),
      ],
    );
  }

  async getBacktestRun(id: string): Promise<StoredBacktestRun | null> {
    const res = await this.pool.query(
      `SELECT id, dataset_label, data_class, config, trading_config_version, trading_config_hash,
              metrics, fills, equity_curve, notes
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
    };
  }

  async listBacktestRuns(limit = 20): Promise<Array<Omit<StoredBacktestRun, 'fills' | 'equityCurve'>>> {
    const res = await this.pool.query(
      `SELECT id, dataset_label, data_class, config, trading_config_version, trading_config_hash, metrics, notes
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
    }));
  }

  async listRiskEvents(limit = 50): Promise<RiskEventRecord[]> {
    const res = await this.pool.query(
      `SELECT id, occurred_at, kind, mint, detail, data FROM risk_events ORDER BY id DESC LIMIT $1`,
      [limit],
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
  // Phase 9/10: risk events and job runs are kept in-process so the alerts
  // and jobs surfaces work in ephemeral mode as well. Still NOT durable —
  // they vanish on restart, exactly like the rest of ephemeral state, and
  // the persistence status says so.
  private readonly riskEvents: RiskEventRecord[] = [];
  private readonly jobRuns = new Map<string, JobRunRecord>();
  private riskEventSeq = 0;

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
  }
  async recordCheckOutcome(): Promise<void> { /* ephemeral sink */ }
  async recordOpen(): Promise<{ applied: boolean }> {
    return { applied: true };
  }
  async recordExitFill(): Promise<{ applied: boolean }> {
    return { applied: true };
  }
  async recordObservation(): Promise<void> { /* ephemeral sink */ }
  async recordDiscovery(): Promise<void> { /* ephemeral sink */ }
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
  async saveConfigSnapshot(): Promise<void> { /* ephemeral sink */ }
  async saveDailyReport(): Promise<void> { /* ephemeral sink */ }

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

  async listRiskEvents(limit = 50): Promise<RiskEventRecord[]> {
    return this.riskEvents.slice(0, limit).map((e) => ({ ...e }));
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
