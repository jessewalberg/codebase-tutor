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

/** Default runner: spawns `cmd` via `execFile`, writing `stdin` to the child. */
export const defaultCliRunner: CliRunner = (cmd, args, opts) =>
  new Promise<CliRunResult>((resolve, reject) => {
    const child = execFile(
      cmd,
      args,
      { maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
    if (child.stdin) {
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

/** Parse claude's JSON stdout; return `.result` (string), else raw stdout. */
function extractClaudeText(stdout: string): string {
  try {
    const parsed = JSON.parse(stdout) as ClaudeJsonOutput;
    if (typeof parsed.result === "string") return parsed.result;
    if (parsed.result !== undefined && parsed.result !== null) {
      return typeof parsed.result === "object"
        ? JSON.stringify(parsed.result)
        : String(parsed.result);
    }
  } catch {
    // Not JSON — fall through to raw stdout.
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
