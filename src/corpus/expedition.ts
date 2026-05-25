/**
 * Expedition narrative synthesis (R3, R6).
 *
 * Builds the dependency-ordered teaching narrative ON TOP OF U3's expedition
 * ordering. This module is DELIBERATELY NOT an ordering module: U3
 * (`ingest/expedition-order.ts`) owns the pedagogical sequence (foundational
 * docs → domain concepts → implementation → plumbing). Here we walk the stops
 * in the order we are given and synthesize one narrative per stop. We never
 * re-sort — re-deriving order would duplicate (and could contradict) U3.
 *
 * GROUND-TRUTH RULE (R6): when a doc claims behavior X but the cited code does
 * Y, the narrative must teach Y (the code) and the topic is flagged as `drift`
 * with a note. Code is ground truth over docs.
 *
 * SECURITY: like the rest of `src/corpus`, this module receives an ALREADY
 * GATED {@link LLMProvider} (the U4 egress gate wraps the builder before any
 * corpus module sees it). It never imports a vendor SDK and never constructs a
 * raw adapter, so every excerpt it sends is secret-scanned + redacted in
 * trusted code before egress. The doc claim is the one input that may disagree
 * with the code; the prompt instructs the builder to side with the code.
 */

import { z } from "zod";
import type { LLMProvider } from "../llm/provider.js";
import type { ExpeditionStop } from "../ingest/expedition-order.js";

/** One stop from U3 plus the source material the narrative is built from. */
export interface ExpeditionTopicInput {
  /** The ordered stop from U3 — its position in the array IS the teaching order. */
  stop: ExpeditionStop;
  /** The code excerpt this stop teaches (already gated/redacted upstream). */
  codeExcerpt: string;
  /**
   * A documentation claim about this stop's behavior, if any. When it disagrees
   * with `codeExcerpt`, the narrative teaches the code and `drift` is set.
   */
  docClaim?: string;
}

/** One synthesized topic in the expedition narrative. */
export interface ExpeditionTopic {
  /** File path of the stop (carried from U3). */
  file: string;
  /** Why this stop sits where it does (carried verbatim from U3). */
  reason: ExpeditionStop["reason"];
  /** Display symbols/headings for the stop (carried from U3). */
  symbols: string[];
  /** The teaching narrative for this stop. */
  narrative: string;
  /** True when the doc claim contradicted the code (R6 drift flag). */
  drift: boolean;
  /** Present only when `drift` is true: what the doc said vs what the code does. */
  driftNote?: string;
}

export interface BuildExpeditionDeps {
  /** A GATED provider (the only egress path) — never a raw adapter. */
  provider: LLMProvider;
}

/**
 * The per-topic structured-output contract. Only `narrative` is essential; the
 * model reliably returns it. `drift` is a flag the model frequently omits when
 * there's no doc/code conflict, so it defaults to `false` rather than being
 * required (a missing flag must not fail the whole onboard) — and host code
 * ignores it anyway unless a `docClaim` was provided. `driftNote` accompanies a
 * true `drift`; host code drops it when `drift` is false (exactOptionalPropertyTypes-safe).
 */
const topicSchema = z.object({
  narrative: z.string().min(1),
  drift: z.boolean().optional().default(false),
  driftNote: z.string().optional(),
});

const SYSTEM_PROMPT = [
  "You write a terse teaching narrative for ONE stop on a code-learning",
  "expedition. The reader follows stops in a fixed pedagogical order that is",
  "already decided — do NOT reorder or rank; explain only THIS stop.",
  "",
  "GROUND-TRUTH RULE: the CODE is authoritative. If a documentation claim is",
  "provided and it disagrees with the code excerpt, teach what the CODE does,",
  "set drift=true, and put the conflict in driftNote (doc said X; code does Y).",
  "If there is no doc claim, or it agrees with the code, set drift=false and",
  "omit driftNote.",
  "",
  'Return JSON: { narrative, drift (boolean), driftNote? }.',
].join("\n");

function buildUserMessage(input: ExpeditionTopicInput): string {
  const parts = [
    `Stop: ${input.stop.file} (${input.stop.reason})`,
    `Symbols: ${input.stop.symbols.join(", ")}`,
    "",
    "Code excerpt (GROUND TRUTH):",
    input.codeExcerpt,
  ];
  if (input.docClaim !== undefined) {
    parts.push("", "Documentation claim (may be stale — code wins):", input.docClaim);
  }
  return parts.join("\n");
}

/**
 * Synthesize the expedition narrative. Stops are consumed in the order given
 * (U3 owns ordering); one provider call per stop produces its narrative and
 * drift flag. The output array is the same length and order as the input.
 */
export async function buildExpedition(
  inputs: ExpeditionTopicInput[],
  deps: BuildExpeditionDeps,
): Promise<ExpeditionTopic[]> {
  const topics: ExpeditionTopic[] = [];

  // Sequential (not Promise.all) so the order is preserved and a scripted/fake
  // provider replaying a per-topic queue lines up deterministically.
  for (const input of inputs) {
    const { value } = await deps.provider.completeStructured(topicSchema, {
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: buildUserMessage(input) },
      ],
      temperature: 0,
    });

    const topic: ExpeditionTopic = {
      file: input.stop.file,
      reason: input.stop.reason,
      symbols: input.stop.symbols,
      narrative: value.narrative,
      // Drift is only meaningful when there was a doc claim to disagree with.
      drift: input.docClaim !== undefined && value.drift === true,
    };
    if (topic.drift && value.driftNote !== undefined) {
      topic.driftNote = value.driftNote;
    }
    topics.push(topic);
  }

  return topics;
}
