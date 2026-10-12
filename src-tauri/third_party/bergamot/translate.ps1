<#
    Translates text with the bergamot CLI built by fetch-and-build.ps1, using a
    model downloaded by fetch-model.ps1.

    This is a way to exercise the engine directly. It is NOT the browser
    feature -- nothing here is wired into my-browser.exe yet.

    Usage:
        pwsh -File translate.ps1 -From ru -To en -Text "Привет, мир."
        pwsh -File translate.ps1 -From ru -To en -InFile article.txt
        Get-Content article.txt | pwsh -File translate.ps1 -From ru -To en

    One sentence per line on input, one per line on output.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$From,
    [Parameter(Mandatory)][string]$To,
    [string]$Text,
    [string]$InFile,
    [ValidateSet("tiny", "base")][string]$Quality = "tiny",
    [int]$Threads = 2,
    [string]$CacheDir = "$env:LOCALAPPDATA\com.rayder.my-browser\translation-models",
    [string]$Exe = "C:\bergamot\build\app\Release\bergamot.exe",
    [switch]$Timing
)

$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding($false)

if (-not (Test-Path $Exe)) {
    throw "bergamot.exe not found at $Exe. Build it with fetch-and-build.ps1, or pass -Exe."
}
$modelDir = Join-Path $CacheDir "$From$To"
$config = Join-Path $modelDir "config.yml"
if (-not (Test-Path $config)) {
    throw "no model for $From->$To ($Quality). Run: pwsh -File fetch-model.ps1 -From $From -To $To -Quality $Quality"
}

# Input assembled as bytes so nothing depends on the console code page, which
# is the usual way Cyrillic turns into question marks on Windows.
if ($Text) {
    $inBytes = $utf8.GetBytes($Text + "`n")
} elseif ($InFile) {
    if (-not (Test-Path $InFile)) { throw "input file not found: $InFile" }
    $inBytes = [System.IO.File]::ReadAllBytes($InFile)
} else {
    $stdin = [Console]::In.ReadToEnd()
    if (-not $stdin) { throw "no input: pass -Text, -InFile, or pipe text in." }
    $inBytes = $utf8.GetBytes($stdin)
}

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName  = $Exe
$psi.Arguments = "--model-config-paths `"$config`" --cpu-threads $Threads"
$psi.WorkingDirectory = $modelDir
$psi.UseShellExecute = $false
$psi.RedirectStandardInput  = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError  = $true
$psi.StandardOutputEncoding = $utf8
$psi.StandardErrorEncoding  = $utf8

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$p = [System.Diagnostics.Process]::Start($psi)
# Drained asynchronously before stdin is written: a full output pipe would
# otherwise block the child while we wait for it to finish.
$outTask = $p.StandardOutput.ReadToEndAsync()
$errTask = $p.StandardError.ReadToEndAsync()
try {
    $p.StandardInput.BaseStream.Write($inBytes, 0, $inBytes.Length)
    $p.StandardInput.BaseStream.Flush()
    $p.StandardInput.Close()
} catch {
    # The engine exits before reading stdin when a model fails to load, which
    # arrives here as a broken pipe. Its stderr is the actual explanation.
    $p.WaitForExit()
    throw "engine exited early (code $($p.ExitCode)):`n$($errTask.Result)"
}
$p.WaitForExit()
$sw.Stop()

if ($p.ExitCode -ne 0) {
    throw "engine failed (code $($p.ExitCode)):`n$($errTask.Result)"
}

[Console]::OutputEncoding = $utf8
Write-Output $outTask.Result.TrimEnd("`n")

if ($Timing) {
    $lines = ($utf8.GetString($inBytes) -split "`n" | Where-Object { $_.Trim() }).Count
    $sps = if ($sw.ElapsedMilliseconds -gt 0) { [math]::Round($lines * 1000.0 / $sw.ElapsedMilliseconds, 1) } else { 0 }
    Write-Host ""
    # Wall time only, with no attempt to subtract model load: the load is a few
    # hundred milliseconds and varies with the file cache, so quoting a fixed
    # figure for it produced nonsense like "200 ms including ~250 ms of load".
    Write-Host ("[{0} input lines, {1} ms wall (includes one-off model load), {2} lines/s, {3} threads]" -f `
        $lines, $sw.ElapsedMilliseconds, $sps, $Threads) -ForegroundColor DarkGray
}
