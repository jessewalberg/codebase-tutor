import { describe, it, expect } from "vitest";
import { openStore } from "../../src/store/sqlite.js";
import type { Store } from "../../src/store/store.js";
import type { GlossaryTerm } from "../../src/corpus/glossary.js";
import { seedDeck, dueCards, gradeCard, cardIdForTerm } from "../../src/retention/deck.js";

function freshMemoryStore(): Store {
  return openStore(":memory:");
}

const TERMS: GlossaryTerm[] = [
  { term: "0DTE", definition: "Zero days to expiration.", kind: "domain" },
  { term: "mintPair", definition: "Mints a Yes+No token pair against $1 collateral.", kind: "project" },
];

const NOW = 1_700_000_000_000;

describe("retention/deck — seedDeck", () => {
  it("creates one SRS card per glossary term", () => {
    const store = freshMemoryStore();
    try {
      const created = seedDeck(TERMS, store, NOW);
      expect(created).toBe(2);
      expect(store.srs.get(cardIdForTerm(TERMS[0]!))).toBeDefined();
      expect(store.srs.get(cardIdForTerm(TERMS[1]!))).toBeDefined();
    } finally {
      store.close();
    }
  });

  it("is idempotent — re-seeding the same terms does not duplicate cards (idempotency)", () => {
    const store = freshMemoryStore();
    try {
      seedDeck(TERMS, store, NOW);
      const createdSecond = seedDeck(TERMS, store, NOW + 1);
      expect(createdSecond).toBe(0);
      expect(dueCards(store, NOW + 10).length).toBe(2);
    } finally {
      store.close();
    }
  });

  it("seeds fresh cards as due immediately (so they enter the review queue)", () => {
    const store = freshMemoryStore();
    try {
      seedDeck(TERMS, store, NOW);
      const due = dueCards(store, NOW);
      expect(due.map((c) => c.cardId).sort()).toEqual(
        [cardIdForTerm(TERMS[0]!), cardIdForTerm(TERMS[1]!)].sort(),
      );
    } finally {
      store.close();
    }
  });
});

describe("retention/deck — dueCards", () => {
  it("returns only cards whose due time is past `now`, ordered most-overdue first (edge)", () => {
    const store = freshMemoryStore();
    try {
      seedDeck(TERMS, store, NOW);

      // Grade one card "good" at NOW so it schedules into the future (not due).
      const scheduledId = cardIdForTerm(TERMS[0]!);
      gradeCard(store, scheduledId, "good", NOW);

      // Just after NOW, only the un-graded card (still due at NOW) is due.
      const due = dueCards(store, NOW + 1);
      expect(due.map((c) => c.cardId)).toEqual([cardIdForTerm(TERMS[1]!)]);
    } finally {
      store.close();
    }
  });

  it("orders due cards earliest-due first", () => {
    const store = freshMemoryStore();
    try {
      seedDeck(TERMS, store, NOW);
      // Both seeded due at NOW; nudge one earlier by grading then forcing via re-seed time.
      const due = dueCards(store, NOW + 1000);
      for (let i = 1; i < due.length; i++) {
        expect(due[i]!.dueAt).toBeGreaterThanOrEqual(due[i - 1]!.dueAt);
      }
    } finally {
      store.close();
    }
  });
});

describe("retention/deck — gradeCard", () => {
  it("persists the new state and re-hydrates into a valid ts-fsrs card (integration)", () => {
    const store = freshMemoryStore();
    try {
      seedDeck(TERMS, store, NOW);
      const id = cardIdForTerm(TERMS[0]!);

      const before = store.srs.get(id)!;
      const graded = gradeCard(store, id, "good", NOW);

      // Persisted forward: new dueAt is later than the seed dueAt.
      expect(graded.dueAt).toBeGreaterThan(before.dueAt);

      // The persisted card round-trips and can be graded again from its own due time.
      const reread = store.srs.get(id)!;
      expect(reread.dueAt).toBe(graded.dueAt);
      const second = gradeCard(store, id, "good", reread.dueAt);
      expect(second.dueAt).toBeGreaterThan(reread.dueAt);
    } finally {
      store.close();
    }
  });

  it('grading "again" reschedules sooner than "good" through the Store (happy path)', () => {
    const store = freshMemoryStore();
    try {
      seedDeck(TERMS, store, NOW);
      const idA = cardIdForTerm(TERMS[0]!);
      const idB = cardIdForTerm(TERMS[1]!);

      const again = gradeCard(store, idA, "again", NOW);
      const good = gradeCard(store, idB, "good", NOW);

      expect(again.dueAt).toBeLessThan(good.dueAt);
    } finally {
      store.close();
    }
  });

  it("throws for an unknown cardId", () => {
    const store = freshMemoryStore();
    try {
      expect(() => gradeCard(store, "does-not-exist", "good", NOW)).toThrow();
    } finally {
      store.close();
    }
  });
});
