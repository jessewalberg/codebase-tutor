#!/usr/bin/env node
/**
 * `tutor` CLI entry — composes the four commands over the per-target Store.
 *
 * Each runtime command (`spar`/`exam`/`progress`) is handed a thin loader that
 * opens the default per-target Store and rehydrates the onboarded corpus via
 * {@link loadCorpus}. When nothing has been onboarded yet the loader returns
 * `null`/an empty store and the command refuses clearly, pointing the learner at
 * `tutor onboard`. `onboard` itself writes the corpus to that same Store.
 */
import { Command } from "commander";
import { existsSync } from "node:fs";
import { registerOnboardCommand } from "./onboard.js";
import { registerSparCommand } from "./spar.js";
import { registerExamCommand } from "./exam.js";
import { registerProgressCommand } from "./progress.js";
import { openStore } from "../store/sqlite.js";
import type { Store } from "../store/store.js";
import { loadCorpus, type CorpusBundle } from "../corpus/persist.js";
import type { SparCorpus } from "./spar.js";
import type { ExamCorpus } from "./exam.js";

// Each command resolves its own Store path from --db/--target (see store-path.ts)
// and hands it here, so several onboarded codebases can live side by side.

/** Open the Store at `storePath`, or `null` when no DB exists there yet. */
function openStoreAt(storePath: string): Store | null {
  if (!existsSync(storePath)) return null;
  return openStore(storePath);
}

/** Load the rehydrated corpus from the Store at `storePath` (null when absent/empty). */
function loadCorpusFrom(storePath: string): CorpusBundle | null {
  const store = openStoreAt(storePath);
  if (store === null) return null;
  const corpus = loadCorpus(store);
  if (corpus === null) {
    store.close();
    return null;
  }
  return corpus;
}

/** Map a full corpus bundle to the spar/exam runtime shape (domain + industry framing). */
function toSessionCorpus(bundle: CorpusBundle): SparCorpus & ExamCorpus {
  return {
    store: bundle.store,
    rubrics: bundle.rubrics,
    expedition: bundle.expedition,
    domain: bundle.domain.domain,
    industrySummary: bundle.industry.summary,
  };
}

function loadSessionCorpus(storePath: string): (SparCorpus & ExamCorpus) | null {
  const bundle = loadCorpusFrom(storePath);
  if (bundle === null) return null;
  return toSessionCorpus(bundle);
}

const program = new Command();

program
  .name("tutor")
  .description("Interview-grade fluency on any codebase")
  .version("0.0.0");

registerOnboardCommand(program);
registerSparCommand(program, loadSessionCorpus);
registerExamCommand(program, loadSessionCorpus);
registerProgressCommand(program, openStoreAt);

program.parse();
