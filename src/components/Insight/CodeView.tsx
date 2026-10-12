import { MouseEvent, ReactNode, useMemo } from "react";
import { tokenLines, type Language, type Token, type TokenKind } from "./syntax";
import { cx, VirtualList } from "./ui";
import s from "./DevTools.module.css";

export interface GutterMark {
  enabled: boolean;
  condition: boolean;
  logpoint: boolean;
}

const LINE_HEIGHT = 18;
/** Lines longer than this are shown without colour: a 500 kB minified line
 * as tens of thousands of spans would stall the panel. */
const MAX_HIGHLIGHTED_LINE = 20_000;

const TOKEN_CLASS: Partial<Record<TokenKind, string>> = {
  keyword: s.tKeyword,
  string: s.tString,
  number: s.tNumber,
  regex: s.tRegex,
  comment: s.tComment,
  tag: s.tTag,
  attr: s.tAttr,
  property: s.tProperty,
  selector: s.tSelector,
  atrule: s.tKeyword,
};

function withMatches(text: string, pattern: RegExp | null, key: string): ReactNode {
  if (!pattern || !text) return text;
  const parts: ReactNode[] = [];
  let last = 0;
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match[0].length === 0) {
      pattern.lastIndex++;
      continue;
    }
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(
      <mark key={`${key}-${match.index}`} className={s.searchMark}>
        {match[0]}
      </mark>,
    );
    last = match.index + match[0].length;
  }
  if (parts.length === 0) return text;
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function renderLine(tokens: Token[], pattern: RegExp | null, lineIndex: number): ReactNode {
  const length = tokens.reduce((n, t) => n + t.text.length, 0);
  if (length > MAX_HIGHLIGHTED_LINE) {
    return withMatches(tokens.map((t) => t.text).join(""), pattern, `l${lineIndex}`);
  }
  return tokens.map((token, i) => {
    const className = TOKEN_CLASS[token.kind];
    const content = withMatches(token.text, pattern, `${lineIndex}-${i}`);
    return className ? (
      <span key={i} className={className}>
        {content}
      </span>
    ) : (
      <span key={i}>{content}</span>
    );
  });
}

/** Read-only code with line numbers, optional breakpoint gutter, the
 * paused line and search matches. Only the lines in view are rendered. */
export function CodeView({
  text,
  language,
  lineNumbers,
  marks,
  executionLine,
  reveal,
  search,
  onGutterClick,
  onGutterContextMenu,
  onLineContextMenu,
  dimLines,
}: {
  text: string;
  language: Language;
  /** Labels for the gutter, when they are not simply 1, 2, 3… (formatted
   * code keeps the original numbers out of it). */
  lineNumbers?: (index: number) => string;
  marks?: Map<number, GutterMark>;
  executionLine?: number;
  /** A line to bring into view and flash. */
  reveal?: { line: number; seq: number } | null;
  search?: RegExp | null;
  onGutterClick?: (line: number, e: MouseEvent) => void;
  onGutterContextMenu?: (line: number, e: MouseEvent) => void;
  onLineContextMenu?: (line: number, e: MouseEvent) => void;
  /** Lines no code was generated from — no breakpoint can go there. */
  dimLines?: (line: number) => boolean;
}) {
  const lines = useMemo(() => tokenLines(text, language), [text, language]);
  const longest = useMemo(() => lines.reduce((max, l) => Math.max(max, l.reduce((n, t) => n + t.text.length, 0)), 0), [lines]);
  const gutterWidth = `${Math.max(3, String(lines.length).length) + 2}ch`;
  const scrollTo = reveal ? { index: reveal.line, seq: reveal.seq } : null;
  const pattern = search ? new RegExp(search.source, search.flags.includes("g") ? search.flags : `${search.flags}g`) : null;

  return (
    <div className={s.code} style={{ ["--gutter" as string]: gutterWidth, ["--code-width" as string]: `${Math.min(longest, MAX_HIGHLIGHTED_LINE) + 4}ch` }}>
      <VirtualList
        count={lines.length}
        rowHeight={LINE_HEIGHT}
        scrollTo={scrollTo}
        className={s.codeScroll}
        render={(index, style) => {
          const mark = marks?.get(index);
          const flashing = reveal?.line === index;
          return (
            <div
              className={cx(s.codeLine, executionLine === index && s.codeLineExec, flashing && s.codeLineFlash)}
              style={style}
              onContextMenu={onLineContextMenu ? (e) => onLineContextMenu(index, e) : undefined}
            >
              <button
                type="button"
                tabIndex={-1}
                className={cx(
                  s.gutter,
                  mark && s.gutterMark,
                  mark && !mark.enabled && s.gutterMarkOff,
                  mark?.condition && s.gutterMarkCondition,
                  mark?.logpoint && s.gutterMarkLog,
                  onGutterClick && s.gutterClickable,
                  dimLines?.(index) && s.gutterDim,
                )}
                onClick={onGutterClick ? (e) => onGutterClick(index, e) : undefined}
                onContextMenu={
                  onGutterContextMenu
                    ? (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onGutterContextMenu(index, e);
                      }
                    : undefined
                }
              >
                {lineNumbers ? lineNumbers(index) : index + 1}
              </button>
              <div className={s.codeText}>{renderLine(lines[index], pattern, index)}</div>
            </div>
          );
        }}
      />
    </div>
  );
}
