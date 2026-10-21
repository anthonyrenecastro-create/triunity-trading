// Dataset loading/validation (Phase 6). A dataset is replayable only when
// it is explicitly labeled: dataClass 'historical' (recorded from real
// providers) or 'synthetic' (invented fixture). Anything else — missing
// label, unknown class, malformed observations — is rejected with an error,
// never silently repaired with invented values.

import { readFileSync, readdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { BacktestDataset, BacktestObservation, SnapshotEvidence, VerificationSnapshot } from './types';

function validateEvidence(raw: unknown, index: number): SnapshotEvidence | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`dataset.verifications[${index}].evidence must be an object when present`);
  }
  const e = raw as Record<string, unknown>;
  const payload = (key: 'rug' | 'pool'): Record<string, unknown> | null | undefined => {
    const v = e[key];
    if (v === undefined) return undefined;
    if (v === null) return null;
    if (typeof v !== 'object' || Array.isArray(v)) {
      throw new Error(`dataset.verifications[${index}].evidence.${key} must be an object or null`);
    }
    return v as Record<string, unknown>;
  };
  const issues = (key: 'rugIssues' | 'dexIssues'): string[] | undefined => {
    const v = e[key];
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
      throw new Error(`dataset.verifications[${index}].evidence.${key} must be an array of strings`);
    }
    return v as string[];
  };
  // Payloads are passed through verbatim (they are records of what the
  // provider returned); the comparison layer normalizes field-by-field and
  // treats anything missing or mistyped as "not reported", never as a
  // favorable default.
  return {
    rug: payload('rug') as unknown as SnapshotEvidence['rug'],
    pool: payload('pool') as unknown as SnapshotEvidence['pool'],
    rugIssues: issues('rugIssues'),
    dexIssues: issues('dexIssues'),
  };
}

export function validateDataset(raw: unknown): BacktestDataset {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('dataset must be a JSON object');
  }
  const d = raw as Record<string, unknown>;
  if (typeof d.label !== 'string' || d.label.length === 0) {
    throw new Error('dataset.label is required');
  }
  if (d.dataClass !== 'historical' && d.dataClass !== 'synthetic') {
    throw new Error(
      `dataset.dataClass must be "historical" or "synthetic" (got ${JSON.stringify(d.dataClass)}): unlabeled data is not replayed`,
    );
  }
  if (!Array.isArray(d.observations) || d.observations.length === 0) {
    throw new Error('dataset.observations must be a non-empty array');
  }
  const observations: BacktestObservation[] = d.observations.map((o, i) => {
    const obs = o as Record<string, unknown>;
    if (typeof obs.mint !== 'string' || typeof obs.at !== 'number') {
      throw new Error(`dataset.observations[${i}] must carry { mint: string, at: number }`);
    }
    const price = obs.priceUsd === undefined ? null : (obs.priceUsd as number | null);
    const liq = obs.liquidityUsd === undefined ? null : (obs.liquidityUsd as number | null);
    if (price !== null && (typeof price !== 'number' || !Number.isFinite(price))) {
      throw new Error(`dataset.observations[${i}].priceUsd must be a finite number or null`);
    }
    if (liq !== null && (typeof liq !== 'number' || !Number.isFinite(liq))) {
      throw new Error(`dataset.observations[${i}].liquidityUsd must be a finite number or null`);
    }
    return {
      mint: obs.mint,
      symbol: typeof obs.symbol === 'string' ? obs.symbol : undefined,
      at: obs.at,
      priceUsd: price,
      liquidityUsd: liq,
      buys1h: (obs.buys1h as number | null | undefined) ?? null,
      sells1h: (obs.sells1h as number | null | undefined) ?? null,
    };
  });
  let verifications: VerificationSnapshot[] | undefined;
  if (d.verifications !== undefined) {
    if (!Array.isArray(d.verifications)) throw new Error('dataset.verifications must be an array when present');
    verifications = d.verifications.map((v, i) => {
      const snap = v as Record<string, unknown>;
      if (
        typeof snap.mint !== 'string' ||
        typeof snap.at !== 'number' ||
        (snap.verdict !== 'PASS' && snap.verdict !== 'REJECTED' && snap.verdict !== 'INELIGIBLE')
      ) {
        throw new Error(`dataset.verifications[${i}] must carry { mint, at, verdict: PASS|REJECTED|INELIGIBLE }`);
      }
      return {
        mint: snap.mint,
        at: snap.at,
        verdict: snap.verdict,
        evidence: validateEvidence(snap.evidence, i),
      };
    });
  }
  return { label: d.label, dataClass: d.dataClass, observations, verifications };
}

function fixturesDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.join(here, '__fixtures__'), path.join(process.cwd(), 'src/server/backtest/__fixtures__')];
  for (const candidate of candidates) {
    try {
      readdirSync(candidate);
      return candidate;
    } catch {
      // try next
    }
  }
  return candidates[0];
}

export function listFixtureDatasets(): string[] {
  try {
    return readdirSync(fixturesDir())
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace(/\.json$/, ''));
  } catch {
    return [];
  }
}

export function loadFixtureDataset(name: string): BacktestDataset {
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(name)) {
    throw new Error(`invalid fixture dataset name: ${name}`);
  }
  const file = path.join(fixturesDir(), `${name}.json`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`fixture dataset not found: ${name} (available: ${listFixtureDatasets().join(', ') || 'none'})`);
  }
  return validateDataset(raw);
}
