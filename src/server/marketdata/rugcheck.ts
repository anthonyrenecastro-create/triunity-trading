// Rugcheck provider module.
// Endpoint: GET https://api.rugcheck.xyz/v1/tokens/{mint}/report (keyless).
// Field semantics were verified live on 2026-10-20 — see docs/provider-field-map.md.
// Every parsed field is nullable: null means "the provider did not report this",
// and verification checks translate null into UNKNOWN. Nothing is defaulted to a
// favorable value.

import { ProviderRecord, errorRecord } from './types';

export interface RugcheckTokenData {
  mint: string;
  symbol: string | null;
  name: string | null;
  rugged: boolean | null;
  /** score_normalised, 0-100, higher = riskier. */
  riskScore: number | null;
  dangerFlags: string[] | null;
  warnFlags: string[] | null;
  /** Authority fields are three-state: known + string (open), known + null
   *  (revoked), or not reported at all (known === false -> UNKNOWN). */
  mintAuthorityKnown: boolean;
  mintAuthority: string | null;
  freezeAuthorityKnown: boolean;
  freezeAuthority: string | null;
  /** LP locked % of the largest market by LP USD value. */
  lpLockedPct: number | null;
  lpMarketCount: number;
  /** Top-10 holder % of supply, AMM vaults and lockers excluded. */
  top10Pct: number | null;
  topHoldersSeen: number;
  /** Creator balance as % of supply (raw/raw ratio, no decimal adjustment). */
  devPct: number | null;
  /** Holders in the reported top-holder list flagged insider. */
  insiderHolders: number | null;
  /** Rugcheck insider-network wallet count across the whole holder graph. */
  graphInsiders: number | null;
  holders: number | null;
  supply: number | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function authority(raw: any, token: any, key: string): { known: boolean; value: string | null } {
  const src = token && key in token ? token : raw && key in raw ? raw : null;
  if (!src) return { known: false, value: null };
  const v = src[key];
  if (v === null) return { known: true, value: null };
  if (typeof v === 'string') return { known: true, value: v };
  return { known: false, value: null };
}

/** Parse a raw Rugcheck report JSON into typed, nullable evidence. Pure. */
export function parseRugcheckReport(mint: string, raw: any): { data: RugcheckTokenData; issues: string[] } {
  const issues: string[] = [];
  const token = raw?.token ?? {};
  const known: Record<string, any> = raw?.knownAccounts ?? {};

  const isPoolOrLocker = (h: any): boolean => {
    const tag = known[h?.owner] || known[h?.address] || {};
    const t = String(tag?.type || '').toUpperCase();
    return t === 'AMM' || t === 'LOCKER';
  };

  // Risks -> danger / warn name lists
  let dangerFlags: string[] | null = null;
  let warnFlags: string[] | null = null;
  if (Array.isArray(raw?.risks)) {
    dangerFlags = raw.risks.filter((r: any) => r?.level === 'danger').map((r: any) => String(r?.name ?? r?.id ?? 'unknown'));
    warnFlags = raw.risks.filter((r: any) => r?.level === 'warn').map((r: any) => String(r?.name ?? r?.id ?? 'unknown'));
  } else {
    issues.push('risks array missing from report');
  }

  // LP lock: largest market by LP USD value (baseUSD + quoteUSD), per Trade 01.
  let lpLockedPct: number | null = null;
  let lpMarketCount = 0;
  if (Array.isArray(raw?.markets)) {
    lpMarketCount = raw.markets.length;
    const sorted = [...raw.markets].sort(
      (a: any, b: any) =>
        ((b?.lp?.baseUSD || 0) + (b?.lp?.quoteUSD || 0)) - ((a?.lp?.baseUSD || 0) + (a?.lp?.quoteUSD || 0)),
    );
    lpLockedPct = num(sorted[0]?.lp?.lpLockedPct);
    if (lpLockedPct === null && lpMarketCount > 0) issues.push('largest market reports no lpLockedPct');
  } else if (raw?.markets != null) {
    issues.push('markets field is not an array');
  }

  // Top-10 holders, pool vaults and lockers excluded.
  let top10Pct: number | null = null;
  let insiderHolders: number | null = null;
  let topHoldersSeen = 0;
  if (Array.isArray(raw?.topHolders)) {
    topHoldersSeen = raw.topHolders.length;
    const holders = raw.topHolders.filter((h: any) => !isPoolOrLocker(h));
    insiderHolders = holders.filter((h: any) => h?.insider === true).length;
    const top = holders.slice(0, 10);
    if (top.length > 0 && top.every((h: any) => num(h?.pct) !== null)) {
      top10Pct = Math.round(top.reduce((s: number, h: any) => s + (h.pct || 0), 0) * 100) / 100;
    } else if (top.length > 0) {
      issues.push('some top holders report no pct; top10 not computed');
    }
  } else {
    issues.push('topHolders array missing from report');
  }

  // Dev concentration: creatorBalance and supply are both raw base units.
  const supply = num(token?.supply);
  const creatorBalance = num(raw?.creatorBalance);
  let devPct: number | null = null;
  if (creatorBalance !== null && supply !== null && supply > 0) {
    devPct = Math.round((creatorBalance / supply) * 10000) / 100;
  } else {
    issues.push('creator balance or supply unavailable; dev % not computed');
  }

  const mintAuth = authority(raw, token, 'mintAuthority');
  const freezeAuth = authority(raw, token, 'freezeAuthority');

  const data: RugcheckTokenData = {
    mint,
    symbol: typeof raw?.tokenMeta?.symbol === 'string' ? raw.tokenMeta.symbol : null,
    name: typeof raw?.tokenMeta?.name === 'string' ? raw.tokenMeta.name : null,
    rugged: typeof raw?.rugged === 'boolean' ? raw.rugged : null,
    riskScore: num(raw?.score_normalised),
    dangerFlags,
    warnFlags,
    mintAuthorityKnown: mintAuth.known,
    mintAuthority: mintAuth.value,
    freezeAuthorityKnown: freezeAuth.known,
    freezeAuthority: freezeAuth.value,
    lpLockedPct,
    lpMarketCount,
    top10Pct,
    topHoldersSeen,
    devPct,
    insiderHolders,
    graphInsiders: num(raw?.graphInsidersDetected),
    holders: num(raw?.totalHolders),
    supply,
  };
  return { data, issues };
}

export async function fetchRugcheckReport(mint: string, timeoutMs = 8000): Promise<ProviderRecord<RugcheckTokenData>> {
  const url = `https://api.rugcheck.xyz/v1/tokens/${mint}/report`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'triunity-trading-desk' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 200);
      return errorRecord('rugcheck', mint, `GET ${url}`, `rugcheck HTTP ${res.status}${body ? `: ${body}` : ''}`);
    }
    const raw: any = await res.json();
    const { data, issues } = parseRugcheckReport(mint, raw);
    return {
      provider: 'rugcheck',
      dataClass: 'live',
      subject: mint,
      fetchedAt: Date.now(),
      freshness: 'fresh',
      validation: { ok: issues.length === 0, issues },
      provenance: `GET ${url}`,
      data,
    };
  } catch (err: any) {
    return errorRecord('rugcheck', mint, `GET ${url}`, `rugcheck request failed: ${err?.message || String(err)}`);
  }
}
