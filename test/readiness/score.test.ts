import { describe, it, expect } from "vitest";
import {
  scoreTopic,
  isExamUnlocked,
  MASTERED_THRESHOLD,
  REVEAL_CAP,
  EXAM_UNLOCK_FRACTION,
  type TopicSignals,
} from "../../src/readiness/score.js";
import type { Readiness } from "../../src/store/store.js";

/** A topic with N grounded elements, all answered present, no follow-ups, no reveal. */
function coldPerfect(groundedCount: number): TopicSignals {
  return {
    attempted: true,
    revealed: false,
    grounded: { present: groundedCount, missing: 0, wrong: 0 },
    followup: { attemptsUsed: 0, budget: 2 },
  };
}

describe("scoreTopic — cold mastery (R11 happy path)", () => {
  it("all grounded elements answered cold + no follow-ups → mastered, score 1", () => {
    const { score, status } = scoreTopic(coldPerfect(3));
    expect(status).toBe("mastered");
    expect(score).toBe(1);
  });

  it("clears the documented mastery threshold when fully covered cold", () => {
    const { score } = scoreTopic(coldPerfect(1));
    expect(score).toBeGreaterThanOrEqual(MASTERED_THRESHOLD);
  });
});

describe("scoreTopic — a reveal caps below mastered (R11 edge: revealed answer)", () => {
  it("a revealed topic is capped at 'shaky' even when every element was eventually covered", () => {
    const signals: TopicSignals = {
      attempted: true,
      revealed: true,
      // Pretend the elements were all eventually present — the reveal still caps it.
      grounded: { present: 2, missing: 0, wrong: 0 },
      followup: { attemptsUsed: 2, budget: 2 },
    };
    const { score, status } = scoreTopic(signals);
    expect(status).not.toBe("mastered");
    expect(status).toBe("shaky");
    expect(score).toBeLessThanOrEqual(REVEAL_CAP);
  });

  it("a reveal caps the score below the mastery threshold no matter the coverage", () => {
    const revealed: TopicSignals = {
      attempted: true,
      revealed: true,
      grounded: { present: 5, missing: 0, wrong: 0 },
      followup: { attemptsUsed: 0, budget: 2 },
    };
    expect(scoreTopic(revealed).score).toBeLessThan(MASTERED_THRESHOLD);
  });
});

describe("scoreTopic — partial coverage and wrong assertions stay shaky", () => {
  it("a missing grounded element keeps the topic 'shaky', not 'mastered'", () => {
    const { status } = scoreTopic({
      attempted: true,
      revealed: false,
      grounded: { present: 1, missing: 1, wrong: 0 },
      followup: { attemptsUsed: 1, budget: 2 },
    });
    expect(status).toBe("shaky");
  });

  it("a WRONG grounded element caps below mastered even at full presence count", () => {
    const { status } = scoreTopic({
      attempted: true,
      revealed: false,
      grounded: { present: 2, missing: 0, wrong: 1 },
      followup: { attemptsUsed: 0, budget: 2 },
    });
    expect(status).not.toBe("mastered");
  });

  it("surviving follow-ups still mastered, but using them lowers the score vs cold", () => {
    const cold = scoreTopic(coldPerfect(2));
    const probed = scoreTopic({
      attempted: true,
      revealed: false,
      grounded: { present: 2, missing: 0, wrong: 0 },
      followup: { attemptsUsed: 2, budget: 2 },
    });
    // Needing the full follow-up budget to cover every element is not cold mastery.
    expect(probed.score).toBeLessThan(cold.score);
  });
});

describe("scoreTopic — an un-attempted topic is 'unseen' (R11 edge)", () => {
  it("never attempted → status 'unseen', score 0", () => {
    const { score, status } = scoreTopic({
      attempted: false,
      revealed: false,
      grounded: { present: 0, missing: 0, wrong: 0 },
      followup: { attemptsUsed: 0, budget: 2 },
    });
    expect(status).toBe("unseen");
    expect(score).toBe(0);
  });

  it("a rubric with zero grounded elements cannot be mastered (nothing to demonstrate)", () => {
    const { status } = scoreTopic({
      attempted: true,
      revealed: false,
      grounded: { present: 0, missing: 0, wrong: 0 },
      followup: { attemptsUsed: 0, budget: 2 },
    });
    expect(status).not.toBe("mastered");
  });
});

describe("isExamUnlocked — gates on enough topics reaching the threshold (R11)", () => {
  function row(topicId: string, status: Readiness["status"], score: number): Readiness {
    return { topicId, status, score, updatedAt: 0 };
  }

  it("is false while topics are still shaky", () => {
    const all: Readiness[] = [
      row("a", "mastered", 1),
      row("b", "shaky", 0.4),
      row("c", "shaky", 0.3),
    ];
    expect(isExamUnlocked(all)).toBe(false);
  });

  it("unseen topics do NOT count toward the unlock denominator", () => {
    // One mastered, one unseen. Among SEEN topics, 100% are mastered → unlocked,
    // even though half the rubric is untouched.
    const all: Readiness[] = [row("a", "mastered", 1), row("b", "unseen", 0)];
    expect(isExamUnlocked(all)).toBe(true);
  });

  it("becomes true once the mastered fraction of seen topics clears the threshold", () => {
    const seenCount = 5;
    const masteredNeeded = Math.ceil(seenCount * EXAM_UNLOCK_FRACTION);
    const all: Readiness[] = [];
    for (let i = 0; i < masteredNeeded; i += 1) {
      all.push(row(`m${i}`, "mastered", 1));
    }
    for (let i = masteredNeeded; i < seenCount; i += 1) {
      all.push(row(`s${i}`, "shaky", 0.3));
    }
    expect(all.filter((r) => r.status !== "unseen")).toHaveLength(seenCount);
    expect(isExamUnlocked(all)).toBe(true);
  });

  it("is false with no seen topics at all (nothing earned)", () => {
    expect(isExamUnlocked([])).toBe(false);
    expect(isExamUnlocked([row("a", "unseen", 0)])).toBe(false);
  });
});
