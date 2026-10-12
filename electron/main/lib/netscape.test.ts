// @vitest-environment node
import { describe, expect, it } from "vitest";
import { exportNetscape, parseNetscape } from "./netscape";

describe("netscape bookmark file", () => {
  it("parses a Chrome-style export", () => {
    const e = parseNetscape('<DL><p>\n    <DT><A HREF="https://example.com/a" ADD_DATE="1700000000">Example</A>\n</DL><p>');
    expect(e).toEqual([{ url: "https://example.com/a", title: "Example", addDate: 1_700_000_000 }]);
  });
  it("unescapes entities in the address", () => {
    expect(parseNetscape('<DT><A HREF="https://example.com/?a=1&amp;b=2">Two params</A>')[0].url).toBe("https://example.com/?a=1&b=2");
  });
  it("round-trips through export", () => {
    const url = "https://example.com/?a=1&b=2";
    const title = "A & B <tagged>";
    const [e] = parseNetscape(exportNetscape("Bookmarks", [[url, title, 1_700_000_000_000]]));
    expect(e).toEqual({ url, title, addDate: 1_700_000_000 });
  });
  it("a bare angle bracket in an attribute does not end the tag", () => {
    const [e] = parseNetscape('<DT><A HREF="https://example.com/?q=1>2" ADD_DATE="42">Title</A>');
    expect(e).toEqual({ url: "https://example.com/?q=1>2", title: "Title", addDate: 42 });
  });
  it("a later anchor on the same line does not donate its attributes", () => {
    const e = parseNetscape('<DT><A HREF="https://a.test/">A</A> <A HREF="https://b.test/" ADD_DATE="99">B</A>');
    expect(e).toHaveLength(1);
    expect(e[0].url).toBe("https://a.test/");
    expect(e[0].addDate).toBeNull();
  });
  it("an empty title falls back to the address, and lines without an address are skipped", () => {
    expect(parseNetscape('<DT><A HREF="https://a.test/"></A>')[0].title).toBe("https://a.test/");
    expect(parseNetscape('<DT><A NAME="x">no href</A>\n<DT><A HREF="">empty</A>\nplain line')).toEqual([]);
  });
  it("handles upper case tags, Windows line ends and a missing closing tag", () => {
    const e = parseNetscape('<DT><A HREF="https://a.test/" add_date="5">Title\r\n<DT><A HREF="https://b.test/">B</A>');
    expect(e.map((x) => [x.url, x.title, x.addDate])).toEqual([["https://a.test/", "Title", 5], ["https://b.test/", "B", null]]);
  });
  it("the export carries the heading and one line per entry, times in seconds", () => {
    const html = exportNetscape("History", [["https://a.test/", "A", 1500]]);
    expect(html).toContain("<!DOCTYPE NETSCAPE-Bookmark-file-1>");
    expect(html).toContain("<H1>History</H1>");
    expect(html).toContain('HREF="https://a.test/" ADD_DATE="1"');
  });
});
