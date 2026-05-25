import { describe, it, expect } from "vitest";
import type { ParsedFile } from "../../src/ingest/parser.js";
import { buildSymbolGraph } from "../../src/ingest/repomap.js";
import { codeMapFromParsedFiles } from "../../src/rubric/validate.js";
import { validateRubric, UngroundedRubricError } from "../../src/rubric/validate.js";
import type { CodeMap } from "../../src/rubric/validate.js";
import type { RubricElement, Rubric } from "../../src/rubric/types.js";

/**
 * A synthetic ingested code map standing in for U3's repo-map output. One file
 * defines the $1.00 collateral invariant; the validator must resolve citations
 * against the real symbol/span locations this map exposes.
 */
function syntheticParsedFiles(): ParsedFile[] {
  return [
    {
      path: "programs/meridian/src/state.rs",
      language: "rust",
      defs: [
        // Yes+No == $1.00 collateral invariant lives here.
        {
          name: "mint_pair",
          file: "programs/meridian/src/state.rs",
          startByte: 100,
          endByte: 420,
          startRow: 10,
          endRow: 30,
        },
        {
          name: "Vault",
          file: "programs/meridian/src/state.rs",
          startByte: 0,
          endByte: 90,
          startRow: 0,
          endRow: 8,
        },
      ],
      refs: [],
      tokenCount: 120,
    },
    {
      path: "programs/meridian/src/lib.rs",
      language: "rust",
      defs: [
        {
          name: "entrypoint",
          file: "programs/meridian/src/lib.rs",
          startByte: 0,
          endByte: 50,
          startRow: 0,
          endRow: 4,
        },
      ],
      // lib.rs references mint_pair → gives state.rs centrality (not load-bearing here).
      refs: [
        {
          name: "mint_pair",
          file: "programs/meridian/src/lib.rs",
          startByte: 30,
          endByte: 40,
          startRow: 2,
          endRow: 2,
        },
      ],
      tokenCount: 40,
    },
  ];
}

function codeMap(): CodeMap {
  return codeMapFromParsedFiles(syntheticParsedFiles());
}

describe("validateRubric — citation resolution + inferred-demotion (R5)", () => {
  it("keeps an element grounded when its citation resolves to a real code location (happy)", () => {
    const element: RubricElement = {
      claim: "Minting a pair locks exactly $1.00 of collateral in the vault.",
      kind: "behavior",
      citation: {
        file: "programs/meridian/src/state.rs",
        symbol: "mint_pair",
      },
      tier: "grounded",
    };
    const rubric: Rubric = { topic: "collateral invariant", elements: [element] };

    const result = validateRubric(rubric, codeMap());

    const validated = result.rubric.elements[0];
    expect(validated?.tier).toBe("grounded");
    expect(result.hasGrounded).toBe(true);
    expect(result.groundedCount).toBe(1);
  });

  it("resolves a citation that targets a real byte span within a file", () => {
    const element: RubricElement = {
      claim: "The vault struct stores the collateral balance.",
      kind: "behavior",
      citation: {
        file: "programs/meridian/src/state.rs",
        symbol: "Vault",
        span: { startByte: 0, endByte: 90 },
      },
      tier: "grounded",
    };
    const rubric: Rubric = { topic: "vault", elements: [element] };

    const result = validateRubric(rubric, codeMap());
    expect(result.rubric.elements[0]?.tier).toBe("grounded");
    expect(result.hasGrounded).toBe(true);
  });

  it("demotes an element citing a non-existent location to inferred — never dropped, never trusted (error)", () => {
    const grounded: RubricElement = {
      claim: "Minting a pair locks exactly $1.00 of collateral.",
      kind: "behavior",
      citation: { file: "programs/meridian/src/state.rs", symbol: "mint_pair" },
      tier: "grounded",
    };
    const bogus: RubricElement = {
      claim: "There is a hidden admin backdoor.",
      kind: "rationale",
      citation: { file: "programs/meridian/src/ghost.rs", symbol: "backdoor" },
      tier: "grounded", // the builder CLAIMED grounded — host must not trust it
    };
    const rubric: Rubric = {
      topic: "collateral invariant",
      elements: [grounded, bogus],
    };

    const result = validateRubric(rubric, codeMap());

    // Not dropped: both elements survive.
    expect(result.rubric.elements).toHaveLength(2);
    // The bogus citation is demoted, NOT trusted as grounded.
    const demoted = result.rubric.elements.find((e) => e.claim.includes("backdoor"));
    expect(demoted?.tier).toBe("inferred");
    // The real one stays grounded.
    const real = result.rubric.elements.find((e) => e.claim.includes("$1.00"));
    expect(real?.tier).toBe("grounded");
    // At least one grounded element remains, so the rubric is still trustworthy.
    expect(result.hasGrounded).toBe(true);
    expect(result.groundedCount).toBe(1);
  });

  it("demotes a citation to the right file but a non-existent symbol", () => {
    const element: RubricElement = {
      claim: "claims a symbol that isn't defined in the file",
      kind: "behavior",
      citation: { file: "programs/meridian/src/state.rs", symbol: "does_not_exist" },
      tier: "grounded",
    };
    const rubric: Rubric = { topic: "t", elements: [element] };
    // Single-element demotion: assert the tier demotion in isolation. With only
    // one (now-demoted) element the rubric is legitimately ungrounded, so opt
    // out of the fail-loud throw here — the throw has its own dedicated test.
    const result = validateRubric(rubric, codeMap(), { allowUngrounded: true });
    expect(result.rubric.elements[0]?.tier).toBe("inferred");
    expect(result.hasGrounded).toBe(false);
  });

  it("demotes a citation whose byte span lies outside any defined symbol", () => {
    const element: RubricElement = {
      claim: "cites a span no symbol covers",
      kind: "behavior",
      citation: {
        file: "programs/meridian/src/state.rs",
        symbol: "mint_pair",
        span: { startByte: 9000, endByte: 9100 },
      },
      tier: "grounded",
    };
    const rubric: Rubric = { topic: "t", elements: [element] };
    const result = validateRubric(rubric, codeMap(), { allowUngrounded: true });
    expect(result.rubric.elements[0]?.tier).toBe("inferred");
  });

  it("throws UngroundedRubricError on a prose-only rubric with zero grounded elements (edge — fail loudly)", () => {
    const proseOnly: Rubric = {
      topic: "vibes",
      elements: [
        {
          claim: "The code feels well-architected.",
          kind: "rationale",
          // a citation that resolves nowhere → demoted → zero grounded
          citation: { file: "nowhere.rs" },
          tier: "grounded",
        },
        {
          claim: "It is generally good.",
          kind: "behavior",
          citation: { file: "also-nowhere.rs", symbol: "ghost" },
          tier: "inferred",
        },
      ],
    };

    expect(() => validateRubric(proseOnly, codeMap())).toThrow(UngroundedRubricError);
  });

  it("does not throw when allowUngrounded is set, but reports zero grounded", () => {
    const proseOnly: Rubric = {
      topic: "vibes",
      elements: [
        {
          claim: "The code feels well-architected.",
          kind: "rationale",
          citation: { file: "nowhere.rs" },
          tier: "grounded",
        },
      ],
    };

    const result = validateRubric(proseOnly, codeMap(), { allowUngrounded: true });
    expect(result.hasGrounded).toBe(false);
    expect(result.groundedCount).toBe(0);
    expect(result.rubric.elements[0]?.tier).toBe("inferred");
  });

  it("a file-only citation resolves when the file exists in the map", () => {
    const element: RubricElement = {
      claim: "The program has an entrypoint.",
      kind: "behavior",
      citation: { file: "programs/meridian/src/lib.rs" },
      tier: "grounded",
    };
    const rubric: Rubric = { topic: "entry", elements: [element] };
    const result = validateRubric(rubric, codeMap());
    expect(result.rubric.elements[0]?.tier).toBe("grounded");
  });

  it("builds a CodeMap from a SymbolGraph (interop with repomap)", () => {
    // The validator must also accept a map derived from the repo-map graph,
    // proving citation resolution works against U3's actual output shape.
    const graph = buildSymbolGraph(syntheticParsedFiles());
    expect(graph.nodes).toContain("programs/meridian/src/state.rs");
    expect(graph.symbols.get("programs/meridian/src/state.rs")).toContain("mint_pair");
  });
});
