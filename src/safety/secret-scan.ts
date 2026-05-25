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

import { execFile, execFileSync } from "node:child_process";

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

/**
 * Replace every finding with a redaction placeholder. Redaction is driven by the
 * located SPAN (`start` + `match.length`), not by string-replacing the literal
 * match — a real gitleaks/secretlint exec reports byte/char offsets, and the
 * located substring at `start` may differ from `match` after invisible-char
 * normalization. Spans are applied right-to-left so earlier offsets stay valid.
 * Findings whose span is out of range fall back to a literal split-replace (so a
 * fake exec that reports only `match` still redacts).
 */
function redact(content: string, findings: SecretFinding[]): string {
  if (findings.length === 0) return content;

  // Sort by start descending so splicing one span does not shift the next.
  const spans = findings
    .filter((f) => f.match.length > 0)
    .map((f) => ({ start: f.start, end: f.start + f.match.length, match: f.match }))
    .sort((a, b) => b.start - a.start);

  let out = content;
  for (const span of spans) {
    const inRange =
      span.start >= 0 && span.end <= out.length && span.start < span.end;
    if (inRange) {
      out = out.slice(0, span.start) + REDACTION + out.slice(span.end);
    } else {
      // Fallback: offsets did not line up (e.g. a fake exec with a stale start);
      // redact every literal occurrence of the matched secret instead.
      out = out.split(span.match).join(REDACTION);
    }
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
  /**
   * Override the subprocess seam. When omitted, {@link resolveScanner} builds a
   * REAL subprocess-backed exec for the resolved tool ({@link makeRealExec}) —
   * the production default. Tests inject a fake to stay offline.
   */
  exec?: ScannerExec;
}

/**
 * Resolve the strongest available scanner: gitleaks, else secretlint, else
 * HARD REFUSE. When no `exec` is supplied the resolved scanner is backed by a
 * REAL subprocess (`makeRealExec(tool)`), so production wiring that does NOT
 * pass an `exec` still makes live calls (it never falls back to a throwing
 * stub). Tests inject a fake `exec` to stay offline.
 */
export function resolveScanner(options: ResolveScannerOptions = {}): SecretScanner {
  const probe = options.probe ?? defaultProbe;
  if (probe("gitleaks")) {
    return new GitleaksScanner(options.exec ?? makeRealExec("gitleaks"));
  }
  if (probe("secretlint")) {
    return new SecretlintScanner(options.exec ?? makeRealExec("secretlint"));
  }
  throw new NoScannerAvailableError();
}

/** Spawn a tool, write `content` to its stdin, resolve its stdout. */
export type SubprocessRunner = (
  cmd: string,
  args: string[],
  stdin: string,
) => Promise<{ stdout: string; stderr: string; code: number }>;

/**
 * Default subprocess runner: spawn `cmd args`, pipe `stdin`, and resolve with
 * stdout/stderr/exit code. A NON-ZERO exit is NOT an error here — scanners
 * signal "findings present" via a non-zero code, which the parsers interpret.
 */
const defaultSubprocessRunner: SubprocessRunner = (cmd, args, stdin) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      cmd,
      args,
      { maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        // execFile reports a non-zero exit as `error`; capture the code rather
        // than rejecting, since scanners use exit codes to signal findings.
        const code =
          error && typeof (error as { code?: unknown }).code === "number"
            ? (error as { code: number }).code
            : 0;
        // A real spawn failure (ENOENT, etc.) has a string `code` — reject those.
        if (error && typeof (error as { code?: unknown }).code !== "number") {
          reject(error);
          return;
        }
        resolve({ stdout, stderr, code });
      },
    );
    if (child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE: the scanner may close stdin early; stdout parsing wins.
      });
      child.stdin.end(stdin);
    }
  });

/** Locate `needle` inside `content`, returning a `SecretFinding` or null. */
function findingFor(content: string, needle: string): SecretFinding | null {
  if (needle.length === 0) return null;
  const start = content.indexOf(needle);
  if (start < 0) return null;
  return { match: needle, start };
}

/**
 * Parse gitleaks `--report-format json` stdout into findings located in
 * `content`. gitleaks emits an array of `{ Secret, Match, ... }`; we prefer the
 * `Secret` field (the credential), falling back to `Match` (the surrounding
 * line). Offsets are derived from `content` so {@link redact} can splice them.
 */
function parseGitleaks(content: string, stdout: string): SecretFinding[] {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const findings: SecretFinding[] = [];
  for (const raw of parsed) {
    if (typeof raw !== "object" || raw === null) continue;
    const rec = raw as { Secret?: unknown; Match?: unknown };
    const needle =
      typeof rec.Secret === "string" && rec.Secret.length > 0
        ? rec.Secret
        : typeof rec.Match === "string"
          ? rec.Match
          : "";
    const f = findingFor(content, needle);
    if (f !== null) findings.push(f);
  }
  return findings;
}

/**
 * Parse secretlint `--format json` stdout into findings located in `content`.
 * secretlint emits `[{ messages: [{ range: [start, end] }] }]`; we map each
 * range back to the substring of `content` so {@link redact} can splice it.
 */
function parseSecretlint(content: string, stdout: string): SecretFinding[] {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const findings: SecretFinding[] = [];
  for (const file of parsed) {
    if (typeof file !== "object" || file === null) continue;
    const messages = (file as { messages?: unknown }).messages;
    if (!Array.isArray(messages)) continue;
    for (const m of messages) {
      if (typeof m !== "object" || m === null) continue;
      const range = (m as { range?: unknown }).range;
      if (
        Array.isArray(range) &&
        typeof range[0] === "number" &&
        typeof range[1] === "number" &&
        range[0] >= 0 &&
        range[1] <= content.length &&
        range[0] < range[1]
      ) {
        findings.push({
          match: content.slice(range[0], range[1]),
          start: range[0],
        });
      }
    }
  }
  return findings;
}

/**
 * Build a REAL, subprocess-backed {@link ScannerExec} for `tool`. The content is
 * piped to the tool's stdin and the JSON report is parsed back into located
 * findings. This is the PRODUCTION default `resolveScanner` wires when no `exec`
 * is injected — there is no throwing stub fallback (the headline-bug fix). The
 * `runner` is injectable so the wiring can be exercised against a real, trivial
 * subprocess in tests without requiring gitleaks/secretlint on PATH.
 */
export function makeRealExec(
  tool: ScannerTool,
  runner: SubprocessRunner = defaultSubprocessRunner,
): ScannerExec {
  return async (content: string): Promise<SecretFinding[]> => {
    if (tool === "gitleaks") {
      // gitleaks stdin: read from STDIN, JSON report to stdout. gitleaks treats
      // `-` (not `/dev/stdout`, which it refuses as "not writable") as stdout.
      const { stdout } = await runner(
        "gitleaks",
        ["stdin", "--report-format", "json", "--report-path", "-", "--no-banner"],
        content,
      );
      return parseGitleaks(content, stdout);
    }
    // secretlint: scan stdin as a virtual file, JSON formatter to stdout.
    const { stdout } = await runner(
      "secretlint",
      ["--format", "json", "--stdin-filename", "stdin.txt", "--stdin"],
      content,
    );
    return parseSecretlint(content, stdout);
  };
}
