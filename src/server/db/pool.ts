// PostgreSQL pool (Phase 7). One pool per connection string, created lazily.
// The desk NEVER silently pretends persistence: when DATABASE_URL is unset the
// persistence facade reports mode 'ephemeral' and the status endpoint says so.

import pg from 'pg';

const { Pool } = pg;

const pools = new Map<string, pg.Pool>();

export function getPool(connectionString: string): pg.Pool {
  let pool = pools.get(connectionString);
  if (!pool) {
    pool = new Pool({ connectionString, max: 5 });
    // A pool-level error (e.g. the server going away mid-run) must not crash
    // the process; the failure surfaces on the next query instead.
    pool.on('error', (err) => {
      console.error('[db] idle client error:', err.message);
    });
    pools.set(connectionString, pool);
  }
  return pool;
}

export async function closeAllPools(): Promise<void> {
  const all = [...pools.values()];
  pools.clear();
  await Promise.all(all.map((p) => p.end().catch(() => undefined)));
}

/** Resolve the desk's database URL from the environment (unset = ephemeral). */
export function databaseUrlFromEnv(): string | null {
  const url = process.env.DATABASE_URL;
  return url && url.trim().length > 0 ? url.trim() : null;
}
