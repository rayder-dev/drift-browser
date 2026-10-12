<#
    Downloads one translation direction from Mozilla's Remote Settings CDN,
    verifies its sha256, and writes the marian config the engine needs.

    This is also a working prototype of Phase 1's model manager: the index
    lookup, the checksum verification and the cache layout here are what the
    Rust implementation has to reproduce.

    Usage:
        pwsh -File fetch-model.ps1 -From ru -To en
        pwsh -File fetch-model.ps1 -From en -To ru -Quality base
        pwsh -File fetch-model.ps1 -List
#>
[CmdletBinding()]
param(
    [string]$From,
    [string]$To,
    # "tiny" exists for ~84 directions; "base" is larger and better but only
    # published for a handful. Falls back to tiny with a warning.
    [ValidateSet("tiny", "base")]
    [string]$Quality = "tiny",
    [string]$CacheDir = "$env:LOCALAPPDATA\com.rayder.my-browser\translation-models",
    [switch]$List
)

$ErrorActionPreference = "Stop"

$recordsUrl = "https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records"
$serverUrl  = "https://firefox.settings.services.mozilla.com/v1/"

Write-Host "Fetching model index ..."
$records = (Invoke-RestMethod -Uri $recordsUrl -TimeoutSec 120).data
$baseUrl = (Invoke-RestMethod -Uri $serverUrl -TimeoutSec 60).capabilities.attachments.base_url

if ($List) {
    $records |
        Where-Object { $_.fileType -eq "model" } |
        Group-Object { "$($_.fromLang)-$($_.toLang)" } |
        ForEach-Object {
            $variants = ($_.Group | ForEach-Object {
                if ($_.name -match "\.enfix\.") { "enfix" }
                elseif ($_.attachment.size -gt 30MB) { "base" } else { "tiny" }
            } | Sort-Object -Unique) -join ","
            [pscustomobject]@{ Pair = $_.Name; Variants = $variants }
        } | Sort-Object Pair | Format-Table -AutoSize
    return
}

if (-not $From -or -not $To) { throw "-From and -To are required (or use -List)." }

$pair = "$From$To"

# The index carries several records per direction: one per file type, and
# sometimes several versions. Records are filtered by language and file type,
# then the highest version is taken.
$wanted = @{}
foreach ($type in "model", "vocab", "lex") {
    $candidates = $records | Where-Object {
        $_.fromLang -eq $From -and $_.toLang -eq $To -and $_.fileType -eq $type
    }
    if (-not $candidates) {
        if ($type -eq "lex") {
            # A few directions ship no shortlist. That is not fatal -- it costs
            # ~30% throughput (measured) but translates correctly.
            Write-Warning "no shortlist for $pair; config will omit it"
            continue
        }
        throw "no '$type' record for $From->$To. Available directions: run with -List."
    }
    # "base" models are the large ones; size is the only reliable discriminator
    # in the index, since the quality tier is not a field.
    if ($type -eq "model") {
        $big = $candidates | Where-Object { $_.attachment.size -gt 30MB }
        if ($Quality -eq "base") {
            if ($big) { $candidates = $big }
            else { Write-Warning "no 'base' model for $pair; falling back to tiny" }
        } elseif ($big -and $candidates.Count -gt $big.Count) {
            $candidates = $candidates | Where-Object { $_.attachment.size -le 30MB }
        }
    }
    $wanted[$type] = $candidates | Sort-Object { [version]($_.version -replace '[^0-9.]', '') } -Descending | Select-Object -First 1
}

# No quality level in the path: this must match
# translation::models::model_dir on the Rust side, or the browser
# re-downloads a model this script already fetched.
$dir = Join-Path $CacheDir "$pair"
New-Item -ItemType Directory -Force -Path $dir | Out-Null

foreach ($type in $wanted.Keys) {
    $rec  = $wanted[$type]
    $dest = Join-Path $dir $rec.name
    $want = $rec.attachment.hash

    if (Test-Path $dest) {
        $have = (Get-FileHash -Algorithm SHA256 $dest).Hash.ToLower()
        if ($have -eq $want) {
            Write-Host ("  cached  {0,-42} {1,8:N0} KB" -f $rec.name, ($rec.attachment.size / 1KB))
            continue
        }
        Write-Warning "  checksum mismatch on cached $($rec.name); re-downloading"
    }

    $url = $baseUrl + $rec.attachment.location
    # Written to a temporary name and moved into place only after the hash
    # checks out, so an interrupted download can never be mistaken for a
    # complete model on the next run.
    $tmp = "$dest.part"
    Invoke-WebRequest -Uri $url -OutFile $tmp -TimeoutSec 600
    $have = (Get-FileHash -Algorithm SHA256 $tmp).Hash.ToLower()
    if ($have -ne $want) {
        Remove-Item $tmp -Force
        throw "checksum mismatch for $($rec.name): expected $want, got $have"
    }
    Move-Item -Force $tmp $dest
    Write-Host ("  ok      {0,-42} {1,8:N0} KB  sha256 verified" -f $rec.name, ($rec.attachment.size / 1KB))
}

# marian config. `relative-paths: true` resolves the file names against this
# config's own directory, which is why it is written here beside the model
# rather than anywhere else.
$lines = @(
    "# generated by fetch-model.ps1 -- $From -> $To ($Quality)"
    "relative-paths: true"
    "models:"
    "  - $($wanted['model'].name)"
    "vocabs:"
    "  - $($wanted['vocab'].name)"
    "  - $($wanted['vocab'].name)"
)
if ($wanted.ContainsKey("lex")) {
    $lines += @("shortlist:", "  - $($wanted['lex'].name)", "  - false")
}
# These values are Mozilla's defaults, and the benchmark sweep in ./bench
# confirmed they are already at the optimum: beam 1 is both the fastest and the
# highest-scoring setting, and mini-batch-words 1024 sits on the plateau.
$lines += @(
    "beam-size: 1"
    "normalize: 1.0"
    "word-penalty: 0"
    "max-length-break: 128"
    "mini-batch-words: 1024"
    "workspace: 128"
    "max-length-factor: 2.0"
    "skip-cost: true"
    "quiet: true"
    "quiet-translation: true"
    "gemm-precision: int8shiftAlphaAll"
    "alignment: soft"
)
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $dir "config.yml"), ($lines -join "`n") + "`n", $utf8)

Write-Host ""
Write-Host "Model ready: $dir" -ForegroundColor Green
Write-Host "Translate with:  pwsh -File translate.ps1 -From $From -To $To -Text `"...`""
