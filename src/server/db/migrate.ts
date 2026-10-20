// Migration runner (Phase 7). Applies the SQL files in ./migrations in
// filename order, each inside its own transaction, recording applied versions
// in schema_migrations. Running it twice is a no-op the second time — the
// runner is idempotent by construction, and every migration file also uses
// IF NOT EXISTS so a partially-applied legacy state can converge.
//
// CLI: `npm run db:migrate` (uses DATABASE_URL).

import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type pg from 'pg';
import { getPool, databaseUrlFromEnv, closeAllPools } from './pool';

export interface MigrationFile {
  version: string;
  filename: string;
  sql: string;
}

export function loadMigrations(): MigrationFile[] {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(dir, 'migrations'),
    // When bundled/transpiled elsewhere, fall back to the source-tree path.
    path.join(process.cwd(), 'src/server/db/migrations'),
  ];
  for (const candidate of candidates) {
    try {
      const files = readdirSync(candidate)
        .filter((f) => f.endsWith('.sql'))
        .sort();
      if (files.length > 0) {
        return files.map((filename) => ({
          version: filename.replace(/\.sql$/, ''),
          filename,
          sql: readFileSync(path.join(candidate, filename), 'utf8'),
        }));
      }
    } catch {
      // try the next candidate
    }
  }
  return [];
}

export async function runMigrations(pool: pg.Pool): Promise<{ applied: string[]; alreadyApplied: string[] }> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  const { rows } = await pool.query<{ version: string }>('SELECT version FROM schema_migrations');
  const done = new Set(rows.map((r) => r.version));

  const applied: string[] = [];
  const alreadyApplied: string[] = [];
  for (const migration of loadMigrations()) {
    if (done.has(migration.version)) {
      alreadyApplied.push(migration.version);
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [migration.version]);
      await client.query('COMMIT');
      applied.push(migration.version);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
  return { applied, alreadyApplied };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const url = databaseUrlFromEnv();
  if (!url) {
    console.error('DATABASE_URL is not set — nothing to migrate (the desk would run in ephemeral mode).');
    process.exit(1);
  }
  runMigrations(getPool(url))
    .then(async (result) => {
      console.log(`migrations applied: [${result.applied.join(', ') || 'none'}]; already applied: [${result.alreadyApplied.join(', ') || 'none'}]`);
      await closeAllPools();
    })
    .catch(async (err) => {
      console.error('migration failed:', err);
      await closeAllPools();
      process.exit(1);
    });
}
