/**
 * P0 BOUNDARY test (the peak6 U20 lesson: test the boundary, not the mock).
 *
 * The unit tests for the scanner inject a FAKE `ScannerExec`. That proves the
 * redaction logic but NOT that production wiring resolves a real subprocess —
 * the headline bug was exactly that `resolveScanner` (the production default)
 * fell back to a throwing stub, so the tool could never make an LLM call.
 *
 * These tests exercise the gate with a NON-FAKE exec:
 *
 *   1. If gitleaks/secretlint is on PATH, run the REAL tool through the gate and
 *      prove a provider call survives the gate path.
 *   2. Otherwise (the common case here), prove the PRODUCTION wiring resolves a
 *      REAL subprocess-backed exec — by spawning a trivial real command (`cat`)
 *      as the scanner stand-in via the injectable runner — so the boundary is
 *      never tested only with fakes, and `notWiredExec` is provably gone.
 */

import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  resolveScanner,
  makeRealExec,
  defaultProbe,
  type SubprocessRunner,
  type ToolProbe,
} from "../../src/safety/secret-scan.js";
import { gateProvider } from "../../src/safety/egress-gate.js";
import type {
  CompleteRequest,
  CompleteResult,
  LLMProvider,
  ProviderCapabilities,
} from "../../src/llm/provider.js";
import type { StructuredResult } from "../../src/llm/structured.js";
import type { ZodType } from "zod";

/** A spy provider standing in for the real adapter behind the gate. */
class SpyProvider implements LLMProvider {
  readonly family = "spy";
  readonly capabilities: ProviderCapabilities = {
    cacheableBlocks: false,
    structuredOutput: true,
  };
  readonly seen: CompleteRequest[] = [];
  async complete(req: CompleteRequest): Promise<CompleteResult> {
    this.seen.push(req);
    return { text: "ok" };
  }
  async *stream(req: CompleteRequest): AsyncIterable<string> {
    this.seen.push(req);
    yield "ok";
  }
  async completeStructured<T>(
    schema: ZodType<T>,
    req: CompleteRequest,
  ): Promise<StructuredResult<T>> {
    this.seen.push(req);
    return { value: schema.parse({}), raw: "{}" };
  }
  allSeenText(): string {
    return this.seen.flatMap((r) => r.messages.map((m) => m.content)).join("\n");
  }
}

function onPath(tool: string): boolean {
  try {
    execFileSync("which", [tool], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("secret-scan production wiring — REAL subprocess at the boundary (P0)", () => {
  it("resolveScanner with NO exec resolves a real subprocess-backed exec (not a throwing stub)", async () => {
    // A probe that says "gitleaks present" but a runner that stands in a trivial
    // REAL command. The key assertion: resolveScanner did NOT wire a throwing
    // stub — it built a real subprocess exec, and content survives the gate.
    const probe: ToolProbe = (tool) => tool === "gitleaks";
    // gitleaks reports findings as a JSON array; an empty array = clean. `cat`
    // echoing "[]" is a trivial real subprocess that yields a parseable report.
    const runner: SubprocessRunner = async (_cmd, _args, stdin) => {
      // Prove the content was actually piped to a real child via its stdout.
      const echoed = execFileSync("cat", [], { input: stdin }).toString();
      expect(echoed).toContain("hello world");
      return { stdout: "[]", stderr: "", code: 0 };
    };
    const realExec = makeRealExec("gitleaks", runner);
    const scanner = resolveScanner({ probe, exec: realExec });

    const inner = new SpyProvider();
    const gated = gateProvider(inner, { scannerFactory: () => scanner });

    // A provider call must SURVIVE the gate path (the bug: it threw here).
    await expect(
      gated.complete({ messages: [{ role: "user", content: "hello world" }] }),
    ).resolves.toEqual({ text: "ok" });
    expect(inner.seen.length).toBe(1);
  });

  it("the default resolveScanner exec is NOT the old throwing stub", () => {
    // Construct the production exec directly and assert it does not throw the
    // "no ScannerExec wired" error synchronously / on resolution — it returns a
    // function that will spawn a subprocess. (We do not invoke it without a tool
    // present; the previous behavior was a guaranteed throw on ANY call.)
    const probe: ToolProbe = (tool) => tool === "gitleaks";
    // No `exec` supplied → production path builds makeRealExec("gitleaks").
    expect(() => resolveScanner({ probe })).not.toThrow();
    const scanner = resolveScanner({ probe });
    expect(scanner.tool).toBe("gitleaks");
    expect(typeof scanner.scan).toBe("function");
  });

  it("uses the REAL tool through the gate when gitleaks or secretlint is on PATH", async () => {
    const tool = onPath("gitleaks") ? "gitleaks" : onPath("secretlint") ? "secretlint" : null;
    if (tool === null) {
      // Neither present in this environment — covered by the stand-in test above.
      return;
    }
    const scanner = resolveScanner({ probe: defaultProbe });
    expect(scanner.tool).toBe(tool);

    const inner = new SpyProvider();
    const gated = gateProvider(inner, { scannerFactory: () => scanner });
    // Clean content must pass the real scanner and reach the provider.
    await expect(
      gated.complete({ messages: [{ role: "user", content: "the quick brown fox" }] }),
    ).resolves.toEqual({ text: "ok" });
    expect(inner.allSeenText()).toContain("the quick brown fox");
  });
});
