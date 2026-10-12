// Source maps (version 3): what lets the Sources pane show and debug the
// code as it was written — `src/App.tsx` — rather than the bundle the page
// runs. https://sourcemaps.info/spec.html

interface Segment {
  genColumn: number;
  source: number;
  line: number;
  column: number;
}

interface RawMap {
  version?: number;
  file?: string;
  sourceRoot?: string;
  sources?: (string | null)[];
  sourcesContent?: (string | null)[];
  names?: string[];
  mappings?: string;
  sections?: { offset: { line: number; column: number }; map: RawMap }[];
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_VALUE = new Map([...BASE64].map((c, i) => [c, i]));

/** Decodes one segment's base64 VLQ fields. */
export function decodeVlq(segment: string): number[] {
  const values: number[] = [];
  let value = 0;
  let shift = 0;
  for (const c of segment) {
    const digit = BASE64_VALUE.get(c);
    if (digit === undefined) break;
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
    } else {
      values.push(value & 1 ? -(value >>> 1) : value >>> 1);
      value = 0;
      shift = 0;
    }
  }
  return values;
}

function resolveUrl(source: string, base: string): string {
  try {
    return new URL(source, base).href;
  } catch {
    return source;
  }
}

export class SourceMap {
  /** Absolute URLs of the original sources. */
  readonly sources: string[] = [];
  readonly sourcesContent: (string | null)[] = [];
  /** Segments per generated line, ordered by column. */
  private lines: Segment[][] = [];

  constructor(raw: RawMap | string, readonly mapUrl: string) {
    const json: RawMap = typeof raw === "string" ? JSON.parse(raw.replace(/^\)\]\}'[^\n]*\n/, "")) : raw;
    this.add(json, 0, 0);
    for (const line of this.lines) line?.sort((a, b) => a.genColumn - b.genColumn);
  }

  private add(map: RawMap, lineOffset: number, columnOffset: number) {
    if (map.sections) {
      for (const section of map.sections) this.add(section.map, lineOffset + section.offset.line, section.offset.column);
      return;
    }
    const root = map.sourceRoot ? map.sourceRoot.replace(/\/?$/, "/") : "";
    const base = this.sources.length;
    (map.sources ?? []).forEach((source, i) => {
      this.sources.push(resolveUrl(root + (source ?? ""), this.mapUrl));
      this.sourcesContent.push(map.sourcesContent?.[i] ?? null);
    });
    let source = 0;
    let line = 0;
    let column = 0;
    (map.mappings ?? "").split(";").forEach((encodedLine, genLineIndex) => {
      const genLine = genLineIndex + lineOffset;
      let genColumn = genLineIndex === 0 ? columnOffset : 0;
      if (!encodedLine) return;
      for (const encoded of encodedLine.split(",")) {
        const fields = decodeVlq(encoded);
        if (fields.length === 0) continue;
        genColumn += fields[0];
        if (fields.length < 4) continue;
        source += fields[1];
        line += fields[2];
        column += fields[3];
        (this.lines[genLine] ??= []).push({ genColumn, source: base + source, line, column });
      }
    });
  }

  /** Where a generated position came from. */
  originalPosition(line: number, column: number): { source: number; line: number; column: number } | null {
    const segments = this.lines[line];
    if (!segments || segments.length === 0) return null;
    let found: Segment | undefined;
    for (const segment of segments) {
      if (segment.genColumn > column) break;
      found = segment;
    }
    found ??= segments[0];
    return { source: found.source, line: found.line, column: found.column };
  }

  /** The first generated position for an original line — where a
   * breakpoint on that line goes. Looks a few lines further down when the
   * line itself produced no code (a blank line, a lone brace). */
  generatedPosition(source: number, line: number): { line: number; column: number } | null {
    for (let wanted = line; wanted < line + 20; wanted++) {
      let best: { line: number; column: number; originalColumn: number } | null = null;
      for (let genLine = 0; genLine < this.lines.length; genLine++) {
        const segments = this.lines[genLine];
        if (!segments) continue;
        for (const s of segments) {
          if (s.source !== source || s.line !== wanted) continue;
          if (!best || s.column < best.originalColumn || (s.column === best.originalColumn && genLine < best.line)) {
            best = { line: genLine, column: s.genColumn, originalColumn: s.column };
          }
        }
      }
      if (best) return { line: best.line, column: best.column };
    }
    return null;
  }

  /** Original lines that produced any code: where breakpoints can go. */
  mappedLines(source: number): Set<number> {
    const lines = new Set<number>();
    for (const segments of this.lines) {
      if (!segments) continue;
      for (const s of segments) if (s.source === source) lines.add(s.line);
    }
    return lines;
  }
}

/** The source map a script or stylesheet points at, as an absolute URL. */
export function sourceMapUrlOf(sourceMapURL: string, scriptUrl: string): string | null {
  if (!sourceMapURL) return null;
  if (sourceMapURL.startsWith("data:")) return sourceMapURL;
  try {
    return new URL(sourceMapURL, scriptUrl).href;
  } catch {
    return null;
  }
}

/** The text of a `data:` URL. */
export function decodeDataUrl(url: string): string {
  const comma = url.indexOf(",");
  const meta = url.slice(5, comma);
  const data = url.slice(comma + 1);
  if (meta.endsWith(";base64")) {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  return decodeURIComponent(data);
}
