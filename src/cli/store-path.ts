/**
 * Where the per-target Store DB lives. Shared by every command so `onboard`
 * writes the corpus to the same file `spar`/`exam`/`progress` read it from.
 *
 * Several codebases can be onboarded side by side (ADR-0005). Every command
 * picks its DB through {@link resolveStorePath}: an explicit `--db <path>` wins,
 * else `--target <path|url>` selects a stable per-codebase DB ({@link storePathFor},
 * keyed off a hash of the target so re-onboarding the same target reuses its DB),
 * else the single default DB ({@link defaultStorePath}) — preserving the original
 * one-active-target workflow when no selector is passed.
 */

import { createHash } from "node:crypto";
import { join } from "node:path";

/** The directory holding tutor's per-target SQLite DBs (under cwd). */
export const TUTOR_DIR = ".tutor";

/** The default single-target DB path (one active onboarded target). */
export function defaultStorePath(): string {
  return join(TUTOR_DIR, "corpus.db");
}

/**
 * A stable per-target DB path derived from the target input. Re-onboarding the
 * same path/URL maps to the same file (idempotent corpus upsert). Used when a
 * caller wants distinct DBs per target rather than the single default.
 */
export function storePathFor(target: string): string {
  const hash = createHash("sha256").update(target).digest("hex").slice(0, 12);
  return join(TUTOR_DIR, `corpus-${hash}.db`);
}

/** Store-selection options shared by every command (onboard/spar/exam/progress). */
export interface StorePathOptions {
  /** Explicit DB path; wins over everything when set. */
  db?: string;
  /** A codebase identifier (path/URL) selecting its per-target DB via {@link storePathFor}. */
  target?: string;
}

/**
 * Resolve which Store DB a command should use, identically across commands so
 * `onboard --target X` and `spar --target X` agree on a file. Precedence
 * (most specific first):
 *
 *   1. `--db <path>` — an explicit path the caller fully controls.
 *   2. `--target <path|url>` — a stable per-codebase DB ({@link storePathFor}),
 *      enabling several onboarded codebases side by side.
 *   3. neither — the single default DB ({@link defaultStorePath}), preserving the
 *      original one-active-target workflow.
 */
export function resolveStorePath(opts: StorePathOptions): string {
  if (opts.db !== undefined) return opts.db;
  if (opts.target !== undefined) return storePathFor(opts.target);
  return defaultStorePath();
}
