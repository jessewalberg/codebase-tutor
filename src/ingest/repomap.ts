import type { ParsedFile, UnparsedFile } from "./parser.js";

/**
 * Aider-style repo-map: build a directed graph where an edge `A -> B` means
 * file A references a symbol that file B defines, then run PageRank to rank
 * which files are most worth INCLUDING as context within a token budget.
 *
 * This module ranks *context inclusion* only. The pedagogical EXPEDITION order
 * is a deliberately separate concern (see `expedition-order.ts`) because raw
 * centrality front-loads utility/plumbing, which is the wrong teaching order.
 */

/** A node = one file; edges carry the count of distinct references. */
export interface SymbolGraph {
  /** All file nodes, in stable insertion order. */
  nodes: string[];
  /** Outgoing edges keyed by source file: target file -> reference weight. */
  edges: Map<string, Map<string, number>>;
  /** Per-file token cost, for budget selection. */
  tokenCost: Map<string, number>;
  /** Per-file defined symbol names, for downstream display/ordering. */
  symbols: Map<string, string[]>;
}

/** A ranked context tag: one file with its centrality score + degree info. */
export interface RankedTag {
  file: string;
  symbols: string[];
  score: number;
  tokenCount: number;
  inDegree: number;
  outDegree: number;
}

/** A degraded (no-AST) map entry: file + heading-derived symbol surface. */
export interface FileMapEntry {
  file: string;
  symbols: string[];
  tokenCount: number;
}

/**
 * Build the directed symbol graph from parsed defs/refs. A reference to a
 * symbol defined in another file creates a weighted edge ref->def. Self-edges
 * (a file referencing its own def) are ignored — they add no cross-file signal.
 */
export function buildSymbolGraph(files: ParsedFile[]): SymbolGraph {
  const nodes: string[] = [];
  const edges = new Map<string, Map<string, number>>();
  const tokenCost = new Map<string, number>();
  const symbols = new Map<string, string[]>();

  // Index: symbol name -> set of files that define it.
  const definedIn = new Map<string, Set<string>>();

  for (const f of files) {
    if (!edges.has(f.path)) {
      nodes.push(f.path);
      edges.set(f.path, new Map());
    }
    tokenCost.set(f.path, f.tokenCount);
    symbols.set(f.path, f.defs.map((d) => d.name));
    for (const d of f.defs) {
      let set = definedIn.get(d.name);
      if (set === undefined) {
        set = new Set();
        definedIn.set(d.name, set);
      }
      set.add(f.path);
    }
  }

  for (const f of files) {
    const out = edges.get(f.path);
    if (out === undefined) continue;
    for (const r of f.refs) {
      const targets = definedIn.get(r.name);
      if (targets === undefined) continue;
      for (const target of targets) {
        if (target === f.path) continue; // ignore self-references
        out.set(target, (out.get(target) ?? 0) + 1);
      }
    }
  }

  return { nodes, edges, tokenCost, symbols };
}

/**
 * Standard PageRank over the symbol graph. Dangling nodes (no out-edges)
 * redistribute their mass uniformly. Returns a normalized score map (sums ~1).
 */
export function pageRank(
  graph: SymbolGraph,
  options: { damping?: number; iterations?: number; tolerance?: number } = {},
): Map<string, number> {
  const damping = options.damping ?? 0.85;
  const iterations = options.iterations ?? 100;
  const tolerance = options.tolerance ?? 1e-8;

  const n = graph.nodes.length;
  const scores = new Map<string, number>();
  if (n === 0) return scores;

  const init = 1 / n;
  for (const node of graph.nodes) scores.set(node, init);

  // Pre-compute out-weight totals per node.
  const outTotals = new Map<string, number>();
  for (const node of graph.nodes) {
    const out = graph.edges.get(node);
    let total = 0;
    if (out) for (const w of out.values()) total += w;
    outTotals.set(node, total);
  }

  for (let iter = 0; iter < iterations; iter++) {
    const next = new Map<string, number>();
    for (const node of graph.nodes) next.set(node, (1 - damping) / n);

    // Distribute dangling mass uniformly.
    let danglingMass = 0;
    for (const node of graph.nodes) {
      if ((outTotals.get(node) ?? 0) === 0) danglingMass += scores.get(node) ?? 0;
    }
    const danglingShare = (damping * danglingMass) / n;
    if (danglingShare > 0) {
      for (const node of graph.nodes) next.set(node, (next.get(node) ?? 0) + danglingShare);
    }

    for (const node of graph.nodes) {
      const out = graph.edges.get(node);
      const total = outTotals.get(node) ?? 0;
      if (out === undefined || total === 0) continue;
      const nodeScore = scores.get(node) ?? 0;
      for (const [target, weight] of out) {
        const contrib = damping * nodeScore * (weight / total);
        next.set(target, (next.get(target) ?? 0) + contrib);
      }
    }

    let delta = 0;
    for (const node of graph.nodes) {
      delta += Math.abs((next.get(node) ?? 0) - (scores.get(node) ?? 0));
      scores.set(node, next.get(node) ?? 0);
    }
    if (delta < tolerance) break;
  }

  // Normalize to guard against accumulated float drift.
  let sum = 0;
  for (const v of scores.values()) sum += v;
  if (sum > 0) {
    for (const [k, v] of scores) scores.set(k, v / sum);
  }
  return scores;
}

/** Rank all files by PageRank score (descending), with degree metadata. */
export function rankTags(graph: SymbolGraph): RankedTag[] {
  const scores = pageRank(graph);

  const inDegree = new Map<string, number>();
  for (const node of graph.nodes) inDegree.set(node, 0);
  for (const out of graph.edges.values()) {
    for (const [target] of out) inDegree.set(target, (inDegree.get(target) ?? 0) + 1);
  }

  const tags: RankedTag[] = graph.nodes.map((file) => ({
    file,
    symbols: graph.symbols.get(file) ?? [],
    score: scores.get(file) ?? 0,
    tokenCount: graph.tokenCost.get(file) ?? 0,
    inDegree: inDegree.get(file) ?? 0,
    outDegree: graph.edges.get(file)?.size ?? 0,
  }));

  // Descending by score; tie-break by inDegree, then by path for determinism.
  tags.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.inDegree !== a.inDegree) return b.inDegree - a.inDegree;
    return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
  });
  return tags;
}

/**
 * Binary-search the largest prefix of the (pre-ranked) tag list whose total
 * token cost fits the budget. Because the list is already ordered best-first,
 * the prefix is monotonic in token cost, so binary search over prefix length
 * is correct and terminating.
 *
 * Returns the top-ranked subset; empty when even the first tag overflows.
 */
export function selectWithinTokenBudget(ranked: RankedTag[], tokenBudget: number): RankedTag[] {
  if (ranked.length === 0 || tokenBudget <= 0) return [];

  // Prefix sums make each "does prefix of length k fit?" check O(1).
  const prefix: number[] = new Array(ranked.length + 1);
  prefix[0] = 0;
  for (let i = 0; i < ranked.length; i++) {
    prefix[i + 1] = (prefix[i] ?? 0) + (ranked[i]?.tokenCount ?? 0);
  }

  let lo = 0; // largest k known to fit
  let hi = ranked.length; // smallest k known to NOT necessarily fit (search [lo, hi])
  // Find the largest k in [0, ranked.length] with prefix[k] <= budget.
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cost = prefix[mid] ?? Infinity;
    if (cost <= tokenBudget) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ranked.slice(0, best);
}

/**
 * Degraded path: when no recognized grammar parses a file (empty/unparseable
 * repo), fall back to a file/heading-based map instead of crashing. Headings
 * (markdown `#`, etc.) become the file's symbol surface.
 */
export function degradeToFileMap(files: UnparsedFile[]): FileMapEntry[] {
  return files.map((f) => ({
    file: f.path,
    symbols: f.headings.length > 0 ? [...f.headings] : [f.path],
    tokenCount: f.tokenCount,
  }));
}
