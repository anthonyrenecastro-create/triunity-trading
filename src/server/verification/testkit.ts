// Shared builders for verification tests (not a test file).
import { readFileSync } from 'fs';
import { errorRecord, type ProviderRecord } from '../marketdata/types';
import type { RugcheckTokenData } from '../marketdata/rugcheck';
import type { DexPoolData, DexscreenerTokenData } from '../marketdata/dexscreener';
import type { DeskConfig } from '../../types/triunity';

export const FACTS: DeskConfig['facts'] = {
  maxRiskScore: 40,
  minLpLockedPct: 90,
  maxTop10Pct: 30,
  maxDevPct: 5,
  maxInsiders: 0,
  minLiquidityUsd: 30000,
  maxTicketShare: 0.01,
  minAgeMin: 30,
  maxAgeHours: 72,
};
export const TICKET = 25;

export function loadFixture(name: string): any {
  const url = new URL(`./__fixtures__/${name}`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf-8'));
}

/** A fully-known, passing Rugcheck evidence set; override per test. */
export function baseRug(over: Partial<RugcheckTokenData> = {}): RugcheckTokenData {
  return {
    mint: 'Mint111',
    symbol: 'TEST',
    name: 'Test Token',
    rugged: false,
    riskScore: 20,
    dangerFlags: [],
    warnFlags: [],
    mintAuthorityKnown: true,
    mintAuthority: null,
    freezeAuthorityKnown: true,
    freezeAuthority: null,
    lpLockedPct: 95,
    lpMarketCount: 1,
    top10Pct: 20,
    topHoldersSeen: 20,
    devPct: 1,
    insiderHolders: 0,
    graphInsiders: 0,
    holders: 1000,
    supply: 1_000_000_000,
    ...over,
  };
}

/** A fully-known, passing DexScreener pool; override per test. */
export function basePool(over: Partial<DexPoolData> = {}): DexPoolData {
  return {
    pairAddress: 'Pair111',
    dexId: 'raydium',
    symbol: 'TEST',
    priceUsd: 0.01,
    liquidityUsd: 100000,
    pairCreatedAt: Date.now() - 120 * 60000,
    ageMin: 120,
    buys1h: 50,
    sells1h: 30,
    volumeH1: 10000,
    priceChangeH24: 5,
    volumeH24: 50000,
    url: 'https://dexscreener.com/solana/Pair111',
    ...over,
  };
}

export function rugRecord(data: RugcheckTokenData | null, error?: string): ProviderRecord<RugcheckTokenData> {
  if (error) return errorRecord('rugcheck', data?.mint ?? 'Mint111', 'test', error);
  return {
    provider: 'rugcheck', dataClass: 'live', subject: data!.mint, fetchedAt: Date.now(),
    freshness: 'fresh', validation: { ok: true, issues: [] }, provenance: 'test', data,
  };
}

export function dexRecord(pool: DexPoolData | null, error?: string, pairCount?: number): ProviderRecord<DexscreenerTokenData> {
  if (error) return errorRecord('dexscreener', 'Mint111', 'test', error);
  return {
    provider: 'dexscreener', dataClass: 'live', subject: 'Mint111', fetchedAt: Date.now(),
    freshness: 'fresh', validation: { ok: true, issues: [] }, provenance: 'test',
    data: { pairCount: pairCount ?? (pool ? 1 : 0), pool },
  };
}

export function ctx(rug: ProviderRecord<RugcheckTokenData>, dex: ProviderRecord<DexscreenerTokenData>) {
  return { rug, dex, facts: FACTS, ticketUsd: TICKET };
}

export function okCtx(rugOver: Partial<RugcheckTokenData> = {}, poolOver: Partial<DexPoolData> = {}) {
  return ctx(rugRecord(baseRug(rugOver)), dexRecord(basePool(poolOver)));
}
