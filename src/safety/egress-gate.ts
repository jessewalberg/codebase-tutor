/**
 * The egress trust boundary (ADR-worthy — see plan Key Technical Decisions).
 *
 * {@link gateProvider} WRAPS an {@link LLMProvider} and returns a new provider
 * that satisfies the same port (Liskov). Every message that flows through the
 * wrapper is:
 *   1. invisible-normalized (zero-width / bidi controls stripped);
 *   2. secret-scanned and REDACTED before any provider call (R19);
 *   3. for untrusted segments, wrapped as datamarked DATA (R18).
 *
 * Corpus/research modules are handed ONLY the wrapped instance. The raw inner
 * adapter is captured in a closure and is never stored as an own property, so a
 * holder of the wrapped provider has no path to reach the un-gated adapter —
 * "no bypass" is structural, not conventional.
 *
 * If no secret scanner is available, construction HARD-REFUSES (throws) rather
 * than ever sending unscanned content.
 */

import type {
  CompleteRequest,
  CompleteResult,
  LLMMessage,
  LLMProvider,
} from "../llm/provider.js";
import type { StructuredResult } from "../llm/structured.js";
import type { ZodType } from "zod";
import { normalizeInvisible, wrapUntrusted } from "./untrusted.js";
import { resolveScanner, type SecretScanner } from "./secret-scan.js";
import { EgressInventory, type EgressCategory, type EgressEvent } from "./egress-inventory.js";

/**
 * A message that optionally carries an untrust marker. Assignable to
 * {@link LLMMessage} (the extra field is optional), so a `GatedMessage[]` is a
 * valid `CompleteRequest.messages`. `true` ⇒ ingested untrusted; `"web"` ⇒
 * web-research (strictest datamarking tier).
 */
export interface GatedMessage extends LLMMessage {
  untrusted?: boolean | "web";
}

export interface GateOptions {
  /** A ready-made scanner (tests inject a fake-backed one). */
  scanner?: SecretScanner;
  /**
   * A factory that resolves the scanner lazily; may throw
   * {@link NoScannerAvailableError} to hard-refuse. Used when the gate owns
   * scanner resolution.
   */
  scannerFactory?: () => SecretScanner;
}

/** The wrapped provider: still an {@link LLMProvider}, plus an egress inventory. */
export type GatedProvider = LLMProvider & {
  readonly inventory: EgressInventory;
};

function categoryOf(m: GatedMessage): EgressCategory {
  if (m.untrusted === "web") return "web-research";
  if (m.untrusted) return "untrusted";
  return "trusted";
}

export function gateProvider(inner: LLMProvider, options: GateOptions): GatedProvider {
  // Resolve the scanner eagerly so a missing scanner hard-refuses at
  // construction, before any content can be sent.
  const scanner: SecretScanner =
    options.scanner ?? (options.scannerFactory ?? resolveScanner)();

  const inventory = new EgressInventory(inner.family);

  /**
   * Process one message: normalize invisibles, redact secrets, and (for
   * untrusted segments) re-wrap the redacted body as datamarked DATA. Returns
   * the gated message plus its egress category.
   */
  async function gateMessage(
    raw: GatedMessage,
  ): Promise<{ message: LLMMessage; category: EgressCategory }> {
    const category = categoryOf(raw);
    const normalized = normalizeInvisible(raw.content);

    // Redact BEFORE anything else leaves the host.
    const scanned = await scanner.scan(normalized);
    let content = scanned.redacted;

    if (category !== "trusted") {
      const tier = category === "web-research" ? "strictest" : "default";
      content = wrapUntrusted(content, { tier }).text;
    }

    return { message: { role: raw.role, content }, category };
  }

  async function gateRequest(
    req: CompleteRequest,
  ): Promise<CompleteRequest> {
    const messages = req.messages as GatedMessage[];
    const gated: LLMMessage[] = [];
    const counts: Record<EgressCategory, number> = {
      trusted: 0,
      untrusted: 0,
      "web-research": 0,
    };

    for (const m of messages) {
      const { message, category } = await gateMessage(m);
      gated.push(message);
      counts[category] += 1;
    }

    // A reusable cacheable prefix is host-authored trusted text, but it still
    // must never carry a secret — scan it too.
    let cacheablePrefix: string | undefined;
    if (req.cacheableSystemPrefix !== undefined) {
      const scanned = await scanner.scan(normalizeInvisible(req.cacheableSystemPrefix));
      cacheablePrefix = scanned.redacted;
      counts.trusted += 1;
    }

    const events: EgressEvent[] = (Object.keys(counts) as EgressCategory[])
      .filter((c) => counts[c] > 0)
      .map((c) => ({ category: c, count: counts[c] }));
    inventory.record(events);

    const out: CompleteRequest = { messages: gated };
    if (req.temperature !== undefined) out.temperature = req.temperature;
    if (req.maxTokens !== undefined) out.maxTokens = req.maxTokens;
    if (cacheablePrefix !== undefined) out.cacheableSystemPrefix = cacheablePrefix;
    return out;
  }

  // The returned object closes over `inner`; it is never an own property, so a
  // holder of the wrapper cannot reach the raw adapter.
  const wrapped: GatedProvider = {
    family: inner.family,
    capabilities: inner.capabilities,
    inventory,

    async complete(req: CompleteRequest): Promise<CompleteResult> {
      return inner.complete(await gateRequest(req));
    },

    async *stream(req: CompleteRequest): AsyncIterable<string> {
      const gatedReq = await gateRequest(req);
      yield* inner.stream(gatedReq);
    },

    async completeStructured<T>(
      schema: ZodType<T>,
      req: CompleteRequest,
    ): Promise<StructuredResult<T>> {
      return inner.completeStructured(schema, await gateRequest(req));
    },
  };

  return wrapped;
}
