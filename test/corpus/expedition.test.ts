import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import type {
  CompleteRequest,
  CompleteResult,
  LLMProvider,
  ProviderCapabilities,
} from "../../src/llm/provider.js";
import type { StructuredResult } from "../../src/llm/structured.js";
import { GitleaksScanner, type ScannerExec } from "../../src/safety/secret-scan.js";
import { gateProvider } from "../../src/safety/egress-gate.js";
import type { ExpeditionStop } from "../../src/ingest/expedition-order.js";
import {
  buildExpedition,
  type ExpeditionTopicInput,
} from "../../src/corpus/expedition.js";

/** A scanner exec that flags nothing — keeps the gate constructable offline. */
function execNoSecrets(): ScannerExec {
  return vi.fn(async () => []);
}

/**
 * A provider whose completeStructured replays a queue of fixed JSON strings —
 * one per topic, in order. Each is re-validated against the requested schema so
 * the test exercises the same coercion path production uses.
 */
class ScriptedProvider implements LLMProvider {
  readonly family = "anthropic-fake";
  readonly capabilities: ProviderCapabilities = {
    cacheableBlocks: false,
    structuredOutput: true,
  };
  readonly seen: CompleteRequest[] = [];
  private readonly queue: string[];

  constructor(rawByCall: string[]) {
    this.queue = [...rawByCall];
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    this.seen.push(req);
    return { text: this.queue.shift() ?? "" };
  }

  async *stream(req: CompleteRequest): AsyncIterable<string> {
    this.seen.push(req);
    yield this.queue.shift() ?? "";
  }

  async completeStructured<T>(
    schema: z.ZodType<T>,
    req: CompleteRequest,
  ): Promise<StructuredResult<T>> {
    this.seen.push(req);
    const raw = this.queue.shift();
    if (raw === undefined) throw new Error("ScriptedProvider: queue exhausted");
    const value = schema.parse(JSON.parse(raw));
    return { value, raw };
  }

  allSeenText(): string {
    return this.seen.flatMap((r) => r.messages.map((m) => m.content)).join("\n");
  }
}

function gated(rawByCall: string[]): {
  provider: ReturnType<typeof gateProvider>;
  inner: ScriptedProvider;
} {
  const inner = new ScriptedProvider(rawByCall);
  const provider = gateProvider(inner, {
    scanner: new GitleaksScanner(execNoSecrets()),
  });
  return { provider, inner };
}

/** U3 supplies the ordering; expedition consumes it verbatim. */
const ORDERED: ExpeditionStop[] = [
  {
    kind: "doc",
    file: "docs/ARCHITECTURE.md",
    symbols: ["invariant"],
    reason: "foundational-doc",
    priority: 1004,
  },
  {
    kind: "code",
    file: "programs/meridian/src/mint.rs",
    symbols: ["mintPair"],
    reason: "domain-concept",
    priority: 575,
  },
  {
    kind: "code",
    file: "src/util/log.ts",
    symbols: ["logger"],
    reason: "plumbing",
    priority: 40,
  },
];

describe("buildExpedition — narrative follows U3's ordering (integration)", () => {
  it("emits one topic per provided stop, in the SAME order, without re-sorting", async () => {
    const { provider } = gated([
      JSON.stringify({
        narrative: "The $1 invariant frames the whole protocol.",
        drift: false,
      }),
      JSON.stringify({
        narrative: "mintPair mints a Yes+No pair against $1 of collateral.",
        drift: false,
      }),
      JSON.stringify({ narrative: "A logger; pure plumbing.", drift: false }),
    ]);

    const inputs: ExpeditionTopicInput[] = ORDERED.map((stop) => ({
      stop,
      codeExcerpt: `code for ${stop.file}`,
    }));

    const result = await buildExpedition(inputs, { provider });

    // One narrative topic per stop.
    expect(result.length).toBe(ORDERED.length);
    // The order is byte-for-byte the order U3 handed us — NOT re-derived here.
    expect(result.map((t) => t.file)).toEqual([
      "docs/ARCHITECTURE.md",
      "programs/meridian/src/mint.rs",
      "src/util/log.ts",
    ]);
    // The pedagogical reason from U3 is carried through (domain concept before
    // plumbing) — proving we didn't re-rank by centrality.
    expect(result.map((t) => t.reason)).toEqual([
      "foundational-doc",
      "domain-concept",
      "plumbing",
    ]);
  });

  it("does not re-sort even when stops arrive in a non-priority order", async () => {
    // Hand the stops in REVERSED (plumbing first) order on purpose.
    const reversed = [...ORDERED].reverse();
    const { provider } = gated(
      reversed.map((s) =>
        JSON.stringify({ narrative: `narrative for ${s.file}`, drift: false }),
      ),
    );

    const result = await buildExpedition(
      reversed.map((stop) => ({ stop, codeExcerpt: "x" })),
      { provider },
    );

    // U3 owns ordering; we preserve whatever order we were given.
    expect(result.map((t) => t.file)).toEqual(reversed.map((s) => s.file));
  });
});

describe("buildExpedition — doc/code conflict teaches the code (AE2)", () => {
  it("teaches the CODE's behavior and flags drift when a doc claims X but code does Y", async () => {
    // The doc claims Yes wins on a strict `>`; the code uses `>=` (ADR-0001).
    const conflictStop: ExpeditionStop = {
      kind: "code",
      file: "programs/meridian/src/settle.rs",
      symbols: ["settleMarket"],
      reason: "domain-concept",
      priority: 560,
    };

    const { provider } = gated([
      JSON.stringify({
        // The builder, told code is ground truth, teaches `>=` and flags drift.
        narrative:
          "Yes resolves the winner when the close is >= the strike (settleMarket). " +
          "The doc's strict-greater-than wording is stale.",
        drift: true,
        driftNote:
          "Doc says Yes wins only when close > strike; code resolves on close >= strike.",
      }),
    ]);

    const input: ExpeditionTopicInput = {
      stop: conflictStop,
      codeExcerpt: "if close >= strike { resolve Yes }",
      docClaim: "Yes wins only when the close is strictly greater than the strike.",
    };

    const [topic] = await buildExpedition([input], { provider });

    expect(topic).toBeDefined();
    expect(topic!.drift).toBe(true);
    expect(topic!.driftNote).toBeDefined();
    expect(topic!.driftNote!.length).toBeGreaterThan(0);
    // Teaches the CODE behavior (>=), not the doc's strict >.
    expect(topic!.narrative).toContain(">=");
  });

  it("does not flag drift when doc and code agree", async () => {
    const { provider } = gated([
      JSON.stringify({
        narrative: "mintPair mints a Yes+No pair backed by exactly $1.",
        drift: false,
      }),
    ]);

    const [topic] = await buildExpedition(
      [
        {
          stop: ORDERED[1]!,
          codeExcerpt: "mint exactly $1 of collateral",
          docClaim: "Each pair is backed by exactly $1 of collateral.",
        },
      ],
      { provider },
    );

    expect(topic!.drift).toBe(false);
    expect(topic!.driftNote).toBeUndefined();
  });
});
