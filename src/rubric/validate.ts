/**
 * Structural citation validation — PURE host code (R5, load-bearing trust rail).
 *
 * No LLM runs here. {@link validateRubric} re-derives every element's tier from
 * whether its citation resolves to a REAL location in the ingested code map:
 *
 *   - A citation resolves when its `file` is in the map, AND (if given) its
 *     `symbol` is a symbol defined in that file, AND (if given) its `span` falls
 *     within that symbol's defined byte span.
 *   - An element whose citation resolves keeps `tier: "grounded"`.
 *   - An element whose citation does NOT resolve is DEMOTED to `tier:
 *     "inferred"` — never silently dropped, never trusted as grounded. (Mirrors
 *     the why-bank `inferred` provenance convention: a guess is labeled, not
 *     promoted.)
 *
 * Because the builder is untrusted, a builder-asserted `grounded` tier is only
 * honored when the citation actually resolves; the host caps every element at
 * the grounding the code map supports.
 *
 * FAIL-LOUD RULE (edge): a rubric with ZERO grounded elements after validation
 * (e.g. a prose-only rubric whose citations resolve nowhere) is NOT a trusted
 * rubric. By default {@link validateRubric} throws {@link UngroundedRubricError}
 * rather than returning something a caller might mistake for usable. Callers
 * that want the demoted-but-not-thrown result pass `{ allowUngrounded: true }`
 * and inspect `hasGrounded`.
 */

import type { ParsedFile, SymbolRef } from "../ingest/parser.js";
import type { SymbolGraph } from "../ingest/repomap.js";
import type { Citation, Rubric, RubricElement } from "./types.js";

/** A symbol's location within a file, used to resolve symbol + span citations. */
export interface SymbolLocation {
  name: string;
  startByte: number;
  endByte: number;
}

/**
 * The minimal ingested-map shape citation resolution needs. Built from U3's
 * parser output ({@link codeMapFromParsedFiles}) or from a {@link SymbolGraph}
 * ({@link codeMapFromSymbolGraph}); domain code never has to hand the validator
 * a tree-sitter `Node`.
 */
export interface CodeMap {
  /** Repo-relative file paths present in the ingested map. */
  files: ReadonlySet<string>;
  /** file path -> symbols DEFINED in that file (name + byte span). */
  symbols: ReadonlyMap<string, readonly SymbolLocation[]>;
}

/** Thrown when a rubric has zero grounded elements — it cannot be trusted. */
export class UngroundedRubricError extends Error {
  readonly topic: string;
  constructor(topic: string) {
    super(
      `Rubric for topic "${topic}" has zero grounded elements after citation ` +
        `validation; it cannot be trusted to grade a learner.`,
    );
    this.name = "UngroundedRubricError";
    this.topic = topic;
  }
}

export interface ValidateOptions {
  /**
   * When true, a rubric with zero grounded elements returns a result flagging
   * `hasGrounded: false` instead of throwing. Default false (fail loud).
   */
  allowUngrounded?: boolean;
}

export interface ValidatedRubric {
  /** The rubric with every element's tier re-derived (demotions applied). */
  rubric: Rubric;
  /** Whether at least one element resolved to a real code location. */
  hasGrounded: boolean;
  /** How many elements are grounded after validation. */
  groundedCount: number;
}

/** Build a {@link CodeMap} from U3's parser output (defs carry byte spans). */
export function codeMapFromParsedFiles(files: ParsedFile[]): CodeMap {
  const fileSet = new Set<string>();
  const symbols = new Map<string, SymbolLocation[]>();
  for (const f of files) {
    fileSet.add(f.path);
    const locs: SymbolLocation[] = (symbols.get(f.path) ?? []).slice();
    for (const d of f.defs) {
      locs.push(toLocation(d));
    }
    symbols.set(f.path, locs);
  }
  return { files: fileSet, symbols };
}

/**
 * Build a {@link CodeMap} from a {@link SymbolGraph}. The graph carries defined
 * symbol NAMES per file but not byte spans, so span-precise citations cannot be
 * resolved from a graph alone — they degrade to symbol-name resolution.
 */
export function codeMapFromSymbolGraph(graph: SymbolGraph): CodeMap {
  const fileSet = new Set<string>(graph.nodes);
  const symbols = new Map<string, SymbolLocation[]>();
  for (const file of graph.nodes) {
    const names = graph.symbols.get(file) ?? [];
    symbols.set(
      file,
      names.map((name) => ({ name, startByte: Number.NaN, endByte: Number.NaN })),
    );
  }
  return { files: fileSet, symbols };
}

function toLocation(ref: SymbolRef): SymbolLocation {
  return { name: ref.name, startByte: ref.startByte, endByte: ref.endByte };
}

/**
 * Resolve a citation against the code map. A citation resolves when:
 *   1. its file is present, AND
 *   2. if `symbol` is given, a symbol of that name is defined in the file, AND
 *   3. if `span` is given, it falls within that symbol's byte span (when the
 *      span is known; a graph-derived map without spans cannot reject it).
 */
export function resolveCitation(citation: Citation, map: CodeMap): boolean {
  if (!map.files.has(citation.file)) return false;

  if (citation.symbol === undefined) {
    // File-only citation: resolving the file is enough.
    return true;
  }

  const locs = map.symbols.get(citation.file) ?? [];
  const matches = locs.filter((l) => l.name === citation.symbol);
  if (matches.length === 0) return false;

  if (citation.span === undefined) return true;

  // A span must fall within at least one matching symbol's known span. If spans
  // are unknown (NaN — graph-derived map), we cannot disprove containment, so a
  // symbol match suffices.
  const { startByte, endByte } = citation.span;
  return matches.some((l) => {
    if (Number.isNaN(l.startByte) || Number.isNaN(l.endByte)) return true;
    return startByte >= l.startByte && endByte <= l.endByte;
  });
}

/**
 * Validate a rubric's citations. Every element's tier is RE-DERIVED from
 * resolution: resolvable ⇒ `grounded`, unresolvable ⇒ demoted to `inferred`
 * (kept, never dropped). Throws {@link UngroundedRubricError} when no element is
 * grounded unless `allowUngrounded` is set.
 */
export function validateRubric(
  rubric: Rubric,
  map: CodeMap,
  options: ValidateOptions = {},
): ValidatedRubric {
  let groundedCount = 0;

  const elements: RubricElement[] = rubric.elements.map((e) => {
    const resolved = resolveCitation(e.citation, map);
    const tier = resolved ? "grounded" : "inferred";
    if (tier === "grounded") groundedCount += 1;
    // Re-derive tier; preserve everything else verbatim.
    return { ...e, tier };
  });

  const hasGrounded = groundedCount > 0;

  if (!hasGrounded && options.allowUngrounded !== true) {
    throw new UngroundedRubricError(rubric.topic);
  }

  return {
    rubric: { topic: rubric.topic, elements },
    hasGrounded,
    groundedCount,
  };
}
