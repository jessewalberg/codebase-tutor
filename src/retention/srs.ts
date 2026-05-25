/**
 * Retention scheduling (R12) — a thin wrapper over `ts-fsrs`.
 *
 * This module owns the *meaning* of the opaque `state` blob the U2 Store
 * persists per SRS card (`SrsCard.state`): it is a serialized `ts-fsrs` {@link Card}.
 * Everything FSRS-specific (ratings, scheduling math, card shape) is confined
 * here so the rest of the system depends only on a small, stable surface:
 * `newCardState`, `review`, and the {@link ReviewRating} labels.
 *
 * Default `ts-fsrs` parameters are used deliberately — the per-user parameter
 * optimizer / training loop is explicitly deferred (see the plan's Follow-Up
 * Work). We never tune `w`, retention, or steps here.
 *
 * The scheduling correctness of FSRS itself is the library's responsibility and
 * is NOT re-tested by this unit; the tests cover our wrapper, persistence
 * round-trip, and due-ordering.
 */

import {
  fsrs,
  createEmptyCard,
  Rating,
  type Card,
  type CardInput,
  type Grade,
  type DateInput,
} from "ts-fsrs";

/**
 * The grades a learner can give a card. These map onto the `ts-fsrs` {@link Rating}
 * grades (excluding the `Manual` rating, which is not a learner action).
 */
export type ReviewRating = "again" | "hard" | "good" | "easy";

const RATING_BY_LABEL: Readonly<Record<ReviewRating, Grade>> = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy,
};

/**
 * The opaque card state persisted in {@link SrsCard.state}. It is the serialized
 * `ts-fsrs` card; after a JSON round-trip its `Date` fields arrive as strings,
 * which is why we re-hydrate through {@link toCardInput} before handing it to the
 * scheduler (`ts-fsrs` accepts {@link CardInput} whose date fields are `DateInput`).
 */
export type SrsCardState = Card;

/** The scheduler instance, built once with DEFAULT parameters (no optimizer). */
const scheduler = fsrs();

/** Create the initial state for a brand-new card, due immediately at `now`. */
export function newCardState(now: Date): SrsCardState {
  return createEmptyCard(now);
}

/**
 * The due-ordering `ease` tiebreaker for a given card state, in the Store's
 * convention (lower = harder = sooner). Use this for both seeded and graded
 * cards so the Store's tie-ordering stays consistent.
 */
export function easeFor(state: SrsCardState): number {
  return difficultyToEase(state.difficulty);
}

/**
 * Re-hydrate a possibly JSON-round-tripped opaque state into a `ts-fsrs`
 * {@link CardInput}. `ts-fsrs` coerces the `DateInput` fields (string | number |
 * Date) back into `Date`s internally, so we pass the persisted values through
 * without manual `new Date(...)` juggling.
 */
function toCardInput(state: SrsCardState): CardInput {
  return {
    due: state.due as unknown as DateInput,
    stability: state.stability,
    difficulty: state.difficulty,
    elapsed_days: state.elapsed_days,
    scheduled_days: state.scheduled_days,
    learning_steps: state.learning_steps,
    reps: state.reps,
    lapses: state.lapses,
    state: state.state,
    ...(state.last_review === undefined
      ? {}
      : { last_review: state.last_review as unknown as DateInput }),
  };
}

/** The result of applying a review: the next opaque state and its due timestamp. */
export interface ReviewResult {
  /** The next opaque card state to persist (`ts-fsrs` {@link Card}). */
  state: SrsCardState;
  /** Epoch milliseconds the card is next due. */
  dueAt: number;
  /**
   * A due-ordering tiebreaker the Store sorts on (lower = harder = sooner,
   * per the {@link SrsCard.ease} contract). FSRS difficulty runs 1..10 with
   * *higher* = harder, so we invert it: harder cards get a lower `ease` and
   * thus surface first among equal due times.
   */
  ease: number;
}

/** FSRS difficulty is bounded to 1..10; invert so harder => lower ease. */
const MAX_DIFFICULTY = 10;
function difficultyToEase(difficulty: number): number {
  return MAX_DIFFICULTY - difficulty;
}

/** Thrown when a persisted SRS state blob is not a usable `ts-fsrs` card. */
export class SrsStateCorruptError extends Error {
  constructor(detail: string) {
    super(`SRS state corrupt: ${detail}`);
    this.name = "SrsStateCorruptError";
  }
}

/**
 * Structural guard for a persisted SRS card blob. The Store treats `state` as
 * opaque JSON; before ts-fsrs sees it we verify it carries the numeric scheduler
 * fields it requires (and a coercible `due`). A `Date` field arrives as a string
 * after a JSON round-trip, so `due`/`last_review` are checked as string|number|
 * Date, while the scheduling numerics must be present and finite.
 */
export function isSrsCardState(value: unknown): value is SrsCardState {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;

  const isCoercibleDate = (v: unknown): boolean =>
    typeof v === "string" || typeof v === "number" || v instanceof Date;
  const isFiniteNum = (v: unknown): v is number =>
    typeof v === "number" && Number.isFinite(v);

  if (!isCoercibleDate(c["due"])) return false;
  for (const key of [
    "stability",
    "difficulty",
    "elapsed_days",
    "scheduled_days",
    "reps",
    "lapses",
    "state",
  ] as const) {
    if (!isFiniteNum(c[key])) return false;
  }
  // last_review is optional, but when present must be a coercible date.
  if (c["last_review"] !== undefined && !isCoercibleDate(c["last_review"])) {
    return false;
  }
  return true;
}

/**
 * Apply a single review to a card state and return the next state + due date,
 * using DEFAULT `ts-fsrs` parameters.
 *
 * `state` may be a fresh {@link SrsCardState} or an opaque blob just read back
 * from the Store (`unknown`); it is GUARDED ({@link isSrsCardState}) and then
 * re-hydrated before scheduling. A corrupt blob throws {@link SrsStateCorruptError}
 * with a clear message rather than letting ts-fsrs fail with an opaque internal
 * error (or silently produce garbage).
 */
export function review(state: unknown, rating: ReviewRating, now: Date): ReviewResult {
  if (!isSrsCardState(state)) {
    throw new SrsStateCorruptError(
      "persisted card state is missing required ts-fsrs fields",
    );
  }
  const grade = RATING_BY_LABEL[rating];
  const input = toCardInput(state);
  const { card } = scheduler.next(input, now, grade);

  return {
    state: card,
    dueAt: card.due.getTime(),
    ease: difficultyToEase(card.difficulty),
  };
}
