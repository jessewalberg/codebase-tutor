import { describe, it, expect } from "vitest";
import { createEmptyCard } from "ts-fsrs";
import { newCardState, review, type ReviewRating } from "../../src/retention/srs.js";

const NOW = new Date("2026-05-24T12:00:00.000Z");

function dueAfter(rating: ReviewRating): number {
  // A brand-new card, reviewed once at NOW with the given rating.
  const state = newCardState(NOW);
  return review(state, rating, NOW).dueAt;
}

describe("retention/srs — wrapper over ts-fsrs", () => {
  it('"again" reschedules sooner than "good" for the same card (happy path)', () => {
    const again = dueAfter("again");
    const good = dueAfter("good");

    // Lower (earlier) due time = scheduled sooner. We do not assert the exact
    // interval — that math is the library's responsibility.
    expect(again).toBeLessThan(good);
  });

  it('"again" < "hard" < "good" < "easy" by next due time (ordering of our rating mapping)', () => {
    const again = dueAfter("again");
    const hard = dueAfter("hard");
    const good = dueAfter("good");
    const easy = dueAfter("easy");

    expect(again).toBeLessThanOrEqual(hard);
    expect(hard).toBeLessThan(good);
    expect(good).toBeLessThanOrEqual(easy);
  });

  it("returns a dueAt strictly after `now` for a graded card", () => {
    const state = newCardState(NOW);
    const { dueAt } = review(state, "good", NOW);
    expect(dueAt).toBeGreaterThan(NOW.getTime());
  });

  it("re-hydrates a JSON-round-tripped opaque state into a valid ts-fsrs card", () => {
    const state = newCardState(NOW);
    const first = review(state, "good", NOW);

    // Simulate the Store persisting `state` as opaque JSON and reading it back.
    const persisted: unknown = JSON.parse(JSON.stringify(first.state));

    // The re-hydrated state must still drive a review without throwing and must
    // schedule forward from a later review time.
    const later = new Date(first.dueAt);
    const second = review(persisted, "good", later);

    expect(second.dueAt).toBeGreaterThan(first.dueAt);
  });

  it("derives an `ease` tiebreaker where harder cards sort sooner (lower ease)", () => {
    const state = newCardState(NOW);
    const againEase = review(state, "again", NOW).ease;
    const easyEase = review(state, "easy", NOW).ease;

    // Store contract: lower ease = harder = sooner. "again" is the hardest
    // grade, so it must yield a LOWER ease than "easy".
    expect(againEase).toBeLessThan(easyEase);
  });

  it("a freshly created card is due immediately (dueAt <= now)", () => {
    const state = newCardState(NOW);
    const { dueAt } = review(state, "good", NOW); // sanity: graded card has a fresh state too
    expect(typeof dueAt).toBe("number");
    // A never-reviewed empty card is due now or earlier.
    const empty = createEmptyCard(NOW);
    expect(empty.due.getTime()).toBeLessThanOrEqual(NOW.getTime());
  });
});
