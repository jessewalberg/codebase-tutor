# Runbook: v1 first-run, success gate, and generality check (U14)

This runbook covers the **manual, runtime** half of U14. The code half — the
deterministic success gate, the human-interview log, and the prediction-vs-real
comparison — ships in `src/exam/success-gate.ts` and `src/exam/interview-log.ts`
and is fully unit-tested in `test/exam/success-gate.test.ts`.

The steps below are **not** automated and **not** part of the test suite. They
need real API keys (Anthropic builder + OpenAI grader), real repos, and a real
human interviewer. Do not try to script them — coding an automated interviewer
would re-introduce the self-certification circularity the gate exists to break.

---

## The forcing function (what "done" means)

v1 is **done** only when `evaluateV1Done` returns `done: true`, which requires
ALL THREE of:

1. **Exam predicted READY** — `tutor exam` ran and produced a `ready` verdict
   (persisted as the exam prediction; see `src/exam/exam.ts`).
2. **Grader calibration cleared** — the grader cleared the Cohen's-kappa floor
   (`KAPPA_FLOOR`) against the code-derived reference set
   (`src/exam/reference-set.ts`), so the prediction is trustworthy and not a
   lenient self-grade.
3. **A logged, passing, human-conducted interview** — a real human ran an
   unscripted interview and the outcome was recorded as `pass` via
   `logInterview` (persisted under the reserved corpus id `__human_interview__`).

If the exam predicts ready but the human interview **fails**, the gate refuses
"done" **and** surfaces a prominent `false-ready` calibration miss — the grader
told you that you were ready when you were not. That signal is the whole point.

---

## Step 1 — Meridian first-run (the v1 proof)

Meridian (`/Volumes/home-ext/projects/peak6`) is the first onboarded target; its
rich docs/ADRs make it a favorable first case.

1. `tutor onboard /Volumes/home-ext/projects/peak6` — clone/read, scan + redact,
   build the gated corpus (glossary, expedition order, why-bank, citation-backed
   rubric).
2. `tutor spar` — complete the interviewer loop until readiness unlocks the exam.
3. `tutor exam` — sit the closed-book exam; record the predicted verdict.
4. **Confirm calibration cleared** — the exam-ready signal only counts when the
   grader cleared the kappa floor against the code-derived reference set.
5. **Run the real human interview** — have a human (not the tool) conduct an
   unscripted interview where you defend Meridian cold. Record the outcome with
   `logInterview` (pass/fail + notes).
6. **Check the gate** — `evaluateV1Done` is `done: true` only when steps 3–5 all
   succeed. Inspect any surfaced `calibrationMiss`.

---

## Step 2 — Generality stress test (doc-sparse second codebase)

To validate that the pipeline generalizes beyond Meridian's doc-rich case, run
the **same** onboarding pipeline against a deliberately **doc-sparse**,
unfamiliar-domain repo and record whether it:

- produces a coherent, domain-concept-first expedition order (not just centrality),
- builds a citation-backed rubric whose citations resolve against real code, and
- supports a fluency/grading session that the kappa floor still gates.

This run is **recorded** (notes + outcome), not gated — it is the
origin Success Criteria generality item, captured here as a manual observation.

---

## Why these stay manual

- Real API keys + network egress are required (no fixtures can stand in for the
  builder/grader on a real repo).
- The human interview is the one boundary the tool **cannot** mock; that is
  precisely why it is the forcing function. An automated stand-in would recreate
  the green-CI-hiding-defects failure mode (Meridian U20 institutional learning).
