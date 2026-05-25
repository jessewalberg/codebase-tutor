import { describe, it, expect } from "vitest";
import { openStore } from "../../src/store/sqlite.js";
import {
  readStoredPrediction,
  EXAM_PREDICTION_ID,
} from "../../src/exam/exam.js";
import { readInterviewLog, INTERVIEW_LOG_ID } from "../../src/exam/interview-log.js";
import { loadCorpus, CORPUS_DOC_ID } from "../../src/corpus/persist.js";
import { OpaqueDocDriftError } from "../../src/store/opaque-doc.js";

/**
 * The opaque-doc consolidation (#10): a row that does not parse as JSON reads as
 * `null` ("nothing usable persisted"), but a row that PARSES yet fails the
 * schema must throw loudly — drift can no longer masquerade as "no document"
 * and silently disable a downstream gate.
 */
describe("opaque-doc read — drift is loud, malformed is null", () => {
  it("readStoredPrediction: non-JSON row reads as null", () => {
    const store = openStore(":memory:");
    try {
      store.corpus.upsert({ id: EXAM_PREDICTION_ID, title: "not json{", kind: "qa" });
      expect(readStoredPrediction(store)).toBeNull();
    } finally {
      store.close();
    }
  });

  it("readStoredPrediction: a row that parses but violates the schema THROWS drift", () => {
    const store = openStore(":memory:");
    try {
      // Right discriminator, wrong shape (`ready` should be boolean, topics array).
      store.corpus.upsert({
        id: EXAM_PREDICTION_ID,
        title: JSON.stringify({ kind: "exam-prediction", ready: "yes", topics: "nope" }),
        kind: "qa",
      });
      expect(() => readStoredPrediction(store)).toThrow(OpaqueDocDriftError);
    } finally {
      store.close();
    }
  });

  it("readInterviewLog: schema-violating row THROWS drift", () => {
    const store = openStore(":memory:");
    try {
      store.corpus.upsert({
        id: INTERVIEW_LOG_ID,
        title: JSON.stringify({ kind: "human-interview", outcome: "maybe", at: "soon" }),
        kind: "qa",
      });
      expect(() => readInterviewLog(store)).toThrow(OpaqueDocDriftError);
    } finally {
      store.close();
    }
  });

  it("loadCorpus: schema-violating corpus row THROWS drift (not silent null)", () => {
    const store = openStore(":memory:");
    try {
      store.corpus.upsert({
        id: CORPUS_DOC_ID,
        title: JSON.stringify({ kind: "corpus-doc", domain: { nope: true } }),
        kind: "topic",
      });
      expect(() => loadCorpus(store)).toThrow(OpaqueDocDriftError);
    } finally {
      store.close();
    }
  });
});
