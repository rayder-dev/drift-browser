// Real Windows input (cursor + Ctrl + wheel, which is what a precision touchpad
// sends for a pinch) over a page in the release build; reads the page's zoom.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const exe = "C:/Users/Rayder/Desktop/Browser1-master/src-tauri/target/release/my-browser.exe";
const ROAMING = path.join(process.env.APPDATA ?? "", "com.rayder.my-browser");
const PORT_FILE = path.join(ROAMING, "profiles", "default", "webview2", "EBWebView", "DevToolsActivePort");
const SKIP = new Set(["webview2", "translation-models", "EBWebView"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const targets = async (port) => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } };
  const send = (method, params = {}) => new Promise((resolve) => { const i = ++id; pending.set(i, resolve); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (e) => { const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
  return { send, evaluate, close: () => ws.close() };
}

const PS = (pid, x, y, notches, delta) => `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, int d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte sc, uint f, UIntPtr e);
}
"@
(New-Object -ComObject WScript.Shell).AppActivate(${pid}) | Out-Null
Start-Sleep -Milliseconds 600
[W]::SetCursorPos(${x}, ${y}) | Out-Null
Start-Sleep -Milliseconds 300
[W]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
for ($i = 0; $i -lt ${notches}; $i++) { [W]::mouse_event(0x0800, 0, 0, ${delta}, [UIntPtr]::Zero); Start-Sleep -Milliseconds 150 }
[W]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
`;

const backup = fs.mkdtempSync(path.join(os.tmpdir(), "drift-profile-"));
fs.cpSync(ROAMING, backup, { recursive: true, filter: (s) => !SKIP.has(path.basename(s)) });
fs.rmSync(PORT_FILE, { force: true });
const child = spawn(exe, [], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=0" }, stdio: "ignore" });
let chrome, tab;
try {
  let port;
  for (let i = 0; i < 120; i++) { try { port = fs.readFileSync(PORT_FILE, "utf8").split("\n")[0].trim(); await targets(port); break; } catch { await sleep(500); } }
  let ct;
  for (let i = 0; i < 60 && !ct; i++) { ct = (await targets(port)).find((t) => t.type === "page" && /index\.html|tauri\.localhost\/?$/.test(t.url)); if (!ct) await sleep(500); }
  chrome = await connect(ct.webSocketDebuggerUrl);
  await chrome.send("Runtime.enable");
  await sleep(3000);
  await chrome.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((b) => /^(Не сейчас|Not now)$/i.test(b.textContent.trim())); if (b) b.click(); })()`);
  const before = new Set((await targets(port)).map((t) => t.id));
  await chrome.evaluate(`window.__TAURI__.core.invoke("create_tab", { url: "https://example.com/" })`);
  await sleep(6000);
  const target = (await targets(port)).find((t) => t.type === "page" && !before.has(t.id) && /example\.com/.test(t.url));
  tab = await connect(target.webSocketDebuggerUrl);
  await tab.send("Runtime.enable");
  const win = (await chrome.send("Browser.getWindowForTarget")).result.bounds;
  const x = Math.round(win.left + win.width / 2), y = Math.round(win.top + win.height * 0.6);
  console.log("window", JSON.stringify(win), "-> cursor", x, y, "pid", child.pid);
  const dpr = () => tab.evaluate("window.devicePixelRatio");
  const run = (notches, delta) => execFileSync("powershell", ["-NoProfile", "-Command", PS(child.pid, x, y, notches, delta)], { stdio: "ignore" });
  const start = await dpr();
  run(4, 120);
  await sleep(800);
  const zoomedIn = await dpr();
  console.log(`pinch out (real Ctrl + wheel up):  ${start} -> ${zoomedIn}  ${zoomedIn > start ? "PASS" : "FAIL"}`);
  run(8, -120);
  await sleep(800);
  const zoomedOut = await dpr();
  console.log(`pinch in  (real Ctrl + wheel down): ${zoomedIn} -> ${zoomedOut}  ${zoomedOut < zoomedIn ? "PASS" : "FAIL"}`);
  console.log("zoom shown in the toolbar:", await chrome.evaluate(`[...document.querySelectorAll('button')].map((b) => b.textContent.trim()).filter((t) => /^\\d+%$/.test(t)).join(',') || 'none'`));
} finally {
  tab?.close(); chrome?.close(); child.kill();
  await sleep(1500);
  try { execFileSync("taskkill", ["/F", "/IM", "my-browser.exe"], { stdio: "ignore" }); } catch {}
  await sleep(1000);
  for (const n of fs.readdirSync(backup)) fs.cpSync(path.join(backup, n), path.join(ROAMING, n), { recursive: true, force: true });
  console.log("profile restored");
}
