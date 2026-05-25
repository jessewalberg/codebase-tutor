/**
 * Per-topic readiness scoring (R11, U10) — PURE host code.
 *
 * Readiness combines two independent signals the sparring loop already produces
 * (see {@link ../interviewer/session.ts}):
 *
 *   1. COLD-EXPLANATION QUALITY — coverage of the topic's GROUNDED rubric
 *      elements: how many were `present` vs `missing`/`wrong`. Only grounded
 *      elements count (mirrors the `compose.ts` / `rubric/types.ts` two-tier
 *      contract — an inferred element can never alone fail OR pass a learner).
 *   2. FOLLOW-UP SURVIVAL — how much of the bounded follow-up budget the learner
 *      had to burn. Answering cold (zero follow-ups) is the strongest signal;
 *      needing the whole budget to eventually cover everything is weaker.
 *
 * A REVEAL is a hard cap: if the model answer was shown (exhaustion, request, or
 * "I don't know"), the topic can NEVER be `mastered` this session — it is capped
 * at `shaky` and the score is capped at {@link REVEAL_CAP}, no matter how the
 * elements eventually scored. Mastery must be RE-EARNED in a later session
 * without a reveal (this is the load-bearing "a revealed answer must not count as
 * mastery" invariant from the plan's System-Wide Impact).
 *
 * NOTE ON OWNERSHIP: U9's `session.ts` currently writes a PLACEHOLDER readiness
 * (mastered=1.0 / shaky=0.3). This module owns the REAL formula and exposes the
 * canonical `scoreTopic` the orchestrator wires the session to later. We do not
 * edit session.ts here.
 *
 * Numeric choices (documented; deferred-to-implementation per the plan, tuned
 * later against Meridian sessions):
 *   - COVERAGE_WEIGHT 0.7, SURVIVAL_WEIGHT 0.3 — coverage is the primary signal;
 *     follow-up survival modulates it.
 *   - MASTERED_THRESHOLD 0.8 — a mastered topic must score at least this AND have
 *     full grounded coverage (no missing, no wrong) AND not have been revealed.
 *   - REVEAL_CAP 0.5 — the ceiling a revealed topic's score is clamped to.
 */

import type { ReadinessStatus } from "../store/store.js";

/** Counts of how the GROUNDED rubric elements scored for one topic. */
export interface GroundedCounts {
  /** Grounded elements the learner conveyed correctly. */
  present: number;
  /** Grounded elements the learner omitted. */
  missing: number;
  /** Grounded elements the learner asserted incorrectly. */
  wrong: number;
}

/** How much of the bounded follow-up budget was consumed for this topic. */
export interface FollowupUsage {
  /** Follow-up probes the learner needed (0 = answered cold). */
  attemptsUsed: number;
  /** The bounded budget that was available (see DEFAULT_FOLLOWUP_BUDGET). */
  budget: number;
}

/** The signals one topic's session performance produces. */
export interface TopicSignals {
  /** False ⇒ the topic was never asked this/any session (→ `unseen`). */
  attempted: boolean;
  /** True ⇒ the model answer was shown — caps the topic below `mastered`. */
  revealed: boolean;
  /** Grounded-element coverage from the composed verdict. */
  grounded: GroundedCounts;
  /** Follow-up budget usage from the session loop. */
  followup: FollowupUsage;
}

/** A scored topic: a 0..1 readiness `score` and a discrete `status`. */
export interface TopicScore {
  /** 0..1 readiness score. */
  score: number;
  status: ReadinessStatus;
}

/** Weight of cold-explanation coverage in the composite score. */
export const COVERAGE_WEIGHT = 0.7;
/** Weight of follow-up survival in the composite score. */
export const SURVIVAL_WEIGHT = 0.3;
/** A topic at or above this score (with full coverage, no reveal) is `mastered`. */
export const MASTERED_THRESHOLD = 0.8;
/** The score ceiling a revealed topic is clamped to (below mastery). */
export const REVEAL_CAP = 0.5;

/**
 * Fraction of seen topics that must be `mastered` for exam mode to unlock.
 * Unseen topics are excluded from the denominator.
 */
export const EXAM_UNLOCK_FRACTION = 0.8;
/** At least this many topics must be `mastered` before exam mode unlocks. */
export const EXAM_UNLOCK_MIN_MASTERED = 1;

/** Total grounded elements scored for a topic. */
function groundedTotal(g: GroundedCounts): number {
  return g.present + g.missing + g.wrong;
}

/**
 * Coverage 0..1: fraction of grounded elements conveyed correctly. A topic with
 * NO grounded elements scores 0 coverage — there is nothing to demonstrate
 * mastery on, so it can never be `mastered`.
 */
function coverageOf(g: GroundedCounts): number {
  const total = groundedTotal(g);
  return total === 0 ? 0 : g.present / total;
}

/**
 * Survival 0..1: fraction of the follow-up budget left UNused (1 = answered
 * cold). A zero budget is treated as full survival (no probing was possible).
 */
function survivalOf(f: FollowupUsage): number {
  if (f.budget <= 0) return 1;
  const used = Math.min(Math.max(f.attemptsUsed, 0), f.budget);
  return (f.budget - used) / f.budget;
}

/**
 * Score one topic from its session signals. Pure and synchronous.
 *
 * Status rules:
 *   - `unseen`   — the topic was never attempted.
 *   - `mastered` — full grounded coverage (every grounded element `present`,
 *     none missing or wrong), NOT revealed, and the composite score clears
 *     {@link MASTERED_THRESHOLD}.
 *   - `shaky`    — attempted but not mastered (partial coverage, a wrong
 *     assertion, a reveal, or too many follow-ups to clear the threshold).
 */
export function scoreTopic(signals: TopicSignals): TopicScore {
  if (!signals.attempted) {
    return { score: 0, status: "unseen" };
  }

  const coverage = coverageOf(signals.grounded);
  const survival = survivalOf(signals.followup);
  let score = COVERAGE_WEIGHT * coverage + SURVIVAL_WEIGHT * survival;

  // A reveal hard-caps the score below mastery — mastery must be re-earned.
  if (signals.revealed) {
    score = Math.min(score, REVEAL_CAP);
  }

  const fullyCovered =
    groundedTotal(signals.grounded) > 0 &&
    signals.grounded.missing === 0 &&
    signals.grounded.wrong === 0;

  const mastered =
    !signals.revealed && fullyCovered && score >= MASTERED_THRESHOLD;

  return { score, status: mastered ? "mastered" : "shaky" };
}

/** The minimal shape `isExamUnlocked` reads — any readiness row satisfies it. */
export interface ReadinessLike {
  status: ReadinessStatus;
}

/**
 * Whether exam mode is unlocked. Gates on the MASTERED fraction of SEEN topics
 * (unseen topics are excluded from the denominator — they have not been
 * attempted, so they neither help nor hurt the gate). Requires at least
 * {@link EXAM_UNLOCK_MIN_MASTERED} mastered topic and a mastered/seen fraction at
 * or above {@link EXAM_UNLOCK_FRACTION}.
 */
export function isExamUnlocked(all: readonly ReadinessLike[]): boolean {
  const seen = all.filter((r) => r.status !== "unseen");
  if (seen.length === 0) return false;
  const mastered = seen.filter((r) => r.status === "mastered").length;
  if (mastered < EXAM_UNLOCK_MIN_MASTERED) return false;
  return mastered / seen.length >= EXAM_UNLOCK_FRACTION;
}
