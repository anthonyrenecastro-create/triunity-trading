import { describe, it, expect } from 'vitest';
import { verifyFromRecords } from './verify';
import { parseRugcheckReport } from '../marketdata/rugcheck';
import { parseDexscreenerPairs } from '../marketdata/dexscreener';
import { errorRecord, type ProviderRecord } from '../marketdata/types';
import type { RugcheckTokenData } from '../marketdata/rugcheck';
import type { DexscreenerTokenData } from '../marketdata/dexscreener';
import { basePool, baseRug, dexRecord, loadFixture, rugRecord, FACTS, TICKET } from './testkit';

function live<T>(provider: 'rugcheck' | 'dexscreener', subject: string, data: T): ProviderRecord<T> {
  return {
    provider, dataClass: 'live', subject, fetchedAt: Date.now(), freshness: 'fresh',
    validation: { ok: true, issues: [] }, provenance: 'fixture', data,
  };
}

describe('aggregation semantics (fail-closed)', () => {
  it('PASS + eligible when all mandatory checks pass; check 14 stays UNKNOWN but non-blocking', () => {
    const report = verifyFromRecords('Mint111', rugRecord(baseRug()), dexRecord(basePool()), FACTS, TICKET);
    expect(report.verdict).toBe('PASS');
    expect(report.eligible).toBe(true);
    expect(report.blocking).toBeNull();
    expect(report.checks).toHaveLength(14);
    expect(report.checks.find((c) => c.id === 14)?.status).toBe('UNKNOWN');
  });

  it('REJECTED on a genuine FAIL, blocked by that check', () => {
    const report = verifyFromRecords('Mint111', rugRecord(baseRug({ rugged: true })), dexRecord(basePool()), FACTS, TICKET);
    expect(report.verdict).toBe('REJECTED');
    expect(report.eligible).toBe(false);
    expect(report.blocking).toMatchObject({ checkId: 1, status: 'FAIL', reasonCode: 'ALREADY_RUGGED' });
  });

  it('INELIGIBLE (not rejected) when evidence is missing', () => {
    const report = verifyFromRecords('Mint111', rugRecord(baseRug({ riskScore: null })), dexRecord(basePool()), FACTS, TICKET);
    expect(report.verdict).toBe('INELIGIBLE');
    expect(report.eligible).toBe(false);
    expect(report.blocking).toMatchObject({ checkId: 5, status: 'UNKNOWN', reasonCode: 'RISK_SCORE_UNAVAILABLE' });
  });

  it('a dead provider is visibly different from a genuine rug', () => {
    const dead = verifyFromRecords(
      'Mint111',
      errorRecord<RugcheckTokenData>('rugcheck', 'Mint111', 'test', 'rugcheck HTTP 400: {"error":"invalid token mint"}'),
      dexRecord(basePool()),
      FACTS, TICKET,
    );
    const rug = verifyFromRecords('Mint111', rugRecord(baseRug({ rugged: true })), dexRecord(basePool()), FACTS, TICKET);
    expect(dead.verdict).toBe('INELIGIBLE');
    expect(dead.blocking?.status).toBe('ERROR');
    expect(dead.blocking?.reasonCode).toBe('PROVIDER_ERROR');
    expect(rug.verdict).toBe('REJECTED');
    expect(rug.blocking?.status).toBe('FAIL');
    expect(dead.verdict).not.toBe(rug.verdict);
  });

  it('a DexScreener outage makes pool checks ERROR and blocks eligibility', () => {
    const report = verifyFromRecords(
      'Mint111',
      rugRecord(baseRug()),
      errorRecord<DexscreenerTokenData>('dexscreener', 'Mint111', 'test', 'dexscreener request failed: timeout'),
      FACTS, TICKET,
    );
    expect(report.verdict).toBe('INELIGIBLE');
    expect(report.checks.filter((c) => c.id >= 10 && c.id <= 13).every((c) => c.status === 'ERROR')).toBe(true);
  });

  it('FAIL takes precedence over UNKNOWN in the blocking slot', () => {
    const report = verifyFromRecords(
      'Mint111',
      rugRecord(baseRug({ riskScore: null, lpLockedPct: 10 })),
      dexRecord(basePool()),
      FACTS, TICKET,
    );
    expect(report.verdict).toBe('REJECTED');
    expect(report.blocking?.reasonCode).toBe('LP_INSUFFICIENTLY_LOCKED');
  });
});

describe('recorded live fixtures (2026-10-20)', () => {
  it('fresh pump.fun token: parses and verifies deterministically', () => {
    const mint = 'ADmo4PzQdTBgsfHad4ZMhy4Nzx7VxMhqkXiHP8kZpump';
    const rugParsed = parseRugcheckReport(mint, loadFixture('rugcheck-pump-token.json'));
    const rugRaw = loadFixture('dexscreener-pump-token.json');
    const pairCreatedAt = rugRaw[0].pairCreatedAt as number;
    // Pin "now" to 2h after pool creation so the age check is deterministic.
    const dexParsed = parseDexscreenerPairs(mint, rugRaw, pairCreatedAt + 120 * 60000);

    expect(rugParsed.data.riskScore).toBe(1);
    expect(rugParsed.data.lpLockedPct).toBe(100);
    expect(rugParsed.data.devPct).toBe(0);
    expect(dexParsed.data.pool?.priceUsd).toBeGreaterThan(0);

    const report = verifyFromRecords(mint, live('rugcheck', mint, rugParsed.data), live('dexscreener', mint, dexParsed.data), FACTS, TICKET);
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId[1].status).toBe('PASS');
    expect(byId[5].status).toBe('PASS');
    expect(byId[6].status).toBe('PASS'); // pump_fun_amm LP 100% locked/burned
    expect(byId[10].status).toBe('PASS'); // ~$95k liquidity at record time
    expect(byId[12].status).toBe('PASS'); // age pinned to 120 minutes
    expect(byId[13].status).toBe('PASS'); // thousands of sells in the first hour
    expect(report.synthetic).toBe(false);
  });

  it('BONK: rejected by evidence, not by error — LP lock 0% and 48 graph insiders', () => {
    const mint = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
    const rugParsed = parseRugcheckReport(mint, loadFixture('rugcheck-bonk-trimmed.json'));
    const dexParsed = parseDexscreenerPairs(mint, loadFixture('dexscreener-bonk.json'), Date.now());
    const report = verifyFromRecords(mint, live('rugcheck', mint, rugParsed.data), live('dexscreener', mint, dexParsed.data), FACTS, TICKET);
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(report.verdict).toBe('REJECTED');
    expect(byId[6].status).toBe('FAIL'); // largest Orca market reports lpLockedPct 0
    expect(byId[6].evidence).toMatchObject({ lpLockedPct: 0 });
    expect(byId[9].status).toBe('FAIL'); // graphInsidersDetected = 48
    expect(byId[9].evidence).toMatchObject({ graphInsiders: 48 });
    expect(byId[5].status).toBe('PASS'); // score_normalised 7
  });

  it('wrapped SOL: thin native-mint report yields UNKNOWNs and INELIGIBLE, never invented passes', () => {
    const mint = 'So11111111111111111111111111111111111111112';
    const rugParsed = parseRugcheckReport(mint, loadFixture('rugcheck-wrapped-sol.json'));
    const dexParsed = parseDexscreenerPairs(mint, loadFixture('dexscreener-wrapped-sol.json'), Date.now());
    const report = verifyFromRecords(mint, live('rugcheck', mint, rugParsed.data), live('dexscreener', mint, dexParsed.data), FACTS, TICKET);
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId[6].status).toBe('UNKNOWN'); // markets: null
    expect(byId[7].status).toBe('UNKNOWN'); // topHolders: []
    expect(byId[8].status).toBe('UNKNOWN'); // supply: 0 -> dev % not computable
    // The one DexScreener pair dates from 2023, so check 12 genuinely FAILs
    // (TOO_OLD) and dominates the verdict — the UNKNOWNs above must still be
    // reported as UNKNOWN, never silently converted into passes.
    expect(byId[12].status).toBe('FAIL');
    expect(report.verdict).toBe('REJECTED');
    expect(report.eligible).toBe(false);
  });

  it('unknown mint on DexScreener is a genuine NO_POOL fail, not an error', () => {
    const parsed = parseDexscreenerPairs('Mint111', loadFixture('dexscreener-no-pairs.json'));
    expect(parsed.data.pairCount).toBe(0);
    const report = verifyFromRecords('Mint111', rugRecord(baseRug()), live('dexscreener', 'Mint111', parsed.data), FACTS, TICKET);
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId[10].status).toBe('FAIL');
    expect(byId[10].reasonCode).toBe('NO_POOL');
    expect(report.verdict).toBe('REJECTED');
  });
});
