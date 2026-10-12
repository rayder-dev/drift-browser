/**
 * Searching saved articles by what they say, not just what they are called.
 *
 * The text has always been there — `SavedArticle.blocks` is the whole
 * extracted article, kept so it can be read offline — but the search box
 * only ever looked at the title, the URL and the user's own note. Which
 * means the one question this page exists to answer, "where was that thing I
 * read about X", was the one it could not answer.
 *
 * Kept out of the component because the interesting parts are decisions
 * (which blocks count as text, where a snippet should start and stop, what
 * ranks above what) rather than rendering, and each of them is worth a test.
 */
import type { ReadingBlock, SavedArticle } from "./tauriApi";

/** Characters of context shown either side of a match. */
const SNIPPET_RADIUS = 60;

/**
 * The searchable text of one block.
 *
 * An image contributes its `alt`: it is a real description of the picture,
 * written by the page's author, and someone searching for "architecture
 * diagram" is looking for exactly that. `src` is deliberately excluded — a
 * CDN path is noise that matches on fragments of unrelated words.
 */
export function blockText(block: ReadingBlock): string {
  return block.type === "image" ? block.alt : block.text;
}

/** The whole article body as one string, blocks separated so a match cannot
 * span the seam between two of them and read as a phrase that is not there. */
export function articleText(blocks: ReadingBlock[]): string {
  return blocks.map(blockText).filter(Boolean).join("\n");
}

/**
 * A window of text around a match, with the ends trimmed to word boundaries
 * so a snippet never opens or closes mid-word.
 *
 * Ellipses are added only on the side that was actually cut — a match near
 * the start of an article should not be presented as though text precedes
 * it.
 */
export function snippetAround(text: string, index: number, length: number): string {
  let start = Math.max(0, index - SNIPPET_RADIUS);
  let end = Math.min(text.length, index + length + SNIPPET_RADIUS);

  // Only tidy the boundary when it fell inside the text; the article's own
  // first and last characters need no adjusting.
  if (start > 0) {
    const space = text.indexOf(" ", start);
    // Never past the match itself, or the snippet would not contain it.
    if (space !== -1 && space < index) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end);
    if (space !== -1 && space > index + length) end = space;
  }

  const body = text.slice(start, end).replace(/\s+/g, " ").trim();
  return (start > 0 ? "… " : "") + body + (end < text.length ? " …" : "");
}

/** Where a saved article matched, which decides how it ranks. */
export type MatchField = "title" | "url" | "note" | "body";

export interface ArticleMatch {
  article: SavedArticle;
  field: MatchField;
  /** Context around the match, for a body hit only: for a title or URL hit
   * the matching text is already on screen and repeating it says nothing. */
  snippet?: string;
}

/** Title first, then the user's own note, then the URL, then the body.
 *
 * Someone who types a word that is in a title almost always means that
 * article; a word that merely occurs somewhere in the text of a long piece
 * is the weakest signal of the four, so body hits sort last rather than
 * burying an exact title match under them. */
const FIELD_ORDER: MatchField[] = ["title", "note", "url", "body"];

/**
 * Filters and ranks saved articles against a query.
 *
 * An empty query returns everything in the order it came in — the caller
 * already hands these over most-recently-saved first, and re-sorting an
 * unfiltered list would silently change the default view of the page.
 */
export function searchArticles(articles: SavedArticle[], query: string): ArticleMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return articles.map((article) => ({ article, field: "title" as const }));

  const matches: ArticleMatch[] = [];
  for (const article of articles) {
    if (article.title.toLowerCase().includes(needle)) {
      matches.push({ article, field: "title" });
      continue;
    }
    if (article.note.toLowerCase().includes(needle)) {
      matches.push({ article, field: "note" });
      continue;
    }
    if (article.url.toLowerCase().includes(needle)) {
      matches.push({ article, field: "url" });
      continue;
    }
    const text = articleText(article.blocks);
    const index = text.toLowerCase().indexOf(needle);
    if (index !== -1) {
      matches.push({
        article,
        field: "body",
        snippet: snippetAround(text, index, needle.length),
      });
    }
  }

  // Stable within a field, so articles that tie on relevance stay in the
  // most-recently-saved order they arrived in.
  return matches.sort((a, b) => FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field));
}
