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
import { defaultStorePath } from "./store-path.js";

/** Open the default Store, or `null` when no onboarded DB exists yet. */
function openDefaultStore(): Store | null {
  const path = defaultStorePath();
  if (!existsSync(path)) return null;
  return openStore(path);
}

/** Load the rehydrated corpus from the default Store (null when not onboarded). */
function loadDefaultCorpus(): CorpusBundle | null {
  const store = openDefaultStore();
  if (store === null) return null;
  const corpus = loadCorpus(store);
  if (corpus === null) {
    store.close();
    return null;
  }
  return corpus;
}

const program = new Command();

program
  .name("tutor")
  .description("Interview-grade fluency on any codebase")
  .version("0.0.0");

registerOnboardCommand(program);
registerSparCommand(program, loadDefaultCorpus);
registerExamCommand(program, loadDefaultCorpus);
registerProgressCommand(program, openDefaultStore);

program.parse();
