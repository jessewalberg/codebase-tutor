import type { DatabaseSync } from "node:sqlite";
import type { NewWeakSpot, WeakSpotEntry, WeakSpotRepository } from "../store.js";

const SELECT_COLS = "SELECT id, topic_id, reason, created_at, resolved FROM weak_spot";
const ORDER = "ORDER BY created_at, id";

/** Weak-spot log: append-only entries that the interviewer resurfaces as interrupts. */
export class SqliteWeakSpotRepository implements WeakSpotRepository {
  private readonly insertStmt;
  private readonly getStmt;
  private readonly resolveStmt;
  // The four `list` variants are a fixed, small set — prepare them ONCE in the
  // constructor rather than `db.prepare()` per call (statement caching).
  private readonly listAllStmt;
  private readonly listUnresolvedStmt;
  private readonly listByTopicStmt;
  private readonly listByTopicUnresolvedStmt;

  constructor(private readonly db: DatabaseSync) {
    this.insertStmt = db.prepare(
      `INSERT INTO weak_spot (topic_id, reason, created_at, resolved) VALUES (?, ?, ?, 0)`,
    );
    this.getStmt = db.prepare(`${SELECT_COLS} WHERE id = ?`);
    this.resolveStmt = db.prepare(`UPDATE weak_spot SET resolved = 1 WHERE id = ?`);

    this.listAllStmt = db.prepare(`${SELECT_COLS} ${ORDER}`);
    this.listUnresolvedStmt = db.prepare(`${SELECT_COLS} WHERE resolved = 0 ${ORDER}`);
    this.listByTopicStmt = db.prepare(`${SELECT_COLS} WHERE topic_id = ? ${ORDER}`);
    this.listByTopicUnresolvedStmt = db.prepare(
      `${SELECT_COLS} WHERE topic_id = ? AND resolved = 0 ${ORDER}`,
    );
  }

  add(entry: NewWeakSpot): WeakSpotEntry {
    const info = this.insertStmt.run(entry.topicId, entry.reason, entry.createdAt);
    const id = Number(info.lastInsertRowid);
    const row = this.getStmt.get(id);
    if (row === undefined) {
      throw new Error(`weak_spot insert did not yield a row for id ${id}`);
    }
    return toWeakSpot(row);
  }

  list(opts: { topicId?: string; includeResolved?: boolean } = {}): WeakSpotEntry[] {
    const includeResolved = opts.includeResolved === true;
    const rows =
      opts.topicId !== undefined
        ? includeResolved
          ? this.listByTopicStmt.all(opts.topicId)
          : this.listByTopicUnresolvedStmt.all(opts.topicId)
        : includeResolved
          ? this.listAllStmt.all()
          : this.listUnresolvedStmt.all();
    return rows.map(toWeakSpot);
  }

  resolve(id: number): void {
    this.resolveStmt.run(id);
  }
}

function toWeakSpot(row: Record<string, unknown>): WeakSpotEntry {
  return {
    id: Number(row["id"]),
    topicId: String(row["topic_id"]),
    reason: String(row["reason"]),
    createdAt: Number(row["created_at"]),
    resolved: Number(row["resolved"]) !== 0,
  };
}
