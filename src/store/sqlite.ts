import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import type { Store } from "./store.js";
import { migrate } from "./schema.js";
import { SqliteCorpusRepository } from "./repositories/corpus.js";
import { SqliteProfileRepository } from "./repositories/profile.js";
import { SqliteWeakSpotRepository } from "./repositories/weak-spot.js";
import { SqliteReadinessRepository } from "./repositories/readiness.js";
import { SqliteSrsRepository } from "./repositories/srs.js";

/**
 * The `node:sqlite` implementation of the {@link Store} port. The driver is kept
 * entirely inside this module (and the repositories it owns) so it can be
 * swapped without touching callers — callers depend only on the {@link Store}
 * interface from `store.js`.
 */
class SqliteStore implements Store {
  readonly corpus: SqliteCorpusRepository;
  readonly profile: SqliteProfileRepository;
  readonly weakSpots: SqliteWeakSpotRepository;
  readonly readiness: SqliteReadinessRepository;
  readonly srs: SqliteSrsRepository;

  constructor(private readonly db: DatabaseSync) {
    migrate(db);
    this.corpus = new SqliteCorpusRepository(db);
    this.profile = new SqliteProfileRepository(db);
    this.weakSpots = new SqliteWeakSpotRepository(db);
    this.readiness = new SqliteReadinessRepository(db);
    this.srs = new SqliteSrsRepository(db);
  }

  /**
   * Run `fn` inside a `BEGIN … COMMIT` transaction; roll back on any throw and
   * re-raise. Keeps multi-step persistence atomic (e.g. corpus + SRS deck) so a
   * failure never leaves a half-written DB. Not re-entrant.
   */
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Load the `node:sqlite` builtin at runtime via `createRequire`. The driver is
 * an experimental builtin that some bundlers/test transformers mis-resolve when
 * they see a static `import ... from "node:sqlite"` (they strip the `node:`
 * scheme); requiring the literal specifier at call time sidesteps that and keeps
 * the driver fully behind this port. Type-only `import type` above gives us the
 * `DatabaseSync` type without emitting a static import.
 */
type DatabaseSyncCtor = new (path: string) => DatabaseSync;
function loadDriver(): { DatabaseSync: DatabaseSyncCtor } {
  const require = createRequire(import.meta.url);
  return require("node:sqlite") as { DatabaseSync: DatabaseSyncCtor };
}

/**
 * Open (and migrate) a {@link Store} at `path`. Use a file path for a per-target
 * DB, or `":memory:"` for an ephemeral store usable as a test double. Migrations
 * run idempotently on every open, so re-opening an existing file is a no-op.
 */
export function openStore(path: string): Store {
  const { DatabaseSync } = loadDriver();
  return new SqliteStore(new DatabaseSync(path));
}
