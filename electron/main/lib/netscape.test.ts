// @vitest-environment node
import { describe, expect, it } from "vitest";
import { exportNetscape, parseNetscape } from "./netscape";

describe("netscape bookmark file, files from other exporters", () => {
  it("joins an anchor whose title is wrapped onto further lines", () => {
    const html = `<DT><A HREF="https://a.example/" ADD_DATE="1700000000">A long\n wrapped title</A>\n<DT><A HREF="https://b.example/">B</A>`;
    const entries = parseNetscape(html);
    expect(entries.map((e) => e.url)).toEqual(["https://a.example/", "https://b.example/"]);
    expect(entries[0].title).toBe("A long wrapped title");
  });

  it("reads single-quoted and bare attributes and numeric entities", () => {
    const html = `<DT><A HREF='https://a.example/x?y=1&amp;z=2' ADD_DATE=1700000000>It&#39;s &#x41; test&nbsp;page</A>`;
    const [entry] = parseNetscape(html);
    expect(entry.url).toBe("https://a.example/x?y=1&z=2");
    expect(entry.title).toBe("It's A test page");
    expect(entry.addDate).toBe(1_700_000_000);
  });
  it("decodes each entity once: what a numeric one gives is not decoded again", () => {
    const [entry] = parseNetscape(`<DT><A HREF="https://a.example/?q=&#38;amp;">How to write &#38;lt; and &amp;amp; &LT;b&GT;</A>`);
    expect(entry.title).toBe("How to write &lt; and &amp; <b>");
    expect(entry.url).toBe("https://a.example/?q=&amp;");
  });
  it("brings milliseconds and microseconds to seconds, and drops a date that makes no sense", () => {
    const at = (value: string) => parseNetscape(`<A HREF="https://a.example/" ADD_DATE="${value}">t</A>`)[0].addDate;
    expect(at("1700000000000")).toBe(1_700_000_000);
    expect(at("1700000000000000")).toBe(1_700_000_000);
    expect(at("-5")).toBeNull();
    expect(at("99999999999999999999")).toBeNull();
  });
});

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
  it("every anchor of a line is read, each with its own attributes and none from its neighbour", () => {
    const e = parseNetscape('<DT><A HREF="https://a.test/">A</A> <A HREF="https://b.test/" ADD_DATE="99">B</A>');
    expect(e).toHaveLength(2);
    expect(e[0].url).toBe("https://a.test/");
    expect(e[0].addDate).toBeNull();
    expect(e[1].url).toBe("https://b.test/");
    expect(e[1].addDate).toBe(99);
  });
  it("a file written all on one line, and anchors opened with a tab or a line break, are read whole", () => {
    const oneLine = '<DL><DT><A HREF="https://a.test/">A</A><DT><A\tHREF="https://b.test/">B</A><DT><a href="https://c.test/">C</a></DL>';
    expect(parseNetscape(oneLine).map((x) => x.url)).toEqual(["https://a.test/", "https://b.test/", "https://c.test/"]);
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
