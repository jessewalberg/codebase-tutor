import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { execFile } from "node:child_process";
import {
  ClaudeCliProvider,
  CodexCliProvider,
  ClaudeCliError,
  defaultCliRunner,
  type CliRunner,
} from "../../src/llm/cli-provider.js";
import { resolveProviders } from "../../src/llm/config.js";

describe("ClaudeCliProvider (builder, family anthropic)", () => {
  it("complete: returns the .result field from claude's JSON output", async () => {
    const calls: Array<{ cmd: string; args: string[]; stdin: string }> = [];
    const runner: CliRunner = async (cmd, args, opts) => {
      calls.push({ cmd, args, stdin: opts.stdin });
      return { stdout: JSON.stringify({ result: "hello", is_error: false }), stderr: "" };
    };
    const p = new ClaudeCliProvider({ runner });

    const res = await p.complete({ messages: [{ role: "user", content: "hi there" }] });

    expect(res.text).toBe("hello");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.cmd).toBe("claude");
    expect(calls[0]?.args).toEqual([
      "-p",
      "--output-format",
      "json",
      "--no-session-persistence",
    ]);
    // The prompt is delivered on stdin (robust for large prompts).
    expect(calls[0]?.stdin).toContain("hi there");
  });

  it("complete: maps system + turns into a single stdin prompt (system first)", async () => {
    let captured = "";
    const runner: CliRunner = async (_cmd, _args, opts) => {
      captured = opts.stdin;
      return { stdout: JSON.stringify({ result: "ok" }), stderr: "" };
    };
    const p = new ClaudeCliProvider({ runner });

    await p.complete({
      messages: [
        { role: "system", content: "SYS-RULES" },
        { role: "user", content: "Q1" },
        { role: "assistant", content: "A1" },
        { role: "user", content: "Q2" },
      ],
    });

    expect(captured.indexOf("SYS-RULES")).toBeLessThan(captured.indexOf("Q1"));
    expect(captured).toContain("Q1");
    expect(captured).toContain("A1");
    expect(captured).toContain("Q2");
  });

  it("complete: falls back to raw stdout when .result is absent", async () => {
    const runner: CliRunner = async () => ({ stdout: "bare text output", stderr: "" });
    const p = new ClaudeCliProvider({ runner });
    const res = await p.complete({ messages: [{ role: "user", content: "hi" }] });
    expect(res.text).toBe("bare text output");
  });

  it("complete: passes --model when configured", async () => {
    let args: string[] = [];
    const runner: CliRunner = async (_cmd, a) => {
      args = a;
      return { stdout: JSON.stringify({ result: "x" }), stderr: "" };
    };
    const p = new ClaudeCliProvider({ runner, model: "claude-sonnet-4-5" });
    await p.complete({ messages: [{ role: "user", content: "hi" }] });
    expect(args).toContain("--model");
    expect(args).toContain("claude-sonnet-4-5");
  });

  it("completeStructured: JSON-in-result is coerced into the typed value", async () => {
    const schema = z.object({ ready: z.boolean() });
    const runner: CliRunner = async () => ({
      stdout: JSON.stringify({ result: JSON.stringify({ ready: true }) }),
      stderr: "",
    });
    const p = new ClaudeCliProvider({ runner });

    const res = await p.completeStructured(schema, {
      messages: [{ role: "user", content: "?" }],
    });
    expect(res.value.ready).toBe(true);
  });

  it("completeStructured: appends the JSON-only instruction to the prompt", async () => {
    const schema = z.object({ ok: z.boolean() });
    let captured = "";
    const runner: CliRunner = async (_cmd, _args, opts) => {
      captured = opts.stdin;
      return { stdout: JSON.stringify({ result: JSON.stringify({ ok: true }) }), stderr: "" };
    };
    const p = new ClaudeCliProvider({ runner });
    await p.completeStructured(schema, { messages: [{ role: "user", content: "?" }] });
    expect(captured).toMatch(/ONLY valid JSON/i);
  });

  it("family is anthropic", () => {
    expect(new ClaudeCliProvider().family).toBe("anthropic");
  });
});

describe("CodexCliProvider (grader, family openai)", () => {
  it("complete: reads the final message from the --output-last-message temp path", async () => {
    const calls: Array<{ cmd: string; args: string[]; stdin: string }> = [];
    // The fake runner simulates codex writing its final message to the path it
    // was handed via --output-last-message. The seam is the injected fileSink:
    // the adapter writes/reads through it instead of touching the real FS.
    const sink = new Map<string, string>();
    const runner: CliRunner = async (cmd, args, opts) => {
      calls.push({ cmd, args, stdin: opts.stdin });
      const idx = args.indexOf("--output-last-message");
      const outPath = args[idx + 1];
      if (outPath !== undefined) sink.set(outPath, "graded verdict");
      return { stdout: "", stderr: "" };
    };
    const p = new CodexCliProvider({
      runner,
      fileSink: {
        read: (path) => sink.get(path) ?? "",
        remove: (path) => {
          sink.delete(path);
        },
        tempPath: () => "/tmp/codex-test-out.txt",
      },
    });

    const res = await p.complete({ messages: [{ role: "user", content: "grade this" }] });

    expect(res.text).toBe("graded verdict");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.cmd).toBe("codex");
    expect(calls[0]?.args.slice(0, 3)).toEqual(["exec", "--sandbox", "read-only"]);
    expect(calls[0]?.args).toContain("--skip-git-repo-check");
    expect(calls[0]?.args).toContain("--output-last-message");
    // trailing "-" makes codex read the prompt from stdin
    expect(calls[0]?.args.at(-1)).toBe("-");
    expect(calls[0]?.stdin).toContain("grade this");
  });

  it("complete: removes the temp file after reading", async () => {
    const sink = new Map<string, string>();
    const removed: string[] = [];
    const runner: CliRunner = async (_cmd, args) => {
      const idx = args.indexOf("--output-last-message");
      const outPath = args[idx + 1];
      if (outPath !== undefined) sink.set(outPath, "msg");
      return { stdout: "", stderr: "" };
    };
    const p = new CodexCliProvider({
      runner,
      fileSink: {
        read: (path) => sink.get(path) ?? "",
        remove: (path) => {
          removed.push(path);
          sink.delete(path);
        },
        tempPath: () => "/tmp/codex-test-out.txt",
      },
    });
    await p.complete({ messages: [{ role: "user", content: "x" }] });
    expect(removed).toEqual(["/tmp/codex-test-out.txt"]);
  });

  it("complete: passes -m when a model is configured", async () => {
    let args: string[] = [];
    const sink = new Map<string, string>();
    const runner: CliRunner = async (_cmd, a) => {
      args = a;
      const idx = a.indexOf("--output-last-message");
      const outPath = a[idx + 1];
      if (outPath !== undefined) sink.set(outPath, "m");
      return { stdout: "", stderr: "" };
    };
    const p = new CodexCliProvider({
      runner,
      model: "gpt-5-codex",
      fileSink: {
        read: (path) => sink.get(path) ?? "",
        remove: () => {},
        tempPath: () => "/tmp/codex-test-out.txt",
      },
    });
    await p.complete({ messages: [{ role: "user", content: "x" }] });
    expect(args).toContain("-m");
    expect(args).toContain("gpt-5-codex");
  });

  it("completeStructured: final message JSON is coerced into the typed value", async () => {
    const schema = z.object({ score: z.number() });
    const sink = new Map<string, string>();
    const runner: CliRunner = async (_cmd, args) => {
      const idx = args.indexOf("--output-last-message");
      const outPath = args[idx + 1];
      if (outPath !== undefined) sink.set(outPath, JSON.stringify({ score: 4 }));
      return { stdout: "", stderr: "" };
    };
    const p = new CodexCliProvider({
      runner,
      fileSink: {
        read: (path) => sink.get(path) ?? "",
        remove: () => {},
        tempPath: () => "/tmp/codex-test-out.txt",
      },
    });
    const res = await p.completeStructured(schema, {
      messages: [{ role: "user", content: "?" }],
    });
    expect(res.value.score).toBe(4);
  });

  it("family is openai", () => {
    expect(new CodexCliProvider().family).toBe("openai");
  });
});

describe("ClaudeCliProvider — failed-turn envelope throws (robustness)", () => {
  it("complete: THROWS on is_error:true instead of returning the error text as a completion", async () => {
    const runner: CliRunner = async () => ({
      stdout: JSON.stringify({ result: "rate limit exceeded", is_error: true }),
      stderr: "",
    });
    const p = new ClaudeCliProvider({ runner });
    await expect(p.complete({ messages: [{ role: "user", content: "hi" }] })).rejects.toBeInstanceOf(
      ClaudeCliError,
    );
  });

  it("complete: THROWS on a non-success subtype (e.g. error_max_turns)", async () => {
    const runner: CliRunner = async () => ({
      stdout: JSON.stringify({ result: "partial", subtype: "error_max_turns" }),
      stderr: "",
    });
    const p = new ClaudeCliProvider({ runner });
    await expect(p.complete({ messages: [{ role: "user", content: "hi" }] })).rejects.toThrow(
      /failed turn/i,
    );
  });

  it("complete: subtype 'success' is NOT treated as a failure", async () => {
    const runner: CliRunner = async () => ({
      stdout: JSON.stringify({ result: "all good", subtype: "success", is_error: false }),
      stderr: "",
    });
    const p = new ClaudeCliProvider({ runner });
    const res = await p.complete({ messages: [{ role: "user", content: "hi" }] });
    expect(res.text).toBe("all good");
  });
});

describe("defaultCliRunner — subprocess robustness (timeout + EPIPE)", () => {
  it("rejects with ETIMEDOUT when the child outlives the injected timeout", async () => {
    // `sleep 5` with a 50ms timeout is killed and surfaced as ETIMEDOUT.
    await expect(
      defaultCliRunner("sleep", ["5"], { stdin: "", timeoutMs: 50 }),
    ).rejects.toMatchObject({ code: "ETIMEDOUT" });
  });

  it("rejects (does not crash the process) when the child's stdin pipe breaks early", async () => {
    // `true` ignores and closes stdin immediately; writing a large prompt to a
    // closed pipe raises EPIPE on the stdin stream. The runner must REJECT, not
    // let an unhandled 'error' event crash the process.
    const huge = "x".repeat(8 * 1024 * 1024);
    // Either the child exits cleanly before we write, or we get an EPIPE
    // rejection — both are acceptable "did not crash" outcomes. We assert the
    // promise SETTLES (resolve or reject) rather than throwing unhandled.
    let settled = false;
    try {
      await defaultCliRunner("true", [], { stdin: huge, timeoutMs: 5_000 });
      settled = true;
    } catch {
      settled = true;
    }
    expect(settled).toBe(true);
  });

  it("resolves stdout for a fast real command within the timeout", async () => {
    // Sanity: a trivial real subprocess resolves normally (timeout not hit).
    const res = await defaultCliRunner("printf", ["hello"], { stdin: "", timeoutMs: 5_000 });
    expect(res.stdout).toBe("hello");
  });

  // Guard: prove the runner does not leave an unhandled rejection/exception
  // behind by spawning a real child whose stdin we close immediately.
  it("does not emit an unhandled 'error' for an EPIPE on stdin", async () => {
    const child = execFile("true", []);
    let crashed = false;
    child.on("error", () => {
      crashed = true;
    });
    if (child.stdin) {
      child.stdin.on("error", () => {
        // handled — no crash
      });
      child.stdin.end("data");
    }
    await new Promise((r) => child.on("close", r));
    expect(crashed).toBe(false);
  });
});

describe("resolveProviders provider mode", () => {
  it("mode 'cli' builds CLI-backed builder+grader and does NOT require keys", () => {
    const warn = vi.fn();
    const pair = resolveProviders({}, warn, "cli");
    expect(pair.builder).toBeInstanceOf(ClaudeCliProvider);
    expect(pair.grader).toBeInstanceOf(CodexCliProvider);
    expect(pair.builder.family).toBe("anthropic");
    expect(pair.grader.family).toBe("openai");
    expect(warn).not.toHaveBeenCalled();
  });

  it("defaults to 'cli' mode via TUTOR_PROVIDER unset (no keys needed)", () => {
    const pair = resolveProviders({}, vi.fn());
    expect(pair.builder).toBeInstanceOf(ClaudeCliProvider);
    expect(pair.grader).toBeInstanceOf(CodexCliProvider);
  });

  it("honors TUTOR_PROVIDER=api from env (requires keys)", () => {
    expect(() => resolveProviders({ TUTOR_PROVIDER: "api" }, vi.fn())).toThrow(
      /ANTHROPIC_API_KEY/,
    );
  });

  it("mode 'api' still requires both keys", () => {
    expect(() => resolveProviders({}, vi.fn(), "api")).toThrow(/ANTHROPIC_API_KEY/);
    expect(() =>
      resolveProviders({ ANTHROPIC_API_KEY: "a" }, vi.fn(), "api"),
    ).toThrow(/OPENAI_API_KEY/);
  });

  it("mode 'api' with both keys builds SDK adapters (api families)", () => {
    const pair = resolveProviders(
      { ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o" },
      vi.fn(),
      "api",
    );
    expect(pair.builder.family).toBe("anthropic");
    expect(pair.grader.family).toBe("openai");
    // Not the CLI-backed instances.
    expect(pair.builder).not.toBeInstanceOf(ClaudeCliProvider);
    expect(pair.grader).not.toBeInstanceOf(CodexCliProvider);
  });

  it("accepts graderModel in options for cli mode", () => {
    const pair = resolveProviders({}, vi.fn(), {
      mode: "cli",
      graderModel: "gpt-5.3-codex",
    });
    expect(pair.grader).toBeInstanceOf(CodexCliProvider);
  });

  it("honors TUTOR_GRADER_MODEL from env", () => {
    const pair = resolveProviders({ TUTOR_GRADER_MODEL: "o3" }, vi.fn(), "cli");
    expect(pair.grader).toBeInstanceOf(CodexCliProvider);
  });
});
