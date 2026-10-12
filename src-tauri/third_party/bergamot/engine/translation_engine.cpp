#include "translation_engine.h"

#include <algorithm>
#include <filesystem>
#include <future>
#include <map>
#include <mutex>
#include <sstream>

#include "translator/parser.h"
#include "translator/response.h"
#include "translator/response_options.h"
#include "translator/service.h"
#include "translator/translation_model.h"

namespace drift {
namespace {

namespace fs = std::filesystem;

/// The three files a bergamot model directory must contain. Matched by shape
/// rather than exact name: the names embed the language pair
/// (`model.ruen.intgemm.alphas.bin`) and Mozilla's index does not guarantee a
/// fixed spelling across versions.
struct ModelFiles {
  fs::path model;
  fs::path vocab;
  fs::path shortlist;  // optional
  size_t diskBytes = 0;
};

bool endsWith(const std::string& s, const std::string& suffix) {
  return s.size() >= suffix.size() &&
         s.compare(s.size() - suffix.size(), suffix.size(), suffix) == 0;
}

bool startsWith(const std::string& s, const std::string& prefix) {
  return s.size() >= prefix.size() && s.compare(0, prefix.size(), prefix) == 0;
}

bool discoverModelFiles(const fs::path& dir, ModelFiles* out, std::string* error) {
  std::error_code ec;
  if (!fs::is_directory(dir, ec)) {
    if (error) *error = "not a directory: " + dir.string();
    return false;
  }
  for (const auto& entry : fs::directory_iterator(dir, ec)) {
    if (!entry.is_regular_file()) continue;
    const std::string name = entry.path().filename().string();
    // Compressed downloads are skipped: they are what the CDN serves for the
    // GitHub mirror, and feeding one to marian produces a confusing parse
    // error rather than "this file is still gzipped".
    if (endsWith(name, ".gz")) continue;

    if (startsWith(name, "model.") && endsWith(name, ".bin")) {
      out->model = entry.path();
    } else if (startsWith(name, "vocab.") && endsWith(name, ".spm")) {
      out->vocab = entry.path();
    } else if (startsWith(name, "lex.") && endsWith(name, ".bin")) {
      out->shortlist = entry.path();
    } else {
      continue;
    }
    out->diskBytes += static_cast<size_t>(entry.file_size(ec));
  }

  if (out->model.empty()) {
    if (error) *error = "no model.*.bin in " + dir.string();
    return false;
  }
  if (out->vocab.empty()) {
    if (error) *error = "no vocab.*.spm in " + dir.string();
    return false;
  }
  return true;
}

/// Builds the marian config for one model.
///
/// The values are Mozilla's defaults, and a benchmark sweep (see ../bench)
/// confirmed they are already optimal rather than merely conventional:
/// beam-size 1 is both the fastest and the highest-scoring setting -- raising
/// it to 4 cost 3.4x throughput *and* 5.9 chrF2 -- and mini-batch-words 1024
/// sits on a plateau where 256..4096 are indistinguishable.
std::string buildConfig(const ModelFiles& files) {
  std::ostringstream cfg;
  // Absolute paths, so `relative-paths` is irrelevant and the config does not
  // have to be written next to the model.
  cfg << "models:\n  - " << files.model.generic_string() << "\n";
  cfg << "vocabs:\n  - " << files.vocab.generic_string() << "\n  - "
      << files.vocab.generic_string() << "\n";
  if (!files.shortlist.empty()) {
    cfg << "shortlist:\n  - " << files.shortlist.generic_string() << "\n  - false\n";
  }
  cfg << "beam-size: 1\n"
         "normalize: 1.0\n"
         "word-penalty: 0\n"
         "max-length-break: 128\n"
         "mini-batch-words: 1024\n"
         "workspace: 128\n"
         "max-length-factor: 2.0\n"
         "skip-cost: true\n"
         "quiet: true\n"
         "quiet-translation: true\n"
         "gemm-precision: int8shiftAlphaAll\n"
         "alignment: soft\n";
  return cfg.str();
}

bool isBlank(const std::string& s) {
  return std::all_of(s.begin(), s.end(),
                     [](unsigned char c) { return std::isspace(c) != 0; });
}

}  // namespace

struct TranslationEngine::Impl {
  std::unique_ptr<marian::bergamot::AsyncService> service;
  // Guards `models` only. The service is internally thread-safe.
  mutable std::mutex mutex;
  std::map<std::string, std::shared_ptr<marian::bergamot::TranslationModel>> models;
  std::map<std::string, ModelInfo> info;
};

TranslationEngine::TranslationEngine(size_t workers, size_t cacheSizeItems)
    : impl_(std::make_unique<Impl>()) {
  marian::bergamot::AsyncService::Config config;
  config.numWorkers = workers == 0 ? 1 : workers;
  config.cacheSize = cacheSizeItems;
  impl_->service = std::make_unique<marian::bergamot::AsyncService>(config);
}

TranslationEngine::~TranslationEngine() = default;

bool TranslationEngine::loadModel(const std::string& sourceLang,
                                  const std::string& targetLang,
                                  const std::string& modelDir,
                                  std::string* error) {
  const std::string key = LangPair{sourceLang, targetLang}.str();
  {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    if (impl_->models.count(key)) return true;
  }

  ModelFiles files;
  if (!discoverModelFiles(fs::path(modelDir), &files, error)) return false;

  std::shared_ptr<marian::bergamot::TranslationModel> model;
  try {
    // Marian throws (and, for some failures, aborts) on malformed input. The
    // throwing paths are caught here so that a bad model directory is a
    // `false` return rather than an exception crossing into Rust.
    auto options = marian::bergamot::parseOptionsFromString(buildConfig(files));
    model = impl_->service->createCompatibleModel(options);
  } catch (const std::exception& e) {
    if (error) *error = std::string("failed to load ") + key + ": " + e.what();
    return false;
  } catch (...) {
    if (error) *error = "failed to load " + key + ": unknown error";
    return false;
  }

  ModelInfo mi;
  mi.pair = {sourceLang, targetLang};
  mi.diskBytes = files.diskBytes;
  mi.hasShortlist = !files.shortlist.empty();

  std::lock_guard<std::mutex> lock(impl_->mutex);
  impl_->models[key] = std::move(model);
  impl_->info[key] = mi;
  return true;
}

bool TranslationEngine::unloadModel(const std::string& sourceLang,
                                    const std::string& targetLang) {
  const std::string key = LangPair{sourceLang, targetLang}.str();
  std::lock_guard<std::mutex> lock(impl_->mutex);
  if (!impl_->models.count(key)) return false;
  // The shared_ptr may outlive this erase if a translation is in flight; the
  // memory comes back when that request finishes, which is why callers must
  // not treat unload as an immediate reclaim.
  impl_->models.erase(key);
  impl_->info.erase(key);
  return true;
}

bool TranslationEngine::isLoaded(const std::string& sourceLang,
                                 const std::string& targetLang) const {
  std::lock_guard<std::mutex> lock(impl_->mutex);
  return impl_->models.count(LangPair{sourceLang, targetLang}.str()) != 0;
}

std::vector<ModelInfo> TranslationEngine::loadedModels() const {
  std::lock_guard<std::mutex> lock(impl_->mutex);
  std::vector<ModelInfo> out;
  out.reserve(impl_->info.size());
  for (const auto& [_, mi] : impl_->info) out.push_back(mi);
  return out;
}

std::vector<std::string> TranslationEngine::translate(
    const std::string& sourceLang, const std::string& targetLang,
    const std::vector<std::string>& segments, std::string* error) {
  return translateImpl(sourceLang, targetLang, segments, /*html=*/false, error);
}

std::vector<std::string> TranslationEngine::translateHtml(
    const std::string& sourceLang, const std::string& targetLang,
    const std::vector<std::string>& segments, std::string* error) {
  return translateImpl(sourceLang, targetLang, segments, /*html=*/true, error);
}

std::vector<std::string> TranslationEngine::translateImpl(
    const std::string& sourceLang, const std::string& targetLang,
    const std::vector<std::string>& segments, bool html, std::string* error) {
  if (segments.empty()) return {};

  std::shared_ptr<marian::bergamot::TranslationModel> model;
  {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    auto it = impl_->models.find(LangPair{sourceLang, targetLang}.str());
    if (it == impl_->models.end()) {
      if (error) {
        *error = "model not loaded: " + LangPair{sourceLang, targetLang}.str();
      }
      return {};
    }
    // Copied out under the lock so an unload racing this call cannot pull the
    // model out from under an in-flight translation.
    model = it->second;
  }

  marian::bergamot::ResponseOptions options;
  options.HTML = html;

  std::vector<std::string> results(segments.size());
  std::vector<std::future<void>> waits;
  waits.reserve(segments.size());
  std::mutex errorMutex;
  std::string firstError;

  for (size_t i = 0; i < segments.size(); ++i) {
    // Blank segments are whitespace in the DOM -- a separator, a formatting
    // artefact. Round-tripping them through the model wastes a slot in the
    // batch and can return something that is not whitespace.
    if (isBlank(segments[i])) {
      results[i] = segments[i];
      continue;
    }

    auto promise = std::make_shared<std::promise<void>>();
    waits.push_back(promise->get_future());

    // All segments are submitted before waiting on any of them: that is what
    // lets the batching pool pack them across the worker threads. Waiting per
    // segment would serialise the whole page.
    auto onDone = [&results, i, promise, &errorMutex,
                   &firstError](marian::bergamot::Response&& response) {
      try {
        results[i] = response.target.text;
      } catch (const std::exception& e) {
        std::lock_guard<std::mutex> lock(errorMutex);
        if (firstError.empty()) firstError = e.what();
      }
      promise->set_value();
    };

    try {
      std::string copy = segments[i];
      impl_->service->translate(model, std::move(copy), onDone, options);
    } catch (const std::exception& e) {
      promise->set_value();
      std::lock_guard<std::mutex> lock(errorMutex);
      if (firstError.empty()) firstError = e.what();
    }
  }

  for (auto& w : waits) w.wait();

  if (!firstError.empty()) {
    if (error) *error = firstError;
    return {};
  }
  return results;
}

}  // namespace drift
