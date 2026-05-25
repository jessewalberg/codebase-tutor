/**
 * The ingestion parser boundary.
 *
 * The PURE repo-map / ranking / ordering / chunking logic is written against
 * these plain data shapes, never against a real tree-sitter `Node`. That keeps
 * the environment-heavy WASM grammar loading out of the unit-test path: tests
 * hand-build `ParsedFile` values directly. `TreeSitterParser` is a thin adapter
 * that produces the same shapes from real source via `web-tree-sitter` +
 * prebuilt `@vscode/tree-sitter-wasm` grammars.
 *
 * Grammar loading is ASYNC (WASM), but the {@link Parser.parse} contract is
 * SYNCHRONOUS (the pipeline maps over files synchronously). We bridge the two
 * with an explicit {@link TreeSitterParser.init} warm-up: callers `await init()`
 * to pre-compile the grammars they need, after which `parse()` is a cheap
 * synchronous lookup into the warmed cache. A language that was never warmed
 * (or failed to load) degrades to an empty, non-throwing `ParsedFile`.
 */

import { TAG_QUERIES, DEFINITION_KINDS } from "./queries/index.js";
import {
  compileGrammar,
  type CompiledGrammar,
} from "./treesitter-runtime.js";

/** A definition or reference of a symbol, with byte/row spans into its file. */
export interface SymbolRef {
  /** The symbol name (identifier). */
  name: string;
  /** The file this occurrence lives in (repo-relative). */
  file: string;
  startByte: number;
  endByte: number;
  startRow: number;
  endRow: number;
}

/** A coarse AST node kind we chunk on. */
export type SpanKind = "function" | "class" | "method" | "interface" | "module" | "file";

/** The parser's view of one source file: its definitions and references. */
export interface ParsedFile {
  /** Repo-relative path. */
  path: string;
  /** Detected language id (e.g. "typescript", "rust"), or "unknown". */
  language: string;
  /** Symbols defined in this file. */
  defs: SymbolRef[];
  /** Symbols referenced (used) in this file. */
  refs: SymbolRef[];
  /** Approximate token count for this file's chunkable surface. */
  tokenCount: number;
}

/**
 * The narrow parsing port. Domain logic depends on this, never on
 * `web-tree-sitter` directly (Dependency Inversion). A fake/synthetic
 * implementation is trivially substitutable for tests.
 */
export interface Parser {
  /** Languages this parser can handle (by language id). */
  readonly supportedLanguages: ReadonlySet<string>;
  /** Parse a single file's source into defs/refs. */
  parse(file: { path: string; language: string; source: string }): ParsedFile;
}

/** A file the parser could not understand — surfaced for the degraded path. */
export interface UnparsedFile {
  path: string;
  language: string;
  /** Markdown/heading lines used as the symbol surface when no AST is available. */
  headings: string[];
  tokenCount: number;
}

/**
 * Map a source file extension to a `@vscode/tree-sitter-wasm` grammar id.
 * Kept as data so the adapter and any caller agree on the supported set.
 */
export const EXTENSION_TO_LANGUAGE: Readonly<Record<string, string>> = {
  ".ts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".rs": "rust",
  ".go": "go",
  ".java": "java",
  ".rb": "ruby",
  ".cs": "c-sharp",
  ".cpp": "cpp",
  ".css": "css",
  ".php": "php",
  ".sh": "bash",
};

/**
 * Async loader seam: language id → a compiled grammar (loaded `Language` +
 * its compiled tag query + a parse closure), or `null` when the grammar can't
 * be loaded. The default is the REAL `web-tree-sitter` loader; tests inject a
 * fake so they never touch WASM (Dependency Inversion + a clean test seam).
 */
export type CompileGrammarFn = (
  language: string,
) => Promise<CompiledGrammar | null>;

/** Default loader: pair each warmed language with its bundled tag query. */
const defaultCompile: CompileGrammarFn = (language) => {
  const query = TAG_QUERIES[language];
  if (query === undefined) return Promise.resolve(null);
  return compileGrammar(language, query);
};

/**
 * Thin adapter over `web-tree-sitter` + prebuilt `@vscode/tree-sitter-wasm`
 * grammars (no native toolchain). Grammars are warmed once via {@link init};
 * {@link parse} is then synchronous.
 */
export class TreeSitterParser implements Parser {
  readonly supportedLanguages: ReadonlySet<string>;

  private readonly compile: CompileGrammarFn;
  /** Warmed grammars, keyed by language id. Populated by {@link init}. */
  private readonly grammars = new Map<string, CompiledGrammar>();

  /**
   * @param options.supportedLanguages Languages this parser advertises; defaults
   *   to every grammar with a bundled tag query.
   * @param options.compile Injectable async grammar loader; defaults to the real
   *   `web-tree-sitter` loader. Tests pass a fake to stay off the WASM path.
   */
  constructor(
    options: {
      supportedLanguages?: Iterable<string>;
      compile?: CompileGrammarFn;
    } = {},
  ) {
    this.supportedLanguages = new Set(
      options.supportedLanguages ?? Object.keys(TAG_QUERIES),
    );
    this.compile = options.compile ?? defaultCompile;
  }

  /**
   * Pre-compile the grammars for the given languages (defaults to every
   * supported language). Idempotent and resilient: a grammar that fails to load
   * is simply absent from the cache, so files in that language degrade to an
   * empty `ParsedFile` instead of throwing. Call (and await) this once before
   * `parse()`.
   */
  async init(languages?: Iterable<string>): Promise<void> {
    const wanted = languages ?? this.supportedLanguages;
    await Promise.all(
      [...new Set(wanted)].map(async (language) => {
        if (!this.supportedLanguages.has(language)) return;
        if (this.grammars.has(language)) return;
        const grammar = await this.compile(language);
        if (grammar !== null) this.grammars.set(language, grammar);
      }),
    );
  }

  parse(file: { path: string; language: string; source: string }): ParsedFile {
    const empty = (): ParsedFile => ({
      path: file.path,
      language: file.language,
      defs: [],
      refs: [],
      tokenCount: approxTokenCount(file.source),
    });

    // Unsupported or un-warmed (or load-failed) grammar → degrade, never throw.
    if (!this.supportedLanguages.has(file.language)) return empty();
    const grammar = this.grammars.get(file.language);
    if (grammar === undefined) return empty();

    let tree;
    try {
      tree = grammar.parse(file.source);
    } catch {
      return empty();
    }
    if (tree === null) return empty();

    const defs: SymbolRef[] = [];
    const refs: SymbolRef[] = [];
    try {
      for (const capture of grammar.query.captures(tree.rootNode)) {
        const node = capture.node;
        const ref: SymbolRef = {
          name: node.text,
          file: file.path,
          startByte: node.startIndex,
          endByte: node.endIndex,
          startRow: node.startPosition.row,
          endRow: node.endPosition.row,
        };
        if (capture.name.startsWith("definition.")) {
          defs.push(ref);
        } else if (capture.name.startsWith("reference.")) {
          refs.push(ref);
        }
      }
    } catch {
      // A query-execution failure must not abort onboarding — degrade this file.
      return empty();
    } finally {
      tree.delete();
    }

    return {
      path: file.path,
      language: file.language,
      defs,
      refs,
      tokenCount: approxTokenCount(file.source),
    };
  }
}

/**
 * Map a `@definition.*` capture name to the coarse {@link SpanKind} the chunker
 * cuts on. Unknown definition kinds fall back to `"function"`. Exposed for the
 * chunk-bridge and for unit-testing the capture → kind mapping without WASM.
 */
export function definitionKind(captureName: string): SpanKind {
  const tail = captureName.startsWith("definition.")
    ? captureName.slice("definition.".length)
    : captureName;
  return DEFINITION_KINDS[`definition.${tail}`] ?? "function";
}

/** Crude token estimate (~4 chars/token) used until the provider tokenizer is wired. */
export function approxTokenCount(source: string): number {
  return Math.ceil(source.length / 4);
}
