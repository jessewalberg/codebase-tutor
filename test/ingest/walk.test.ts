import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  enumerateSourceFiles,
  DEFAULT_IGNORE_DIRS,
  isTestPath,
  type GitLsFilesFn,
} from "../../src/ingest/walk.js";

/**
 * Ignore-filtering is the boundary between "what's on disk" and "what gets
 * ingested". These tests prove both modes: a recursive walk that skips the
 * ignore set, and a git-mode path that defers to `git ls-files` (so .gitignore
 * does the excluding for free).
 */

describe("enumerateSourceFiles — recursive walk (non-git dir)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "walk-test-"));
    // Real source we DO want.
    await writeFile(join(dir, "index.ts"), "export const a = 1;\n");
    await mkdir(join(dir, "src"), { recursive: true });
    await writeFile(join(dir, "src", "app.py"), "def f():\n    pass\n");
    // A doc we DO want (domain inference).
    await writeFile(join(dir, "README.md"), "# Title\n");
    await writeFile(join(dir, "package.json"), '{"name":"x"}\n');
    // Junk we must EXCLUDE.
    await mkdir(join(dir, "node_modules", "left-pad"), { recursive: true });
    await writeFile(join(dir, "node_modules", "left-pad", "index.js"), "module.exports=1;\n");
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(join(dir, "dist", "bundle.js"), "console.log(1)\n");
    await mkdir(join(dir, "__pycache__"), { recursive: true });
    await writeFile(join(dir, "__pycache__", "f.cpython-312.pyc"), "\x00\x01\n");
    // Lockfile + minified + sourcemap → excluded by file rules.
    await writeFile(join(dir, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
    await writeFile(join(dir, "vendor.min.js"), "a=1\n");
    await writeFile(join(dir, "bundle.js.map"), "{}\n");
    // Test tree — must never enter the corpus.
    await mkdir(join(dir, "test"), { recursive: true });
    await writeFile(join(dir, "test", "app.test.ts"), "it('x', () => {});\n");
    await writeFile(join(dir, "widget.spec.js"), "describe('x', () => {});\n");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("returns only real source + allowed docs, skipping ignore-set dirs and junk files", async () => {
    // Force the walk fallback by claiming this isn't a git repo.
    const files = await enumerateSourceFiles(dir, {
      gitLsFiles: async () => null, // not a git repo
    });
    const rels = files.map((f) => f.path).sort();

    expect(rels).toContain("index.ts");
    expect(rels).toContain(join("src", "app.py"));
    expect(rels).toContain("README.md");
    expect(rels).toContain("package.json");

    // Excluded: ignore-set directories.
    expect(rels.some((p) => p.includes("node_modules"))).toBe(false);
    expect(rels.some((p) => p.startsWith("dist"))).toBe(false);
    expect(rels.some((p) => p.includes("__pycache__"))).toBe(false);
    // Excluded: lockfile, minified, sourcemap.
    expect(rels).not.toContain("pnpm-lock.yaml");
    expect(rels).not.toContain("vendor.min.js");
    expect(rels).not.toContain("bundle.js.map");
    // Excluded: tests and spec files.
    expect(rels.some((p) => p.startsWith("test"))).toBe(false);
    expect(rels).not.toContain("widget.spec.js");
  });

  it("tags each source file with the grammar language id and docs as a doc language", async () => {
    const files = await enumerateSourceFiles(dir, { gitLsFiles: async () => null });
    const ts = files.find((f) => f.path === "index.ts");
    const py = files.find((f) => f.path === join("src", "app.py"));
    const readme = files.find((f) => f.path === "README.md");
    expect(ts?.language).toBe("typescript");
    expect(py?.language).toBe("python");
    // Docs are surfaced (markdown / manifest) even though they have no grammar.
    expect(readme).toBeDefined();
    expect(readme?.language).not.toBe("typescript");
  });
});

describe("enumerateSourceFiles — git mode (git ls-files)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "walk-git-"));
    await writeFile(join(dir, "index.ts"), "export const a = 1;\n");
    await mkdir(join(dir, "node_modules"), { recursive: true });
    // This file exists ON DISK but git ls-files (respecting .gitignore) won't list it.
    await writeFile(join(dir, "node_modules", "dep.js"), "x\n");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("uses git-tracked paths and never lists gitignored node_modules", async () => {
    // Mock `git ls-files`: returns only the tracked source file (gitignore did its job).
    const gitLsFiles: GitLsFilesFn = async () => ["index.ts"];
    const files = await enumerateSourceFiles(dir, { gitLsFiles });
    const rels = files.map((f) => f.path);
    expect(rels).toEqual(["index.ts"]);
    expect(rels.some((p) => p.includes("node_modules"))).toBe(false);
  });

  it("still filters git-tracked output through the source/doc allowlist", async () => {
    // git might track a lockfile or a binary; the allowlist still excludes them.
    const gitLsFiles: GitLsFilesFn = async () => [
      "index.ts",
      "pnpm-lock.yaml",
      "logo.png",
      "README.md",
    ];
    await writeFile(join(dir, "pnpm-lock.yaml"), "x\n");
    await writeFile(join(dir, "logo.png"), "\x89PNG\n");
    await writeFile(join(dir, "README.md"), "# hi\n");
    const files = await enumerateSourceFiles(dir, { gitLsFiles });
    const rels = files.map((f) => f.path).sort();
    expect(rels).toContain("index.ts");
    expect(rels).toContain("README.md");
    expect(rels).not.toContain("pnpm-lock.yaml");
    expect(rels).not.toContain("logo.png");
  });
});

describe("enumerateSourceFiles — bounds", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "walk-bounds-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("caps the number of files ingested", async () => {
    for (let i = 0; i < 10; i++) {
      await writeFile(join(dir, `f${i}.ts`), "export const x = 1;\n");
    }
    const files = await enumerateSourceFiles(dir, {
      gitLsFiles: async () => null,
      maxFiles: 3,
    });
    expect(files.length).toBe(3);
  });

  it("caps total bytes ingested", async () => {
    await writeFile(join(dir, "big.ts"), "x".repeat(5000));
    await writeFile(join(dir, "small.ts"), "export const x = 1;\n");
    const files = await enumerateSourceFiles(dir, {
      gitLsFiles: async () => null,
      maxBytes: 100,
    });
    // The 5000-byte file blows the budget and is excluded; the small one fits.
    expect(files.some((f) => f.path === "big.ts")).toBe(false);
  });

  it("exposes a sane default ignore set including node_modules and venv", () => {
    expect(DEFAULT_IGNORE_DIRS.has("node_modules")).toBe(true);
    expect(DEFAULT_IGNORE_DIRS.has(".venv")).toBe(true);
    expect(DEFAULT_IGNORE_DIRS.has("__pycache__")).toBe(true);
    expect(DEFAULT_IGNORE_DIRS.has(".git")).toBe(true);
  });
});
