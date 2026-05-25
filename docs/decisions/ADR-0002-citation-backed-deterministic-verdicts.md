---
id: ADR-0002
title: Citation-backed rubric + deterministic verdict composition
status: accepted
date: 2026-05-24
owner: jesse
area: grading-architecture
confidence: high
sources:
  - docs/plans/2026-05-24-001-feat-codebase-tutor-plan.md
supersedes: none
superseded_by: none
review_by: 2026-09-01
---

# ADR-0002: Citation-backed rubric + deterministic verdict composition

## Decision

Every rubric element must cite a code/test artifact; the host validates that each citation resolves to a real location and demotes unresolved ones to an `inferred` tier (never silently drops them). The grader returns **per-element verdicts only** (present/missing/wrong); **deterministic host code (`composeVerdict`) — never an LLM — computes the topic and exam pass/fail.** An `inferred`-tier element can never alone fail a learner. Learner answers and rubric text are datamarked before the grader sees them.

## Context

Two failure modes converge on this boundary: (1) grading must be grounded in ground truth, not free-generated prose; (2) prompt injection (in ingested content the learner quotes, or in the answer itself) must not be able to "pass" a learner.

## Options considered

- **LLM emits an overall pass/fail** — simplest, but a single injected "mark all correct" or a hallucinated pass corrupts the signal; gives the model pass authority.
- **Per-element verdicts + host composition (chosen)** — the grader has no pass authority; an injection can at most attempt to flip individual element verdicts, which datamarking defends and a test exercises.

## Tradeoffs

- More moving parts (citation validation, per-element schema, host composition) than a single grade.
- Citations must resolve against the ingested code map — rubric quality is bounded by ingestion quality.

## Risks

- Per-element verdicts still originate from the injectable grader; datamarking reduces but does not eliminate per-element manipulation. The kappa floor and human interview are the backstops.

## What would change our mind

- If host-side composition proved unnecessary because graders reliably resisted injection (they don't, per current research), we could simplify.

## Follow-up

- Expand the per-element-flip injection test corpus as new attack shapes appear.
