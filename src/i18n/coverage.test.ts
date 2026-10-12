/**
 * Every interface string in the source has a Russian translation, with the
 * same placeholders. Scans the files that import the i18n module for
 * literal `t("…")` and `tn(n, "…", "…")` calls — which is also why those
 * calls must be given string literals, never variables.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { RU, RU_PLURALS } from "./ru";

const ROOT = resolve("src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

// A double-quoted, single-quoted or backtick (no interpolation) literal.
const LITERAL = "\"((?:[^\"\\\\]|\\\\.)*)\"|'((?:[^'\\\\]|\\\\.)*)'|`([^`$]*)`";
const T_CALL = new RegExp("\\b(?:t|N_)\\(\\s*(?:" + LITERAL + ")", "g");
const TN_CALL = new RegExp(
  "\\btn\\(\\s*[^,]+,\\s*(?:" + LITERAL + ")\\s*,\\s*(?:" + LITERAL + ")",
  "g",
);

const unescape = (s: string) => s.replace(/\\(["'\\])/g, "$1").replace(/\\n/g, "\n");
const pick = (m: RegExpMatchArray, from: number) =>
  unescape(m[from] ?? m[from + 1] ?? m[from + 2] ?? "");
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

const used = new Map<string, string>();
const usedPlurals = new Map<string, string>();
for (const file of sourceFiles(ROOT)) {
  const text = readFileSync(file, "utf8");
  if (!/from\s+["'][./]*i18n["']/.test(text)) continue;
  for (const m of text.matchAll(T_CALL)) used.set(pick(m, 1), file);
  for (const m of text.matchAll(TN_CALL)) usedPlurals.set(pick(m, 1), file);
}

describe("Russian interface strings", () => {
  it("covers every t(…) in the source", () => {
    const missing = [...used.keys()].filter((k) => !(k in RU));
    expect(missing).toEqual([]);
  });

  it("covers every tn(…) in the source", () => {
    const missing = [...usedPlurals.keys()].filter((k) => !(k in RU_PLURALS));
    expect(missing).toEqual([]);
  });

  it("keeps the placeholders of every string", () => {
    const broken = Object.entries(RU).filter(
      ([en, ru]) => placeholders(en).join() !== placeholders(ru).join(),
    );
    expect(broken).toEqual([]);
    const brokenPlurals = Object.entries(RU_PLURALS).filter(([en, forms]) =>
      forms.some((f) => placeholders(f).join() !== placeholders(en).join()),
    );
    expect(brokenPlurals).toEqual([]);
  });

  it("finds the calls it is meant to check", () => {
    const sample = 'const a = t("New tab"); const b = tn(count, "{n} tab", "{n} tabs");';
    expect([...sample.matchAll(T_CALL)].map((m) => pick(m, 1))).toEqual(["New tab"]);
    expect([...sample.matchAll(TN_CALL)].map((m) => pick(m, 1))).toEqual(["{n} tab"]);
  });
});
