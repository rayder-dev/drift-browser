# Benchmark sweep for the bergamot engine: wall time, throughput, peak memory
# and chrF2 against a human reference, per configuration.
#
# Each configuration runs twice and the *second* run is reported: the first
# pays for reading ~22 MB of model off disk into the OS file cache, a one-off
# cost unrelated to the setting under test.

$ErrorActionPreference = "Stop"
$bench = $PSScriptRoot
$model = "C:\Users\Rayder\AppData\Local\Temp\claude\c--Users-Rayder-Desktop-Browser1-master\04905b8c-f8be-4548-9a47-4d76061c16e2\scratchpad\m\ruen"
$exe   = "C:\tmp\bg\build3\app\Release\bergamot.exe"
$src   = Join-Path $bench "src.ru.txt"
$ref   = Join-Path $bench "ref.en.txt"
$nSent = (Get-Content $src).Count

function New-Config {
    param([int]$Beam, [bool]$Shortlist, [int]$MiniBatchWords, [string]$Path)
    $lines = @(
        "relative-paths: true"
        "models:"
        "  - model.ruen.intgemm.alphas.bin"
        "vocabs:"
        "  - vocab.ruen.spm"
        "  - vocab.ruen.spm"
    )
    if ($Shortlist) {
        $lines += @("shortlist:", "  - lex.50.50.ruen.s2t.bin", "  - false")
    }
    $lines += @(
        "beam-size: $Beam"
        "normalize: 1.0"
        "word-penalty: 0"
        "max-length-break: 128"
        "mini-batch-words: $MiniBatchWords"
        "workspace: 128"
        "max-length-factor: 2.0"
        "skip-cost: true"
        "quiet: true"
        "quiet-translation: true"
        "gemm-precision: int8shiftAlphaAll"
        "alignment: soft"
    )
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, ($lines -join "`n") + "`n", $utf8)
}

function Invoke-Run {
    param([string]$ConfigPath, [int]$Threads, [string]$OutPath)

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName  = $exe
    $psi.Arguments = "--model-config-paths `"$ConfigPath`" --cpu-threads $Threads"
    # cwd is the model dir because `relative-paths: true` resolves the model,
    # vocab and shortlist against the config file's directory.
    $psi.WorkingDirectory = $model
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput  = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError  = $true
    $psi.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $psi.StandardErrorEncoding  = New-Object System.Text.UTF8Encoding($false)
    # No StandardInputEncoding: .NET Core only, and this is PowerShell 5.1 on
    # .NET Framework. The source file is UTF-8 without BOM, so its raw bytes go
    # straight to the pipe, which also bypasses the console code page.

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $p = [System.Diagnostics.Process]::Start($psi)

    # Both streams are drained asynchronously *before* stdin is written: a full
    # output pipe would otherwise block the child while it waits for us, and we
    # would be waiting for it.
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()

    $inBytes = [System.IO.File]::ReadAllBytes($src)
    $earlyExit = $false
    try {
        $p.StandardInput.BaseStream.Write($inBytes, 0, $inBytes.Length)
        $p.StandardInput.BaseStream.Flush()
        $p.StandardInput.Close()
    } catch {
        # A model that fails to load exits before consuming stdin, which shows
        # up here as "the pipe has been ended" -- a symptom. The cause is on the
        # child's stderr, reported below instead of this IOException.
        $earlyExit = $true
    }

    # PeakWorkingSet64 reads as 0 once the process has exited, so peak memory is
    # sampled while it runs rather than collected afterwards.
    $peakBytes = 0
    while (-not $p.HasExited) {
        try {
            $p.Refresh()
            $ws = $p.WorkingSet64
            if ($ws -gt $peakBytes) { $peakBytes = $ws }
        } catch { }
        Start-Sleep -Milliseconds 20
    }
    $p.WaitForExit()
    $sw.Stop()

    $out = $outTask.Result
    $err = $errTask.Result
    if ($earlyExit -or $p.ExitCode -ne 0) {
        return [pscustomobject]@{
            Failed = $true
            Exit = $p.ExitCode
            Err = if ($err) { (($err -split "`n") | Where-Object { $_.Trim() } | Select-Object -Last 3) -join " | " } else { "(no stderr)" }
        }
    }

    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($OutPath, $out, $utf8)
    [pscustomobject]@{
        Failed = $false
        WallMs = $sw.ElapsedMilliseconds
        CpuMs  = [math]::Round($p.TotalProcessorTime.TotalMilliseconds, 0)
        PeakMB = [math]::Round($peakBytes / 1MB, 1)
        Exit   = $p.ExitCode
    }
}

function Measure-Case {
    param([string]$Label, [int]$Beam, [bool]$Shortlist, [int]$MiniBatchWords, [int]$Threads)
    $shortLabel = if ($Shortlist) { "on" } else { "off" }
    $cfg = Join-Path $model "cfg.tmp.yml"
    New-Config -Beam $Beam -Shortlist $Shortlist -MiniBatchWords $MiniBatchWords -Path $cfg
    $outPath = Join-Path $bench "hyp.tmp.txt"

    $warm = Invoke-Run -ConfigPath $cfg -Threads $Threads -OutPath $outPath
    if ($warm.Failed) {
        Write-Host ("  {0,-14} FAILED exit={1}  {2}" -f $Label, $warm.Exit, $warm.Err) -ForegroundColor Red
        return [pscustomobject]@{
            Case = $Label; Beam = $Beam; Short = $shortLabel; MBW = $MiniBatchWords; Thr = $Threads
            WallMs = ""; SentPerS = ""; CpuMs = ""; PeakMB = ""; chrF2 = ""; Lines = ""; Exit = $warm.Exit
        }
    }
    $r = Invoke-Run -ConfigPath $cfg -Threads $Threads -OutPath $outPath
    if ($r.Failed) {
        Write-Host ("  {0,-14} FAILED on measured run exit={1}" -f $Label, $r.Exit) -ForegroundColor Red
        return [pscustomobject]@{
            Case = $Label; Beam = $Beam; Short = $shortLabel; MBW = $MiniBatchWords; Thr = $Threads
            WallMs = ""; SentPerS = ""; CpuMs = ""; PeakMB = ""; chrF2 = ""; Lines = ""; Exit = $r.Exit
        }
    }

    $chrf  = & python (Join-Path $bench "chrf.py") $outPath $ref
    $lines = (Get-Content $outPath).Count
    $sps   = if ($r.WallMs -gt 0) { [math]::Round($nSent * 1000.0 / $r.WallMs, 1) } else { 0 }

    Write-Host ("  {0,-14} {1,7} ms  {2,6} s/s  cpu {3,7} ms  {4,6} MB  chrF2 {5}" -f `
        $Label, $r.WallMs, $sps, $r.CpuMs, $r.PeakMB, $chrf)

    return [pscustomobject]@{
        Case = $Label; Beam = $Beam; Short = $shortLabel; MBW = $MiniBatchWords; Thr = $Threads
        WallMs = $r.WallMs; SentPerS = $sps; CpuMs = $r.CpuMs; PeakMB = $r.PeakMB
        chrF2 = $chrf; Lines = $lines; Exit = $r.Exit
    }
}

$results = @()
Write-Host "corpus: $nSent sentences, $((Get-Item $src).Length) source bytes" -ForegroundColor Cyan

Write-Host "`n[1/4] beam size (shortlist on, mbw 1024, 1 thread)" -ForegroundColor Cyan
foreach ($b in 1, 2, 4) { $results += Measure-Case "beam=$b" $b $true 1024 1 }

Write-Host "`n[2/4] lexical shortlist (beam 1, mbw 1024, 1 thread)" -ForegroundColor Cyan
foreach ($s in $true, $false) { $results += Measure-Case "shortlist=$(if($s){'on'}else{'off'})" 1 $s 1024 1 }

# 128 is kept in the sweep on purpose: it fastfails (0xC0000409) instead of
# reporting a bad configuration, which is itself worth recording.
Write-Host "`n[3/4] mini-batch-words (beam 1, shortlist on, 1 thread)" -ForegroundColor Cyan
foreach ($m in 128, 256, 512, 1024, 4096, 16384) { $results += Measure-Case "mbw=$m" 1 $true $m 1 }

Write-Host "`n[4/4] worker threads (beam 1, shortlist on, mbw 1024)" -ForegroundColor Cyan
foreach ($t in 1, 2, 4, 8) { $results += Measure-Case "threads=$t" 1 $true 1024 $t }

Write-Host "`n===== SUMMARY =====" -ForegroundColor Green
$results | Format-Table Case, Beam, Short, MBW, Thr, WallMs, SentPerS, CpuMs, PeakMB, chrF2, Lines, Exit -AutoSize
$results | Export-Csv -NoTypeInformation -Encoding UTF8 (Join-Path $bench "results.csv")
Write-Host "wrote results.csv"
