// Tokenizers for the code the developer tools show: JavaScript (and JSON),
// CSS and HTML. Good enough to colour code and to drive the pretty-printer
// (prettyPrint.ts) — they never reject anything, and an input they do not
// understand still comes back as tokens covering every character.

export type TokenKind =
  | "keyword"
  | "ident"
  | "string"
  | "number"
  | "regex"
  | "comment"
  | "punct"
  | "op"
  | "space"
  | "newline"
  | "tag"
  | "attr"
  | "property"
  | "selector"
  | "atrule"
  | "text";

export interface Token {
  kind: TokenKind;
  text: string;
  /** Offset of the token's first character in the source. */
  start: number;
}

export type Language = "js" | "css" | "html" | "json" | "text";

const KEYWORDS = new Set(
  (
    "break case catch class const continue debugger default delete do else export extends false finally for " +
    "function if import in instanceof let new null return super switch this throw true try typeof undefined var " +
    "void while with yield async await of static get set from as"
  ).split(" "),
);

/** Keywords after which a `/` starts a regular expression, not a division. */
const REGEX_AFTER_KEYWORD = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

const OPERATORS = [
  ">>>=", "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=",
  "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>", "**",
  "=", "<", ">", "+", "-", "*", "/", "%", "&", "|", "^", "!", "~", "?", ":",
];

function isIdentStart(c: string): boolean {
  return /[A-Za-z_$]/.test(c) || c.charCodeAt(0) >= 0x80;
}

function isIdentPart(c: string): boolean {
  return /[\w$]/.test(c) || c.charCodeAt(0) >= 0x80;
}

/** Splits JavaScript into tokens, whitespace and newlines included. */
export function tokenizeJs(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  // Template literals can nest: `${ `${x}` }`. Each entry is the brace
  // depth at which the enclosing template resumes.
  const templateStack: number[] = [];
  let braceDepth = 0;
  let lastSignificant: Token | null = null;

  const push = (kind: TokenKind, start: number, end: number) => {
    const token = { kind, text: src.slice(start, end), start };
    tokens.push(token);
    if (kind !== "space" && kind !== "newline" && kind !== "comment") lastSignificant = token;
  };

  const regexAllowed = () => {
    const last = lastSignificant as Token | null;
    if (!last) return true;
    if (last.kind === "keyword") return REGEX_AFTER_KEYWORD.has(last.text);
    if (last.kind === "op") return true;
    if (last.kind === "punct") return last.text !== ")" && last.text !== "]" && last.text !== "}";
    return false;
  };

  const readTemplate = (from: number) => {
    // From just after a backtick or a closing `}` of a substitution, up to
    // and including the closing backtick or the next `${`.
    let j = from;
    while (j < src.length) {
      const c = src[j];
      if (c === "\\") {
        j += 2;
        continue;
      }
      if (c === "`") return { end: j + 1, opensSubstitution: false };
      if (c === "$" && src[j + 1] === "{") return { end: j + 2, opensSubstitution: true };
      j++;
    }
    return { end: src.length, opensSubstitution: false };
  };

  while (i < src.length) {
    const c = src[i];
    const start = i;
    if (c === "\n") {
      push("newline", i, ++i);
      continue;
    }
    if (c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v" || c === "\u00a0" || c === "\ufeff") {
      while (i < src.length && (/[ \t\r\f\v]/.test(src[i]) || src.charCodeAt(i) === 0xa0 || src.charCodeAt(i) === 0xfeff)) i++;
      push("space", start, i);
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      push("comment", start, i);
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
      push("comment", start, i);
      continue;
    }
    if (c === '"' || c === "'") {
      i++;
      while (i < src.length && src[i] !== c && src[i] !== "\n") i += src[i] === "\\" ? 2 : 1;
      i = Math.min(src.length, i + 1);
      push("string", start, i);
      continue;
    }
    if (c === "`") {
      const { end, opensSubstitution } = readTemplate(i + 1);
      i = end;
      if (opensSubstitution) templateStack.push(braceDepth);
      push("string", start, i);
      continue;
    }
    if (c === "}" && templateStack.length > 0 && templateStack[templateStack.length - 1] === braceDepth) {
      templateStack.pop();
      const { end, opensSubstitution } = readTemplate(i + 1);
      i = end;
      if (opensSubstitution) templateStack.push(braceDepth);
      push("string", start, i);
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      if (c === "0" && /[xXoObB]/.test(src[i + 1] ?? "")) {
        i += 2;
        while (i < src.length && /[0-9a-fA-F_]/.test(src[i])) i++;
      } else {
        while (i < src.length && /[0-9_.]/.test(src[i])) i++;
        if (/[eE]/.test(src[i] ?? "") && /[-+0-9]/.test(src[i + 1] ?? "")) {
          i += 2;
          while (i < src.length && /[0-9]/.test(src[i])) i++;
        }
      }
      if (src[i] === "n") i++;
      push("number", start, i);
      continue;
    }
    if (isIdentStart(c) || c === "#" || (c === "\\" && src[i + 1] === "u")) {
      i++;
      while (i < src.length && isIdentPart(src[i])) i++;
      const word = src.slice(start, i);
      const afterDot = (lastSignificant as Token | null)?.text === "." || (lastSignificant as Token | null)?.text === "?.";
      push(KEYWORDS.has(word) && !afterDot ? "keyword" : "ident", start, i);
      continue;
    }
    if (c === "/" && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      while (j < src.length && src[j] !== "\n") {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === "[") inClass = true;
        else if (src[j] === "]") inClass = false;
        else if (src[j] === "/" && !inClass) break;
        j++;
      }
      if (src[j] === "/") {
        j++;
        while (j < src.length && /[a-z]/.test(src[j])) j++;
        i = j;
        push("regex", start, i);
        continue;
      }
    }
    if ("{}()[];,.".includes(c) && !(c === "." && src.startsWith("...", i))) {
      if (c === "{") braceDepth++;
      if (c === "}") braceDepth--;
      push("punct", start, ++i);
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (op) {
      i += op.length;
      push("op", start, i);
      continue;
    }
    push("text", start, ++i);
  }
  return tokens;
}

/** Splits CSS into tokens. */
export function tokenizeCss(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  // Whether the parser is between `{` and `}` of a rule (declarations) and,
  // inside one, past a property's colon (its value).
  let depth = 0;
  let inValue = false;
  const push = (kind: TokenKind, start: number, end: number) => tokens.push({ kind, text: src.slice(start, end), start });
  while (i < src.length) {
    const c = src[i];
    const start = i;
    if (c === "\n") {
      push("newline", i, ++i);
      continue;
    }
    if (/\s/.test(c)) {
      while (i < src.length && /[^\S\n]/.test(src[i])) i++;
      push("space", start, i);
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
      push("comment", start, i);
      continue;
    }
    if (c === '"' || c === "'") {
      i++;
      while (i < src.length && src[i] !== c && src[i] !== "\n") i += src[i] === "\\" ? 2 : 1;
      i = Math.min(src.length, i + 1);
      push("string", start, i);
      continue;
    }
    if (c === "{" || c === "}" || c === ";" || c === ":" || c === "," || c === "(" || c === ")") {
      if (c === "{") {
        depth++;
        inValue = false;
      } else if (c === "}") {
        depth = Math.max(0, depth - 1);
        inValue = false;
      } else if (c === ";") {
        inValue = false;
      } else if (c === ":" && depth > 0) {
        inValue = true;
      }
      push("punct", start, ++i);
      continue;
    }
    if (c === "@") {
      i++;
      while (i < src.length && /[\w-]/.test(src[i])) i++;
      push("atrule", start, i);
      continue;
    }
    if (inValue && /[-+.0-9]/.test(c) && /[0-9.]/.test(src[i + 1] ?? c)) {
      i++;
      while (i < src.length && /[0-9.]/.test(src[i])) i++;
      while (i < src.length && /[a-zA-Z%]/.test(src[i])) i++;
      push("number", start, i);
      continue;
    }
    if (inValue && c === "#") {
      i++;
      while (i < src.length && /[0-9a-fA-F]/.test(src[i])) i++;
      push("number", start, i);
      continue;
    }
    // A run of anything else: a selector, a property name or a value word.
    while (i < src.length && !/[\s{};:,()"'/]/.test(src[i])) i++;
    if (i === start) i++;
    const kind: TokenKind = depth === 0 || (!inValue && src.slice(i).trimStart().startsWith("{")) ? "selector" : inValue ? "ident" : "property";
    push(kind, start, i);
  }
  return tokens;
}

/** Splits HTML into tokens: tags with their attributes, comments, text. */
export function tokenizeHtml(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const push = (kind: TokenKind, start: number, end: number) => {
    // Newlines inside a token become tokens of their own, so the result can
    // be cut into lines.
    let from = start;
    for (let j = start; j < end; j++) {
      if (src[j] === "\n") {
        if (j > from) tokens.push({ kind, text: src.slice(from, j), start: from });
        tokens.push({ kind: "newline", text: "\n", start: j });
        from = j + 1;
      }
    }
    if (end > from) tokens.push({ kind, text: src.slice(from, end), start: from });
  };
  while (i < src.length) {
    const start = i;
    if (src.startsWith("<!--", i)) {
      const end = src.indexOf("-->", i + 4);
      i = end < 0 ? src.length : end + 3;
      push("comment", start, i);
      continue;
    }
    if (src[i] === "<" && /[!/a-zA-Z?]/.test(src[i + 1] ?? "")) {
      let j = i + 1;
      while (j < src.length && /[!/?\w:-]/.test(src[j])) j++;
      push("tag", i, j);
      i = j;
      while (i < src.length && src[i] !== ">") {
        const s = i;
        const c = src[i];
        if (/\s/.test(c)) {
          while (i < src.length && /\s/.test(src[i])) i++;
          push("space", s, i);
        } else if (c === '"' || c === "'") {
          const end = src.indexOf(c, i + 1);
          i = end < 0 ? src.length : end + 1;
          push("string", s, i);
        } else if (c === "=" || c === "/") {
          push("punct", s, ++i);
        } else {
          while (i < src.length && !/[\s=>/"']/.test(src[i])) i++;
          push("attr", s, i);
        }
      }
      if (i < src.length) push("tag", i, ++i);
      // The insides of <script> and <style> are not HTML.
      const tagName = src.slice(start + 1, j).toLowerCase();
      if (tagName === "script" || tagName === "style") {
        const close = src.toLowerCase().indexOf(`</${tagName}`, i);
        const end = close < 0 ? src.length : close;
        const inner = tagName === "script" ? tokenizeJs(src.slice(i, end)) : tokenizeCss(src.slice(i, end));
        const offset = i;
        inner.forEach((t) => tokens.push({ ...t, start: t.start + offset }));
        i = end;
      }
      continue;
    }
    while (i < src.length && src[i] !== "<") i++;
    if (i === start) i++;
    push("text", start, i);
  }
  return tokens;
}

export function tokenize(src: string, language: Language): Token[] {
  switch (language) {
    case "js":
    case "json":
      return tokenizeJs(src);
    case "css":
      return tokenizeCss(src);
    case "html":
      return tokenizeHtml(src);
    default:
      return [{ kind: "text", text: src, start: 0 }];
  }
}

/** Tokens cut at line ends: one array per line of `src`. */
export function tokenLines(src: string, language: Language): Token[][] {
  const lines: Token[][] = [[]];
  if (language === "text") {
    let offset = 0;
    return src.split("\n").map((line) => {
      const token: Token = { kind: "text", text: line, start: offset };
      offset += line.length + 1;
      return [token];
    });
  }
  for (const token of tokenize(src, language)) {
    if (token.kind === "newline") {
      lines.push([]);
      continue;
    }
    if (token.text.includes("\n")) {
      const parts = token.text.split("\n");
      let offset = token.start;
      parts.forEach((part, index) => {
        if (index > 0) lines.push([]);
        if (part) lines[lines.length - 1].push({ kind: token.kind, text: part, start: offset });
        offset += part.length + 1;
      });
      continue;
    }
    lines[lines.length - 1].push(token);
  }
  return lines;
}

/** Guesses the language from a URL and a MIME type. */
export function languageOf(url: string, mimeType?: string): Language {
  const mime = (mimeType ?? "").toLowerCase();
  if (mime.includes("json")) return "json";
  if (mime.includes("javascript") || mime.includes("ecmascript")) return "js";
  if (mime.includes("css")) return "css";
  if (mime.includes("html") || mime.includes("xml") || mime.includes("svg")) return "html";
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (/\.(m?js|cjs|jsx|ts|tsx|mts)$/.test(path)) return "js";
  if (/\.json$|\.map$/.test(path)) return "json";
  if (/\.(css|scss|less)$/.test(path)) return "css";
  if (/\.(html?|xml|svg|vue)$/.test(path)) return "html";
  if (!mime && (path.endsWith("/") || !/\.[a-z0-9]+$/.test(path))) return "html";
  return mime.startsWith("text/") ? "text" : "js";
}
