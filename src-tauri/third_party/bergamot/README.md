# bergamot-translator (Marian NMT) — vendored build

Offline neural machine translation, using the same engine stack Firefox ships
for its built-in translations: [Marian NMT](https://marian-nmt.github.io/) via
[browsermt/bergamot-translator](https://github.com/browsermt/bergamot-translator),
int8-quantized models, CPU only, no GPU dependency.

Run [`fetch-and-build.ps1`](fetch-and-build.ps1) to produce the static
libraries. The source is fetched rather than committed — this project is not a
git repository (so no submodules) and the tree is ~190 MB with its own
submodules (~2.9 GB once built).

**This build is required, not optional.** The `translation` feature is on by
default (see `src-tauri/Cargo.toml`), because page translation is part of the
browser rather than an add-on: without the engine the toolbar button, the
language panel and the settings card are all still in the interface and all
fail when used. So a machine that builds this project builds this first, once,
and then points two environment variables at the result:

    setx BERGAMOT_SRC   C:\bergamot
    setx BERGAMOT_BUILD C:\bergamot\build

`build.rs` reads those and says so plainly if either is missing. Rebuilding
the engine is only needed when the patches in this directory change — a browser
rebuild reuses the libraries as they are.

## Why bergamot-translator and not raw Marian

bergamot-translator already provides everything a wrapper around Marian would
have to reimplement:

| Need | Provided by |
|---|---|
| batched translation | `BlockingService::translateMultiple(model, texts, opts)` |
| worker pool | `AsyncService{numWorkers}` |
| model load/unload | `TranslationModel` via `shared_ptr` |
| **HTML-aware translation preserving inline tags** | `translator/html.h` |
| sentence segmentation | `ssplit` (`3rd_party/ssplit-cpp`) |
| translation cache | `translator/cache.h` |
| pivoting through a third language | `translateMultiplePivoting` |

`html.h` matters most: it translates an HTML fragment and puts the tags back,
which is the hard half of a DOM translation pipeline.

## Dependencies are not minimal

Marian is often described as near-standalone. In practice this build pulls
intgemm, sentencepiece, ssplit, PCRE2, ruy, cpuinfo, CLI11, pathie, spdlog,
cnpy, faiss, yaml-cpp and zlib.

**A BLAS is required.** intgemm covers the int8 matmuls, but the batched float
GEMM in attention goes through `sgemm`, and without one the engine aborts at
run time:

```
Error: Marian must be compiled with a BLAS library
Error: Aborted from sgemm in .../tensors/cpu/prod_blas.h:169
  marian::cpu::ProdBatchedOld → BeamSearch::search → TranslationModel::translateBatch
```

We use **ruy** (`-DUSE_RUY=ON -DUSE_RUY_SGEMM=ON`), a vendored submodule, so no
MKL or OpenBLAS is needed. That path had never been compiled with MSVC
upstream, which is what most of the patch set below is about.

## Patches

All four are Windows/MSVC build fixes. None change translation behaviour.

| Patch | What |
|---|---|
| `0001-bergamot-msvc-dynamic-crt` | `/MT` → `/MD`, drop `/NODEFAULTLIB:MSVCRT` |
| `0002-marian-msvc-ruy-and-crt` | same CRT change; guard ruy's `#pragma GCC` behind `__GNUC__`; drop `/WX` |
| `0003-sentencepiece-no-forced-static-crt` | stop rewriting `/MD` → `/MT` unconditionally |
| `0004-ssplit-msvc-pcre2-static` | define `PCRE2_STATIC` so PCRE2 symbols are not `dllimport` |

The CRT change spans three files because the tree is built around the *static*
CRT: sentencepiece forces `/MT`, marian hardcodes `/MT` to match it, and both
tell the linker to ignore `MSVCRT`. That is self-consistent — but this library
links into a Rust binary, and rustc's `x86_64-pc-windows-msvc` target uses the
**dynamic** CRT unless `crt-static` is set. Mixing the two in one image is not
supportable, so the whole tree moves to `/MD`. ruy's bundled cpuinfo is `/MD`
anyway, so `/MT` could not have worked regardless.

`/WX` is dropped rather than suppressing warnings one at a time: ruy's headers
are instantiated inside marian's translation units and trip a chain of MSVC
warnings (C4127 in `size_util.h`, then more in `mat.h`), each reported at
template instantiation — so a `#pragma` around the `#include` cannot silence
them, and each fix costs a full marian rebuild. `/W4` is retained.

## Traps worth knowing

- **`cmake --build` exits 0 even when the link step fails.** Check for the
  artifact, never the exit code. The script does.
- **`git clone --recurse-submodules --shallow-submodules` leaves `intgemm`,
  `sentencepiece` and `ruy` empty.** The script initialises them explicitly and
  asserts they are non-empty.
- **MAX_PATH.** Cloning under a deep path fails with `Filename too long` on
  `.git/modules/.../pack-*.keep`. Needs `core.longpaths=true` *and* a short
  root — hence `C:\bergamot` rather than somewhere under this project.
- **PCRE2 name mismatch.** ssplit looks for `build/lib/pcre2-8.lib`; PCRE2
  installs `pcre2-8-static.lib`. The file only exists after the first build
  pass, so the script builds twice with the alias created in between.
- **`BUILD_ARCH` defaults to `native`** (`-march=native`), which MSVC rejects.

## Models

Not bundled, and **raw OPUS-MT checkpoints from Helsinki-NLP are not usable
as-is**. Each direction needs a specific three-file bundle:

```
model.<pair>.intgemm.alphas.bin    int8-quantised, intgemm layout
vocab.<pair>.spm                   SentencePiece
lex.50.50.<pair>.s2t.bin           lexical shortlist
```

Getting there from a `.npz` means conversion, int8 quantisation with intgemm
alphas, and shortlist generation. The practical source is Mozilla's, which
publishes ready bundles through Remote Settings:

```
index:       https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records
attachments: https://firefox-settings-attachments.cdn.mozilla.net/<attachment.location>
```

Each record carries `fromLang`, `toLang`, `fileType`, `version` and
`attachment.{location,size,hash}` — so the sha256 needed for download
verification comes from the index, and files there are **uncompressed** (no
decompression step). The GitHub mirror
(`mozilla/firefox-translations-models`, MPL-2.0) serves git-lfs pointers over
`raw.githubusercontent` and rate-limits aggressively; prefer the CDN.

ru→en, `tiny`: 17.1 MB model + 4.5 MB shortlist + 0.9 MB vocab ≈ **22.5 MB**.

**All directions are to or from English.** There is no `rude`; Russian→German
means ru→en→de via `translateMultiplePivoting`, so a model loader has to be
able to return a pair of models rather than one.

Sentence splitting also wants the per-language prefix lists from
`3rd_party/ssplit-cpp/nonbreaking_prefixes/` (26 languages, `ru` included) —
without them the engine logs `Missing list of protected prefixes for sentence
splitting` and abbreviations break sentences.

## Measured on this machine

MSVC 14.44, x86-64, ru→en `tiny`, 80 sentences / 8169 characters of
Wikipedia-style prose, wall clock including model load:

| Threads | Total | Throughput |
|---|---|---|
| 1 | 823 ms | ~97 sentences/s |
| 4 | 590 ms | ~136 sentences/s |

Model load alone is ~300 ms, so steady-state translation is roughly 150 (1
thread) to 275 (4 threads) sentences/s. `bergamot.exe`, the CLI built from the
same libraries, is 9.5 MB — a reasonable estimate of what the engine adds to a
binary.

## Pinned revisions

`fetch-and-build.ps1` checks out an exact commit rather than tracking
`main`, and verifies it with `git rev-parse` after the clone. The engine is
statically linked into the shipped browser and runs page text — untrusted
input — through FFI, so which revision is in a given binary has to be a fact
about the repository rather than about the day it was built.

These are the revisions the current pin resolves to, recorded so a rebuild
can be checked against them without a network round-trip:

| Component | Commit |
| --- | --- |
| `bergamot-translator` | `9271618ebbdc5d21ac4dc4df9e72beb7ce644774` (2024-05-12) |
| `3rd_party/marian-dev` | `2781d735d4a10dca876d61be587afdab2726293c` |
| `marian-dev/src/3rd_party/intgemm` | `f7401513da71758dacce52fed1c7855549abee59` |
| `marian-dev/src/3rd_party/ruy` | `2d950b3bfa7ebfbe7a97ecb44b1cc4da5ac1d6f0` |
| `marian-dev/src/3rd_party/fbgemm` | `0e33146d3e7f070c7de9494efef49147a9d20558` |

To move the pin: check out the new upstream commit, read the diff, build,
exercise translation, then update `$Ref` in the script and this table
together. `-AllowUnpinnedRef` exists for local experiments and must never be
used for a release build.
