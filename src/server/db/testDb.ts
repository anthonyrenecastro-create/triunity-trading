// Test helper (Phase 7): ensure a scratch database exists on the local
// PostgreSQL test instance and return its connection URL — or null when no
// instance is reachable, in which case integration suites skip cleanly
// instead of failing. Test databases are named per-suite so parallel test
// files never share mutable ledger state.

import pg from 'pg';

const BASE = process.env.TRIUNITY_TEST_PG_BASE ?? 'postgres://postgres@127.0.0.1:5433';

export async function ensureTestDatabase(dbName: string): Promise<string | null> {
  if (!/^[a-z0-9_]+$/.test(dbName)) throw new Error(`invalid test database name: ${dbName}`);
  const admin = new pg.Client({ connectionString: `${BASE}/postgres`, connectionTimeoutMillis: 3000 });
  try {
    await admin.connect();
    const res = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (res.rowCount === 0) {
      try {
        await admin.query(`CREATE DATABASE "${dbName}"`);
      } catch (err: any) {
        // 42P04 = duplicate_database (a parallel suite created it first)
        if (err?.code !== '42P04') throw err;
      }
    }
    return `${BASE}/${dbName}`;
  } catch {
    return null;
  } finally {
    await admin.end().catch(() => undefined);
  }
}
