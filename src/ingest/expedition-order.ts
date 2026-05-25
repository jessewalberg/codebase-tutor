import type { RankedTag } from "./repomap.js";

/**
 * Pedagogical expedition ordering — DELIBERATELY DISTINCT from PageRank.
 *
 * PageRank (repomap.ts) answers "what context is worth including in the budget".
 * Raw centrality front-loads utility/plumbing (loggers, helpers) because
 * everything references them. That is the wrong *teaching* order. A learner
 * should start with the foundational reading (the target's own roadmap /
 * architecture / ADR docs) and the domain concepts, then descend into the
 * implementation and finally the plumbing.
 *
 * So this step biases toward:
 *   1. the target's own roadmap/architecture/ADR docs (foundational reading),
 *   2. modules whose defined symbols match known domain concepts,
 * and only uses centrality as a tie-breaker/fallback. This is why a high-fan-in
 * utility can outrank a domain module in `rankTags` yet come AFTER it here.
 */

export type DocKind = "roadmap" | "architecture" | "adr" | "readme" | "other";

/** A documentation signal from the target's own docs/ tree. */
export interface DocSignal {
  path: string;
  kind: DocKind;
  /** Domain-concept names this doc mentions (used to wire docs to code stops). */
  mentions: string[];
}

export interface ExpeditionInput {
  /** The target's own foundational docs. */
  docs: DocSignal[];
  /** Domain-concept symbol names (from domain inference / glossary seed). */
  domainConcepts: string[];
}

export type StopKind = "doc" | "code";

/** One ordered stop on the learning expedition. */
export interface ExpeditionStop {
  kind: StopKind;
  /** File path of the stop (doc path or code file). */
  file: string;
  /** Display symbols/headings for the stop. */
  symbols: string[];
  /** Why this stop landed where it did (for explainability/tests). */
  reason: "foundational-doc" | "domain-concept" | "implementation" | "plumbing";
  /** The pedagogical priority used for ordering (higher teaches earlier). */
  priority: number;
}

/** Foundational docs sort first; ADR/architecture/roadmap before generic readme. */
const DOC_KIND_PRIORITY: Readonly<Record<DocKind, number>> = {
  roadmap: 4,
  architecture: 4,
  adr: 3,
  readme: 2,
  other: 1,
};

/**
 * Derive the pedagogical ordering. The result is foundational docs first, then
 * domain-concept code, then remaining code by descending centrality.
 *
 * Centrality is intentionally a *weak* signal here (a small bonus / tie-break),
 * NOT the primary key — that is what makes "pedagogical != centrality" hold.
 */
export function deriveExpeditionOrder(
  ranked: RankedTag[],
  input: ExpeditionInput,
): ExpeditionStop[] {
  const domain = new Set(input.domainConcepts);

  // No pedagogical signal at all → there is nothing to bias toward, so fall
  // back to pure centrality ordering (the repo-map ranking, best-first). This
  // is the ONLY mode where the highest-centrality node leads.
  if (input.docs.length === 0 && domain.size === 0) {
    return ranked.map((tag) => ({
      kind: "code" as const,
      file: tag.file,
      symbols: tag.symbols,
      reason: "implementation" as const,
      priority: tag.score,
    }));
  }

  // Foundational doc stops: highest pedagogical priority. Wire each doc to its
  // own kind priority so ADR/architecture/roadmap lead the reading.
  const docStops: ExpeditionStop[] = input.docs.map((doc) => ({
    kind: "doc" as const,
    file: doc.path,
    symbols: doc.mentions,
    reason: "foundational-doc" as const,
    // Base 1000 keeps every foundational doc ahead of all code stops.
    priority: 1000 + DOC_KIND_PRIORITY[doc.kind],
  }));

  // Code stops: domain-concept modules outrank everything else; the rest fall
  // back to centrality (their normalized PageRank score) as a weak signal.
  const codeStops: ExpeditionStop[] = ranked.map((tag) => {
    const isDomain = tag.symbols.some((s) => domain.has(s));
    if (isDomain) {
      return {
        kind: "code" as const,
        file: tag.file,
        symbols: tag.symbols,
        reason: "domain-concept" as const,
        // Domain concepts sit in [500, 600): always above non-domain code,
        // always below foundational docs. Centrality only orders *within* the
        // domain-concept band.
        priority: 500 + Math.min(tag.score, 1) * 100,
      };
    }
    // Non-domain code: distinguish implementation from pure plumbing. A pure
    // sink (high in-degree, zero out-degree) reads as plumbing and teaches last.
    const isPlumbing = tag.outDegree === 0 && tag.inDegree > 0;
    return {
      kind: "code" as const,
      file: tag.file,
      symbols: tag.symbols,
      reason: isPlumbing ? ("plumbing" as const) : ("implementation" as const),
      // Implementation in [100, 200), plumbing in [0, 100). Within each band,
      // centrality decides — this is the ONLY place raw centrality leads.
      priority: (isPlumbing ? 0 : 100) + Math.min(tag.score, 1) * 100,
    };
  });

  const stops = [...docStops, ...codeStops];
  stops.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    // Deterministic tie-break by file path.
    return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
  });
  return stops;
}
