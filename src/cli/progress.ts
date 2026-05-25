/**
 * `tutor progress` — thin commander wiring for the readiness progress view (U10).
 *
 * WIRE-UP ONLY: all logic lives in {@link ../readiness/progress.ts} (which view)
 * and {@link ../readiness/score.ts} (the exam-unlock gate). Here we load the
 * per-target Store, build the view, and render it. Loading the Store is the
 * orchestrator's job (the same seam `spar` uses); until it is wired this command
 * refuses clearly rather than fabricating a corpus.
 *
 * The renderer is injectable (`print`) so a test can capture lines without
 * touching `console`. The default prints to stdout.
 */

import { Command } from "commander";
import { buildProgressView, type ProgressView } from "../readiness/progress.js";
import { resolveStorePath } from "./store-path.js";
import type { Store } from "../store/store.js";

/** A one-character status glyph for the dense terminal aesthetic. */
function glyph(status: ProgressView["perTopic"][number]["status"]): string {
  switch (status) {
    case "mastered":
      return "+";
    case "shaky":
      return "~";
    case "unseen":
      return "-";
  }
}

/** Format a 0..1 score as a fixed-width percentage (e.g. " 73%"). */
function pct(score: number): string {
  return `${Math.round(score * 100).toString().padStart(3, " ")}%`;
}

/**
 * Render a {@link ProgressView} to a sink. Pure formatting — no Store access, no
 * `console` reference of its own (the sink is injected) so it is unit-testable.
 */
export function renderProgress(view: ProgressView, print: (line: string) => void): void {
  print(`Readiness — aggregate ${pct(view.aggregate)} (over ${view.perTopic.filter((t) => t.status !== "unseen").length} seen topics)`);
  print(view.examUnlocked ? "Exam mode: UNLOCKED" : "Exam mode: locked (master more topics to unlock)");
  print("");
  if (view.perTopic.length === 0) {
    print("No topics yet — run `tutor spar` to start.");
  } else {
    for (const t of view.perTopic) {
      print(`  ${glyph(t.status)} ${pct(t.score)}  ${t.topic}  (${t.status})`);
    }
  }
  if (view.weakTopics.length > 0) {
    print("");
    print(`Weak spots to revisit: ${view.weakTopics.join(", ")}`);
  }
}

/** Build + render the progress view for a loaded Store. */
export function progressAction(store: Store, print: (line: string) => void = console.log): void {
  renderProgress(buildProgressView(store), print);
}

/** Register the `progress` command on a commander program. */
export function registerProgressCommand(
  program: Command,
  loadStore: (storePath: string) => Store | null,
): void {
  program
    .command("progress")
    .description("Your per-topic readiness, aggregate signal, and weak spots")
    .option(
      "--target <path|url>",
      "show progress for the codebase onboarded under this path/URL; omit for the default slot",
    )
    .option("--db <path>", "explicit Store DB path (overrides --target)")
    .action((opts: { target?: string; db?: string }) => {
      const store = loadStore(resolveStorePath(opts));
      if (store === null) {
        console.error(
          "progress: no onboarded corpus found for that target. Run `tutor onboard <path|url> [--target <path|url>]` first.",
        );
        process.exitCode = 1;
        return;
      }
      progressAction(store);
    });
}
