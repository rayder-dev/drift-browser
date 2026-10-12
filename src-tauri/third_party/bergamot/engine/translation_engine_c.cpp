#include "translation_engine_c.h"

#include <cstring>
#include <new>
#include <string>
#include <vector>

#include "translation_engine.h"

namespace {

char* dupString(const std::string& s) {
  // malloc-free pairing is avoided: everything allocated here is released by
  // drift_tr_free_string / drift_tr_free_strings below, which use delete[],
  // so the allocator is consistent across the boundary.
  char* out = new (std::nothrow) char[s.size() + 1];
  if (!out) return nullptr;
  std::memcpy(out, s.c_str(), s.size() + 1);
  return out;
}

void setError(char** out_error, const std::string& message) {
  if (out_error) *out_error = dupString(message);
}

drift_tr_strings toStrings(const std::vector<std::string>& values) {
  drift_tr_strings out{nullptr, 0};
  if (values.empty()) return out;
  out.items = new (std::nothrow) char*[values.size()];
  if (!out.items) return out;
  for (size_t i = 0; i < values.size(); ++i) {
    out.items[i] = dupString(values[i]);
    if (!out.items[i]) {
      // Partially built array: release what exists rather than handing back
      // something with a NULL in the middle that the caller would deref.
      for (size_t j = 0; j < i; ++j) delete[] out.items[j];
      delete[] out.items;
      return drift_tr_strings{nullptr, 0};
    }
  }
  out.len = values.size();
  return out;
}

drift::TranslationEngine* self(drift_tr_engine* e) {
  return reinterpret_cast<drift::TranslationEngine*>(e);
}
const drift::TranslationEngine* self(const drift_tr_engine* e) {
  return reinterpret_cast<const drift::TranslationEngine*>(e);
}

}  // namespace

extern "C" {

drift_tr_engine* drift_tr_new(size_t workers, size_t cache_size_items, char** out_error) {
  try {
    return reinterpret_cast<drift_tr_engine*>(
        new drift::TranslationEngine(workers, cache_size_items));
  } catch (const std::exception& e) {
    setError(out_error, e.what());
    return nullptr;
  } catch (...) {
    setError(out_error, "unknown error while creating the engine");
    return nullptr;
  }
}

void drift_tr_free(drift_tr_engine* engine) {
  delete self(engine);
}

int drift_tr_load_model(drift_tr_engine* engine, const char* source_lang,
                        const char* target_lang, const char* model_dir,
                        char** out_error) {
  if (!engine || !source_lang || !target_lang || !model_dir) {
    setError(out_error, "null argument");
    return 0;
  }
  try {
    std::string error;
    if (self(engine)->loadModel(source_lang, target_lang, model_dir, &error)) return 1;
    setError(out_error, error);
    return 0;
  } catch (const std::exception& e) {
    // marian throws from deep inside model loading; an exception must not
    // unwind past this frame into Rust.
    setError(out_error, e.what());
    return 0;
  } catch (...) {
    setError(out_error, "unknown error while loading model");
    return 0;
  }
}

int drift_tr_unload_model(drift_tr_engine* engine, const char* source_lang,
                          const char* target_lang) {
  if (!engine || !source_lang || !target_lang) return 0;
  try {
    return self(engine)->unloadModel(source_lang, target_lang) ? 1 : 0;
  } catch (...) {
    return 0;
  }
}

int drift_tr_is_loaded(const drift_tr_engine* engine, const char* source_lang,
                       const char* target_lang) {
  if (!engine || !source_lang || !target_lang) return 0;
  try {
    return self(engine)->isLoaded(source_lang, target_lang) ? 1 : 0;
  } catch (...) {
    return 0;
  }
}

drift_tr_strings drift_tr_loaded_pairs(const drift_tr_engine* engine) {
  if (!engine) return drift_tr_strings{nullptr, 0};
  try {
    std::vector<std::string> pairs;
    for (const auto& info : self(engine)->loadedModels()) pairs.push_back(info.pair.str());
    return toStrings(pairs);
  } catch (...) {
    return drift_tr_strings{nullptr, 0};
  }
}

drift_tr_strings drift_tr_translate(drift_tr_engine* engine, const char* source_lang,
                                    const char* target_lang, const char* const* segments,
                                    size_t len, int html, char** out_error) {
  if (!engine || !source_lang || !target_lang || (len > 0 && !segments)) {
    setError(out_error, "null argument");
    return drift_tr_strings{nullptr, 0};
  }
  if (len == 0) return drift_tr_strings{nullptr, 0};

  try {
    std::vector<std::string> input;
    input.reserve(len);
    for (size_t i = 0; i < len; ++i) {
      // A NULL entry is treated as empty rather than rejected: it keeps the
      // output aligned with the input, which the DOM mapping depends on.
      input.emplace_back(segments[i] ? segments[i] : "");
    }

    std::string error;
    auto results = html ? self(engine)->translateHtml(source_lang, target_lang, input, &error)
                        : self(engine)->translate(source_lang, target_lang, input, &error);
    if (results.empty()) {
      setError(out_error, error.empty() ? "translation produced no result" : error);
      return drift_tr_strings{nullptr, 0};
    }
    return toStrings(results);
  } catch (const std::exception& e) {
    setError(out_error, e.what());
    return drift_tr_strings{nullptr, 0};
  } catch (...) {
    setError(out_error, "unknown error while translating");
    return drift_tr_strings{nullptr, 0};
  }
}

void drift_tr_free_strings(drift_tr_strings strings) {
  if (!strings.items) return;
  for (size_t i = 0; i < strings.len; ++i) delete[] strings.items[i];
  delete[] strings.items;
}

void drift_tr_free_string(char* s) {
  delete[] s;
}

}  // extern "C"
