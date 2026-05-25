import { describe, it, expect } from "vitest";
import { nextProbe, BLUFF_RESISTANT_KINDS } from "../../src/grader/probes.js";
import type { RubricElement } from "../../src/rubric/types.js";

const collateralElement: RubricElement = {
  claim: "Minting a pair locks exactly $1.00 of collateral in the vault.",
  kind: "behavior",
  citation: { file: "programs/meridian/src/state.rs", symbol: "mint_pair" },
  tier: "grounded",
};

const rationaleElement: RubricElement = {
  claim: "The $1.00 invariant exists to keep the protocol fully collateralized.",
  kind: "rationale",
  citation: { file: "docs/decisions/ADR-0001.md" },
  tier: "grounded",
};

describe("nextProbe — bluff-resistant probe generation (R9, AE7)", () => {
  it("produces at least one probe of a bluff-resistant kind for a fluent-but-shallow answer (AE7)", () => {
    const fluentShallow =
      "The vault holds collateral and the system is fully collateralized, which is " +
      "very important for safety and correctness across the whole protocol.";

    const probe = nextProbe(collateralElement, fluentShallow);

    expect(BLUFF_RESISTANT_KINDS).toContain(probe.kind);
    expect(probe.question.length).toBeGreaterThan(0);
  });

  it("a behavior element yields a counterfactual probe ('what breaks if the vault held $0.99/pair?')", () => {
    const probe = nextProbe(collateralElement, "the vault holds money");
    // A behavior element is best probed by perturbing the behavior (counterfactual)
    // or asking the learner to predict the resulting behavior.
    expect(["counterfactual", "predict-behavior"]).toContain(probe.kind);
    // The probe must reference the element's concrete subject, not be generic.
    expect(probe.question.toLowerCase()).toMatch(/\$0\.99|0\.99|vault|collateral|pair/);
  });

  it("a rationale element yields a probe that forces reasoning, not recall", () => {
    const probe = nextProbe(rationaleElement, "it's for safety");
    expect(BLUFF_RESISTANT_KINDS).toContain(probe.kind);
  });

  it("a grounded element can yield a locate-in-code probe tied to its citation", () => {
    // Probe selection is deterministic given (element, answer); across the probe
    // family every kind is one of the three bluff-resistant kinds.
    const probe = nextProbe(collateralElement, "");
    expect(BLUFF_RESISTANT_KINDS).toEqual([
      "counterfactual",
      "predict-behavior",
      "locate-in-code",
    ]);
    expect(BLUFF_RESISTANT_KINDS).toContain(probe.kind);
  });

  it("is deterministic — the same (element, answer) yields the same probe", () => {
    const a = nextProbe(collateralElement, "the vault holds money");
    const b = nextProbe(collateralElement, "the vault holds money");
    expect(a).toEqual(b);
  });
});
