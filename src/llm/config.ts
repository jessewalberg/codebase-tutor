import type { LLMProvider } from "./provider.js";
import { AnthropicProvider } from "./anthropic.js";
import { OpenAIProvider } from "./openai.js";
import { ClaudeCliProvider, CodexCliProvider } from "./cli-provider.js";

export interface ProviderPair {
  /** Corpus + rubric generation. */
  builder: LLMProvider;
  /** Per-element grading — deliberately a different family from the builder. */
  grader: LLMProvider;
}

/**
 * How the provider pair is backed:
 * - `"cli"` — route through the user's authenticated `claude`/`codex` CLIs
 *   (no API keys). This is the default.
 * - `"api"` — the vendor SDK adapters, requiring `ANTHROPIC_API_KEY` +
 *   `OPENAI_API_KEY`.
 */
export type ProviderMode = "api" | "cli";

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

/**
 * Resolve the builder/grader pair.
 *
 * `mode` selects the backing (see {@link ProviderMode}); when omitted it falls
 * back to `env.TUTOR_PROVIDER`, then defaults to `"cli"` (no keys required).
 * The ADR-0001 two-family split holds in both modes — `claude` is the builder
 * (anthropic) and `codex` the grader (openai) — and `assertDistinctFamilies`
 * runs regardless.
 */
export function resolveProviders(
  env: NodeJS.ProcessEnv = process.env,
  warn: (msg: string) => void = console.warn,
  mode?: ProviderMode,
): ProviderPair {
  const resolvedMode: ProviderMode =
    mode ?? (env.TUTOR_PROVIDER === "api" ? "api" : "cli");

  if (resolvedMode === "cli") {
    const builder = new ClaudeCliProvider();
    const grader = new CodexCliProvider();
    assertDistinctFamilies(builder, grader, warn);
    return { builder, grader };
  }

  const anthropicKey = env.ANTHROPIC_API_KEY;
  const openaiKey = env.OPENAI_API_KEY;
  if (!anthropicKey) throw new Error("ANTHROPIC_API_KEY is required (builder provider).");
  if (!openaiKey) throw new Error("OPENAI_API_KEY is required (grader provider).");

  const builder = new AnthropicProvider({ apiKey: anthropicKey });
  const grader = new OpenAIProvider({ apiKey: openaiKey });
  assertDistinctFamilies(builder, grader, warn);
  return { builder, grader };
}
