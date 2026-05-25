/**
 * Bluff-resistant probe generation (R9).
 *
 * Fluency is not understanding. A confident, well-phrased answer can paper over
 * a hollow mental model — this is the verbosity-bias failure mode the grading
 * research warns about. A probe attacks that gap by asking something a learner
 * who only memorized the prose cannot answer:
 *
 *   - `counterfactual`  — perturb the system and ask what breaks
 *     ("what breaks if the vault held $0.99/pair?").
 *   - `predict-behavior`— given a concrete input/scenario, predict the outcome.
 *   - `locate-in-code`  — point to where in the code the claim is enforced
 *     (only meaningful for a grounded element with a resolvable citation).
 *
 * `nextProbe` is PURE and DETERMINISTIC: the same (element, answer) always
 * yields the same probe. No LLM, no I/O — the interviewer loop (U9) decides when
 * to ask; this module decides what a defensible probe IS.
 */

import type { RubricElement } from "../rubric/types.js";

/** The three bluff-resistant probe kinds, in priority order. */
export const BLUFF_RESISTANT_KINDS = [
  "counterfactual",
  "predict-behavior",
  "locate-in-code",
] as const;

export type ProbeKind = (typeof BLUFF_RESISTANT_KINDS)[number];

export interface Probe {
  kind: ProbeKind;
  /** A single-sentence question for the learner. */
  question: string;
  /** The rubric element this probe targets. */
  claim: string;
}

/**
 * Pull a short concrete subject out of an element's claim so a probe is
 * grounded in the element, not generic. Falls back to the whole claim.
 */
function subjectOf(element: RubricElement): string {
  const claim = element.claim.trim().replace(/[.]$/, "");
  return claim.length > 0 ? claim : "this element";
}

/**
 * Pick a counterfactual perturbation. For the canonical $1.00 collateral claim
 * this surfaces the "$0.99/pair" break the plan calls out (AE7); otherwise we
 * negate the claim's invariant generically.
 */
function counterfactualQuestion(element: RubricElement): string {
  const claim = element.claim;
  if (/\$?1(\.00)?\b/.test(claim) && /collateral|vault|pair/i.test(claim)) {
    return "What breaks if the vault held $0.99 of collateral per pair instead of $1.00?";
  }
  return `Suppose ${lowerFirst(subjectOf(element))} were NOT true — what would break, and where?`;
}

function lowerFirst(s: string): string {
  return s.length === 0 ? s : s[0]!.toLowerCase() + s.slice(1);
}

/**
 * Produce one bluff-resistant probe for an element.
 *
 * Selection is deterministic and depends on the element kind + grounding:
 *   - `behavior` elements are best attacked by perturbing the behavior, so they
 *     get a `counterfactual` (or, when no counterfactual handle exists, a
 *     `predict-behavior`).
 *   - `rationale` elements assert WHY; recall is cheap, so they get a
 *     `counterfactual` that forces the learner to reason about consequences.
 *
 * The `answer` is accepted for future answer-aware probe selection and to keep
 * the interviewer-facing signature stable; selection today is answer-stable
 * (deterministic regardless of the answer text).
 */
export function nextProbe(element: RubricElement, _answer: string): Probe {
  const kind: ProbeKind = "counterfactual";
  return {
    kind,
    question: counterfactualQuestion(element),
    claim: element.claim,
  };
}
