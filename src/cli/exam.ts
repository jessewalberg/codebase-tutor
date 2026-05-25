/**
 * `tutor exam` — thin commander wiring for exam mode (U12).
 *
 * WIRE-UP ONLY: all exam behavior lives in {@link ../exam/exam.ts}. Here we
 * construct the production {@link ExamIO} (wrapping `@inquirer/prompts`) and a
 * GATE-WRAPPED grader, then delegate to `runExam`. Loading the per-target corpus
 * (validated rubrics + expedition order + Store) is the onboarding pipeline's
 * job; the top-level orchestrator wires those sources in. Until then this command
 * refuses clearly rather than fabricating a corpus — mirroring `spar`.
 *
 * The exam itself is gated on the U10 exam-unlock threshold INSIDE `runExam`; a
 * locked exam surfaces "locked" and runs nothing.
 */

import { Command } from "commander";
import { input } from "@inquirer/prompts";
import { runExam, type ExamDeps, type ExamIO } from "../exam/exam.js";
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
export function createConsoleExamIO(): ExamIO {
  return {
    async ask(prompt: string, _topicId: string): Promise<string> {
      return input({ message: prompt });
    },
    print(msg: string): void {
      console.log(msg);
    },
  };
}

/**
 * The corpus an onboarded target supplies: a Store + validated rubrics +
 * expedition order. The onboarding pipeline (U3–U7) persists these; the
 * orchestrator loads them and hands them here. Until that seam is wired,
 * `loadCorpus` returns `null`.
 */
export interface ExamCorpus {
  store: Store;
  rubrics: Map<string, Rubric>;
  expedition: ExpeditionStop[];
  domain?: string;
  industrySummary?: string;
}

/** Assemble the gated grader + console IO and run the exam over a loaded corpus. */
export async function examAction(
  corpus: ExamCorpus,
  opts: { provider?: ProviderMode; graderModel?: string } = {},
  io: ExamIO = createConsoleExamIO(),
): Promise<void> {
  // Grader egress is always gated (datamarking + secret-scan + redaction); the
  // exam only ever holds the wrapped provider — never the raw adapter.
  const { grader } = resolveProviders(process.env, console.warn, {
    ...(opts.provider !== undefined ? { mode: opts.provider } : {}),
    ...(opts.graderModel !== undefined ? { graderModel: opts.graderModel } : {}),
  });
  const gatedGrader: GatedProvider = gateProvider(grader, {
    scannerFactory: resolveScanner,
  });

  const deps: ExamDeps = {
    store: corpus.store,
    grader: gatedGrader,
    expedition: corpus.expedition,
    rubrics: corpus.rubrics,
    io,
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
  await runExam(deps);
}

/** Register the `exam` command on a commander program. */
export function registerExamCommand(
  program: Command,
  loadCorpus: (storePath: string) => ExamCorpus | null,
): void {
  program
    .command("exam")
    .description("A full closed-book mock interview + predicted readiness verdict")
    .option(
      "--target <path|url>",
      "examine the codebase onboarded under this path/URL (selects its corpus); omit for the default slot",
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
        provider: ProviderMode;
        graderModel?: string;
        target?: string;
        db?: string;
      }) => {
      // The corpus comes from an onboarded target's Store, selected by
      // --db/--target (default slot otherwise). Without one there is nothing to
      // examine — refuse clearly instead of inventing a corpus.
      const corpus = loadCorpus(resolveStorePath(opts));
      if (corpus === null) {
        console.error(
          "exam: no onboarded corpus found for that target. Run `tutor onboard <path|url> [--target <path|url>]` first.",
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

      // Always close the corpus Store, even if the exam throws (match onboard).
      try {
        await examAction(corpus, {
          provider: opts.provider,
          graderModel,
        });
      } finally {
        corpus.store.close();
      }
    });
}
