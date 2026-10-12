<#
    Fetches, patches and builds bergamot-translator (the Marian NMT wrapper
    Mozilla uses for Firefox Translations) as static libraries for linking
    into this app.

    The source is fetched rather than committed: this project is not a git
    repository, so a submodule is not an option, and the tree is ~190 MB with
    its submodules -- too much to carry inline. Everything that makes the
    build reproducible lives in ./patches next to this script.

    Usage:
        pwsh -File fetch-and-build.ps1                 # default short work dir
        pwsh -File fetch-and-build.ps1 -WorkDir D:\bg  # somewhere else

    Output: $WorkDir\build\**\*.lib plus the headers under $WorkDir\src.
#>
[CmdletBinding()]
param(
    # MUST be short. See the MAX_PATH note below.
    [string]$WorkDir = "C:\bergamot",
    # A commit SHA, not a branch.
    #
    # This tree is compiled into a static library and linked into the shipped
    # browser, where it parses page text -- attacker-controlled input -- through
    # FFI. "Whatever upstream's main branch pointed at on the day somebody ran
    # this script" is not an acceptable answer to what is in that binary: it is
    # unreviewable, irreproducible, and silently different between two builds of
    # the same Drift commit. Pinning also covers the four submodules
    # (marian-dev, intgemm, sentencepiece, ruy), since the pinned commit names
    # the exact revisions of each.
    #
    # To move it: check out the new upstream commit, read the diff, build, test
    # translation, then update this line and the SHA table in README.md.
    [string]$Ref = "9271618ebbdc5d21ac4dc4df9e72beb7ce644774",

    # Escape hatch for deliberately trying an unpinned revision during
    # development. Never set in a release build -- the point of the pin is that
    # a release cannot be built from an unreviewed tree by accident.
    [switch]$AllowUnpinnedRef
)

if (-not $AllowUnpinnedRef -and $Ref -notmatch '^[0-9a-f]{40}$') {
    throw "Ref must be a full 40-character commit SHA (got '$Ref'). Pass -AllowUnpinnedRef to override for local experiments."
}

$ErrorActionPreference = "Stop"

# --- toolchain -------------------------------------------------------------
# CMake ships inside VS Build Tools but is not on PATH there, so it is located
# rather than assumed.
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path $vswhere)) { throw "vswhere.exe not found -- install VS Build Tools with the C++ workload." }
$vsPath = & $vswhere -latest -products * -property installationPath
if (-not $vsPath) { throw "No Visual Studio installation found." }

$cmake = Get-Command cmake -ErrorAction SilentlyContinue
if ($cmake) {
    $cmakeExe = $cmake.Source
} else {
    $cmakeExe = Join-Path $vsPath "Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe"
    if (-not (Test-Path $cmakeExe)) { throw "cmake not found on PATH nor inside $vsPath" }
}
Write-Host "cmake: $cmakeExe"

# --- fetch -----------------------------------------------------------------
# core.longpaths is not optional. Without it the clone fails partway through
# with "Filename too long" while writing
# .git/modules/3rd_party/marian-dev/modules/src/3rd_party/intgemm/objects/pack/*.keep
# -- the nested submodule paths alone exceed MAX_PATH. That is also why
# $WorkDir defaults to a short path rather than living under the project.
if (-not (Test-Path $WorkDir)) {
    Write-Host "Cloning bergamot-translator into $WorkDir at $Ref ..."
    # `--branch` takes a ref name, not a SHA, so the checkout is a separate
    # step -- and the SHA is verified afterwards rather than assumed, because
    # a clone that silently landed somewhere else is exactly what the pin
    # exists to catch.
    git -c core.longpaths=true clone --no-checkout `
        https://github.com/browsermt/bergamot-translator.git $WorkDir
    git -c core.longpaths=true -C $WorkDir checkout $Ref
}

$actualRef = (git -C $WorkDir rev-parse HEAD).Trim()
if (-not $AllowUnpinnedRef -and $actualRef -ne $Ref) {
    throw "Expected bergamot at $Ref but the tree is at $actualRef. Delete $WorkDir and re-run, or fix the pin."
}
Write-Host "bergamot pinned at $actualRef"

Push-Location $WorkDir
try {
    # `--recurse-submodules --shallow-submodules` on the initial clone silently
    # leaves intgemm, sentencepiece and ruy EMPTY -- and the build then fails in
    # confusing ways far from the cause. Done explicitly and recursively here.
    Write-Host "Initialising submodules (this pulls ~190 MB) ..."
    git -c core.longpaths=true submodule update --init --depth 1 --recursive

    foreach ($p in @("3rd_party/marian-dev/src/3rd_party/intgemm",
                     "3rd_party/marian-dev/src/3rd_party/sentencepiece",
                     "3rd_party/marian-dev/src/3rd_party/ruy")) {
        if (-not (Get-ChildItem $p -ErrorAction SilentlyContinue)) {
            throw "Submodule $p is empty -- the build cannot succeed. Re-run, or init it by hand."
        }
    }

    # --- patch -------------------------------------------------------------
    # Applied with `git apply` per repository, since each lives in its own
    # submodule. Idempotent: already-applied patches are skipped rather than
    # failing the run.
    $patchDir = Join-Path $PSScriptRoot "patches"
    $patchMap = @{
        "0001-bergamot-msvc-dynamic-crt.patch"             = "."
        "0002-marian-msvc-ruy-and-crt.patch"               = "3rd_party/marian-dev"
        "0003-sentencepiece-no-forced-static-crt.patch"     = "3rd_party/marian-dev/src/3rd_party/sentencepiece"
        "0004-ssplit-msvc-pcre2-static.patch"              = "3rd_party/ssplit-cpp"
    }
    foreach ($name in ($patchMap.Keys | Sort-Object)) {
        $file = Join-Path $patchDir $name
        $repo = $patchMap[$name]
        & git -C $repo apply --check $file 2>$null
        if ($LASTEXITCODE -eq 0) {
            & git -C $repo apply $file
            Write-Host "applied  $name -> $repo"
        } else {
            & git -C $repo apply --reverse --check $file 2>$null
            if ($LASTEXITCODE -eq 0) {
                Write-Host "skipped  $name (already applied)"
            } else {
                throw "$name applies neither forward nor in reverse -- upstream moved, refresh the patch."
            }
        }
    }

    # --- configure ---------------------------------------------------------
    # BUILD_ARCH: the default is `native`, which becomes -march=native. MSVC
    #   does not understand it.
    # USE_RUY / USE_RUY_SGEMM: marian still needs a float SGEMM even though
    #   intgemm covers the int8 path -- without one it aborts at runtime with
    #   "Marian must be compiled with a BLAS library". ruy is a vendored
    #   submodule, so this avoids an MKL/OpenBLAS dependency entirely.
    # SSPLIT_USE_INTERNAL_PCRE2: ssplit needs PCRE2 and will not configure
    #   without it; this downloads and builds pcre2 10.39 locally.
    # USE_STATIC_LIBS=OFF: matches the dynamic CRT the patches switch to.
    $build = Join-Path $WorkDir "build"
    & $cmakeExe -S $WorkDir -B $build -G "Visual Studio 17 2022" -A x64 `
        -DCOMPILE_WASM=OFF -DCOMPILE_TESTS=OFF -DCOMPILE_UNIT_TESTS=OFF `
        -DBUILD_ARCH=x86-64 -DCOMPILE_CUDA=OFF -DUSE_SENTENCEPIECE=ON `
        -DUSE_MKL=OFF -DUSE_STATIC_LIBS=OFF -DCOMPILE_CPU=ON `
        -DSSPLIT_USE_INTERNAL_PCRE2=ON -DUSE_RUY=ON -DUSE_RUY_SGEMM=ON
    if ($LASTEXITCODE -ne 0) { throw "cmake configure failed" }

    # --- build -------------------------------------------------------------
    # Two passes on purpose. ssplit's FindPCRE2 records the library as
    # build/lib/pcre2-8.lib, but PCRE2's own install step writes
    # build/lib/pcre2-8-static.lib on MSVC (the static suffix). The file only
    # exists after the first pass has built the PCRE2 ExternalProject, so the
    # alias is created between passes.
    Write-Host "Build pass 1 (expected to stop at the PCRE2 name mismatch) ..."
    & $cmakeExe --build $build --config Release --target bergamot-translator --parallel

    $static = Join-Path $build "lib\pcre2-8-static.lib"
    $alias  = Join-Path $build "lib\pcre2-8.lib"
    if ((Test-Path $static) -and -not (Test-Path $alias)) {
        Copy-Item $static $alias
        Write-Host "aliased pcre2-8-static.lib -> pcre2-8.lib"
    }

    Write-Host "Build pass 2 ..."
    & $cmakeExe --build $build --config Release --target bergamot-translator --parallel

    # `cmake --build` exits 0 even when the link step failed, so the exit code
    # is not evidence of anything. The artifact is.
    $lib = Join-Path $build "src\translator\Release\bergamot-translator.lib"
    if (-not (Test-Path $lib)) {
        throw "bergamot-translator.lib was not produced. Do NOT trust the exit code -- read the build output above."
    }
    Write-Host ""
    Write-Host "OK: $lib" -ForegroundColor Green
    Get-ChildItem $build -Recurse -Filter *.lib |
        Where-Object { $_.FullName -match "Release" } |
        Sort-Object Length -Descending |
        Select-Object -First 12 @{n="MB";e={[math]::Round($_.Length/1MB,1)}}, FullName
} finally {
    Pop-Location
}
