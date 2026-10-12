# Watches a patch of the screen while a tab is opened and reports, for every
# frame it manages to grab, how many of a grid of sample points are white.
# Used by live-check.mjs to catch the white flash a new webview shows before
# its first frame. Output: one "<ms>,<white points of 64>" line per frame.
#
#   powershell -File live-sampler.ps1 -X 400 -Y 300 -W 800 -H 400 -Ms 2500

param([int]$X, [int]$Y, [int]$W, [int]$H, [int]$Ms = 2500)

Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap($W, $H)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$clock = [System.Diagnostics.Stopwatch]::StartNew()
$cols = 8
$rows = 8
while ($clock.ElapsedMilliseconds -lt $Ms) {
  $g.CopyFromScreen($X, $Y, 0, 0, $bmp.Size)
  $white = 0
  for ($i = 0; $i -lt $cols; $i++) {
    for ($j = 0; $j -lt $rows; $j++) {
      $p = $bmp.GetPixel([int](($i + 0.5) * $W / $cols), [int](($j + 0.5) * $H / $rows))
      if ($p.R -ge 240 -and $p.G -ge 240 -and $p.B -ge 240) { $white++ }
    }
  }
  Write-Output ("{0},{1}" -f $clock.ElapsedMilliseconds, $white)
}
$g.Dispose()
$bmp.Dispose()
