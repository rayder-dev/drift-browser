/** Fuzzy matching for the tab search (Ctrl+Shift+A).
 *
 * A query is split on whitespace and every word has to be found, in any
 * order, in the title or in the address: "you mix" finds "Mix – YouTube",
 * "git rust" finds github.com/…/rust. A word is found when it is a substring
 * (best) or when its letters appear in order (a typo-tolerant subsequence,
 * "ytb" for "youtube"). Anything that is not found scores nothing and drops
 * out of the list.
 */

/** Score of one word against one text, or `null` when it is not there. */
function scoreWord(word: string, text: string): number | null {
  const at = text.indexOf(word);
  if (at >= 0) {
    // A substring beats any subsequence. Starting a word, or the text, beats
    // a hit in the middle of one.
    const boundary = at === 0 || /[^\p{L}\p{N}]/u.test(text[at - 1]);
    return 1000 + (boundary ? 200 : 0) - Math.min(at, 100);
  }
  // Letters in order, with a bonus for each pair that sits side by side.
  let position = 0;
  let run = 0;
  let score = 0;
  for (const ch of word) {
    const found = text.indexOf(ch, position);
    if (found < 0) return null;
    run = found === position ? run + 1 : 0;
    score += 10 + run * 5 - Math.min(found - position, 10);
    position = found + 1;
  }
  return score;
}

/** How well `query` matches a title and an address. `null` means no match;
 * otherwise a higher number is a better one. An empty query matches
 * everything equally. A hit in the title counts for more than one in the
 * address, which is mostly noise ("www", "https"). */
export function fuzzyScore(query: string, title: string, url: string): number | null {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const titleText = title.toLowerCase();
  const urlText = url.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\/(www\.)?/, "");
  let total = 0;
  for (const word of words) {
    const inTitle = scoreWord(word, titleText);
    const inUrl = scoreWord(word, urlText);
    if (inTitle === null && inUrl === null) return null;
    total += Math.max((inTitle ?? -Infinity) + 50, inUrl ?? -Infinity);
  }
  return total;
}

/** `items` that match `query`, best first. Items that score the same keep
 * the order they came in (the tab strip's), and an empty query changes
 * nothing. */
export function fuzzyFilter<T>(
  items: T[],
  query: string,
  textOf: (item: T) => { title: string; url: string },
): T[] {
  if (!query.trim()) return items;
  const scored: { item: T; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const { title, url } = textOf(item);
    const score = fuzzyScore(query, title, url);
    if (score !== null) scored.push({ item, score, index });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((s) => s.item);
}
