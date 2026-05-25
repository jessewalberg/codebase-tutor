import { describe, it, expect } from "vitest";
import {
  assertKnownGraderModel,
  defaultGraderModel,
  findGraderModel,
  formatGraderModelList,
  resolveGraderModel,
  UnknownGraderModelError,
} from "../../src/llm/grader-models.js";

describe("grader-models catalog", () => {
  it("lists distinct cli and api catalogs", () => {
    expect(defaultGraderModel("cli")).toBe("gpt-5.3-codex");
    expect(defaultGraderModel("api")).toBe("gpt-5");
    expect(findGraderModel("cli", "o3")?.label).toMatch(/o3/);
    expect(findGraderModel("api", "gpt-5.3-codex")).toBeDefined();
  });

  it("rejects unknown models with a helpful list", () => {
    expect(() => assertKnownGraderModel("cli", "gpt-4o")).toThrow(UnknownGraderModelError);
    try {
      assertKnownGraderModel("cli", "not-a-model");
    } catch (e) {
      expect(e).toBeInstanceOf(UnknownGraderModelError);
      const msg = String((e as Error).message);
      expect(msg).toContain("gpt-5.3-codex");
      expect(msg).toContain("o4-mini");
    }
    expect(formatGraderModelList("api")).toContain("gpt-5");
  });
});

describe("resolveGraderModel", () => {
  it("prefers explicit over env and validates", async () => {
    const id = await resolveGraderModel({
      mode: "cli",
      explicit: "o4-mini",
      env: { TUTOR_GRADER_MODEL: "o3" },
      interactive: false,
    });
    expect(id).toBe("o4-mini");
  });

  it("honors TUTOR_GRADER_MODEL when no explicit flag", async () => {
    const id = await resolveGraderModel({
      mode: "api",
      env: { TUTOR_GRADER_MODEL: "o3" },
      interactive: false,
    });
    expect(id).toBe("o3");
  });

  it("uses default when non-interactive and unset", async () => {
    const id = await resolveGraderModel({
      mode: "cli",
      env: {},
      interactive: false,
    });
    expect(id).toBe("gpt-5.3-codex");
  });

  it("uses injectable picker when interactive", async () => {
    const id = await resolveGraderModel({
      mode: "cli",
      interactive: true,
      pick: async () => "o3",
    });
    expect(id).toBe("o3");
  });

  it("rejects invalid explicit before picker", async () => {
    await expect(
      resolveGraderModel({
        mode: "cli",
        explicit: "gpt-4o",
        interactive: true,
        pick: async () => "o3",
      }),
    ).rejects.toThrow(UnknownGraderModelError);
  });
});
