import { describe, it, expect } from "vitest";
import { openStore } from "../../src/store/sqlite.js";
import {
  logInterview,
  readInterviewLog,
  comparePrediction,
  INTERVIEW_LOG_ID,
  type StoredInterviewLog,
} from "../../src/exam/interview-log.js";
import { evaluateV1Done, type V1DoneDeps } from "../../src/exam/success-gate.js";
import type { StoredExamPrediction } from "../../src/exam/exam.js";
import type { Calibration } from "../../src/exam/reference-set.js";
import type { Store } from "../../src/store/store.js";

const NOW = 1_700_000_000_000;

/** A persisted prediction that the exam predicted READY. */
function readyPrediction(): StoredExamPrediction {
  return {
    kind: "exam-prediction",
    ready: true,
    topics: [{ topicId: "alpha", outcome: "passing", unsatisfied: [] }],
    predictedAt: NOW,
  };
}

/** A persisted prediction that the exam predicted NOT READY. */
function notReadyPrediction(): StoredExamPrediction {
  return {
    kind: "exam-prediction",
    ready: false,
    topics: [{ topicId: "alpha", outcome: "incomplete", unsatisfied: [0] }],
    predictedAt: NOW,
  };
}

const cleared: Calibration = { kappa: 0.95, cleared: true, divergences: [] };
const notCleared: Calibration = { kappa: 0.1, cleared: false, divergences: [] };

/** Persist a prediction directly under the reserved exam-prediction key. */
function persistPrediction(store: Store, prediction: StoredExamPrediction): void {
  store.corpus.upsert({ id: "__exam_prediction__", title: JSON.stringify(prediction), kind: "qa" });
}

function deps(store: Store, calibration: Calibration): V1DoneDeps {
  return { store, calibration };
}

describe("interview-log — opaque-JSON persistence in the corpus repo", () => {
  it("persists a human-interview outcome under the reserved id and round-trips it", () => {
    const store = openStore(":memory:");

    logInterview(store, { outcome: "pass", notes: "defended the $1 invariant cold", at: NOW });

    // Stored under the reserved corpus id, as opaque JSON (no Store schema change).
    const row = store.corpus.get(INTERVIEW_LOG_ID);
    expect(row).toBeDefined();
    expect(row?.kind).toBe("qa");

    const log: StoredInterviewLog | null = readInterviewLog(store);
    expect(log).not.toBeNull();
    expect(log?.outcome).toBe("pass");
    expect(log?.notes).toBe("defended the $1 invariant cold");
    expect(log?.at).toBe(NOW);

    store.close();
  });

  it("returns null when no human interview has been logged", () => {
    const store = openStore(":memory:");
    expect(readInterviewLog(store)).toBeNull();
    store.close();
  });

  it("ignores a corrupt / non-interview row under the reserved id", () => {
    const store = openStore(":memory:");
    store.corpus.upsert({ id: INTERVIEW_LOG_ID, title: "not-json{", kind: "qa" });
    expect(readInterviewLog(store)).toBeNull();
    store.close();
  });
});

describe("comparePrediction — prediction-vs-real calibration check", () => {
  it("matches when the exam predicted ready and the human interview passed", () => {
    const cmp = comparePrediction(readyPrediction(), {
      kind: "human-interview",
      outcome: "pass",
      at: NOW,
    });
    expect(cmp.match).toBe(true);
    expect(cmp.miss).toBeUndefined();
  });

  it("flags 'false-ready' when the exam predicted ready but the human interview failed", () => {
    const cmp = comparePrediction(readyPrediction(), {
      kind: "human-interview",
      outcome: "fail",
      at: NOW,
    });
    expect(cmp.match).toBe(false);
    expect(cmp.miss).toBe("false-ready");
  });

  it("flags 'false-not-ready' when the exam predicted NOT ready but the human interview passed", () => {
    const cmp = comparePrediction(notReadyPrediction(), {
      kind: "human-interview",
      outcome: "pass",
      at: NOW,
    });
    expect(cmp.match).toBe(false);
    expect(cmp.miss).toBe("false-not-ready");
  });

  it("matches when the exam predicted not ready and the human interview failed", () => {
    const cmp = comparePrediction(notReadyPrediction(), {
      kind: "human-interview",
      outcome: "fail",
      at: NOW,
    });
    expect(cmp.match).toBe(true);
    expect(cmp.miss).toBeUndefined();
  });
});

describe("evaluateV1Done — three-part forcing function (AE6 happy)", () => {
  it("is DONE only when exam-ready AND calibration cleared AND a logged PASSING human interview exists", () => {
    const store = openStore(":memory:");
    persistPrediction(store, readyPrediction());
    logInterview(store, { outcome: "pass", at: NOW });

    const result = evaluateV1Done(deps(store, cleared));

    expect(result.done).toBe(true);
    expect(result.calibrationMiss).toBeUndefined();

    store.close();
  });
});

describe("evaluateV1Done — missing human interview (error: self-cert hole stays closed)", () => {
  it("is NOT done when exam-ready + calibration-cleared but NO human interview is logged, and names the gap", () => {
    const store = openStore(":memory:");
    persistPrediction(store, readyPrediction());
    // No logInterview call.

    const result = evaluateV1Done(deps(store, cleared));

    expect(result.done).toBe(false);
    // The reason must name the missing human interview specifically.
    const reasons = result.reasons.join(" ").toLowerCase();
    expect(reasons).toContain("human interview");
    // No calibration miss to surface — the human just hasn't been run yet.
    expect(result.calibrationMiss).toBeUndefined();

    store.close();
  });
});

describe("evaluateV1Done — predicted ready but human FAILED (edge: calibration miss)", () => {
  it("is NOT done AND surfaces a prominent false-ready calibration-miss flag", () => {
    const store = openStore(":memory:");
    persistPrediction(store, readyPrediction());
    logInterview(store, { outcome: "fail", notes: "could not defend settlement boundary", at: NOW });

    const result = evaluateV1Done(deps(store, cleared));

    expect(result.done).toBe(false);
    // The calibration miss is surfaced prominently as a structured flag.
    expect(result.calibrationMiss).toBeDefined();
    expect(result.calibrationMiss?.miss).toBe("false-ready");
    // And it appears in the human-readable reasons.
    const reasons = result.reasons.join(" ").toLowerCase();
    expect(reasons).toContain("calibration");

    store.close();
  });
});

describe("evaluateV1Done — calibration NOT cleared (edge: verdict does not count)", () => {
  it("is NOT done when exam predicted ready but the kappa floor was not cleared, even with a passing interview", () => {
    const store = openStore(":memory:");
    persistPrediction(store, readyPrediction());
    logInterview(store, { outcome: "pass", at: NOW });

    const result = evaluateV1Done(deps(store, notCleared));

    expect(result.done).toBe(false);
    // The reason cites the calibration floor.
    const reasons = result.reasons.join(" ").toLowerCase();
    expect(reasons).toContain("calibration");

    store.close();
  });
});

describe("evaluateV1Done — no exam prediction at all", () => {
  it("is NOT done when no exam has been run (no persisted prediction)", () => {
    const store = openStore(":memory:");
    logInterview(store, { outcome: "pass", at: NOW });

    const result = evaluateV1Done(deps(store, cleared));

    expect(result.done).toBe(false);
    const reasons = result.reasons.join(" ").toLowerCase();
    expect(reasons).toContain("exam");

    store.close();
  });
});

describe("INTERVIEW_LOG_ID — stable reserved key distinct from the exam prediction", () => {
  it("is a stable non-empty string and not the exam-prediction id", () => {
    expect(typeof INTERVIEW_LOG_ID).toBe("string");
    expect(INTERVIEW_LOG_ID.length).toBeGreaterThan(0);
    expect(INTERVIEW_LOG_ID).not.toBe("__exam_prediction__");
  });
});
