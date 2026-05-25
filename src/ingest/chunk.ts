import type { SpanKind } from "./parser.js";

/**
 * AST-boundary chunking.
 *
 * Chunks are cut on the spans a parser reports (function/class/method/...),
 * NOT on fixed character windows. This keeps each chunk a semantically whole
 * unit so corpus generation and citations land on real code boundaries. A long
 * function stays ONE chunk; a short file with several definitions becomes
 * several chunks.
 */

/** A span emitted by the parser (or hand-built in tests). */
export interface AstSpan {
  kind: SpanKind;
  name: string;
  startByte: number;
  endByte: number;
  startRow: number;
  endRow: number;
}

/** A chunk of source cut on an AST boundary. */
export interface Chunk {
  file: string;
  kind: SpanKind;
  name: string;
  text: string;
  startByte: number;
  endByte: number;
  startRow: number;
  endRow: number;
}

/**
 * Cut `source` into chunks at the provided AST spans. Spans are taken at face
 * value (the parser owns boundary detection); this function only slices and
 * carries metadata. When no spans are provided — an unparseable file or a file
 * with no recognized grammar — it degrades to a single whole-file chunk rather
 * than throwing.
 */
export function chunkByAstSpans(file: string, source: string, spans: AstSpan[]): Chunk[] {
  if (spans.length === 0) {
    return [
      {
        file,
        kind: "file",
        name: file,
        text: source,
        startByte: 0,
        endByte: source.length,
        startRow: 0,
        endRow: countRows(source),
      },
    ];
  }

  // Sort by start so chunk order matches source order; clamp to source bounds.
  const ordered = [...spans].sort((a, b) => a.startByte - b.startByte);
  return ordered.map((span) => {
    const start = clamp(span.startByte, 0, source.length);
    const end = clamp(span.endByte, start, source.length);
    return {
      file,
      kind: span.kind,
      name: span.name,
      text: source.slice(start, end),
      startByte: start,
      endByte: end,
      startRow: span.startRow,
      endRow: span.endRow,
    };
  });
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function countRows(source: string): number {
  if (source.length === 0) return 0;
  let rows = 0;
  for (const ch of source) if (ch === "\n") rows++;
  return rows;
}
