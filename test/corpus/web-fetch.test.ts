import { describe, it, expect, vi } from "vitest";
import {
  buildIndustrySearchQuery,
  createIndustryWebFetch,
  isPublicHttpsUrl,
  isWebResearchEnabled,
} from "../../src/corpus/web-fetch.js";
import type { DomainDescriptor } from "../../src/corpus/domain.js";

const DOMAIN: DomainDescriptor = {
  domain: "on-chain binary prediction markets",
  confidence: 0.9,
  signals: ["@solana/web3.js", "settleMarket"],
};

describe("buildIndustrySearchQuery", () => {
  it("combines domain with dep/signal hints", () => {
    expect(buildIndustrySearchQuery(DOMAIN)).toContain("on-chain binary prediction markets");
    expect(buildIndustrySearchQuery(DOMAIN)).toMatch(/solana|web3/i);
  });
});

describe("isPublicHttpsUrl", () => {
  it("allows public https URLs", () => {
    expect(isPublicHttpsUrl("https://en.wikipedia.org/wiki/Foo")).toBe(true);
  });

  it("rejects non-https and private targets", () => {
    expect(isPublicHttpsUrl("http://example.com")).toBe(false);
    expect(isPublicHttpsUrl("https://localhost/")).toBe(false);
    expect(isPublicHttpsUrl("https://127.0.0.1/")).toBe(false);
    expect(isPublicHttpsUrl("https://192.168.0.1/")).toBe(false);
    expect(isPublicHttpsUrl("https://10.0.0.1/")).toBe(false);
  });
});

describe("createIndustryWebFetch", () => {
  it("fetches Wikipedia extracts for the domain query", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("action=opensearch")) {
        return new Response(
          JSON.stringify([
            DOMAIN.domain,
            ["Prediction market"],
            ["..."],
            ["https://en.wikipedia.org/wiki/Prediction_market"],
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("action=query") && url.includes("prop=extracts")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "42": {
                  extract:
                    "A prediction market is a market where people trade on outcomes.",
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("duckduckgo.com/html")) {
        return new Response("<html></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return new Response("not found", { status: 404 });
    });

    const fetchFn = createIndustryWebFetch({ fetchImpl });
    const pages = await fetchFn(DOMAIN);

    expect(pages).toHaveLength(1);
    expect(pages[0]!.url).toContain("wikipedia.org");
    expect(pages[0]!.text).toMatch(/prediction market/i);
  });

  it("supplements with DuckDuckGo results when Wikipedia is sparse", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("wikipedia.org")) {
        return new Response(JSON.stringify(["q", [], [], []]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("duckduckgo.com/html")) {
        return new Response(
          `<a class="result__a" href="https://duckduckgo.com/l/?uddg=${encodeURIComponent("https://example.com/industry")}">Example</a>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url === "https://example.com/industry") {
        return new Response(
          "<html><body><p>" +
            "Industry overview text about prediction markets and collateral. ".repeat(20) +
            "</p></body></html>",
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      return new Response("not found", { status: 404 });
    });

    const fetchFn = createIndustryWebFetch({ fetchImpl, maxPages: 2 });
    const pages = await fetchFn(DOMAIN);

    expect(pages.length).toBeGreaterThan(0);
    expect(pages.some((p) => p.url.includes("example.com"))).toBe(true);
  });
});

describe("isWebResearchEnabled", () => {
  it("defaults to enabled unless TUTOR_WEB_RESEARCH disables it", () => {
    expect(isWebResearchEnabled({})).toBe(true);
    expect(isWebResearchEnabled({ TUTOR_WEB_RESEARCH: "0" })).toBe(false);
    expect(isWebResearchEnabled({ TUTOR_WEB_RESEARCH: "false" })).toBe(false);
  });
});
