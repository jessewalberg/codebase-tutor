import type { DatabaseSync } from "node:sqlite";
import type { CorpusItem, CorpusKind, CorpusRepository } from "../store.js";

/** Prepared-statement-backed corpus repository (no ORM). */
export class SqliteCorpusRepository implements CorpusRepository {
  private readonly upsertStmt;
  private readonly getStmt;
  private readonly listStmt;
  private readonly deleteStmt;

  constructor(db: DatabaseSync) {
    this.upsertStmt = db.prepare(
      `INSERT INTO corpus_item (id, title, kind) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, kind = excluded.kind`,
    );
    this.getStmt = db.prepare(`SELECT id, title, kind FROM corpus_item WHERE id = ?`);
    this.listStmt = db.prepare(`SELECT id, title, kind FROM corpus_item ORDER BY id`);
    this.deleteStmt = db.prepare(`DELETE FROM corpus_item WHERE id = ?`);
  }

  upsert(item: CorpusItem): void {
    this.upsertStmt.run(item.id, item.title, item.kind);
  }

  get(id: string): CorpusItem | undefined {
    const row = this.getStmt.get(id);
    return row === undefined ? undefined : toCorpusItem(row);
  }

  list(): CorpusItem[] {
    return this.listStmt.all().map(toCorpusItem);
  }

  delete(id: string): void {
    this.deleteStmt.run(id);
  }
}

function toCorpusItem(row: Record<string, unknown>): CorpusItem {
  return {
    id: String(row["id"]),
    title: String(row["title"]),
    kind: String(row["kind"]) as CorpusKind,
  };
}
