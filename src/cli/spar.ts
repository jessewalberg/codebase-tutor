/**
 * `tutor spar` — thin commander wiring for the sparring loop (U9).
 *
 * This file is WIRE-UP ONLY: all loop behavior lives in
 * {@link ../interviewer/session.ts}. Here we just construct the production
 * {@link SessionIO} (wrapping `@inquirer/prompts`) and a GATE-WRAPPED grader,
 * then delegate to `runSession`. Loading the per-target corpus (validated
 * rubrics + expedition order from the Store) is the onboarding pipeline's job;
 * the top-level orchestrator wires those sources in. Until then this command
 * refuses clearly rather than fabricating a corpus.
 */

import { Command } from "commander";
import { input } from "@inquirer/prompts";
import {
  runSession,
  type SessionDeps,
  type SessionIO,
} from "../interviewer/session.js";
import { gateProvider, type GatedProvider } from "../safety/egress-gate.js";
import { resolveProviders, type ProviderMode } from "../llm/config.js";
import { formatGraderModelList, resolveGraderModel } from "../llm/grader-models.js";
import { resolveScanner } from "../safety/secret-scan.js";
import { resolveStorePath } from "./store-path.js";
import type { Store } from "../store/store.js";
import type { Rubric } from "../rubric/types.js";
import type { ExpeditionStop } from "../ingest/expedition-order.js";

/**
 * The production interactive IO: free-text answers via `@inquirer/prompts`'
 * `input`, output via `console.log`. Tests inject a scripted IO instead and
 * never reach this.
 */
export function createConsoleIO(): SessionIO {
  return {
    async ask(prompt: string): Promise<string> {
      return input({ message: prompt });
    },
    print(msg: string): void {
      console.log(msg);
    },
  };
}

/**
 * The corpus an onboarded target supplies: validated rubrics + expedition order.
 * The onboarding pipeline (U3–U7) persists these; the orchestrator loads them
 * and hands them here. Until that seam is wired, `loadCorpus` returns `null`.
 */
export interface SparCorpus {
  store: Store;
  rubrics: Map<string, Rubric>;
  expedition: ExpeditionStop[];
  /** Inferred domain — frames concept/system questions. */
  domain?: string;
  /** Industry-research summary — frames domain-concept questions. */
  industrySummary?: string;
}

/** Assemble the gated grader + console IO and run the loop over a loaded corpus. */
export async function sparAction(
  corpus: SparCorpus,
  opts: { maxTopics?: number; provider?: ProviderMode; graderModel?: string },
  io: SessionIO = createConsoleIO(),
): Promise<void> {
  // Grader egress is always gated (datamarking + secret-scan + redaction); the
  // loop only ever holds the wrapped provider — never the raw adapter.
  const { grader } = resolveProviders(process.env, console.warn, {
    ...(opts.provider !== undefined ? { mode: opts.provider } : {}),
    ...(opts.graderModel !== undefined ? { graderModel: opts.graderModel } : {}),
  });
  const gatedGrader: GatedProvider = gateProvider(grader, {
    scannerFactory: resolveScanner,
  });

  const deps: SessionDeps = {
    store: corpus.store,
    grader: gatedGrader,
    io,
    expedition: corpus.expedition,
    rubrics: corpus.rubrics,
    ...(opts.maxTopics !== undefined ? { maxTopics: opts.maxTopics } : {}),
    ...(corpus.domain !== undefined || corpus.industrySummary !== undefined
      ? {
          topicPrompt: {
            ...(corpus.domain !== undefined ? { domain: corpus.domain } : {}),
            ...(corpus.industrySummary !== undefined
              ? { industrySummary: corpus.industrySummary }
              : {}),
          },
        }
      : {}),
  };
  await runSession(deps);
}

/** Register the `spar` command on a commander program. */
export function registerSparCommand(
  program: Command,
  loadCorpus: (storePath: string) => SparCorpus | null,
): void {
  program
    .command("spar")
    .description(
      "A sparring session: explain a concept, get graded, get pushed with follow-ups",
    )
    .option("-n, --max-topics <n>", "cap the number of topics this session", (v) => Number(v))
    .option(
      "--target <path|url>",
      "spar the codebase onboarded under this path/URL (selects its corpus); omit for the default slot",
    )
    .option("--db <path>", "explicit Store DB path (overrides --target)")
    .option(
      "--provider <cli|api>",
      "LLM backing: 'cli' uses your claude+codex logins (no keys); 'api' uses ANTHROPIC_API_KEY+OPENAI_API_KEY",
      "cli",
    )
    .option(
      "--grader-model <model>",
      "grader model id (see list below; TUTOR_GRADER_MODEL env; interactive pick when unset on a TTY)",
    )
    .addHelpText(
      "after",
      `\nGrader models (--provider cli):\n${formatGraderModelList("cli")}\n\nGrader models (--provider api):\n${formatGraderModelList("api")}`,
    )
    .action(
      async (opts: {
        maxTopics?: number;
        provider: ProviderMode;
        graderModel?: string;
        target?: string;
        db?: string;
      }) => {
        // The corpus comes from an onboarded target's Store, selected by
        // --db/--target (default slot otherwise). Without one there is nothing to
        // spar over — refuse clearly instead of inventing a corpus.
        const corpus = loadCorpus(resolveStorePath(opts));
        if (corpus === null) {
          console.error(
            "spar: no onboarded corpus found for that target. Run `tutor onboard <path|url> [--target <path|url>]` first.",
          );
          process.exitCode = 1;
          return;
        }
      let graderModel: string;
      try {
        graderModel = await resolveGraderModel({
          mode: opts.provider,
          ...(opts.graderModel !== undefined ? { explicit: opts.graderModel } : {}),
        });
      } catch (e) {
        console.error(String(e));
        process.exitCode = 1;
        return;
      }

      // Always close the corpus Store, even if the session throws (match onboard).
      try {
        await sparAction(corpus, { ...opts, graderModel });
      } finally {
        corpus.store.close();
      }
    });
}
