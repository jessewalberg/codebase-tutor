import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import type {
  CompleteRequest,
  CompleteResult,
  LLMProvider,
  ProviderCapabilities,
} from "../../src/llm/provider.js";
import type { StructuredResult } from "../../src/llm/structured.js";
import {
  GitleaksScanner,
  type ScannerExec,
  type SecretScanner,
} from "../../src/safety/secret-scan.js";
import { gateProvider } from "../../src/safety/egress-gate.js";
import {
  buildWhyBank,
  type WhyBankInput,
} from "../../src/corpus/why-bank.js";

function execNoSecrets(): ScannerExec {
  return vi.fn(async () => []);
}

/**
 * A provider that echoes back, as why-bank entries, whatever rationale text it
 * was sent — so the test can prove that a redacted secret never reaches the
 * model and therefore never appears in the output. The provider must NOT
 * fabricate secrets it was never given.
 */
class EchoProvider implements LLMProvider {
  readonly family = "anthropic-fake";
  readonly capabilities: ProviderCapabilities = {
    cacheableBlocks: false,
    structuredOutput: true,
  };
  readonly seen: CompleteRequest[] = [];

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    this.seen.push(req);
    return { text: "" };
  }

  async *stream(req: CompleteRequest): AsyncIterable<string> {
    this.seen.push(req);
    yield "";
  }

  async completeStructured<T>(
    schema: z.ZodType<T>,
    req: CompleteRequest,
  ): Promise<StructuredResult<T>> {
    this.seen.push(req);
    // Echo the exact text the model received into a commit-sourced entry.
    const received = req.messages.map((m) => m.content).join("\n");
    const raw = JSON.stringify({
      entries: [
        {
          topic: "settlement",
          rationale: received,
          source: "commit",
        },
      ],
    });
    const value = schema.parse(JSON.parse(raw));
    return { value, raw };
  }

  allSeenText(): string {
    return this.seen.flatMap((r) => r.messages.map((m) => m.content)).join("\n");
  }
}

function gatedEcho(): {
  provider: ReturnType<typeof gateProvider>;
  inner: EchoProvider;
} {
  const inner = new EchoProvider();
  const provider = gateProvider(inner, {
    scanner: new GitleaksScanner(execNoSecrets()),
  });
  return { provider, inner };
}

describe("buildWhyBank — no decision records → inferred (AE4)", () => {
  it("labels every entry 'inferred' when the target has no decision records", async () => {
    // Provider returns rationale with NO source attribution; host must default
    // unattributed entries to `inferred` (never assert them as established fact).
    const inner = new EchoProvider();
    // Override completeStructured for this case: model returns plain rationale.
    const scriptedRaw = JSON.stringify({
      entries: [
        { topic: "settlement boundary", rationale: "Likely chosen for fairness." },
        { topic: "collateral model", rationale: "Probably full collateralization." },
      ],
    });
    const scripted: LLMProvider = {
      family: "anthropic-fake",
      capabilities: { cacheableBlocks: false, structuredOutput: true },
      async complete() {
        return { text: scriptedRaw };
      },
      async *stream() {
        yield scriptedRaw;
      },
      async completeStructured<T>(schema: z.ZodType<T>): Promise<StructuredResult<T>> {
        const value = schema.parse(JSON.parse(scriptedRaw));
        return { value, raw: scriptedRaw };
      },
    };
    void inner; // not used in this case
    const provider = gateProvider(scripted, {
      scanner: new GitleaksScanner(execNoSecrets()),
    });

    const input: WhyBankInput = {
      domain: "on-chain prediction markets",
      topics: ["settlement boundary", "collateral model"],
      decisionRecords: [], // <-- none
    };

    const result = await buildWhyBank(input, { provider });

    expect(result.entries.length).toBeGreaterThan(0);
    // AE4: absent decision records ⇒ every entry is labeled `inferred`.
    for (const e of result.entries) {
      expect(e.source).toBe("inferred");
    }
  });

  it("tags entries 'decision-record' when an ADR is the source", async () => {
    const adrRaw = JSON.stringify({
      entries: [
        {
          topic: "settlement boundary",
          rationale: "ADR-0001 fixes Yes wins at >= strike, not strict >.",
          source: "decision-record",
        },
      ],
    });
    const scripted: LLMProvider = {
      family: "anthropic-fake",
      capabilities: { cacheableBlocks: false, structuredOutput: true },
      async complete() {
        return { text: adrRaw };
      },
      async *stream() {
        yield adrRaw;
      },
      async completeStructured<T>(schema: z.ZodType<T>): Promise<StructuredResult<T>> {
        const value = schema.parse(JSON.parse(adrRaw));
        return { value, raw: adrRaw };
      },
    };
    const provider = gateProvider(scripted, {
      scanner: new GitleaksScanner(execNoSecrets()),
    });

    const input: WhyBankInput = {
      domain: "on-chain prediction markets",
      topics: ["settlement boundary"],
      decisionRecords: [
        { id: "ADR-0001", title: "Settlement boundary", text: "Yes wins at >= strike." },
      ],
    };

    const result = await buildWhyBank(input, { provider });
    expect(result.entries.some((e) => e.source === "decision-record")).toBe(true);
  });
});

describe("buildWhyBank — commit/PR history is redacted before assembly (security)", () => {
  it("redacts a credential in a commit message via scanHistory so it never reaches the why-bank", async () => {
    const SECRET = "AKIA1234567890SECRET";
    const rawHistory = `commit abc123\n    chore: bump deploy key to ${SECRET}\n`;

    // A scanner that flags the AWS-style key in the history (injected fake — no
    // gitleaks binary needed). scanHistory must redact BEFORE assembly.
    const findingExec: ScannerExec = vi.fn(async (content: string) => {
      const idx = content.indexOf(SECRET);
      return idx >= 0 ? [{ match: SECRET, start: idx }] : [];
    });
    const historyScanner: SecretScanner = new GitleaksScanner(findingExec);

    const { provider, inner } = gatedEcho();

    const input: WhyBankInput = {
      domain: "on-chain prediction markets",
      topics: ["settlement"],
      decisionRecords: [],
      rawHistory,
    };

    const result = await buildWhyBank(input, {
      provider,
      historyScanner,
    });

    // The scanner WAS used to redact the history before assembly.
    expect(findingExec).toHaveBeenCalled();

    // The secret never reached the model...
    expect(inner.allSeenText()).not.toContain(SECRET);
    // ...and never appears in any why-bank entry, even though raw history had it.
    const allOut = JSON.stringify(result.entries);
    expect(allOut).not.toContain(SECRET);
    // The history WAS consumed (redacted form is present), proving we didn't
    // simply drop it — we redacted then used it.
    expect(inner.allSeenText()).toContain("‹REDACTED:secret›");
  });

  it("never consumes raw (un-scanned) history when a historyScanner is provided", async () => {
    const SECRET = "ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ012345";
    const rawHistory = `commit deadbeef\n    fix: rotate token ${SECRET}\n`;

    const findingExec: ScannerExec = vi.fn(async (content: string) => {
      const idx = content.indexOf(SECRET);
      return idx >= 0 ? [{ match: SECRET, start: idx }] : [];
    });
    const { provider, inner } = gatedEcho();

    await buildWhyBank(
      {
        domain: "d",
        topics: ["t"],
        decisionRecords: [],
        rawHistory,
      },
      { provider, historyScanner: new GitleaksScanner(findingExec) },
    );

    expect(findingExec).toHaveBeenCalled();
    expect(inner.allSeenText()).not.toContain(SECRET);
  });
});
