# Background jobs & alerts (Phase 9)

## Scheduler (`scheduler.ts`, `index.ts`)

An in-process scheduler runs the desk's recurring work. Every execution is
a row in `job_runs` (migration `003_jobs.sql`): job name, trigger,
scheduled slot, started/finished, status, attempts, detail, error.

### Jobs

| Job | Default interval | What it does |
| --- | --- | --- |
| `discovery-scan` | 30 min (`TRIUNITY_JOB_SCAN_MS`) | Runs the lead scanner; screening alerts on rejection spikes / evidence gaps |
| `position-monitoring` | 10 min (`TRIUNITY_JOB_MONITOR_MS`) | Runs a watcher cycle; liquidity / staleness / exit-condition alerts |
| `daily-report` | tick 60 min (`TRIUNITY_JOB_REPORT_TICK_MS`), claimed **once per UTC day** | Generates + persists the evening report |
| `provider-health` | 15 min (`TRIUNITY_JOB_HEALTH_MS`) | Probes DexScreener + Rugcheck with a wrapped-SOL quote/report; both down = failed run + critical alert, one down = degraded success + warning alert |
| `risk-check` | 10 min (`TRIUNITY_JOB_RISK_MS`) | Edge-triggered risk-limit breach alerts (emergency stop, daily-loss halt, loss streak, exposure cap, stale book) |

Intervals are env-configurable (minimum 1 s). The scheduler ticks every
30 s and runs whatever slots are due.

### Mutual exclusion & idempotency

Before a job body runs, the scheduler **claims** its run row with an
idempotency key naming the scheduled slot (`<job>:<slot start ms>`; the
daily report uses `<job>:<yyyy-mm-dd>`; manual triggers use
`<job>:manual:<uuid>`). `job_runs.idempotency_key` is UNIQUE and the claim
is `INSERT … ON CONFLICT DO NOTHING`, so exactly one claimant executes a
slot — overlapping ticks, double triggers, and restarts mid-slot cannot
double-execute. An in-process running-set is a fast local guard on top.
In ephemeral mode the same claim logic runs against the in-memory
repository (single process, so the guarantee holds within the process).

### Retries & failure recording

A failing job body retries inside the same run row with exponential
backoff (1 s × 2^(attempt−1), capped at 30 s; 3 attempts by default). The
final outcome is written to the row; failures also land in
`operational_errors` and fire a `job_failure` alert.

### Enablement

`TRIUNITY_JOBS_ENABLED` overrides everything. Default: **ON when
`DATABASE_URL` is set, OFF in ephemeral mode**. Durable scheduling needs
the ledger: without it, restarts wipe `job_runs`, slot claims can't be
honored across restarts, and run history silently vanishes — scheduling
that pretends to be durable but isn't. An explicit `=true` forces jobs on
in ephemeral mode (runs recorded in-process only); the status surface
(`GET /api/trading/status` → `jobs`, or `GET /api/trading/jobs`)
always reports `enabled` + the reason.

### Job control (operator scope)

- `GET /api/trading/jobs` — enablement + per-job runtime status
- `GET /api/trading/jobs/runs?job=<name>&limit=<n>` — run history
- `POST /api/trading/jobs/:name/run` — trigger once (409 if paused/running)
- `POST /api/trading/jobs/:name/pause` / `…/resume`

### Provider citizenship

DexScreener and Rugcheck are keyless public APIs: jobs run at conservative
intervals, reuse the engine's fetch paths, and back off on failure instead
of hammering. Probe and scan failures are recorded, never retried in a
tight loop.

## Alerts (`alerts.ts`)

There are deliberately **no external notification channels** this wave (no
webhooks carrying secrets). An alert is a persisted `risk_events` row
(kind `alert:<kind>`) plus an entry in the live ring served by
`GET /api/trading/alerts` and merged into status/report responses. Emission
dedupes per (kind, mint) inside a 30-minute cooldown so a persistent
condition alerts once, not on every tick.

| Kind | Severity | Trigger |
| --- | --- | --- |
| `screening_failure_spike` | warning | ≥3 deterministic REJECTED verdicts in one scan |
| `market_data_unavailable` | warning / critical | ≥3 INELIGIBLE (evidence-missing) results in one scan; a stale-priced open position; one provider down (warning) or both down (critical) in the health probe |
| `liquidity_deterioration` | warning / critical | Open position liquidity down ≥ half the pull threshold (warning) or ≥ the threshold (critical) from entry |
| `risk_limit_breach` | critical | Newly-active breach: emergency stop engaged, daily-loss halt, consecutive-loss halt, exposure at cap, stale positions in book (edge-triggered) |
| `exit_condition` | info / warning | Exit rule executed a paper fill or closed a position; or an exit condition detected on a live-assisted position (warning — awaits a user-confirmed exit fill) |
| `job_failure` | critical | A job run failed after all retries |

Detectors are pure functions over snapshots (`detectLiquidityAlerts`,
`detectStaleAlerts`, `detectExitConditionAlerts`, `detectRiskBreachAlerts`,
`detectScreeningAlerts`) so they are unit-tested without the scheduler.
