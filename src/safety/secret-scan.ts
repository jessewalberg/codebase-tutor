/**
 * Secret scanning for the egress boundary (R19).
 *
 * A {@link SecretScanner} takes a blob of content and returns it with any
 * detected secrets redacted, plus the list of findings. Two adapters shell out
 * to deterministic, offline scanners: {@link GitleaksScanner} (preferred) and
 * {@link SecretlintScanner} (fallback). If NEITHER tool is on PATH,
 * {@link resolveScanner} HARD-REFUSES (throws {@link NoScannerAvailableError})
 * — the gate must never pass unscanned content to a provider.
 *
 * The actual subprocess invocation is injected as a {@link ScannerExec} so unit
 * tests stay offline and never depend on the host having gitleaks installed.
 * We never run verification-style scanning (e.g. trufflehog --verify) here:
 * verification is itself egress and would defeat the boundary.
 */

import { execFileSync } from "node:child_process";

export type ScannerTool = "gitleaks" | "secretlint";

export interface SecretFinding {
  /** The matched secret substring (used for redaction). */
  match: string;
  /** Offset of the first occurrence in the scanned content. */
  start: number;
}

export interface ScanResult {
  /** Content with every finding replaced by a redaction placeholder. */
  redacted: string;
  findings: SecretFinding[];
}

export interface SecretScanner {
  readonly tool: ScannerTool;
  /** Scan arbitrary content; return it redacted. */
  scan(content: string): Promise<ScanResult>;
  /**
   * Scan bounded git-history output (e.g. `git log -p`) and return it redacted.
   * Redaction happens HERE, before the caller assembles the text into a corpus
   * chunk, so a secret in history never reaches a corpus chunk (R19).
   */
  scanHistory(history: string): Promise<ScanResult>;
}

/**
 * The injectable subprocess seam: given content, return the spans a scanner
 * flagged as secrets. The real implementations pipe content to the tool's
 * stdin and parse its report; tests inject a fake.
 */
export type ScannerExec = (content: string) => Promise<SecretFinding[]>;

const REDACTION = "‹REDACTED:secret›";

/** Replace every finding's match with a redaction placeholder. */
function redact(content: string, findings: SecretFinding[]): string {
  let out = content;
  for (const f of findings) {
    if (f.match.length === 0) continue;
    out = out.split(f.match).join(REDACTION);
  }
  return out;
}

abstract class BaseScanner implements SecretScanner {
  abstract readonly tool: ScannerTool;
  protected readonly exec: ScannerExec;

  constructor(exec: ScannerExec) {
    this.exec = exec;
  }

  async scan(content: string): Promise<ScanResult> {
    const findings = await this.exec(content);
    return { redacted: redact(content, findings), findings };
  }

  async scanHistory(history: string): Promise<ScanResult> {
    // History is scanned with the same engine; redaction is identical and
    // happens before the caller ever assembles it into a chunk.
    return this.scan(history);
  }
}

export class GitleaksScanner extends BaseScanner {
  readonly tool = "gitleaks" as const;
}

export class SecretlintScanner extends BaseScanner {
  readonly tool = "secretlint" as const;
}

/** Thrown when no supported secret scanner is available — a HARD REFUSE. */
export class NoScannerAvailableError extends Error {
  constructor() {
    super(
      "No secret scanner available (gitleaks or secretlint required). Refusing to " +
        "send unscanned content to a provider. Install gitleaks (preferred) or secretlint.",
    );
    this.name = "NoScannerAvailableError";
  }
}

/** Probe whether a CLI tool is available on PATH. Injectable for tests. */
export type ToolProbe = (tool: ScannerTool) => boolean;

/** Default availability probe: `which <tool>`, exit 0 ⇒ present. */
export const defaultProbe: ToolProbe = (tool) => {
  try {
    execFileSync("which", [tool], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

export interface ResolveScannerOptions {
  probe?: ToolProbe;
  exec?: ScannerExec;
}

/**
 * Resolve the strongest available scanner: gitleaks, else secretlint, else
 * HARD REFUSE. The `exec` is supplied (tests inject a fake); production wiring
 * passes a real subprocess runner.
 */
export function resolveScanner(options: ResolveScannerOptions = {}): SecretScanner {
  const probe = options.probe ?? defaultProbe;
  const exec = options.exec ?? notWiredExec;
  if (probe("gitleaks")) return new GitleaksScanner(exec);
  if (probe("secretlint")) return new SecretlintScanner(exec);
  throw new NoScannerAvailableError();
}

const notWiredExec: ScannerExec = async () => {
  throw new Error("resolveScanner: no ScannerExec wired; provide options.exec");
};
