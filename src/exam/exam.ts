/**
 * Exam mode — single-pass predicted readiness verdict (R11, R14, R15; U12).
 *
 * `runExam` runs a full CLOSED-BOOK mock interview across every expedition topic
 * and produces a PREDICTED readiness verdict. The verdict is a PREDICTION, not a
 * "done" signal — U14 adds the external-human-interview gate that turns a
 * prediction into v1 done. We persist the prediction here so U14 can later
 * compare it to the real interview outcome.
 *
 * Three load-bearing rules, each test-pinned:
 *
 *   1. GATED ON EXAM-UNLOCK. The exam only runs when the U10 readiness threshold
 *      has unlocked it ({@link isExamUnlocked} over the persisted readiness rows).
 *      When locked, `runExam` SURFACES "locked" and fabricates NOTHING — no
 *      verdict, no grader call, no persisted prediction.
 *
 *   2. SINGLE LOW-TEMPERATURE PASS PER TOPIC. Each topic is graded with exactly
 *      one `gradeAnswer` call (which itself uses temperature 0). Ensemble grading
 *      (multi-sample, order-balanced) is DEFERRED to Follow-Up — we do not build
 *      it here.
 *
 *   3. PER-ELEMENT-ONLY → HOST-COMPOSED VERDICT. We reuse U8's `gradeAnswer`
 *      (which drops any aggregate field the grader emits) and U8's `composeVerdict`
 *      (which reads ONLY per-element verdicts). The overall predicted verdict is
 *      then computed by DETERMINISTIC HOST CODE over the per-topic composed
 *      outcomes — never read from a model. A grader cannot "pass" the exam.
 *
 * PERSISTENCE NOTE: the Store port (U2) exposes no bespoke "prediction" method,
 * and per the unit constraints we add none. We persist the prediction as an
 * OPAQUE JSON row in the existing corpus repository, under the reserved id
 * {@link EXAM_PREDICTION_ID} (kind `"qa"`), with the JSON in the row's `title`.
 * This keeps the prediction as data in an existing table without touching the
 * Store schema and without clobbering the learner-profile display name.
 */

import { z } from "zod";
import type { Store } from "../store/store.js";
import type { LLMProvider } from "../llm/provider.js";
import type { Rubric } from "../rubric/types.js";
import type { ExpeditionStop } from "../ingest/expedition-order.js";
import type { TopicOutcome } from "../grader/compose.js";
import { gradeAnswer } from "../grader/grade.js";
import { isExamUnlocked } from "../readiness/score.js";
import { readOpaqueDoc, storeOpaqueDoc, type OpaqueDocSpec } from "../store/opaque-doc.js";
import {
  formatClosedBookQuestion,
  type TopicPromptContext,
} from "../interviewer/topic-prompt.js";

/**
 * The injectable interactive boundary for the exam. Mirrors the U9 session IO
 * shape (so the exam is testable without real prompts) but threads the topic id
 * so a closed-book question can be asked per topic. Tests inject a scripted IO.
 */
export interface ExamIO {
  /** Ask the closed-book question for `topicId`; resolve to the learner's answer. */
  ask(prompt: string, topicId: string): Promise<string>;
  /** Emit a line of exam output. */
  print(msg: string): void;
}

/** One topic's exam result: the deterministically-composed outcome + reasons. */
export interface ExamTopicResult {
  /** The expedition topic id (the rubric/topic key). */
  topicId: string;
  /** The host-composed topic outcome (the grader cannot set this). */
  outcome: TopicOutcome;
  /** Indices of grounded rubric elements left unsatisfied (the failing reasons). */
  unsatisfied: number[];
}

/**
 * The predicted readiness verdict — computed by host code over the per-topic
 * composed outcomes. This is a PREDICTION; it is NOT "done".
 */
export interface ExamVerdict {
  /**
   * True iff EVERY graded topic composed to `passing`. Deterministic host code,
   * never a model field.
   */
  ready: boolean;
  /** Per-topic breakdown, in the order topics were examined. */
  topics: ExamTopicResult[];
}

export interface ExamResult {
  /** True ⇒ exam mode was locked (readiness below threshold); nothing was run. */
  locked: boolean;
  /** The predicted verdict — present only when the exam actually ran. */
  verdict?: ExamVerdict;
}

export interface ExamDeps {
  store: Store;
  /** A GATE-WRAPPED grader provider (datamarking applies); host composes verdicts. */
  grader: LLMProvider;
  /** The pedagogical expedition order (R7); topic id is each stop's `file`. */
  expedition: ExpeditionStop[];
  /** Per-topic validated rubrics, keyed by topic id. */
  rubrics: Map<string, Rubric>;
  /** The interactive boundary (scripted in tests). */
  io: ExamIO;
  /** Domain + industry framing for concept-first closed-book questions. */
  topicPrompt?: TopicPromptContext;
  /** Clock; defaults to `Date.now`. */
  now?: () => number;
}

/** Reserved corpus-row id the predicted exam verdict is persisted under. */
export const EXAM_PREDICTION_ID = "__exam_prediction__";

/** The persisted shape of the prediction (opaque JSON in a corpus row's title). */
export interface StoredExamPrediction {
  /** A discriminator marking this as a prediction record (never "done"). */
  kind: "exam-prediction";
  /** The predicted readiness — a PREDICTION, compared to a real interview in U14. */
  ready: boolean;
  /** Per-topic outcomes at prediction time. */
  topics: ExamTopicResult[];
  /** Epoch milliseconds the prediction was recorded. */
  predictedAt: number;
}

/** Zod schema for one persisted per-topic exam result. */
const examTopicResultSchema = z.object({
  topicId: z.string(),
  outcome: z.enum(["passing", "incomplete"]),
  unsatisfied: z.array(z.number()),
}) satisfies z.ZodType<ExamTopicResult>;

/** Zod schema the persisted prediction is validated against (drift = loud). */
const storedExamPredictionSchema = z.object({
  kind: z.literal("exam-prediction"),
  ready: z.boolean(),
  topics: z.array(examTopicResultSchema),
  predictedAt: z.number(),
}) satisfies z.ZodType<StoredExamPrediction>;

const EXAM_PREDICTION_SPEC: OpaqueDocSpec<StoredExamPrediction> = {
  id: EXAM_PREDICTION_ID,
  kind: "qa",
  schema: storedExamPredictionSchema,
};

/**
 * Build the closed-book topic queue from the expedition order: each stop's
 * `file` is its topic id, de-duplicated, keeping only stops that have a rubric.
 */
function examQueue(deps: ExamDeps): string[] {
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const stop of deps.expedition) {
    if (!seen.has(stop.file) && deps.rubrics.has(stop.file)) {
      seen.add(stop.file);
      queue.push(stop.file);
    }
  }
  return queue;
}

/**
 * Persist the predicted verdict as an OPAQUE JSON corpus row under the reserved
 * id — no schema change. Validates against the schema before writing.
 */
function persistPrediction(store: Store, prediction: StoredExamPrediction): void {
  storeOpaqueDoc(store, EXAM_PREDICTION_SPEC, prediction);
}

/**
 * Read back a previously-persisted exam prediction, or `null` if none exists.
 * A row that parses but fails the schema throws {@link OpaqueDocDriftError}
 * (drift is loud, not silently `null`).
 */
export function readStoredPrediction(store: Store): StoredExamPrediction | null {
  return readOpaqueDoc(store, EXAM_PREDICTION_SPEC);
}

/**
 * Run the single-pass exam. Resolves to an {@link ExamResult}: either `locked`
 * (nothing run, no fabrication) or a predicted verdict computed deterministically
 * from per-topic composed outcomes, with the prediction persisted for U14.
 */
export async function runExam(deps: ExamDeps): Promise<ExamResult> {
  const now = deps.now ?? Date.now;
  const io = deps.io;

  // GATE: only run when the U10 readiness threshold has unlocked exam mode.
  if (!isExamUnlocked(deps.store.readiness.list())) {
    io.print(
      "Exam mode is locked. Master more topics in `tutor spar` before sitting the exam.",
    );
    return { locked: true };
  }

  io.print(
    "Closed-book exam: answer every topic from memory. This produces a PREDICTED readiness verdict, not a final pass.",
  );

  const queue = examQueue(deps);
  const topics: ExamTopicResult[] = [];

  for (const topicId of queue) {
    const rubric = deps.rubrics.get(topicId)!;
    const stop = deps.expedition.find((s) => s.file === topicId);
    const answer = await io.ask(
      formatClosedBookQuestion(topicId, stop, deps.topicPrompt),
      topicId,
    );

    // SINGLE low-temperature pass per topic (gradeAnswer uses temperature 0).
    // No ensemble, no order-balancing — deferred to Follow-Up.
    const graded = await gradeAnswer(rubric, answer, { grader: deps.grader });

    topics.push({
      topicId,
      outcome: graded.composed.outcome,
      unsatisfied: graded.composed.unsatisfied,
    });
  }

  // The overall predicted verdict is DETERMINISTIC HOST CODE over per-topic
  // composed outcomes — never a model-emitted aggregate.
  const ready = topics.length > 0 && topics.every((t) => t.outcome === "passing");
  const verdict: ExamVerdict = { ready, topics };

  // Persist the PREDICTION for the U14 prediction-vs-real comparison.
  const prediction: StoredExamPrediction = {
    kind: "exam-prediction",
    ready,
    topics,
    predictedAt: now(),
  };
  persistPrediction(deps.store, prediction);

  io.print(
    `Predicted verdict: ${ready ? "READY (prediction)" : "NOT READY (prediction)"} — ${topics.length} topics examined.`,
  );

  return { locked: false, verdict };
}
