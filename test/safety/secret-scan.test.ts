import { describe, it, expect, vi } from "vitest";
import {
  GitleaksScanner,
  SecretlintScanner,
  NoScannerAvailableError,
  resolveScanner,
  type ScannerExec,
  type ToolProbe,
} from "../../src/safety/secret-scan.js";

const ENV_SECRET = "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY";

/** A ScannerExec fake that reports the given spans as findings. */
function fakeExec(findings: { match: string }[]): ScannerExec {
  return vi.fn(async (content: string) => {
    return findings
      .filter((f) => content.includes(f.match))
      .map((f) => ({ match: f.match, start: content.indexOf(f.match) }));
  });
}

describe("GitleaksScanner", () => {
  it("redacts a detected secret in scanned content", async () => {
    const scanner = new GitleaksScanner(fakeExec([{ match: ENV_SECRET.split("=")[1]! }]));
    const result = await scanner.scan(`config\n${ENV_SECRET}\nmore`);
    expect(result.findings.length).toBe(1);
    expect(result.redacted).not.toContain("wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY");
    expect(result.redacted).toContain("REDACTED");
    // surrounding non-secret context survives
    expect(result.redacted).toContain("config");
    expect(result.redacted).toContain("more");
  });

  it("reports clean content unchanged with no findings", async () => {
    const scanner = new GitleaksScanner(fakeExec([]));
    const result = await scanner.scan("nothing secret here");
    expect(result.findings).toEqual([]);
    expect(result.redacted).toBe("nothing secret here");
  });
});

describe("SecretlintScanner", () => {
  it("works as a drop-in fallback that also redacts", async () => {
    const scanner = new SecretlintScanner(fakeExec([{ match: "hunter2password" }]));
    const result = await scanner.scan("pw=hunter2password");
    expect(result.redacted).not.toContain("hunter2password");
    expect(result.findings.length).toBe(1);
  });
});

describe("resolveScanner", () => {
  it("prefers gitleaks when available", async () => {
    const probe: ToolProbe = (tool) => tool === "gitleaks";
    const scanner = resolveScanner({ probe, exec: fakeExec([]) });
    expect(scanner.tool).toBe("gitleaks");
  });

  it("falls back to secretlint when gitleaks is absent", async () => {
    const probe: ToolProbe = (tool) => tool === "secretlint";
    const scanner = resolveScanner({ probe, exec: fakeExec([]) });
    expect(scanner.tool).toBe("secretlint");
  });

  it("HARD REFUSES (throws) when neither scanner is available", () => {
    const probe: ToolProbe = () => false;
    expect(() => resolveScanner({ probe, exec: fakeExec([]) })).toThrow(NoScannerAvailableError);
  });
});

describe("git-history redaction (redact before assembly)", () => {
  it("returns a credential in git-log output already redacted", async () => {
    const scanner = new GitleaksScanner(fakeExec([{ match: "ghp_FAKETOKEN0123456789abcdef" }]));
    const history = [
      "commit abc123",
      "    feat: add deploy token ghp_FAKETOKEN0123456789abcdef",
      "commit def456",
      "    chore: cleanup",
    ].join("\n");
    const result = await scanner.scanHistory(history);
    expect(result.redacted).not.toContain("ghp_FAKETOKEN0123456789abcdef");
    expect(result.redacted).toContain("commit abc123");
    expect(result.findings.length).toBe(1);
  });
});
