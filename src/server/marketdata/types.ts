// Market-data layer (Phase 5): every observation the desk consumes arrives as a
// ProviderRecord carrying provider identity, data class, fetch time, freshness,
// validation and provenance. Records are strictly separated into:
//   - 'live'      : fetched from a provider just now
//   - 'historical': recorded earlier (fixtures of real responses live here in spirit)
//   - 'synthetic' : invented test fixtures (presets) — never mixed into live stats
// A failed fetch produces a record with data === null and `error` set. Callers
// must treat that as "no evidence", never as a favorable default.

export type DataClass = 'live' | 'historical' | 'synthetic';
export type Freshness = 'fresh' | 'stale' | 'unknown';

export interface ProviderRecord<T> {
  provider: 'rugcheck' | 'dexscreener' | 'preset-fixture';
  dataClass: DataClass;
  /** Subject of the observation (token mint). */
  subject: string;
  /** ms epoch when this record was fetched/built. */
  fetchedAt: number;
  freshness: Freshness;
  validation: { ok: boolean; issues: string[] };
  /** Where the data came from (request URL or fixture identifier). */
  provenance: string;
  /** Parsed payload, or null when the fetch failed. */
  data: T | null;
  /** Provider failure description when data is null. */
  error?: string;
}

export function errorRecord<T>(
  provider: ProviderRecord<T>['provider'],
  subject: string,
  provenance: string,
  error: string,
  dataClass: DataClass = 'live',
): ProviderRecord<T> {
  return {
    provider,
    dataClass,
    subject,
    fetchedAt: Date.now(),
    freshness: 'unknown',
    validation: { ok: false, issues: [error] },
    provenance,
    data: null,
    error,
  };
}
