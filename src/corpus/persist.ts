/**
 * Corpus persistence + rehydration (the seam that connects onboarding to the
 * runtime interviewer/exam).
 *
 * The onboarding pipeline (U3–U7) produces a corpus — glossary, expedition
 * order, expedition narrative, why-bank, validated rubrics, and the inferred
 * domain. The sparring loop (U9) and exam (U12) consume a subset of it (a Store
 * + validated rubrics + expedition order). This module is the bridge: it
 * SERIALIZES the corpus into the existing {@link Store} and REHYDRATES it later.
 *
 * PERSISTENCE STRATEGY (no schema change): the {@link Store} port (U2) exposes a
 * corpus repository keyed by `{ id, title, kind }` with no bespoke document
 * method. Rather than migrate the schema, we follow the SAME pattern the exam
 * unit already uses for its prediction row ({@link ../exam/exam.ts}): we stash
 * one OPAQUE JSON document under a reserved corpus id ({@link CORPUS_DOC_ID},
 * kind `"topic"`), with the JSON in the row's `title`. The serialized shape
 * omits the `Store` itself (it is injected at load time) and stores `rubrics` as
 * a plain object since `Map` is not JSON-serializable.
 *
 * Rubrics are keyed by topic id (each expedition stop's `file`), matching the
 * `topic` field of every {@link Rubric} the pipeline builds — so `spar`/`exam`
 * look a topic's rubric up by the same id the expedition queue iterates.
 */

import { z } from "zod";
import type { Store } from "../store/store.js";
import type { DomainDescriptor } from "./domain.js";
import type { IndustryContext } from "./research.js";
import type { Glossary } from "./glossary.js";
import type { WhyBank } from "./why-bank.js";
import type { ExpeditionStop } from "../ingest/expedition-order.js";
import type { ExpeditionTopic } from "./expedition.js";
import type { Rubric } from "../rubric/types.js";
import { readOpaqueDoc, storeOpaqueDoc, type OpaqueDocSpec } from "../store/opaque-doc.js";

/** Reserved corpus-row id the onboarded corpus document is persisted under. */
export const CORPUS_DOC_ID = "__corpus_doc__";

/**
 * The fully-rehydrated corpus an onboarded target supplies. It is a SUPERSET of
 * the `{ store, rubrics, expedition }` shape `spar`/`exam` consume, so a
 * `CorpusBundle` is structurally assignable to their `loadCorpus` injector type
 * (Liskov) while also carrying the glossary/why-bank/domain for richer views.
 */
export interface CorpusBundle {
  /** The Store this corpus lives in (injected at load — never serialized). */
  store: Store;
  /** The inferred domain frame. */
  domain: DomainDescriptor;
  /** Industry context produced during research. */
  industry: IndustryContext;
  /** The vocabulary glossary (also the SRS seed). */
  glossary: Glossary;
  /** The pedagogical expedition order (R7); topic id is each stop's `file`. */
  expedition: ExpeditionStop[];
  /** The synthesized per-stop teaching narrative. */
  expeditionTopics: ExpeditionTopic[];
  /** The design-rationale "why" bank. */
  whyBank: WhyBank;
  /** Per-topic validated rubrics, keyed by topic id (the stop `file`). */
  rubrics: Map<string, Rubric>;
}

/** The JSON-serializable document (everything in {@link CorpusBundle} but `store`). */
interface SerializedCorpus {
  /** Discriminator marking this row as a corpus document. */
  kind: "corpus-doc";
  domain: DomainDescriptor;
  industry: IndustryContext;
  glossary: Glossary;
  expedition: ExpeditionStop[];
  expeditionTopics: ExpeditionTopic[];
  whyBank: WhyBank;
  /** Rubrics as a plain object (Map is not JSON-serializable); key = topic id. */
  rubrics: Record<string, Rubric>;
}

// --- Zod schemas for the persisted corpus doc (drift surfaces loudly) -------

const domainSchema = z.object({
  domain: z.string(),
  confidence: z.number(),
  signals: z.array(z.string()),
});

const industrySchema = z.object({
  domain: z.string(),
  summary: z.string(),
  keyConcepts: z.array(z.string()),
  sources: z.array(z.string()),
  webAvailable: z.boolean(),
  warnings: z.array(z.string()),
});

const glossarySchema = z.object({
  domain: z.string(),
  terms: z.array(
    z.object({
      term: z.string(),
      definition: z.string(),
      kind: z.enum(["domain", "project"]),
    }),
  ),
});

const expeditionStopSchema = z.object({
  kind: z.enum(["doc", "code"]),
  file: z.string(),
  symbols: z.array(z.string()),
  reason: z.enum(["foundational-doc", "domain-concept", "implementation", "plumbing"]),
  priority: z.number(),
});

const expeditionTopicSchema = z.object({
  file: z.string(),
  reason: z.enum(["foundational-doc", "domain-concept", "implementation", "plumbing"]),
  symbols: z.array(z.string()),
  narrative: z.string(),
  drift: z.boolean(),
  driftNote: z.string().optional(),
});

const whyBankSchema = z.object({
  domain: z.string(),
  entries: z.array(
    z.object({
      topic: z.string(),
      rationale: z.string(),
      source: z.enum(["decision-record", "commit", "pr", "inferred"]),
      recordId: z.string().optional(),
    }),
  ),
});

const citationSchema = z.object({
  file: z.string(),
  symbol: z.string().optional(),
  span: z.object({ startByte: z.number(), endByte: z.number() }).optional(),
});

const rubricSchema = z.object({
  topic: z.string(),
  elements: z.array(
    z.object({
      claim: z.string(),
      kind: z.enum(["behavior", "rationale"]),
      citation: citationSchema,
      tier: z.enum(["grounded", "inferred"]),
    }),
  ),
});

/** The full corpus-doc schema; reads `safeParse` against it so drift is loud. */
const serializedCorpusSchema = z.object({
  kind: z.literal("corpus-doc"),
  domain: domainSchema,
  industry: industrySchema,
  glossary: glossarySchema,
  expedition: z.array(expeditionStopSchema),
  expeditionTopics: z.array(expeditionTopicSchema),
  whyBank: whyBankSchema,
  rubrics: z.record(z.string(), rubricSchema),
}) as unknown as z.ZodType<SerializedCorpus>;

const CORPUS_DOC_SPEC: OpaqueDocSpec<SerializedCorpus> = {
  id: CORPUS_DOC_ID,
  kind: "topic",
  schema: serializedCorpusSchema,
};

/** What {@link persistCorpus} accepts — a {@link CorpusBundle} without the Store. */
export type CorpusToPersist = Omit<CorpusBundle, "store">;

/**
 * Persist the onboarded corpus into the Store as a single opaque JSON row under
 * the reserved id. Idempotent: re-onboarding the same target upserts the row.
 */
export function persistCorpus(store: Store, corpus: CorpusToPersist): void {
  const rubrics: Record<string, Rubric> = {};
  for (const [topicId, rubric] of corpus.rubrics) {
    rubrics[topicId] = rubric;
  }

  const doc: SerializedCorpus = {
    kind: "corpus-doc",
    domain: corpus.domain,
    industry: corpus.industry,
    glossary: corpus.glossary,
    expedition: corpus.expedition,
    expeditionTopics: corpus.expeditionTopics,
    whyBank: corpus.whyBank,
    rubrics,
  };

  storeOpaqueDoc(store, CORPUS_DOC_SPEC, doc);
}

/**
 * Rehydrate the onboarded corpus from the Store, or `null` when nothing has been
 * onboarded (or the reserved row is not valid JSON). A row that PARSES but fails
 * the corpus schema throws {@link OpaqueDocDriftError} (drift is loud). The
 * returned bundle carries the live `store` so callers can read/write learner
 * state against the same DB the corpus lives in.
 */
export function loadCorpus(store: Store): CorpusBundle | null {
  const parsed = readOpaqueDoc(store, CORPUS_DOC_SPEC);
  if (parsed === null) return null;

  const rubrics = new Map<string, Rubric>();
  for (const [topicId, rubric] of Object.entries(parsed.rubrics)) {
    rubrics.set(topicId, rubric);
  }

  return {
    store,
    domain: parsed.domain,
    industry: parsed.industry,
    glossary: parsed.glossary,
    expedition: parsed.expedition,
    expeditionTopics: parsed.expeditionTopics,
    whyBank: parsed.whyBank,
    rubrics,
  };
}
