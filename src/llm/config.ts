import type { LLMProvider } from "./provider.js";
import { AnthropicProvider } from "./anthropic.js";
import { OpenAIProvider } from "./openai.js";

export interface ProviderPair {
  /** Corpus + rubric generation. */
  builder: LLMProvider;
  /** Per-element grading — deliberately a different family from the builder. */
  grader: LLMProvider;
}

/**
 * Warn (do not throw) when builder and grader share a family. The split's value
 * is breaking *self-preference* circularity; same-family reduces that protection.
 */
export function assertDistinctFamilies(
  builder: LLMProvider,
  grader: LLMProvider,
  warn: (msg: string) => void = console.warn,
): void {
  if (builder.family === grader.family) {
    warn(
      `Builder and grader are the same family ("${builder.family}"). ` +
        `Self-preference circularity protection is reduced — prefer different model families.`,
    );
  }
}

export function resolveProviders(
  env: NodeJS.ProcessEnv = process.env,
  warn: (msg: string) => void = console.warn,
): ProviderPair {
  const anthropicKey = env.ANTHROPIC_API_KEY;
  const openaiKey = env.OPENAI_API_KEY;
  if (!anthropicKey) throw new Error("ANTHROPIC_API_KEY is required (builder provider).");
  if (!openaiKey) throw new Error("OPENAI_API_KEY is required (grader provider).");

  const builder = new AnthropicProvider({ apiKey: anthropicKey });
  const grader = new OpenAIProvider({ apiKey: openaiKey });
  assertDistinctFamilies(builder, grader, warn);
  return { builder, grader };
}
