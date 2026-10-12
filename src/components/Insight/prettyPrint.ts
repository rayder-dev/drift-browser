import { tokenizeCss, tokenizeJs, type Language, type Token } from "./syntax";

// The `{}` button: lays minified code out one statement per line, and keeps
// track of where each new line came from, so breakpoints set in the
// formatted text land on the right spot of the code the page actually runs
// and a pause there shows on the right formatted line.

export interface Pretty {
  text: string;
  /** For each line of `text`: the offset in the original source of the
   * first token on it. Non-decreasing. */
  lineOffsets: number[];
}

/** Line/column <-> offset conversion for one text. */
export class LineIndex {
  private starts: number[] = [0];

  constructor(text: string) {
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) this.starts.push(i + 1);
  }

  get lineCount(): number {
    return this.starts.length;
  }

  position(offset: number): { line: number; column: number } {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, column: offset - this.starts[lo] };
  }

  offset(line: number, column: number): number {
    return (this.starts[Math.min(line, this.starts.length - 1)] ?? 0) + column;
  }
}

/** The formatted line an original offset falls on. */
export function formattedLineOf(pretty: Pretty, originalOffset: number): number {
  const offsets = pretty.lineOffsets;
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= originalOffset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Whether code looks minified enough to offer formatting for it. */
export function looksMinified(text: string): boolean {
  if (text.length < 2000) return false;
  const lines = text.split("\n", 200);
  const long = lines.filter((l) => l.length > 500).length;
  return long > 0 && (long / lines.length > 0.1 || lines.length < 5);
}

class Writer {
  lines: string[] = [];
  offsets: number[] = [];
  private line = "";
  private lineOffset = -1;
  indent = 0;

  write(text: string, offset: number) {
    if (this.lineOffset < 0) {
      this.lineOffset = offset;
      this.line = "  ".repeat(Math.max(0, this.indent));
    }
    this.line += text;
  }

  space() {
    if (this.lineOffset >= 0 && !this.line.endsWith(" ")) this.line += " ";
  }

  newline() {
    if (this.lineOffset < 0) return;
    this.lines.push(this.line.trimEnd());
    this.offsets.push(this.lineOffset);
    this.line = "";
    this.lineOffset = -1;
  }

  get atLineStart(): boolean {
    return this.lineOffset < 0;
  }

  finish(): Pretty {
    this.newline();
    if (this.lines.length === 0) return { text: "", lineOffsets: [0] };
    return { text: this.lines.join("\n"), lineOffsets: this.offsets };
  }
}

const SPACED_KEYWORDS = new Set([
  "if", "for", "while", "switch", "catch", "return", "typeof", "var", "let", "const", "new", "else", "do", "try",
  "case", "throw", "in", "of", "instanceof", "await", "async", "yield", "delete", "void", "class", "extends",
  "export", "import", "from", "as", "function", "finally", "default", "static", "get", "set",
]);

const STAYS_ON_LINE_AFTER_BRACE = new Set([")", ",", ";", ".", "?.", "]", "else", "catch", "finally", "while"]);

function isOperand(t: Token | undefined): boolean {
  if (!t) return false;
  if (t.kind === "ident" || t.kind === "number" || t.kind === "string" || t.kind === "regex") return true;
  if (t.kind === "keyword") return t.text === "this" || t.text === "null" || t.text === "true" || t.text === "false" || t.text === "undefined" || t.text === "super";
  return t.kind === "punct" && (t.text === ")" || t.text === "]" || t.text === "}");
}

function formatJs(src: string): Pretty {
  const tokens = tokenizeJs(src).filter((t) => t.kind !== "space" && t.kind !== "newline");
  const w = new Writer();
  // What each open bracket is: a block/object `{`, a call/group `(` — with
  // whether it is a `for (…)` header, where `;` does not end a line — or `[`.
  const stack: { char: string; forHeader: boolean }[] = [];
  let ternary = 0;
  let prev: Token | undefined;
  let prevPrev: Token | undefined;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const next = tokens[i + 1];
    const text = t.text;

    if (t.kind === "comment") {
      if (text.startsWith("//")) {
        if (!w.atLineStart) w.space();
        w.write(text, t.start);
        w.newline();
      } else {
        if (!w.atLineStart) w.space();
        w.write(text, t.start);
        w.space();
      }
      continue;
    }

    if (t.kind === "punct") {
      if (text === "{") {
        if (!w.atLineStart && prev && prev.text !== "(" && prev.text !== "[") w.space();
        w.write("{", t.start);
        stack.push({ char: "{", forHeader: false });
        if (next && next.text === "}") {
          // `{}` stays as it is.
          w.write("}", next.start);
          stack.pop();
          i++;
          prevPrev = t;
          prev = next;
          const after = tokens[i + 1];
          if (after && !STAYS_ON_LINE_AFTER_BRACE.has(after.text) && !(after.kind === "op")) w.newline();
          continue;
        }
        w.indent++;
        w.newline();
      } else if (text === "}") {
        w.newline();
        w.indent = Math.max(0, w.indent - 1);
        stack.pop();
        w.write("}", t.start);
        if (next && STAYS_ON_LINE_AFTER_BRACE.has(next.text)) {
          if (next.kind === "keyword") w.space();
        } else if (!(next && next.kind === "op")) {
          w.newline();
        }
      } else if (text === "(" || text === "[") {
        const callLike = prev && (isOperand(prev) || prev.text === "?.") && !(prev.kind === "keyword" && SPACED_KEYWORDS.has(prev.text));
        if (!w.atLineStart && prev && !callLike && prev.text !== "(" && prev.text !== "[" && prev.text !== "." && prev.text !== "!" && prev.text !== "...") {
          if (prev.kind === "keyword" || prev.kind === "op" || prev.text === ",") w.space();
        }
        w.write(text, t.start);
        stack.push({ char: text, forHeader: text === "(" && prev?.text === "for" });
      } else if (text === ")" || text === "]") {
        stack.pop();
        w.write(text, t.start);
        // `if (x) y;` keeps going on the same line; a space separates them.
        if (next && (next.kind === "ident" || next.kind === "keyword" || next.kind === "string" || next.kind === "number")) w.space();
      } else if (text === ";") {
        w.write(";", t.start);
        const top = stack[stack.length - 1];
        if (top && top.forHeader) w.space();
        else w.newline();
      } else if (text === ",") {
        w.write(",", t.start);
        const top = stack[stack.length - 1];
        if (top && top.char === "{") w.newline();
        else w.space();
      } else if (text === ".") {
        w.write(".", t.start);
      }
    } else if (t.kind === "op") {
      if (text === "?.") {
        w.write("?.", t.start);
      } else if (text === "++" || text === "--") {
        if (!isOperand(prev) && !w.atLineStart) w.space();
        w.write(text, t.start);
        if (isOperand(prev) && next && (next.kind === "ident" || next.kind === "keyword")) w.space();
      } else if (text === "!" || text === "~" || text === "...") {
        if (!w.atLineStart && prev && prev.text !== "(" && prev.text !== "[" && prev.text !== "!" && prev.text !== "...") w.space();
        w.write(text, t.start);
      } else if ((text === "+" || text === "-") && !isOperand(prev)) {
        // Unary: `-1`, `x = +y`.
        if (!w.atLineStart && prev && prev.text !== "(" && prev.text !== "[") w.space();
        w.write(text, t.start);
      } else if (text === ":") {
        if (ternary > 0) {
          ternary--;
          w.space();
          w.write(":", t.start);
          w.space();
        } else {
          w.write(":", t.start);
          w.space();
        }
      } else {
        if (text === "?") ternary++;
        w.space();
        w.write(text, t.start);
        w.space();
      }
    } else {
      // Words, numbers, strings, regular expressions.
      if (!w.atLineStart && prev) {
        const glued = prev.text === "(" || prev.text === "[" || prev.text === "." || prev.text === "?." || prev.text === "!" || prev.text === "~" || prev.text === "..." ||
          ((prev.text === "+" || prev.text === "-") && !isOperand(prevPrev)) ||
          ((prev.text === "++" || prev.text === "--") && !isOperand(prevPrev));
        if (!glued) w.space();
      }
      w.write(text, t.start);
      // `case x:` and labels read better on a line of their own, but the
      // colon is handled as an operator; nothing more to do here.
    }
    prevPrev = prev;
    prev = t;
  }
  return w.finish();
}

function formatCss(src: string): Pretty {
  const tokens = tokenizeCss(src);
  const w = new Writer();
  let depth = 0;
  let pendingSpace = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === "space" || t.kind === "newline") {
      pendingSpace = !w.atLineStart;
      continue;
    }
    const text = t.text;
    if (text === "{") {
      w.space();
      w.write("{", t.start);
      depth++;
      w.indent++;
      w.newline();
    } else if (text === "}") {
      w.newline();
      depth = Math.max(0, depth - 1);
      w.indent = Math.max(0, w.indent - 1);
      w.write("}", t.start);
      w.newline();
    } else if (text === ";") {
      w.write(";", t.start);
      w.newline();
    } else if (text === ":" && t.kind === "punct" && depth > 0 && !tokens.slice(i + 1).find((x) => x.kind !== "space")?.text.startsWith("{")) {
      w.write(":", t.start);
      w.space();
    } else if (text === "," && depth === 0) {
      w.write(",", t.start);
      w.newline();
    } else if (t.kind === "comment") {
      w.write(text, t.start);
      w.newline();
    } else {
      if (pendingSpace && !w.atLineStart) w.space();
      w.write(text, t.start);
    }
    pendingSpace = false;
  }
  return w.finish();
}

export function prettyPrint(src: string, language: Language): Pretty | null {
  if (language === "js" || language === "json") return formatJs(src);
  if (language === "css") return formatCss(src);
  return null;
}
