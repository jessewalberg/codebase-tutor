import { describe, it, expect } from "vitest";
import { z } from "zod";
import { coerceStructured, StructuredOutputError } from "../../src/llm/structured.js";

const Verdict = z.object({
  element: z.string(),
  status: z.enum(["present", "missing", "wrong"]),
});

describe("coerceStructured (host-side re-validation)", () => {
  it("parses valid JSON into a typed value", () => {
    const raw = JSON.stringify({ element: "the $1 invariant", status: "missing" });
    const result = coerceStructured(Verdict, raw);
    expect(result.value.status).toBe("missing");
    expect(result.raw).toBe(raw);
  });

  it("throws StructuredOutputError on malformed JSON", () => {
    expect(() => coerceStructured(Verdict, "{not json")).toThrow(StructuredOutputError);
  });

  it("throws StructuredOutputError when JSON violates the schema", () => {
    const raw = JSON.stringify({ element: "x", status: "pass" });
    expect(() => coerceStructured(Verdict, raw)).toThrow(StructuredOutputError);
  });

  it("tolerates a provider that wraps JSON in markdown fences", () => {
    const raw = "```json\n" + JSON.stringify({ element: "x", status: "present" }) + "\n```";
    const result = coerceStructured(Verdict, raw);
    expect(result.value.status).toBe("present");
  });
});
