/**
 * Opaque-document persistence helper (consolidation of three near-identical
 * read/write sites: the corpus doc, the exam prediction, and the interview log).
 *
 * The {@link Store} port (U2) exposes a corpus repository keyed by `{ id, title,
 * kind }` with no bespoke document method. Several units stash a single OPAQUE
 * JSON document under a reserved corpus id, with the JSON in the row's `title`.
 * Before this helper each unit hand-rolled its own `JSON.parse` + ad-hoc
 * `typeof === "object" && kind === ...` guard, which silently returned `null`
 * (or `undefined`) on ANY drift — a schema change in one place could quietly
 * disable a downstream gate.
 *
 * This module centralizes the pattern and makes drift LOUD: every read
 * `safeParse`s the parsed JSON against a caller-supplied Zod schema. A
 * malformed/non-JSON row returns `null` (the documented "nothing persisted"
 * signal), but a row that PARSES yet FAILS the schema throws
 * {@link OpaqueDocDriftError} — so a serialization-format drift surfaces instead
 * of masquerading as "no document".
 */

import type { ZodType } from "zod";
import type { CorpusKind, Store } from "./store.js";

/** Thrown when a persisted opaque doc parses as JSON but fails its schema. */
export class OpaqueDocDriftError extends Error {
  /** The reserved row id whose stored JSON drifted from the expected schema. */
  readonly id: string;
  /** The raw stored JSON (for diagnostics). */
  readonly raw: string;
  constructor(id: string, raw: string, detail: string) {
    super(
      `Persisted document "${id}" drifted from its schema (${detail}). ` +
        "The stored format is incompatible with the current code.",
    );
    this.name = "OpaqueDocDriftError";
    this.id = id;
    this.raw = raw;
  }
}

/** Where + how a single opaque document is persisted. */
export interface OpaqueDocSpec<T> {
  /** Reserved corpus-row id the document lives under. */
  id: string;
  /** The corpus kind to tag the row with. */
  kind: CorpusKind;
  /** The Zod schema the document is validated against on read AND write. */
  schema: ZodType<T>;
}

/**
 * Serialize `value` (after schema-validating it) and upsert it as the opaque
 * corpus row for `spec.id`. Idempotent: re-storing overwrites the row.
 */
export function storeOpaqueDoc<T>(store: Store, spec: OpaqueDocSpec<T>, value: T): void {
  // Validate before writing so a malformed doc never reaches the DB.
  const checked = spec.schema.parse(value);
  store.corpus.upsert({
    id: spec.id,
    title: JSON.stringify(checked),
    kind: spec.kind,
  });
}

/**
 * Read the opaque document for `spec.id`. Returns `null` when nothing is
 * persisted (or the row is not valid JSON). THROWS {@link OpaqueDocDriftError}
 * when the row parses as JSON but fails the schema — drift is loud, not silent.
 */
export function readOpaqueDoc<T>(store: Store, spec: OpaqueDocSpec<T>): T | null {
  const row = store.corpus.get(spec.id);
  if (row === undefined) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(row.title);
  } catch {
    // Not JSON at all — treat as "nothing usable persisted".
    return null;
  }

  const result = spec.schema.safeParse(parsed);
  if (!result.success) {
    throw new OpaqueDocDriftError(spec.id, row.title, result.error.message);
  }
  return result.data;
}

/** Remove the opaque document for `spec.id` (no-op when absent). */
export function clearOpaqueDoc(store: Store, id: string): void {
  store.corpus.delete(id);
}
