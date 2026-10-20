// Persistence facade (Phase 7): the engine's single doorway to the ledger.
//
// - Mode is decided once at init from DATABASE_URL. No URL -> ephemeral mode
//   (MemoryBookRepository sink) and the status is reported honestly.
// - Writes from the engine's synchronous mutation points (manual sells,
//   config edits, emergency stop) are enqueued as transactional units on a
//   serialized promise chain: units execute in the exact order the mutations
//   happened, one at a time, so the ledger can never observe interleavings
//   the in-memory book did not. Async engine paths (token check, watcher,
//   scan) await flushPersistence() before returning, so by the time an API
//   response is sent, everything it caused is durable.
// - A failed unit never wedges the queue and never throws into a trading
//   path: it is logged and (when a database exists) recorded in
//   operational_errors. The in-memory book remains the runtime working set;
//   the ledger is rebuilt from it on the next successful write unit for the
//   affected aggregate where the repository design allows.

import {
  MemoryBookRepository,
  PgBookRepository,
  type BookRepository,
} from './repository';
import { databaseUrlFromEnv } from './pool';

export interface PersistenceStatus {
  mode: 'postgres' | 'ephemeral';
  /** True only when writes are durable across restarts. */
  persistent: boolean;
  databaseConfigured: boolean;
  /** Human-readable explanation, surfaced verbatim by the status endpoint. */
  detail: string;
}

let repository: BookRepository | null = null;
let status: PersistenceStatus = {
  mode: 'ephemeral',
  persistent: false,
  databaseConfigured: false,
  detail: 'persistence not initialized yet',
};
let initPromise: Promise<PersistenceStatus> | null = null;
let writeChain: Promise<void> = Promise.resolve();
let injected = false;

/** Test hook: replace the repository (and reset init) wholesale. While a
 *  repository is injected, initPersistence() is a no-op that reports the
 *  injected backend — it must never overwrite the injection from env. */
export function __setRepositoryForTests(repo: BookRepository | null): void {
  repository = repo;
  injected = repo !== null;
  initPromise = null;
  writeChain = Promise.resolve();
  status = repo
    ? {
        mode: repo.mode,
        persistent: repo.mode === 'postgres',
        databaseConfigured: repo.mode === 'postgres',
        detail: repo.mode === 'postgres' ? 'injected postgres repository (test)' : 'injected ephemeral repository (test)',
      }
    : {
        mode: 'ephemeral',
        persistent: false,
        databaseConfigured: false,
        detail: 'persistence not initialized yet',
      };
}

export function getRepository(): BookRepository {
  if (!repository) {
    repository = new MemoryBookRepository();
    status = {
      mode: 'ephemeral',
      persistent: false,
      databaseConfigured: false,
      detail: 'DATABASE_URL is not set: desk state is in-memory only and is lost on restart',
    };
  }
  return repository;
}

export function getPersistenceStatus(): PersistenceStatus {
  return { ...status };
}

/**
 * Initialize persistence: pick the backend, run migrations (postgres mode),
 * and report the resulting status. Memoized — safe to call from every async
 * engine entry point. A configured-but-unreachable database does NOT fall
 * back silently: init fails loudly and the status says why, while the desk
 * keeps running ephemerally rather than pretending.
 */
export function initPersistence(): Promise<PersistenceStatus> {
  if (injected) return Promise.resolve(status);
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const url = databaseUrlFromEnv();
    if (!url) {
      repository = new MemoryBookRepository();
      status = {
        mode: 'ephemeral',
        persistent: false,
        databaseConfigured: false,
        detail: 'DATABASE_URL is not set: desk state is in-memory only and is lost on restart',
      };
      return status;
    }
    const pg = new PgBookRepository(url);
    try {
      await pg.migrate();
      const ok = await pg.healthcheck();
      if (!ok) throw new Error('healthcheck failed after migrations');
      repository = pg;
      status = {
        mode: 'postgres',
        persistent: true,
        databaseConfigured: true,
        detail: 'DATABASE_URL set: ledger is durable PostgreSQL; book hydrates from it on boot',
      };
    } catch (err: any) {
      repository = new MemoryBookRepository();
      status = {
        mode: 'ephemeral',
        persistent: false,
        databaseConfigured: true,
        detail: `DATABASE_URL is set but PostgreSQL is unavailable (${err?.message || String(err)}): running EPHEMERAL, state will be lost on restart`,
      };
      console.error('[db] persistence init failed, running ephemeral:', err?.message || err);
    }
    return status;
  })();
  return initPromise;
}

/** Enqueue one transactional write unit on the serialized chain. */
export function enqueuePersist(unit: (repo: BookRepository) => Promise<void>): void {
  const repo = getRepository();
  writeChain = writeChain.then(async () => {
    try {
      await unit(repo);
    } catch (err: any) {
      const message = err?.message || String(err);
      console.error('[db] write unit failed:', message);
      try {
        await repo.recordError('persistence', message);
      } catch {
        // The error sink itself failed (e.g. DB down) — the console line above
        // is the record; never let the sink break the chain.
      }
    }
  });
}

/** Resolve when every unit enqueued so far has finished (successfully or not). */
export function flushPersistence(): Promise<void> {
  return writeChain;
}
