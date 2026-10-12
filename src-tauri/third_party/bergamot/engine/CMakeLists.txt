# Builds TranslationEngine against an *already built* bergamot tree.
#
# Deliberately out-of-tree rather than an add_subdirectory of bergamot: pulling
# bergamot in as a subproject means a full ~15 minute rebuild of marian every
# time this wrapper changes. Here the wrapper compiles in seconds against the
# libraries fetch-and-build.ps1 already produced.
#
#   cmake -S . -B build -G "Visual Studio 17 2022" -A x64 \
#         -DBERGAMOT_SRC=C:/bergamot -DBERGAMOT_BUILD=C:/bergamot/build
#   cmake --build build --config Release

cmake_minimum_required(VERSION 3.15)
project(drift_translation_engine CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(NOT DEFINED BERGAMOT_SRC OR NOT DEFINED BERGAMOT_BUILD)
  message(FATAL_ERROR "Set -DBERGAMOT_SRC=<source dir> and -DBERGAMOT_BUILD=<build dir>")
endif()

if(NOT EXISTS "${BERGAMOT_BUILD}/src/translator/Release/bergamot-translator.lib")
  message(FATAL_ERROR
    "bergamot-translator.lib not found under ${BERGAMOT_BUILD}. "
    "Run fetch-and-build.ps1 first.")
endif()

if(MSVC)
  # /MD to match the patched bergamot tree, which in turn matches what rustc's
  # x86_64-pc-windows-msvc target links. See ../README.md.
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")
  # marian's headers are not warning-clean under /W4; they are third-party here.
  add_compile_options(/W3 /EHsc /utf-8 /bigobj)
endif()

set(MARIAN "${BERGAMOT_SRC}/3rd_party/marian-dev")

add_library(translation_engine STATIC translation_engine.cpp translation_engine_c.cpp)

target_include_directories(translation_engine PUBLIC
  "${CMAKE_CURRENT_SOURCE_DIR}"
  # bergamot's own headers are included as "translator/...", so its src/ is the
  # root, not src/translator.
  "${BERGAMOT_SRC}/src"
  # parser.h includes "3rd_party/marian-dev/src/3rd_party/CLI/CLI.hpp" -- a
  # path relative to the bergamot *repository* root, so that has to be on the
  # search path too, not just src/.
  "${BERGAMOT_SRC}"
  "${BERGAMOT_SRC}/3rd_party/ssplit-cpp/src"
  # text_processor.h includes <ssplit.h> unqualified, so the directory
  # holding the header itself is needed, not just its parent.
  "${BERGAMOT_SRC}/3rd_party/ssplit-cpp/src/ssplit"
  "${MARIAN}/src"
  "${MARIAN}/src/3rd_party"
  "${MARIAN}/src/3rd_party/sentencepiece"
  "${MARIAN}/src/3rd_party/intgemm"
  "${MARIAN}/src/3rd_party/CLI"
  "${MARIAN}/src/3rd_party/yaml-cpp"
  "${MARIAN}/src/3rd_party/pathie-cpp/include"
  "${BERGAMOT_BUILD}/3rd_party/marian-dev/src/3rd_party/yaml-cpp"
  "${BERGAMOT_BUILD}/3rd_party/marian-dev/src"
)

# marian compiles with these, and its headers change behaviour based on them --
# a mismatch here produces link errors that look nothing like their cause.
target_compile_definitions(translation_engine PUBLIC
  USE_SENTENCEPIECE=1
  USE_RUY_SGEMM=1
  WASM_COMPATIBLE_SOURCE=0
  _CRT_SECURE_NO_WARNINGS
  NOMINMAX
  WIN32_LEAN_AND_MEAN
)

# Explicit rather than globbed: the build tree contains both pcre2-8.lib and
# pcre2-8-static.lib (the same archive under two names, see ../README.md), and
# linking both produces a wall of duplicate-symbol errors.
#
# sentencepiece_train.lib is included even though nothing here trains anything:
# marian's sentencepiece_vocab.obj references SentencePieceTrainer::Train
# unconditionally, so omitting it fails at link time. It cannot be dropped
# without patching marian to compile out its vocab-training path.
set(_R "${BERGAMOT_BUILD}")
set(_M "${_R}/3rd_party/marian-dev/src/3rd_party")
set(_RUY "${_M}/ruy/ruy/Release")

target_link_libraries(translation_engine PUBLIC
  "${_R}/src/translator/Release/bergamot-translator.lib"
  "${_R}/Release/marian.lib"
  "${_R}/Release/ssplit.lib"
  "${_M}/sentencepiece/src/Release/sentencepiece.lib"
  "${_M}/sentencepiece/src/Release/sentencepiece_train.lib"
  "${_M}/intgemm/Release/intgemm.lib"
  "${_M}/faiss/faiss.dir/Release/faiss.lib"
  "${_M}/pathie-cpp/pathie-cpp.dir/Release/pathie-cpp.lib"
  "${_M}/yaml-cpp/libyaml-cpp.dir/Release/libyaml-cpp.lib"
  "${_M}/zlib/zlib.dir/Release/zlib.lib"
  "${_R}/lib/pcre2-8-static.lib"
  # ruy is split across many small archives; all are needed because marian
  # reaches the kernels through its dispatch tables.
  "${_RUY}/ruy_allocator.lib"
  "${_RUY}/ruy_apply_multiplier.lib"
  "${_RUY}/ruy_block_map.lib"
  "${_RUY}/ruy_blocking_counter.lib"
  "${_RUY}/ruy_context.lib"
  "${_RUY}/ruy_context_get_ctx.lib"
  "${_RUY}/ruy_cpuinfo.lib"
  "${_RUY}/ruy_ctx.lib"
  "${_RUY}/ruy_denormal.lib"
  "${_RUY}/ruy_frontend.lib"
  "${_RUY}/ruy_have_built_path_for_avx.lib"
  "${_RUY}/ruy_have_built_path_for_avx2_fma.lib"
  "${_RUY}/ruy_have_built_path_for_avx512.lib"
  "${_RUY}/ruy_kernel_arm.lib"
  "${_RUY}/ruy_kernel_avx.lib"
  "${_RUY}/ruy_kernel_avx2_fma.lib"
  "${_RUY}/ruy_kernel_avx512.lib"
  "${_RUY}/ruy_pack_arm.lib"
  "${_RUY}/ruy_pack_avx.lib"
  "${_RUY}/ruy_pack_avx2_fma.lib"
  "${_RUY}/ruy_pack_avx512.lib"
  "${_RUY}/ruy_prepacked_cache.lib"
  "${_RUY}/ruy_prepare_packed_matrices.lib"
  "${_RUY}/ruy_system_aligned_alloc.lib"
  "${_RUY}/ruy_thread_pool.lib"
  "${_RUY}/ruy_trmul.lib"
  "${_RUY}/ruy_tune.lib"
  "${_RUY}/ruy_wait.lib"
  "${_M}/ruy/ruy/profiler/Release/ruy_profiler_instrumentation.lib"
  "${_M}/ruy/third_party/cpuinfo/Release/cpuinfo.lib"
  "${_M}/ruy/third_party/cpuinfo/deps/clog/Release/clog.lib"
  # marian's pathie-cpp calls PathMatchSpecW.
  Shlwapi
)

add_executable(demo demo.cpp)
target_link_libraries(demo PRIVATE translation_engine)

# Rust links the final executable, so it needs every archive in the dependency
# chain -- not just ours. The list is written out here rather than duplicated
# in build.rs so there is exactly one place to update when bergamot's own
# dependencies change.
install(TARGETS translation_engine ARCHIVE DESTINATION lib)
file(GENERATE
  OUTPUT "${CMAKE_BINARY_DIR}/link_libs.txt"
  CONTENT "$<JOIN:$<TARGET_PROPERTY:translation_engine,INTERFACE_LINK_LIBRARIES>,
>
")
