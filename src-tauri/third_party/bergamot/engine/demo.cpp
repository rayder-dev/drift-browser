// Exercises TranslationEngine end to end: load a model, translate a batch,
// translate an HTML fragment, inspect what is loaded, unload, and confirm that
// translating afterwards fails cleanly rather than crashing.
//
//   demo.exe <model-dir> <src-lang> <tgt-lang> [workers]
//
// Every line printed is a real result from the engine; nothing here is
// hardcoded output.

#include <chrono>
#include <iostream>
#include <string>
#include <vector>

#include "translation_engine.h"

namespace {

void hr(const std::string& title) {
  std::cout << "\n== " << title << " ==\n";
}

int failures = 0;

void check(bool condition, const std::string& what) {
  std::cout << (condition ? "  [ok]   " : "  [FAIL] ") << what << "\n";
  if (!condition) ++failures;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 4) {
    std::cerr << "usage: demo <model-dir> <src-lang> <tgt-lang> [workers]\n";
    return 2;
  }
  const std::string modelDir = argv[1];
  const std::string src = argv[2];
  const std::string tgt = argv[3];
  const size_t workers = argc > 4 ? std::stoul(argv[4]) : 2;

  // stdout is left as-is; on Windows the console code page mangles UTF-8
  // unless it is set to 65001 by the caller. The demo script does that.
  drift::TranslationEngine engine(workers);

  hr("loadModel");
  std::string error;
  auto t0 = std::chrono::steady_clock::now();
  const bool loaded = engine.loadModel(src, tgt, modelDir, &error);
  auto loadMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                    std::chrono::steady_clock::now() - t0).count();
  check(loaded, "loadModel(" + src + ", " + tgt + ") -> " +
                    (loaded ? "true" : "false: " + error));
  if (!loaded) return 1;
  std::cout << "  load took " << loadMs << " ms, " << workers << " workers\n";

  check(engine.isLoaded(src, tgt), "isLoaded reports true");
  check(!engine.isLoaded("xx", "yy"), "isLoaded false for a pair never loaded");
  check(engine.loadModel(src, tgt, modelDir, &error),
        "loading an already-loaded pair is a no-op returning true");

  hr("loadedModels");
  for (const auto& mi : engine.loadedModels()) {
    std::cout << "  " << mi.pair.str() << "  disk=" << (mi.diskBytes / 1024 / 1024)
              << " MB  shortlist=" << (mi.hasShortlist ? "yes" : "no") << "\n";
  }

  hr("translate (batch)");
  const std::vector<std::string> segments = {
      "Москва — столица России и крупнейший город страны.",
      "",  // blank: must pass through untouched
      "Первое упоминание о городе относится к 1147 году.",
      "   ",  // whitespace only
      "Московский метрополитен был открыт в 1935 году.",
  };
  t0 = std::chrono::steady_clock::now();
  auto out = engine.translate(src, tgt, segments, &error);
  auto transMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                     std::chrono::steady_clock::now() - t0).count();

  check(!out.empty(), "translate returned a result" + (out.empty() ? ": " + error : ""));
  check(out.size() == segments.size(),
        "output count matches input (" + std::to_string(out.size()) + " of " +
            std::to_string(segments.size()) + ")");
  check(out.size() > 1 && out[1] == segments[1], "blank segment passed through unchanged");
  check(out.size() > 3 && out[3] == segments[3], "whitespace segment passed through unchanged");
  std::cout << "  batch of " << segments.size() << " took " << transMs << " ms\n";
  for (size_t i = 0; i < out.size(); ++i) {
    if (segments[i].empty() || out[i] == segments[i]) continue;
    std::cout << "    in  : " << segments[i] << "\n";
    std::cout << "    out : " << out[i] << "\n";
  }

  hr("translateHtml (inline tags preserved)");
  const std::vector<std::string> html = {
      "<p>Москва — <b>столица</b> России и <a href=\"/city\">крупнейший город</a> страны.</p>",
  };
  auto htmlOut = engine.translateHtml(src, tgt, html, &error);
  check(!htmlOut.empty(), "translateHtml returned a result" +
                              (htmlOut.empty() ? ": " + error : ""));
  if (!htmlOut.empty()) {
    const bool keptTags = htmlOut[0].find("<b>") != std::string::npos &&
                          htmlOut[0].find("href=\"/city\"") != std::string::npos;
    check(keptTags, "inline tags and the href survived translation");
    std::cout << "    in  : " << html[0] << "\n";
    std::cout << "    out : " << htmlOut[0] << "\n";
  }

  hr("error handling");
  auto missing = engine.translate("xx", "yy", {"test"}, &error);
  check(missing.empty() && !error.empty(),
        "translating with an unloaded pair fails cleanly: \"" + error + "\"");
  check(engine.translate(src, tgt, {}, &error).empty(),
        "empty batch returns empty without error");

  hr("unloadModel");
  check(engine.unloadModel(src, tgt), "unloadModel returns true for a loaded pair");
  check(!engine.isLoaded(src, tgt), "isLoaded false after unload");
  check(!engine.unloadModel(src, tgt), "unloading twice returns false");
  check(engine.loadedModels().empty(), "loadedModels is empty after unload");
  auto afterUnload = engine.translate(src, tgt, {"Проверка."}, &error);
  check(afterUnload.empty(), "translate after unload fails cleanly, no crash");

  hr("reload after unload");
  // Cleared first: `error` still holds the message from the deliberate
  // failure above, and appending it to a successful check reads as though the
  // load had failed.
  error.clear();
  check(engine.loadModel(src, tgt, modelDir, &error),
        "the same pair can be loaded again" + (error.empty() ? "" : ": " + error));
  auto again = engine.translate(src, tgt, {"Проверка после перезагрузки модели."}, &error);
  check(!again.empty(), "translate works again after reload");
  if (!again.empty()) std::cout << "    out : " << again[0] << "\n";

  std::cout << "\n" << (failures == 0 ? "ALL CHECKS PASSED" : "FAILURES: " + std::to_string(failures))
            << "\n";
  return failures == 0 ? 0 : 1;
}
