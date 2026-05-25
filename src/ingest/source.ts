import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Resolve an ingestion source: a local filesystem path is used in place; a repo
 * URL is cloned (shallow) into a temp dir first. Both paths return the same
 * shape so downstream ingestion (repo-map, chunking) is source-agnostic — the
 * URL path yields the same map shape as a local path.
 */

const execFileAsync = promisify(execFile);

export interface ResolvedSource {
  /** Absolute path to the working tree to ingest. */
  root: string;
  /** How the source was obtained. */
  origin: "local" | "clone";
  /** The original input (path or URL). */
  input: string;
  /** True when `root` is a throwaway temp dir the caller may clean up. */
  ephemeral: boolean;
}

/** Heuristic: does this look like a clonable repo URL rather than a local path? */
export function isRepoUrl(input: string): boolean {
  return (
    /^https?:\/\//i.test(input) ||
    /^git@[^:]+:/.test(input) ||
    /^ssh:\/\//i.test(input) ||
    /^git:\/\//i.test(input) ||
    input.endsWith(".git")
  );
}

/**
 * Injection seam for the clone command so tests never hit the network. Defaults
 * to a shallow `git clone --depth 1` (bounded history honors the R19 scope) but
 * a fake can be substituted to keep ingestion unit-tests offline.
 */
export type CloneFn = (url: string, dest: string) => Promise<void>;

const defaultClone: CloneFn = async (url, dest) => {
  await execFileAsync("git", ["clone", "--depth", "1", url, dest]);
};

export async function resolveSource(
  input: string,
  options: { clone?: CloneFn } = {},
): Promise<ResolvedSource> {
  if (isRepoUrl(input)) {
    const clone = options.clone ?? defaultClone;
    const dir = await mkdtemp(join(tmpdir(), "codebase-tutor-"));
    await clone(input, dir);
    return { root: dir, origin: "clone", input, ephemeral: true };
  }

  const info = await stat(input);
  if (!info.isDirectory()) {
    throw new Error(`Source path is not a directory: ${input}`);
  }
  return { root: input, origin: "local", input, ephemeral: false };
}
