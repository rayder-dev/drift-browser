import { detectAll } from "tinyld";

const KNOWN = new Set([
  "ar", "az", "be", "bn", "bg", "ca", "cs", "da", "de", "el", "en", "eo", "et", "fi", "fr", "gu", "he", "hi", "hr", "hu",
  "id", "it", "ja", "ka", "ko", "lt", "lv", "mk", "nl", "nb", "pa", "fa", "pl", "pt", "ro", "ru", "sk", "sl", "es", "sr",
  "sv", "ta", "te", "th", "tr", "uk", "ur", "vi", "zh",
]);

export function declaredLanguage(lang: string): string | null {
  const primary = lang.trim().split(/[-_]/)[0]?.toLowerCase() ?? "";
  const code = primary === "no" || primary === "nn" ? "nb" : primary === "iw" ? "he" : primary;
  return KNOWN.has(code) ? code : null;
}

export function detect(sample: string): string | null {
  const text = sample.trim();
  if ([...text].length < 40) return null;
  const ranked = detectAll(text);
  const top = ranked[0];
  if (!top || top.accuracy < 0.05) return null;
  const second = ranked[1]?.accuracy ?? 0;
  if (second > 0 && top.accuracy < second * 2) return null;
  const code = top.lang === "no" ? "nb" : top.lang;
  return KNOWN.has(code) ? code : null;
}

export function detectPage(raw: string): string | null {
  let sample: { lang?: unknown; text?: unknown };
  try {
    sample = JSON.parse(raw) as typeof sample;
  } catch {
    return detect(raw);
  }
  const detected = detect(typeof sample.text === "string" ? sample.text : "");
  const declared = declaredLanguage(typeof sample.lang === "string" ? sample.lang : "");
  if (declared === "en") return detected ?? declared;
  return declared ?? detected;
}

type Script = "Cyrillic" | "Latin" | "Arabic" | "Devanagari" | "Greek" | "Hebrew" | "Hangul" | "Kana" | "Han" | "Thai" | "Georgian" | "Bengali" | "Gujarati" | "Gurmukhi" | "Tamil" | "Telugu";

const SCRIPT_PATTERNS: [Script, RegExp][] = [
  ["Cyrillic", /\p{Script=Cyrillic}/gu],
  ["Latin", /\p{Script=Latin}/gu],
  ["Arabic", /\p{Script=Arabic}/gu],
  ["Devanagari", /\p{Script=Devanagari}/gu],
  ["Greek", /\p{Script=Greek}/gu],
  ["Hebrew", /\p{Script=Hebrew}/gu],
  ["Hangul", /\p{Script=Hangul}/gu],
  ["Kana", /[\p{Script=Hiragana}\p{Script=Katakana}]/gu],
  ["Han", /\p{Script=Han}/gu],
  ["Thai", /\p{Script=Thai}/gu],
  ["Georgian", /\p{Script=Georgian}/gu],
  ["Bengali", /\p{Script=Bengali}/gu],
  ["Gujarati", /\p{Script=Gujarati}/gu],
  ["Gurmukhi", /\p{Script=Gurmukhi}/gu],
  ["Tamil", /\p{Script=Tamil}/gu],
  ["Telugu", /\p{Script=Telugu}/gu],
];

export function dominantScript(text: string): Script | null {
  let best: Script | null = null;
  let most = 0;
  for (const [script, pattern] of SCRIPT_PATTERNS) {
    const n = text.match(pattern)?.length ?? 0;
    if (n > most) {
      most = n;
      best = script;
    }
  }
  return best;
}

const FAMILIES: Partial<Record<Script, string[]>> = {
  Cyrillic: ["ru", "uk", "be", "bg", "sr", "mk"],
  Latin: ["en", "de", "fr", "es", "it", "pt", "nl", "pl", "cs", "sk", "sl", "hr", "ro", "hu", "fi", "et", "lv", "lt", "da", "sv", "nb", "ca", "tr", "az", "id", "vi", "eo"],
  Arabic: ["ar", "fa", "ur"],
  Devanagari: ["hi"],
  Greek: ["el"],
  Hebrew: ["he"],
  Hangul: ["ko"],
  Kana: ["ja"],
  Han: ["zh", "ja"],
  Thai: ["th"],
  Georgian: ["ka"],
  Bengali: ["bn"],
  Gujarati: ["gu"],
  Gurmukhi: ["pa"],
  Tamil: ["ta"],
  Telugu: ["te"],
};

export function detectPhrase(text: string, hint?: string | null, context?: string | null): string | null {
  const direct = detect(text);
  if (direct) return direct;
  const script = dominantScript(text);
  if (!script) return null;
  const family = FAMILIES[script];
  if (!family) return null;
  const declared = hint ? declaredLanguage(hint) : null;
  const fromContext = context && dominantScript(context) === script ? detect(context) : null;
  if (fromContext && family.includes(fromContext)) return fromContext;
  if (declared && family.includes(declared)) return declared;
  if (script === "Latin") {
    const top = detectAll(text.trim())[0];
    const code = top?.lang === "no" ? "nb" : top?.lang;
    if (code && top.accuracy >= 0.5 && family.includes(code)) return code;
  }
  return family[0];
}
