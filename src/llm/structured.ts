import type { ZodType } from "zod";

/** Thrown when a provider's output cannot be parsed/validated into the requested schema. */
export class StructuredOutputError extends Error {
  readonly raw: string;
  constructor(message: string, raw: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "StructuredOutputError";
    this.raw = raw;
  }
}

export interface StructuredResult<T> {
  value: T;
  raw: string;
}

/** Strip a ```json … ``` (or bare ```) fence some models wrap JSON in. */
function stripFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1] ?? trimmed;
}

/**
 * Host-side re-validation of provider output. Every adapter routes structured
 * output through this so the per-element verdict contract is identical across
 * model families (the builder≠grader split depends on this — see plan U1/U8).
 */
export function coerceStructured<T>(schema: ZodType<T>, raw: string): StructuredResult<T> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFences(raw));
  } catch (cause) {
    throw new StructuredOutputError("Provider returned non-JSON output", raw, { cause });
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new StructuredOutputError(
      `Provider output failed schema validation: ${result.error.message}`,
      raw,
    );
  }
  return { value: result.data, raw };
}
