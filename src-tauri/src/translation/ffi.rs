//! Raw bindings to `third_party/bergamot/engine/translation_engine_c.h`.
//!
//! Nothing outside this module should touch these: every function here is
//! `unsafe`, and the ownership rules (every returned pointer must be released
//! with its matching free) are enforced by the safe wrapper in `engine.rs`.

use std::os::raw::{c_char, c_int};

/// Opaque handle to the C++ `drift::TranslationEngine`.
#[repr(C)]
pub struct DriftTrEngine {
    _private: [u8; 0],
}

/// Owned array of NUL-terminated UTF-8 strings returned by the C layer.
#[repr(C)]
pub struct DriftTrStrings {
    pub items: *mut *mut c_char,
    pub len: usize,
}

unsafe extern "C" {
    pub fn drift_tr_new(
        workers: usize,
        cache_size_items: usize,
        out_error: *mut *mut c_char,
    ) -> *mut DriftTrEngine;
    pub fn drift_tr_free(engine: *mut DriftTrEngine);

    pub fn drift_tr_load_model(
        engine: *mut DriftTrEngine,
        source_lang: *const c_char,
        target_lang: *const c_char,
        model_dir: *const c_char,
        out_error: *mut *mut c_char,
    ) -> c_int;

    pub fn drift_tr_unload_model(
        engine: *mut DriftTrEngine,
        source_lang: *const c_char,
        target_lang: *const c_char,
    ) -> c_int;

    pub fn drift_tr_is_loaded(
        engine: *const DriftTrEngine,
        source_lang: *const c_char,
        target_lang: *const c_char,
    ) -> c_int;

    pub fn drift_tr_loaded_pairs(engine: *const DriftTrEngine) -> DriftTrStrings;

    pub fn drift_tr_translate(
        engine: *mut DriftTrEngine,
        source_lang: *const c_char,
        target_lang: *const c_char,
        segments: *const *const c_char,
        len: usize,
        html: c_int,
        out_error: *mut *mut c_char,
    ) -> DriftTrStrings;

    pub fn drift_tr_free_strings(strings: DriftTrStrings);
    pub fn drift_tr_free_string(s: *mut c_char);
}
