/**
 * CLI-backed LLM adapters (no API keys). Route `LLMProvider` calls through the
 * user's already-authenticated `claude` and `codex` CLIs:
 *
 * - {@link ClaudeCliProvider} — the builder, family `"anthropic"`.
 * - {@link CodexCliProvider} — the grader, family `"openai"`.
 *
 * This preserves the ADR-0001 builder≠grader two-family split with zero keys:
 * `resolveProviders(env, warn, "cli")` wires these in.
 *
 * Both adapters take an injectable {@link CliRunner} (Dependency Inversion) so
 * tests pass a fake — real CLIs are NEVER spawned in tests. `CodexCliProvider`
 * additionally takes an injectable {@link FileSink} so its `--output-last-message`
 * temp-file read/cleanup is testable without touching the real filesystem.
 */

import { execFile } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import type {
  CompleteRequest,
  CompleteResult,
  LLMMessage,
  LLMProvider,
  ProviderCapabilities,
} from "./provider.js";
import { coerceStructured, type StructuredResult } from "./structured.js";

/** The same JSON-only instruction the SDK adapters append for structured output. */
const JSON_ONLY_INSTRUCTION =
  "Respond with ONLY valid JSON matching the requested schema — no prose, no markdown fences.";

/** Result of a CLI invocation. */
export interface CliRunResult {
  stdout: string;
  stderr: string;
}

/** Options handed to a {@link CliRunner}. */
export interface CliRunOptions {
  /** Text written to the child process's STDIN (robust for large prompts). */
  stdin: string;
  /**
   * Hard wall-clock timeout (ms) for the child. On expiry the child is killed
   * and the promise REJECTS with an ETIMEDOUT-tagged error. Defaults to
   * {@link DEFAULT_CLI_TIMEOUT_MS}.
   */
  timeoutMs?: number;
}

/** Default per-invocation CLI timeout (ms). A hung `claude`/`codex` must not wedge. */
export const DEFAULT_CLI_TIMEOUT_MS = 120_000;

/** Resolve CLI timeout from `TUTOR_CLI_TIMEOUT_MS` or the default. */
export function resolveCliTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.TUTOR_CLI_TIMEOUT_MS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_CLI_TIMEOUT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_CLI_TIMEOUT_MS;
}

/**
 * Injectable seam for spawning a CLI. Production uses {@link defaultCliRunner}
 * (node:child_process); tests inject a fake that records args/stdin and returns
 * canned output — so the suite never spawns a real process.
 */
export type CliRunner = (
  cmd: string,
  args: string[],
  opts: CliRunOptions,
) => Promise<CliRunResult>;

/**
 * Default runner: spawns `cmd` via `execFile`, writing `stdin` to the child.
 *
 * Robustness (U-review):
 *   - An injectable wall-clock `timeoutMs` (default {@link DEFAULT_CLI_TIMEOUT_MS})
 *     kills a hung child and REJECTS with a clear ETIMEDOUT error.
 *   - A `'error'` handler on the child's stdin REJECTS the promise on a closed
 *     pipe / EPIPE (a large or early-closed prompt) instead of letting an
 *     unhandled stream error crash the process.
 */
export const defaultCliRunner: CliRunner = (cmd, args, opts) =>
  new Promise<CliRunResult>((resolve, reject) => {
    const timeout = opts.timeoutMs ?? resolveCliTimeoutMs();
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
    };

    const child = execFile(
      cmd,
      args,
      { maxBuffer: 64 * 1024 * 1024, timeout },
      (error, stdout, stderr) => {
        if (error) {
          // execFile tags a timeout kill with `killed` + a SIGTERM signal; make
          // the rejection reason explicit so callers can distinguish it.
          const killed = (error as { killed?: boolean }).killed === true;
          if (killed) {
            const timeoutErr = new Error(
              `${cmd} timed out after ${timeout}ms (ETIMEDOUT)`,
            ) as Error & { code: string };
            timeoutErr.code = "ETIMEDOUT";
            settle(() => reject(timeoutErr));
            return;
          }
          settle(() => reject(error));
          return;
        }
        settle(() => resolve({ stdout, stderr }));
      },
    );

    if (child.stdin) {
      // A broken pipe (EPIPE) happens when the child exits before draining the
      // prompt. It must be HANDLED (an unhandled 'error' event crashes the
      // process), but it is benign: the `execFile` callback is the authority on
      // success/failure, so a fast command that ignored stdin but exited 0 must
      // still resolve. Only surface genuinely unexpected stdin errors.
      child.stdin.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EPIPE" || err.code === "ERR_STREAM_DESTROYED") return;
        settle(() => reject(err));
      });
      child.stdin.end(opts.stdin);
    }
  });

/**
 * Flatten a {@link CompleteRequest} into a single prompt string: system text
 * first, then the conversational turns in order. CLI agents take one prompt, so
 * this is the analogue of the SDK adapters' system/messages split.
 */
function flattenPrompt(messages: LLMMessage[]): string {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const turns = messages
    .filter((m) => m.role !== "system")
    .map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${m.content}`)
    .join("\n\n");
  return system ? `${system}\n\n${turns}` : turns;
}

/** Append the JSON-only instruction as a trailing user turn (matches SDK adapters). */
function withJsonInstruction(req: CompleteRequest): CompleteRequest {
  return {
    ...req,
    messages: [...req.messages, { role: "user", content: JSON_ONLY_INSTRUCTION }],
  };
}

export interface ClaudeCliProviderOptions {
  runner?: CliRunner;
  model?: string;
}

/** Shape of the JSON object `claude -p --output-format json` prints. */
interface ClaudeJsonOutput {
  result?: unknown;
  /** True when the turn failed; `result` then holds error text, not a completion. */
  is_error?: unknown;
  /** A non-"success" subtype (e.g. "error_max_turns") also marks a failed turn. */
  subtype?: unknown;
}

/** Thrown when the `claude` CLI reports a failed turn (`is_error`/`subtype`). */
export class ClaudeCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudeCliError";
  }
}

/**
 * Builder adapter backed by the `claude` CLI (family `"anthropic"`).
 *
 * Invokes `claude -p --output-format json --no-session-persistence` (plus
 * `--model <m>` when configured), writing the flattened prompt to STDIN. Stdout
 * is a JSON object whose `result` field holds the assistant text; falls back to
 * raw stdout when `result` is absent.
 */
export class ClaudeCliProvider implements LLMProvider {
  readonly family = "anthropic";
  readonly capabilities: ProviderCapabilities = {
    cacheableBlocks: false,
    structuredOutput: true,
  };
  private readonly runner: CliRunner;
  private readonly model?: string;

  constructor(opts: ClaudeCliProviderOptions = {}) {
    this.runner = opts.runner ?? defaultCliRunner;
    if (opts.model !== undefined) this.model = opts.model;
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const args = ["-p", "--output-format", "json", "--no-session-persistence"];
    if (this.model !== undefined) args.push("--model", this.model);

    const { stdout } = await this.runner("claude", args, {
      stdin: flattenPrompt(req.messages),
    });

    return { text: extractClaudeText(stdout) };
  }

  async *stream(req: CompleteRequest): AsyncIterable<string> {
    const { text } = await this.complete(req);
    yield text;
  }

  async completeStructured<T>(
    schema: ZodType<T>,
    req: CompleteRequest,
  ): Promise<StructuredResult<T>> {
    const { text } = await this.complete(withJsonInstruction(req));
    return coerceStructured(schema, text);
  }
}

/**
 * Parse claude's JSON stdout into the assistant text.
 *
 * If the envelope marks a FAILED turn (`is_error: true`, or a non-"success"
 * `subtype`), THROW {@link ClaudeCliError} instead of returning `.result` —
 * `.result` on a failed turn is error text, and returning it as a completion
 * would silently feed an error string downstream (e.g. as a corpus chunk or a
 * grade). Otherwise return `.result` (string), else raw stdout.
 */
function extractClaudeText(stdout: string): string {
  let parsed: ClaudeJsonOutput | undefined;
  try {
    parsed = JSON.parse(stdout) as ClaudeJsonOutput;
  } catch {
    // Not JSON — fall through to raw stdout (the documented bare-text fallback).
    return stdout;
  }

  const failed =
    parsed.is_error === true ||
    (typeof parsed.subtype === "string" && parsed.subtype !== "success");
  if (failed) {
    const detail =
      typeof parsed.result === "string"
        ? parsed.result
        : typeof parsed.subtype === "string"
          ? parsed.subtype
          : "unknown error";
    throw new ClaudeCliError(`claude CLI reported a failed turn: ${detail}`);
  }

  if (typeof parsed.result === "string") return parsed.result;
  if (parsed.result !== undefined && parsed.result !== null) {
    return typeof parsed.result === "object"
      ? JSON.stringify(parsed.result)
      : String(parsed.result);
  }
  return stdout;
}

/**
 * Injectable filesystem seam for {@link CodexCliProvider}. `tempPath` produces
 * the `--output-last-message` target; `read` reads codex's final message back;
 * `remove` deletes the temp file. Tests inject an in-memory implementation so
 * no real file is created.
 */
export interface FileSink {
  tempPath(): string;
  read(path: string): string;
  remove(path: string): void;
}

/** Default sink: a temp file under the OS tmpdir, read with UTF-8, deleted after. */
export const defaultFileSink: FileSink = {
  tempPath: () => join(tmpdir(), `codex-last-${randomUUID()}.txt`),
  read: (path) => readFileSync(path, "utf8"),
  remove: (path) => {
    rmSync(path, { force: true });
  },
};

export interface CodexCliProviderOptions {
  runner?: CliRunner;
  model?: string;
  fileSink?: FileSink;
}

/**
 * Grader adapter backed by the `codex` CLI (family `"openai"`) — a different
 * family from the builder, by design (ADR-0001).
 *
 * Invokes `codex exec --sandbox read-only --skip-git-repo-check --color never
 * --output-last-message <tmpfile> -` (plus `-m <model>` when configured),
 * writing the flattened prompt to STDIN (the trailing `-`). After the process
 * exits it reads `<tmpfile>` — codex's clean final assistant message, no log
 * parsing — then deletes it.
 */
export class CodexCliProvider implements LLMProvider {
  readonly family = "openai";
  readonly capabilities: ProviderCapabilities = {
    cacheableBlocks: false,
    structuredOutput: true,
  };
  private readonly runner: CliRunner;
  private readonly fileSink: FileSink;
  private readonly model?: string;

  constructor(opts: CodexCliProviderOptions = {}) {
    this.runner = opts.runner ?? defaultCliRunner;
    this.fileSink = opts.fileSink ?? defaultFileSink;
    if (opts.model !== undefined) this.model = opts.model;
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const outPath = this.fileSink.tempPath();
    const args = [
      "exec",
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
      "--color",
      "never",
      "--output-last-message",
      outPath,
    ];
    if (this.model !== undefined) args.push("-m", this.model);
    // Trailing "-" makes codex read the prompt from STDIN.
    args.push("-");

    try {
      await this.runner("codex", args, { stdin: flattenPrompt(req.messages) });
      return { text: this.fileSink.read(outPath) };
    } finally {
      this.fileSink.remove(outPath);
    }
  }

  async *stream(req: CompleteRequest): AsyncIterable<string> {
    const { text } = await this.complete(req);
    yield text;
  }

  async completeStructured<T>(
    schema: ZodType<T>,
    req: CompleteRequest,
  ): Promise<StructuredResult<T>> {
    const { text } = await this.complete(withJsonInstruction(req));
    return coerceStructured(schema, text);
  }
}
