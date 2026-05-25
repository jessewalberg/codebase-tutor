/**
 * Citation-backed grading rubric types (R5).
 *
 * A rubric is the per-topic answer key the grader (U8) scores a learner's
 * free-form answer against. Its load-bearing property: every KEY element must
 * cite a real code/test artifact so grading is grounded in ground truth, not in
 * model prose. Elements also separate WHAT the code does (`behavior`) from WHY
 * it was built that way (`rationale`).
 *
 * The TWO-TIER contract is the safety rail:
 *   - `grounded` — the citation resolved to a real location in the ingested code
 *     map; this element may carry grading weight that can fail a learner.
 *   - `inferred` — no resolvable citation; a labeled inference (mirrors the
 *     why-bank `inferred` provenance convention). An `inferred` element MUST
 *     NEVER, alone, be able to fail a learner.
 *
 * The builder (Claude) proposes elements and may CLAIM a tier, but it is never
 * trusted: deterministic host code in `validate.ts` re-derives the tier from
 * whether the citation actually resolves. The builder cannot promote a guess
 * into `grounded`.
 */

/** What a rubric element is asserting: observable behavior vs. design rationale. */
export type RubricElementKind = "behavior" | "rationale";

/**
 * The grounding tier. `grounded` requires a citation that resolves to the
 * ingested code map; `inferred` is an un-citable (or unresolved) inference that
 * can never alone fail a learner.
 */
export type RubricTier = "grounded" | "inferred";

/** A byte span into a file, used to pin a citation to an AST region. */
export interface CitationSpan {
  startByte: number;
  endByte: number;
}

/**
 * A reference to a code/test artifact. `file` is required (the coarsest
 * resolvable unit); `symbol` and `span` narrow it. Resolution against the code
 * map is performed in `validate.ts` — this is a plain data shape.
 */
export interface Citation {
  /** Repo-relative path of the cited file. */
  file: string;
  /** A defined symbol within the file (e.g. function/struct/method name). */
  symbol?: string;
  /** A byte span; when present it must fall within a defined symbol's span. */
  span?: CitationSpan;
}

/** One key element of the rubric: a claim, its kind, a citation, and its tier. */
export interface RubricElement {
  /** The thing a competent answer must convey for this element. */
  claim: string;
  /** behavior (what the code does) vs. rationale (why it was built that way). */
  kind: RubricElementKind;
  /** The code/test artifact this element cites. */
  citation: Citation;
  /**
   * The grounding tier. Authoritative only AFTER `validateRubric` re-derives it
   * from citation resolution — a freshly-built rubric's tiers are untrusted.
   */
  tier: RubricTier;
}

/** A per-topic rubric: the ordered set of key elements for one expedition stop. */
export interface Rubric {
  /** The topic this rubric grades (typically an expedition stop). */
  topic: string;
  elements: RubricElement[];
}
