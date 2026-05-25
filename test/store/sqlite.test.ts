import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../../src/store/sqlite.js";
import type { Store } from "../../src/store/store.js";

function freshMemoryStore(): Store {
  return openStore(":memory:");
}

describe("SqliteStore — weak-spot log", () => {
  it("writes then reads back a weak-spot entry (happy path)", () => {
    const store = freshMemoryStore();
    try {
      const created = store.weakSpots.add({
        topicId: "vault-invariant",
        reason: "could not explain $1 collateral backing",
        createdAt: 1_700_000_000_000,
      });

      expect(created.id).toBeGreaterThan(0);
      expect(created.resolved).toBe(false);

      const all = store.weakSpots.list();
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({
        topicId: "vault-invariant",
        reason: "could not explain $1 collateral backing",
        createdAt: 1_700_000_000_000,
        resolved: false,
      });
    } finally {
      store.close();
    }
  });

  it("filters by topic and excludes resolved entries by default", () => {
    const store = freshMemoryStore();
    try {
      const a = store.weakSpots.add({ topicId: "t1", reason: "r1", createdAt: 1 });
      store.weakSpots.add({ topicId: "t2", reason: "r2", createdAt: 2 });
      store.weakSpots.resolve(a.id);

      expect(store.weakSpots.list({ topicId: "t1" })).toHaveLength(0);
      expect(store.weakSpots.list({ topicId: "t1", includeResolved: true })).toHaveLength(1);
      expect(store.weakSpots.list()).toHaveLength(1); // only the unresolved t2
    } finally {
      store.close();
    }
  });
});

describe("SqliteStore — SRS due query", () => {
  it("returns topics due for review ordered by due then ease (happy path)", () => {
    const store = freshMemoryStore();
    try {
      // Not yet due.
      store.srs.upsert({ cardId: "future", dueAt: 5_000, ease: 1, state: { reps: 0 } });
      // Due, same dueAt — harder (lower ease) should sort first.
      store.srs.upsert({ cardId: "due-easy", dueAt: 1_000, ease: 3, state: { reps: 2 } });
      store.srs.upsert({ cardId: "due-hard", dueAt: 1_000, ease: 1, state: { reps: 5 } });
      // Most overdue should sort before the equal-dueAt pair.
      store.srs.upsert({ cardId: "overdue", dueAt: 500, ease: 9, state: { reps: 1 } });

      const due = store.srs.due(2_000);
      expect(due.map((c) => c.cardId)).toEqual(["overdue", "due-hard", "due-easy"]);
    } finally {
      store.close();
    }
  });
});

describe("SqliteStore — corpus delete", () => {
  it("removes a row by id; deleting an absent id is a no-op", () => {
    const store = freshMemoryStore();
    try {
      store.corpus.upsert({ id: "x", title: "doc", kind: "qa" });
      expect(store.corpus.get("x")).toBeDefined();
      store.corpus.delete("x");
      expect(store.corpus.get("x")).toBeUndefined();
      // No-op for an absent id.
      expect(() => store.corpus.delete("never-existed")).not.toThrow();
    } finally {
      store.close();
    }
  });
});

describe("SqliteStore — transaction", () => {
  it("commits all writes on a normal return", () => {
    const store = freshMemoryStore();
    try {
      const out = store.transaction(() => {
        store.corpus.upsert({ id: "a", title: "A", kind: "topic" });
        store.corpus.upsert({ id: "b", title: "B", kind: "topic" });
        return 2;
      });
      expect(out).toBe(2);
      expect(store.corpus.get("a")).toBeDefined();
      expect(store.corpus.get("b")).toBeDefined();
    } finally {
      store.close();
    }
  });

  it("rolls back ALL writes when the body throws (atomicity)", () => {
    const store = freshMemoryStore();
    try {
      expect(() =>
        store.transaction(() => {
          store.corpus.upsert({ id: "a", title: "A", kind: "topic" });
          throw new Error("boom");
        }),
      ).toThrow("boom");
      // The first write must NOT have committed.
      expect(store.corpus.get("a")).toBeUndefined();
    } finally {
      store.close();
    }
  });
});

describe("SqliteStore — migrations", () => {
  it("runs migrations idempotently; re-opening a file DB is a no-op", () => {
    const dir = mkdtempSync(join(tmpdir(), "tutor-store-"));
    const dbPath = join(dir, "target.db");
    try {
      const first = openStore(dbPath);
      first.corpus.upsert({ id: "c1", title: "Topic One", kind: "topic" });
      first.close();

      // Re-open: migrations must not error and must not drop existing data.
      const second = openStore(dbPath);
      expect(second.corpus.get("c1")).toMatchObject({ id: "c1", title: "Topic One" });
      // Idempotent re-open does not duplicate rows.
      expect(second.corpus.list()).toHaveLength(1);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("SqliteStore — in-memory store satisfies the port (integration)", () => {
  it("round-trips all five entity types", () => {
    const store: Store = freshMemoryStore();
    try {
      // 1. Corpus item.
      store.corpus.upsert({ id: "topic-1", title: "$1 invariant", kind: "topic" });
      expect(store.corpus.get("topic-1")).toMatchObject({
        id: "topic-1",
        title: "$1 invariant",
        kind: "topic",
      });

      // 2. Learner profile (single row per target).
      store.profile.upsert({ targetId: "meridian", displayName: "Jesse", createdAt: 42 });
      expect(store.profile.get("meridian")).toMatchObject({
        targetId: "meridian",
        displayName: "Jesse",
        createdAt: 42,
      });
      // Upsert overwrites the single row rather than inserting a duplicate.
      store.profile.upsert({ targetId: "meridian", displayName: "JW", createdAt: 99 });
      expect(store.profile.get("meridian")?.displayName).toBe("JW");

      // 3. Weak-spot entry.
      const ws = store.weakSpots.add({ topicId: "topic-1", reason: "shaky", createdAt: 7 });
      expect(store.weakSpots.list({ topicId: "topic-1" })[0]?.id).toBe(ws.id);

      // 4. Readiness.
      store.readiness.upsert({
        topicId: "topic-1",
        score: 0.8,
        status: "shaky",
        updatedAt: 7,
      });
      expect(store.readiness.get("topic-1")).toMatchObject({ score: 0.8, status: "shaky" });
      expect(store.readiness.list()).toHaveLength(1);

      // 5. SRS card (opaque JSON state round-trips).
      const state = { stability: 1.23, difficulty: 4.5, reps: 3 };
      store.srs.upsert({ cardId: "topic-1", dueAt: 100, ease: 2, state });
      const card = store.srs.get("topic-1");
      expect(card?.dueAt).toBe(100);
      expect(card?.state).toEqual(state);
    } finally {
      store.close();
    }
  });
});
