import { describe, it, expect } from "vitest";
import { z } from "zod";
import { FakeProvider } from "../../src/llm/fake.js";

describe("LLMProvider contract (via FakeProvider)", () => {
  it("complete returns text", async () => {
    const p = new FakeProvider("openai", { completeText: "hello" });
    const res = await p.complete({ messages: [{ role: "user", content: "hi" }] });
    expect(res.text).toBe("hello");
  });

  it("completeStructured returns a schema-validated value", async () => {
    const schema = z.object({ ready: z.boolean() });
    const p = new FakeProvider("openai", {
      structuredRaw: JSON.stringify({ ready: true }),
    });
    const res = await p.completeStructured(schema, { messages: [{ role: "user", content: "?" }] });
    expect(res.value.ready).toBe(true);
  });

  it("exposes a family and capability flags", () => {
    const p = new FakeProvider("anthropic");
    expect(p.family).toBe("anthropic");
    expect(typeof p.capabilities.cacheableBlocks).toBe("boolean");
  });
});
