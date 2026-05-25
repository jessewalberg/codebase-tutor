/**
 * Domain inference (R2).
 *
 * Infers the target codebase's *domain* (what problem space it lives in) from
 * its README, dependency list, and code signals — then, when the model's
 * confidence is weak, asks the learner to confirm before the rest of the
 * pipeline commits to a wrong frame.
 *
 * SECURITY: this module never imports a vendor SDK and never constructs a raw
 * adapter. It receives an already-gated {@link LLMProvider} (the U4 egress gate
 * wraps the builder before any corpus module sees it), so every signal it sends
 * is secret-scanned + redacted in trusted code before egress. The README/dep/
 * code text is host-authored *trusted* context here (it has already passed the
 * gate's scan); untrusted web content is handled separately in `research.ts`.
 */

import { z } from "zod";
import type { LLMProvider } from "../llm/provider.js";

/** The raw signals fed to inference — already ingested, not re-parsed here. */
export interface DomainInput {
  /** README text (may omit the domain entirely — the weak-signal case). */
  readme: string;
  /** Declared dependencies (package names), a strong domain tell. */
  dependencies: string[];
  /** Salient symbol names from the repo-map (e.g. `mintPair`, `settleMarket`). */
  codeSignals: string[];
}

/** The inferred domain descriptor returned to the rest of the pipeline. */
export interface DomainDescriptor {
  /** A short natural-language description of the problem space. */
  domain: string;
  /** Model confidence in [0, 1]; below the threshold triggers confirmation. */
  confidence: number;
  /** The signals the inference leaned on (for explainability). */
  signals: string[];
}

/**
 * The learner-confirmation seam. Production wraps an `@inquirer/prompts`
 * confirm/select; tests inject a fake so no prompt is rendered. Returns whether
 * the inferred domain was accepted and (if corrected) the learner's domain.
 */
export type ConfirmDomain = (descriptor: DomainDescriptor) => Promise<{
  confirmed: boolean;
  /** The domain to proceed with (the inferred one if confirmed, else the override). */
  domain: string;
}>;

export interface InferDomainDeps {
  /** A GATED provider (the only egress path) — never a raw adapter. */
  provider: LLMProvider;
  /** Learner-confirmation callback; defaults to an interactive prompt. */
  confirm?: ConfirmDomain;
  /** Confidence below this triggers a learner confirmation. Default 0.7. */
  confidenceThreshold?: number;
}

const DEFAULT_CONFIDENCE_THRESHOLD = 0.7;

/** The structured-output contract the builder model must satisfy. */
const domainSchema = z.object({
  domain: z.string().min(1),
  confidence: z.number().min(0).max(1),
  signals: z.array(z.string()),
});

const SYSTEM_PROMPT = [
  "You analyze a software codebase to infer its DOMAIN — the real-world problem",
  "space it serves (e.g. 'on-chain prediction markets', 'spaced-repetition study",
  "tooling'). Weigh dependencies and code symbols heavily; a README may omit the",
  "domain. Return JSON: { domain, confidence (0..1), signals[] }. Set confidence",
  "low when the README is sparse and you are inferring from deps/code alone.",
].join("\n");

function buildUserMessage(input: DomainInput): string {
  return [
    "README:",
    input.readme,
    "",
    "Dependencies:",
    input.dependencies.join(", "),
    "",
    "Code signals (symbol names):",
    input.codeSignals.join(", "),
  ].join("\n");
}

/**
 * The default confirmation: an interactive `@inquirer/prompts` confirm. Lazily
 * imported so tests (which always inject a fake) never load the prompt module.
 */
const defaultConfirm: ConfirmDomain = async (descriptor) => {
  const { confirm, input } = await import("@inquirer/prompts");
  const accepted = await confirm({
    message: `Inferred domain: "${descriptor.domain}" (confidence ${descriptor.confidence.toFixed(
      2,
    )}). Is this right?`,
  });
  if (accepted) return { confirmed: true, domain: descriptor.domain };
  const corrected = await input({ message: "Describe the domain in your own words:" });
  return { confirmed: false, domain: corrected };
};

/**
 * Infer the target's domain. When confidence < threshold, the learner is asked
 * to confirm (or correct) before the result is returned (R2 weak-signal path).
 */
export async function inferDomain(
  input: DomainInput,
  deps: InferDomainDeps,
): Promise<DomainDescriptor> {
  const confirm = deps.confirm ?? defaultConfirm;
  const threshold = deps.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;

  const { value } = await deps.provider.completeStructured(domainSchema, {
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: buildUserMessage(input) },
    ],
    temperature: 0,
  });

  const inferred: DomainDescriptor = {
    domain: value.domain,
    confidence: value.confidence,
    signals: value.signals,
  };

  if (inferred.confidence >= threshold) {
    return inferred;
  }

  // Weak signal: the learner must confirm (or correct) before we proceed.
  const decision = await confirm(inferred);
  return { ...inferred, domain: decision.domain };
}
