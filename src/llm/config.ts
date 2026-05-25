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

/** Optional overrides when resolving the builder/grader pair. */
export interface ProviderResolveOptions {
  mode?: ProviderMode;
  /** Grader model id (OpenAI API model or codex `-m`). */
  graderModel?: string;
  /** Builder model id (Anthropic API model or claude `--model`). */
  builderModel?: string;
}

function normalizeResolveOptions(
  options?: ProviderMode | ProviderResolveOptions,
): ProviderResolveOptions {
  if (options === undefined) return {};
  if (options === "cli" || options === "api") return { mode: options };
  return options;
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
  options?: ProviderMode | ProviderResolveOptions,
): ProviderPair {
  const opts = normalizeResolveOptions(options);
  const resolvedMode: ProviderMode =
    opts.mode ?? (env.TUTOR_PROVIDER === "api" ? "api" : "cli");
  const builderModel = opts.builderModel ?? env.TUTOR_BUILDER_MODEL;
  const graderModel = opts.graderModel ?? env.TUTOR_GRADER_MODEL;

  if (resolvedMode === "cli") {
    const builder = new ClaudeCliProvider(
      builderModel !== undefined && builderModel.length > 0 ? { model: builderModel } : {},
    );
    const grader = new CodexCliProvider(
      graderModel !== undefined && graderModel.length > 0 ? { model: graderModel } : {},
    );
    assertDistinctFamilies(builder, grader, warn);
    return { builder, grader };
  }

  const anthropicKey = env.ANTHROPIC_API_KEY;
  const openaiKey = env.OPENAI_API_KEY;
  if (!anthropicKey) throw new Error("ANTHROPIC_API_KEY is required (builder provider).");
  if (!openaiKey) throw new Error("OPENAI_API_KEY is required (grader provider).");

  const builder = new AnthropicProvider({
    apiKey: anthropicKey,
    ...(builderModel !== undefined && builderModel.length > 0 ? { model: builderModel } : {}),
  });
  const grader = new OpenAIProvider({
    apiKey: openaiKey,
    ...(graderModel !== undefined && graderModel.length > 0 ? { model: graderModel } : {}),
  });
  assertDistinctFamilies(builder, grader, warn);
  return { builder, grader };
}
