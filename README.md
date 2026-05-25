# Codebase Tutor

Interview-grade fluency on any codebase. A standalone Node + TypeScript CLI that
onboards a codebase (reads the code, researches its domain, builds a
dependency-ordered "expedition" and a citation-backed grading rubric), then
drills a learner through a graded interviewer loop — explain a concept in your
own words, get graded, get pushed with follow-ups — until you can defend it
under questioning.

> **Status:** in development (greenfield). See `docs/plans/` for the build plan
> and `docs/brainstorms/` for the requirements.

## Architecture in one breath

The model that **builds** the corpus/rubric (Claude) is separated from a
different-family model that **grades** (OpenAI). Rubric elements cite executable
artifacts, and **deterministic host code — never an LLM — composes verdicts and
gates egress.** That single boundary breaks grading self-preference
circularity, neutralizes prompt injection, and keeps secret-scanning in trusted
code.

## Commands (planned)

- `tutor onboard <path|url>` — analyze a codebase and build its learning corpus
- `tutor spar` — a sparring session: explain, get graded, get pushed
- `tutor exam` — a full closed-book mock interview + readiness verdict
- `tutor progress` — your per-topic readiness and weak spots

### Working on multiple codebases

Each command picks its corpus DB the same way (ADR-0005): pass `--target <path|url>`
to keep several onboarded codebases side by side, or omit it for the single
default slot. `--db <path>` is an explicit override.

```bash
pnpm dev onboard /path/to/repo-a --target /path/to/repo-a
pnpm dev onboard /path/to/repo-b --target /path/to/repo-b
pnpm dev spar --target /path/to/repo-a      # spar repo-a
pnpm dev progress --target /path/to/repo-b  # repo-b's progress
pnpm dev spar                               # the default slot (no --target)
```

## Requirements

- Node ≥ 22.13 (stable `node:sqlite`; developed on 24)
- `gitleaks` on PATH recommended for secret scanning (falls back to `secretlint`)
- LLMs come from one of two backings (see below) — by default, **no API keys**

## Running without API keys

Every command takes `--provider <cli|api>` (default `cli`):

- `--provider cli` (default) routes LLM calls through your already-authenticated
  `claude` and `codex` CLIs — **no API keys**. `claude` is the builder
  (anthropic family); `codex` is the grader (openai family), preserving the
  builder≠grader two-family split. Just be logged in:

  ```bash
  claude   # ensure you're signed in
  codex    # ensure you're signed in
  pnpm dev onboard <path>             # --provider cli is the default
  ```

- `--provider api` uses the vendor SDKs and requires two keys via environment:
  `ANTHROPIC_API_KEY` (builder) and `OPENAI_API_KEY` (grader). You can also set
  `TUTOR_PROVIDER=api` instead of passing the flag. The keys are easiest to
  inject with Doppler:

  ```bash
  doppler run -- pnpm dev onboard <path> --provider api
  ```

## Development

```bash
pnpm install
pnpm test
pnpm dev --help
```
