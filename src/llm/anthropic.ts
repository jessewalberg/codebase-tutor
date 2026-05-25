import Anthropic from "@anthropic-ai/sdk";
import type { ZodType } from "zod";
import type {
  CompleteRequest,
  CompleteResult,
  LLMProvider,
  ProviderCapabilities,
} from "./provider.js";
import { coerceStructured, type StructuredResult } from "./structured.js";

export interface AnthropicAdapterOptions {
  apiKey: string;
  model?: string;
}

/** Builder adapter (corpus + rubric). Default family for generation. */
export class AnthropicProvider implements LLMProvider {
  readonly family = "anthropic";
  readonly capabilities: ProviderCapabilities = { cacheableBlocks: true, structuredOutput: true };
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(opts: AnthropicAdapterOptions) {
    this.client = new Anthropic({ apiKey: opts.apiKey });
    this.model = opts.model ?? "claude-opus-4-7";
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const system = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const messages = req.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

    const res = await this.client.messages.create({
      model: this.model,
      max_tokens: req.maxTokens ?? 4096,
      messages,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(system ? { system } : {}),
    });

    const text = res.content.map((block) => (block.type === "text" ? block.text : "")).join("");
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
