import { describe, it, expect } from "vitest";
import { runSession, PAUSE_TOKEN, type SessionDeps, type SessionIO } from "../../src/interviewer/session.js";
import { openStore } from "../../src/store/sqlite.js";
import { gateProvider, type GatedProvider } from "../../src/safety/egress-gate.js";
import { GitleaksScanner, type ScannerExec } from "../../src/safety/secret-scan.js";
import { FakeProvider } from "../../src/llm/fake.js";
import type { Store } from "../../src/store/store.js";
import type { Rubric } from "../../src/rubric/types.js";
import type { ExpeditionStop } from "../../src/ingest/expedition-order.js";

/** A scanner that finds nothing (fixtures carry no secrets). */
function execNoFindings(): ScannerExec {
  return async () => [];
}

/** A gate-wrapped grader that returns the given per-element verdicts for EVERY call. */
function gatedGrader(verdicts: { elementId: number; status: "present" | "missing" | "wrong" }[]): GatedProvider {
  const inner = new FakeProvider("openai-fake", { structuredRaw: JSON.stringify({ verdicts }) });
  return gateProvider(inner, { scanner: new GitleaksScanner(execNoFindings()) });
}

/** Scripted IO: pops canned answers in order; records everything printed. */
function scriptedIO(answers: string[]): SessionIO & { prints: string[] } {
  const queue = [...answers];
  const prints: string[] = [];
  return {
    prints,
    async ask(prompt: string): Promise<string> {
      prints.push(prompt);
      if (queue.length === 0) return PAUSE_TOKEN;
      return queue.shift()!;
    },
    print(msg: string): void {
      prints.push(msg);
    },
  };
}

function topicRubric(topic: string): Rubric {
  return {
    topic,
    elements: [
      {
        claim: `${topic}: the load-bearing behavior holds.`,
        kind: "behavior",
        citation: { file: "src/x.rs", symbol: "f" },
        tier: "grounded",
      },
    ],
  };
}

/** Two expedition stops mapped to topic ids "alpha" then "beta". */
function expedition(): ExpeditionStop[] {
  return [
    { kind: "doc", file: "alpha", symbols: [], reason: "foundational-doc", priority: 1000 },
    { kind: "code", file: "beta", symbols: [], reason: "domain-concept", priority: 500 },
  ];
}

function baseDeps(io: SessionIO, store: Store, grader: GatedProvider, overrides: Partial<SessionDeps> = {}): SessionDeps {
  return {
    store,
    grader,
    io,
    expedition: expedition(),
    rubrics: new Map([
      ["alpha", topicRubric("alpha")],
      ["beta", topicRubric("beta")],
    ]),
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

describe("runSession — closed-book declaration + terse non-affirming voice (R17, R9)", () => {
  it("declares the closed-book honor boundary before asking anything", async () => {
    const io = scriptedIO(["the load-bearing behavior holds"]);
    const store = openStore(":memory:");
    const deps = baseDeps(io, store, gatedGrader([{ elementId: 0, status: "present" }]), { maxTopics: 1 });
    await runSession(deps);
    store.close();
    const head = io.prints.join("\n").toLowerCase();
    expect(head).toMatch(/closed[- ]book/);
  });

  it("asks one-sentence questions with no affirmation prefix and never restates the answer (voice)", async () => {
    const io = scriptedIO(["alpha load-bearing behavior holds because of the vault rule"]);
    const store = openStore(":memory:");
    const deps = baseDeps(io, store, gatedGrader([{ elementId: 0, status: "present" }]), { maxTopics: 1 });
    await runSession(deps);
    store.close();

    // Find the prompt strings the learner saw via `ask` — none should affirm or echo the answer.
    const questions = io.prints.filter((p) => p.trim().endsWith("?"));
    expect(questions.length).toBeGreaterThan(0);
    for (const q of questions) {
      expect(q.toLowerCase()).not.toMatch(/^(great|good|correct|nice|well done|exactly|right)\b/);
      // It must not restate the learner's distinctive phrase back at them.
      expect(q.toLowerCase()).not.toContain("vault rule");
      // One-sentence: exactly one terminal punctuation mark.
      expect((q.match(/[.?!]/g) ?? []).length).toBe(1);
    }
  });
});

describe("runSession — weak-spot interrupt before new material (AE3)", () => {
  it("resurfaces a topic failed last session as an INTERRUPT before the first expedition topic", async () => {
    const store = openStore(":memory:");
    // "beta" failed in a prior session — it is the SECOND expedition stop, but
    // as a weak spot it must be asked FIRST, before "alpha".
    store.weakSpots.add({ topicId: "beta", reason: "incomplete last session", createdAt: 1 });

    const io = scriptedIO(["beta answer", "alpha answer"]);
    const deps = baseDeps(io, store, gatedGrader([{ elementId: 0, status: "present" }]), { maxTopics: 2 });
    const result = await runSession(deps);
    store.close();

    // The first topic actually asked is the weak-spot interrupt "beta".
    expect(result.askedOrder[0]).toBe("beta");
    expect(result.askedOrder[1]).toBe("alpha");
    // And the interrupt is announced as such in the transcript.
    expect(io.prints.join("\n").toLowerCase()).toMatch(/weak spot|revisit|interrupt/);
  });
});

describe("runSession — bounded follow-ups, reveal, weak-spot marking (AE8)", () => {
  it("exhausts the follow-up budget without a complete answer → reveals + marks weak (AE8)", async () => {
    const store = openStore(":memory:");
    // The grader holds element 0 MISSING on every attempt → never completes.
    const io = scriptedIO(["vague", "still vague", "yet more vague", "and more"]);
    const deps = baseDeps(io, store, gatedGrader([{ elementId: 0, status: "missing" }]), {
      maxTopics: 1,
      followupBudget: 2,
    });
    const result = await runSession(deps);

    const transcript = io.prints.join("\n");
    // A model answer was revealed.
    expect(transcript).toContain("load-bearing behavior holds");
    // The topic was marked weak in the store.
    const weak = store.weakSpots.list({ topicId: "alpha" });
    expect(weak.length).toBeGreaterThan(0);
    expect(result.revealed).toContain("alpha");
    store.close();
  });

  it("'I don't know' triggers an IMMEDIATE reveal + weak mark, with no correction probe (edge)", async () => {
    const store = openStore(":memory:");
    const io = scriptedIO(["I don't know"]);
    // If the grader were consulted we'd see a probe; it must NOT be — "I don't know"
    // short-circuits straight to reveal.
    const deps = baseDeps(io, store, gatedGrader([{ elementId: 0, status: "wrong" }]), {
      maxTopics: 1,
      followupBudget: 2,
    });
    const result = await runSession(deps);

    // Reveal happened.
    expect(io.prints.join("\n")).toContain("load-bearing behavior holds");
    expect(result.revealed).toContain("alpha");
    expect(store.weakSpots.list({ topicId: "alpha" }).length).toBeGreaterThan(0);
    // Only ONE question was asked for the topic (the initial one) — no correction probe.
    const questions = io.prints.filter((p) => p.trim().endsWith("?"));
    expect(questions.length).toBe(1);
    store.close();
  });
});

describe("runSession — pause/resume preserves state (edge)", () => {
  it("pausing mid-session then resuming preserves the queue + readiness", async () => {
    const store = openStore(":memory:");
    // Answer alpha, then pause (empty queue → PAUSE_TOKEN) before beta.
    const io1 = scriptedIO(["alpha done"]);
    const deps1 = baseDeps(io1, store, gatedGrader([{ elementId: 0, status: "present" }]), { maxTopics: 2 });
    const paused = await runSession(deps1);

    expect(paused.paused).toBe(true);
    // alpha was covered; beta remains queued.
    expect(paused.askedOrder).toContain("alpha");
    expect(paused.state.remaining).toContain("beta");
    expect(paused.state.remaining).not.toContain("alpha");

    // Resume from the preserved state with a fresh IO; beta gets asked.
    const io2 = scriptedIO(["beta done"]);
    const deps2 = baseDeps(io2, store, gatedGrader([{ elementId: 0, status: "present" }]), {
      maxTopics: 2,
      resumeFrom: paused.state,
    });
    const resumed = await runSession(deps2);

    expect(resumed.askedOrder).toContain("beta");
    expect(resumed.askedOrder).not.toContain("alpha");
    store.close();
  });
});

describe("runSession — bluff-resistant probe fires per topic (R9, AE7)", () => {
  it("fires a bluff-resistant probe on an incomplete topic alongside the gap follow-up", async () => {
    const store = openStore(":memory:");
    // Element 0 stays missing → the topic is incomplete and gets probed.
    const io = scriptedIO(["a fluent but shallow answer", "still shallow", "and more"]);
    const deps = baseDeps(io, store, gatedGrader([{ elementId: 0, status: "missing" }]), {
      maxTopics: 1,
      followupBudget: 2,
    });
    await runSession(deps);
    store.close();

    // A counterfactual-style bluff-resistant probe ("what breaks if ... NOT true")
    // was asked in addition to the elicitation follow-up.
    const questions = io.prints.filter((p) => p.trim().endsWith("?"));
    const transcript = questions.join("\n").toLowerCase();
    expect(transcript).toMatch(/what breaks|were not true|suppose/);
  });

  it("does not fire a probe when the topic is answered cleanly on the first pass", async () => {
    const store = openStore(":memory:");
    const io = scriptedIO(["a complete, correct answer"]);
    const deps = baseDeps(io, store, gatedGrader([{ elementId: 0, status: "present" }]), {
      maxTopics: 1,
    });
    await runSession(deps);
    store.close();

    const questions = io.prints.filter((p) => p.trim().endsWith("?"));
    // Only the initial question — a passing topic earns no probe.
    expect(questions.length).toBe(1);
  });
});

describe("runSession — readiness uses the scoreTopic formula (R11, U10)", () => {
  it("a cold, fully-covered topic is mastered with score 1 (not the old 0.3/1.0 placeholder)", async () => {
    const store = openStore(":memory:");
    const io = scriptedIO(["a complete cold answer"]);
    const deps = baseDeps(io, store, gatedGrader([{ elementId: 0, status: "present" }]), {
      maxTopics: 1,
    });
    await runSession(deps);

    const row = store.readiness.get("alpha");
    expect(row).toBeDefined();
    expect(row!.status).toBe("mastered");
    expect(row!.score).toBe(1);
    store.close();
  });

  it("a revealed topic is capped below mastery (status shaky, score <= REVEAL_CAP)", async () => {
    const store = openStore(":memory:");
    const io = scriptedIO(["I don't know"]);
    const deps = baseDeps(io, store, gatedGrader([{ elementId: 0, status: "wrong" }]), {
      maxTopics: 1,
    });
    await runSession(deps);

    const row = store.readiness.get("alpha");
    expect(row).toBeDefined();
    expect(row!.status).toBe("shaky");
    expect(row!.score).toBeLessThanOrEqual(0.5);
    store.close();
  });
});

describe("runSession — full session updates weak-spot log + readiness via the Store (integration)", () => {
  it("a complete answer raises readiness; covered topics get readiness rows", async () => {
    const store = openStore(":memory:");
    // Both topics answered well (present) → readiness rows written for each.
    const grader = gatedGrader([{ elementId: 0, status: "present" }]);

    const io = scriptedIO(["alpha complete answer", "beta complete answer"]);
    const deps = baseDeps(io, store, grader, { maxTopics: 2 });
    const result = await runSession(deps);

    // Readiness rows were written for the covered topics.
    const ready = store.readiness.list();
    expect(ready.map((r) => r.topicId).sort()).toEqual(["alpha", "beta"]);
    // End-of-session feedback was printed (covered + next preview).
    const transcript = io.prints.join("\n").toLowerCase();
    expect(transcript).toMatch(/covered|topics covered/);
    expect(result.askedOrder).toEqual(["alpha", "beta"]);
    store.close();
  });
});
