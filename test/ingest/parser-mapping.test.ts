import { describe, it, expect } from "vitest";
import { TreeSitterParser, definitionKind } from "../../src/ingest/parser.js";
import type { CompiledGrammar } from "../../src/ingest/treesitter-runtime.js";

/**
 * Capture → SymbolRef mapping, exercised WITHOUT WASM via the injected `compile`
 * seam. The boundary test (`treesitter-integration.test.ts`) proves a real parse;
 * this proves the def/ref routing + span carry deterministically, offline, even
 * in an environment where the real WASM couldn't load.
 */

interface FakeNode {
  text: string;
  startIndex: number;
  endIndex: number;
  startPosition: { row: number; column: number };
  endPosition: { row: number; column: number };
}

function fakeNode(text: string, start: number, end: number, row: number): FakeNode {
  return {
    text,
    startIndex: start,
    endIndex: end,
    startPosition: { row, column: 0 },
    endPosition: { row, column: 0 },
  };
}

/** Build a fake CompiledGrammar returning a scripted capture list (cast at the seam). */
function fakeGrammar(captures: { name: string; node: FakeNode }[]): CompiledGrammar {
  return {
    language: {} as CompiledGrammar["language"],
    query: { captures: () => captures } as unknown as CompiledGrammar["query"],
    parse: () =>
      ({ rootNode: {}, delete() {} }) as unknown as ReturnType<CompiledGrammar["parse"]>,
  };
}

describe("TreeSitterParser capture → SymbolRef mapping (no WASM)", () => {
  it("routes definition.* captures to defs and reference.* captures to refs with spans", async () => {
    const captures = [
      { name: "definition.function", node: fakeNode("foo", 16, 19, 0) },
      { name: "definition.class", node: fakeNode("Baz", 38, 41, 0) },
      { name: "reference.call", node: fakeNode("bar", 23, 26, 0) },
    ];
    const parser = new TreeSitterParser({
      supportedLanguages: ["typescript"],
      compile: () => Promise.resolve(fakeGrammar(captures)),
    });
    await parser.init(["typescript"]);

    const parsed = parser.parse({
      path: "x.ts",
      language: "typescript",
      source: "export function foo(){ bar(); } class Baz {}",
    });

    expect(parsed.defs.map((d) => d.name).sort()).toEqual(["Baz", "foo"]);
    expect(parsed.refs.map((r) => r.name)).toEqual(["bar"]);

    const foo = parsed.defs.find((d) => d.name === "foo");
    expect(foo).toMatchObject({ startByte: 16, endByte: 19, file: "x.ts" });
  });

  it("degrades (empty defs/refs, no throw) when compile returns null", async () => {
    const parser = new TreeSitterParser({
      supportedLanguages: ["typescript"],
      compile: () => Promise.resolve(null), // grammar load failed
    });
    await parser.init(["typescript"]);
    const parsed = parser.parse({ path: "x.ts", language: "typescript", source: "x" });
    expect(parsed.defs).toEqual([]);
    expect(parsed.refs).toEqual([]);
    expect(parsed.tokenCount).toBeGreaterThan(0);
  });

  it("degrades when a query execution throws", async () => {
    const throwingGrammar: CompiledGrammar = {
      language: {} as CompiledGrammar["language"],
      query: {
        captures: () => {
          throw new Error("boom");
        },
      } as unknown as CompiledGrammar["query"],
      parse: () =>
        ({ rootNode: {}, delete() {} }) as unknown as ReturnType<CompiledGrammar["parse"]>,
    };
    const parser = new TreeSitterParser({
      supportedLanguages: ["typescript"],
      compile: () => Promise.resolve(throwingGrammar),
    });
    await parser.init(["typescript"]);
    const parsed = parser.parse({ path: "x.ts", language: "typescript", source: "x" });
    expect(parsed.defs).toEqual([]);
    expect(parsed.refs).toEqual([]);
  });

  it("maps definition capture names to coarse span kinds", () => {
    expect(definitionKind("definition.function")).toBe("function");
    expect(definitionKind("definition.class")).toBe("class");
    expect(definitionKind("definition.method")).toBe("method");
    expect(definitionKind("definition.interface")).toBe("interface");
    expect(definitionKind("definition.module")).toBe("module");
    expect(definitionKind("definition.weird")).toBe("function"); // unknown → fallback
  });
});
