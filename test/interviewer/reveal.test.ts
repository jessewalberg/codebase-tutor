import { describe, it, expect } from "vitest";
import {
  buildModelAnswer,
  reveal,
  type RevealReason,
} from "../../src/interviewer/reveal.js";
import type { Rubric } from "../../src/rubric/types.js";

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
        claim: "Yes and No tokens are issued together as a pair.",
        kind: "behavior",
        citation: { file: "programs/meridian/src/state.rs", symbol: "mint_pair" },
        tier: "grounded",
      },
      {
        // An inferred element: still informative in a model answer, but it can
        // never alone fail a learner, and the model answer should mark it.
        claim: "The design favors capital efficiency.",
        kind: "rationale",
        citation: { file: "docs/why.md" },
        tier: "inferred",
      },
    ],
  };
}

describe("buildModelAnswer — what a reveal shows", () => {
  it("synthesizes the model answer from the rubric's grounded claims", () => {
    const answer = buildModelAnswer(rubric());
    expect(answer).toContain("locks exactly $1.00 of collateral");
    expect(answer).toContain("issued together as a pair");
  });

  it("labels inferred elements so a reveal never presents a guess as ground truth", () => {
    const answer = buildModelAnswer(rubric());
    expect(answer).toMatch(/inferred/i);
    expect(answer).toContain("favors capital efficiency");
  });

  it("is deterministic — same rubric yields the same model answer", () => {
    expect(buildModelAnswer(rubric())).toBe(buildModelAnswer(rubric()));
  });
});

describe("reveal — the reveal decision marks the topic weak", () => {
  const reasons: RevealReason[] = ["exhausted", "requested", "dont-know"];

  for (const reason of reasons) {
    it(`reason="${reason}" produces a model answer and a weak-spot mark for the topic`, () => {
      const r = reveal(rubric(), reason, 1_700_000_000_000);
      // The model answer is shown to the learner.
      expect(r.modelAnswer).toContain("locks exactly $1.00 of collateral");
      // The topic is marked weak, tagged with the topic + the reason.
      expect(r.weakSpot.topicId).toBe("collateral invariant");
      expect(r.weakSpot.createdAt).toBe(1_700_000_000_000);
      expect(r.weakSpot.reason).toContain(reason);
    });
  }

  it("carries the reason through so callers can distinguish dont-know from exhaustion", () => {
    expect(reveal(rubric(), "dont-know", 1).reason).toBe("dont-know");
    expect(reveal(rubric(), "exhausted", 1).reason).toBe("exhausted");
  });
});
