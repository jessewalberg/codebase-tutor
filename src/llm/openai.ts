import OpenAI from "openai";
import type { ZodType } from "zod";
import type {
  CompleteRequest,
  CompleteResult,
  LLMProvider,
  ProviderCapabilities,
} from "./provider.js";
import { coerceStructured, type StructuredResult } from "./structured.js";

export interface OpenAIAdapterOptions {
  apiKey: string;
  model?: string;
  /** Per-request SDK timeout (ms). Default {@link DEFAULT_SDK_TIMEOUT_MS}. */
  timeout?: number;
}

/** Default SDK per-request timeout (ms) so a hung request can't wedge a run. */
export const DEFAULT_SDK_TIMEOUT_MS = 60_000;

/** Grader adapter — a different family from the builder, by design. */
export class OpenAIProvider implements LLMProvider {
  readonly family = "openai";
  readonly capabilities: ProviderCapabilities = { cacheableBlocks: false, structuredOutput: true };
  private readonly client: OpenAI;
  private readonly model: string;

  constructor(opts: OpenAIAdapterOptions) {
    this.client = new OpenAI({
      apiKey: opts.apiKey,
      timeout: opts.timeout ?? DEFAULT_SDK_TIMEOUT_MS,
    });
    this.model = opts.model ?? "gpt-5";
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const res = await this.client.chat.completions.create({
      model: this.model,
      messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    });
    const text = res.choices[0]?.message?.content ?? "";
    return { text };
  }

  // v1: yields the full completion once. True token streaming is wired in U9.
  async *stream(req: CompleteRequest): AsyncIterable<string> {
    const { text } = await this.complete(req);
    yield text;
  }

  async completeStructured<T>(
    schema: ZodType<T>,
    req: CompleteRequest,
  ): Promise<StructuredResult<T>> {
    const { text } = await this.complete({
      ...req,
      messages: [
        ...req.messages,
        {
          role: "user",
          content: "Respond with ONLY valid JSON matching the requested schema — no prose, no markdown fences.",
        },
      ],
    });
    return coerceStructured(schema, text);
  }
}
