import { describe, it, expect } from "vitest";
import { formatClosedBookQuestion } from "../../src/interviewer/topic-prompt.js";
import type { ExpeditionStop } from "../../src/ingest/expedition-order.js";

const ctx = {
  domain: "on-chain prediction markets",
  industrySummary: "Markets settle on oracle prices; collateral is fully backed.",
};

describe("formatClosedBookQuestion", () => {
  it("names the file path and asks for domain concept + system fit", () => {
    const stop: ExpeditionStop = {
      kind: "code",
      file: "programs/market/src/state.rs",
      symbols: ["mintPair"],
      reason: "domain-concept",
      priority: 550,
    };
    const q = formatClosedBookQuestion(stop.file, stop, ctx);
    expect(q).toContain("programs/market/src/state.rs");
    expect(q).toContain("mintPair");
    expect(q).toContain("domain concept");
    expect(q).toContain("connects to neighboring parts");
    expect(q).toContain("on-chain prediction markets");
  });

  it("asks about plumbing, flow, and cross-cutting role for plumbing stops", () => {
    const stop: ExpeditionStop = {
      kind: "code",
      file: "src/util/logger.ts",
      symbols: ["logEvent"],
      reason: "plumbing",
      priority: 50,
    };
    const q = formatClosedBookQuestion(stop.file, stop, ctx);
    expect(q).toContain("src/util/logger.ts");
    expect(q).toContain("plumbing");
    expect(q).toContain("data or control flows");
  });

  it("asks how implementation code fits the wider system", () => {
    const stop: ExpeditionStop = {
      kind: "code",
      file: "src/api/handler.ts",
      symbols: ["handleRequest"],
      reason: "implementation",
      priority: 150,
    };
    const q = formatClosedBookQuestion(stop.file, stop, ctx);
    expect(q).toContain("src/api/handler.ts");
    expect(q).toContain("fits into the wider");
    expect(q).toContain("system");
  });

  it("covers industry domain concepts keyed as concept:…", () => {
    const q = formatClosedBookQuestion("concept:oracle", undefined, ctx);
    expect(q).toContain("oracle");
    expect(q).toContain("domain concept");
    expect(q).toContain("(Industry:");
  });

  it("does not leave a stray period before ? when industry is absent", () => {
    const stop: ExpeditionStop = {
      kind: "doc",
      file: "docs/ARCHITECTURE",
      symbols: [],
      reason: "foundational-doc",
      priority: 1000,
    };
    const q = formatClosedBookQuestion(stop.file, stop);
    expect(q).toContain("docs/ARCHITECTURE");
    expect(q.trim()).toMatch(/\?$/);
    expect(q).not.toMatch(/\.\?$/);
  });
});
