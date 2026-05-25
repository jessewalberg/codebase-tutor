/**
 * Human-interview log + prediction-vs-real comparison (R14, R15; U14).
 *
 * The exam (U12) produces only a PREDICTION; the kappa floor (U13) only tells us
 * the grader tracks the code. Neither closes the self-certification hole: a tool
 * that grades itself "ready" can never honestly declare v1 done. The forcing
 * function (U14) requires an UNSCRIPTED, HUMAN-CONDUCTED interview whose outcome
 * is recorded here — and recorded ALONGSIDE the exam's prediction so a
 * miscalibrated grader (predicted ready, human failed you) is plainly visible.
 *
 * PERSISTENCE NOTE: like the exam prediction (U12), we add NO Store method and NO
 * schema column. We persist the interview outcome as an OPAQUE JSON row in the
 * existing corpus repository under the reserved id {@link INTERVIEW_LOG_ID}
 * (kind `"qa"`), with the JSON in the row's `title`. This mirrors U12's pattern
 * exactly — the Store treats it as just another corpus row. A DIFFERENT reserved
 * id keeps it from clobbering the exam-prediction row.
 *
 * This log is intentionally a thin record of a MANUAL event. The interview itself
 * is conducted by a human off-tool; the tool only records "did a real human say
 * pass or fail, and when." Coding an automated interviewer here would re-introduce
 * the very self-certification circularity the gate exists to break.
 */

import { z } from "zod";
import type { Store } from "../store/store.js";
import type { StoredExamPrediction } from "./exam.js";
import { readOpaqueDoc, storeOpaqueDoc, type OpaqueDocSpec } from "../store/opaque-doc.js";

/**
 * Reserved corpus-row id the human-interview outcome is persisted under. Distinct
 * from `EXAM_PREDICTION_ID` so the two opaque-JSON records never collide.
 */
export const INTERVIEW_LOG_ID = "__human_interview__";

/** The outcome of a real, human-conducted interview. */
export type InterviewOutcome = "pass" | "fail";

/**
 * Fields a caller supplies when logging a real interview. `notes` is optional
 * free text the human can leave (e.g. which topic the learner stumbled on).
 */
export interface InterviewInput {
  outcome: InterviewOutcome;
  /** Optional human notes about the interview. */
  notes?: string;
  /** Epoch milliseconds the interview was conducted/recorded. */
  at: number;
}

/** The persisted shape of the interview log (opaque JSON in a corpus row title). */
export interface StoredInterviewLog {
  /** Discriminator marking this as a human-interview record. */
  kind: "human-interview";
  /** What the human interviewer concluded. */
  outcome: InterviewOutcome;
  /** Optional human notes (omitted entirely when none were given). */
  notes?: string;
  /** Epoch milliseconds the interview was recorded. */
  at: number;
}

/**
 * Zod schema the persisted interview log is validated against (drift = loud).
 * Cast to `ZodType<StoredInterviewLog>`: Zod's `.optional()` infers `notes:
 * string | undefined`, which `exactOptionalPropertyTypes` rejects against the
 * `notes?: string` interface; the runtime shape is identical.
 */
const storedInterviewLogSchema = z.object({
  kind: z.literal("human-interview"),
  outcome: z.enum(["pass", "fail"]),
  notes: z.string().optional(),
  at: z.number(),
}) as unknown as z.ZodType<StoredInterviewLog>;

const INTERVIEW_LOG_SPEC: OpaqueDocSpec<StoredInterviewLog> = {
  id: INTERVIEW_LOG_ID,
  kind: "qa",
  schema: storedInterviewLogSchema,
};

/**
 * Whether the exam's prediction matched the real interview, and — when it did
 * not — which DIRECTION the miscalibration ran. `false-ready` is the dangerous
 * one (the tool said you were ready and the human said you were not).
 */
export type CalibrationMiss = "false-ready" | "false-not-ready";

/** The result of comparing the exam prediction to the real interview outcome. */
export interface PredictionComparison {
  /** True iff the exam's `ready` prediction agreed with the human pass/fail. */
  match: boolean;
  /** The miscalibration direction when they disagreed; omitted when they match. */
  miss?: CalibrationMiss;
}

/**
 * Persist a real human-interview outcome as an OPAQUE JSON corpus row under the
 * reserved id. Uses only the existing `corpus.upsert` method — no schema change.
 * Re-logging overwrites the previous record (the latest human verdict wins).
 */
export function logInterview(store: Store, input: InterviewInput): void {
  // Build the record with exactOptionalPropertyTypes in mind: only include
  // `notes` when it was actually supplied, never as an explicit `undefined`.
  const record: StoredInterviewLog =
    input.notes === undefined
      ? { kind: "human-interview", outcome: input.outcome, at: input.at }
      : { kind: "human-interview", outcome: input.outcome, notes: input.notes, at: input.at };

  storeOpaqueDoc(store, INTERVIEW_LOG_SPEC, record);
}

/**
 * Read back a previously-logged human-interview outcome, or `null` if none
 * exists. A row that parses but fails the schema throws {@link OpaqueDocDriftError}
 * (drift is loud, not silently `null`).
 */
export function readInterviewLog(store: Store): StoredInterviewLog | null {
  return readOpaqueDoc(store, INTERVIEW_LOG_SPEC);
}

/**
 * Compare the exam's PREDICTION to the REAL human-interview outcome. This is the
 * calibration check: a disagreement means the grader misjudged the learner, and
 * the DIRECTION matters —
 *
 *   - predicted ready, human FAILED  → `false-ready`     (the dangerous miss);
 *   - predicted not-ready, human PASSED → `false-not-ready` (overly harsh).
 *
 * Pure: no Store, no I/O.
 */
export function comparePrediction(
  prediction: StoredExamPrediction,
  interview: StoredInterviewLog,
): PredictionComparison {
  const humanPassed = interview.outcome === "pass";
  if (prediction.ready === humanPassed) {
    return { match: true };
  }
  return {
    match: false,
    miss: prediction.ready ? "false-ready" : "false-not-ready",
  };
}
