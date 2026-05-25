import type { DatabaseSync } from "node:sqlite";
import type { LearnerProfile, ProfileRepository } from "../store.js";

/** Single learner profile per target; upsert overwrites the one row. */
export class SqliteProfileRepository implements ProfileRepository {
  private readonly upsertStmt;
  private readonly getStmt;

  constructor(db: DatabaseSync) {
    this.upsertStmt = db.prepare(
      `INSERT INTO learner_profile (target_id, display_name, created_at) VALUES (?, ?, ?)
       ON CONFLICT(target_id) DO UPDATE SET
         display_name = excluded.display_name,
         created_at = excluded.created_at`,
    );
    this.getStmt = db.prepare(
      `SELECT target_id, display_name, created_at FROM learner_profile WHERE target_id = ?`,
    );
  }

  upsert(profile: LearnerProfile): void {
    this.upsertStmt.run(profile.targetId, profile.displayName, profile.createdAt);
  }

  get(targetId: string): LearnerProfile | undefined {
    const row = this.getStmt.get(targetId);
    if (row === undefined) return undefined;
    return {
      targetId: String(row["target_id"]),
      displayName: String(row["display_name"]),
      createdAt: Number(row["created_at"]),
    };
  }
}
