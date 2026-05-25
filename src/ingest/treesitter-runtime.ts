/**
 * The real tree-sitter runtime boundary: initialize `web-tree-sitter` once and
 * load `@vscode/tree-sitter-wasm` grammar `.wasm` blobs on demand, cached.
 *
 * This is the ONLY module that touches Emscripten/WASM. Everything above it
 * (the {@link Parser} port, the repo-map, the chunker) works on plain data, so
 * the heavy environment dependency stays at the very edge (Dependency
 * Inversion). Node paths are resolved through `createRequire(import.meta.url)`
 * so the package layout is discovered, never hardcoded.
 *
 * VERIFIED: the @vscode grammars are ABI 14 and load cleanly under
 * web-tree-sitter 0.26.9 — no runtime/grammar version pinning was needed.
 */

import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import type { Language, Parser as TSParser, Query as TSQuery } from "web-tree-sitter";

const require = createRequire(import.meta.url);

/** The web-tree-sitter classes we use, captured after a single dynamic import. */
interface Runtime {
  Parser: typeof TSParser;
  Language: typeof Language;
  Query: typeof TSQuery;
}

let runtimePromise: Promise<Runtime> | undefined;
const languageCache = new Map<string, Promise<Language | null>>();

/**
 * Initialize the web-tree-sitter runtime exactly once. The core runtime `.wasm`
 * lives next to the JS shim in the installed package; we point Emscripten's
 * `locateFile` at it so initialization does not depend on the process CWD.
 */
async function getRuntime(): Promise<Runtime> {
  if (runtimePromise === undefined) {
    runtimePromise = (async () => {
      const mod = await import("web-tree-sitter");
      const coreWasm = require.resolve("web-tree-sitter/web-tree-sitter.wasm");
      await mod.Parser.init({
        locateFile: (name: string) => (name.endsWith(".wasm") ? coreWasm : name),
      });
      return { Parser: mod.Parser, Language: mod.Language, Query: mod.Query };
    })();
  }
  return runtimePromise;
}

/**
 * Probe whether the runtime can initialize at all in this environment. Used by
 * the boundary integration test to decide between a real parse and a loud skip;
 * never throws — returns `false` on any failure.
 */
export async function canLoadGrammars(): Promise<boolean> {
  try {
    await getRuntime();
    const lang = await loadGrammarLanguage("typescript");
    return lang !== null;
  } catch {
    return false;
  }
}

/** Absolute path to a grammar `.wasm` for a language id, or `undefined` if none ships. */
function grammarPath(language: string): string | undefined {
  try {
    return require.resolve(`@vscode/tree-sitter-wasm/wasm/tree-sitter-${language}.wasm`);
  } catch {
    return undefined;
  }
}

/**
 * Load (and cache) the compiled {@link Language} for a grammar id. Returns
 * `null` for an unshipped grammar or any load failure — callers degrade rather
 * than crash. The cache stores the in-flight promise so concurrent loads of the
 * same grammar share one `Language.load`.
 */
export async function loadGrammarLanguage(language: string): Promise<Language | null> {
  const cached = languageCache.get(language);
  if (cached !== undefined) return cached;

  const promise = (async (): Promise<Language | null> => {
    const path = grammarPath(language);
    if (path === undefined) return null;
    try {
      const { Language: LanguageClass } = await getRuntime();
      const bytes = new Uint8Array(await readFile(path));
      return await LanguageClass.load(bytes);
    } catch {
      return null;
    }
  })();

  languageCache.set(language, promise);
  return promise;
}

/** A pre-warmed grammar: its compiled `Language` and a one-time-compiled tag `Query`. */
export interface CompiledGrammar {
  language: Language;
  query: TSQuery;
  parse(source: string): import("web-tree-sitter").Tree | null;
}

/**
 * Build a {@link CompiledGrammar} for a language: load the grammar, compile its
 * tag query once, and hand back a closure that parses source with a fresh
 * (cheap) parser bound to that grammar. Returns `null` when the grammar can't be
 * loaded or the query can't be compiled (degraded path).
 */
export async function compileGrammar(
  language: string,
  querySource: string,
): Promise<CompiledGrammar | null> {
  const lang = await loadGrammarLanguage(language);
  if (lang === null) return null;
  try {
    const { Parser: ParserClass, Query: QueryClass } = await getRuntime();
    const query = new QueryClass(lang, querySource);
    return {
      language: lang,
      query,
      parse(source: string) {
        const parser = new ParserClass();
        parser.setLanguage(lang);
        const tree = parser.parse(source);
        parser.delete();
        return tree;
      },
    };
  } catch {
    return null;
  }
}

/** Test seam: drop all cached runtime + grammar state (used by isolated suites). */
export function resetTreeSitterRuntimeForTests(): void {
  runtimePromise = undefined;
  languageCache.clear();
}
