import type { ReadingBlock, SavedArticle } from "./ipcApi";

const SNIPPET_RADIUS = 60;

export function blockText(block: ReadingBlock): string {
  return block.type === "image" ? block.alt : block.text;
}

export function articleText(blocks: ReadingBlock[]): string {
  return blocks.map(blockText).filter(Boolean).join("\n");
}

export function snippetAround(text: string, index: number, length: number): string {
  let start = Math.max(0, index - SNIPPET_RADIUS);
  let end = Math.min(text.length, index + length + SNIPPET_RADIUS);

  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space !== -1 && space < index) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end);
    if (space !== -1 && space > index + length) end = space;
  }

  const body = text.slice(start, end).replace(/\s+/g, " ").trim();
  return (start > 0 ? "… " : "") + body + (end < text.length ? " …" : "");
}

export type MatchField = "title" | "url" | "note" | "body";

export interface ArticleMatch {
  article: SavedArticle;
  field: MatchField;
  snippet?: string;
}

const FIELD_ORDER: MatchField[] = ["title", "note", "url", "body"];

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

  return matches.sort((a, b) => FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field));
}
