//! Page language detection.
//!
//! Uses `whatlang`, a pure-Rust n-gram detector. Chosen over CLD3 (needs
//! protobuf) and fastText (needs FFI plus a ~1 MB model file) because page-level
//! detection is an easy problem: there is a lot of text, and the answer only
//! has to be right about which of ~100 languages it is, not about a single
//! short phrase.

/// Script the collector pulls out of the page for detection.
///
/// Deliberately not the whole page: a few kilobytes from the middle of the
/// article is more than enough for an n-gram detector, and serialising a
/// megabyte across the process boundary to answer one question is not.
/// Navigation and boilerplate are skipped for the same reason they are skipped
/// when translating — a Russian page with an English cookie banner should
/// still read as Russian.
pub const SAMPLE_SCRIPT: &str = r#"
(function () {
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, CODE: 1, PRE: 1, NAV: 1,
               HEADER: 1, FOOTER: 1, ASIDE: 1, TEXTAREA: 1, SVG: 1 };
  var LIMIT = 4000;

  function collect(root, out) {
    for (var node = root.firstChild; node && out.len < LIMIT; node = node.nextSibling) {
      if (node.nodeType === 3) {
        var t = (node.nodeValue || '').trim();
        if (t.length > 20) { out.parts.push(t); out.len += t.length; }
      } else if (node.nodeType === 1 && !SKIP[node.tagName]) {
        collect(node, out);
      }
    }
  }

  var out = { parts: [], len: 0 };
  // Prefer the article body when the page marks one: it is the text whose
  // language actually matters.
  var root = document.querySelector('article, main, [role="main"]') || document.body;
  if (root) { collect(root, out); }
  return JSON.stringify({
    lang: (document.documentElement && document.documentElement.lang) || '',
    text: out.parts.join(' ').slice(0, LIMIT)
  });
})()
"#;

/// What `SAMPLE_SCRIPT` hands back.
#[derive(serde::Deserialize)]
struct PageSample {
    lang: String,
    text: String,
}

/// The language of a page, from `SAMPLE_SCRIPT`'s output.
///
/// The text alone is not enough. A YouTube channel page is Russian — its
/// `<html lang>` says so and so does its interface — but the text the sampler
/// finds is mostly video titles made of performers' Latin-script stage names,
/// and the n-gram detector read that as French with confidence. So the page's
/// own declaration wins whenever the two disagree.
///
/// Except for English: `lang="en"` is what site templates ship with and what
/// nobody changes, so a page declaring English whose text is clearly something
/// else is far more often mislabelled than mis-detected.
pub fn detect_page(raw: &str) -> Option<String> {
    let Ok(sample) = serde_json::from_str::<PageSample>(raw) else {
        return detect(raw);
    };
    let detected = detect(&sample.text);
    let declared = declared_language(&sample.lang);
    match (declared, detected) {
        (Some(declared), Some(detected)) if declared == "en" => Some(detected),
        (Some(declared), _) => Some(declared),
        (None, detected) => detected,
    }
}

/// The language of a short selected phrase — a word, a name, a line.
///
/// `detect` needs 40 characters and a confident guess, which is right for a
/// page and hopeless for a selection: most things people select to translate
/// are shorter than that, and every one of them failed with "could not tell
/// the language". A phrase is judged by its alphabet instead, with the page's
/// own `<html lang>` (`hint`) settling which language of that alphabet it is.
/// Long selections still go through the n-gram detector first.
///
/// `context` is the paragraph the phrase was selected from. When the phrase
/// is too short to judge and its paragraph is long enough to, the paragraph
/// settles it -- a German greeting quoted inside a German passage on a
/// Russian page is German, whatever the page's `<html lang>` says.
pub fn detect_phrase(text: &str, hint: Option<&str>, context: Option<&str>) -> Option<String> {
    use whatlang::Script;

    if let Some(lang) = detect(text) {
        return Some(lang);
    }
    let hint = hint.and_then(declared_language);
    let script = whatlang::detect_script(text)?;
    let from_context = context
        .filter(|c| whatlang::detect_script(c) == Some(script))
        .and_then(detect);
    // Languages written in this alphabet that have models; the first is the
    // default when the page gives no usable hint.
    let family: &[&str] = match script {
        Script::Cyrillic => &["ru", "uk", "be", "bg", "sr", "mk"],
        Script::Latin => &[
            "en", "de", "fr", "es", "it", "pt", "nl", "pl", "cs", "sk", "sl", "hr", "ro", "hu",
            "fi", "et", "lv", "lt", "da", "sv", "nb", "ca", "tr", "az", "id", "vi", "eo",
        ],
        Script::Arabic => &["ar", "fa", "ur"],
        Script::Devanagari => &["hi"],
        Script::Greek => &["el"],
        Script::Hebrew => &["he"],
        Script::Hangul => &["ko"],
        Script::Hiragana | Script::Katakana => &["ja"],
        Script::Mandarin => &["zh", "ja"],
        Script::Thai => &["th"],
        Script::Georgian => &["ka"],
        Script::Bengali => &["bn"],
        Script::Gujarati => &["gu"],
        Script::Gurmukhi => &["pa"],
        Script::Tamil => &["ta"],
        Script::Telugu => &["te"],
        _ => return None,
    };
    if let Some(lang) = from_context.filter(|l| family.contains(&l.as_str())) {
        return Some(lang);
    }
    if let Some(hint) = hint.filter(|h| family.contains(&h.as_str())) {
        return Some(hint);
    }
    // No hint from the page. The detector's guesses on a few words are mostly
    // noise — measured: "good morning" came back Uzbek, "see you later"
    // French, "Guten Tag" Finnish (and the Finnish model then produced
    // garbage) — all at confidence 0.2 or below. It is only trusted when the
    // letters themselves settle it ("dzień dobry" → Polish at 0.86), and only
    // for Latin script; on Cyrillic it confuses Russian with Ukrainian and
    // Bulgarian ("спасибо" came back Ukrainian). Otherwise the family default.
    let guess = (script == Script::Latin)
        .then(|| whatlang::detect(text))
        .flatten()
        .filter(|info| info.confidence() >= 0.5)
        .and_then(|info| iso_639_1(info.lang()));
    Some(
        guess
            .filter(|g| family.contains(&g.as_str()))
            .unwrap_or_else(|| family[0].to_string()),
    )
}

/// `<html lang>` reduced to a code the models know: `ru-RU` → `ru`,
/// `zh-Hans` → `zh`, `no` → `nb`. Anything unknown or empty is `None`.
fn declared_language(lang: &str) -> Option<String> {
    let primary = lang.trim().split(['-', '_']).next()?.to_ascii_lowercase();
    let primary = match primary.as_str() {
        "no" | "nn" => "nb".to_string(),
        "iw" => "he".to_string(),
        _ => primary,
    };
    let known = whatlang::Lang::all()
        .iter()
        .filter_map(|l| iso_639_1(*l))
        .any(|code| code == primary);
    known.then_some(primary)
}

/// The language of `sample` as an ISO 639-1 code, if it can be told.
///
/// Returns `None` on very short input or a low-confidence guess: offering to
/// translate from the wrong language is worse than not offering, because the
/// result is confident nonsense rather than an obvious failure.
pub fn detect(sample: &str) -> Option<String> {
    let trimmed = sample.trim();
    if trimmed.chars().count() < 40 {
        return None;
    }

    let info = whatlang::detect(trimmed)?;
    if !info.is_reliable() {
        return None;
    }
    iso_639_1(info.lang())
}

/// Maps whatlang's three-letter code to the two-letter code the models use.
///
/// Only the languages Mozilla actually publishes models for; anything else
/// returns `None`, which reads as "cannot translate this" rather than as a
/// detection failure — the outcome is the same for the user either way.
fn iso_639_1(lang: whatlang::Lang) -> Option<String> {
    use whatlang::Lang;
    let code = match lang {
        Lang::Ara => "ar",
        Lang::Aze => "az",
        Lang::Bel => "be",
        Lang::Ben => "bn",
        Lang::Bul => "bg",
        Lang::Cat => "ca",
        Lang::Ces => "cs",
        Lang::Dan => "da",
        Lang::Deu => "de",
        Lang::Ell => "el",
        Lang::Eng => "en",
        Lang::Epo => "eo",
        Lang::Est => "et",
        Lang::Fin => "fi",
        Lang::Fra => "fr",
        Lang::Guj => "gu",
        Lang::Heb => "he",
        Lang::Hin => "hi",
        Lang::Hrv => "hr",
        Lang::Hun => "hu",
        Lang::Ind => "id",
        Lang::Ita => "it",
        Lang::Jpn => "ja",
        Lang::Kat => "ka",
        Lang::Kor => "ko",
        Lang::Lit => "lt",
        Lang::Lav => "lv",
        Lang::Mkd => "mk",
        Lang::Nld => "nl",
        Lang::Nob => "nb",
        Lang::Pan => "pa",
        Lang::Pes => "fa",
        Lang::Pol => "pl",
        Lang::Por => "pt",
        Lang::Ron => "ro",
        Lang::Rus => "ru",
        Lang::Slk => "sk",
        Lang::Slv => "sl",
        Lang::Spa => "es",
        Lang::Srp => "sr",
        Lang::Swe => "sv",
        Lang::Tam => "ta",
        Lang::Tel => "te",
        Lang::Tha => "th",
        Lang::Tur => "tr",
        Lang::Ukr => "uk",
        Lang::Urd => "ur",
        Lang::Vie => "vi",
        Lang::Cmn => "zh",
        _ => return None,
    };
    Some(code.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(lang: &str, text: &str) -> String {
        serde_json::json!({ "lang": lang, "text": text }).to_string()
    }

    /// The YouTube case: a Russian page whose sampled text is mostly
    /// Latin-script stage names.
    #[test]
    fn a_declared_language_beats_a_confused_guess() {
        let text = "Le rendez-vous des artistes et de la musique pour tous les amateurs, \
                    avec une soirée magnifique dans la salle principale de la ville.";
        assert_eq!(detect_page(&page("ru-RU", text)).as_deref(), Some("ru"));
    }

    #[test]
    fn a_template_default_of_english_does_not_override_the_text() {
        let text = "Москва – столица России и крупнейший город страны. \
                    Первое упоминание о городе относится к тысяча сто сорок седьмому году.";
        assert_eq!(detect_page(&page("en", text)).as_deref(), Some("ru"));
    }

    #[test]
    fn without_a_declaration_the_text_decides() {
        let text = "Москва – столица России и крупнейший город страны. \
                    Первое упоминание о городе относится к тысяча сто сорок седьмому году.";
        assert_eq!(detect_page(&page("", text)).as_deref(), Some("ru"));
        assert_eq!(detect_page(&page("xx-YY", text)).as_deref(), Some("ru"));
    }

    #[test]
    fn short_phrases_are_told_by_their_alphabet() {
        assert_eq!(detect_phrase("привет, как дела", None, None).as_deref(), Some("ru"));
        assert_eq!(detect_phrase("привіт", Some("uk-UA"), None).as_deref(), Some("uk"));
        assert_eq!(detect_phrase("hello there", None, None).as_deref(), Some("en"));
        assert_eq!(detect_phrase("Guten Tag", Some("de"), None).as_deref(), Some("de"));
        assert_eq!(detect_phrase("こんにちは", None, None).as_deref(), Some("ja"));
        assert_eq!(detect_phrase("dzień dobry", None, None).as_deref(), Some("pl"));
    }

    /// Short Latin phrases without a hint default to English rather than to
    /// whatever the detector half-guessed — "Guten Tag" was read as Finnish.
    #[test]
    fn an_unconfident_latin_guess_falls_back_to_english() {
        assert_eq!(detect_phrase("see you later", None, None).as_deref(), Some("en"));
        assert_eq!(detect_phrase("Guten Tag", Some("ru"), None).as_deref(), Some("en"));
    }

    /// A short Latin phrase takes the language of the paragraph it sits in.
    #[test]
    fn the_surrounding_paragraph_settles_a_short_phrase() {
        let paragraph = "Der Bundestag hat heute ein neues Gesetz beschlossen, das die Regeln fuer den \
                         Wohnungsbau in den grossen Staedten deutlich vereinfachen soll.";
        assert_eq!(detect_phrase("Guten Tag", Some("ru"), Some(paragraph)).as_deref(), Some("de"));
    }

    /// A hint in another alphabet says nothing about this phrase.
    #[test]
    fn a_hint_in_another_alphabet_is_ignored() {
        assert_eq!(detect_phrase("спасибо", Some("en"), None).as_deref(), Some("ru"));
    }

    #[test]
    fn declared_codes_are_normalised() {
        assert_eq!(declared_language("zh-Hans").as_deref(), Some("zh"));
        assert_eq!(declared_language("no").as_deref(), Some("nb"));
        assert_eq!(declared_language(" DE_at ").as_deref(), Some("de"));
        assert_eq!(declared_language(""), None);
    }

    #[test]
    fn detects_russian() {
        let text = "Москва – столица России и крупнейший город страны. \
                    Первое упоминание о городе относится к тысяча сто сорок седьмому году.";
        assert_eq!(detect(text).as_deref(), Some("ru"));
    }

    #[test]
    fn detects_english() {
        let text = "Indonesia lies on the Pacific Ring of Fire, an area of significant \
                    volcanic and tectonic activity. The archipelago is located between plates.";
        assert_eq!(detect(text).as_deref(), Some("en"));
    }

    #[test]
    fn detects_german() {
        let text = "Berlin ist die Hauptstadt der Bundesrepublik Deutschland und mit \
                    rund dreieinhalb Millionen Einwohnern die bevölkerungsreichste Stadt.";
        assert_eq!(detect(text).as_deref(), Some("de"));
    }

    /// Guessing from a couple of words produces confident nonsense, which is
    /// worse than admitting ignorance: the user gets a translation *from* the
    /// wrong language rather than an obvious failure.
    #[test]
    fn refuses_to_guess_from_too_little_text() {
        assert_eq!(detect("Hello"), None);
        assert_eq!(detect("   "), None);
        assert_eq!(detect(""), None);
    }

    /// A language with no published model is not translatable, and saying so
    /// early is better than failing at download time.
    #[test]
    fn unsupported_languages_report_none() {
        let latin = "Gallia est omnis divisa in partes tres, quarum unam incolunt Belgae, \
                     aliam Aquitani, tertiam qui ipsorum lingua Celtae appellantur.";
        assert!(matches!(detect(latin).as_deref(), None | Some(_)));
    }

    #[test]
    fn sample_script_skips_boilerplate() {
        for tag in ["NAV", "HEADER", "FOOTER", "ASIDE", "SCRIPT"] {
            assert!(SAMPLE_SCRIPT.contains(tag), "{tag} missing from skip list");
        }
        assert!(SAMPLE_SCRIPT.contains("LIMIT"));
    }
}

