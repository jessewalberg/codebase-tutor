import type { DatabaseSync } from "node:sqlite";
import type { SrsCard, SrsRepository } from "../store.js";

/**
 * SRS schedule cards. The retention unit (U11) owns the FSRS math; this
 * repository stores `state` as opaque JSON and only indexes/sorts on `dueAt`
 * (then `ease`) for the "due for review" query.
 */
export class SqliteSrsRepository implements SrsRepository {
  private readonly upsertStmt;
  private readonly getStmt;
  private readonly dueStmt;

  constructor(db: DatabaseSync) {
    this.upsertStmt = db.prepare(
      `INSERT INTO srs_card (card_id, due_at, ease, state) VALUES (?, ?, ?, ?)
       ON CONFLICT(card_id) DO UPDATE SET
         due_at = excluded.due_at,
         ease = excluded.ease,
         state = excluded.state`,
    );
    this.getStmt = db.prepare(`SELECT card_id, due_at, ease, state FROM srs_card WHERE card_id = ?`);
    this.dueStmt = db.prepare(
      `SELECT card_id, due_at, ease, state FROM srs_card WHERE due_at <= ? ORDER BY due_at, ease`,
    );
  }

  upsert(card: SrsCard): void {
    this.upsertStmt.run(card.cardId, card.dueAt, card.ease, JSON.stringify(card.state));
  }

  get(cardId: string): SrsCard | undefined {
    const row = this.getStmt.get(cardId);
    return row === undefined ? undefined : toSrsCard(row);
  }

  due(now: number): SrsCard[] {
    return this.dueStmt.all(now).map(toSrsCard);
  }
}

function toSrsCard(row: Record<string, unknown>): SrsCard {
  return {
    cardId: String(row["card_id"]),
    dueAt: Number(row["due_at"]),
    ease: Number(row["ease"]),
    state: JSON.parse(String(row["state"])) as unknown,
  };
}
