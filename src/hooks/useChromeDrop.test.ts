import { describe, expect, it } from "vitest";
import { dropDestinations } from "./useChromeDrop";

const resolve = (text: string) => `resolved:${text}`;
const drop = (over: Partial<Parameters<typeof dropDestinations>[0]>) =>
  dropDestinations({ x: 0, y: 0, files: [], url: null, text: null, ...over }, resolve);

describe("dropDestinations", () => {
  it("opens every dropped file", () => {
    expect(drop({ files: ["file:///C:/a.pdf", "file:///C:/b.png"], text: "ignored" })).toEqual([
      "file:///C:/a.pdf",
      "file:///C:/b.png",
    ]);
  });

  it("follows a dragged link rather than its words", () => {
    expect(drop({ url: "https://example.com/", text: "Example" })).toEqual(["https://example.com/"]);
  });

  it("reads dragged text as the address bar would", () => {
    expect(drop({ text: "  rust borrow checker " })).toEqual(["resolved:rust borrow checker"]);
  });

  it("asks for nothing when nothing usable arrived", () => {
    expect(drop({ text: "   " })).toEqual([]);
  });
});
