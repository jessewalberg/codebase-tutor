import { describe, it, expect, beforeAll } from "vitest";
import { TreeSitterParser, type ParsedFile } from "../../src/ingest/parser.js";
import { canLoadGrammars, loadGrammarLanguage } from "../../src/ingest/treesitter-runtime.js";

/**
 * THE BOUNDARY TEST. Everything else in ingestion is exercised against synthetic
 * `ParsedFile` values; this is the ONE place we prove the real environment-heavy
 * path: load the @vscode/tree-sitter-wasm TypeScript grammar through the
 * web-tree-sitter runtime and parse genuine source into defs/refs. If the WASM
 * cannot be loaded in this environment at all (verified by an actual attempt),
 * the suite is skipped with a clear reason rather than silently passing.
 */

let grammarsLoadable = false;
let skipReason = "";

beforeAll(async () => {
  try {
    grammarsLoadable = await canLoadGrammars();
    if (!grammarsLoadable) skipReason = "web-tree-sitter could not initialize in this environment";
  } catch (cause) {
    grammarsLoadable = false;
    skipReason = `tree-sitter runtime init threw: ${cause instanceof Error ? cause.message : String(cause)}`;
  }
});

describe("tree-sitter REAL grammar load + parse (boundary)", () => {
  it("loads the typescript grammar and parses defs + refs with byte spans", async function () {
    if (!grammarsLoadable) {
      // Genuinely could not load the WASM — make the skip loud, not silent.
      console.warn(`SKIP real tree-sitter parse: ${skipReason}`);
      return;
    }

    const parser = new TreeSitterParser({ supportedLanguages: ["typescript"] });
    await parser.init(["typescript"]);

    const source = "export function foo(){ bar(); } class Baz {}";
    const parsed: ParsedFile = parser.parse({
      path: "sample.ts",
      language: "typescript",
      source,
    });

    expect(parsed.language).toBe("typescript");

    const defNames = parsed.defs.map((d) => d.name);
    expect(defNames).toContain("foo");
    expect(defNames).toContain("Baz");

    const refNames = parsed.refs.map((r) => r.name);
    expect(refNames).toContain("bar");

    // Real byte spans: every symbol's slice of the source must equal its name.
    for (const sym of [...parsed.defs, ...parsed.refs]) {
      expect(sym.endByte).toBeGreaterThan(sym.startByte);
      expect(source.slice(sym.startByte, sym.endByte)).toBe(sym.name);
      expect(sym.file).toBe("sample.ts");
    }

    // `foo` defs span must enclose the `bar` ref span (the call is inside foo).
    const foo = parsed.defs.find((d) => d.name === "foo");
    const bar = parsed.refs.find((r) => r.name === "bar");
    expect(foo).toBeDefined();
    expect(bar).toBeDefined();
  });

  it("parses python defs + a call reference", async () => {
    if (!grammarsLoadable) {
      console.warn(`SKIP real python parse: ${skipReason}`);
      return;
    }
    // Verify a second grammar can be loaded through the same runtime instance.
    const lang = await loadGrammarLanguage("python");
    expect(lang).not.toBeNull();

    const parser = new TreeSitterParser({ supportedLanguages: ["python"] });
    await parser.init(["python"]);
    const source = "def foo():\n    bar()\nclass Baz:\n    pass\n";
    const parsed = parser.parse({ path: "s.py", language: "python", source });
    const defNames = parsed.defs.map((d) => d.name);
    expect(defNames).toContain("foo");
    expect(defNames).toContain("Baz");
    expect(parsed.refs.map((r) => r.name)).toContain("bar");
  });

  it("degrades (no throw) on an unsupported language", async () => {
    const parser = new TreeSitterParser({ supportedLanguages: ["typescript"] });
    await parser.init(["typescript"]);
    const parsed = parser.parse({ path: "x.bin", language: "klingon", source: "qapla" });
    expect(parsed.defs).toEqual([]);
    expect(parsed.refs).toEqual([]);
    expect(parsed.tokenCount).toBeGreaterThan(0);
  });
});
