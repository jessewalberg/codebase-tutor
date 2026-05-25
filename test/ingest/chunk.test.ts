import { describe, it, expect } from "vitest";
import { chunkByAstSpans, type AstSpan } from "../../src/ingest/chunk.js";

const SOURCE = [
  "export function alpha() {", // bytes 0..
  "  return 1;",
  "}",
  "",
  "export class Beta {",
  "  method() {",
  "    return 2;",
  "  }",
  "}",
  "",
].join("\n");

/** Hand-built spans as a real parser would emit (function + class boundaries). */
function spans(): AstSpan[] {
  const fnStart = 0;
  const fnEnd = SOURCE.indexOf("}") + 1; // end of alpha()
  const classStart = SOURCE.indexOf("export class Beta");
  const classEnd = SOURCE.length - 1; // trailing newline trimmed by impl
  return [
    { kind: "function", name: "alpha", startByte: fnStart, endByte: fnEnd, startRow: 0, endRow: 2 },
    { kind: "class", name: "Beta", startByte: classStart, endByte: classEnd, startRow: 4, endRow: 8 },
  ];
}

describe("AST-boundary chunking", () => {
  it("splits on provided AST spans, not fixed char windows", () => {
    const chunks = chunkByAstSpans("src/x.ts", SOURCE, spans());
    expect(chunks.length).toBe(2);

    const [first, second] = chunks;
    expect(first?.name).toBe("alpha");
    expect(first?.kind).toBe("function");
    expect(first?.text).toContain("export function alpha()");
    expect(first?.text).toContain("return 1;");
    // the first chunk must NOT bleed into the class body
    expect(first?.text).not.toContain("class Beta");

    expect(second?.name).toBe("Beta");
    expect(second?.kind).toBe("class");
    expect(second?.text).toContain("class Beta");
    expect(second?.text).toContain("method()");
  });

  it("carries file path and byte offsets on each chunk", () => {
    const chunks = chunkByAstSpans("src/x.ts", SOURCE, spans());
    expect(chunks[0]?.file).toBe("src/x.ts");
    expect(chunks[0]?.startByte).toBe(0);
    expect(typeof chunks[0]?.endByte).toBe("number");
  });

  it("degrades to a whole-file chunk when no spans are provided (unparseable)", () => {
    const chunks = chunkByAstSpans("notes.txt", "just some prose\nwith lines", []);
    expect(chunks.length).toBe(1);
    expect(chunks[0]?.kind).toBe("file");
    expect(chunks[0]?.text).toContain("just some prose");
    expect(chunks[0]?.startByte).toBe(0);
  });

  it("does not split a single span into fixed-size windows", () => {
    // a long single function must remain ONE chunk (boundary-driven, not size-driven)
    const longBody = "export function big() {\n" + "  noop();\n".repeat(500) + "}";
    const span: AstSpan = {
      kind: "function",
      name: "big",
      startByte: 0,
      endByte: longBody.length,
      startRow: 0,
      endRow: 501,
    };
    const chunks = chunkByAstSpans("src/big.ts", longBody, [span]);
    expect(chunks.length).toBe(1);
    expect(chunks[0]?.name).toBe("big");
  });
});
