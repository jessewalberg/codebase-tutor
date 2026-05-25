---
id: ADR-0001
title: Builder ≠ grader (two model families)
status: accepted
date: 2026-05-24
owner: jesse
area: grading-architecture
confidence: medium
sources:
  - docs/plans/2026-05-24-001-feat-codebase-tutor-plan.md
  - LLM-as-judge bias research (arXiv 2406.07791, 2510.27106)
supersedes: none
superseded_by: none
review_by: 2026-09-01
---

# ADR-0001: Builder ≠ grader (two model families)

## Decision

The model that **builds** the corpus and rubric (Anthropic / Claude, the "builder") is a different family from the model that **grades** free-form answers (OpenAI / GPT, the "grader"). Both sit behind one `LLMProvider` port; `resolveProviders` constructs the two instances and warns if they share a family.

## Context

The product's forcing-function rests on a fluency signal that "cannot be faked." If one model lineage writes both the answer key and the grade, a misread becomes self-confirming — the grader rewards the same mistake the builder baked in (self-preference circularity).

## Options considered

- **One model for build + grade** — simplest, one API key, but reintroduces self-preference circularity on the success-bearing path.
- **Two different families (chosen)** — a grader from a different lineage does not share the builder's *self-preference*.

## Tradeoffs

- Costs a second provider, second API key, and more config.
- **Scope of the protection (important):** the split mitigates *self-preference / self-consistency* circularity only. It does **not** defend against a *shared factual blind spot* — two families can both be wrong about a niche domain (e.g. Anchor 1.x / Solana specifics) in the same direction. Factual correctness is defended separately by citation-grounded rubrics (ADR-0002), the kappa calibration floor against a code-derived reference (U13), and ultimately the external human interview (U14).

## Risks

- A niche domain unfamiliar to both families is the split's known blind spot — caught only by the calibration floor and the human interview, not the split itself.

## What would change our mind

- Evidence that single-family grading with citation-grounding + kappa floor achieves equivalent reliability would let us drop the second provider.

## Follow-up

- Tune which concrete grader model is used; measure grader↔reference kappa per onboarded domain.
