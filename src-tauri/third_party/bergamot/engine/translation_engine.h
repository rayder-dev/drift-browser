// A small, stable facade over bergamot-translator.
//
// Everything below is deliberately free of marian and bergamot types: the only
// things crossing this header are std::string, std::vector and bool. That is
// what makes the next step -- a C ABI for Rust FFI -- mechanical rather than a
// redesign, and it keeps marian's headers (which pull in a large chunk of the
// world, and do not compile cleanly under /WX) out of every translation unit
// that merely wants to translate something.
//
// Threading: an instance owns a pool of worker threads and is safe to call
// from any thread, but `translate` blocks its caller until the whole batch is
// done. In the browser this must therefore never be called on the WebView2 UI
// thread -- inference belongs on a Rust worker.

#pragma once

#include <memory>
#include <string>
#include <vector>

namespace drift {

/// Identifies one translation direction, e.g. {"ru", "en"}.
struct LangPair {
  std::string source;
  std::string target;

  bool operator==(const LangPair& other) const {
    return source == other.source && target == other.target;
  }
  /// "ru-en" -- used for logging and as the map key.
  std::string str() const { return source + "-" + target; }
};

/// Memory accounting for one loaded direction, for the LRU eviction policy
/// that has to live above this class.
struct ModelInfo {
  LangPair pair;
  /// Total size of the model files on disk. Note that resident memory is far
  /// larger than this -- measured at roughly 150 MB for a 22 MB model -- so
  /// this is a lower bound, useful for comparing pairs rather than for
  /// predicting footprint.
  size_t diskBytes = 0;
  /// Whether a lexical shortlist was found. Without one the direction still
  /// translates correctly, about 30% slower.
  bool hasShortlist = false;
};

class TranslationEngine {
 public:
  /// `workers` is the number of translation threads shared by all loaded
  /// models. Measured scaling on x86-64: 1 -> 96 sentences/s, 2 -> 205,
  /// 4 -> 352, 8 -> 383, while resident memory grows by roughly 117 MB per
  /// worker. 2 is a reasonable default for a browser; 8 costs 67% more CPU
  /// for 9% more throughput.
  ///
  /// `cacheSizeItems` is bergamot's own history cache (0 disables it). It is
  /// not a substitute for a segment-level cache above this class: it is keyed
  /// on internal sentence representations, not on the source string.
  explicit TranslationEngine(size_t workers = 2, size_t cacheSizeItems = 0);
  ~TranslationEngine();

  TranslationEngine(const TranslationEngine&) = delete;
  TranslationEngine& operator=(const TranslationEngine&) = delete;

  /// Loads a direction from a directory containing the three files a bergamot
  /// model needs: `model.*.bin`, `vocab.*.spm` and (optionally)
  /// `lex.*.s2t.bin`. The files are discovered by pattern rather than named
  /// explicitly, because their names embed the language pair and the download
  /// index does not promise a fixed spelling.
  ///
  /// Returns false and fills `error` if the directory is unusable. Loading an
  /// already-loaded pair is a no-op returning true.
  bool loadModel(const std::string& sourceLang, const std::string& targetLang,
                 const std::string& modelDir, std::string* error = nullptr);

  /// Drops a loaded direction. Returns false if it was not loaded. Memory is
  /// released once any in-flight translation using it completes.
  bool unloadModel(const std::string& sourceLang, const std::string& targetLang);

  bool isLoaded(const std::string& sourceLang, const std::string& targetLang) const;

  /// Currently loaded directions, for an LRU policy to choose a victim from.
  std::vector<ModelInfo> loadedModels() const;

  /// Translates `segments`, returning one result per input in the same order.
  ///
  /// Segments are submitted together so bergamot's batching pool can pack them
  /// across worker threads; translating a page one segment per call would give
  /// up most of the throughput. An empty or whitespace-only segment is passed
  /// through unchanged rather than sent to the model.
  ///
  /// On failure returns an empty vector and fills `error`. A partial result is
  /// never returned: the caller cannot tell which of N strings failed from a
  /// short vector, and silently dropping segments would corrupt the DOM
  /// mapping that Phase 1's pipeline depends on.
  std::vector<std::string> translate(const std::string& sourceLang,
                                     const std::string& targetLang,
                                     const std::vector<std::string>& segments,
                                     std::string* error = nullptr);

  /// As `translate`, but each segment is an HTML fragment: tags are preserved
  /// and re-inserted around the translated text. This is bergamot's own HTML
  /// mode, and it is why the DOM pipeline does not have to reassemble inline
  /// markup by hand.
  std::vector<std::string> translateHtml(const std::string& sourceLang,
                                         const std::string& targetLang,
                                         const std::vector<std::string>& segments,
                                         std::string* error = nullptr);

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;

  std::vector<std::string> translateImpl(const std::string& sourceLang,
                                         const std::string& targetLang,
                                         const std::vector<std::string>& segments,
                                         bool html, std::string* error);
};

}  // namespace drift
