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

## Requirements

- Node ≥ 22 (developed on 24)
- `gitleaks` on PATH recommended for secret scanning (falls back to `secretlint`)
- Two LLM API keys via environment: `ANTHROPIC_API_KEY` (builder), `OPENAI_API_KEY` (grader)

## Development

```bash
pnpm install
pnpm test
pnpm dev -- --help
```
