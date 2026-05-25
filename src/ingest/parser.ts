/**
 * The ingestion parser boundary.
 *
 * The PURE repo-map / ranking / ordering / chunking logic is written against
 * these plain data shapes, never against a real tree-sitter `Node`. That keeps
 * the environment-heavy WASM grammar loading out of the unit-test path: tests
 * hand-build `ParsedFile` values directly. `TreeSitterParser` is a thin adapter
 * that produces the same shapes from real source — it only has to typecheck for
 * this unit; the grammar wiring is finalized when ingestion runs for real.
 */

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
 * Thin adapter over `web-tree-sitter` + prebuilt `@vscode/tree-sitter-wasm`
 * grammars (no native toolchain).
 *
 * Implementation is intentionally light for this unit: it must TYPECHECK and
 * expose the {@link Parser} contract, but real grammar `.wasm` loading is
 * deferred to ingestion runtime so tests never touch Emscripten/WASM. The pure
 * graph/rank/order/chunk logic is fully exercised against synthetic
 * {@link ParsedFile} inputs instead.
 */
export class TreeSitterParser implements Parser {
  readonly supportedLanguages: ReadonlySet<string>;

  /**
   * `loadLanguage` is injected so the heavy WASM bootstrap stays out of the
   * type surface and out of tests. When omitted, the adapter advertises no
   * supported languages and callers fall back to the degraded file map.
   */
  private readonly loadLanguage:
    | ((language: string) => { /* opaque tree-sitter Language */ } | null)
    | undefined;

  constructor(options: {
    supportedLanguages?: Iterable<string>;
    loadLanguage?: (language: string) => { /* opaque */ } | null;
  } = {}) {
    this.supportedLanguages = new Set(
      options.supportedLanguages ?? Object.values(EXTENSION_TO_LANGUAGE),
    );
    this.loadLanguage = options.loadLanguage;
  }

  parse(file: { path: string; language: string; source: string }): ParsedFile {
    // Real implementation (deferred): setLanguage(loadLanguage(file.language)),
    // parse `source`, run the tag query, and map captures named `@definition.*`
    // and `@reference.*` onto SymbolRef[]. Until grammars are wired at runtime,
    // an unrecognized language yields an empty (degradable) ParsedFile rather
    // than throwing, so the pipeline never crashes on an unknown grammar.
    if (this.loadLanguage === undefined || !this.supportedLanguages.has(file.language)) {
      return {
        path: file.path,
        language: file.language,
        defs: [],
        refs: [],
        tokenCount: approxTokenCount(file.source),
      };
    }
    // The query-capture → SymbolRef mapping lands with the runtime grammar wiring.
    return {
      path: file.path,
      language: file.language,
      defs: [],
      refs: [],
      tokenCount: approxTokenCount(file.source),
    };
  }
}

/** Crude token estimate (~4 chars/token) used until the provider tokenizer is wired. */
export function approxTokenCount(source: string): number {
  return Math.ceil(source.length / 4);
}
