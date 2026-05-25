import { describe, it, expect } from "vitest";
import {
  DEFAULT_FOLLOWUP_BUDGET,
  nextFollowup,
  type GapStatus,
} from "../../src/interviewer/followup.js";
import type { RubricElement } from "../../src/rubric/types.js";

function behaviorElement(): RubricElement {
  return {
    claim: "Minting a pair locks exactly $1.00 of collateral in the vault.",
    kind: "behavior",
    citation: { file: "programs/meridian/src/state.rs", symbol: "mint_pair" },
    tier: "grounded",
  };
}

describe("nextFollowup — correction vs elicitation by gap kind (R9)", () => {
  it("a 'wrong' element gets a CORRECTION probe", () => {
    const f = nextFollowup(behaviorElement(), "wrong", "it locks $2", 0, DEFAULT_FOLLOWUP_BUDGET);
    expect(f).not.toBeNull();
    expect(f?.mode).toBe("correction");
    expect(f?.question.length).toBeGreaterThan(0);
  });

  it("a 'missing' element gets an ELICITATION probe (distinct from correction)", () => {
    const f = nextFollowup(behaviorElement(), "missing", "", 0, DEFAULT_FOLLOWUP_BUDGET);
    expect(f).not.toBeNull();
    expect(f?.mode).toBe("elicitation");
  });

  it("the question is a single terse sentence (one terminal punctuation)", () => {
    const f = nextFollowup(behaviorElement(), "missing", "", 0, DEFAULT_FOLLOWUP_BUDGET);
    const sentences = (f?.question.match(/[.?!]/g) ?? []).length;
    expect(sentences).toBe(1);
  });
});

describe("nextFollowup — bounded chain (R9)", () => {
  it("returns null once the budget is exhausted (no infinite probing)", () => {
    const exhausted = nextFollowup(
      behaviorElement(),
      "missing",
      "",
      DEFAULT_FOLLOWUP_BUDGET,
      DEFAULT_FOLLOWUP_BUDGET,
    );
    expect(exhausted).toBeNull();
  });

  it("allows probes while attempts remain under the budget", () => {
    expect(
      nextFollowup(behaviorElement(), "wrong", "x", DEFAULT_FOLLOWUP_BUDGET - 1, DEFAULT_FOLLOWUP_BUDGET),
    ).not.toBeNull();
  });

  it("defaults to a budget of about 2", () => {
    expect(DEFAULT_FOLLOWUP_BUDGET).toBe(2);
  });

  it("does not affirm or restate the learner's answer in the probe (voice)", () => {
    const f = nextFollowup(behaviorElement(), "wrong", "the vault locks two dollars", 0, DEFAULT_FOLLOWUP_BUDGET);
    const q = (f?.question ?? "").toLowerCase();
    expect(q).not.toContain("two dollars");
    expect(q).not.toMatch(/^(great|good|correct|nice|right|exactly)\b/);
  });
});
