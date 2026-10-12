//! Safe Rust wrapper over the Marian/bergamot translation engine.
//!
//! # Threading
//!
//! `translate` blocks its caller until the whole batch is done, so it must
//! never run on the WebView2 UI thread — that thread also services every tab's
//! request handler, and a page-sized batch takes tens of milliseconds. Callers
//! belong on `spawn_blocking`.
//!
//! The C++ side owns a pool of worker threads and is internally synchronised,
//! which is why this is `Send + Sync` and can live in Tauri managed state
//! behind an `Arc` without a `Mutex`.

use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::path::Path;

use super::ffi;

/// Worker threads the engine runs by default.
///
/// Measured on x86-64: 1 → 96 sentences/s, 2 → 205, 4 → 352, 8 → 383, while
/// resident memory grows by roughly 117 MB per worker and 8 workers burn 67%
/// more CPU than 4 for 9% more throughput. Two is the balance a browser wants:
/// the machine is also rendering pages.
pub const DEFAULT_WORKERS: usize = 2;

#[derive(Debug, thiserror::Error)]
pub enum TranslationError {
    #[error("translation engine could not be created: {0}")]
    EngineCreation(String),
    #[error("path contains an interior NUL byte: {0}")]
    InvalidPath(String),
    #[error("{0}")]
    Engine(String),
}

/// Language directions kept resident at once.
///
/// Every loaded direction holds its weights, vocabulary and shortlist in
/// memory — tens of megabytes each — and nothing ever gave any of them back:
/// `unload_model` and `loaded_pairs` were written for an eviction policy that
/// was never added, so a session that read a French page, then a German one,
/// then a Spanish one simply accumulated all of them for the life of the
/// process.
///
/// Four rather than two because a pivot translation needs both of its legs
/// resident at once (`xx-en` and `en-yy`), so a smaller bound would evict one
/// leg to load the other and reload it on the next chunk. Four leaves room for
/// a pivot pair plus the last direct pair, which covers moving between two
/// languages without thrashing.
const MAX_RESIDENT_PAIRS: usize = 4;

pub struct TranslationEngine {
    handle: *mut ffi::DriftTrEngine,
    /// Last-use tick per `"src-tgt"`, for picking an eviction victim.
    recency: parking_lot::Mutex<std::collections::HashMap<String, u64>>,
    tick: std::sync::atomic::AtomicU64,
}

unsafe impl Send for TranslationEngine {}
unsafe impl Sync for TranslationEngine {}

impl TranslationEngine {
    /// The one engine for this process.
    ///
    /// marian registers a process-global spdlog logger named "general" when
    /// its service is constructed, so building a second engine throws
    /// "logger with name 'general' already exists". That is not a limitation
    /// worth fighting -- the browser wants exactly one engine and one worker
    /// pool anyway -- so the constraint is made explicit here rather than left
    /// as a trap for whoever writes the second `new()` call.
    ///
    /// `workers` is honoured only on the first call.
    pub fn shared(workers: usize) -> Result<&'static Self, TranslationError> {
        static ENGINE: std::sync::OnceLock<Result<TranslationEngine, String>> =
            std::sync::OnceLock::new();
        ENGINE
            .get_or_init(|| Self::new(workers).map_err(|e| e.to_string()))
            .as_ref()
            .map_err(|e| TranslationError::EngineCreation(e.clone()))
    }

    /// Prefer [`TranslationEngine::shared`]. Constructing more than one of
    /// these in a process fails -- see that method for why.
    pub fn new(workers: usize) -> Result<Self, TranslationError> {
        let mut error: *mut c_char = std::ptr::null_mut();
        let handle = unsafe { ffi::drift_tr_new(workers.max(1), 0, &mut error) };
        if handle.is_null() {
            return Err(TranslationError::EngineCreation(
                take_error(error).unwrap_or_else(|| "unknown reason".to_string()),
            ));
        }
        Ok(Self {
            handle,
            recency: parking_lot::Mutex::new(std::collections::HashMap::new()),
            tick: std::sync::atomic::AtomicU64::new(0),
        })
    }

    /// Loads a direction, evicting the least recently used one when more than
    /// `MAX_RESIDENT_PAIRS` would otherwise be held.
    ///
    /// This is what callers should use; plain `load_model` never gives
    /// anything back. Eviction is safe against a translation already running
    /// on the victim — the engine reclaims that memory only once the
    /// in-flight batch finishes — and callers reload before every batch
    /// anyway, so the worst an unlucky eviction costs is one reload from
    /// disk rather than a wrong result.
    pub fn load_model_lru(
        &self,
        source: &str,
        target: &str,
        model_dir: &Path,
    ) -> Result<(), TranslationError> {
        self.load_model(source, target, model_dir)?;

        let key = format!("{source}-{target}");
        let now = self.tick.fetch_add(1, std::sync::atomic::Ordering::Relaxed);

        let victim = {
            let mut recency = self.recency.lock();
            recency.insert(key.clone(), now);
            for pair in self.loaded_pairs() {
                recency.entry(pair).or_insert(0);
            }
            recency.retain(|pair, _| self.is_loaded_pair(pair));

            Self::evict_victim(&recency, &key)
        };

        if let Some(victim) = victim {
            if let Some((from, to)) = victim.split_once('-') {
                log::debug!("unloading least recently used translation model {victim}");
                self.unload_model(from, to);
            }
            self.recency.lock().remove(&victim);
        }
        Ok(())
    }

    /// Which pair `load_model_lru` would evict, given a recency map.
    ///
    /// Split out from the load path so the policy can be tested without an
    /// engine: `load_model_lru` needs the real C++ engine and a model on
    /// disk, which no unit test has, but the decision it makes from the
    /// recency map is the part worth pinning.
    fn evict_victim(
        recency: &std::collections::HashMap<String, u64>,
        just_loaded: &str,
    ) -> Option<String> {
        if recency.len() <= MAX_RESIDENT_PAIRS {
            return None;
        }
        recency
            .iter()
            .filter(|(pair, _)| *pair != &just_loaded.to_string())
            .min_by_key(|(_, seen)| **seen)
            .map(|(pair, _)| pair.clone())
    }

    fn is_loaded_pair(&self, pair: &str) -> bool {
        match pair.split_once('-') {
            Some((from, to)) => self.is_loaded(from, to),
            None => false,
        }
    }

    /// Loads a language direction from a directory holding `model.*.bin`,
    /// `vocab.*.spm` and optionally `lex.*.s2t.bin`.
    ///
    /// Loading an already-loaded pair succeeds without doing work.
    pub fn load_model(
        &self,
        source: &str,
        target: &str,
        model_dir: &Path,
    ) -> Result<(), TranslationError> {
        let src = cstring(source)?;
        let tgt = cstring(target)?;
        let dir = cstring(&model_dir.to_string_lossy())?;
        let mut error: *mut c_char = std::ptr::null_mut();

        let ok = unsafe {
            ffi::drift_tr_load_model(
                self.handle,
                src.as_ptr(),
                tgt.as_ptr(),
                dir.as_ptr(),
                &mut error,
            )
        };
        if ok == 1 {
            return Ok(());
        }
        Err(TranslationError::Engine(take_error(error).unwrap_or_else(
            || {
                format!(
                    "failed to load {source}-{target} from {}",
                    model_dir.display()
                )
            },
        )))
    }

    /// Drops a direction. Returns whether it had been loaded.
    ///
    /// Memory is reclaimed once any in-flight translation using it finishes,
    /// so this is not an immediate reclaim — an LRU policy should not expect
    /// the footprint to drop the instant it calls this.
    pub fn unload_model(&self, source: &str, target: &str) -> bool {
        let (Ok(src), Ok(tgt)) = (cstring(source), cstring(target)) else {
            return false;
        };
        unsafe { ffi::drift_tr_unload_model(self.handle, src.as_ptr(), tgt.as_ptr()) == 1 }
    }

    pub fn is_loaded(&self, source: &str, target: &str) -> bool {
        let (Ok(src), Ok(tgt)) = (cstring(source), cstring(target)) else {
            return false;
        };
        unsafe { ffi::drift_tr_is_loaded(self.handle, src.as_ptr(), tgt.as_ptr()) == 1 }
    }

    /// Loaded directions as `"src-tgt"`, for an LRU policy to pick a victim.
    pub fn loaded_pairs(&self) -> Vec<String> {
        let strings = unsafe { ffi::drift_tr_loaded_pairs(self.handle) };
        take_strings(strings)
    }

    /// Translates `segments`, returning one result per input in the same order.
    ///
    /// The whole slice is handed over in one call so the engine can batch
    /// across its workers; translating a page one segment at a time gives up
    /// most of the throughput.
    pub fn translate(
        &self,
        source: &str,
        target: &str,
        segments: &[String],
    ) -> Result<Vec<String>, TranslationError> {
        self.translate_inner(source, target, segments, false)
    }

    /// As `translate`, but each segment is an HTML fragment whose inline tags
    /// are preserved through translation.
    pub fn translate_html(
        &self,
        source: &str,
        target: &str,
        segments: &[String],
    ) -> Result<Vec<String>, TranslationError> {
        self.translate_inner(source, target, segments, true)
    }

    fn translate_inner(
        &self,
        source: &str,
        target: &str,
        segments: &[String],
        html: bool,
    ) -> Result<Vec<String>, TranslationError> {
        if segments.is_empty() {
            return Ok(Vec::new());
        }
        let src = cstring(source)?;
        let tgt = cstring(target)?;

        let owned: Vec<CString> = segments
            .iter()
            .map(|s| CString::new(s.replace('\0', " ")).unwrap_or_default())
            .collect();
        let pointers: Vec<*const c_char> = owned.iter().map(|s| s.as_ptr()).collect();

        let mut error: *mut c_char = std::ptr::null_mut();
        let result = unsafe {
            ffi::drift_tr_translate(
                self.handle,
                src.as_ptr(),
                tgt.as_ptr(),
                pointers.as_ptr(),
                pointers.len(),
                i32::from(html),
                &mut error,
            )
        };

        if result.items.is_null() {
            return Err(TranslationError::Engine(
                take_error(error).unwrap_or_else(|| "translation failed".to_string()),
            ));
        }
        let out = take_strings(result);
        if out.len() != segments.len() {
            return Err(TranslationError::Engine(format!(
                "engine returned {} results for {} segments",
                out.len(),
                segments.len()
            )));
        }
        Ok(out)
    }
}

impl Drop for TranslationEngine {
    fn drop(&mut self) {
        unsafe { ffi::drift_tr_free(self.handle) };
    }
}

fn cstring(value: &str) -> Result<CString, TranslationError> {
    CString::new(value).map_err(|_| TranslationError::InvalidPath(value.to_string()))
}

/// Consumes an error string from the C layer, freeing it.
fn take_error(error: *mut c_char) -> Option<String> {
    if error.is_null() {
        return None;
    }
    let message = unsafe { CStr::from_ptr(error) }
        .to_string_lossy()
        .into_owned();
    unsafe { ffi::drift_tr_free_string(error) };
    Some(message)
}

/// Consumes a string array from the C layer, freeing it.
fn take_strings(strings: ffi::DriftTrStrings) -> Vec<String> {
    if strings.items.is_null() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(strings.len);
    for i in 0..strings.len {
        let ptr = unsafe { *strings.items.add(i) };
        if ptr.is_null() {
            out.push(String::new());
            continue;
        }
        out.push(
            unsafe { CStr::from_ptr(ptr) }
                .to_string_lossy()
                .into_owned(),
        );
    }
    unsafe { ffi::drift_tr_free_strings(strings) };
    out
}

#[cfg(test)]
mod lru_tests {
    use super::{TranslationEngine, MAX_RESIDENT_PAIRS};
    use std::collections::HashMap;

    fn map(pairs: &[(&str, u64)]) -> HashMap<String, u64> {
        pairs.iter().map(|(p, t)| (p.to_string(), *t)).collect()
    }

    #[test]
    fn nothing_is_evicted_below_the_bound() {
        let held = map(&[("fr-en", 1), ("en-ru", 2)]);
        assert!(held.len() <= MAX_RESIDENT_PAIRS);
        assert_eq!(TranslationEngine::evict_victim(&held, "en-ru"), None);
    }

    #[test]
    fn the_least_recently_used_pair_is_the_victim() {
        let held = map(&[
            ("fr-en", 7),
            ("en-ru", 9),
            ("de-en", 2),
            ("es-en", 5),
            ("it-en", 11),
        ]);
        assert_eq!(
            TranslationEngine::evict_victim(&held, "it-en").as_deref(),
            Some("de-en")
        );
    }

    /// The pair just loaded is the one about to be translated with, so it is
    /// never the victim even when its tick is the oldest in the map.
    #[test]
    fn the_pair_just_loaded_is_never_evicted() {
        let held = map(&[
            ("fr-en", 0),
            ("en-ru", 9),
            ("de-en", 8),
            ("es-en", 5),
            ("it-en", 11),
        ]);
        assert_eq!(
            TranslationEngine::evict_victim(&held, "fr-en").as_deref(),
            Some("es-en")
        );
    }
}
