import { describe, expect, it } from "vitest";
import { isProbablyUrl, resolveInput, withDotCom } from "./urlInput";
import { displayUrl, domainOf, faviconUrl, splitAddress, splitFullAddress } from "./url";

// What is typed into the address bar is the least trusted text the browser
// handles. None of the helpers may throw on it: an exception in the middle of
// a keystroke handler leaves the address bar dead until the window is reloaded.

const PIECES = [
  "http://", "https://", "file:///", "javascript:", "data:", "browser://", "about:", "blob:", "[", "]", "::1",
  "%", "%2e%2e", "%00", "%zz", "..", "/", "\\", "@", ":", "?", "#", " ", "\t", "\n", "\0", "é", "я", "😀",
  "‮", "﻿", "xn--", "localhost", "example.com", "a", "0", "999999999999", ".", "-", "_", "{", "}",
  "<", ">", '"', "'", "192.168.0.1", "[::ffff:1.2.3.4]", "\ud800", "\udfff",
];

// A small deterministic generator, so a failure can be reproduced.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s;
  };
}

function sample(next: () => number): string {
  const count = next() % 14;
  let out = "";
  for (let i = 0; i < count; i++) out += PIECES[next() % PIECES.length];
  return out;
}

function feed(input: string) {
  isProbablyUrl(input);
  withDotCom(input);
  resolveInput(input, "google", "");
  resolveInput(input, "custom", "https://example.com/?q=%s");
  domainOf(input);
  displayUrl(input);
  splitAddress(input);
  splitFullAddress(input);
  faviconUrl(input);
}

describe("address bar helpers on hostile input", () => {
  it("never throw on random mixes of schemes, brackets, escapes and odd characters", { timeout: 60_000 }, () => {
    const next = rng(0x9e3779b9);
    // The input is only written out for a failure: serialising it on every
    // pass made this slow enough to time out next to a busy machine.
    const failures: string[] = [];
    for (let i = 0; i < 20_000 && failures.length < 5; i++) {
      const input = sample(next);
      try {
        feed(input);
      } catch (e) {
        failures.push(`${JSON.stringify(input)}: ${String(e)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("never throw on very long input", () => {
    for (const input of ["a".repeat(500_000), "[".repeat(100_000), "http://".repeat(30_000), "%".repeat(200_000)]) {
      expect(() => feed(input)).not.toThrow();
    }
  });
});
