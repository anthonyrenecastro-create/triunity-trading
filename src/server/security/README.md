# Security, auth & desk modes (Phase 10)

## Desk modes (`mode.ts`)

The desk's execution posture is a server-side setting — never a client
claim, never implied by an alert. Set by `TRIUNITY_MODE` (default `paper`),
changeable at runtime by an operator (`POST /api/trading/mode`), surfaced in
`GET /api/trading/status` (`mode`) and on every check result (`mode` +
`execution`). Every transition is audit-logged as a `mode_transition`
risk event.

| Mode | Pipeline BUY verdict | Positions |
| --- | --- | --- |
| `research` | Recommendation recorded (`execution: 'research-only'`) | None — no orders of any kind |
| `paper` | Simulated order opened (`execution: 'paper-order'`) | Paper fills, labeled `entry` in the ledger |
| `live-assisted` | Recommendation only (`execution: 'live-assisted-pending'`) | Only from user-confirmed verified fills |

Enforcement lives in the engine (`tradingEngine.ts`), not in route handlers:
`runTokenCheck` branches on the mode; research cannot open a position even
if called directly, and live-assisted never opens one from a check.

### Live-assisted confirmed fills

The desk **never signs, custodies, transfers, or assumes a trade happened**.
A real position enters the book only via
`POST /api/trading/positions/confirm-live` (operator scope) with the user's
independently verified fill:

```json
{ "side": "buy", "mint": "…", "priceUsd": 0.0123, "qty": 100000,
  "txRef": "<external transaction reference>", "feeUsd": 1.25 }
```

- Stored with `origin: 'live-assisted'` on the position and order kind
  `live_entry` in the ledger — permanently distinguishable from paper fills.
- Idempotency is anchored on `txRef`: order/fill keys derive from it and the
  engine recognizes a re-submitted reference (in memory and after a restart)
  — the same fill can never be recorded twice.
- The entry price/quantity come **only** from the confirmed fill. A
  best-effort DexScreener quote supplies the liquidity baseline for display;
  its failure never blocks or alters the recorded fill.
- Exits work the same way (`side: "sell"`, `qty` optional = full remaining),
  booked as manual fills with reason `live_exit` and realized P&L computed
  from pro-rata cost-basis release using the **user's actual fee**, not the
  paper fee model.
- Rule exits never execute on live-assisted positions: the watcher evaluates
  the rules on a scratch clone and raises `exit_condition` risk events /
  alerts instead. Manual and simulated position actions are refused for
  live positions for the same reason (a simulated fill on a real asset
  would be fabricated data).

The legacy `paper: boolean` in the desk config predates modes: it is still
honored *inside* paper mode (false → the old "APPROVAL NEEDED" text), but
the mode is the authoritative execution gate.

## Authentication (`auth.ts`)

Two bearer-token scopes from the environment, suitable for a
single-operator desk:

| Env var | Scope | Can |
| --- | --- | --- |
| `TRIUNITY_OPERATOR_TOKEN` | operator | everything: config, position actions, watch, emergency stop, mode changes, job control, resets, feed updates, confirm-live |
| `TRIUNITY_ANALYST_TOKEN` | analyst | run checks/scans/backtests, chat + memory search, read status/config/report/presets/backtests/alerts |

Route protection (guards are inert when **no** token is configured):

| Route group | Guard |
| --- | --- |
| `GET /api/feeds`, `GET /api/health` | always open |
| reads: status, config, report, presets, backtests, alerts, memory | any valid token |
| analysis: check, scan, backtest run, chat, chatsorter search | analyst or operator |
| mutations: config POST, positions/action, positions/confirm-live, watch, reset, emergency-stop, mode, jobs/*, feeds/update | operator only |

Fail-closed semantics:

- No token configured → open local-development mode; `status.auth` reports
  `openMode: true` with an explicit warning note. Nothing pretends to be
  secured.
- Any token configured → missing/invalid token = **401** (with
  `WWW-Authenticate: Bearer`); valid token, wrong scope = **403**.
- Tokens are compared as SHA-256 digests via `timingSafeEqual` — the raw
  token is never stored, logged, or sent to a client. API keys (Gemini,
  provider keys) remain server-side only; nothing in this layer changes
  that.
- Every 401/403 is audit-logged as an `auth_failure` risk event (method,
  path, IP, reason, required scope) via the engine's recorder.

## Rate limiting (`ratelimit.ts`)

Sliding-window limiter over all `/api` traffic, keyed by client IP + a
short SHA-256 fingerprint of the presented token (anonymous traffic is
budgeted separately). Defaults: 600 requests / 60 s, tunable via
`TRIUNITY_RATE_LIMIT_MAX` / `TRIUNITY_RATE_LIMIT_WINDOW_MS`; over-limit
requests get **429** with `Retry-After`.

**The limiter is per-instance**: state lives in process memory. That is the
honest scope for a single-process desk; a multi-instance deployment must
move the counters to a shared store.

## Validation (`validate.ts`)

Mutating payloads are validated before the engine sees them (400
`{ error }`, the API's existing style): mode bodies must name a real mode;
confirm-live bodies must carry an explicit verified fill — positive price,
positive quantity (required on buys), and a non-empty transaction
reference. Malformed input is rejected, never coerced.
