import { describe, it, expect } from "vitest";
import { buildProgressView } from "../../src/readiness/progress.js";
import { openStore } from "../../src/store/sqlite.js";
import type { Readiness } from "../../src/store/store.js";

function readiness(topicId: string, status: Readiness["status"], score: number): Readiness {
  return { topicId, status, score, updatedAt: 1_700_000_000_000 };
}

describe("buildProgressView — per-topic status + aggregate (R11 happy path)", () => {
  it("renders each readiness row's status and score, plus an aggregate", () => {
    const store = openStore(":memory:");
    store.readiness.upsert(readiness("alpha", "mastered", 1));
    store.readiness.upsert(readiness("beta", "shaky", 0.3));

    const view = buildProgressView(store);
    store.close();

    expect(view.perTopic).toHaveLength(2);
    const byTopic = new Map(view.perTopic.map((t) => [t.topic, t]));
    expect(byTopic.get("alpha")).toMatchObject({ status: "mastered", score: 1 });
    expect(byTopic.get("beta")).toMatchObject({ status: "shaky", score: 0.3 });

    // Aggregate is a 0..1 readiness signal reflecting the mix.
    expect(view.aggregate).toBeGreaterThan(0);
    expect(view.aggregate).toBeLessThanOrEqual(1);
    // examUnlocked is surfaced on the view too.
    expect(view.examUnlocked).toBe(false);
  });

  it("unseen topics are reflected but excluded from the seen aggregate", () => {
    const store = openStore(":memory:");
    store.readiness.upsert(readiness("alpha", "mastered", 1));
    store.readiness.upsert(readiness("ghost", "unseen", 0));

    const view = buildProgressView(store);
    store.close();

    expect(view.perTopic.map((t) => t.topic).sort()).toEqual(["alpha", "ghost"]);
    // Aggregate over SEEN topics only → a single mastered topic dominates, not
    // dragged to 0.5 by the unseen one.
    expect(view.aggregate).toBe(1);
    // Among seen topics all are mastered → exam unlocked.
    expect(view.examUnlocked).toBe(true);
  });
});

describe("buildProgressView — weak topics for navigation (R10/R11 integration)", () => {
  it("lists unresolved weak-spot topics (de-duplicated) read from the Store", () => {
    const store = openStore(":memory:");
    store.readiness.upsert(readiness("alpha", "mastered", 1));
    store.readiness.upsert(readiness("beta", "shaky", 0.3));
    store.readiness.upsert(readiness("gamma", "shaky", 0.2));

    // beta failed twice (two weak-spot rows), gamma once; alpha is clean.
    store.weakSpots.add({ topicId: "beta", reason: "exhausted", createdAt: 1 });
    store.weakSpots.add({ topicId: "beta", reason: "dont-know", createdAt: 2 });
    store.weakSpots.add({ topicId: "gamma", reason: "exhausted", createdAt: 3 });

    const view = buildProgressView(store);
    store.close();

    // Weak topics are the distinct unresolved weak-spot topic ids.
    expect(view.weakTopics.sort()).toEqual(["beta", "gamma"]);
    expect(view.weakTopics).not.toContain("alpha");
  });

  it("a resolved weak spot drops out of weakTopics", () => {
    const store = openStore(":memory:");
    const entry = store.weakSpots.add({ topicId: "beta", reason: "exhausted", createdAt: 1 });
    store.weakSpots.resolve(entry.id);

    const view = buildProgressView(store);
    store.close();

    expect(view.weakTopics).not.toContain("beta");
  });

  it("an empty store yields an empty view with a zero aggregate and locked exam", () => {
    const store = openStore(":memory:");
    const view = buildProgressView(store);
    store.close();

    expect(view.perTopic).toEqual([]);
    expect(view.weakTopics).toEqual([]);
    expect(view.aggregate).toBe(0);
    expect(view.examUnlocked).toBe(false);
  });
});
