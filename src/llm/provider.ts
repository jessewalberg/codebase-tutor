import type { ZodType } from "zod";
import type { StructuredResult } from "./structured.js";

export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface CompleteRequest {
  messages: LLMMessage[];
  temperature?: number;
  maxTokens?: number;
  /** A large, reusable prefix the adapter MAY cache when it supports caching. */
  cacheableSystemPrefix?: string;
}

export interface CompleteResult {
  text: string;
}

export interface ProviderCapabilities {
  /** True when the adapter can cache a reused prefix (e.g. Anthropic cache_control). */
  cacheableBlocks: boolean;
  structuredOutput: boolean;
}

/**
 * The narrow port every domain module depends on — never a vendor SDK directly
 * (Dependency Inversion). Two instances are configured: a `builder` (corpus +
 * rubric) and a different-family `grader` (per-element verdicts).
 */
export interface LLMProvider {
  readonly family: string;
  readonly capabilities: ProviderCapabilities;
  complete(req: CompleteRequest): Promise<CompleteResult>;
  stream(req: CompleteRequest): AsyncIterable<string>;
  completeStructured<T>(schema: ZodType<T>, req: CompleteRequest): Promise<StructuredResult<T>>;
}
