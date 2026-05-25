/**
 * Deterministic topic-verdict composition — PURE host code (load-bearing trust
 * rail; see plan U8 + System-Wide Impact).
 *
 * The grader (an injectable, different-family LLM) returns per-element verdicts
 * ONLY (see {@link ../grader/grade.ts}). It has NO authority to "pass" a learner.
 * This module is the only thing that can compute a topic outcome, and it does so
 * solely from the per-element verdict array against the validated rubric:
 *
 *   - Only `grounded` elements can fail the learner. An `inferred` element is a
 *     labeled inference (citation did not resolve in U7's validator); a missing
 *     or wrong inferred element can NEVER, alone, fail a learner. This mirrors
 *     the U7 / `rubric/types.ts` two-tier contract exactly.
 *   - A grounded element is SATISFIED only by an explicit `present` verdict. A
 *     `missing`, `wrong`, OR ABSENT verdict leaves it unsatisfied — there is no
 *     silent pass for a grounded element the grader never scored.
 *   - The topic is `passing` iff every grounded element is satisfied; otherwise
 *     `incomplete`.
 *
 * No field outside the per-element verdict array is ever consulted. If a caller
 * smuggles an aggregate/overall property onto the verdict array, it is ignored
 * by construction — this function only reads `{ elementId, status }`.
 */

import type { ElementVerdict } from "./grade.js";
import type { Rubric } from "../rubric/types.js";

/** The two possible topic outcomes. The grader cannot set either. */
export type TopicOutcome = "passing" | "incomplete";

export interface ComposedVerdict {
  /** The deterministically-computed topic outcome. */
  outcome: TopicOutcome;
  /**
   * Indices (into `rubric.elements`) of GROUNDED elements that were not
   * satisfied — the failing reasons. Inferred elements never appear here.
   */
  unsatisfied: number[];
}

/**
 * Compose a topic outcome from per-element verdicts against a (validated)
 * rubric. Pure and synchronous: no LLM, no I/O.
 */
export function composeVerdict(
  rubric: Rubric,
  perElementVerdicts: readonly ElementVerdict[],
): ComposedVerdict {
  // Index the latest verdict per elementId. We read ONLY elementId + status,
  // never any aggregate field a grader (or caller) might attach.
  const statusById = new Map<number, ElementVerdict["status"]>();
  for (const v of perElementVerdicts) {
    statusById.set(v.elementId, v.status);
  }

  const unsatisfied: number[] = [];
  rubric.elements.forEach((element, index) => {
    // Inferred elements can never fail the learner — skip them entirely.
    if (element.tier !== "grounded") return;
    // A grounded element is satisfied ONLY by an explicit "present" verdict;
    // missing, wrong, or an absent verdict all leave it unsatisfied.
    if (statusById.get(index) !== "present") {
      unsatisfied.push(index);
    }
  });

  return {
    outcome: unsatisfied.length === 0 ? "passing" : "incomplete",
    unsatisfied,
  };
}
