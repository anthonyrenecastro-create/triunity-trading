import { describe, it, expect } from 'vitest';
import { parseRugcheckReport } from './rugcheck';
import { parseDexscreenerPairs } from './dexscreener';
import { loadFixture } from '../verification/testkit';

describe('parseRugcheckReport (recorded fixtures)', () => {
  it('pump token: extracts the fields the desk reads, with real values', () => {
    const { data } = parseRugcheckReport('ADmo4PzQdTBgsfHad4ZMhy4Nzx7VxMhqkXiHP8kZpump', loadFixture('rugcheck-pump-token.json'));
    expect(data.rugged).toBe(false);
    expect(data.riskScore).toBe(1);
    expect(data.mintAuthorityKnown).toBe(true);
    expect(data.mintAuthority).toBeNull();
    expect(data.freezeAuthority).toBeNull();
    expect(data.lpLockedPct).toBe(100);
    expect(data.devPct).toBe(0);
    expect(data.insiderHolders).toBe(0);
    expect(data.graphInsiders).toBe(0);
    expect(data.holders).toBe(2021);
    expect(data.top10Pct).not.toBeNull();
  });

  it('BONK: uses score_normalised (7), not the unbounded raw score (101)', () => {
    const { data } = parseRugcheckReport('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', loadFixture('rugcheck-bonk-trimmed.json'));
    expect(data.riskScore).toBe(7);
    expect(data.graphInsiders).toBe(48);
  });

  it('BONK: LP lock comes from the largest market, not markets[0] order or the null top-level field', () => {
    const raw = loadFixture('rugcheck-bonk-trimmed.json');
    expect(raw.lpLockedPct ?? null).toBeNull(); // top-level field is absent/null in practice
    const { data } = parseRugcheckReport(raw.mint, raw);
    expect(data.lpLockedPct).toBe(0); // largest Orca market in the trimmed fixture
    expect(data.lpMarketCount).toBe(5); // fixture is trimmed to the 5 largest markets
  });

  it('wrapped SOL: null markets / zero supply stay null — nothing is defaulted', () => {
    const { data } = parseRugcheckReport('So11111111111111111111111111111111111111112', loadFixture('rugcheck-wrapped-sol.json'));
    expect(data.lpLockedPct).toBeNull();
    expect(data.top10Pct).toBeNull();
    expect(data.devPct).toBeNull(); // supply is 0
    expect(data.supply).toBe(0);
  });

  it('empty payload: every evidence field is null/unknown', () => {
    const { data, issues } = parseRugcheckReport('Mint111', {});
    expect(data.rugged).toBeNull();
    expect(data.riskScore).toBeNull();
    expect(data.dangerFlags).toBeNull();
    expect(data.mintAuthorityKnown).toBe(false);
    expect(data.freezeAuthorityKnown).toBe(false);
    expect(data.lpLockedPct).toBeNull();
    expect(data.top10Pct).toBeNull();
    expect(data.devPct).toBeNull();
    expect(issues.length).toBeGreaterThan(0);
  });
});

describe('parseDexscreenerPairs (recorded fixtures)', () => {
  it('parses the string priceUsd into a number and picks the pair', () => {
    const raw = loadFixture('dexscreener-pump-token.json');
    const { data } = parseDexscreenerPairs('ADmo4PzQdTBgsfHad4ZMhy4Nzx7VxMhqkXiHP8kZpump', raw, (raw[0].pairCreatedAt as number) + 60000);
    expect(data.pairCount).toBe(1);
    expect(typeof data.pool?.priceUsd).toBe('number');
    expect(data.pool?.priceUsd).toBeCloseTo(0.001168, 6);
    expect(data.pool?.liquidityUsd).toBeCloseTo(94964.42, 1);
    expect(data.pool?.ageMin).toBe(1);
    expect(data.pool?.buys1h).toBe(4975);
    expect(data.pool?.sells1h).toBe(2136);
  });

  it('unknown mint: 200 [] parses to zero pairs (genuine no-pool, not an error)', () => {
    const { data } = parseDexscreenerPairs('Mint111', loadFixture('dexscreener-no-pairs.json'));
    expect(data.pairCount).toBe(0);
    expect(data.pool).toBeNull();
  });

  it('a mint that appears only as the quote token yields no base pairs', () => {
    const raw = loadFixture('dexscreener-bonk.json');
    const { data } = parseDexscreenerPairs('So11111111111111111111111111111111111111112', raw);
    expect(data.pairCount).toBe(0);
    expect(data.pool).toBeNull();
  });
});
