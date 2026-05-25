/**
 * `tutor onboard <pathOrUrl>` — thin commander wiring for the onboarding
 * pipeline (F1). WIRE-UP ONLY: all behavior lives in
 * {@link ../pipeline/onboard.ts}. Here we resolve the builder/grader providers,
 * WRAP the builder with the U4 egress gate (so every corpus module receives only
 * the gated instance — no un-gated path exists), open the Store, run the
 * pipeline, and print a short summary.
 *
 * v1 proves on ONE active target at a time, so the corpus, learner profile, weak
 * spots, readiness, and SRS schedule live in a single default DB
 * ({@link defaultStorePath}); `--db <path>` overrides it. `spar`/`exam`/
 * `progress` reopen the same path and `loadCorpus` from it.
 */

import { Command } from "commander";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { onboardCodebase } from "../pipeline/onboard.js";
import { resolveProviders, type ProviderMode } from "../llm/config.js";
import { gateProvider, type GatedProvider } from "../safety/egress-gate.js";
import { resolveScanner } from "../safety/secret-scan.js";
import { createIndustryWebFetch, isWebResearchEnabled } from "../corpus/web-fetch.js";
import { TreeSitterParser } from "../ingest/parser.js";
import { openStore } from "../store/sqlite.js";
import { resolveStorePath } from "./store-path.js";

/** Create the parent directory of a DB path if it does not yet exist. */
function ensureDir(dbPath: string): void {
  if (dbPath === ":memory:") return;
  mkdirSync(dirname(dbPath), { recursive: true });
}

/** Register the `onboard` command on a commander program. */
export function registerOnboardCommand(program: Command): void {
  program
    .command("onboard")
    .argument("<pathOrUrl>", "local path or repo URL to onboard")
    .description("Analyze a codebase and build its learning corpus")
    .option(
      "--target <path|url>",
      "store this codebase's corpus in its own slot (keyed by this path/URL), so several onboarded codebases coexist; omit for the single default slot",
    )
    .option("--db <path>", "explicit Store DB path (overrides --target; defaults to ./.tutor/corpus.db)")
    .option(
      "--provider <cli|api>",
      "LLM backing: 'cli' uses your claude+codex logins (no keys); 'api' uses ANTHROPIC_API_KEY+OPENAI_API_KEY",
      "cli",
    )
    .option(
      "--no-web-research",
      "skip live web industry research (code-only domain context; or set TUTOR_WEB_RESEARCH=0)",
    )
    .action(
      async (
        pathOrUrl: string,
        opts: {
          db?: string;
          target?: string;
          provider: ProviderMode;
          noWebResearch?: boolean;
        },
      ) => {
      const webResearch =
        opts.noWebResearch !== true && isWebResearchEnabled(process.env);
      if (webResearch) {
        console.log(
          "Industry research: will query the public web (Wikipedia + search) and send excerpts to the builder LLM through the egress gate.",
        );
      }

      // Builder egress is ALWAYS gated (secret-scan + redaction + datamarking);
      // the pipeline only ever holds the wrapped provider — never the raw adapter.
      const { builder } = resolveProviders(process.env, console.warn, opts.provider);
      const gatedBuilder: GatedProvider = gateProvider(builder, {
        scannerFactory: resolveScanner,
      });

      const dbPath = resolveStorePath(opts);
      ensureDir(dbPath);
      const store = openStore(dbPath);
      try {
        const result = await onboardCodebase(pathOrUrl, {
          builder: gatedBuilder,
          store,
          parser: new TreeSitterParser(),
          ...(webResearch ? { fetchFn: createIndustryWebFetch() } : {}),
        });
        console.log(
          `Onboarded "${pathOrUrl}": ${result.expedition.length} expedition stops, ` +
            `${result.rubrics.size} rubrics, ${result.glossary.terms.length} glossary terms, ` +
            `${result.cardsSeeded} SRS cards seeded.`,
        );
        console.log(`Corpus stored at ${dbPath}. Run \`tutor spar\` to start.`);
      } finally {
        store.close();
      }
    });
}
