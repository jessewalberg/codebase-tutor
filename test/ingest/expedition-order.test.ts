import { describe, it, expect } from "vitest";
import type { RankedTag } from "../../src/ingest/repomap.js";
import { deriveExpeditionOrder, type DocSignal } from "../../src/ingest/expedition-order.js";

/**
 * The pedagogical divergence case (proves expedition order != centrality):
 *
 *   src/order-book.ts  — a DOMAIN-CONCEPT module (low fan-in, central to *meaning*)
 *   src/logger.ts      — a high-fan-in UTILITY (referenced everywhere, but plumbing)
 *
 * Raw PageRank front-loads the logger. Expedition order must teach the domain
 * concept FIRST, biased by the target's own roadmap/architecture/ADR docs.
 */
function divergentRankedTags(): RankedTag[] {
  return [
    // logger has the highest centrality (everything references it)
    { file: "src/logger.ts", symbols: ["log", "warn"], score: 0.5, tokenCount: 30, inDegree: 12, outDegree: 0 },
    // order-book is a domain concept but only moderately referenced
    {
      file: "src/order-book.ts",
      symbols: ["OrderBook", "matchOrder"],
      score: 0.15,
      tokenCount: 60,
      inDegree: 3,
      outDegree: 4,
    },
    { file: "src/util.ts", symbols: ["clamp"], score: 0.2, tokenCount: 10, inDegree: 6, outDegree: 0 },
  ];
}

describe("expedition order (pedagogical != centrality)", () => {
  it("teaches the domain concept first even when a utility has higher centrality", () => {
    const ranked = divergentRankedTags();
    const docs: DocSignal[] = [
      { path: "docs/ARCHITECTURE.md", kind: "architecture", mentions: ["OrderBook", "matchOrder"] },
      { path: "docs/ROADMAP.md", kind: "roadmap", mentions: ["OrderBook"] },
    ];
    const domainConcepts = ["OrderBook", "matchOrder"];

    const order = deriveExpeditionOrder(ranked, { docs, domainConcepts });

    const orderBookPos = order.findIndex((s) => s.file === "src/order-book.ts");
    const loggerPos = order.findIndex((s) => s.file === "src/logger.ts");

    expect(orderBookPos).toBeGreaterThanOrEqual(0);
    expect(loggerPos).toBeGreaterThanOrEqual(0);
    // domain concept precedes the high-centrality utility
    expect(orderBookPos).toBeLessThan(loggerPos);
  });

  it("leads with the target's own roadmap/architecture/ADR docs", () => {
    const ranked = divergentRankedTags();
    const docs: DocSignal[] = [
      { path: "docs/decisions/ADR-0001-boundary.md", kind: "adr", mentions: ["OrderBook"] },
      { path: "docs/ARCHITECTURE.md", kind: "architecture", mentions: [] },
    ];

    const order = deriveExpeditionOrder(ranked, { docs, domainConcepts: ["OrderBook"] });

    // the first stop should be a doc node (the foundational reading), not code
    expect(order[0]?.kind).toBe("doc");
  });

  it("falls back to centrality ordering when no domain/doc signal is present", () => {
    const ranked = divergentRankedTags();
    const order = deriveExpeditionOrder(ranked, { docs: [], domainConcepts: [] });
    // with no pedagogical bias, the highest-centrality node leads
    expect(order[0]?.file).toBe("src/logger.ts");
  });
});
