# Provider Field Map — Rugcheck & DexScreener (verified live)

Verified 2026-10-20 by calling the real, keyless APIs from this workspace for:
wrapped SOL (`So111...1112`), BONK (`DezXAZ...B263`), and a fresh pump.fun token
(`ADmo4P...pump`, "CYCLE"). Raw responses are stored as test fixtures in
`src/server/verification/__fixtures__/` (the BONK Rugcheck report is trimmed —
see the fixtures README). This document records **observed** semantics. Where the
Trade 01 article's examples diverge from observed behavior, the divergence is
called out — the code follows the observations, not the article.

## Rugcheck — `GET https://api.rugcheck.xyz/v1/tokens/{mint}/report`

No API key. Errors: an invalid mint returns **HTTP 400** `{"error":"invalid token mint"}`.

| Field | Observed semantics | Used by |
|---|---|---|
| `rugged` | boolean, top level | Check 1 |
| `score_normalised` | number 0–100, higher = riskier. The raw `score` is **unbounded** (BONK: raw 101, normalised 7) — always use `score_normalised` | Check 5 |
| `token.mintAuthority` / `token.freezeAuthority` | `string \| null`. Also duplicated at top level (`mintAuthority`, `freezeAuthority`). In every observed report the key is **present**, with explicit `null` when revoked. `null` = revoked (PASS); a string = authority still open (FAIL); key absent from both places = unreported (UNKNOWN) | Checks 2, 3 |
| `risks[]` | `{name, value, description, score, level}`; observed levels `danger`, `warn`. Only `danger` entries kill | Check 4 |
| `markets[]` | Can be `null` (wSOL) or enormous (BONK: 1,282 markets). LP data lives in `markets[i].lp`. The desk reads the **largest** market by `lp.baseUSD + lp.quoteUSD` | Check 6 |
| `markets[i].lp.lpLockedPct` | % of LP locked or burned **for that market** | Check 6 |
| `lpLockedPct` (top level) | **Absent in every observed report.** The Trade 01 fallback to this field is dead code in practice | — |
| `topHolders[]` | At most 20 entries: `{address, owner, amount, pct, insider}`. `pct` is a **percentage** (8.83 = 8.83%). Empty for thin/edge tokens (wSOL) | Checks 7, 9 |
| `knownAccounts[addr].type` | `AMM`, `LOCKER`, `CREATOR` observed. Holders whose owner/address is tagged `AMM` or `LOCKER` are pool vaults/lockers, **excluded** from the top-10 sum (Trade 01 is correct here) | Check 7 |
| `creatorBalance` | Raw base units — same units as `token.supply` (also raw), so `creatorBalance / supply × 100` is a valid percentage with **no decimal adjustment** | Check 8 |
| `token.supply` | Raw base units (BONK ≈ 8.8e18 at 5 decimals). `0` for wSOL | Check 8 |
| `topHolders[].insider` | boolean per holder | Check 9 |
| `graphInsidersDetected` | Count of wallets in detected insider **networks across the whole holder graph** (BONK: 48 — one network of 48 accounts). This is **much broader** than "insider in the top holders": per Trade 01 semantics (insider-flagged holders + graph hits, max 0) even BONK fails check 9. The desk keeps the strict semantics (a config choice, not loosened here), but the number must not be described as "insider holders" | Check 9 |
| `totalHolders` | number; `0` for wSOL (native-mint edge case: `markets: null`, `topHolders: []`, `supply: 0` — a thin report, most checks UNKNOWN) | context |
| `tokenMeta` | `{name, symbol, uri, mutable, updateAuthority}` — display metadata | context |

### LP-lock caveat (check 6)

`lpLockedPct` semantics depend on AMM type. For pump.fun AMM pools the field is
meaningful (the sampled fresh token: 100%). For Orca concentrated-liquidity
markets the `lpMint` is the system program and `lpLockedPct` reads 0 — BONK's
largest market scores 0% "locked" even though BONK is a blue-chip token. The
≥90% rule is a **launch-pool** rule; the desk applies it as configured and does
not special-case AMM types. Documented here so the behavior is understood, not
silently "fixed."

## DexScreener — `GET https://api.dexscreener.com/tokens/v1/solana/{mint}`

No API key. An unknown mint returns **HTTP 200 with `[]`** — a genuine
"no pool" finding, *not* a provider error.

| Field | Observed semantics | Used by |
|---|---|---|
| response body | A **bare JSON array** of pairs (not `{pairs: [...]}`; that shape belongs to older endpoints) | all pool checks |
| pair selection | Filter `baseToken.address == mint` (a mint can also appear as the quote token), then take max `liquidity.usd` | Checks 10–13 |
| `priceUsd` | **String** (e.g. `"0.000003073"`) — must be parsed | Checks 10, watcher |
| `liquidity.usd` | number; may be absent on illiquid pairs → liquidity UNKNOWN, not 0 | Checks 10, 11 |
| `pairCreatedAt` | ms epoch; present on observed pairs but not guaranteed → age UNKNOWN when absent | Check 12 |
| `txns.h1.{buys,sells}` | numbers; window objects `m5/h1/h6/h24` | Check 13 |
| `volume.h1` | number | context |
| `url`, `dexId`, `pairAddress` | provenance/display | context |

Discovery: `GET https://api.dexscreener.com/token-profiles/latest/v1` returns
profile objects with `chainId` and `tokenAddress` (used by the scanner).

## Divergences from Trade 01 / the old engine code

1. **Top-level `lpLockedPct` is absent** — only the largest market's
   `lp.lpLockedPct` carries the value.
2. **The old engine read `markets[0]` unsorted** for LP lock; market order is
   arbitrary (BONK has 1,282 markets). Trade 01 sorts by LP USD value; so do we.
3. **`graphInsidersDetected` ≠ insider holders** — it counts entire insider
   networks. Check 9 keeps Trade 01's strict sum but reports the components
   separately in its evidence.
4. **DexScreener tokens/v1 returns a bare array**, and `priceUsd` is a string.
5. **LP-lock ≥90% does not map onto concentrated-liquidity AMMs** (see caveat).
6. **The old engine fabricated defaults on provider failure** (risk score 25,
   LP lock 92.5%, a synthetic $52k pool…) so a dead API produced a *passing*
   token. Removed: provider failure now yields ERROR checks and the token is
   ineligible (fail-closed).
