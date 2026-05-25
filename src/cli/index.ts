#!/usr/bin/env node
import { Command } from "commander";

const program = new Command();

program
  .name("tutor")
  .description("Interview-grade fluency on any codebase")
  .version("0.0.0");

program
  .command("onboard")
  .argument("<pathOrUrl>", "local path or repo URL to onboard")
  .description("Analyze a codebase and build its learning corpus")
  .action(() => {
    console.log("onboard: not yet implemented");
  });

program
  .command("spar")
  .description("A sparring session: explain a concept, get graded, get pushed with follow-ups")
  .action(() => {
    console.log("spar: not yet implemented");
  });

program
  .command("exam")
  .description("A full closed-book mock interview + readiness verdict")
  .action(() => {
    console.log("exam: not yet implemented");
  });

program
  .command("progress")
  .description("Your per-topic readiness and weak spots")
  .action(() => {
    console.log("progress: not yet implemented");
  });

program.parse();
