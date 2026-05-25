/**
 * The onboarding pipeline (F1) — composes the build-time units into one flow.
 *
 *   resolveSource → read + parse files → repo-map (PageRank) + token budget
 *   → infer domain → research industry → derive expedition order
 *   → glossary + expedition narrative + why-bank
 *   → per-topic rubric + structural citation validation
 *   → PERSIST the corpus to the Store + seed the SRS deck.
 *
 * TRUST BOUNDARY (load-bearing): the LLM is reached ONLY through a gate-wrapped
 * builder ({@link OnboardDeps.builder}). This module never imports a vendor SDK
 * and never constructs a raw adapter — every corpus module is handed the same
 * gated provider, so no path reaches an un-gated LLM call (plan U4). All seams
 * (provider, store, parser, file reader, web fetch, scanner, confirm prompt) are
 * injectable so the whole pipeline runs offline under test.
 */

import { resolveSource, type CloneFn, type ResolvedSource } from "../ingest/source.js";
import { enumerateSourceFiles, type SourceFile } from "../ingest/walk.js";
import {
  type Parser,
  type ParsedFile,
} from "../ingest/parser.js";
import {
  buildSymbolGraph,
  rankTags,
  selectWithinTokenBudget,
  type RankedTag,
} from "../ingest/repomap.js";
import {
  deriveExpeditionOrder,
  type DocSignal,
  type ExpeditionStop,
} from "../ingest/expedition-order.js";
import type { LLMProvider } from "../llm/provider.js";
import { inferDomain, type ConfirmDomain, type DomainDescriptor } from "../corpus/domain.js";
import { researchIndustry, type FetchFn, type IndustryContext } from "../corpus/research.js";
import { buildGlossary, type Glossary, type GlossaryTerm } from "../corpus/glossary.js";
import {
  buildExpedition,
  type ExpeditionTopic,
  type ExpeditionTopicInput,
} from "../corpus/expedition.js";
import {
  buildWhyBank,
  type DecisionRecord,
  type WhyBank,
} from "../corpus/why-bank.js";
import type { SecretScanner } from "../safety/secret-scan.js";
import { buildRubric } from "../rubric/build.js";
import { validateRubric, codeMapFromParsedFiles } from "../rubric/validate.js";
import type { Rubric } from "../rubric/types.js";
import { seedDeck } from "../retention/deck.js";
import type { Store } from "../store/store.js";
import { persistCorpus, type CorpusBundle } from "../corpus/persist.js";
import { EXAM_PREDICTION_ID } from "../exam/exam.js";
import { INTERVIEW_LOG_ID } from "../exam/interview-log.js";

/** One source file read from the resolved target root (re-exported from the walker). */
export type { SourceFile };

/** Reads the ingestable source files under a resolved root. Injectable seam. */
export type ReadFilesFn = (root: string) => Promise<SourceFile[]>;

/** Resolves a path/URL into a working tree. Injectable so tests stay offline. */
export type ResolveSourceFn = (
  input: string,
  options: { clone?: CloneFn },
) => Promise<ResolvedSource>;

export interface OnboardDeps {
  /**
   * The GATE-WRAPPED builder provider. The caller wraps the raw adapter with the
   * U4 egress gate before passing it here; every corpus module receives only
   * this instance (no un-gated path exists).
   */
  builder: LLMProvider;
  /** The per-target Store the corpus is persisted into. */
  store: Store;
  /** The AST parser (synthetic in tests; tree-sitter at runtime). */
  parser: Parser;
  /** Reads source files under the resolved root. Defaults to a filesystem walk. */
  readFiles?: ReadFilesFn;
  /** Resolves the path/URL into a working tree. Defaults to {@link resolveSource}. */
  resolveSourceFn?: ResolveSourceFn;
  /** Clone seam for URL sources (kept offline in tests). */
  clone?: CloneFn;
  /** Web-fetch seam for industry research; omitted ⇒ code-only research. */
  fetchFn?: FetchFn;
  /** Learner domain-confirmation seam (weak-signal path). */
  confirmDomain?: ConfirmDomain;
  /** Foundational docs detected in the target (bias the expedition order). */
  docs?: DocSignal[];
  /** Explicit decision records for the why-bank, if any. */
  decisionRecords?: DecisionRecord[];
  /** Redacted-history scanner for the why-bank's commit/PR rationale. */
  historyScanner?: SecretScanner;
  /** Raw (un-redacted) git history; redacted by `historyScanner` before assembly. */
  rawHistory?: string;
  /** Token budget for context inclusion in the repo-map. Default 100_000. */
  tokenBudget?: number;
  /** Clock; defaults to `Date.now`. */
  now?: () => number;
}

/** The result of onboarding — the in-memory bundle (also persisted to the Store). */
export interface OnboardResult {
  domain: DomainDescriptor;
  industry: IndustryContext;
  glossary: Glossary;
  expedition: ExpeditionStop[];
  expeditionTopics: ExpeditionTopic[];
  whyBank: WhyBank;
  rubrics: Map<string, Rubric>;
  /** SRS cards newly seeded from the glossary. */
  cardsSeeded: number;
}

const DEFAULT_TOKEN_BUDGET = 100_000;

/** Cap domain-concept rubric topics seeded from the glossary (industry vocabulary). */
const MAX_DOMAIN_CONCEPT_TOPICS = 6;

/** Stable topic id for an industry/domain glossary term. */
function conceptTopicId(term: string): string {
  return `concept:${term}`;
}

/** Pick a code stop whose symbols or path best match a glossary term. */
function bestCodeStopForTerm(
  term: string,
  codeStops: readonly ExpeditionStop[],
): ExpeditionStop | undefined {
  const lower = term.toLowerCase();
  return (
    codeStops.find((s) => s.symbols.some((sym) => sym.toLowerCase().includes(lower))) ??
    codeStops.find((s) => s.file.toLowerCase().includes(lower)) ??
    codeStops.find((s) => s.reason === "domain-concept")
  );
}

/** Insert concept stops after foundational docs and before implementation code. */
function mergeConceptStops(
  expedition: ExpeditionStop[],
  conceptStops: ExpeditionStop[],
): ExpeditionStop[] {
  if (conceptStops.length === 0) return expedition;
  const firstCodeIdx = expedition.findIndex((s) => s.kind === "code");
  const insertAt = firstCodeIdx === -1 ? expedition.length : firstCodeIdx;
  return [...expedition.slice(0, insertAt), ...conceptStops, ...expedition.slice(insertAt)];
}

/**
 * When even the single highest-ranked tag overflows the token budget,
 * {@link selectWithinTokenBudget} returns []. We then include at most this many
 * top-ranked tags — a bounded fallback that still surfaces the most-central
 * context without sending the whole ranked list (which would ignore the budget).
 */
const FALLBACK_TOP_TAGS = 10;

/**
 * Default filesystem file reader: delegate to {@link enumerateSourceFiles},
 * which prefers `git ls-files` (gitignore-aware) and otherwise recursively walks
 * while skipping the ignore set (node_modules / dist / .venv / __pycache__ / …).
 * Only real source (known grammar) plus a few domain-inference docs are returned,
 * bounded by the file/byte caps. Synthetic readers can still be injected for tests.
 */
const defaultReadFiles: ReadFilesFn = (root) => enumerateSourceFiles(root);

/** Parse every source file through the injected parser. */
function parseAll(parser: Parser, files: SourceFile[]): ParsedFile[] {
  return files.map((f) => parser.parse(f));
}

/** A parser that can asynchronously pre-load (warm) grammars before sync parsing. */
interface WarmableParser {
  init(languages?: Iterable<string>): Promise<void>;
}

function isWarmable(parser: Parser): parser is Parser & WarmableParser {
  return typeof (parser as Partial<WarmableParser>).init === "function";
}

/**
 * If the injected parser supports async grammar warm-up, pre-compile exactly
 * the languages present in the read files. Synthetic test parsers (no `init`)
 * are left untouched. Kept off the `Parser` port so the synchronous contract is
 * unchanged (Interface Segregation).
 */
async function warmParser(parser: Parser, files: SourceFile[]): Promise<void> {
  if (!isWarmable(parser)) return;
  const languages = new Set(files.map((f) => f.language));
  await parser.init(languages);
}

/** Salient project-coined symbol names from the budget-selected ranked tags. */
function projectSymbolsOf(selected: RankedTag[]): string[] {
  const out: string[] = [];
  for (const tag of selected) {
    for (const s of tag.symbols) if (!out.includes(s)) out.push(s);
  }
  return out;
}

/** A path → source map for pulling each stop's code excerpt. */
function sourceByPath(files: SourceFile[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const f of files) m.set(f.path, f.source);
  return m;
}

/**
 * Onboard a codebase end-to-end. Resolves the source, builds the repo-map and
 * expedition order, generates the gated corpus + validated rubrics, then
 * persists the corpus and seeds the SRS deck. Returns the in-memory bundle.
 */
export async function onboardCodebase(
  pathOrUrl: string,
  deps: OnboardDeps,
): Promise<OnboardResult> {
  const now = deps.now ?? Date.now;
  const readFiles = deps.readFiles ?? defaultReadFiles;
  const tokenBudget = deps.tokenBudget ?? DEFAULT_TOKEN_BUDGET;

  // 1. Resolve the source (clone a URL into a temp dir, or use a local path).
  const resolve = deps.resolveSourceFn ?? resolveSource;
  const resolved = await resolve(
    pathOrUrl,
    deps.clone !== undefined ? { clone: deps.clone } : {},
  );

  // 2. Read + parse the source files.
  const files = await readFiles(resolved.root);
  // Warm the parser's grammars for exactly the languages we actually read
  // BEFORE the synchronous parse pass. The `Parser` port stays synchronous; a
  // tree-sitter-backed parser exposes an async `init(languages)` warm-up that we
  // detect by duck typing (synthetic test parsers omit it and are used as-is).
  await warmParser(deps.parser, files);
  const parsed = parseAll(deps.parser, files);
  const codeMap = codeMapFromParsedFiles(parsed);
  const srcByPath = sourceByPath(files);

  // 3. Repo-map: rank context inclusion by PageRank, trim to the token budget.
  const graph = buildSymbolGraph(parsed);
  const ranked = rankTags(graph);
  const selected = selectWithinTokenBudget(ranked, tokenBudget);
  // `selectWithinTokenBudget` returns [] when even the single top tag overflows
  // the budget. Falling back to the ENTIRE ranked list would blow the budget we
  // were asked to respect; instead fall back to a BOUNDED top subset so we still
  // surface the most-central context without sending the whole repo.
  const inBudget = selected.length > 0 ? selected : ranked.slice(0, FALLBACK_TOP_TAGS);
  const projectSymbols = projectSymbolsOf(inBudget);

  // 4. Infer the domain (gated builder; learner confirms a weak signal).
  const domain = await inferDomain(
    {
      readme: "",
      dependencies: [],
      codeSignals: projectSymbols,
    },
    {
      provider: deps.builder,
      ...(deps.confirmDomain !== undefined ? { confirm: deps.confirmDomain } : {}),
    },
  );

  // 5. Research the industry (web pages, if any, go through the gate's strictest tier).
  const industry = await researchIndustry(domain, {
    provider: deps.builder,
    ...(deps.fetchFn !== undefined ? { fetchFn: deps.fetchFn } : {}),
  });

  // 6. Derive the PEDAGOGICAL expedition order (distinct from PageRank centrality).
  const domainConcepts = Array.from(
    new Set([...domain.signals, ...industry.keyConcepts, ...projectSymbols]),
  );
  const expedition = deriveExpeditionOrder(inBudget, {
    docs: deps.docs ?? [],
    domainConcepts,
  });

  // 7. Glossary (seeds the SRS deck).
  const glossary = await buildGlossary(
    {
      domain: domain.domain,
      domainConcepts: industry.keyConcepts,
      projectSymbols,
    },
    { provider: deps.builder },
  );

  // 8. Expedition narrative — one per CODE stop (doc stops have no code excerpt).
  const codeStops = expedition.filter((s) => s.kind === "code");
  const narrativeInputs: ExpeditionTopicInput[] = codeStops.map((stop) => ({
    stop,
    codeExcerpt: srcByPath.get(stop.file) ?? "",
  }));
  const expeditionTopics = await buildExpedition(narrativeInputs, { provider: deps.builder });

  // 9. Why-bank — design rationale; history redacted before assembly.
  const whyBank = await buildWhyBank(
    {
      domain: domain.domain,
      topics: codeStops.map((s) => s.file),
      decisionRecords: deps.decisionRecords ?? [],
      ...(deps.rawHistory !== undefined ? { rawHistory: deps.rawHistory } : {}),
    },
    {
      provider: deps.builder,
      ...(deps.historyScanner !== undefined ? { historyScanner: deps.historyScanner } : {}),
    },
  );

  // 10. Per-topic rubric + structural citation validation. The rubric's `topic`
  // is the stop `file` so spar/exam look it up by the same id the queue iterates.
  const rubrics = new Map<string, Rubric>();
  for (const stop of codeStops) {
    const built = await buildRubric(
      { topic: stop.file, codeExcerpt: srcByPath.get(stop.file) ?? "" },
      { provider: deps.builder },
    );
    // Validate citations against the ingested code map. `allowUngrounded` keeps
    // a fully-inferred topic (its elements demoted to `inferred`) instead of
    // aborting the whole onboarding — an inferred element can never alone fail a
    // learner, so it is safe to persist.
    const { rubric } = validateRubric(built, codeMap, { allowUngrounded: true });
    rubrics.set(stop.file, rubric);
  }

  // 10b. Industry/domain concept topics (from glossary + research) — asked in
  // spar/exam alongside file-path topics so learners explain problem-space
  // vocabulary AND how the codebase implements it.
  const conceptStops: ExpeditionStop[] = [];
  const domainTerms: GlossaryTerm[] = glossary.terms
    .filter((t) => t.kind === "domain")
    .slice(0, MAX_DOMAIN_CONCEPT_TOPICS);
  for (let i = 0; i < domainTerms.length; i += 1) {
    const term = domainTerms[i]!;
    const anchor = bestCodeStopForTerm(term.term, codeStops);
    if (anchor === undefined) continue;
    const topicId = conceptTopicId(term.term);
    conceptStops.push({
      kind: "code",
      file: topicId,
      symbols: [term.term],
      reason: "domain-concept",
      priority: 750 + i,
    });
    const built = await buildRubric(
      {
        topic: topicId,
        codeExcerpt: srcByPath.get(anchor.file) ?? "",
        conceptContext: {
          term: term.term,
          definition: term.definition,
          domain: domain.domain,
          industrySummary: industry.summary,
        },
      },
      { provider: deps.builder },
    );
    const { rubric } = validateRubric(built, codeMap, { allowUngrounded: true });
    rubrics.set(topicId, rubric);
  }
  const fullExpedition = mergeConceptStops(expedition, conceptStops);

  // 11. PERSIST the corpus + seed the SRS deck from the glossary — ATOMICALLY.
  // A single transaction so a failure can't leave a half-written DB (a persisted
  // corpus with no SRS deck, or vice versa).
  //
  // We also CLEAR the reserved exam-prediction + human-interview rows: those are
  // learner state from a PRIOR corpus. Re-onboarding (a new/different corpus into
  // the same DB path) must not let `evaluateV1Done` declare the new corpus "done"
  // off a stale prediction/interview that was about the old corpus.
  const bundle: Omit<CorpusBundle, "store"> = {
    domain,
    industry,
    glossary,
    expedition: fullExpedition,
    expeditionTopics,
    whyBank,
    rubrics,
  };
  const cardsSeeded = deps.store.transaction(() => {
    deps.store.corpus.delete(EXAM_PREDICTION_ID);
    deps.store.corpus.delete(INTERVIEW_LOG_ID);
    persistCorpus(deps.store, bundle);
    return seedDeck(glossary.terms, deps.store, now());
  });

  return {
    domain,
    industry,
    glossary,
    expedition: fullExpedition,
    expeditionTopics,
    whyBank,
    rubrics,
    cardsSeeded,
  };
}
