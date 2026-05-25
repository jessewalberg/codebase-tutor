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
import {
  inferDomain,
  type ConfirmDomain,
  type DomainInput,
} from "../../src/corpus/domain.js";

/** A scanner exec that flags nothing — keeps the gate constructable offline. */
function execNoSecrets(): ScannerExec {
  return vi.fn(async () => []);
}

/** A provider whose completeStructured returns a fixed JSON descriptor. */
class StubProvider implements LLMProvider {
  readonly family = "anthropic-fake";
  readonly capabilities: ProviderCapabilities = {
    cacheableBlocks: false,
    structuredOutput: true,
  };
  readonly seen: CompleteRequest[] = [];

  constructor(private readonly raw: string) {}

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    this.seen.push(req);
    return { text: this.raw };
  }

  async *stream(req: CompleteRequest): AsyncIterable<string> {
    this.seen.push(req);
    yield this.raw;
  }

  async completeStructured<T>(
    schema: z.ZodType<T>,
    req: CompleteRequest,
  ): Promise<StructuredResult<T>> {
    this.seen.push(req);
    const value = schema.parse(JSON.parse(this.raw));
    return { value, raw: this.raw };
  }
}

function gatedStub(raw: string): {
  provider: ReturnType<typeof gateProvider>;
  inner: StubProvider;
} {
  const inner = new StubProvider(raw);
  const provider = gateProvider(inner, {
    scanner: new GitleaksScanner(execNoSecrets()),
  });
  return { provider, inner };
}

const WEAK_INPUT: DomainInput = {
  readme: "# tool\n\nA command line helper. Run it.",
  dependencies: ["@solana/web3.js", "@coral-xyz/anchor", "ts-fsrs"],
  codeSignals: ["mintPair", "settleMarket", "redeemWinner"],
};

const STRONG_INPUT: DomainInput = {
  readme:
    "# Meridian\n\nNon-custodial 0DTE binary outcome markets on MAG7 closing " +
    "prices — fully on-chain on Solana, fully collateralized $1.00 Yes+No invariant.",
  dependencies: ["@solana/web3.js", "@anchor-lang/core"],
  codeSignals: ["mintPair", "settleMarket"],
};

describe("inferDomain — weak-signal path (AE5)", () => {
  it("infers a domain from deps/code when the README omits it, then asks the learner to confirm", async () => {
    const { provider } = gatedStub(
      JSON.stringify({
        domain: "on-chain binary prediction markets on Solana",
        confidence: 0.4,
        signals: ["@solana/web3.js dependency", "settleMarket symbol"],
      }),
    );
    const confirm = vi.fn<ConfirmDomain>(async () => ({
      confirmed: true,
      domain: "on-chain binary prediction markets on Solana",
    }));

    const result = await inferDomain(WEAK_INPUT, {
      provider,
      confirm,
      confidenceThreshold: 0.7,
    });

    // Low confidence (0.4 < 0.7) MUST trigger the learner confirmation.
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        domain: "on-chain binary prediction markets on Solana",
        confidence: 0.4,
      }),
    );
    expect(result.domain).toBe("on-chain binary prediction markets on Solana");
    expect(result.confidence).toBe(0.4);
    expect(result.signals.length).toBeGreaterThan(0);
  });

  it("adopts a learner-corrected domain when they override the inference", async () => {
    const { provider } = gatedStub(
      JSON.stringify({
        domain: "generic CLI tool",
        confidence: 0.3,
        signals: ["sparse readme"],
      }),
    );
    const confirm = vi.fn<ConfirmDomain>(async () => ({
      confirmed: false,
      domain: "spaced-repetition study tooling",
    }));

    const result = await inferDomain(WEAK_INPUT, {
      provider,
      confirm,
      confidenceThreshold: 0.7,
    });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(result.domain).toBe("spaced-repetition study tooling");
  });
});

describe("inferDomain — high-confidence path", () => {
  it("does NOT invoke the confirm callback when the domain is clearly stated", async () => {
    const { provider } = gatedStub(
      JSON.stringify({
        domain:
          "non-custodial on-chain 0DTE binary outcome markets on Solana (MAG7 closes)",
        confidence: 0.95,
        signals: [
          "README states the domain explicitly",
          "$1.00 Yes+No invariant",
        ],
      }),
    );
    const confirm = vi.fn<ConfirmDomain>(async () => ({
      confirmed: true,
      domain: "unused",
    }));

    const result = await inferDomain(STRONG_INPUT, {
      provider,
      confirm,
      confidenceThreshold: 0.7,
    });

    expect(confirm).not.toHaveBeenCalled();
    expect(result.confidence).toBe(0.95);
    expect(result.domain).toContain("Solana");
  });
});

describe("inferDomain — provider routing", () => {
  it("sends README/dep/code signals through the provided (gated) provider only", async () => {
    const { provider, inner } = gatedStub(
      JSON.stringify({
        domain: "on-chain prediction markets",
        confidence: 0.9,
        signals: ["deps"],
      }),
    );
    const confirm = vi.fn<ConfirmDomain>(async () => ({
      confirmed: true,
      domain: "x",
    }));

    await inferDomain(WEAK_INPUT, { provider, confirm, confidenceThreshold: 0.7 });

    // The only path to a model call is the gated provider we passed in.
    expect(inner.seen.length).toBe(1);
    // README/dep/code signals must reach the model so it can reason about them.
    const sent = inner.seen[0]!.messages.map((m) => m.content).join("\n");
    expect(sent).toContain("settleMarket");
  });
});
