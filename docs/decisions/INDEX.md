# Decision Records

Architectural decisions for codebase-tutor. Each is costly to reverse and shapes the system's core guarantees.

| ID | Title | Status | Date |
|----|-------|--------|------|
| [ADR-0001](ADR-0001-builder-grader-split.md) | Builder ≠ grader (two model families) | accepted | 2026-05-24 |
| [ADR-0002](ADR-0002-citation-backed-deterministic-verdicts.md) | Citation-backed rubric + deterministic verdict composition | accepted | 2026-05-24 |
| [ADR-0003](ADR-0003-egress-gate-trust-boundary.md) | Egress gate wraps the provider (trust boundary) | accepted | 2026-05-24 |
| [ADR-0004](ADR-0004-node-sqlite-builtin.md) | Persist on the node:sqlite builtin (not better-sqlite3) | accepted | 2026-05-24 |
| [ADR-0005](ADR-0005-multi-target-corpus-selection.md) | Multi-target corpus selection (--target), not one active target | accepted | 2026-05-25 |

Source: `docs/plans/2026-05-24-001-feat-codebase-tutor-plan.md` (Key Technical Decisions) and the brainstorm review that produced them (`docs/brainstorms/2026-05-24-codebase-tutor-requirements.md`).
