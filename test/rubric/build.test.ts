import { describe, it, expect } from "vitest";
import { z } from "zod";
import type {
  CompleteRequest,
  LLMProvider,
  ProviderCapabilities,
} from "../../src/llm/provider.js";
import type { StructuredResult } from "../../src/llm/structured.js";
import { buildRubric } from "../../src/rubric/build.js";

/** A scripted provider that returns one fixed structured payload (no network). */
function scriptedProvider(raw: string): LLMProvider {
  const capabilities: ProviderCapabilities = {
    cacheableBlocks: false,
    structuredOutput: true,
  };
  return {
    family: "anthropic-fake",
    capabilities,
    async complete() {
      return { text: raw };
    },
    async *stream() {
      yield raw;
    },
    async completeStructured<T>(schema: z.ZodType<T>): Promise<StructuredResult<T>> {
      const value = schema.parse(JSON.parse(raw));
      return { value, raw };
    },
  };
}

describe("buildRubric — gated structured candidate elements (R5)", () => {
  it("returns a rubric whose elements carry claim/kind/citation; tier defaults to inferred pre-validation", async () => {
    const raw = JSON.stringify({
      elements: [
        {
          claim: "Minting a pair locks $1.00 of collateral.",
          kind: "behavior",
          citation: { file: "programs/meridian/src/state.rs", symbol: "mint_pair" },
        },
        {
          claim: "The >= boundary was chosen for fairness.",
          kind: "rationale",
          citation: { file: "programs/meridian/src/state.rs", symbol: "Vault" },
        },
      ],
    });

    const rubric = await buildRubric(
      { topic: "collateral invariant", codeExcerpt: "fn mint_pair() { /* ... */ }" },
      { provider: scriptedProvider(raw) },
    );

    expect(rubric.topic).toBe("collateral invariant");
    expect(rubric.elements).toHaveLength(2);
    // The builder is NOT trusted to assert grounding — every freshly-built
    // element starts `inferred` until validate.ts resolves its citation.
    for (const e of rubric.elements) {
      expect(e.tier).toBe("inferred");
    }
    expect(rubric.elements[0]?.kind).toBe("behavior");
    expect(rubric.elements[1]?.kind).toBe("rationale");
    expect(rubric.elements[0]?.citation.symbol).toBe("mint_pair");
  });

  it("sends the topic to the provider (the candidate elements are about it)", async () => {
    const seen: CompleteRequest[] = [];
    const raw = JSON.stringify({
      elements: [
        {
          claim: "c",
          kind: "behavior",
          citation: { file: "f.rs" },
        },
      ],
    });
    const provider: LLMProvider = {
      family: "anthropic-fake",
      capabilities: { cacheableBlocks: false, structuredOutput: true },
      async complete() {
        return { text: raw };
      },
      async *stream() {
        yield raw;
      },
      async completeStructured<T>(
        schema: z.ZodType<T>,
        req: CompleteRequest,
      ): Promise<StructuredResult<T>> {
        seen.push(req);
        return { value: schema.parse(JSON.parse(raw)), raw };
      },
    };

    await buildRubric(
      { topic: "settlement boundary", codeExcerpt: "fn settle() {}" },
      { provider },
    );

    const allText = seen.flatMap((r) => r.messages.map((m) => m.content)).join("\n");
    expect(allText).toContain("settlement boundary");
  });

  // Regression: a real onboard run died at the rubric stage because the builder
  // model returns `span` as the code-excerpt STRING it is quoting (it cannot
  // compute byte offsets), but the citation schema required a {startByte,endByte}
  // object. One string span failed the whole array, aborting onboarding before
  // any corpus persisted. The span only NARROWS a citation and is optional, so a
  // non-object span must be dropped (keeping file+symbol grounding), not fatal —
  // matching the `.catch` tolerance already applied to `kind`.
  it("tolerates a non-object span: drops it, keeps file+symbol citation", async () => {
    const raw = JSON.stringify({
      elements: [
        {
          claim: "The dispatcher signs only via asWeb3Keypair().",
          kind: "rationale",
          citation: {
            file: "services/packages/mm-bot/src/dispatcher.ts",
            symbol: "execute",
            // The model emits the code text it is citing, not byte offsets.
            span: ".signers([deps.operator.asWeb3Keypair()])",
          },
        },
      ],
    });

    const rubric = await buildRubric(
      { topic: "operator key safety", codeExcerpt: "function execute() {}" },
      { provider: scriptedProvider(raw) },
    );

    expect(rubric.elements).toHaveLength(1);
    const citation = rubric.elements[0]?.citation;
    expect(citation?.file).toBe("services/packages/mm-bot/src/dispatcher.ts");
    expect(citation?.symbol).toBe("execute");
    expect(citation?.span).toBeUndefined();
  });

  it("preserves a well-formed object span", async () => {
    const raw = JSON.stringify({
      elements: [
        {
          claim: "c",
          kind: "behavior",
          citation: { file: "f.ts", symbol: "g", span: { startByte: 10, endByte: 42 } },
        },
      ],
    });

    const rubric = await buildRubric(
      { topic: "t", codeExcerpt: "x" },
      { provider: scriptedProvider(raw) },
    );

    expect(rubric.elements[0]?.citation.span).toEqual({ startByte: 10, endByte: 42 });
  });
});
