// Verification orchestrator (Phase 2): fetch evidence through the market-data
// layer, run the 14 checks, aggregate a fail-closed verdict.
//   any FAIL on a mandatory check            -> REJECTED
//   any UNKNOWN/ERROR on a mandatory check   -> INELIGIBLE (evidence missing)
//   all mandatory checks PASS                -> PASS (deterministically eligible)
// Check 14 is non-blocking at this layer (reported UNKNOWN until an AI provider
// supplies social evidence); the desk's judge stage still gates any trade.

import type { ProviderRecord } from '../marketdata/types';
import { fetchRugcheckReport, type RugcheckTokenData } from '../marketdata/rugcheck';
import { fetchDexscreenerToken, type DexscreenerTokenData } from '../marketdata/dexscreener';
import type { DeskConfig } from '../../types/triunity';
import { runAllChecks } from './checks';
import type { VerificationReport } from './types';

export function verifyFromRecords(
  mint: string,
  rug: ProviderRecord<RugcheckTokenData>,
  dex: ProviderRecord<DexscreenerTokenData>,
  facts: DeskConfig['facts'],
  ticketUsd: number,
): VerificationReport {
  const checks = runAllChecks({ rug, dex, facts, ticketUsd });
  const mandatory = checks.filter((c) => c.mandatory);
  const firstFail = mandatory.find((c) => c.status === 'FAIL');
  const firstGap = mandatory.find((c) => c.status === 'UNKNOWN' || c.status === 'ERROR');
  const blockingCheck = firstFail ?? firstGap ?? null;

  const verdict = firstFail ? 'REJECTED' : firstGap ? 'INELIGIBLE' : 'PASS';

  return {
    mint,
    checkedAt: new Date().toISOString(),
    synthetic: rug.dataClass === 'synthetic' || dex.dataClass === 'synthetic',
    checks,
    verdict,
    eligible: verdict === 'PASS',
    blocking: blockingCheck
      ? {
          checkId: blockingCheck.id,
          status: blockingCheck.status,
          reasonCode: blockingCheck.reasonCode,
          reason: blockingCheck.reason,
        }
      : null,
    providers: [
      { name: 'rugcheck', ok: rug.data !== null, provenance: rug.provenance, ...(rug.error ? { error: rug.error } : {}) },
      { name: 'dexscreener', ok: dex.data !== null, provenance: dex.provenance, ...(dex.error ? { error: dex.error } : {}) },
    ],
  };
}

/** Fetch live evidence for a mint and verify it. */
export async function fetchAndVerifyToken(
  mint: string,
  facts: DeskConfig['facts'],
  ticketUsd: number,
): Promise<{
  report: VerificationReport;
  rug: ProviderRecord<RugcheckTokenData>;
  dex: ProviderRecord<DexscreenerTokenData>;
}> {
  const [rug, dex] = await Promise.all([fetchRugcheckReport(mint), fetchDexscreenerToken(mint)]);
  return { report: verifyFromRecords(mint, rug, dex, facts, ticketUsd), rug, dex };
}
