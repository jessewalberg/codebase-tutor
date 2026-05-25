/**
 * Cohen's kappa over per-element grading labels (R14; U13) — a PURE host-code
 * helper, no LLM, no I/O.
 *
 * Kappa measures inter-rater agreement CORRECTED FOR CHANCE between two equal-
 * length label sequences. In this codebase the two raters are:
 *
 *   - rater A: the GRADER's per-element labels (`present`/`missing`/`wrong`);
 *   - rater B: the CODE-DERIVED reference labels (the independent ground-truth
 *     anchor — see {@link ./reference-set.ts}).
 *
 * Comparing the grader to a code-derived anchor (NOT to the grader's own prior
 * grades) is what makes the floor mean CORRECTNESS, not mere self-consistency: a
 * lenient grader that agrees with itself still diverges from the code-derived
 * truth, and that divergence shows up as a LOW kappa here.
 *
 * Formula: kappa = (po - pe) / (1 - pe), where
 *   po = observed agreement (fraction of items both raters labeled the same);
 *   pe = expected agreement by chance = sum over labels L of
 *        (fraction A used L) * (fraction B used L).
 *
 * DEGENERATE CASE (documented convention). When `pe == 1` the denominator
 * `1 - pe` is 0 and the textbook formula is undefined (0/0 → NaN). `pe` reaches
 * 1 only when at least one rater used a single label for EVERY item (an all-one-
 * label distribution). We define the result WITHOUT NaN as:
 *   - {@link PERFECT_AGREEMENT} (1) when the raters also agree on every item
 *     (po == 1) — they trivially, completely agree;
 *   - 0 otherwise — there is no chance-corrected signal to report, so we report
 *     no agreement rather than a divide-by-zero.
 * Empty input is likewise defined as 0 (no items → no measurable agreement).
 */

/** A per-element grading label — the verdict status the grader emits per element. */
export type ElementLabel = "present" | "missing" | "wrong";

/**
 * The value kappa takes when two raters agree on every item. Exported so the
 * degenerate-case convention is testable and self-documenting.
 */
export const PERFECT_AGREEMENT = 1 as const;

/**
 * Compute Cohen's kappa between two equal-length label sequences.
 *
 * @throws RangeError when the sequences differ in length (no silent truncation —
 *   a length mismatch is a programming error, not a gradeable disagreement).
 */
export function cohensKappa(
  labelsA: readonly ElementLabel[],
  labelsB: readonly ElementLabel[],
): number {
  if (labelsA.length !== labelsB.length) {
    throw new RangeError(
      `cohensKappa: label sequences must be equal length (got ${labelsA.length} vs ${labelsB.length})`,
    );
  }

  const n = labelsA.length;
  // Empty input: no items to agree on → defined as 0, never NaN.
  if (n === 0) return 0;

  let agree = 0;
  const countA = new Map<ElementLabel, number>();
  const countB = new Map<ElementLabel, number>();

  for (let i = 0; i < n; i += 1) {
    const a = labelsA[i] as ElementLabel;
    const b = labelsB[i] as ElementLabel;
    if (a === b) agree += 1;
    countA.set(a, (countA.get(a) ?? 0) + 1);
    countB.set(b, (countB.get(b) ?? 0) + 1);
  }

  const po = agree / n;

  // pe = sum over every label seen by either rater of P_A(label) * P_B(label).
  const labels = new Set<ElementLabel>([...countA.keys(), ...countB.keys()]);
  let pe = 0;
  for (const label of labels) {
    pe += ((countA.get(label) ?? 0) / n) * ((countB.get(label) ?? 0) / n);
  }

  const denom = 1 - pe;
  // DEGENERATE: pe == 1 (an all-one-label rater) → denominator 0. Define the
  // result rather than dividing by zero: perfect agreement when po is also 1,
  // otherwise no measurable chance-corrected agreement (0).
  if (denom === 0) {
    return po === 1 ? PERFECT_AGREEMENT : 0;
  }

  return (po - pe) / denom;
}
