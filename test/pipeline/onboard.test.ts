import { describe, it, expect } from "vitest";
import type { ZodType } from "zod";
import type {
  CompleteRequest,
  CompleteResult,
  LLMProvider,
  ProviderCapabilities,
} from "../../src/llm/provider.js";
import { coerceStructured, type StructuredResult } from "../../src/llm/structured.js";
import type { SecretScanner, ScanResult } from "../../src/safety/secret-scan.js";
import { gateProvider } from "../../src/safety/egress-gate.js";
import { openStore } from "../../src/store/sqlite.js";
import type { Store } from "../../src/store/store.js";
import { onboardCodebase } from "../../src/pipeline/onboard.js";
import { loadCorpus } from "../../src/corpus/persist.js";
import type { ParsedFile, Parser } from "../../src/ingest/parser.js";
import { cardIdForTerm } from "../../src/retention/deck.js";
import {
  EXAM_PREDICTION_ID,
  readStoredPrediction,
  type StoredExamPrediction,
} from "../../src/exam/exam.js";
import {
  INTERVIEW_LOG_ID,
  logInterview,
  readInterviewLog,
} from "../../src/exam/interview-log.js";

/**
 * A scripted builder that routes each structured call to a canned JSON payload
 * by sniffing a distinctive substring of the module's system/user prompt. This
 * keeps the fake decoupled from the pipeline's internal call ORDER — each corpus
 * module gets the right shape no matter when it is invoked. Routed through the
 * SAME `coerceStructured` the real adapters use, so the per-call Zod contract is
 * exercised end-to-end.
 */
class ScriptedBuilder implements LLMProvider {
  readonly family = "fake-builder";
  readonly capabilities: ProviderCapabilities = {
    cacheableBlocks: false,
    structuredOutput: true,
  };

  async complete(_req: CompleteRequest): Promise<CompleteResult> {
    return { text: "" };
  }

  async *stream(_req: CompleteRequest): AsyncIterable<string> {
    yield "";
  }

  async completeStructured<T>(
    schema: ZodType<T>,
    req: CompleteRequest,
  ): Promise<StructuredResult<T>> {
    const blob = req.messages.map((m) => m.content).join("\n");
    return coerceStructured(schema, this.route(blob));
  }

  private route(blob: string): string {
    if (blob.includes("infer its DOMAIN")) {
      return JSON.stringify({
        domain: "on-chain prediction markets",
        confidence: 0.95,
        signals: ["mintPair", "settleMarket"],
      });
    }
    if (blob.includes("industry context")) {
      return JSON.stringify({
        summary: "Binary outcome markets settle to $1 across Yes+No.",
        keyConcepts: ["binary outcome", "collateral"],
        sources: [],
      });
    }
    if (blob.includes("build a glossary")) {
      return JSON.stringify({
        terms: [
          { term: "mintPair", definition: "Mint a Yes+No pair against $1.", kind: "project" },
          { term: "0DTE", definition: "Zero days to expiration.", kind: "domain" },
        ],
      });
    }
    if (blob.includes("teaching narrative")) {
      return JSON.stringify({
        narrative: "mintPair mints a fully collateralized Yes+No pair.",
        drift: false,
      });
    }
    if (blob.includes("'why' bank")) {
      return JSON.stringify({
        entries: [
          { topic: "mint.ts", rationale: "Keeps the $1 invariant exact.", source: "inferred" },
        ],
      });
    }
    if (blob.includes("GRADING RUBRIC")) {
      return JSON.stringify({
        elements: [
          {
            claim: "mintPair backs each pair with exactly $1 of collateral.",
            kind: "behavior",
            citation: { file: "mint.ts", symbol: "mintPair" },
          },
        ],
      });
    }
    throw new Error(`ScriptedBuilder: no canned response for prompt:\n${blob.slice(0, 120)}`);
  }
}

/** A no-op fake scanner (offline; the gate requires *a* scanner to exist). */
const fakeScanner: SecretScanner = {
  tool: "gitleaks",
  async scan(content: string): Promise<ScanResult> {
    return { redacted: content, findings: [] };
  },
  async scanHistory(content: string): Promise<ScanResult> {
    return { redacted: content, findings: [] };
  },
};

/**
 * A synthetic parser: returns hand-built `ParsedFile`s keyed by path so the
 * pipeline never touches real tree-sitter WASM grammars. `mint.ts` defines the
 * `mintPair` symbol (so the rubric citation resolves to a real location).
 */
function syntheticParser(): Parser {
  const byPath: Record<string, ParsedFile> = {
    "mint.ts": {
      path: "mint.ts",
      language: "typescript",
      defs: [
        { name: "mintPair", file: "mint.ts", startByte: 0, endByte: 40, startRow: 0, endRow: 3 },
      ],
      refs: [{ name: "Config", file: "mint.ts", startByte: 5, endByte: 11, startRow: 0, endRow: 0 }],
      tokenCount: 20,
    },
    "config.ts": {
      path: "config.ts",
      language: "typescript",
      defs: [
        { name: "Config", file: "config.ts", startByte: 0, endByte: 30, startRow: 0, endRow: 2 },
      ],
      refs: [],
      tokenCount: 15,
    },
  };
  return {
    supportedLanguages: new Set(["typescript"]),
    parse(file) {
      const parsed = byPath[file.path];
      if (parsed !== undefined) return parsed;
      return { path: file.path, language: file.language, defs: [], refs: [], tokenCount: 5 };
    },
  };
}

const SOURCE_FILES = [
  { path: "mint.ts", language: "typescript", source: "function mintPair(c: Config) {}" },
  { path: "config.ts", language: "typescript", source: "interface Config {}" },
];

describe("pipeline/onboard — end-to-end onboarding (integration)", () => {
  it("persists a corpus loadCorpus can rehydrate with a validated rubric + seeded SRS cards", async () => {
    const store: Store = openStore(":memory:");
    try {
      const builder = gateProvider(new ScriptedBuilder(), { scanner: fakeScanner });

      const result = await onboardCodebase("/synthetic/target", {
        builder,
        store,
        parser: syntheticParser(),
        // Stay offline: synthesize source resolution + file reading.
        resolveSourceFn: async (input) => ({
          root: "/synthetic/target",
          origin: "local",
          input,
          ephemeral: false,
        }),
        readFiles: async () => SOURCE_FILES,
        confirmDomain: async (d) => ({ confirmed: true, domain: d.domain }),
        now: () => 1_700_000_000_000,
      });

      // Onboarding produced a grounded rubric (mint.ts/mintPair citation resolves).
      expect(result.rubrics.size).toBeGreaterThan(0);
      const mintRubric = result.rubrics.get("mint.ts");
      expect(mintRubric).toBeDefined();
      expect(mintRubric!.elements.some((e) => e.tier === "grounded")).toBe(true);

      // SRS cards were seeded from the glossary.
      const cardId = cardIdForTerm({ term: "mintPair", definition: "x", kind: "project" });
      expect(store.srs.get(cardId)).toBeDefined();

      // The corpus round-trips through the Store.
      const loaded = loadCorpus(store);
      expect(loaded).not.toBeNull();
      expect(loaded!.domain.domain).toBe("on-chain prediction markets");
      expect(loaded!.expedition.length).toBeGreaterThan(0);
      const reloadedRubric = loaded!.rubrics.get("mint.ts");
      expect(reloadedRubric).toBeDefined();
      expect(reloadedRubric!.elements.some((e) => e.tier === "grounded")).toBe(true);
      expect(loaded!.glossary.terms.length).toBeGreaterThan(0);
      expect(loaded!.whyBank.entries.length).toBeGreaterThan(0);
    } finally {
      store.close();
    }
  });

  it("returns null from loadCorpus when nothing has been onboarded", () => {
    const store = openStore(":memory:");
    try {
      expect(loadCorpus(store)).toBeNull();
    } finally {
      store.close();
    }
  });

  it("clears a PRIOR corpus's exam prediction + human interview on re-onboard (state hygiene)", async () => {
    const store: Store = openStore(":memory:");
    try {
      // Simulate a previous corpus having been examined + interviewed.
      const stalePrediction: StoredExamPrediction = {
        kind: "exam-prediction",
        ready: true,
        topics: [{ topicId: "old", outcome: "passing", unsatisfied: [] }],
        predictedAt: 1,
      };
      store.corpus.upsert({
        id: EXAM_PREDICTION_ID,
        title: JSON.stringify(stalePrediction),
        kind: "qa",
      });
      logInterview(store, { outcome: "pass", at: 2 });
      expect(readStoredPrediction(store)).not.toBeNull();
      expect(readInterviewLog(store)).not.toBeNull();

      // Re-onboard a DIFFERENT corpus into the same DB.
      await onboardCodebase("/synthetic/target", {
        builder: gateProvider(new ScriptedBuilder(), { scanner: fakeScanner }),
        store,
        parser: syntheticParser(),
        resolveSourceFn: async (input) => ({
          root: "/synthetic/target",
          origin: "local",
          input,
          ephemeral: false,
        }),
        readFiles: async () => SOURCE_FILES,
        confirmDomain: async (d) => ({ confirmed: true, domain: d.domain }),
        now: () => 1_700_000_000_000,
      });

      // The stale prediction + interview must be GONE so evaluateV1Done can't
      // declare the new corpus done off the old corpus's signals.
      expect(store.corpus.get(EXAM_PREDICTION_ID)).toBeUndefined();
      expect(store.corpus.get(INTERVIEW_LOG_ID)).toBeUndefined();
      expect(readStoredPrediction(store)).toBeNull();
      expect(readInterviewLog(store)).toBeNull();
      // The new corpus is present.
      expect(loadCorpus(store)).not.toBeNull();
    } finally {
      store.close();
    }
  });
});
