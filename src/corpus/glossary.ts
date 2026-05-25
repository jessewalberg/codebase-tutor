/**
 * Glossary synthesis (R4).
 *
 * Produces a domain-aware glossary: the vocabulary a learner needs to discuss
 * the target codebase fluently. Terms come in two flavors —
 *   - `domain`  — industry/problem-space vocabulary (e.g. "0DTE", "oracle");
 *   - `project` — names the codebase coins for its own concepts (e.g. symbols
 *                 and abstractions surfaced by the repo-map, like `mintPair`).
 *
 * These glossary terms are also the seed for the U11 spaced-repetition deck, so
 * each term is an atomic { term, definition } pair.
 *
 * SECURITY: receives an ALREADY GATED {@link LLMProvider} (the U4 egress gate
 * wraps the builder before any corpus module sees it). It never imports a
 * vendor SDK and never constructs a raw adapter — every signal it sends is
 * secret-scanned + redacted in trusted code before egress.
 */

import { z } from "zod";
import type { LLMProvider } from "../llm/provider.js";

/** The signals the glossary is built from (already ingested + gated upstream). */
export interface GlossaryInput {
  /** The inferred domain, for framing the industry vocabulary. */
  domain: string;
  /** Industry key concepts (e.g. from `research.ts`). */
  domainConcepts: string[];
  /** Salient project-coined symbol names from the repo-map. */
  projectSymbols: string[];
}

/** The kind of term: industry/problem-space vs. project-coined. */
export type TermKind = "domain" | "project";

/** One atomic glossary entry (also the seed shape for the SRS deck). */
export interface GlossaryTerm {
  term: string;
  definition: string;
  kind: TermKind;
}

export interface Glossary {
  domain: string;
  terms: GlossaryTerm[];
}

export interface BuildGlossaryDeps {
  /** A GATED provider (the only egress path) — never a raw adapter. */
  provider: LLMProvider;
}

const TERM_KINDS = ["domain", "project"] as const;

const glossarySchema = z.object({
  terms: z.array(
    z.object({
      term: z.string().min(1),
      definition: z.string().min(1),
      kind: z.enum(TERM_KINDS),
    }),
  ),
});

const SYSTEM_PROMPT = [
  "You build a glossary for a learner onboarding a codebase. Produce atomic",
  "{ term, definition } pairs. Mark each term's kind: 'domain' for industry /",
  "problem-space vocabulary, 'project' for names this codebase coins for its own",
  "concepts. Definitions are one or two terse sentences. Do not invent terms that",
  "are absent from the provided signals.",
  "",
  'Return JSON: { terms: [{ term, definition, kind }] }.',
].join("\n");

function buildUserMessage(input: GlossaryInput): string {
  return [
    `Domain: ${input.domain}`,
    "",
    "Domain concepts:",
    input.domainConcepts.join(", "),
    "",
    "Project symbols:",
    input.projectSymbols.join(", "),
  ].join("\n");
}

/**
 * Build the glossary. Domain + project terms are produced in a single gated,
 * structured call and host-re-validated against {@link glossarySchema}.
 */
export async function buildGlossary(
  input: GlossaryInput,
  deps: BuildGlossaryDeps,
): Promise<Glossary> {
  const { value } = await deps.provider.completeStructured(glossarySchema, {
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: buildUserMessage(input) },
    ],
    temperature: 0,
  });

  return {
    domain: input.domain,
    terms: value.terms.map((t) => ({
      term: t.term,
      definition: t.definition,
      kind: t.kind,
    })),
  };
}
