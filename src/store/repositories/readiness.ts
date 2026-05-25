import type { DatabaseSync } from "node:sqlite";
import type { Readiness, ReadinessRepository, ReadinessStatus } from "../store.js";

/** Per-topic readiness; one row per topic, upsert on conflict. */
export class SqliteReadinessRepository implements ReadinessRepository {
  private readonly upsertStmt;
  private readonly getStmt;
  private readonly listStmt;

  constructor(db: DatabaseSync) {
    this.upsertStmt = db.prepare(
      `INSERT INTO readiness (topic_id, score, status, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(topic_id) DO UPDATE SET
         score = excluded.score,
         status = excluded.status,
         updated_at = excluded.updated_at`,
    );
    this.getStmt = db.prepare(
      `SELECT topic_id, score, status, updated_at FROM readiness WHERE topic_id = ?`,
    );
    this.listStmt = db.prepare(
      `SELECT topic_id, score, status, updated_at FROM readiness ORDER BY topic_id`,
    );
  }

  upsert(readiness: Readiness): void {
    this.upsertStmt.run(
      readiness.topicId,
      readiness.score,
      readiness.status,
      readiness.updatedAt,
    );
  }

  get(topicId: string): Readiness | undefined {
    const row = this.getStmt.get(topicId);
    return row === undefined ? undefined : toReadiness(row);
  }

  list(): Readiness[] {
    return this.listStmt.all().map(toReadiness);
  }
}

function toReadiness(row: Record<string, unknown>): Readiness {
  return {
    topicId: String(row["topic_id"]),
    score: Number(row["score"]),
    status: String(row["status"]) as ReadinessStatus,
    updatedAt: Number(row["updated_at"]),
  };
}
