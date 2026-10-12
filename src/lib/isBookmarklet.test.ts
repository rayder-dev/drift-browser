import { describe, expect, it } from "vitest";

import { isBookmarklet } from "./tauriApi";

describe("isBookmarklet", () => {
  it("reads the scheme the way a URL parser does", () => {
    for (const url of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "  javascript:alert(1)",
      "\u0001javascript:alert(1)",
      "java\tscript:alert(1)",
      "jav\nascript:alert(1)",
    ]) {
      expect(isBookmarklet(url), JSON.stringify(url)).toBe(true);
    }
  });

  it("leaves ordinary addresses alone", () => {
    for (const url of ["https://example.com/", "http://a.test/javascript:x", "javascript", "data:text/html,x"]) {
      expect(isBookmarklet(url), url).toBe(false);
    }
  });
});
