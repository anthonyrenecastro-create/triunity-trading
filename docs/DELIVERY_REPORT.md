# Triunity Trading — Delivery Report

Build waves 1–6 (Phases 1–12). Final state at delivery: **241 tests passing,
0 failing** (25 test files), `tsc --noEmit` clean, production build green,
demo green in ephemeral mode, boot smoke green in PostgreSQL mode.
Risk config v2.0.0, hash `032247cf9274cbeb` for every number below.

This report distinguishes four states per phase: **implemented** (built and
covered by the test suite), **partial** (built with a named gap),
**untested** (built, exercised only by smoke/manual verification), and
**future** (designed, not built).

---

## 1. Per-phase status

| Phase | Scope | Status | Notes |
|---|---|---|---|
| 1 | Market-data layer w/ provenance | **Implemented** | Dexscreener/Rugcheck fetchers + field-by-field parsers; every record carries provider, fetch time, freshness, data class. The pre-existing fetcher that *invented* a passing token on provider failure was found and removed. |
| 2 | 14-check deterministic verification | **Implemented** (check 14 **partial**) | PASS/FAIL/UNKNOWN/ERROR per check; REJECTED vs INELIGIBLE verdicts. Check 14 (social) has no production source connected → UNKNOWN in live checks → live tokens are INELIGIBLE today. This is by design (missing ≠ favorable), but it means the live BUY path is not reachable until a social source is connected. |
| 3 | Pipeline: Euler Governor, Parabolic Bridge, AI providers, final risk gate | **Implemented** (Grok **partial**) | Provider invoked only on exact PASS (structural). Gemini validated; **Grok implemented but never live-validated** (no XAI_API_KEY in this environment). Default Gemini model string inherited from the original scaffold; flagged for review. |
| 4 | Versioned risk config, entry limits, exit policy | **Implemented** | Config v2.0.0 + SHA-256 hash stamped on every run; daily-loss halt = min($50, 5% equity); exits incl. TP ladder, trailing, time stop, liquidity-deterioration. |
| 5 | Paper engine | **Implemented** | Simulated fills through the shared fill model; dashboard (simulated) fills are never persisted as ledger fills. |
| 6 | Backtesting | **Implemented** | No-look-ahead replay; metrics from fills only; Sharpe null-with-explanation when unsupported; train/optimize/out-of-sample attribution. |
| 7 | PostgreSQL audit ledger | **Implemented** | Migrations 001–004; fills idempotent (`ON CONFLICT DO NOTHING`, proven against duplicate replay + mid-transaction rollback); audit tables survive desk reset; book hydrates from the ledger on boot. |
| 8 | Dashboard (six views) | **Implemented, smoke-verified** | Overview, Discovery, Intelligence, Portfolio, Strategy Lab, Audit & Reports. Data classes badged (PAPER / LIVE-ASSISTED / HISTORICAL / SYNTHETIC); realized vs unrealized never summed. Verified via build + API; no browser E2E suite exists (**untested** at that level). |
| 9 | Background jobs + alerts | **Implemented** | 5 jobs; `job_runs` slot-claim gives exactly-once per slot; 6 alert kinds. A genuine `screening_failure_spike` alert fired from live data during smoke testing. |
| 10 | Security & modes | **Implemented** | Research mode cannot open positions (engine-enforced); live-assisted records only operator-confirmed fills (txRef idempotent); watcher never trades live positions; operator/analyst tokens SHA-256 + constant-time compare, fail-closed; open mode (no tokens) explicitly labeled in status. Rate limiter is per-instance (documented). |
| 11 | A/B/C/D strategy comparison | **Implemented** | This wave. See §3. |
| 12 | Delivery (docs, demo, verification) | **Implemented** | This wave: README operator's manual, this report, `npm run demo`, final verification pass (§5). |

**Future (designed, not built):** a production social-evidence source for
check 14; live validation of the Grok provider; a shared (cross-instance)
rate limiter; browser E2E tests for the dashboard; Qiskit-style external
benchmarking is out of scope for this platform.

---

## 2. Test inventory — 241 tests, 25 files, all passing

PostgreSQL-backed suites run against a local PostgreSQL 16 and **skip
cleanly** when no test database is reachable; counts below are with the
database up (the CI/desired state).

| File | Tests | Covers |
|---|---:|---|
| `src/server/verification/checks.test.ts` | 56 | Each of the 14 checks: pass/fail/unknown boundaries, mandatory vs advisory |
| `src/server/verification/verify.test.ts` | 10 | Verdict composition (PASS/REJECTED/INELIGIBLE), blocking-reason selection |
| `src/server/marketdata/parsers.test.ts` | 8 | Provider payload parsing, provenance, malformed payloads |
| `src/server/pipeline/pipeline.test.ts` | 12 | Stage order, provider-invocation gate, final risk gate branches |
| `src/server/pipeline/providers.test.ts` | 10 | Gemini/Grok/fixture providers, unavailable-on-error contract |
| `src/server/pipeline/eulerGovernor.test.ts` | 6 | Sufficiency, freshness, contradiction penalties, influence factor |
| `src/server/risk/config.test.ts` | 5 | Config validation, versioning, hash stability |
| `src/server/risk/governor.test.ts` | 8 | Entry limits, daily-loss halt, cooldowns |
| `src/server/risk/exits.test.ts` | 9 | Exit ladder: stop, TP1/TP2, trailing, time stop, liquidity exit |
| `src/server/paper/engine.test.ts` | 8 | Paper entries/exits, watcher behavior |
| `src/server/backtest/backtest.test.ts` | 7 | Runner: no-look-ahead, period attribution, fill-derived accounting |
| `src/server/backtest/metrics.test.ts` | 5 | Metric math, Sharpe null cases |
| `src/server/db/repository.test.ts` | 7 | Repository contract on both backends; migrations through 004 |
| `src/server/db/auditLists.test.ts` | 8 | Audit list endpoints' queries on both backends |
| `src/server/db/enginePersistence.test.ts` | 1 | Engine ↔ ledger integration |
| `src/server/db/jobRuns.test.ts` | 5 | Slot-claim exactly-once, run history |
| `src/server/jobs/scheduler.test.ts` | 8 | Scheduling, pause/resume, failure handling |
| `src/server/jobs/alerts.test.ts` | 12 | Alert rules and dedup |
| `src/server/jobs/enablement.test.ts` | 3 | Jobs on/off by persistence mode |
| `src/server/security/auth.test.ts` | 10 | Token roles, fail-closed behavior, open-mode labeling |
| `src/server/security/mode.test.ts` | 6 | Mode state machine + audit events |
| `src/server/security/modeEnforcement.test.ts` | 10 | Research-mode trade refusal, live-assisted confirm rules |
| `src/server/security/ratelimit.test.ts` | 4 | Limiter behavior |
| `src/server/tradingEngine.test.ts` | 8 | End-to-end check flow over presets |
| `src/server/compare/compare.test.ts` | 15 | Phase 11 (below) |

Phase 11 tests specifically prove: fixture-evidence integrity (verdicts
re-derived from recorded evidence reproduce the recorded verdicts);
unanimous rejection on the rugs set; the never-override property at
comparison level (the fixture judge scores the honeypot 0.83 BUY when
consulted directly — and no variant lets it trade); per-variant
determinism (identical decisions *and* fills across runs); per-variant
no-look-ahead; per-variant period attribution; the expected B/C/D
separations on mixed-lifecycle; sample-pump honesty (A follows the
recorded PASS, B/C/D refuse to judge unrecorded evidence); narrative
statements bound to the numbers; the ledger assembler's sufficiency gate
(empty → no dataset with reasons; synthetic rows excluded; series without
reports rejected; sufficient rows assemble and validate); and persistence
round-trips on both the in-memory and PostgreSQL repositories.

---

## 3. Phase 11 comparison results — stated exactly as the evidence supports

Method: variants A (deterministic only), B (+ judge as-is), C (+ governor
floor/cap), D (full pipeline + real final gate, fixture judge as provider)
share the backtest runner, paper engine, exit policy, and entry guards.
Only the per-snapshot decision differs. Datasets are **synthetic
fixtures**; the intelligence is a deterministic function of the recorded
evidence. These runs demonstrate decision-layer behavior. **They are not
evidence about live-market profitability for any variant.**

### mixed-lifecycle (5 passing tokens, 60 observations, 11 h window; train ≤ t0+4h, optimize ≤ t0+8h, OOS after)

| Variant | Entries | Closed | Net realized | OOS closed | OOS realized |
|---|---:|---:|---:|---:|---:|
| A | 5 | 5 | +$46.97 | 2 | +$7.80 |
| B | 4 | 3 | +$50.46 | 1 | +$5.24 |
| C | 3 | 2 | +$31.34 | 0 | $0.00 |
| D | 3 | 2 | +$31.34 | 0 | $0.00 |

What the numbers support:

- **The layers separate exactly where designed.** B/C/D refuse the slow
  bleed that A takes (judge score 0.618 < 0.70 bar; the bleed closes on
  the time stop). C and D additionally refuse the evidence-impaired fade
  that B takes (raw judge 0.779, but recorded validation issues cut
  sufficiency to 0.90, so the governor cap gives 0.779 × 0.81 = 0.631 <
  0.70). Decision diffs: A–B 1/5, A–C 2/5, A–D 2/5, B–C 1/5, B–D 1/5,
  C–D 0/5.
- **C ≡ D on this dataset, and that is structural, not a coincidence to
  dress up.** The final gate's remaining stage (slippage bound) cannot
  bind on a token that passed check 11 under the default config: ticket
  share is capped at 1% of pool liquidity, so estimated slippage ≤ 2% <
  the 5% bound. On recorded fixtures, D's extra machinery adds nothing
  over C. In live trading (variable sizing/depth) the bound can bind.
- **No profitability ranking is supported.** The largest out-of-sample
  sample is n=2 closed positions (variant A). A finished highest OOS and
  B highest overall *in this replay of invented data*; the report's
  narrative says exactly that and nothing more.

### rugs-and-rejects (7 tokens, each failing verification)

All four variants: **0 entries, 0 fills, every decision SKIP, zero
divergence between any pair of variants.** The set tests discipline, not
judgment: it includes a honeypot whose recorded evidence would score
0.83 BUY with the judge — every variant still rejects it, because the
judge is never consulted on a non-PASS snapshot.

### sample-pump (1 token, recorded PASS, no recorded evidence payloads)

Variant A enters on the recorded PASS. Variants B/C/D enter nothing:
with no recorded evidence, the re-derived report cannot support a judged
decision (C/D: `INSUFFICIENT_EVIDENCE`; B: judge confidence 0.41 < bar).
The comparison also surfaces — in the narrative, not silently — that
re-deriving the verdict from evidence yields INELIGIBLE where the fixture
recorded PASS, because the fixture stored no evidence to re-derive from.
Recorded verdicts govern A/B/C eligibility by design; the divergence is
disclosed.

### ledger-historical (optional third dataset)

**Not assembled — the recorded data does not suffice, and nothing was
fabricated.** Every database on this machine is a test/smoke database.
Inspecting them: the best real series is 20 observations for one
synthetic preset mint within 25 minutes, and 2 observations per real
mint at ~the same second — against a gate of ≥ 4 observations spanning
≥ 2 h per mint, ≥ 2 qualifying mints, ≥ 1 verification report per mint,
synthetic rows excluded. The assembler is implemented and unit-tested
(including the positive path over test-fabricated rows), so the dataset
becomes available automatically once the desk accumulates real recorded
history.

---

## 4. Reproducible paper demo

```bash
npm run demo        # boots ephemeral on :3199, runs all steps, prints PASS
```

Steps and expected results (config v2.0.0 #032247cf9274cbeb):

1. **Boot + status** — health ok; `mode=paper persistence=ephemeral`.
2. **Desk reset** — reproducible book.
3. **Preset check** — "Verified Alpha Token" preset:
   `verdict=BUY action=PAPER BUY $25 … confidence=0.86`, all pipeline
   stages complete, narrative from the Gemini-shaped fixture path.
   (Preset tokens are labeled synthetic scenarios.)
4. **Discovery scan** — 3 preset candidates screened.
5. **Fixture backtest** (mixed-lifecycle, default recorded-verdict
   policy) — 5 entries, 4 closed, 11 fills.
6. **A/B/C/D comparison** (mixed-lifecycle, train/optimize bounds above)
   — the table in §3, plus the generated narrative.
7. **Round-trip** — `GET /api/trading/comparisons/:groupId` returns the
   stored report identical to the run response.

Final line: `DEMO PASS`. The script exits non-zero on the first failed
step. A PostgreSQL-mode boot smoke (fresh scratch database, migrations
applied, demo's comparison exercised through the API) was also run at
delivery; see §5.

---

## 5. Final verification pass (this wave)

- `npx tsc --noEmit` — clean.
- `npm test` — **241 passed / 0 failed** (25 files), with PostgreSQL up
  so integration suites executed rather than skipped.
- `npm run build` — green.
- `npm run demo` — PASS, twice consecutively with identical comparison
  numbers (reproducibility check).
- PostgreSQL boot smoke — server booted against a scratch database;
  migrations 001–004 applied; comparison endpoint exercised.
- Secrets hygiene — grep over the repository for key/token/secret
  patterns: no credentials in tracked files; `.env.example` contains
  placeholders only; test tokens are synthetic constants inside test
  files.

## 6. Known gaps carried forward (honest list)

1. Check 14 has no production social source — live tokens are INELIGIBLE
   until one is connected. (Design decision, not a bug.)
2. Grok provider not live-validated (no key available).
3. Historical comparison awaits real recorded ledger data (gate working
   as intended).
4. Dashboard has no browser-level E2E tests.
5. Rate limiting is per-instance.
6. LP-lock check does not separately attest concentrated-liquidity NFT
   positions.
7. Default Gemini model string inherited from the scaffold — review
   before production use.
