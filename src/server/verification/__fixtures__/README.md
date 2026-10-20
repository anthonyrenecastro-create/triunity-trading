# Recorded provider fixtures

Real responses recorded from the live Rugcheck and DexScreener APIs on
**2026-10-20** for unit tests. These are historical recorded observations —
they are **not** live data and must never be presented as current market data.

| File | Source | Subject |
|---|---|---|
| `rugcheck-pump-token.json` | `GET api.rugcheck.xyz/v1/tokens/{mint}/report` | Fresh pump.fun token `ADmo4PzQdTBgsfHad4ZMhy4Nzx7VxMhqkXiHP8kZpump` ("CYCLE"), verbatim |
| `rugcheck-wrapped-sol.json` | same | Wrapped SOL — thin edge-case report (`markets: null`, `supply: 0`), verbatim |
| `rugcheck-bonk-trimmed.json` | same | BONK, **trimmed**: `markets` reduced to the 5 largest by LP USD, `knownAccounts` reduced to holder-referenced entries, `creatorTokens` emptied. All fields the parser reads for the kept entries are verbatim |
| `rugcheck-invalid-mint.json` | same | HTTP 400 body for an invalid mint |
| `dexscreener-pump-token.json` | `GET api.dexscreener.com/tokens/v1/solana/{mint}` | Same pump.fun token, verbatim |
| `dexscreener-bonk.json` | same | BONK (single Orca pair), verbatim |
| `dexscreener-wrapped-sol.json` | same | Wrapped SOL pairs, verbatim |
| `dexscreener-no-pairs.json` | same | Unknown mint → HTTP 200 `[]`, verbatim |
