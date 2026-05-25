/**
 * Source enumeration with ignore-filtering — the gate between "everything on
 * disk" and "what onboarding actually ingests".
 *
 * For a git working tree we PREFER `git ls-files`: it already honors
 * `.gitignore`, so `node_modules`, `dist`, `build`, `vendor`, `.venv`, etc. fall
 * away for free with no hardcoded list. For a non-git directory we fall back to a
 * recursive walk that skips a curated {@link DEFAULT_IGNORE_DIRS} set (the
 * cross-language equivalents of `node_modules`).
 *
 * In BOTH modes the candidate paths are then run through the same allowlist:
 * only files whose extension maps to a known grammar
 * ({@link EXTENSION_TO_LANGUAGE}) plus a small set of domain-inference docs
 * (README / markdown / manifest) are kept; lockfiles, minified bundles,
 * sourcemaps, and binaries are dropped. Total files and bytes are bounded so a
 * pathological repo can't wedge ingestion.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative, basename, sep } from "node:path";
import { EXTENSION_TO_LANGUAGE } from "./parser.js";

const execFileAsync = promisify(execFile);

/** One enumerated source file: repo-relative path, language id, and contents. */
export interface SourceFile {
  /** Repo-relative path (the stable topic/citation key). */
  path: string;
  /** Grammar language id, or a doc language ("markdown" / "json") for docs. */
  language: string;
  source: string;
}

/**
 * Directories skipped by the recursive (non-git) walk: `node_modules` and its
 * cross-language equivalents — dependency trees, build outputs, virtualenvs,
 * caches, and IDE/VCS metadata. The git path doesn't need these (gitignore
 * covers them) but a fresh checkout's untracked `node_modules` is still skipped
 * defensively when we fall through to the walk.
 */
export const DEFAULT_IGNORE_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  ".venv",
  "venv",
  "env",
  "__pycache__",
  "site-packages",
  ".tox",
  ".mypy_cache",
  ".next",
  ".nuxt",
  ".svelte-kit",
  "bin",
  "obj",
  "Pods",
  ".gradle",
  "coverage",
  ".cache",
  ".idea",
  ".vscode",
]);

/** Default cap on the number of files ingested (keeps the corpus bounded). */
export const DEFAULT_MAX_FILES = 5_000;

/** Default cap on total bytes read across all ingested files (~32 MiB). */
export const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;

/** Per-file size ceiling — a single huge file (generated/minified) is skipped (~1 MiB). */
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;

/**
 * Run `git ls-files` in `root`, returning the tracked repo-relative paths, or
 * `null` when `root` is not a git working tree (so the caller falls back to the
 * recursive walk). Injectable so tests stay off the real git binary.
 */
export type GitLsFilesFn = (root: string) => Promise<string[] | null>;

const defaultGitLsFiles: GitLsFilesFn = async (root) => {
  try {
    // `--cached --others --exclude-standard`: tracked files PLUS untracked files
    // that AREN'T gitignored. This captures freshly-written-but-uncommitted
    // source while still excluding node_modules/dist/etc via the standard
    // ignore rules. `-z` is NUL-delimited so paths with spaces survive.
    const { stdout } = await execFileAsync(
      "git",
      ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    return stdout.split("\0").filter((p) => p.length > 0);
  } catch {
    // Not a git repo (or git missing) — signal fallback.
    return null;
  }
};

export interface EnumerateOptions {
  /** Git enumeration seam (defaults to the real `git ls-files`). */
  gitLsFiles?: GitLsFilesFn;
  /** Max number of files to ingest (default {@link DEFAULT_MAX_FILES}). */
  maxFiles?: number;
  /** Max total bytes to read (default {@link DEFAULT_MAX_BYTES}). */
  maxBytes?: number;
  /** Per-file byte ceiling (default {@link DEFAULT_MAX_FILE_BYTES}). */
  maxFileBytes?: number;
}

/** Doc files worth ingesting for DOMAIN inference even though they have no grammar. */
function docLanguageFor(rel: string): string | undefined {
  const base = basename(rel).toLowerCase();
  const ext = extname(rel).toLowerCase();
  if (ext === ".md" || ext === ".mdx") return "markdown";
  if (base.startsWith("readme")) return "markdown";
  // Manifests carry dependency/domain signal.
  if (base === "package.json") return "json";
  if (base === "cargo.toml" || base === "pyproject.toml" || base === "go.mod") return "manifest";
  return undefined;
}

/**
 * Test-only paths and filenames — never ingested into the learning corpus.
 * Matches common conventions across JS/TS, Python, Go, Rust, Ruby, Java, etc.
 */
export function isTestPath(rel: string): boolean {
  const segments = rel.split(sep).map((s) => s.toLowerCase());
  const testDirs = new Set([
    "test",
    "tests",
    "__tests__",
    "testing",
    "test-fixtures",
    "testdata",
    "__mocks__",
    "snapshots",
  ]);
  for (const segment of segments) {
    if (testDirs.has(segment)) return true;
  }

  const base = basename(rel).toLowerCase();
  if (
    /\.(test|spec)\.[^.]+$/.test(base) ||
    base.endsWith("_test.go") ||
    base.startsWith("test_") ||
    base.endsWith("_test.py") ||
    base.endsWith("_test.rb") ||
    base.endsWith("test.java") ||
    base.endsWith("tests.java") ||
    base.endsWith("_test.rs") ||
    base.endsWith("_spec.ex") ||
    base.endsWith("_spec.exs")
  ) {
    return true;
  }
  return false;
}

/** Reject lockfiles, minified bundles, sourcemaps, and tests regardless of extension. */
function isExcludedFile(rel: string): boolean {
  if (isTestPath(rel)) return true;
  const base = basename(rel).toLowerCase();
  if (base.endsWith(".map")) return true; // sourcemaps
  if (/\.min\.[^.]+$/.test(base)) return true; // *.min.js / *.min.css
  const LOCKFILES = new Set([
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "npm-shrinkwrap.json",
    "cargo.lock",
    "poetry.lock",
    "composer.lock",
    "gemfile.lock",
    "go.sum",
  ]);
  return LOCKFILES.has(base);
}

/**
 * Classify a repo-relative path: the grammar language for a known source
 * extension, a doc language for an ingestable doc, or `undefined` to drop it.
 */
function classify(rel: string): string | undefined {
  if (isExcludedFile(rel)) return undefined;
  const language = EXTENSION_TO_LANGUAGE[extname(rel).toLowerCase()];
  if (language !== undefined) return language;
  return docLanguageFor(rel);
}

/** True when any path segment is in the ignore set (used by the recursive walk). */
function inIgnoredDir(rel: string): boolean {
  for (const segment of rel.split(sep)) {
    if (DEFAULT_IGNORE_DIRS.has(segment)) return true;
  }
  return false;
}

/**
 * Read the classified candidates into {@link SourceFile}s, honoring the file
 * count / total-byte / per-file-byte caps. Unreadable files (permission denied,
 * vanished mid-walk, a dangling symlink) are skipped with a warning rather than
 * aborting the whole enumeration.
 */
async function readCandidates(
  root: string,
  relPaths: string[],
  opts: Required<Pick<EnumerateOptions, "maxFiles" | "maxBytes" | "maxFileBytes">>,
): Promise<SourceFile[]> {
  const out: SourceFile[] = [];
  let totalBytes = 0;
  // Deterministic order so caps cut the same files run-to-run.
  const sorted = [...relPaths].sort();

  for (const rel of sorted) {
    if (out.length >= opts.maxFiles) break;
    const language = classify(rel);
    if (language === undefined) continue;

    const full = join(root, rel);
    let size: number;
    try {
      const info = await stat(full);
      if (!info.isFile()) continue;
      size = info.size;
    } catch {
      continue; // vanished / not a regular file
    }
    if (size > opts.maxFileBytes) continue; // skip a single oversized file
    if (totalBytes + size > opts.maxBytes) continue; // would blow the total budget

    let source: string;
    try {
      source = await readFile(full, "utf8");
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      console.warn(`ingest: skipping unreadable file ${full}: ${reason}`);
      continue;
    }
    totalBytes += size;
    out.push({ path: rel, language, source });
  }
  return out;
}

/** Recursively collect repo-relative paths under `root`, skipping the ignore set. */
async function walkPaths(root: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return; // unreadable directory — skip rather than abort
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (DEFAULT_IGNORE_DIRS.has(entry.name)) continue;
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue; // skip symlinks/sockets/etc.
      found.push(relative(root, full));
    }
  }
  await walk(root);
  return found;
}

/**
 * Enumerate the ingestable source (and domain-inference docs) under `root`.
 * Prefers `git ls-files` (gitignore-aware); falls back to a recursive walk that
 * skips {@link DEFAULT_IGNORE_DIRS}. The result is filtered through the
 * source/doc allowlist and bounded by the file/byte caps.
 */
export async function enumerateSourceFiles(
  root: string,
  options: EnumerateOptions = {},
): Promise<SourceFile[]> {
  const gitLsFiles = options.gitLsFiles ?? defaultGitLsFiles;
  const caps = {
    maxFiles: options.maxFiles ?? DEFAULT_MAX_FILES,
    maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
    maxFileBytes: options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
  };

  const tracked = await gitLsFiles(root);
  if (tracked !== null) {
    // git mode: gitignore already excluded node_modules/dist/etc. We still run
    // the allowlist (git may track lockfiles/binaries) and bounds.
    return readCandidates(root, tracked, caps);
  }

  // Non-git fallback: recursive walk skipping the ignore set.
  const all = await walkPaths(root);
  const kept = all.filter((rel) => !inIgnoredDir(rel));
  return readCandidates(root, kept, caps);
}
