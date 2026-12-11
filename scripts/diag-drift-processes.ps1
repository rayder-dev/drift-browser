# Run this in PowerShell WHILE Task Manager shows Drift's processes ungrouped:
#   powershell -ExecutionPolicy Bypass -File scripts\diag-drift-processes.ps1
# It prints every Drift process (who started it, what kind it is, which program file it runs) and the top-level windows
# each one owns. Send the output: it shows whether two copies of Drift run side by side, whether a process has lost its
# parent, and which window Windows can take for the app's own.

Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices; using System.Collections.Generic;
public class DriftWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, int cmd);
  public static List<string> ForPid(uint want) {
    var r = new List<string>();
    EnumWindows((h, l) => { uint pid; GetWindowThreadProcessId(h, out pid); if (pid == want) {
      var t = new StringBuilder(256); GetWindowText(h, t, 256); var c = new StringBuilder(256); GetClassName(h, c, 256);
      int ex = GetWindowLong(h, -20); IntPtr owner = GetWindow(h, 4);
      r.Add(string.Format("    window visible={0} class={1} title='{2}' toolwindow={3} owned={4}", IsWindowVisible(h), c, t, (ex & 0x80) != 0, owner != IntPtr.Zero)); }
      return true; }, IntPtr.Zero);
    return r;
  }
}
"@

$all = Get-CimInstance Win32_Process
$drift = $all | Where-Object { $_.Name -eq 'Drift.exe' }
$ids = $drift.ProcessId
"Drift processes: $($drift.Count)"
"Different program files: " + (($drift.ExecutablePath | Sort-Object -Unique) -join '; ')
""
foreach ($p in ($drift | Sort-Object ParentProcessId, ProcessId)) {
  $type = if ($p.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'MAIN' }
  $parent = $all | Where-Object { $_.ProcessId -eq $p.ParentProcessId }
  $parentText = if ($parent) { "$($parent.Name) ($($p.ParentProcessId))" } else { "none: parent $($p.ParentProcessId) has exited" }
  "{0,6}  {1,-12} parent: {2}  started {3}  {4} MB" -f $p.ProcessId, $type, $parentText, $p.CreationDate, [math]::Round($p.WorkingSetSize / 1MB)
  if ($type -eq 'MAIN') { [DriftWin]::ForPid([uint32]$p.ProcessId) | ForEach-Object { $_ } }
}
""
"Other programs started by Drift:"
$all | Where-Object { $ids -contains $_.ParentProcessId -and $_.Name -ne 'Drift.exe' } | ForEach-Object { "  $($_.Name) ($($_.ProcessId)) parent $($_.ParentProcessId)" }
