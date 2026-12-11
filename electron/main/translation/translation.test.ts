import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SegmentCache } from "./cache";
import { declaredLanguage, detect, detectPage, detectPhrase } from "./detect";
import { MAX_RESIDENT_PAIRS, TranslationEngine, evictVictim } from "./engine";
import { isDownloaded, listDownloaded, legs, modelDir, remove, selectFiles, type ModelRecord } from "./models";
import { applyScript } from "./pipeline";

const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "drift-tr-test-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const RUSSIAN = "Москва – столица России и крупнейший город страны. Первое упоминание о городе относится к тысяча сто сорок седьмому году.";
const ENGLISH = "Indonesia lies on the Pacific Ring of Fire, an area of significant volcanic and tectonic activity. The archipelago is located between plates.";
const GERMAN = "Berlin ist die Hauptstadt der Bundesrepublik Deutschland und mit rund dreieinhalb Millionen Einwohnern die bevölkerungsreichste Stadt.";
const page = (lang: string, text: string) => JSON.stringify({ lang, text });

describe("language of a page", () => {
  it("tells Russian, English and German", () => {
    expect(detect(RUSSIAN)).toBe("ru");
    expect(detect(ENGLISH)).toBe("en");
    expect(detect(GERMAN)).toBe("de");
  });

  it("refuses to guess from too little text", () => {
    expect(detect("Hello")).toBeNull();
    expect(detect("   ")).toBeNull();
    expect(detect("")).toBeNull();
  });

  it("a declared language beats a confused guess, but a template default of English does not beat the text", () => {
    const french = "Le rendez-vous des artistes et de la musique pour tous les amateurs, avec une soirée magnifique dans la salle principale de la ville.";
    expect(detectPage(page("ru-RU", french))).toBe("ru");
    expect(detectPage(page("en", RUSSIAN))).toBe("ru");
    expect(detectPage(page("", RUSSIAN))).toBe("ru");
    expect(detectPage(page("xx-YY", RUSSIAN))).toBe("ru");
  });

  it("normalises declared codes", () => {
    expect(declaredLanguage("zh-Hans")).toBe("zh");
    expect(declaredLanguage("no")).toBe("nb");
    expect(declaredLanguage(" DE_at ")).toBe("de");
    expect(declaredLanguage("")).toBeNull();
    expect(declaredLanguage("xx")).toBeNull();
  });
});

describe("language of a few words", () => {
  it("short phrases are told by their alphabet", () => {
    expect(detectPhrase("привет, как дела")).toBe("ru");
    expect(detectPhrase("привіт", "uk-UA")).toBe("uk");
    expect(detectPhrase("hello there")).toBe("en");
    expect(detectPhrase("Guten Tag", "de")).toBe("de");
    expect(detectPhrase("こんにちは")).toBe("ja");
  });

  it("an unsure Latin guess falls back to English, and a hint in another alphabet is ignored", () => {
    expect(detectPhrase("Guten Tag", "ru")).toBe("en");
    expect(detectPhrase("спасибо", "en")).toBe("ru");
  });

  it("the surrounding paragraph settles a short phrase", () => {
    const paragraph = "Der Bundestag hat heute ein neues Gesetz beschlossen, das die Regeln fuer den Wohnungsbau in den grossen Staedten deutlich vereinfachen soll.";
    expect(detectPhrase("Guten Tag", "ru", paragraph)).toBe("de");
  });
});

describe("models", () => {
  const record = (name: string, kind: string, size: number, version = "1.0", from = "ru", to = "en"): ModelRecord => ({
    name,
    fromLang: from,
    toLang: to,
    fileType: kind,
    version,
    attachment: { location: `loc/${name}`, hash: "deadbeef", size },
  });

  it("a language code cannot leave the models folder", () => {
    const root = tmp();
    expect(modelDir(root, "ru", "en")).toBe(path.join(root, "ruen"));
    for (const [s, t] of [["..", "/.."], ["..", "\\.."], ["ru", "../.."], ["", "en"], ["r/u", "en"], ["ru", "e:n"]]) {
      expect(modelDir(root, s, t)).toBe(path.join(root, ".invalid"));
    }
  });

  it("a record that names a path outside the folder is never chosen", () => {
    const chosen = selectFiles([record("../../settings.json", "model", 1), record("model.ruen.intgemm.alphas.bin", "model", 1), record("vocab.ruen.spm", "vocab", 1)], "ru", "en");
    expect(chosen?.map((r) => r.name)).toEqual(["model.ruen.intgemm.alphas.bin", "vocab.ruen.spm"]);
  });

  it("prefers the small model, then the newest, and takes the vocabulary and shortlist of the same release", () => {
    const MB = 1024 * 1024;
    const chosen = selectFiles(
      [
        record("model.base", "model", 60 * MB, "2.0"),
        record("vocab.base", "vocab", MB, "2.0"),
        record("model.tiny1", "model", 17 * MB, "1.0"),
        record("vocab.tiny1", "vocab", MB, "1.0"),
        record("model.tiny2", "model", 17 * MB, "1.10"),
        record("vocab.tiny2", "vocab", MB, "1.10"),
        record("lex.tiny2", "lex", MB, "1.10"),
        record("lex.tiny1", "lex", MB, "1.0"),
      ],
      "ru",
      "en",
    );
    expect(chosen?.map((r) => r.name)).toEqual(["model.tiny2", "vocab.tiny2", "lex.tiny2"]);
    expect(selectFiles([record("model.x", "model", 1)], "ru", "en")).toBeNull();
    expect(selectFiles([], "ru", "en")).toBeNull();
  });

  it("a direction counts only once its files and the marker are there; removing it empties the folder", () => {
    const root = tmp();
    const dir = modelDir(root, "ru", "en");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "model.ruen.intgemm.alphas.bin"), "m");
    fs.writeFileSync(path.join(dir, "vocab.ruen.spm"), "v");
    expect(isDownloaded(root, "ru", "en")).toBe(false);
    fs.writeFileSync(path.join(dir, ".release"), "1");
    expect(isDownloaded(root, "ru", "en")).toBe(true);
    expect(listDownloaded(root).map((m) => [m.from, m.to])).toEqual([["ru", "en"]]);
    expect(remove(root, "ru", "en")).toBe(true);
    expect(remove(root, "ru", "en")).toBe(false);
    expect(isDownloaded(root, "ru", "en")).toBe(false);
  });

  it("a pivot goes through English", () => {
    expect(legs("ru", "de", "pivot")).toEqual([["ru", "en"], ["en", "de"]]);
    expect(legs("ru", "en", "direct")).toEqual([["ru", "en"]]);
  });
});

describe("segment cache", () => {
  it("gives a stored segment back, in place among misses, and counts them", () => {
    const cache = new SegmentCache();
    cache.store("en", "ru", ["Home"], ["Главная"]);
    expect(cache.lookup("en", "ru", ["About", "Home", "Contact"])).toEqual([null, "Главная", null]);
    expect(cache.stats()).toEqual([1, 2, 1]);
  });

  it("the direction is part of the key; mismatched or empty stores keep nothing", () => {
    const cache = new SegmentCache();
    cache.store("en", "ru", ["Home"], ["Главная"]);
    expect(cache.lookup("en", "de", ["Home"])).toEqual([null]);
    expect(cache.lookup("fr", "ru", ["Home"])).toEqual([null]);
    cache.store("en", "ru", ["a", "b"], ["А"]);
    cache.store("en", "ru", ["c"], [""]);
    expect(cache.lookup("en", "ru", ["a", "c"])).toEqual([null, null]);
    cache.clear();
    expect(cache.stats()).toEqual([0, 0, 0]);
  });

  it("stays bounded and keeps what was used last", () => {
    const cache = new SegmentCache();
    const sources = Array.from({ length: 20_000 }, (_, i) => `s${i}`);
    cache.store("en", "ru", sources, sources.map((s) => `t${s}`));
    cache.lookup("en", "ru", ["s0"]);
    const more = Array.from({ length: 100 }, (_, i) => `x${i}`);
    cache.store("en", "ru", more, more);
    expect(cache.stats()[2]).toBeLessThanOrEqual(20_000);
    expect(cache.lookup("en", "ru", ["s0"])).toEqual(["ts0"]);
    expect(cache.lookup("en", "ru", ["s1"])).toEqual([null]);
  });
});

describe("engine bookkeeping", () => {
  const held = (pairs: [string, number][]) => new Map(pairs);

  it("nothing is dropped below the bound, the oldest goes above it, and the new one never does", () => {
    expect(evictVictim(held([["fr-en", 1], ["en-ru", 2]]), "en-ru")).toBeNull();
    const five: [string, number][] = [["fr-en", 7], ["en-ru", 9], ["de-en", 2], ["es-en", 5], ["it-en", 11]];
    expect(five.length).toBeGreaterThan(MAX_RESIDENT_PAIRS);
    expect(evictVictim(held(five), "it-en")).toBe("de-en");
    expect(evictVictim(held([["fr-en", 0], ["en-ru", 9], ["de-en", 8], ["es-en", 5], ["it-en", 11]]), "fr-en")).toBe("es-en");
  });
});

describe("putting translations into a page", () => {
  it("embeds the payload and keeps the original as the hover text", () => {
    const script = applyScript('[{"id":0,"html":"<b>Привет</b>"}]');
    expect(script).toContain("__driftTr");
    expect(script).toContain("Привет");
    expect(script).toContain("innerHTML");
    expect(script).toContain("setAttribute('title'");
    expect(script).toContain("data-drift-translated");
  });
});

const localModels = process.env.DRIFT_TEST_MODELS ?? "";
const enRu = path.join(localModels, "enru");
const haveModel = localModels !== "" && isDownloaded(localModels, "en", "ru");
describe.skipIf(!haveModel)("translation engine on a real model", () => {
  const engine = new TranslationEngine(path.resolve(__dirname, "../../assets/translation/translator-worker.cjs"));
  afterEach(() => undefined);

  it("translates text, keeps the markup of HTML, and hands back one result per segment", async () => {
    await engine.loadModel("en", "ru", enRu);
    expect(engine.isLoaded("en", "ru")).toBe(true);
    const plain = await engine.translate("en", "ru", ["Hello, how are you today?"], false);
    expect(plain[0]).toMatch(/[а-я]/i);
    const html = await engine.translate("en", "ru", ["<b>The quick brown fox</b> jumps over the <i>lazy dog</i>."], true);
    expect(html[0]).toContain("<b>");
    expect(html[0]).toContain("</i>");
    expect(await engine.translate("en", "ru", [], true)).toEqual([]);
    engine.dispose();
  }, 60_000);
});
