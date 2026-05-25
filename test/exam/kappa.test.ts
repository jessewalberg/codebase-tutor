import { describe, it, expect } from "vitest";
import {
  cohensKappa,
  PERFECT_AGREEMENT,
  type ElementLabel,
} from "../../src/exam/kappa.js";
import {
  calibrateGrader,
  examReadyCounts,
  KAPPA_FLOOR,
  type CalibrationDeps,
  type ReferenceAnswer,
} from "../../src/exam/reference-set.js";
import { gateProvider, type GatedProvider } from "../../src/safety/egress-gate.js";
import { GitleaksScanner, type ScannerExec } from "../../src/safety/secret-scan.js";
import type { LLMProvider, CompleteRequest } from "../../src/llm/provider.js";
import type { StructuredResult } from "../../src/llm/structured.js";
import { coerceStructured } from "../../src/llm/structured.js";
import { DEFAULT_MARKER } from "../../src/safety/untrusted.js";
import type { Rubric } from "../../src/rubric/types.js";
import type { ZodType } from "zod";
import type { ExamResult } from "../../src/exam/exam.js";

/** A scanner that finds nothing (fixtures carry no secrets). */
function execNoFindings(): ScannerExec {
  return async () => [];
}

/**
 * A test-local grader whose per-element verdicts depend on WHICH learner answer
 * it sees, so a single reference set can exercise correct/partial/wrong answers
 * in one calibration run. `verdictsFor(answer)` returns the raw grader payload
 * (a `{ verdicts: [...] }` object) for that answer; an unknown answer throws so
 * a mis-wired test fails loudly rather than silently grading everything alike.
 */
function answerDrivenGrader(
  verdictsFor: (answer: string) => object,
): GatedProvider {
  const inner: LLMProvider = {
    family: "openai-fake",
    capabilities: { cacheableBlocks: false, structuredOutput: true },
    async complete() {
      return { text: "" };
    },
    async *stream() {
      yield "";
    },
    async completeStructured<T>(
      schema: ZodType<T>,
      req: CompleteRequest,
    ): Promise<StructuredResult<T>> {
      // The learner answer is the last untrusted user message; its content is
      // datamarked by the gate, but the original answer text is still a substring.
      const last = req.messages[req.messages.length - 1];
      const content = last?.content ?? "";
      const payload = matchAnswer(verdictsFor, content);
      return coerceStructured(schema, JSON.stringify(payload));
    },
  };
  return gateProvider(inner, { scanner: new GitleaksScanner(execNoFindings()) });
}

/**
 * The gate datamarks the answer (a marker is interleaved between tokens), so the
 * exact answer string is NOT a contiguous substring of the gated content. Strip
 * the marker (and collapse whitespace) to reconstruct the token stream, then
 * match which known reference answer it contains.
 */
const KNOWN_ANSWERS = new Set<string>();
function matchAnswer(verdictsFor: (a: string) => object, gated: string): object {
  const norm = (s: string): string => s.split(DEFAULT_MARKER).join(" ").replace(/\s+/g, " ");
  const haystack = norm(gated);
  for (const a of KNOWN_ANSWERS) {
    if (haystack.includes(norm(a))) return verdictsFor(a);
  }
  throw new Error(`answerDrivenGrader: no known answer found in gated content`);
}

/** A two-element grounded rubric; both elements code-derived (grounded). */
function twoElementRubric(): Rubric {
  return {
    topic: "invariant",
    elements: [
      {
        claim: "The vault holds exactly $1 of collateral per Yes+No pair.",
        kind: "behavior",
        citation: { file: "programs/meridian/src/lib.rs", symbol: "mint_pair" },
        tier: "grounded",
      },
      {
        claim: "Yes wins at >= strike, not strict >.",
        kind: "rationale",
        citation: { file: "programs/meridian/src/settle.rs", symbol: "settle_market" },
        tier: "grounded",
      },
    ],
  };
}

/**
 * A code-derived reference set: three answers (correct / partial / wrong) with
 * the GROUND-TRUTH per-element labels each SHOULD receive — derived from the
 * cited code, not from any grader's output. This is the independent anchor.
 */
function referenceSet(): ReferenceAnswer[] {
  const set: ReferenceAnswer[] = [
    {
      answer: "REF-correct: $1 collateral per pair; Yes wins at or above strike",
      expectedVerdicts: ["present", "present"],
    },
    {
      answer: "REF-partial: $1 collateral per pair, but I forget the boundary rule",
      expectedVerdicts: ["present", "missing"],
    },
    {
      answer: "REF-wrong: the vault is unbacked and Yes wins strictly above strike",
      expectedVerdicts: ["wrong", "wrong"],
    },
  ];
  KNOWN_ANSWERS.clear();
  for (const r of set) KNOWN_ANSWERS.add(r.answer);
  return set;
}

function deps(grader: GatedProvider): CalibrationDeps {
  return { grader, rubric: twoElementRubric() };
}

describe("cohensKappa — pure agreement over per-element labels", () => {
  it("returns PERFECT_AGREEMENT (1) when two raters agree on every label", () => {
    const a: ElementLabel[] = ["present", "missing", "wrong", "present"];
    const b: ElementLabel[] = ["present", "missing", "wrong", "present"];
    expect(cohensKappa(a, b)).toBeCloseTo(1, 10);
  });

  it("returns ~0 for chance-level agreement and is negative for systematic disagreement", () => {
    // Perfectly anti-correlated on a balanced two-label distribution: observed
    // agreement 0, so kappa is negative.
    const a: ElementLabel[] = ["present", "present", "missing", "missing"];
    const b: ElementLabel[] = ["missing", "missing", "present", "present"];
    expect(cohensKappa(a, b)).toBeLessThan(0);
  });

  it("matches a known agreement table within tolerance", () => {
    // 10 items: 8 agree (4 present/present, 4 missing/missing), 2 disagree.
    const a: ElementLabel[] = [
      "present", "present", "present", "present",
      "missing", "missing", "missing", "missing",
      "present", "missing",
    ];
    const b: ElementLabel[] = [
      "present", "present", "present", "present",
      "missing", "missing", "missing", "missing",
      "missing", "present",
    ];
    // po = 0.8. Marginals: a => present 5, missing 5; b => present 5, missing 5.
    // pe = (5/10)*(5/10) + (5/10)*(5/10) = 0.5. kappa = (0.8-0.5)/(1-0.5) = 0.6.
    expect(cohensKappa(a, b)).toBeCloseTo(0.6, 10);
  });

  it("throws on mismatched-length label sequences (no silent truncation)", () => {
    expect(() => cohensKappa(["present"], ["present", "missing"])).toThrow();
  });
});

describe("cohensKappa — degenerate all-one-label distribution (edge)", () => {
  it("returns PERFECT_AGREEMENT (no NaN / divide-by-zero) when both raters use one label and agree", () => {
    const a: ElementLabel[] = ["present", "present", "present"];
    const b: ElementLabel[] = ["present", "present", "present"];
    const k = cohensKappa(a, b);
    expect(Number.isNaN(k)).toBe(false);
    expect(k).toBe(PERFECT_AGREEMENT);
  });

  it("returns 0 (not NaN) when expected agreement is 1 but the raters disagree somewhere", () => {
    // One rater is constant 'present'; the other is mostly 'present' with one
    // 'missing'. pe collapses toward 1 → guarded so the result is defined, not NaN.
    const a: ElementLabel[] = ["present", "present", "present", "present"];
    const b: ElementLabel[] = ["present", "present", "present", "missing"];
    const k = cohensKappa(a, b);
    expect(Number.isNaN(k)).toBe(false);
    expect(k).toBe(0);
  });

  it("returns 0 (not NaN) on empty input", () => {
    const k = cohensKappa([], []);
    expect(Number.isNaN(k)).toBe(false);
    expect(k).toBe(0);
  });
});

describe("calibrateGrader — happy path (clears the floor)", () => {
  it("a grader whose labels match the code-derived reference clears KAPPA_FLOOR", async () => {
    const ref = referenceSet();
    // A faithful grader: it returns EXACTLY the code-derived ground-truth labels.
    const grader = answerDrivenGrader((answer) => {
      const expected = ref.find((r) => r.answer === answer)!.expectedVerdicts;
      return { verdicts: expected.map((status, elementId) => ({ elementId, status })) };
    });

    const cal = await calibrateGrader(ref, deps(grader));

    expect(cal.kappa).toBeCloseTo(1, 10);
    expect(cal.kappa).toBeGreaterThanOrEqual(KAPPA_FLOOR);
    expect(cal.cleared).toBe(true);
    expect(cal.divergences).toEqual([]);
  });
});

describe("calibrateGrader — error path (systematic divergence does NOT clear)", () => {
  it("a grader that systematically diverges fails the floor and surfaces divergent elements", async () => {
    const ref = referenceSet();
    // A lenient grader that marks EVERYTHING present — it agrees with the
    // reference only on the genuinely-correct answer, diverging on the rest.
    const grader = answerDrivenGrader((answer) => {
      const n = ref.find((r) => r.answer === answer)!.expectedVerdicts.length;
      return { verdicts: Array.from({ length: n }, (_, elementId) => ({ elementId, status: "present" })) };
    });

    const cal = await calibrateGrader(ref, deps(grader));

    expect(cal.cleared).toBe(false);
    expect(cal.kappa).toBeLessThan(KAPPA_FLOOR);
    // The divergent elements are surfaced (the partial + wrong answers diverge).
    expect(cal.divergences.length).toBeGreaterThan(0);
    // Each divergence pins which reference answer + element disagreed, with both labels.
    const partialDiverged = cal.divergences.some(
      (d) => d.answer.startsWith("REF-partial") && d.expected === "missing" && d.observed === "present",
    );
    expect(partialDiverged).toBe(true);
  });
});

describe("examReadyCounts — calibration gate", () => {
  const examReady: ExamResult = {
    locked: false,
    verdict: { ready: true, topics: [{ topicId: "alpha", outcome: "passing", unsatisfied: [] }] },
  };

  it("an exam-ready verdict does NOT count as trustworthy until calibration is cleared", () => {
    expect(
      examReadyCounts(examReady, { kappa: 0.1, cleared: false, divergences: [] }),
    ).toBe(false);
  });

  it("an exam-ready verdict counts once calibration is cleared", () => {
    expect(
      examReadyCounts(examReady, { kappa: 0.95, cleared: true, divergences: [] }),
    ).toBe(true);
  });

  it("a not-ready exam never counts even when calibration is cleared", () => {
    const notReady: ExamResult = {
      locked: false,
      verdict: { ready: false, topics: [] },
    };
    expect(
      examReadyCounts(notReady, { kappa: 0.95, cleared: true, divergences: [] }),
    ).toBe(false);
  });

  it("a locked exam never counts", () => {
    const locked: ExamResult = { locked: true };
    expect(
      examReadyCounts(locked, { kappa: 0.95, cleared: true, divergences: [] }),
    ).toBe(false);
  });
});
