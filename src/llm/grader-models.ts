import type { ProviderMode } from "./config.js";

/** One selectable grader model with a short efficacy / tradeoff note. */
export interface GraderModelOption {
  /** Model id passed to codex `-m` or the OpenAI API. */
  readonly id: string;
  /** Short human label for menus. */
  readonly label: string;
  /** One-line tradeoff (accuracy vs speed/cost). */
  readonly note: string;
  /** Shown as the default in pickers and used when nothing is configured. */
  readonly recommended?: boolean;
}

/** Codex CLI grader models (`codex exec -m …`). */
export const CLI_GRADER_MODELS = [
  {
    id: "gpt-5.3-codex",
    label: "GPT-5.3 Codex",
    note: "Best rubric fidelity and nuance; slower. May route to 5.2 on cyber safety checks.",
    recommended: true,
  },
  {
    id: "gpt-5.2-codex",
    label: "GPT-5.2 Codex",
    note: "Strong grading quality with fewer safety reroutes than 5.3; good daily driver.",
  },
  {
    id: "o3",
    label: "o3",
    note: "Deepest reasoning for partial-credit edge cases; slowest and highest latency.",
  },
  {
    id: "o4-mini",
    label: "o4-mini",
    note: "Fastest spar feedback; may miss subtle rubric gaps on hard topics.",
  },
] as const satisfies readonly GraderModelOption[];

/** OpenAI API grader models (SDK `model` field). */
export const API_GRADER_MODELS = [
  {
    id: "gpt-5",
    label: "GPT-5",
    note: "Balanced default for structured rubric grading; good accuracy/latency tradeoff.",
    recommended: true,
  },
  {
    id: "gpt-5.3-codex",
    label: "GPT-5.3 Codex",
    note: "Codex-tuned agentic model when your API account has access; best for hard rubrics.",
  },
  {
    id: "o3",
    label: "o3",
    note: "Highest reasoning quality; higher latency and token cost per grade.",
  },
  {
    id: "o4-mini",
    label: "o4-mini",
    note: "Cheapest/fastest for dev iteration; lighter on partial-credit nuance.",
  },
] as const satisfies readonly GraderModelOption[];

export type CliGraderModelId = (typeof CLI_GRADER_MODELS)[number]["id"];
export type ApiGraderModelId = (typeof API_GRADER_MODELS)[number]["id"];

const CATALOG: Record<ProviderMode, readonly GraderModelOption[]> = {
  cli: CLI_GRADER_MODELS,
  api: API_GRADER_MODELS,
};

/** Known grader model ids for the given provider backing. */
export function graderModelsForMode(mode: ProviderMode): readonly GraderModelOption[] {
  return CATALOG[mode];
}

/** The catalog entry for a known id, or `undefined`. */
export function findGraderModel(
  mode: ProviderMode,
  id: string,
): GraderModelOption | undefined {
  return graderModelsForMode(mode).find((m) => m.id === id);
}

/** Recommended default for the mode (first `recommended`, else first entry). */
export function defaultGraderModel(mode: ProviderMode): string {
  const models = graderModelsForMode(mode);
  const rec = models.find((m) => m.recommended);
  return (rec ?? models[0]!).id;
}

/** Multiline list for CLI errors and `--help` hints. */
export function formatGraderModelList(mode: ProviderMode): string {
  return graderModelsForMode(mode)
    .map((m) => `  ${m.id} — ${m.note}`)
    .join("\n");
}

export class UnknownGraderModelError extends Error {
  constructor(
    readonly mode: ProviderMode,
    readonly id: string,
  ) {
    super(
      `Unknown grader model "${id}" for --provider ${mode}. Choose one of:\n${formatGraderModelList(mode)}`,
    );
    this.name = "UnknownGraderModelError";
  }
}

/** Validate an explicit id; throws {@link UnknownGraderModelError} when invalid. */
export function assertKnownGraderModel(mode: ProviderMode, id: string): string {
  const trimmed = id.trim();
  if (trimmed.length === 0) throw new UnknownGraderModelError(mode, id);
  if (findGraderModel(mode, trimmed) === undefined) {
    throw new UnknownGraderModelError(mode, trimmed);
  }
  return trimmed;
}

export type GraderModelPicker = (
  mode: ProviderMode,
  models: readonly GraderModelOption[],
) => Promise<string>;

/** Interactive `@inquirer/prompts` select; lazily imported so tests skip it. */
export const defaultGraderModelPicker: GraderModelPicker = async (_mode, models) => {
  const { select } = await import("@inquirer/prompts");
  return select({
    message: "Grader model (grades your answers — pick accuracy vs speed):",
    choices: models.map((m) => ({
      name: m.recommended === true ? `${m.label} (recommended)` : m.label,
      value: m.id,
      description: m.note,
    })),
    default: defaultGraderModel(_mode),
  });
};

export interface ResolveGraderModelOptions {
  mode: ProviderMode;
  /** From `--grader-model`; wins over env. */
  explicit?: string;
  env?: NodeJS.ProcessEnv;
  /**
   * When no explicit/env model: show interactive picker if true.
   * Defaults to `process.stdin.isTTY`.
   */
  interactive?: boolean;
  pick?: GraderModelPicker;
}

/**
 * Resolve the grader model id: validate CLI/env overrides, else picker or default.
 * Always returns a catalog id (never defers to codex config.toml default).
 */
export async function resolveGraderModel(
  opts: ResolveGraderModelOptions,
): Promise<string> {
  const env = opts.env ?? process.env;
  const fromExplicit =
    opts.explicit !== undefined && opts.explicit.trim().length > 0
      ? assertKnownGraderModel(opts.mode, opts.explicit)
      : undefined;
  if (fromExplicit !== undefined) return fromExplicit;

  const fromEnv = env.TUTOR_GRADER_MODEL?.trim();
  if (fromEnv !== undefined && fromEnv.length > 0) {
    return assertKnownGraderModel(opts.mode, fromEnv);
  }

  const interactive = opts.interactive ?? process.stdin.isTTY;
  const models = graderModelsForMode(opts.mode);
  if (interactive) {
    const pick = opts.pick ?? defaultGraderModelPicker;
    const chosen = await pick(opts.mode, models);
    return assertKnownGraderModel(opts.mode, chosen);
  }

  return defaultGraderModel(opts.mode);
}
