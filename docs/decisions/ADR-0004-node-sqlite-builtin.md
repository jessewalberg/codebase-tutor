---
id: ADR-0004
title: Persist on the node:sqlite builtin (not better-sqlite3)
status: accepted
date: 2026-05-24
owner: jesse
area: persistence
confidence: medium
sources:
  - docs/plans/2026-05-24-001-feat-codebase-tutor-plan.md
  - src/store/sqlite.ts
  - src/store/schema.ts
supersedes: none
superseded_by: none
review_by: 2026-09-01
---

# ADR-0004: Persist on the node:sqlite builtin (not better-sqlite3)

## Decision

The `Store` port is backed by the **`node:sqlite` builtin** (`DatabaseSync`),
not `better-sqlite3`. The driver is loaded at runtime via `createRequire` and
kept entirely behind the `Store` port (`src/store/sqlite.ts`); callers depend
only on the interface in `src/store/store.ts`. The Node floor is raised to
**`>= 22.13`**, the release where `node:sqlite` is stable enough to rely on.

## Context

The build plan originally said: "ship on `better-sqlite3`; migrate to
`node:sqlite` when stable." `better-sqlite3` is a native module that needs a
compile toolchain (node-gyp / prebuilt binaries per platform/Node-ABI), which is
exactly the kind of friction the rest of the stack avoids (e.g. prebuilt
`@vscode/tree-sitter-wasm` grammars instead of a native tree-sitter build). By
the time U2 landed, `node:sqlite` was available as a builtin and good enough for
the single-file, single-writer, prepared-statement workload this tool has — so
we shipped directly on it rather than taking on the native-module dependency and
a later migration.

## Options considered

- **`better-sqlite3` (the plan's original default)** — battle-tested, fast,
  synchronous API; but a native dependency with a per-platform build/prebuild
  burden and an extra supply-chain surface.
- **`node:sqlite` builtin (chosen)** — zero extra dependency, no native build,
  synchronous `DatabaseSync` API that maps cleanly onto the repository pattern;
  cost is a higher Node floor and a still-maturing API.

## Tradeoffs

- Raises the Node floor to `>= 22.13` (documented in `package.json` engines +
  README). Acceptable: dev is on 24 and the tool is a standalone CLI.
- `node:sqlite` is a newer surface than `better-sqlite3`; some advanced
  features/options differ. The port boundary means a swap back (or forward)
  touches only `src/store/`.

## Risks

- The `node:sqlite` API could change across Node minors. Mitigation: the driver
  is loaded behind the `Store` port and pinned by the engines floor.
- A bundler/transformer that strips the `node:` scheme can mis-resolve the
  builtin; mitigated by requiring the literal specifier at call time
  (`createRequire`) with a type-only `import type` for `DatabaseSync`.

## What would change our mind

- A measured performance or correctness gap on a real corpus that
  `better-sqlite3` would close, or a `node:sqlite` regression that the port
  cannot paper over.

## Follow-up

- Revisit if a future deployment target ships an older Node than 22.13, or if a
  multi-target/multi-writer mode (`storePathFor`) needs concurrency guarantees
  the builtin does not provide.
