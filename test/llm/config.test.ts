import { describe, it, expect, vi } from "vitest";
import { assertDistinctFamilies } from "../../src/llm/config.js";
import { FakeProvider } from "../../src/llm/fake.js";

describe("assertDistinctFamilies", () => {
  it("does not warn when builder and grader are different families", () => {
    const warn = vi.fn();
    assertDistinctFamilies(new FakeProvider("anthropic"), new FakeProvider("openai"), warn);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns that self-preference protection is reduced when families match", () => {
    const warn = vi.fn();
    assertDistinctFamilies(new FakeProvider("anthropic"), new FakeProvider("anthropic"), warn);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/self-preference|same family|circularity/i);
  });
});
