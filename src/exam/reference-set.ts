/**
 * Grading-reliability floor (R14; U13) — a calibration HELPER folded into the
 * exam, not a standalone module.
 *
 * The exam's "ready" verdict is a PREDICTION from an injectable grader (U12). It
 * must not be trusted until we can show the grader actually AGREES WITH GROUND
 * TRUTH — not merely with itself. This module measures that agreement with
 * Cohen's kappa ({@link ./kappa.ts}) against a CODE-DERIVED reference answer set,
 * and gates the exam-ready signal on clearing a floor ({@link KAPPA_FLOOR}).
 *
 * WHY A CODE-DERIVED ANCHOR (the load-bearing design point):
 *   Kappa-vs-self measures CONSISTENCY, not CORRECTNESS. A lenient self-grader
 *   and a lenient machine grader can agree perfectly while BOTH are wrong. So the
 *   reference set must be an INDEPENDENT anchor: a frozen set of answers whose
 *   per-element labels were derived DETERMINISTICALLY from the cited code/tests
 *   (spanning correct / partial / wrong), NOT from the learner's own grades and
 *   NOT from any grader's output. Measuring the grader against THAT anchor makes
 *   a high kappa mean "the grader tracks the code," which is what the floor is
 *   supposed to guarantee.
 *
 *   Extending the reference set with HUMAN-graded answers is a DOCUMENTED README
 *   step (a manual collection workflow), intentionally NOT a coded harness here —
 *   coding a self-feeding collector would risk re-introducing the circularity.
 *
 * The grader is run through the SAME {@link gradeAnswer} path the real exam uses
 * (gate-wrapped, datamarked inputs, per-element-only contract), so calibration
 * measures the grader as it is actually deployed.
 */

import type { LLMProvider } from "../llm/provider.js";
import type { Rubric } from "../rubric/types.js";
import type { ExamResult } from "./exam.js";
import { gradeAnswer } from "../grader/grade.js";
import { cohensKappa, type ElementLabel } from "./kappa.js";

/**
 * The grading-reliability floor: the minimum grader↔reference Cohen's kappa for
 * the exam-ready signal to count. 0.8 is the conventional "almost perfect"
 * (Landis & Koch) threshold for a verdict the success gate leans on. The exact
 * value is TUNABLE against real Meridian sessions (deferred per the plan) — it
 * is exported as a single named constant so tuning is a one-line change.
 */
export const KAPPA_FLOOR = 0.8;

/**
 * One code-derived reference answer: an answer string plus the GROUND-TRUTH
 * per-element labels it should receive, in `rubric.elements` order. These labels
 * come from the cited code, NOT from any grader — that independence is what
 * makes the kappa floor mean correctness (see module doc).
 */
export interface ReferenceAnswer {
  /** A fixed answer string (correct / partial / wrong) to grade. */
  answer: string;
  /** The code-derived ground-truth label for each rubric element, in order. */
  expectedVerdicts: ElementLabel[];
}

/** A single grader↔reference disagreement, surfaced so a low floor is explainable. */
export interface Divergence {
  /** The reference answer whose grading diverged. */
  answer: string;
  /** Index into `rubric.elements` of the element that diverged. */
  elementId: number;
  /** The code-derived ground-truth label. */
  expected: ElementLabel;
  /** The label the grader actually emitted (`"missing"` if it scored no verdict). */
  observed: ElementLabel;
}

/** The calibration outcome: the measured kappa, the gate decision, and the diffs. */
export interface Calibration {
  /** Grader↔reference Cohen's kappa over every reference element. */
  kappa: number;
  /** True iff `kappa >= KAPPA_FLOOR` — the gate the exam-ready signal depends on. */
  cleared: boolean;
  /** Every grader↔reference element-level disagreement (empty when perfect). */
  divergences: Divergence[];
}

export interface CalibrationDeps {
  /**
   * The GATE-WRAPPED grader provider — the same one the exam uses, so we measure
   * the grader as deployed (datamarked inputs, per-element-only contract). Typed
   * as the plain port so a gated fake is substitutable in tests (Liskov).
   */
  grader: LLMProvider;
  /**
   * The rubric the reference answers are graded against. Each
   * {@link ReferenceAnswer.expectedVerdicts} aligns 1:1 with `rubric.elements`.
   */
  rubric: Rubric;
}

/**
 * Run the grader over every reference answer through the real {@link gradeAnswer}
 * path, compare its per-element labels to the code-derived ground truth via
 * {@link cohensKappa}, and report whether it clears {@link KAPPA_FLOOR}.
 *
 * @throws RangeError if a reference answer's `expectedVerdicts` length does not
 *   match the rubric's element count (the anchor must align with the rubric).
 */
export async function calibrateGrader(
  referenceSet: readonly ReferenceAnswer[],
  deps: CalibrationDeps,
): Promise<Calibration> {
  const expectedLabels: ElementLabel[] = [];
  const observedLabels: ElementLabel[] = [];
  const divergences: Divergence[] = [];

  for (const ref of referenceSet) {
    if (ref.expectedVerdicts.length !== deps.rubric.elements.length) {
      throw new RangeError(
        `calibrateGrader: reference answer has ${ref.expectedVerdicts.length} expected ` +
          `verdict(s) but the rubric has ${deps.rubric.elements.length} element(s)`,
      );
    }

    const graded = await gradeAnswer(deps.rubric, ref.answer, { grader: deps.grader });

    // Index the grader's per-element verdicts so an UNSCORED element reads as a
    // disagreement (a grader that says nothing about an element is not agreement).
    const observedById = new Map<number, ElementLabel>();
    for (const v of graded.verdicts) observedById.set(v.elementId, v.status);

    ref.expectedVerdicts.forEach((expected, elementId) => {
      // No verdict for this element ⇒ treat as "missing" (the grader conveyed
      // nothing), which will diverge from any non-missing ground truth.
      const observed = observedById.get(elementId) ?? "missing";
      expectedLabels.push(expected);
      observedLabels.push(observed);
      if (observed !== expected) {
        divergences.push({ answer: ref.answer, elementId, expected, observed });
      }
    });
  }

  const kappa = cohensKappa(observedLabels, expectedLabels);
  return { kappa, cleared: kappa >= KAPPA_FLOOR, divergences };
}

/**
 * The calibration GATE the success path (U14) will use: an exam "ready" verdict
 * only counts as trustworthy when the grader cleared the kappa floor. This keeps
 * a lenient or miscalibrated grader from self-certifying readiness.
 *
 * Returns true iff the exam ran, predicted `ready`, AND calibration cleared.
 */
export function examReadyCounts(exam: ExamResult, calibration: Calibration): boolean {
  if (exam.locked) return false;
  if (exam.verdict?.ready !== true) return false;
  return calibration.cleared;
}
