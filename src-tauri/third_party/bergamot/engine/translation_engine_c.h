// C ABI over TranslationEngine, for Rust FFI.
//
// Kept deliberately narrow: an opaque handle, plain C strings, and explicit
// ownership. Every pointer this returns is owned by the caller and must be
// released with the matching drift_tr_free_* function -- Rust wraps these in
// Drop impls, so the rule is enforced on that side rather than by discipline
// here.
//
// No function in this header throws. C++ exceptions are caught at the boundary
// and turned into a false/NULL return plus an error string, because an
// exception unwinding into Rust is undefined behaviour.

#ifndef DRIFT_TRANSLATION_ENGINE_C_H
#define DRIFT_TRANSLATION_ENGINE_C_H

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct drift_tr_engine drift_tr_engine;

/// An owned array of NUL-terminated UTF-8 strings.
typedef struct {
  char** items;
  size_t len;
} drift_tr_strings;

/// Creates an engine with `workers` translation threads.
///
/// Returns NULL on failure and sets `*out_error` to an owned string; a silent
/// NULL would leave the caller guessing between "out of memory" and "marian
/// rejected the configuration", which are very different problems.
drift_tr_engine* drift_tr_new(size_t workers, size_t cache_size_items, char** out_error);

void drift_tr_free(drift_tr_engine* engine);

/// Loads a direction from `model_dir`. Returns 1 on success, 0 on failure.
///
/// On failure `*out_error` is set to an owned string that the caller must
/// release with drift_tr_free_string. On success it is left untouched.
int drift_tr_load_model(drift_tr_engine* engine, const char* source_lang,
                        const char* target_lang, const char* model_dir,
                        char** out_error);

int drift_tr_unload_model(drift_tr_engine* engine, const char* source_lang,
                          const char* target_lang);

int drift_tr_is_loaded(const drift_tr_engine* engine, const char* source_lang,
                       const char* target_lang);

/// Language pairs currently loaded, as "src-tgt" strings.
drift_tr_strings drift_tr_loaded_pairs(const drift_tr_engine* engine);

/// Translates `len` segments. `html` non-zero selects HTML-preserving mode.
///
/// On success returns an array of exactly `len` strings in input order. On
/// failure returns {NULL, 0} and sets `*out_error`. A partial result is never
/// returned -- see TranslationEngine::translate for why.
drift_tr_strings drift_tr_translate(drift_tr_engine* engine, const char* source_lang,
                                    const char* target_lang, const char* const* segments,
                                    size_t len, int html, char** out_error);

void drift_tr_free_strings(drift_tr_strings strings);
void drift_tr_free_string(char* s);

#ifdef __cplusplus
}  // extern "C"
#endif

#endif  // DRIFT_TRANSLATION_ENGINE_C_H
