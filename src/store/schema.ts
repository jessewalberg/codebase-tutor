import type { DatabaseSync } from "node:sqlite";

/**
 * Idempotent schema migration. Every statement is `CREATE ... IF NOT EXISTS`, so
 * running it on a fresh DB initialises it and running it again on an existing DB
 * is a no-op (no error, no duplicate tables). Called once per {@link Store} open.
 *
 * Booleans are stored as `INTEGER` (0/1); timestamps as `INTEGER` epoch ms;
 * opaque SRS state as a JSON `TEXT` column the retention unit owns.
 */
const DDL = `
CREATE TABLE IF NOT EXISTS corpus_item (
  id    TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learner_profile (
  target_id    TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS weak_spot (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  topic_id   TEXT NOT NULL,
  reason     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved   INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_weak_spot_topic ON weak_spot (topic_id);

CREATE TABLE IF NOT EXISTS readiness (
  topic_id   TEXT PRIMARY KEY,
  score      REAL NOT NULL,
  status     TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS srs_card (
  card_id TEXT PRIMARY KEY,
  due_at  INTEGER NOT NULL,
  ease    REAL NOT NULL,
  state   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_srs_due ON srs_card (due_at, ease);
`;

export function migrate(db: DatabaseSync): void {
  db.exec(DDL);
}
