---
id: ADR-0005
title: Multi-target corpus selection (--target), not one active target
status: accepted
date: 2026-05-25
owner: jesse
area: cli / corpus-store
confidence: medium
sources:
  - src/cli/store-path.ts
  - src/cli/onboard.ts
  - src/cli/spar.ts
  - src/cli/exam.ts
  - src/cli/progress.ts
  - docs/plans/2026-05-24-001-feat-codebase-tutor-plan.md
supersedes: none
superseded_by: none
review_by: 2026-09-01
---

# ADR-0005: Multi-target corpus selection (`--target`), not one active target

## Decision

The learner can keep several onboarded codebases side by side and choose which
one to work on per command. A shared resolver, `resolveStorePath({ db, target })`
(`src/cli/store-path.ts`), picks the Store DB with this precedence:

1. `--db <path>` — an explicit path the caller fully controls.
2. `--target <path|url>` — a stable per-codebase DB via `storePathFor(target)`
   (`.tutor/corpus-<sha256(target)[:12]>.db`).
3. neither — the single default DB `.tutor/corpus.db` (`defaultStorePath()`).

`onboard`, `spar`, `exam`, and `progress` all take `--target`/`--db` and route
through the one resolver, so `onboard --target X` and `spar --target X` agree on a
file. This reverses the plan's "v1 proves on ONE active target at a time" stance.

## Context

`storePathFor()` (a per-target hashed DB path) already existed but was wired to
nothing: only `onboard` had `--db`, and `spar`/`exam`/`progress` were hard-pinned
to `defaultStorePath()`. So "which codebase" was implicit — whatever was last
onboarded into the `.tutor/corpus.db` of the current directory. Choosing a
different codebase meant re-onboarding (destructive, ~30-min rebuild) or juggling
working directories. The learner asked to choose the codebase directly.

## Options considered

- **Per-directory corpora (no code).** One `.tutor/corpus.db` per directory;
  switch codebase by switching directory. Rejected as the only mechanism: forces
  directory juggling and hides the corpus location.
- **`--db` on every command (manual paths).** Symmetric with onboard's `--db`,
  but makes the learner manage opaque DB paths and re-type them consistently.
  Kept as the escape hatch, not the primary UX.
- **`--target <path|url>` keyed via `storePathFor` (chosen).** Reuses the helper
  designed for exactly this; one identifier selects the corpus across all
  commands; precedence keeps `--db` as an override and the default slot for
  back-compat.

## Tradeoffs

- `onboard <pathOrUrl> --target <pathOrUrl>` is slightly redundant: the positional
  says *what to read*, `--target` says *which slot to store under*. They are
  usually identical, but separable on purpose (e.g. read a throwaway clone path,
  store under the canonical URL key). Omitting `--target` keeps the old
  single-slot behavior, so existing corpora and docs keep working unchanged.
- The default slot is still implicit; `spar` with no flag cannot know which target
  you mean and falls back to `defaultStorePath()`.

## Risks

- No "active target" pointer yet, so a bare `spar` after `onboard X --target X`
  reads the default slot (empty), not X — a surprise until you pass `--target`.
- `storePathFor` keys off the raw input string, so `/repo` and `/repo/` (or a path
  vs. its URL) map to different DBs. Acceptable for v1; documented.

## What would change our mind

- If users routinely onboard one repo and forget `--target`, add a `.tutor/active`
  pointer that records the last onboarded target and defaults the runtime commands
  to it (then `--target` becomes the override, not a requirement).

## Follow-up

- Document `--target` in `README.md` (done).
- Consider a `tutor list` to enumerate onboarded targets (the `.tutor/corpus-*.db`
  files) once more than one is common.
