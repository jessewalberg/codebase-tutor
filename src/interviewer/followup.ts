/**
 * Follow-up policy (R9) — PURE host code.
 *
 * When a grounded rubric element is not satisfied, the interviewer probes ONCE
 * MORE before giving up — but the chain is BOUNDED (default ~2) so a learner is
 * never trapped in endless probing; on exhaustion the session reveals and marks
 * the topic weak (see {@link ./reveal.ts}).
 *
 * The PROBE KIND is chosen by the gap kind, mirroring the grader's per-element
 * status:
 *   - `wrong`   — the learner asserted the element incorrectly. They have a
 *     (mistaken) model, so we issue a CORRECTION probe that challenges the error
 *     and invites them to reconsider.
 *   - `missing` — the learner simply omitted the element. There is nothing to
 *     correct, so we issue an ELICITATION probe that draws the point out.
 *
 * VOICE (inlined per the plan — no separate voice module): a single terse
 * question sentence, no affirmation prefix ("Great!", "Correct!"), and we never
 * restate the learner's own words back at them. The probe is grounded in the
 * element's CLAIM, not in the answer text.
 */

import type { RubricElement } from "../rubric/types.js";

/** The two gap kinds that earn a follow-up (a grader `present` needs none). */
export type GapStatus = "wrong" | "missing";

/** Whether the probe corrects a mistaken model or elicits an omitted point. */
export type FollowupMode = "correction" | "elicitation";

export interface Followup {
  mode: FollowupMode;
  /** A single terse question sentence (no affirmation, no answer restatement). */
  question: string;
}

/**
 * The default bounded follow-up budget. After this many follow-ups on a single
 * topic without completing it, the session reveals and marks weak.
 */
export const DEFAULT_FOLLOWUP_BUDGET = 2;

/**
 * Pull the element's claim as the probe's subject. Internal terminal punctuation
 * is stripped (e.g. the dot in "$1.00") so the embedded fragment never turns the
 * probe into more than one sentence — the question keeps a single terminator.
 */
function subjectOf(element: RubricElement): string {
  const claim = element.claim.trim().replace(/[.?!]/g, "").trim();
  return claim.length > 0 ? claim : "this point";
}

function lowerFirst(s: string): string {
  return s.length === 0 ? s : s[0]!.toLowerCase() + s.slice(1);
}

/**
 * The next follow-up for an unsatisfied element, or `null` when the bounded
 * budget is spent (caller then reveals + marks weak).
 *
 * @param element        the unsatisfied rubric element
 * @param gap            why it is unsatisfied (`wrong` ⇒ correction, `missing` ⇒ elicitation)
 * @param _answer        the learner's last answer — accepted for a stable signature
 *                       and future answer-aware probing; deliberately NOT echoed
 *                       into the question (voice: never restate the answer)
 * @param attemptsUsed   follow-ups already spent on this topic
 * @param budget         the bounded budget (default {@link DEFAULT_FOLLOWUP_BUDGET})
 */
export function nextFollowup(
  element: RubricElement,
  gap: GapStatus,
  _answer: string,
  attemptsUsed: number,
  budget: number = DEFAULT_FOLLOWUP_BUDGET,
): Followup | null {
  if (attemptsUsed >= budget) return null;

  const subject = lowerFirst(subjectOf(element));
  if (gap === "wrong") {
    return {
      mode: "correction",
      question: `That conflicts with the code — what actually happens with ${subject}?`,
    };
  }
  return {
    mode: "elicitation",
    question: `What can you say about ${subject}?`,
  };
}
