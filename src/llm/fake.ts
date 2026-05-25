import type { ZodType } from "zod";
import type {
  CompleteRequest,
  CompleteResult,
  LLMProvider,
  ProviderCapabilities,
} from "./provider.js";
import { coerceStructured, type StructuredResult } from "./structured.js";

export interface FakeProviderOptions {
  completeText?: string;
  /** Raw text returned for completeStructured; routed through coerceStructured. */
  structuredRaw?: string;
  capabilities?: Partial<ProviderCapabilities>;
}

/**
 * In-memory provider for tests and downstream units. Satisfies the LLMProvider
 * contract without network access (Liskov-substitutable for real adapters).
 */
export class FakeProvider implements LLMProvider {
  readonly family: string;
  readonly capabilities: ProviderCapabilities;
  private readonly opts: FakeProviderOptions;

  constructor(family: string, opts: FakeProviderOptions = {}) {
    this.family = family;
    this.opts = opts;
    this.capabilities = {
      cacheableBlocks: opts.capabilities?.cacheableBlocks ?? false,
      structuredOutput: opts.capabilities?.structuredOutput ?? true,
    };
  }

  async complete(_req: CompleteRequest): Promise<CompleteResult> {
    return { text: this.opts.completeText ?? "" };
  }

  async *stream(_req: CompleteRequest): AsyncIterable<string> {
    yield this.opts.completeText ?? "";
  }

  async completeStructured<T>(
    schema: ZodType<T>,
    _req: CompleteRequest,
  ): Promise<StructuredResult<T>> {
    if (this.opts.structuredRaw === undefined) {
      throw new Error("FakeProvider: no structuredRaw configured for completeStructured");
    }
    return coerceStructured(schema, this.opts.structuredRaw);
  }
}
