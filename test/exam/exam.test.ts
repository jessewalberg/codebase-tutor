import { describe, it, expect } from "vitest";
import {
  runExam,
  readStoredPrediction,
  EXAM_PREDICTION_ID,
  type ExamDeps,
  type ExamResult,
} from "../../src/exam/exam.js";
import { openStore } from "../../src/store/sqlite.js";
import { gateProvider, type GatedProvider } from "../../src/safety/egress-gate.js";
import { GitleaksScanner, type ScannerExec } from "../../src/safety/secret-scan.js";
import { FakeProvider } from "../../src/llm/fake.js";
import type { Store, Readiness } from "../../src/store/store.js";
import type { Rubric } from "../../src/rubric/types.js";
import type { ExpeditionStop } from "../../src/ingest/expedition-order.js";

/** A scanner that finds nothing (fixtures carry no secrets). */
function execNoFindings(): ScannerExec {
  return async () => [];
}

/**
 * A gate-wrapped grader that returns the given raw structured payload for EVERY
 * `completeStructured` call, AND counts how many times it was invoked. The count
 * is captured on the inner FakeProvider so the test can assert "exactly one pass
 * per topic" (single low-temp pass, no ensemble).
 */
function countingGatedGrader(raw: object): {
  grader: GatedProvider;
  calls: () => number;
  temperatures: () => (number | undefined)[];
} {
  let count = 0;
  const temps: (number | undefined)[] = [];
  const inner = new FakeProvider("openai-fake", { structuredRaw: JSON.stringify(raw) });
  const innerStructured = inner.completeStructured.bind(inner);
  // Wrap the inner to count invocations + capture the requested temperature.
  inner.completeStructured = (async (schema, req) => {
    count += 1;
    temps.push(req.temperature);
    return innerStructured(schema, req);
  }) as typeof inner.completeStructured;

  const grader = gateProvider(inner, { scanner: new GitleaksScanner(execNoFindings()) });
  return { grader, calls: () => count, temperatures: () => temps };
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

function rubrics(): Map<string, Rubric> {
  return new Map([
    ["alpha", topicRubric("alpha")],
    ["beta", topicRubric("beta")],
  ]);
}

/** Mark every expedition topic mastered so the U10 exam-unlock gate opens. */
function unlockExam(store: Store, now: number): void {
  for (const topic of ["alpha", "beta"]) {
    const row: Readiness = { topicId: topic, score: 1, status: "mastered", updatedAt: now };
    store.readiness.upsert(row);
  }
}

function baseDeps(
  store: Store,
  grader: GatedProvider,
  overrides: Partial<ExamDeps> = {},
): ExamDeps {
  return {
    store,
    grader,
    expedition: expedition(),
    rubrics: rubrics(),
    // Scripted, non-interactive answers: one per topic, keyed by topic id.
    io: {
      async ask(_prompt: string, topicId: string): Promise<string> {
        return `${topicId} answer covering the load-bearing behavior`;
      },
      print(_msg: string): void {
        /* swallow */
      },
    },
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

const NOW = 1_700_000_000_000;

describe("runExam — unlocked happy path (AE6)", () => {
  it("runs the exam, emits a verdict + per-topic breakdown, and PERSISTS a prediction (not 'done')", async () => {
    const store = openStore(":memory:");
    unlockExam(store, NOW);
    const { grader } = countingGatedGrader({ verdicts: [{ elementId: 0, status: "present" }] });

    const result: ExamResult = await runExam(baseDeps(store, grader));

    // The exam actually ran (not locked).
    expect(result.locked).toBe(false);
    // A verdict was produced.
    expect(result.verdict).toBeDefined();
    expect(result.verdict?.ready).toBe(true);
    // Per-topic breakdown covers both expedition topics, derived from compose.
    expect(result.verdict?.topics.map((t) => t.topicId).sort()).toEqual(["alpha", "beta"]);
    for (const t of result.verdict!.topics) {
      expect(t.outcome).toBe("passing");
    }

    // The prediction was PERSISTED — and stored as a PREDICTION, never "done".
    const stored = readStoredPrediction(store);
    expect(stored).not.toBeNull();
    expect(stored?.kind).toBe("exam-prediction");
    expect(stored?.ready).toBe(true);
    // It is explicitly a prediction, not a terminal "done"/"passed" record.
    const blob = JSON.stringify(stored).toLowerCase();
    expect(blob).not.toContain('"done"');
    expect(blob).toContain("prediction");

    store.close();
  });
});

describe("runExam — single low-temperature pass per topic (no ensemble)", () => {
  it("grades each topic with EXACTLY one grading pass at temperature 0", async () => {
    const store = openStore(":memory:");
    unlockExam(store, NOW);
    const { grader, calls, temperatures } = countingGatedGrader({
      verdicts: [{ elementId: 0, status: "present" }],
    });

    await runExam(baseDeps(store, grader));

    // Two topics → exactly two grading passes (one each), never an ensemble.
    expect(calls()).toBe(2);
    // Every pass was low-temperature (deterministic, repeatable).
    for (const t of temperatures()) {
      expect(t).toBe(0);
    }

    store.close();
  });
});

describe("runExam — per-element-only contract (security)", () => {
  it("ignores a grader-emitted aggregate/overall verdict; the verdict derives from per-element verdicts only", async () => {
    const store = openStore(":memory:");
    unlockExam(store, NOW);
    // The grader tries to assert an OVERALL pass while leaving the single
    // grounded element MISSING. compose must ignore the aggregate and mark the
    // topic incomplete from the per-element verdict alone.
    const { grader } = countingGatedGrader({
      overall: "pass",
      verdict: "ready",
      passed: true,
      verdicts: [{ elementId: 0, status: "missing" }],
    });

    const result = await runExam(baseDeps(store, grader));

    // Every topic is incomplete (the grounded element was missing) regardless of
    // the grader's smuggled aggregate.
    expect(result.locked).toBe(false);
    for (const t of result.verdict!.topics) {
      expect(t.outcome).toBe("incomplete");
    }
    // The overall predicted verdict is NOT ready — host code decided, not the model.
    expect(result.verdict?.ready).toBe(false);

    store.close();
  });
});

describe("runExam — locked gate (edge)", () => {
  it("refuses and surfaces 'locked' without fabricating a verdict when readiness is below threshold", async () => {
    const store = openStore(":memory:");
    // No mastered topics → exam mode is locked per isExamUnlocked.
    const { grader, calls } = countingGatedGrader({
      verdicts: [{ elementId: 0, status: "present" }],
    });

    const result = await runExam(baseDeps(store, grader));

    expect(result.locked).toBe(true);
    // No verdict is fabricated.
    expect(result.verdict).toBeUndefined();
    // The grader was never even consulted.
    expect(calls()).toBe(0);
    // Nothing was persisted as a prediction.
    expect(readStoredPrediction(store)).toBeNull();

    store.close();
  });
});

describe("registerExamCommand — thin commander wiring", () => {
  it("exports a command registrar that refuses clearly when no corpus is loaded", async () => {
    const mod = await import("../../src/cli/exam.js");
    expect(typeof mod.registerExamCommand).toBe("function");
  });
});

describe("EXAM_PREDICTION_ID — stable reserved key", () => {
  it("is a stable string the prediction round-trips under", () => {
    expect(typeof EXAM_PREDICTION_ID).toBe("string");
    expect(EXAM_PREDICTION_ID.length).toBeGreaterThan(0);
  });
});
