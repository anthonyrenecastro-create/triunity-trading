# Risk Governor — Configuration Guide

The risk governor (`src/server/risk/`) owns every parameter that can lose or
protect money on the desk. Configuration lives in `config.ts` as a typed,
versioned `TradingConfig`:

- **`configVersion`** — semver of the config schema/defaults release
  (`2.0.0` in this build). It changes only when the schema or shipped
  defaults change in a code release.
- **`configHash`** — 16-hex-char SHA-256 content hash of the full effective
  configuration (canonical JSON, sorted keys). Any runtime edit through
  `POST /api/trading/config` produces a new hash.

Every pipeline recommendation and decision record carries both values, so any
historical decision can be attributed to the exact parameter set that
produced it. Thresholds are the Trade 01 **experimental defaults** — editable,
not proven optimal. Do not change them silently; a change is a decision and
the hash will show it.

## Parameters

Desk parameters (Trade 01): `ticketUsd` 25 · `maxOpen` 4 ·
`maxEntriesPerDay` 6 · `dailyLossHaltUsd` 50 · `cooldownHours` 24 ·
`minConfidence` 0.70 · `paper` true.

Verification thresholds (`facts`): max Rugcheck score 40 · LP lock ≥ 90% ·
top-10 holders ≤ 30% · dev wallet ≤ 5% · insiders ≤ 0 · liquidity ≥ $30,000 ·
ticket share ≤ 1% of pool · pool age 30 min – 72 h.

Exits (`exit`): stop −35% · ladder +100% → sell 50% of original, +200% → sell
25% of original · trailing stop 30% from peak (armed after the first ladder
take) · time stop 6 h without reaching +20% · liquidity exit at −40% from
entry liquidity. Ladder fractions are of the **original** quantity, always.

Governor parameters (`risk`):

| Parameter | Default | Meaning |
|---|---|---|
| `startingEquityUsd` | 1000 | Paper equity baseline; equity = baseline + all-time realized P&L |
| `dailyLossMaxPctEquity` | 5 | Equity-relative daily-loss bound (% of equity) |
| `maxExposurePctEquity` | 50 | Max total open exposure as % of equity |
| `consecutiveLossHalt` | 3 | Losing full closes in a row that halt new entries |
| `stalePriceMaxAgeMs` | 120000 | Max age of a held position's last verified price before entries halt |
| `feePct` | 0.25 | Simulated commission per fill (% of notional) |
| `slippagePct` | 1 | Simulated adverse slippage per fill (% of price) |
| `maxSlippagePct` | 5 | Entry fills with higher estimated total slippage are rejected |

## The daily-loss threshold, reassessed

Trade 01 sets a fixed $50 daily realized-loss halt. A fixed dollar cap has a
flaw the brief asks us to correct: it is not sized to the account. On a $200
account, $50 is a 25% daily drawdown — far too loose. On a $10,000 account it
is 0.5% — so tight it would halt the desk on noise. And critically, a fixed
cap never tightens as the account shrinks: after losing half the account, the
same $50 is twice the relative risk it was at the start.

The governor therefore enforces the daily-loss halt as:

```
effectiveLimit = min(dailyLossHaltUsd, dailyLossMaxPctEquity% × equity)
```

The fixed $50 stays as the **default absolute cap** — for the small paper
account this desk starts with ($1,000 equity), 5% of equity is exactly $50,
so out of the box the behavior is identical to Trade 01. From there the
bound adapts in the safe direction only: as equity falls, the equity-relative
term binds and the allowed daily loss shrinks proportionally (at $400 equity
the desk halts at $20/day, not $50); as equity grows, the fixed cap keeps the
halt at $50 rather than letting it drift upward unreviewed. Raising risk
beyond that requires a deliberate config edit — which changes the config
hash and is attributable in every subsequent decision record.

## Fill accounting and its limits

Every simulated fill (entry and exit) is accounted in one place
(`exits.ts`): exits execute at the observed price moved adversely by
`slippagePct`, proceeds are reduced by `feePct`, and realized P&L is net
proceeds minus the released share of cost basis. Entry fee + slippage are
folded into cost basis at open, so break-even reflects them. Partial exits
release cost basis pro-rata; realized and unrealized P&L are computed from
disjoint quantities and never mixed.

These are **estimates, not guaranteed fills**. The slippage model is a flat
percentage; a real illiquid-token exit can be far worse or impossible at any
price. A stop that "fired" in paper means the rule triggered at an observed
price — it does not prove a real order would have filled there. Entry fills
whose estimated total slippage (configured slippage + pool-impact estimate)
exceeds `maxSlippagePct` are rejected at the pipeline's risk gate; exits are
never rejected (blocking an exit would be the worst outcome) — they execute
at the slipped price with `slippageExceeded` flagged on the fill.
