/**
 * Reveal policy (R9, R10) — PURE host code.
 *
 * A reveal happens for exactly three reasons:
 *   - `exhausted`  — the bounded follow-up chain ran out without a complete
 *     answer (see {@link ./followup.ts});
 *   - `requested`  — the learner explicitly asked to see the answer;
 *   - `dont-know`  — the learner said "I don't know" (a clean concession, which
 *     short-circuits any probing — distinct from a WRONG answer that earns a
 *     correction probe first).
 *
 * Whatever the reason, a reveal does two things: it shows a MODEL ANSWER built
 * deterministically from the rubric, and it MARKS THE TOPIC WEAK so the topic
 * resurfaces as an interrupt next session (R10). A revealed topic can never count
 * as mastery — that cap is enforced by readiness (U10); here we only emit the
 * weak-spot record the session persists.
 *
 * The model answer is synthesized from the rubric's claims, NOT from the LLM:
 * grounded claims are stated as fact; inferred claims are explicitly labeled so a
 * reveal never presents a guess as ground truth.
 */

import type { Rubric } from "../rubric/types.js";
import type { NewWeakSpot } from "../store/store.js";

/** Why a reveal fired. `dont-know` is kept distinct from a wrong-answer probe. */
export type RevealReason = "exhausted" | "requested" | "dont-know";

export interface RevealResult {
  /** Why the reveal fired (callers distinguish concession from exhaustion). */
  reason: RevealReason;
  /** The model answer shown to the learner. */
  modelAnswer: string;
  /** The weak-spot record the session persists (the topic resurfaces next time). */
  weakSpot: NewWeakSpot;
}

/**
 * Build a model answer from the rubric's claims. Grounded claims are stated
 * plainly; inferred claims are labeled "(inferred)" so the reveal never dresses
 * a guess as ground truth. Deterministic: same rubric ⇒ same text.
 */
export function buildModelAnswer(rubric: Rubric): string {
  const lines = rubric.elements.map((e) => {
    const claim = e.claim.trim();
    return e.tier === "grounded" ? `- ${claim}` : `- ${claim} (inferred)`;
  });
  return [`Model answer — ${rubric.topic}:`, ...lines].join("\n");
}

/** A terse, non-affirming phrasing of why we're revealing. */
function reasonNote(reason: RevealReason): string {
  switch (reason) {
    case "dont-know":
      return "dont-know: conceded";
    case "requested":
      return "requested: learner asked to see the answer";
    case "exhausted":
      return "exhausted: follow-up budget spent without a complete answer";
  }
}

/**
 * Produce the reveal: a model answer plus the weak-spot record to persist. Pure
 * and synchronous — the session decides WHEN to call this; this decides WHAT a
 * reveal is.
 */
export function reveal(rubric: Rubric, reason: RevealReason, now: number): RevealResult {
  return {
    reason,
    modelAnswer: buildModelAnswer(rubric),
    weakSpot: {
      topicId: rubric.topic,
      reason: reasonNote(reason),
      createdAt: now,
    },
  };
}
