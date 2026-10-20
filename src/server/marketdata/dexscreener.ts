// DexScreener provider module.
// Endpoint: GET https://api.dexscreener.com/tokens/v1/solana/{mint} (keyless).
// Observed semantics (2026-10-20, docs/provider-field-map.md): the response is a
// bare JSON array of pairs; priceUsd is a string; an unknown mint returns 200 []
// (a genuine "no pool" finding, not an error). Every parsed field is nullable.

import { ProviderRecord, errorRecord } from './types';

export interface DexPoolData {
  pairAddress: string | null;
  dexId: string | null;
  symbol: string | null;
  priceUsd: number | null;
  liquidityUsd: number | null;
  pairCreatedAt: number | null;
  /** Pool age in whole minutes at parse time; null when pairCreatedAt absent. */
  ageMin: number | null;
  buys1h: number | null;
  sells1h: number | null;
  volumeH1: number | null;
  priceChangeH24: number | null;
  volumeH24: number | null;
  url: string | null;
}

export interface DexscreenerTokenData {
  /** Pairs where the mint is the base token. */
  pairCount: number;
  /** Largest pair by liquidity USD, or null when pairCount === 0. */
  pool: DexPoolData | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function parsePrice(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function parseDexPair(p: any, now = Date.now()): DexPoolData {
  const created = num(p?.pairCreatedAt);
  return {
    pairAddress: typeof p?.pairAddress === 'string' ? p.pairAddress : null,
    dexId: typeof p?.dexId === 'string' ? p.dexId : null,
    symbol: typeof p?.baseToken?.symbol === 'string' ? p.baseToken.symbol : null,
    priceUsd: parsePrice(p?.priceUsd),
    liquidityUsd: num(p?.liquidity?.usd),
    pairCreatedAt: created,
    ageMin: created !== null ? Math.max(0, Math.round((now - created) / 60000)) : null,
    buys1h: num(p?.txns?.h1?.buys),
    sells1h: num(p?.txns?.h1?.sells),
    volumeH1: num(p?.volume?.h1),
    priceChangeH24: num(p?.priceChange?.h24),
    volumeH24: num(p?.volume?.h24),
    url: typeof p?.url === 'string' ? p.url : null,
  };
}

/** Parse a raw tokens/v1 response for one mint. Pure. */
export function parseDexscreenerPairs(mint: string, raw: any, now = Date.now()): { data: DexscreenerTokenData; issues: string[] } {
  const issues: string[] = [];
  const pairs: any[] = Array.isArray(raw) ? raw : Array.isArray(raw?.pairs) ? raw.pairs : [];
  if (!Array.isArray(raw) && !Array.isArray(raw?.pairs)) issues.push('response was not a pair array');
  const base = pairs.filter(
    (p: any) => String(p?.baseToken?.address || '').toLowerCase() === mint.toLowerCase(),
  );
  if (pairs.length > 0 && base.length === 0) issues.push('mint appears only as quote token or not at all');
  const parsed = base.map((p) => parseDexPair(p, now));
  parsed.sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1));
  return { data: { pairCount: parsed.length, pool: parsed[0] ?? null }, issues };
}

export async function fetchDexscreenerToken(mint: string, timeoutMs = 8000): Promise<ProviderRecord<DexscreenerTokenData>> {
  const url = `https://api.dexscreener.com/tokens/v1/solana/${mint}`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'triunity-trading-desk' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 200);
      return errorRecord('dexscreener', mint, `GET ${url}`, `dexscreener HTTP ${res.status}${body ? `: ${body}` : ''}`);
    }
    const raw: any = await res.json();
    const { data, issues } = parseDexscreenerPairs(mint, raw);
    return {
      provider: 'dexscreener',
      dataClass: 'live',
      subject: mint,
      fetchedAt: Date.now(),
      freshness: 'fresh',
      validation: { ok: issues.length === 0, issues },
      provenance: `GET ${url}`,
      data,
    };
  } catch (err: any) {
    return errorRecord('dexscreener', mint, `GET ${url}`, `dexscreener request failed: ${err?.message || String(err)}`);
  }
}

/** Live quote for one mint (watcher / feeds). Returns nulls when unavailable. */
export async function fetchDexscreenerQuote(
  mint: string,
  timeoutMs = 8000,
): Promise<{ priceUsd: number | null; liquidityUsd: number | null; record: ProviderRecord<DexscreenerTokenData> }> {
  const record = await fetchDexscreenerToken(mint, timeoutMs);
  return {
    priceUsd: record.data?.pool?.priceUsd ?? null,
    liquidityUsd: record.data?.pool?.liquidityUsd ?? null,
    record,
  };
}

/** Batch quotes for several mints (DexScreener accepts comma-separated mints). */
export async function fetchDexscreenerQuotes(
  mints: string[],
  timeoutMs = 8000,
): Promise<Map<string, ProviderRecord<DexscreenerTokenData>>> {
  const out = new Map<string, ProviderRecord<DexscreenerTokenData>>();
  if (mints.length === 0) return out;
  const url = `https://api.dexscreener.com/tokens/v1/solana/${mints.join(',')}`;
  let raw: any = null;
  let failure: string | null = null;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'triunity-trading-desk' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) failure = `dexscreener HTTP ${res.status}`;
    else raw = await res.json();
  } catch (err: any) {
    failure = `dexscreener request failed: ${err?.message || String(err)}`;
  }
  for (const mint of mints) {
    if (failure) {
      out.set(mint, errorRecord('dexscreener', mint, `GET ${url}`, failure));
    } else {
      const { data, issues } = parseDexscreenerPairs(mint, raw);
      out.set(mint, {
        provider: 'dexscreener',
        dataClass: 'live',
        subject: mint,
        fetchedAt: Date.now(),
        freshness: 'fresh',
        validation: { ok: issues.length === 0, issues },
        provenance: `GET ${url}`,
        data,
      });
    }
  }
  return out;
}

/** Latest token-profile candidates for discovery (scanner). */
export async function fetchLatestTokenProfiles(timeoutMs = 8000): Promise<{ mints: string[]; error?: string }> {
  const url = 'https://api.dexscreener.com/token-profiles/latest/v1';
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'triunity-trading-desk' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { mints: [], error: `dexscreener profiles HTTP ${res.status}` };
    const data: any = await res.json();
    if (!Array.isArray(data)) return { mints: [], error: 'dexscreener profiles response was not an array' };
    const mints = data
      .filter((t: any) => t?.chainId === 'solana' && typeof t?.tokenAddress === 'string')
      .map((t: any) => t.tokenAddress as string);
    return { mints };
  } catch (err: any) {
    return { mints: [], error: `dexscreener profiles request failed: ${err?.message || String(err)}` };
  }
}
