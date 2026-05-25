/**
 * The sparring session loop (R7, R9, R10, R17) — the interactive interviewer.
 *
 * `runSession` orchestrates one closed-book session:
 *
 *   1. DECLARE the closed-book honor boundary (R17). We cannot enforce it; we
 *      state it. Graded sessions assume no peeking.
 *   2. BUILD THE QUEUE: unresolved weak spots from the Store resurface FIRST as
 *      INTERRUPTS (R10, AE3), ahead of new expedition material; then the
 *      expedition order (R7), de-duplicated, capped at `maxTopics`.
 *   3. ASK each topic closed-book, take a free-form typed answer via the
 *      injectable {@link SessionIO} (never a real prompt in tests).
 *      - "I don't know" ⇒ IMMEDIATE reveal + mark weak (a clean concession,
 *        distinct from a wrong answer's correction probe).
 *      - otherwise GRADE with the gate-wrapped grader (per-element verdicts;
 *        host composes the outcome — the LLM never passes a learner).
 *      - if incomplete, drive a BOUNDED follow-up chain (correction probe for a
 *        `wrong` element, elicitation for a `missing` one). On exhaustion:
 *        reveal + mark weak (AE8).
 *   4. PERSIST readiness per covered topic and weak spots for revealed topics.
 *   5. PAUSE/RESUME: if `ask` returns {@link PAUSE_TOKEN}, stop and return the
 *      preserved queue + readiness so a later call resumes exactly there.
 *   6. END-OF-SESSION FEEDBACK: topics covered + a readiness note + next preview.
 *
 * VOICE IS INLINED HERE (per the plan — no `voice.ts`): every question is a
 * single terse sentence, carries NO affirmation prefix ("Great!", "Correct!"),
 * and never restates the learner's own answer back at them.
 *
 * The interactive I/O sits behind {@link SessionIO} so tests inject scripted
 * answers and record prints; the default impl (CLI) wraps `@inquirer/prompts`.
 */

import type { Store, NewWeakSpot, Readiness } from "../store/store.js";
import type { LLMProvider } from "../llm/provider.js";
import type { Rubric } from "../rubric/types.js";
import type { ExpeditionStop } from "../ingest/expedition-order.js";
import { gradeAnswer, type ElementVerdict } from "../grader/grade.js";
import { DEFAULT_FOLLOWUP_BUDGET, nextFollowup, type GapStatus } from "./followup.js";
import { nextProbe } from "../grader/probes.js";
import { reveal } from "./reveal.js";
import { scoreTopic, type GroundedCounts, type TopicSignals } from "../readiness/score.js";
import {
  formatClosedBookQuestion,
  type TopicPromptContext,
} from "./topic-prompt.js";

/**
 * The injectable interactive boundary. `ask` returns the learner's typed answer;
 * `print` emits a line of session output. Returning {@link PAUSE_TOKEN} from
 * `ask` signals an intentional pause.
 */
export interface SessionIO {
  ask(prompt: string): Promise<string>;
  print(msg: string): void;
}

/** Sentinel an IO returns from `ask` to pause the session with preserved state. */
export const PAUSE_TOKEN = "::pause::";

/** Preserved session state for pause/resume (queue + readiness snapshot). */
export interface SessionState {
  /** Topic ids still queued (not yet covered), in order. */
  remaining: string[];
  /** Readiness rows written so far this session (topic id → 0..1 score). */
  readiness: { topicId: string; score: number }[];
}

export interface SessionDeps {
  store: Store;
  /** A GATE-WRAPPED grader provider (datamarking applies); host composes verdicts. */
  grader: LLMProvider;
  io: SessionIO;
  /** The pedagogical expedition order (R7); topic id is each stop's `file`. */
  expedition: ExpeditionStop[];
  /** Per-topic validated rubrics, keyed by topic id. */
  rubrics: Map<string, Rubric>;
  /** Clock; defaults to `Date.now`. */
  now?: () => number;
  /** Bounded follow-up budget per topic (default {@link DEFAULT_FOLLOWUP_BUDGET}). */
  followupBudget?: number;
  /** Cap on topics covered this session (the bounded queue). */
  maxTopics?: number;
  /** Domain + industry framing for concept-first closed-book questions. */
  topicPrompt?: TopicPromptContext;
  /** Resume from a previously preserved {@link SessionState}. */
  resumeFrom?: SessionState;
}

export interface SessionResult {
  /** Topic ids actually asked, in the order they were asked. */
  askedOrder: string[];
  /** Topic ids whose answer was revealed (and marked weak). */
  revealed: string[];
  /** True when the session paused (vs. ran to the end of the queue). */
  paused: boolean;
  /** Preserved state — for resuming a paused session. */
  state: SessionState;
}

/**
 * Build the topic queue: unresolved weak spots FIRST (interrupts, AE3), then the
 * expedition order, de-duplicated, capped at `maxTopics`. A resume uses the
 * preserved queue verbatim.
 */
function buildQueue(deps: SessionDeps): string[] {
  if (deps.resumeFrom !== undefined) {
    return [...deps.resumeFrom.remaining];
  }

  const seen = new Set<string>();
  const queue: string[] = [];
  const push = (topicId: string): void => {
    if (!seen.has(topicId) && deps.rubrics.has(topicId)) {
      seen.add(topicId);
      queue.push(topicId);
    }
  };

  // Weak spots resurface as interrupts, oldest first (the repo lists by createdAt).
  for (const entry of deps.store.weakSpots.list()) {
    push(entry.topicId);
  }
  // Then new expedition material, in pedagogical order.
  for (const stop of deps.expedition) {
    push(stop.file);
  }

  const cap = deps.maxTopics ?? queue.length;
  return queue.slice(0, cap);
}

/** Lookup an expedition stop by topic id (file path or `concept:…` key). */
function stopForTopic(
  expedition: readonly ExpeditionStop[],
  topicId: string,
): ExpeditionStop | undefined {
  return expedition.find((s) => s.file === topicId);
}

/** Detect a clean "I don't know" concession (case/spacing tolerant). */
function isDontKnow(answer: string): boolean {
  return /^\s*i\s*do?n'?t\s*know\b/i.test(answer.trim()) || /^\s*idk\b/i.test(answer.trim());
}

/** Map the first unsatisfied grounded element to a follow-up gap kind. */
function gapStatusFor(
  unsatisfiedIndex: number,
  verdicts: readonly ElementVerdict[],
): GapStatus {
  const v = verdicts.find((x) => x.elementId === unsatisfiedIndex);
  // `wrong` earns a correction probe; a missing/absent verdict earns elicitation.
  return v?.status === "wrong" ? "wrong" : "missing";
}

/**
 * Tally how the GROUNDED rubric elements scored, from the latest per-element
 * verdicts. A grounded element with no verdict (the grader never scored it) is
 * counted `missing` — mirroring `compose.ts`'s "absent ⇒ unsatisfied" rule. Only
 * grounded elements count toward readiness (inferred elements never alone gate).
 */
function groundedCountsOf(
  rubric: Rubric,
  verdicts: readonly ElementVerdict[],
): GroundedCounts {
  const statusById = new Map<number, ElementVerdict["status"]>();
  for (const v of verdicts) statusById.set(v.elementId, v.status);

  const counts: GroundedCounts = { present: 0, missing: 0, wrong: 0 };
  rubric.elements.forEach((element, index) => {
    if (element.tier !== "grounded") return;
    const status = statusById.get(index);
    if (status === "present") counts.present += 1;
    else if (status === "wrong") counts.wrong += 1;
    else counts.missing += 1; // missing OR absent verdict
  });
  return counts;
}

/**
 * Compose a readiness row from the topic's session signals via the canonical
 * {@link scoreTopic} formula (R11): grounded coverage + follow-up survival, with
 * a reveal hard-capping below mastery. Replaces the prior 0.3/1.0 placeholder.
 */
function readinessFor(
  topicId: string,
  signals: TopicSignals,
  now: number,
): Readiness {
  const { score, status } = scoreTopic(signals);
  return { topicId, score, status, updatedAt: now };
}

/**
 * Run one sparring session. Resolves to a {@link SessionResult} whether the
 * session completed or paused; side effects (readiness, weak spots) are written
 * through the Store as topics are covered.
 */
export async function runSession(deps: SessionDeps): Promise<SessionResult> {
  const now = deps.now ?? Date.now;
  const budget = deps.followupBudget ?? DEFAULT_FOLLOWUP_BUDGET;
  const io = deps.io;

  const queue = buildQueue(deps);
  const askedOrder: string[] = [];
  const revealed: string[] = [];
  const readinessWritten = deps.resumeFrom ? [...deps.resumeFrom.readiness] : [];

  // Closed-book honor boundary (R17): we declare it; we cannot enforce it.
  io.print(
    "This is a closed-book session. Answer from memory — no peeking at the code or notes.",
  );

  const markWeak = (entry: NewWeakSpot): void => {
    deps.store.weakSpots.add(entry);
  };

  const writeReadiness = (topicId: string, signals: TopicSignals): void => {
    const row = readinessFor(topicId, signals, now());
    deps.store.readiness.upsert(row);
    readinessWritten.push({ topicId, score: row.score });
  };

  // Signals for a topic that was conceded ("I don't know") or revealed without
  // any grounded coverage: nothing demonstrated, model answer shown.
  const revealedSignals = (budget: number): TopicSignals => ({
    attempted: true,
    revealed: true,
    grounded: { present: 0, missing: 0, wrong: 0 },
    followup: { attemptsUsed: 0, budget },
  });

  // Resolve any pre-existing weak spots we are about to revisit so they don't
  // resurface forever; a fresh failure this session re-logs them.
  const openWeakByTopic = new Map<string, number[]>();
  for (const w of deps.store.weakSpots.list()) {
    const ids = openWeakByTopic.get(w.topicId) ?? [];
    ids.push(w.id);
    openWeakByTopic.set(w.topicId, ids);
  }

  let paused = false;
  let index = 0;
  for (; index < queue.length; index += 1) {
    const topicId = queue[index]!;
    const rubric = deps.rubrics.get(topicId)!;
    const isInterrupt = (openWeakByTopic.get(topicId)?.length ?? 0) > 0;

    if (isInterrupt) {
      io.print(`Revisiting a weak spot before new material.`);
    }

    const stop = stopForTopic(deps.expedition, topicId);
    const question = formatClosedBookQuestion(topicId, stop, deps.topicPrompt);
    const answer = await io.ask(question);
    if (answer === PAUSE_TOKEN) {
      paused = true;
      break;
    }
    askedOrder.push(topicId);

    // Mark this topic's prior weak spots resolved; a failure below re-logs it.
    for (const id of openWeakByTopic.get(topicId) ?? []) {
      deps.store.weakSpots.resolve(id);
    }

    // "I don't know" ⇒ immediate reveal + mark weak (no correction probe).
    if (isDontKnow(answer)) {
      const r = reveal(rubric, "dont-know", now());
      io.print(r.modelAnswer);
      markWeak(r.weakSpot);
      revealed.push(topicId);
      writeReadiness(topicId, revealedSignals(budget));
      continue;
    }

    // Grade, then drive a bounded follow-up chain until complete or exhausted.
    let result = await gradeAnswer(rubric, answer, { grader: deps.grader });
    let attemptsUsed = 0;
    let pausedInFollowup = false;
    let probeFired = false;

    while (result.composed.outcome !== "passing") {
      const firstUnsatisfied = result.composed.unsatisfied[0];
      if (firstUnsatisfied === undefined) break; // defensive — no grounded gap
      const element = rubric.elements[firstUnsatisfied]!;
      const gap = gapStatusFor(firstUnsatisfied, result.verdicts);

      // Bluff-resistant probe (R9, AE7): fluency is not understanding. Once per
      // topic, alongside the gap follow-up, attack the gap with a deterministic
      // counterfactual/predict/locate probe a memorized-prose answer can't pass.
      if (!probeFired) {
        probeFired = true;
        const probe = nextProbe(element, answer);
        const probeReply = await io.ask(probe.question);
        if (probeReply === PAUSE_TOKEN) {
          pausedInFollowup = true;
          break;
        }
        attemptsUsed += 1;
        if (isDontKnow(probeReply)) break;
        result = await gradeAnswer(rubric, probeReply, { grader: deps.grader });
        continue;
      }

      const followup = nextFollowup(element, gap, answer, attemptsUsed, budget);
      if (followup === null) break; // budget spent ⇒ reveal below

      const probeAnswer = await io.ask(followup.question);
      if (probeAnswer === PAUSE_TOKEN) {
        pausedInFollowup = true;
        break;
      }
      attemptsUsed += 1;

      // A concession mid-chain also reveals immediately.
      if (isDontKnow(probeAnswer)) break;

      result = await gradeAnswer(rubric, probeAnswer, { grader: deps.grader });
    }

    if (pausedInFollowup) {
      // The topic was asked but not resolved; treat as paused after this topic.
      paused = true;
      index += 1; // this topic is consumed (covered); resume continues past it
      break;
    }

    const grounded = groundedCountsOf(rubric, result.verdicts);
    if (result.composed.outcome === "passing") {
      writeReadiness(topicId, {
        attempted: true,
        revealed: false,
        grounded,
        followup: { attemptsUsed, budget },
      });
    } else {
      // Exhausted (or conceded mid-chain): reveal the model answer + mark weak.
      const r = reveal(rubric, "exhausted", now());
      io.print(r.modelAnswer);
      markWeak(r.weakSpot);
      revealed.push(topicId);
      writeReadiness(topicId, {
        attempted: true,
        revealed: true,
        grounded,
        followup: { attemptsUsed, budget },
      });
    }
  }

  const remaining = queue.slice(paused ? index : queue.length);
  const state: SessionState = { remaining, readiness: readinessWritten };

  // End-of-session feedback: covered, a readiness note, and the next preview.
  io.print(
    `Topics covered this session: ${askedOrder.length > 0 ? askedOrder.join(", ") : "none"}.`,
  );
  if (revealed.length > 0) {
    io.print(`Marked weak (resurfaces next time): ${revealed.join(", ")}.`);
  }
  io.print(
    remaining.length > 0
      ? `Next up: ${remaining[0]}.`
      : "No topics remaining in the queue.",
  );

  return { askedOrder, revealed, paused, state };
}
