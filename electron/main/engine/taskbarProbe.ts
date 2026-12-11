import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { screen, type Point } from "electron";

const IDLE_STOP_MS = 5 * 60 * 1000;
const LAST_ANSWER_MS = 30 * 60 * 1000;

const SERVER = `
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class DriftDpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[DriftDpi]::SetProcessDPIAware() | Out-Null
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]
function Find-Buttons {
  $out = @()
  foreach ($cls in 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd') {
    $c = New-Object System.Windows.Automation.PropertyCondition($A::ClassNameProperty, $cls)
    foreach ($bar in $A::RootElement.FindAll('Children', $c)) {
      $b = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
      foreach ($e in $bar.FindAll('Descendants', $b)) {
        # "Drift - 1 running window", or "App Drift pinned" when it is not running: the name, with at most one word before
        # it. Windows puts no-break spaces in these names, so they are made plain spaces first.
        $name = $e.Current.Name.Replace([string][char]160, ' ').Replace([string][char]0x202F, ' ')
        # The button's own id is the app id the browser sets for itself (app.setAppUserModelId in index.ts): it does not
        # depend on the language of Windows, so it is tried first and the name is the second way.
        if ($e.Current.AutomationId -like '*app.drift.browser*' -or $name -match '^([^ ]+ )?Drift( |$)') {
          $r = $e.Current.BoundingRectangle
          if ($r.Width -gt 0 -and $r.Height -gt 0) { $out += ('{0},{1},{2},{3}' -f [int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height) }
        }
      }
    }
  }
  $out -join ';'
}
[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()
while ($true) {
  $id = [Console]::In.ReadLine()
  if ($null -eq $id) { break }
  $answer = ''
  try { $answer = Find-Buttons } catch { }
  [Console]::Out.WriteLine($id + ':' + $answer)
  [Console]::Out.Flush()
}
`;

export function parseButtons(line: string, toDip: (p: Point) => Point): Point[] {
  const points: Point[] = [];
  for (const item of line.split(";")) {
    const [x, y, w, h] = item.split(",").map(Number);
    if (x === undefined || y === undefined || w === undefined || h === undefined || ![x, y, w, h].every(Number.isFinite)) continue;
    points.push(toDip({ x: Math.round(x + w / 2), y: Math.round(y + h / 2) }));
  }
  return points;
}

export class TaskbarProbe {
  private child: ChildProcessByStdio<Writable, Readable, null> | null = null;
  private buffer = "";
  private nextId = 1;
  private readonly waiting = new Map<string, (answer: string) => void>();
  private idle: NodeJS.Timeout | null = null;
  private last: { points: Point[]; at: number } = { points: [], at: 0 };

  warm(): void {
    if (process.platform !== "win32") return;
    this.rearm();
    if (this.child) return;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(SERVER, "utf16le").toString("base64")], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.child = child;
    this.buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.read(chunk));
    child.stdin.on("error", () => undefined);
    const gone = (): void => {
      if (this.child !== child) return;
      this.child = null;
      for (const answer of this.waiting.values()) answer("");
      this.waiting.clear();
    };
    child.on("exit", gone);
    child.on("error", gone);
  }

  async buttons(timeoutMs: number): Promise<Point[]> {
    this.warm();
    const fresh = await this.ask(timeoutMs);
    if (fresh !== null) {
      const points = parseButtons(fresh, (p) => screen.screenToDipPoint(p));
      if (points.length > 0) this.last = { points, at: Date.now() };
      return points;
    }
    return Date.now() - this.last.at < LAST_ANSWER_MS ? this.last.points : [];
  }

  stop(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.child?.kill();
    this.child = null;
  }

  private ask(timeoutMs: number): Promise<string | null> {
    const child = this.child;
    if (!child || child.stdin.destroyed) return Promise.resolve(null);
    const id = String(this.nextId++);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve(null);
      }, timeoutMs);
      this.waiting.set(id, (answer) => {
        clearTimeout(timer);
        resolve(answer);
      });
      child.stdin.write(`${id}\n`);
    });
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    let at: number;
    while ((at = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, at).replace(/\r$/, "");
      this.buffer = this.buffer.slice(at + 1);
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      const id = line.slice(0, colon);
      const answer = this.waiting.get(id);
      if (answer) {
        this.waiting.delete(id);
        answer(line.slice(colon + 1));
      }
    }
  }

  private rearm(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), IDLE_STOP_MS);
    this.idle.unref();
  }
}
