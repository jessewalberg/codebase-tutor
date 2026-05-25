import { describe, it, expect } from "vitest";
import type { ParsedFile } from "../../src/ingest/parser.js";
import {
  buildSymbolGraph,
  pageRank,
  rankTags,
  selectWithinTokenBudget,
  degradeToFileMap,
} from "../../src/ingest/repomap.js";

/**
 * Synthetic def/ref graph (no real tree-sitter):
 *   core.ts   defines `Engine`             — referenced by 3 callers (widely used)
 *   helperA   references Engine
 *   helperB   references Engine
 *   helperC   references Engine
 *   private.ts defines `_scratch`          — referenced by nobody (private helper)
 */
function syntheticFiles(): ParsedFile[] {
  return [
    {
      path: "src/core.ts",
      language: "typescript",
      defs: [{ name: "Engine", file: "src/core.ts", startByte: 0, endByte: 40, startRow: 0, endRow: 2 }],
      refs: [],
      tokenCount: 30,
    },
    {
      path: "src/helperA.ts",
      language: "typescript",
      defs: [{ name: "doA", file: "src/helperA.ts", startByte: 0, endByte: 20, startRow: 0, endRow: 1 }],
      refs: [{ name: "Engine", file: "src/helperA.ts", startByte: 5, endByte: 11, startRow: 0, endRow: 0 }],
      tokenCount: 20,
    },
    {
      path: "src/helperB.ts",
      language: "typescript",
      defs: [{ name: "doB", file: "src/helperB.ts", startByte: 0, endByte: 20, startRow: 0, endRow: 1 }],
      refs: [{ name: "Engine", file: "src/helperB.ts", startByte: 5, endByte: 11, startRow: 0, endRow: 0 }],
      tokenCount: 20,
    },
    {
      path: "src/helperC.ts",
      language: "typescript",
      defs: [{ name: "doC", file: "src/helperC.ts", startByte: 0, endByte: 20, startRow: 0, endRow: 1 }],
      refs: [{ name: "Engine", file: "src/helperC.ts", startByte: 5, endByte: 11, startRow: 0, endRow: 0 }],
      tokenCount: 20,
    },
    {
      path: "src/private.ts",
      language: "typescript",
      defs: [
        { name: "_scratch", file: "src/private.ts", startByte: 0, endByte: 15, startRow: 0, endRow: 1 },
      ],
      refs: [],
      tokenCount: 15,
    },
  ];
}

describe("repomap PageRank context-inclusion ranking", () => {
  it("ranks a widely-referenced module above a private helper", () => {
    const files = syntheticFiles();
    const graph = buildSymbolGraph(files);
    const ranked = rankTags(graph);

    const enginePos = ranked.findIndex((t) => t.file === "src/core.ts");
    const privatePos = ranked.findIndex((t) => t.file === "src/private.ts");

    expect(enginePos).toBeGreaterThanOrEqual(0);
    expect(privatePos).toBeGreaterThanOrEqual(0);
    expect(enginePos).toBeLessThan(privatePos);
  });

  it("pageRank produces scores that sum to ~1 and converges", () => {
    const files = syntheticFiles();
    const graph = buildSymbolGraph(files);
    const scores = pageRank(graph);
    const total = [...scores.values()].reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1, 5);
    // core.ts should outrank private.ts in raw centrality too
    expect(scores.get("src/core.ts") ?? 0).toBeGreaterThan(scores.get("src/private.ts") ?? 0);
  });
});

describe("repomap token-budget selection (binary search)", () => {
  it("returns the top-ranked subset when budget < full tag set, and terminates", () => {
    const files = syntheticFiles();
    const graph = buildSymbolGraph(files);
    const ranked = rankTags(graph);

    const fullTokens = ranked.reduce((a, t) => a + t.tokenCount, 0);
    const budget = Math.floor(fullTokens / 2);

    const selected = selectWithinTokenBudget(ranked, budget);

    const selectedTokens = selected.reduce((a, t) => a + t.tokenCount, 0);
    expect(selectedTokens).toBeLessThanOrEqual(budget);
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.length).toBeLessThan(ranked.length);

    // The top-ranked file (core.ts) must survive the cut.
    expect(selected.some((t) => t.file === "src/core.ts")).toBe(true);
    // The lowest-ranked private helper must be dropped first.
    expect(selected.some((t) => t.file === "src/private.ts")).toBe(false);
  });

  it("returns everything when the budget exceeds the full tag set", () => {
    const files = syntheticFiles();
    const ranked = rankTags(buildSymbolGraph(files));
    const fullTokens = ranked.reduce((a, t) => a + t.tokenCount, 0);
    const selected = selectWithinTokenBudget(ranked, fullTokens + 1000);
    expect(selected.length).toBe(ranked.length);
  });

  it("returns an empty selection when the budget is below the smallest tag", () => {
    const files = syntheticFiles();
    const ranked = rankTags(buildSymbolGraph(files));
    const selected = selectWithinTokenBudget(ranked, 0);
    expect(selected).toEqual([]);
  });
});

describe("repomap degradation (no recognized grammar)", () => {
  it("degrades to a file/heading map rather than throwing on an empty/unparseable repo", () => {
    const fallback = degradeToFileMap([
      { path: "README.md", language: "markdown", headings: ["# Overview", "## Setup"], tokenCount: 12 },
      { path: "notes.txt", language: "unknown", headings: [], tokenCount: 4 },
    ]);
    expect(fallback.length).toBe(2);
    expect(fallback[0]?.file).toBe("README.md");
    // headings are preserved as the symbol surface in the absence of AST defs
    expect(fallback[0]?.symbols).toContain("# Overview");
  });

  it("does not throw on a completely empty repo", () => {
    expect(() => buildSymbolGraph([])).not.toThrow();
    const ranked = rankTags(buildSymbolGraph([]));
    expect(ranked).toEqual([]);
  });
});
