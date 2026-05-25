/**
 * Spaced-repetition deck (R12) — the support layer around {@link ./srs.js}.
 *
 * The deck seeds atomic vocab cards from the U6 glossary, surfaces the cards a
 * learner should review now, and applies + persists a review through the U2
 * Store. The Store keeps the schedule (`dueAt`, `ease`, opaque `state`); this
 * module owns the meaning of that opaque state (a serialized `ts-fsrs` card,
 * via `srs.js`).
 *
 * SRS is a *support* layer for the explanation loop, not the product — so the
 * deck is intentionally small: seed, find due, grade.
 */

import type { Store } from "../store/store.js";
import type { GlossaryTerm } from "../corpus/glossary.js";
import { newCardState, review, easeFor, type ReviewRating } from "./srs.js";

/**
 * A stable card id derived from a glossary term. Seeding is idempotent because
 * the same term always maps to the same id, and the Store upserts on `cardId`.
 *
 * The kind is included so a `domain` and a `project` term that happen to share
 * spelling do not collide.
 */
export function cardIdForTerm(term: GlossaryTerm): string {
  return `vocab:${term.kind}:${term.term}`;
}

/**
 * Seed one SRS card per glossary term. Idempotent: terms that already have a
 * card are skipped (their existing schedule is preserved), so re-seeding does
 * not duplicate cards or reset progress. Returns the number of NEW cards
 * created.
 *
 * Fresh cards are seeded due immediately (at `now`) so they enter the review
 * queue right away.
 */
export function seedDeck(terms: readonly GlossaryTerm[], store: Store, now: number): number {
  const at = new Date(now);
  let created = 0;

  for (const term of terms) {
    const cardId = cardIdForTerm(term);
    if (store.srs.get(cardId) !== undefined) {
      continue;
    }

    const state = newCardState(at);
    store.srs.upsert({
      cardId,
      dueAt: state.due.getTime(),
      ease: easeFor(state),
      state,
    });
    created += 1;
  }

  return created;
}

/**
 * Cards due for review at or before `now`, ordered for review (most-overdue,
 * hardest first). Ordering is delegated to the Store's `due` query, which sorts
 * by `dueAt` then `ease`.
 */
export function dueCards(store: Store, now: number) {
  return store.srs.due(now);
}

/** The persisted outcome of grading a card. */
export interface GradeResult {
  cardId: string;
  dueAt: number;
}

/**
 * Apply a review to a card and persist the new schedule. Throws if the card is
 * unknown (callers should `seedDeck` first, or only grade ids from
 * {@link dueCards}).
 */
export function gradeCard(
  store: Store,
  cardId: string,
  rating: ReviewRating,
  now: number,
): GradeResult {
  const existing = store.srs.get(cardId);
  if (existing === undefined) {
    throw new Error(`SRS card not found: ${cardId}`);
  }

  const { state, dueAt, ease } = review(existing.state, rating, new Date(now));
  store.srs.upsert({ cardId, dueAt, ease, state });

  return { cardId, dueAt };
}
