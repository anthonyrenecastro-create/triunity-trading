# Triunity Trading

A modular, AI-assisted **trading research and execution-support** platform for
Solana tokens. It screens candidate tokens through deterministic verification,
governed risk evaluation, and an AI judgment stage — in that order, with the
deterministic layer structurally senior to the AI layer — and it keeps a full
audit trail of every decision.

**This is not an autonomous trading bot.** The desk has three modes —
Research, Paper, and Live-assisted — and in *no* mode does it sign
transactions, custody funds, or place real orders. Live-assisted mode records
positions **only** from fills the operator confirms after executing them
themselves elsewhere. See "Safety model" below.

---

## Architecture

```
                ┌──────────────────────────────────────────────────────────┐
  token mint ──▶│  DISCOVERY                                               │
                │  Dexscreener pairs (live providers) or labeled presets   │
                └──────────────┬───────────────────────────────────────────┘
                               ▼
                ┌──────────────────────────────────────────────────────────┐
                │  VERIFICATION — 14 deterministic checks (Trade 01)       │
                │  hard rug · mint/freeze authority · LP lock · holder     │
                │  concentration · dev/insider share · liquidity floor ·   │
                │  pool age · slippage feasibility · two-sided flow ·      │
                │  social/discourse signal (check 14)                      │
                │  verdict: PASS / REJECTED / INELIGIBLE                   │
                │  (a check whose data is missing is UNKNOWN, never a      │
                │   pass; a mandatory UNKNOWN makes the token INELIGIBLE)  │
                └──────────────┬───────────────────────────────────────────┘
                      PASS   │        REJECTED / INELIGIBLE ──▶ final. The
                               ▼        AI stage is never invoked.
                ┌──────────────────────────────────────────────────────────┐
                │  EULER GOVERNOR — evidence sufficiency (share of         │
                │  mandatory checks passing with real evidence, freshness, │
                │  contradiction penalties) and evidence momentum.         │
                │  PARABOLIC BRIDGE — focus alignment of risk vs reward    │
                │  geometry. Both are deterministic functions of recorded  │
                │  evidence.                                               │
                └──────────────┬───────────────────────────────────────────┘
                               ▼
                ┌──────────────────────────────────────────────────────────┐
                │  INTELLIGENCE — Gemini / Grok / deterministic fixture    │
                │  judge. Advisory only. Provider error, timeout, or an    │
                │  unconfigured key makes the stage UNAVAILABLE and the    │
                │  candidate INELIGIBLE — never a synthetic substitute.    │
                └──────────────┬───────────────────────────────────────────┘
                               ▼
                ┌──────────────────────────────────────────────────────────┐
                │  FINAL RISK GATE (independent of AI output)              │
                │  sufficiency floor → governor confidence cap             │
                │  (confidence × sufficiency²) → min-confidence bar →      │
                │  slippage bound → deterministic BUY / SKIP               │
                └──────────────┬───────────────────────────────────────────┘
                               ▼
                ┌──────────────────────────────────────────────────────────┐
                │  EXECUTION SUPPORT by mode                               │
                │  research: nothing · paper: simulated fills ·          │
                │  live-assisted: operator-confirmed fills only            │
                └──────────────┬───────────────────────────────────────────┘
                               ▼
                ┌──────────────────────────────────────────────────────────┐
                │  POSTGRESQL AUDIT LEDGER — checks, pipeline runs,        │
                │  positions, fills (idempotent), trades, risk events,     │
                │  config snapshots, backtest runs, comparison groups,     │
                │  job runs, alerts. Every run carries the risk-config     │
                │  version + SHA-256 hash it was produced under.           │
                └──────────────────────────────────────────────────────────┘
```

Supporting systems: a **paper engine** (position watcher evaluating the
versioned exit policy), a **no-look-ahead backtester** (metrics derived from
fills only), the **Phase 11 strategy comparison** (A/B/C/D decision-layer
ablation, `src/server/compare/`), **background jobs** (scan, monitoring,
provider health, risk check, daily report) with alerts, and a **six-view
dashboard** (Overview, Discovery, Intelligence, Portfolio, Strategy Lab,
Audit & Reports).

### Repository map

| Path | Contents |
|---|---|
| `server.ts` | Express API (all `/api/trading/*` routes), auth + rate-limit wiring |
| `src/server/marketdata/` | Provider fetchers + parsers with provenance (dexscreener, rugcheck) |
| `src/server/verification/` | The 14 deterministic checks and verdict composition |
| `src/server/pipeline/` | Staged pipeline: Euler Governor, Parabolic Bridge, AI providers, final gate |
| `src/server/risk/` | Versioned risk configuration (v2.0.0), entry limits, exit policy |
| `src/server/paper/` | Paper-trading engine (entries, watcher, exits) |
| `src/server/backtest/` | Backtest runner, fill-derived metrics, fixture datasets |
| `src/server/compare/` | Phase 11 A/B/C/D comparison: variants, fixture judge, narrative, ledger dataset assembler |
| `src/server/db/` | PostgreSQL ledger: repository, migrations 001–004, persistence facade |
| `src/server/jobs/` | Scheduler, job implementations, alert engine |
| `src/server/security/` | Token auth (operator/analyst), mode enforcement, rate limiting, payload validation |
| `src/components/console/` | Dashboard views |
| `scripts/demo.mjs` | Reproducible paper demo (`npm run demo`) |
| `docs/DELIVERY_REPORT.md` | Per-phase status, test inventory, comparison results |

---

## Setup

Requirements: Node.js 20+, npm. PostgreSQL 14+ is optional but recommended
(without it the desk runs in explicitly-labeled **ephemeral** mode: in-memory
state, lost on restart, jobs disabled by default — the status API and
dashboard say so).

```bash
npm install
cp .env.example .env   # then fill in what you use
```

### Environment variables (see `.env.example` for the annotated list)

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string. Set → durable ledger; unset → ephemeral mode. |
| `TRIUNITY_MODE` | `research` (default-safe) \| `paper` \| `live-assisted`. |
| `TRIUNITY_OPERATOR_TOKEN` | Full-control token (trades, config, mode, stops, jobs). |
| `TRIUNITY_ANALYST_TOKEN` | Read + check/scan/backtest/compare token. |
| `GEMINI_API_KEY` | Enables the Gemini intelligence stage in live checks. |
| `XAI_API_KEY` | Enables the Grok intelligence stage (implemented, **not live-validated**). |
| `TRIUNITY_JOBS_ENABLED` | Override job scheduler (default: on with `DATABASE_URL`, off ephemeral). |
| `TRIUNITY_JOB_*_MS` | Per-job intervals (min 1000 ms). |
| `TRIUNITY_RATE_LIMIT_MAX`, `TRIUNITY_RATE_LIMIT_WINDOW_MS` | Per-instance API rate limit. |
| `PORT` | HTTP listen port (default 3000). |

**Auth note:** when *no* tokens are configured the API is open and the status
endpoint labels it `open (no tokens configured)`. Set at least the operator
token before exposing the server beyond localhost. Tokens are compared by
SHA-256 digest in constant time and never stored or logged in cleartext.

### Database migrations

```bash
npm run db:migrate        # applies src/server/db/migrations/*.sql in order
```

Migrations also run automatically (idempotently) when the server boots with
`DATABASE_URL` set. Current: `001_initial.sql`, `002_backtest_runs.sql`,
`003_jobs.sql`, `004_comparisons.sql` (adds `variant` +
`comparison_group_id` to `backtest_runs` and the `comparison_groups` table).

---

## Running the desk

```bash
npm run dev        # Vite client + API together (development)
npm run server     # API only
npm run build      # production build
```

### Modes

- **Research** — checks, scans, backtests, comparisons. The desk *cannot*
  open any position; trade attempts fail closed with an audit event.
- **Paper** (default) — simulated fills against the paper book; no real
  funds anywhere. Positions are watched by the exit policy (stop −35%,
  take-profit ladder, trailing stop, time stop, liquidity-deterioration
  exit) using the versioned risk config.
- **Live-assisted** — the desk recommends; the operator trades elsewhere
  (e.g. Jupiter) and records the verified fill via
  `POST /api/trading/positions/confirm-live` (price, quantity, and a
  transaction reference are required; replays are idempotent on the
  reference). The watcher evaluates exit *conditions* on live positions and
  raises events — it never trades them.

Mode changes are operator-only and audit-logged as `mode_transition` risk
events.

### Risk configuration

All thresholds live in one versioned config (`src/server/risk/config.ts`,
currently **v2.0.0**): ticket size ($25), max concurrent positions (4), max
entries/day (6), daily realized-loss halt (min of $50 and 5% of equity),
re-entry cooldown (24 h), verification floors (liquidity $30k, LP lock 90%,
top-10 ≤ 30%, dev ≤ 5%, pool age 30 min–72 h, max Rugcheck score 40),
minimum AI confidence (0.70), and the exit ladder. Operators can stage
validated edits at runtime from the Strategy Lab; every change is
snapshot-audited, and every check/backtest/comparison stamps the config
version + hash it ran under. Changes apply to new entries only — a held
position keeps the exit policy it was opened under.

---

## Backtesting & strategy comparison

Backtests replay a labeled dataset chronologically with **no look-ahead**:
at each observation the entry policy sees only snapshots recorded at or
before that time. Metrics are computed **from fills only**; Sharpe is
reported only when the equity series supports it, otherwise `null` with an
explanation. Datasets declare their data class — **synthetic** fixtures
(invented data that exercises the machinery) vs **historical** (assembled
from recorded observations) — and the class is stamped on every run and
shown in the UI. Nothing in a fixture result is evidence about live markets.

Fixture datasets ship in `src/server/backtest/__fixtures__/`:

- `sample-pump` — one passing token, price path only (no recorded evidence
  payloads; see the comparison note below).
- `rugs-and-rejects` — seven tokens that each fail deterministic
  verification (rugged, high risk score, unlocked LP, honeypot flow,
  open mint authority, missing evidence, thin pool).
- `mixed-lifecycle` — five passing tokens with recorded evidence and
  distinct lifecycles (runner, slow bleed, liquidity pull, thin grinder,
  evidence-impaired fade).

### Phase 11 comparison (A/B/C/D)

`POST /api/trading/compare` runs four strategy variants over the **same**
dataset with identical capital, fees, slippage, exit rules, and entry
guards — only the decision layer differs. All variants share the backtest
runner and paper engine; a variant is just a decision table (one decision
per recorded verification snapshot) fed to the runner as its entry policy.

| Variant | Decision layer |
|---|---|
| **A** | Deterministic screening only: recorded verdict decides. No AI stage exists. |
| **B** | Screening + fixture-judge confidence used as-is against the min-confidence bar. |
| **C** | Screening + Euler Governor / Parabolic Bridge: sufficiency floor, then confidence × governor influence factor (sufficiency²). |
| **D** | The full as-built pipeline (real final risk gate) with the fixture judge as its intelligence provider. |

The "intelligence" in B/C/D is a **deterministic fixture judge** derived
from the dataset's own recorded evidence — never a live model call — so
comparison runs are exactly reproducible. The judge is only ever consulted
*after* a PASS verdict: on REJECTED/INELIGIBLE snapshots every variant
SKIPs without invoking it, so a deterministic rejection cannot be
overridden at any layer. Each variant's run persists as a normal backtest
run stamped with its variant and a shared comparison-group id; the group
report (variant × metrics overall and per period, decision diffs, and a
narrative generated from the numbers) is stored and retrievable via
`GET /api/trading/comparisons/:groupId`. The Strategy Lab renders the same
report. The narrative states only what the numbers support — including
"no variant separation on this dataset" when that is the outcome — and
refuses profitability claims on small out-of-sample samples.

A third dataset source, `datasetName: "ledger-historical"`, assembles a
dataset from the desk's own recorded `market_observations` and
verification reports. It is gated: a mint needs ≥ 4 price observations
spanning ≥ 2 hours plus ≥ 1 recorded verification report, at least 2
mints must qualify, and synthetic rows are excluded. When the recorded
data does not suffice, the endpoint returns the reasons instead of a
dataset — nothing is fabricated to fill the gap. (At delivery time the
ledger held only test/smoke data, so this path is exercised by unit tests
over fabricated *test* rows and by the assembler's own gate — not by a
real historical comparison. See `docs/DELIVERY_REPORT.md`.)

---

## Safety model — what this system can never do

1. **It cannot sign, custody, or move funds.** There is no wallet, no
   keypair, no transaction construction anywhere in the codebase.
2. **It cannot execute an unattended real-money trade.** Live-assisted
   positions exist only after the operator confirms a fill they executed
   themselves, with a transaction reference.
3. **AI output cannot override a deterministic rejection.** The provider
   is invoked only after checks 1–13 PASS — structurally, in the
   pipeline's control flow — and the final risk gate re-applies
   deterministic limits (sufficiency floor, confidence cap, slippage
   bound) to whatever the AI returns.
4. **Missing data is never replaced with a favorable value.** A check
   whose provider failed is UNKNOWN/ERROR, which makes the token
   INELIGIBLE; an unavailable AI stage makes the candidate INELIGIBLE.
   There is no synthetic-score fallback anywhere in the live path.
5. **Research mode cannot open positions** — enforced in the engine, not
   the UI, and covered by tests.
6. **Safety thresholds are never weakened to make a demo pass.** The demo
   and fixtures run under the production config (v2.0.0).

---

## Known limitations

- **Check 14 (social/discourse evidence) has no production source.** No
  social provider is connected, so in live checks check 14 is always
  UNKNOWN and — being mandatory — every live token is INELIGIBLE today.
  The desk's live path is therefore, honestly, a screening/audit tool
  until a real social source is connected. (Preset fixtures carry recorded
  social evidence, which is how the pipeline's BUY path is exercised.)
- **Grok provider is implemented but not live-validated** (no `XAI_API_KEY`
  was available during the build). Gemini is the validated provider; the
  default model string is inherited configuration and should be reviewed
  before production use.
- **Rate limiting is per-instance** (in-memory). Multi-instance deployments
  need a shared limiter in front.
- **LP-lock verification uses the best single market's lock figure.**
  Concentrated-liquidity positions (NFT-based LP) are not separately
  attested; treat the lock check as strong evidence, not proof.
- **Backtest/comparison evidence is fixture-only at delivery.** All shipped
  datasets are labeled synthetic. The comparison demonstrates decision-layer
  behavior; it is not, and does not claim to be, evidence of profitability.
- **Variant C ≡ variant D on the shipped fixtures.** With the default
  config, the final gate's slippage bound cannot bind on a token that
  passed verification (position share is capped at 1% of pool liquidity,
  so estimated slippage ≤ 2% < the 5% bound), and D's other gate stages
  reduce to C's floor + cap. The comparison report says so rather than
  dressing up a tie. The gate still binds in live trading, where position
  sizing and pool depth vary.
- **Database tests skip cleanly** when no test PostgreSQL is reachable;
  CI should provide one (default local test DSN, database names prefixed
  `triunity_test`) to exercise the PostgreSQL suites.
- The repository's migration runner and test-database helper expect a
  reachable PostgreSQL for durable-mode verification; ephemeral mode is
  fully functional for research and paper work.

---

## Demo

```bash
npm run demo
```

Boots the desk ephemeral on port 3199 and runs: health/status → desk reset
→ preset pipeline check → discovery scan → fixture backtest → A/B/C/D
comparison → persistence round-trip, printing each step's result and a
final `DEMO PASS`. Expected comparison output (mixed-lifecycle fixture):
variant A enters all 5 tokens; B refuses the slow bleed; C and D also
refuse the evidence-impaired fade; out-of-sample closes are n=2/1/0/0 —
and the narrative states that no profitability claim is supported at that
sample size. See `docs/DELIVERY_REPORT.md` for the full delivery record.
