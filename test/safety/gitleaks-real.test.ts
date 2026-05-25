import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { makeRealExec } from "../../src/safety/secret-scan.js";

/**
 * Real-binary boundary test (the U20 lesson). The `makeRealExec("gitleaks")`
 * invocation is exercised against the ACTUAL gitleaks binary when present —
 * NOT a stand-in — because the only bug that mattered (gitleaks refusing
 * `/dev/stdout`, fixed to `-`) lives precisely in the part a stub can't catch.
 * Skipped cleanly when gitleaks isn't installed.
 */
function gitleaksAvailable(): boolean {
  try {
    execFileSync("which", ["gitleaks"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("makeRealExec('gitleaks') — real binary", () => {
  it.runIf(gitleaksAvailable())(
    "flags and locates a secret via the real gitleaks stdin invocation",
    async () => {
      const exec = makeRealExec("gitleaks");
      const content = 'const token = "ghp_aBcD1234567890aBcD1234567890aBcD12";';
      const findings = await exec(content);

      expect(findings.length).toBeGreaterThan(0);
      const f = findings[0]!;
      // The located span must line up with the content so redact() can splice it.
      expect(content.slice(f.start, f.start + f.match.length)).toBe(f.match);
      expect(f.match).toContain("ghp_");
    },
  );

  it.runIf(gitleaksAvailable())("returns no findings for clean content", async () => {
    const exec = makeRealExec("gitleaks");
    const findings = await exec("export function add(a: number, b: number) { return a + b; }");
    expect(findings).toEqual([]);
  });
});
