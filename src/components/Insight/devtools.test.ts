import { analyseProfile } from "./PerformancePane";
import { formattedLineOf, LineIndex, prettyPrint } from "./prettyPrint";
import { decodeVlq, SourceMap } from "./sourceMap";
import { tokenizeJs, tokenLines } from "./syntax";

describe("source maps", () => {
  it("decodes base64 VLQ fields", () => {
    expect(decodeVlq("AAAA")).toEqual([0, 0, 0, 0]);
    expect(decodeVlq("C")).toEqual([1]);
    expect(decodeVlq("D")).toEqual([-1]);
    expect(decodeVlq("gB")).toEqual([16]);
  });

  it("maps between generated and original positions", () => {
    const map = new SourceMap(
      { version: 3, sources: ["src/app.ts"], sourcesContent: ["a\nb"], mappings: "AAAA;AACA,IAAI" },
      "https://example.com/assets/app.js.map",
    );
    expect(map.sources).toEqual(["https://example.com/assets/src/app.ts"]);
    expect(map.originalPosition(1, 5)).toEqual({ source: 0, line: 1, column: 4 });
    expect(map.originalPosition(1, 2)).toEqual({ source: 0, line: 1, column: 0 });
    expect(map.generatedPosition(0, 1)).toEqual({ line: 1, column: 0 });
    expect(map.mappedLines(0)).toEqual(new Set([0, 1]));
  });
});

describe("pretty printing", () => {
  it("lays out minified code and remembers where each line came from", () => {
    const source = "function f(a){return a+1}var x=f(2);";
    const pretty = prettyPrint(source, "js")!;
    expect(pretty.text.split("\n")).toEqual(["function f(a) {", "  return a + 1", "}", "var x = f(2);"]);
    expect(pretty.lineOffsets).toEqual([0, 14, 24, 25]);
    expect(formattedLineOf(pretty, source.indexOf("a+1"))).toBe(1);
  });

  it("keeps for-loop headers on one line", () => {
    const pretty = prettyPrint("for(var i=0;i<3;i++){x()}", "js")!;
    expect(pretty.text.split("\n")[0]).toBe("for (var i = 0; i < 3; i++) {");
  });

  it("converts offsets and positions", () => {
    const index = new LineIndex("ab\ncd\nef");
    expect(index.position(4)).toEqual({ line: 1, column: 1 });
    expect(index.offset(2, 1)).toBe(7);
  });
});

describe("tokenizer", () => {
  it("tells a regular expression from a division", () => {
    const kinds = (code: string) => tokenizeJs(code).filter((t) => t.kind !== "space").map((t) => t.kind);
    expect(kinds("x = a / b / c")).not.toContain("regex");
    expect(tokenizeJs("x = /ab+c/g.test(s)").find((t) => t.kind === "regex")?.text).toBe("/ab+c/g");
  });

  it("follows template literals through their substitutions", () => {
    const tokens = tokenizeJs("`a${b}c`").map((t) => [t.kind, t.text]);
    expect(tokens).toEqual([
      ["string", "`a${"],
      ["ident", "b"],
      ["string", "}c`"],
    ]);
  });

  it("cuts a block comment across lines", () => {
    const lines = tokenLines("/* a\nb */ x", "js");
    expect(lines).toHaveLength(2);
    expect(lines[1][0]).toMatchObject({ kind: "comment", text: "b */" });
  });
});

describe("CPU profiles", () => {
  it("adds up self and total time and builds flame chart bars", () => {
    const frame = (functionName: string) => ({ functionName, url: "", lineNumber: 0, columnNumber: 0, scriptId: "1" });
    const data = analyseProfile({
      nodes: [
        { id: 1, callFrame: frame("(root)"), children: [2] },
        { id: 2, callFrame: frame("main"), children: [3] },
        { id: 3, callFrame: frame("inner") },
      ],
      startTime: 0,
      endTime: 4000,
      samples: [2, 3, 3, 2],
      timeDeltas: [0, 1000, 1000, 1000],
    });
    expect(data.self.get(2)).toBe(2);
    expect(data.self.get(3)).toBe(2);
    expect(data.total.get(2)).toBe(4);
    const bars = data.bars.map((b) => [b.node.callFrame.functionName, b.depth, b.start, b.end]);
    expect(bars).toContainEqual(["main", 0, 0, 4]);
    expect(bars).toContainEqual(["inner", 1, 1, 3]);
  });
});
