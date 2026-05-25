---
id: ADR-0003
title: Egress gate wraps the provider (trust boundary)
status: accepted
date: 2026-05-24
owner: jesse
area: security
confidence: high
sources:
  - docs/plans/2026-05-24-001-feat-codebase-tutor-plan.md
  - OWASP LLM Top 10 (2025) LLM01; Microsoft Spotlighting (arXiv 2403.14720)
supersedes: none
superseded_by: none
review_by: 2026-09-01
---

# ADR-0003: Egress gate wraps the provider (trust boundary)

## Decision

The safety gate is implemented by **wrapping the `LLMProvider`** (`gateProvider(inner)` returns a new provider that closes over `inner`, which is never an enumerable property). Corpus/research modules receive only the gate-wrapped instance — there is no reference path to the raw adapter. Every egress path (`complete`/`stream`/`completeStructured`) runs ingested content through: normalize invisible chars → secret-scan + redact (gitleaks → secretlint → hard-refuse) → datamark untrusted content (strictest tier for web-research). Git history is redacted **before** assembly into any corpus chunk.

## Context

The tool ingests arbitrary codebases and live web content into LLM agents. "No content reaches a provider un-gated" must be a structural guarantee, not a convention an implementer can forget.

## Options considered

- **Gate as a function callers must remember to invoke** — relies on discipline; one missed call leaks.
- **Gate wraps the provider (chosen)** — callers physically cannot reach the raw provider, so the boundary is enforced by construction.

## Tradeoffs

- A small indirection layer on every LLM call.
- Prompt-injection defense is defense-in-depth, **not** elimination — OWASP/Anthropic both state injection cannot be fully prevented. The wrapper bounds blast radius (paired with ADR-0002's privilege control); it is not a guarantee.

## Risks

- A secret-scanner false negative or a novel injection shape can still pass; over-redaction bias and the privilege boundary (ADR-0002) are the mitigations.
- Hard-refuse when no scanner is present is intentional friction — better than sending unscanned content.

## What would change our mind

- A vetted, higher-assurance injection-defense primitive could replace the hand-rolled datamarking tier.

## Follow-up

- Revisit when/if a Phase-2 server-side deployment introduces SSRF surface for URL ingestion.
