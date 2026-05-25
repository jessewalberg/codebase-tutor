/**
 * Where the per-target Store DB lives. Shared by every command so `onboard`
 * writes the corpus to the same file `spar`/`exam`/`progress` read it from.
 *
 * v1 proves on ONE active target at a time (the plan's Phase B/C/D run against
 * Meridian). So the default is a single DB file under a `.tutor/` dir in the
 * current working directory; `--db <path>` overrides it for a specific target.
 * A per-target derivation ({@link storePathFor}) is provided for when multiple
 * targets are onboarded side by side — it keys the filename off a stable hash of
 * the target input so re-onboarding the same target reuses its DB.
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
