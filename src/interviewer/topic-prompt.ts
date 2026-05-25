/**
 * Closed-book question phrasing — file path + concept/system/plumbing together.
 *
 * Topic ids stay stable (expedition stop `file` or `concept:…` keys). Questions
 * name the artifact (path) AND ask for domain concepts, data/control flow, and
 * how the piece fits the wider system — not "what is this file" in isolation.
 */

import type { ExpeditionStop } from "../ingest/expedition-order.js";

/** Domain + industry framing carried from the onboarded corpus. */
export interface TopicPromptContext {
  /** Inferred domain (e.g. "on-chain prediction markets"). */
  domain?: string;
  /** Short industry-research summary, when available. */
  industrySummary?: string;
}

function domainPhrase(ctx: TopicPromptContext | undefined): string {
  const d = ctx?.domain?.trim();
  return d && d.length > 0 ? d : "this problem domain";
}

function symbolClause(stop: ExpeditionStop | undefined): string {
  if (stop === undefined || stop.symbols.length === 0) return "";
  return ` (symbols: ${stop.symbols.join(", ")})`;
}

function industryClause(ctx: TopicPromptContext | undefined): string {
  const industry = ctx?.industrySummary?.trim();
  if (industry === undefined || industry.length === 0) return "";
  return ` (Industry: ${industry})`;
}

/**
 * Format the closed-book question for a topic. Always anchors on the topic id
 * (file path or concept key) and layers domain/system/plumbing asks by stop kind.
 */
export function formatClosedBookQuestion(
  topicId: string,
  stop: ExpeditionStop | undefined,
  ctx?: TopicPromptContext,
): string {
  const domain = domainPhrase(ctx);
  const symbols = symbolClause(stop);
  const industry = industryClause(ctx);

  if (topicId.startsWith("concept:")) {
    const term = topicId.slice("concept:".length);
    return (
      `Explain the domain concept "${term}" cold — what it means in ${domain}, ` +
      `why it matters for this kind of system, and how this codebase applies it${industry}?`
    );
  }

  const path = topicId;

  if (stop?.reason === "foundational-doc") {
    return (
      `Explain ${path}${symbols} cold — how this doc frames ${domain}, ` +
      `what architectural choices it establishes, and how the rest of the system builds on them${industry}?`
    );
  }

  if (stop?.reason === "domain-concept") {
    return (
      `Explain ${path}${symbols} cold — the domain concept it implements in ${domain}, ` +
      `how it connects to neighboring parts of the system, and why it is built this way${industry}?`
    );
  }

  if (stop?.reason === "plumbing") {
    return (
      `Explain ${path}${symbols} cold — what plumbing or cross-cutting role it plays, ` +
      `how data or control flows through it, and why the system needs it?`
    );
  }

  if (stop?.reason === "implementation") {
    return (
      `Explain ${path}${symbols} cold — what it does, how it fits into the wider ` +
      `${domain} system, and why it is implemented this way?`
    );
  }

  // Doc/code stop without reason metadata, or unknown reason.
  return (
    `Explain ${path}${symbols} cold — what it does in this ${domain} codebase, ` +
    `how it connects to the rest of the system, and why?`
  );
}
