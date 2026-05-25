import type { DatabaseSync } from "node:sqlite";
import type { NewWeakSpot, WeakSpotEntry, WeakSpotRepository } from "../store.js";

/** Weak-spot log: append-only entries that the interviewer resurfaces as interrupts. */
export class SqliteWeakSpotRepository implements WeakSpotRepository {
  private readonly insertStmt;
  private readonly getStmt;
  private readonly resolveStmt;

  constructor(private readonly db: DatabaseSync) {
    this.insertStmt = db.prepare(
      `INSERT INTO weak_spot (topic_id, reason, created_at, resolved) VALUES (?, ?, ?, 0)`,
    );
    this.getStmt = db.prepare(
      `SELECT id, topic_id, reason, created_at, resolved FROM weak_spot WHERE id = ?`,
    );
    this.resolveStmt = db.prepare(`UPDATE weak_spot SET resolved = 1 WHERE id = ?`);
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
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (opts.topicId !== undefined) {
      clauses.push("topic_id = ?");
      params.push(opts.topicId);
    }
    if (opts.includeResolved !== true) {
      clauses.push("resolved = 0");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const stmt = this.db.prepare(
      `SELECT id, topic_id, reason, created_at, resolved FROM weak_spot ${where} ORDER BY created_at, id`,
    );
    return stmt.all(...params).map(toWeakSpot);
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
