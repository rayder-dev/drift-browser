//! Offline neural machine translation.
//!
//! The engine is Marian NMT via bergamot-translator — the same stack Firefox
//! ships — built as static libraries from `third_party/bergamot` and linked in
//! through a C ABI. See that directory's README for the build.
//!
//! Gated behind the `translation` cargo feature, which is off by default: the
//! engine needs a prebuilt bergamot tree that a plain checkout does not have,
//! and the browser has to build without it.

#![allow(dead_code)]

pub mod cache;
pub mod detect;
mod engine;
mod ffi;
pub mod models;
pub mod pipeline;
pub mod selection;

#[allow(unused_imports)]
pub use cache::SegmentCache;
#[allow(unused_imports)]
pub use engine::{TranslationEngine, TranslationError, DEFAULT_WORKERS};

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::Mutex;

    /// Serialises the tests that load or unload models.
    ///
    /// They share one process-wide engine (see `TranslationEngine::shared`),
    /// so running them concurrently would have one test unloading a model
    /// another is mid-translation on.
    static TEST_LOCK: Mutex<()> = Mutex::new(());

    /// Takes `TEST_LOCK`, ignoring poisoning.
    ///
    /// A panicking test poisons the mutex, and `.unwrap()` would then turn one
    /// genuine failure into a cascade of unrelated ones -- which is exactly
    /// what happened here and cost time to read past.
    fn lock() -> std::sync::MutexGuard<'static, ()> {
        TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn engine() -> Result<&'static TranslationEngine, TranslationError> {
        TranslationEngine::shared(2)
    }

    /// Where `fetch-model.ps1` puts a downloaded direction.
    ///
    /// The tests below need a real ~22 MB model, which is not something to
    /// download from a test run — so they skip themselves when it is absent
    /// rather than failing on a machine that never fetched one.
    fn model_dir(pair: &str) -> Option<PathBuf> {
        let base = dirs_local_appdata()?
            .join("com.rayder.my-browser")
            .join("translation-models")
            .join(pair)
            .join("tiny");
        base.join("model.ruen.intgemm.alphas.bin")
            .exists()
            .then_some(base)
    }

    fn dirs_local_appdata() -> Option<PathBuf> {
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
    }

    fn engine_with_ruen() -> Option<(&'static TranslationEngine, PathBuf)> {
        let dir = model_dir("ruen")?;
        let engine = engine().expect("engine");
        engine.load_model("ru", "en", &dir).expect("load ru-en");
        Some((engine, dir))
    }

    #[test]
    fn engine_can_be_created() {
        let _guard = lock();
        let engine = engine().expect("engine");
        assert!(!engine.is_loaded("xx", "yy"));
    }

    #[test]
    fn loading_a_missing_directory_reports_an_error() {
        let _guard = lock();
        let engine = engine().expect("engine");
        let err = engine
            .load_model("xx", "yy", &PathBuf::from("no/such/directory"))
            .expect_err("should fail");
        assert!(
            err.to_string().contains("not a directory"),
            "unexpected error: {err}"
        );
    }

    /// Translating without a loaded model must fail rather than crash — this
    /// is the path a race between an LRU eviction and an in-flight page
    /// translation takes.
    #[test]
    fn translating_an_unloaded_pair_fails_cleanly() {
        let _guard = lock();
        let engine = engine().expect("engine");
        let err = engine
            .translate("xx", "yy", &["Привет".to_string()])
            .expect_err("should fail");
        assert!(err.to_string().contains("not loaded"), "unexpected: {err}");
    }

    #[test]
    fn empty_batch_is_not_an_error() {
        let engine = engine().expect("engine");
        assert!(engine.translate("ru", "en", &[]).expect("ok").is_empty());
    }

    #[test]
    fn translates_a_batch() {
        let _guard = lock();
        let Some((engine, _dir)) = engine_with_ruen() else {
            eprintln!("skipped: no ru-en model; run third_party/bergamot/fetch-model.ps1");
            return;
        };
        let segments = vec![
            "Москва – столица России.".to_string(),
            String::new(),
            "Первое упоминание о городе относится к 1147 году.".to_string(),
        ];
        let out = engine.translate("ru", "en", &segments).expect("translate");

        assert_eq!(out.len(), segments.len(), "one output per input");
        assert_eq!(out[1], "", "blank segment passes through untouched");
        assert!(out[0].contains("Moscow"), "got: {:?}", out[0]);
        assert!(out[2].contains("1147"), "numbers survive: {:?}", out[2]);
    }

    #[test]
    fn preserves_inline_html() {
        let _guard = lock();
        let Some((engine, _dir)) = engine_with_ruen() else {
            eprintln!("skipped: no ru-en model");
            return;
        };
        let html = vec![
            "<p>Москва – <b>столица</b> России и <a href=\"/city\">крупнейший город</a>.</p>"
                .to_string(),
        ];
        let out = engine.translate_html("ru", "en", &html).expect("translate");
        assert!(out[0].contains("<b>"), "tags kept: {:?}", out[0]);
        assert!(out[0].contains("href=\"/city\""), "href kept: {:?}", out[0]);
    }

    #[test]
    fn models_can_be_unloaded_and_reloaded() {
        let _guard = lock();
        let Some((engine, dir)) = engine_with_ruen() else {
            eprintln!("skipped: no ru-en model");
            return;
        };
        assert!(engine.loaded_pairs().contains(&"ru-en".to_string()));

        assert!(engine.unload_model("ru", "en"));
        assert!(!engine.is_loaded("ru", "en"));
        assert!(!engine.unload_model("ru", "en"), "second unload is a no-op");
        assert!(!engine.loaded_pairs().contains(&"ru-en".to_string()));

        engine.load_model("ru", "en", &dir).expect("reload");
        let out = engine
            .translate("ru", "en", &["Проверка.".to_string()])
            .expect("translate after reload");
        assert!(!out[0].is_empty());
    }

    /// The regression this pipeline exists for.
    ///
    /// A Wikipedia sentence is split across many text nodes by its links.
    /// Translated node by node, each link label reaches the model alone and
    /// comes back in dictionary form — nominative, capitalised, agreeing with
    /// nothing ("Ударить США как Категория 5 на этом Шкала Саффира"). Sent as
    /// one HTML block the model sees the sentence and inflects correctly.
    #[test]
    fn a_link_heavy_sentence_keeps_its_markup() {
        let _guard = lock();
        let Some((engine, dir)) = engine_with_ruen() else {
            eprintln!("skipped: no model");
            return;
        };
        let _ = dir;
        let Ok(()) = engine.load_model("en", "ru", &model_dir_for("enru")) else {
            eprintln!("skipped: no en-ru model");
            return;
        };

        let block = "<p>Camille was one of four <a href=\"/atl\">Atlantic hurricanes</a> to                      <a href=\"/lf\">make landfall</a> in the US as a <a href=\"/c5\">Category 5</a>                      on the <a href=\"/ss\">Saffir-Simpson scale</a>, with                      <a href=\"/msw\">maximum sustained winds</a> of 175 miles per hour.</p>";
        let out = engine
            .translate_html("en", "ru", &[block.to_string()])
            .expect("translate");

        eprintln!(
            "
--- IN  ---
{block}
--- OUT ---
{}
",
            out[0]
        );

        for href in ["/atl", "/lf", "/c5", "/ss", "/msw"] {
            assert!(out[0].contains(href), "lost {href} in: {}", out[0]);
        }
        assert!(out[0].starts_with("<p>"), "block wrapper lost: {}", out[0]);
    }

    /// Model directory for a pair other than ru-en.
    fn model_dir_for(pair: &str) -> PathBuf {
        dirs_local_appdata()
            .expect("LOCALAPPDATA")
            .join("com.rayder.my-browser")
            .join("translation-models")
            .join(pair)
    }

    /// The engine is shared across threads in the browser, so this has to hold.
    #[test]
    fn is_usable_from_several_threads() {
        let _guard = lock();
        let Some((engine, _dir)) = engine_with_ruen() else {
            eprintln!("skipped: no ru-en model");
            return;
        };
        let handles: Vec<_> = (0..4)
            .map(|i| {
                std::thread::spawn(move || {
                    let engine = engine;
                    let text = format!("Это предложение номер {i}.");
                    engine.translate("ru", "en", &[text]).expect("translate")
                })
            })
            .collect();
        for handle in handles {
            let out = handle.join().expect("thread");
            assert_eq!(out.len(), 1);
            assert!(!out[0].trim().is_empty());
        }
    }
}
