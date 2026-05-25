/**
 * The v1 success-signal forcing function (R13, R14, R15; U14) — PURE host code.
 *
 * This is the deterministic gate that decides whether v1 is "done". It is the
 * load-bearing answer to the institutional learning behind this whole product:
 * a green self-graded score that mocks the real-interview boundary is exactly the
 * "green CI hiding deploy defects" trap (Meridian U20). So "done" is UNREACHABLE
 * on the tool's own verdict alone. It requires ALL THREE of:
 *
 *   (a) the exam predicted READY (U12), AND
 *   (b) the grader cleared the kappa calibration floor (U13 — `examReadyCounts`),
 *       so the prediction is trustworthy and not a lenient grader's self-cert,
 *       AND
 *   (c) a logged, real, human-conducted interview outcome exists AND was a PASS
 *       (U14 — `readInterviewLog`).
 *
 * Every gated attempt also records prediction-vs-real so a MISCALIBRATED grader
 * is plainly visible. The most dangerous case — the exam said "ready" but the
 * human interview FAILED — is surfaced as a prominent `false-ready` calibration
 * miss, not buried. The gate never manufactures an interviewer; if no human
 * interview is logged it simply refuses "done" and says so.
 *
 * No LLM is consulted here. This module reads only persisted, deterministic
 * state (the exam prediction + the interview log) and the U13 calibration result.
 */

import type { Store } from "../store/store.js";
import type { Calibration } from "./reference-set.js";
import { readStoredPrediction, type StoredExamPrediction } from "./exam.js";
import {
  readInterviewLog,
  comparePrediction,
  type PredictionComparison,
} from "./interview-log.js";

export interface V1DoneDeps {
  /** The per-target Store holding the persisted exam prediction + interview log. */
  store: Store;
  /**
   * The U13 calibration result for the deployed grader. The exam verdict does not
   * count until this `cleared`s the kappa floor — supplied by the caller because
   * calibration is a separate (async, grader-touching) step from this pure gate.
   */
  calibration: Calibration;
}

export interface V1DoneResult {
  /**
   * True ONLY when exam-ready AND calibration cleared AND a logged human interview
   * exists and was a pass. Deterministic host code — never a model field.
   */
  done: boolean;
  /** Human-readable reasons (always populated; explains a `false` `done`). */
  reasons: string[];
  /**
   * A prominently-surfaced calibration miss when the exam's prediction disagreed
   * with the real human interview. Present only when both a prediction AND an
   * interview were logged AND they diverged (most importantly `false-ready`).
   */
  calibrationMiss?: PredictionComparison & { miss: NonNullable<PredictionComparison["miss"]> };
}

/**
 * Evaluate whether v1 is done. Pure with respect to the Store (reads only).
 *
 * The gate composes three independent signals and is `done` only when all hold.
 * It always returns reasons, and surfaces a calibration miss prominently when the
 * prediction and the real interview disagree.
 */
export function evaluateV1Done(deps: V1DoneDeps): V1DoneResult {
  const reasons: string[] = [];

  const prediction: StoredExamPrediction | null = readStoredPrediction(deps.store);
  const interview = readInterviewLog(deps.store);

  // Compute the calibration miss FIRST so it is surfaced even when other signals
  // also block "done" — a false-ready miss is the most important thing to show.
  let calibrationMiss: V1DoneResult["calibrationMiss"];
  if (prediction !== null && interview !== null) {
    const cmp = comparePrediction(prediction, interview);
    if (!cmp.match && cmp.miss !== undefined) {
      calibrationMiss = { match: false, miss: cmp.miss };
      reasons.push(
        `Calibration miss (${cmp.miss}): the exam predicted ${
          prediction.ready ? "READY" : "NOT READY"
        } but the human interview was a ${interview.outcome.toUpperCase()}.`,
      );
    }
  }

  // (a) An exam must actually have been run and predicted ready.
  if (prediction === null) {
    reasons.push("No exam prediction found — run `tutor exam` first.");
  } else if (!prediction.ready) {
    reasons.push("The exam predicted NOT READY — keep sparring until the exam predicts ready.");
  }

  // (b) The grader must clear the kappa floor, or the prediction does not count.
  if (!deps.calibration.cleared) {
    reasons.push(
      `Grader calibration floor not cleared (kappa ${deps.calibration.kappa.toFixed(2)}) — ` +
        "the exam verdict does not count until the grader tracks the code-derived reference.",
    );
  }

  // (c) A real, human-conducted interview must be logged AND must be a pass.
  if (interview === null) {
    reasons.push(
      "No human interview logged — v1 is not done until an unscripted, human-conducted " +
        "interview confirms fluency (the tool cannot self-certify).",
    );
  } else if (interview.outcome !== "pass") {
    reasons.push(`The logged human interview was a FAIL — v1 is not done.`);
  }

  // "ready, calibration-cleared, and a passing interview" — derived deterministically.
  const examReadyAndCounts = prediction?.ready === true && deps.calibration.cleared;
  const humanPassed = interview?.outcome === "pass";
  const done = examReadyAndCounts && humanPassed;

  return calibrationMiss === undefined
    ? { done, reasons }
    : { done, reasons, calibrationMiss };
}
