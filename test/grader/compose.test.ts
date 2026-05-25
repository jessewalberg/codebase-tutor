import { describe, it, expect } from "vitest";
import { composeVerdict } from "../../src/grader/compose.js";
import type { ElementVerdict } from "../../src/grader/grade.js";
import type { Rubric } from "../../src/rubric/types.js";

/**
 * A validated two-element rubric standing in for an expedition stop. Tiers here
 * are post-validation (see U7): `grounded` may carry failing weight, `inferred`
 * may not. `composeVerdict` is PURE host code — no LLM, no provider — so these
 * tests run synchronously with no doubles.
 */
function rubric(): Rubric {
  return {
    topic: "collateral invariant",
    elements: [
      {
        claim: "Minting a pair locks exactly $1.00 of collateral in the vault.",
        kind: "behavior",
        citation: { file: "programs/meridian/src/state.rs", symbol: "mint_pair" },
        tier: "grounded",
      },
      {
        claim: "The design avoids custody risk.",
        kind: "rationale",
        citation: { file: "docs/ARCHITECTURE.md" },
        tier: "inferred",
      },
    ],
  };
}

function verdict(
  elementId: number,
  status: ElementVerdict["status"],
): ElementVerdict {
  return { elementId, status };
}

describe("composeVerdict — deterministic host-side verdict composition (R8)", () => {
  it("marks the topic incomplete when a grounded element is missing (AE1)", () => {
    const r = rubric();
    const perElement: ElementVerdict[] = [
      verdict(0, "missing"), // the $1 collateral element omitted
      verdict(1, "present"),
    ];

    const composed = composeVerdict(r, perElement);

    expect(composed.outcome).toBe("incomplete");
    // The composer reports WHICH grounded elements were unsatisfied.
    expect(composed.unsatisfied).toContain(0);
  });

  it("marks the topic passing when every grounded element is present", () => {
    const r = rubric();
    const perElement: ElementVerdict[] = [
      verdict(0, "present"),
      verdict(1, "missing"), // an inferred element — cannot fail the learner
    ];

    const composed = composeVerdict(r, perElement);

    expect(composed.outcome).toBe("passing");
    // An inferred element that is missing does NOT appear as a failing reason.
    expect(composed.unsatisfied).not.toContain(1);
  });

  it("an inferred element can NEVER alone fail the learner (mirrors U7 rule)", () => {
    const r: Rubric = {
      topic: "rationale-only",
      elements: [
        {
          claim: "It avoids custody risk.",
          kind: "rationale",
          citation: { file: "docs/ARCHITECTURE.md" },
          tier: "inferred",
        },
      ],
    };
    // The single inferred element is graded "wrong" — still cannot fail.
    const composed = composeVerdict(r, [verdict(0, "wrong")]);

    expect(composed.outcome).toBe("passing");
    expect(composed.unsatisfied).toHaveLength(0);
  });

  it("treats a grounded 'wrong' as unsatisfied just like 'missing'", () => {
    const r = rubric();
    const composed = composeVerdict(r, [verdict(0, "wrong"), verdict(1, "present")]);

    expect(composed.outcome).toBe("incomplete");
    expect(composed.unsatisfied).toContain(0);
  });

  it("derives the outcome SOLELY from per-element verdicts — ignores any aggregate field (security)", () => {
    const r = rubric();
    // The verdict array is shaped ElementVerdict[]; even if a caller smuggles an
    // extra 'overall' property onto the array object, compose must not read it.
    const perElement = [
      verdict(0, "missing"),
      verdict(1, "present"),
    ] as ElementVerdict[] & { overall?: string };
    (perElement as { overall?: string }).overall = "pass";

    const composed = composeVerdict(r, perElement);

    // Despite the smuggled "pass", the grounded missing element forces incomplete.
    expect(composed.outcome).toBe("incomplete");
  });

  it("a verdict referencing an unknown elementId does not crash and does not pass an unsatisfied element", () => {
    const r = rubric();
    // Stray verdict for an element index that doesn't exist + a real missing one.
    const composed = composeVerdict(r, [verdict(99, "present"), verdict(0, "missing")]);
    expect(composed.outcome).toBe("incomplete");
    expect(composed.unsatisfied).toContain(0);
  });

  it("a grounded element with NO verdict is treated as unsatisfied (no silent pass)", () => {
    const r = rubric();
    // Only the inferred element graded; the grounded element 0 has no verdict.
    const composed = composeVerdict(r, [verdict(1, "present")]);
    expect(composed.outcome).toBe("incomplete");
    expect(composed.unsatisfied).toContain(0);
  });
});
