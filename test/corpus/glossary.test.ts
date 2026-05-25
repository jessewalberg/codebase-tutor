import { describe, it, expect } from "vitest";
import { z } from "zod";
import type {
  CompleteRequest,
  CompleteResult,
  LLMProvider,
  ProviderCapabilities,
} from "../../src/llm/provider.js";
import { coerceStructured, type StructuredResult } from "../../src/llm/structured.js";
import { buildGlossary, type GlossaryInput } from "../../src/corpus/glossary.js";

/**
 * A fake provider that returns a fixed raw structured payload and records the
 * prompt it was handed. Routed through the SAME `coerceStructured` the real
 * adapters use, so the per-call Zod contract is exercised end-to-end (a
 * schema-violating payload throws exactly as production would).
 */
class FakeGlossaryProvider implements LLMProvider {
  readonly family = "fake-builder";
  readonly capabilities: ProviderCapabilities = {
    cacheableBlocks: false,
    structuredOutput: true,
  };
  seenPrompt = "";

  constructor(private readonly raw: string) {}

  async complete(_req: CompleteRequest): Promise<CompleteResult> {
    return { text: "" };
  }
  async *stream(_req: CompleteRequest): AsyncIterable<string> {
    yield "";
  }
  async completeStructured<T>(
    schema: z.ZodType<T>,
    req: CompleteRequest,
  ): Promise<StructuredResult<T>> {
    this.seenPrompt = req.messages.map((m) => m.content).join("\n");
    return coerceStructured(schema, this.raw);
  }
}

const INPUT: GlossaryInput = {
  domain: "on-chain prediction markets",
  domainConcepts: ["binary outcome", "collateralization"],
  projectSymbols: ["mintPair", "settleMarket"],
};

const VALID_PAYLOAD = JSON.stringify({
  terms: [
    { term: "0DTE", definition: "Zero days to expiration.", kind: "domain" },
    { term: "mintPair", definition: "Mint a fully collateralized Yes+No pair.", kind: "project" },
  ],
});

describe("buildGlossary (fake provider)", () => {
  it("returns the input domain and at least one domain + one project term", async () => {
    const provider = new FakeGlossaryProvider(VALID_PAYLOAD);
    const glossary = await buildGlossary(INPUT, { provider });

    expect(glossary.domain).toBe("on-chain prediction markets");
    expect(glossary.terms.some((t) => t.kind === "domain")).toBe(true);
    expect(glossary.terms.some((t) => t.kind === "project")).toBe(true);
  });

  it("includes the supplied domain, concepts, and project symbols in the prompt", async () => {
    const provider = new FakeGlossaryProvider(VALID_PAYLOAD);
    await buildGlossary(INPUT, { provider });

    const prompt = provider.seenPrompt;
    expect(prompt).toContain("on-chain prediction markets");
    expect(prompt).toContain("binary outcome");
    expect(prompt).toContain("collateralization");
    expect(prompt).toContain("mintPair");
    expect(prompt).toContain("settleMarket");
  });

  it("throws when the model payload violates the glossary schema", async () => {
    // `kind` must be one of {domain, project}; an unknown kind fails validation.
    const bad = JSON.stringify({
      terms: [{ term: "x", definition: "y", kind: "bogus" }],
    });
    const provider = new FakeGlossaryProvider(bad);
    await expect(buildGlossary(INPUT, { provider })).rejects.toThrow();
  });

  it("throws when a required field is missing (empty definition)", async () => {
    const bad = JSON.stringify({ terms: [{ term: "x", definition: "", kind: "domain" }] });
    const provider = new FakeGlossaryProvider(bad);
    await expect(buildGlossary(INPUT, { provider })).rejects.toThrow();
  });
});
