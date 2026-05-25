/**
 * Learner-facing progress view (R11, U10) — PURE host code over the Store port.
 *
 * `buildProgressView` reads the persisted readiness rows + the weak-spot log
 * (written by the sparring loop, U9) and assembles a learner-facing snapshot:
 *
 *   - `perTopic`     — every topic's discrete status + 0..1 score.
 *   - `aggregate`    — a single 0..1 readiness signal averaged over SEEN topics
 *     (unseen topics are excluded so an untouched rubric tail does not drag the
 *     number to zero — it reports how ready the topics you've actually faced are).
 *   - `weakTopics`   — the distinct unresolved weak-spot topic ids, for the CLI
 *     to navigate the learner straight to what needs work (R10).
 *   - `examUnlocked` — the same gate {@link ./score.ts}'s `isExamUnlocked`
 *     computes, surfaced here so the view and the gate never drift.
 *
 * This module depends ONLY on the {@link Store} port (Dependency Inversion); the
 * in-memory store doubles as the test fixture. No I/O, no LLM, no rendering —
 * rendering lives in `cli/progress.ts`.
 */

import type { Store, ReadinessStatus } from "../store/store.js";
import { isExamUnlocked } from "./score.js";

/** One topic's line in the progress view. */
export interface ProgressTopic {
  topic: string;
  status: ReadinessStatus;
  /** 0..1 readiness score. */
  score: number;
}

/** The assembled, render-ready progress snapshot. */
export interface ProgressView {
  /** Every readiness row, in topic-id order. */
  perTopic: ProgressTopic[];
  /** 0..1 aggregate readiness over SEEN topics (0 when none are seen). */
  aggregate: number;
  /** Distinct unresolved weak-spot topic ids — where to navigate next. */
  weakTopics: string[];
  /** Whether the readiness threshold has unlocked exam mode. */
  examUnlocked: boolean;
}

/** Mean readiness score over the seen (non-unseen) topics; 0 when none. */
function aggregateOf(rows: readonly ProgressTopic[]): number {
  const seen = rows.filter((r) => r.status !== "unseen");
  if (seen.length === 0) return 0;
  const sum = seen.reduce((acc, r) => acc + r.score, 0);
  return sum / seen.length;
}

/** Distinct unresolved weak-spot topic ids, preserving the Store's order. */
function weakTopicsOf(store: Store): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of store.weakSpots.list()) {
    if (!seen.has(entry.topicId)) {
      seen.add(entry.topicId);
      out.push(entry.topicId);
    }
  }
  return out;
}

/**
 * Build the progress view from the Store. Pure with respect to its inputs: it
 * only reads readiness + weak-spot rows and derives the rest deterministically.
 */
export function buildProgressView(store: Store): ProgressView {
  const perTopic: ProgressTopic[] = store.readiness
    .list()
    .map((r) => ({ topic: r.topicId, status: r.status, score: r.score }));

  return {
    perTopic,
    aggregate: aggregateOf(perTopic),
    weakTopics: weakTopicsOf(store),
    examUnlocked: isExamUnlocked(store.readiness.list()),
  };
}
