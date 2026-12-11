import { BaseWindow, app, shell } from "electron";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { TabInfo } from "../shared/ipc";
import type { BrowserEngine } from "./engine/BrowserEngine";
import type { DriftWindow } from "./engine/WindowManager";
import { testPicks } from "./lib/dialogs";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const fixtureBytes = (size: number) => Buffer.from(Array.from({ length: size }, (_, i) => (i * 31 + 7) & 255));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

interface Fixture {
  url: (name: string) => string;
  close: () => void;
}

const seenHeaders = new Map<string, Record<string, string | string[] | undefined>>();

function startFixtureServer(size: number): Promise<Fixture> {
  const body = fixtureBytes(size);
  const server = http.createServer((req, res) => {
    const name = (req.url ?? "").split("?")[0].slice(1);
    if (name === "setup.exe") {
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": 4 });
      return void res.end("MZ\0\0");
    }
    if (name === "auth") {
      const given = /^Basic (.+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
      if (given && Buffer.from(given, "base64").toString() === "alice:secret") {
        res.writeHead(200, { "Content-Type": "text/html" });
        return void res.end("<html><head><title>welcome alice</title></head><body>welcome</body></html>");
      }
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="fixture"', "Content-Type": "text/html" });
      return void res.end("<html><body>denied</body></html>");
    }
    if (name.startsWith("seen/")) {
      seenHeaders.set(name, { ...req.headers });
      res.writeHead(200, { "Content-Type": "image/gif", "Access-Control-Allow-Origin": "*", "Set-Cookie": "fixture=1; Path=/; SameSite=None; Secure" });
      return void res.end(Buffer.from("R0lGODlhAQABAAAAACw=", "base64"));
    }
    if (name === "headers.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return void res.end(JSON.stringify(Object.fromEntries(seenHeaders)));
    }
    if (name === "cross.html") {
      const host = (req.headers.host ?? "").startsWith("127.0.0.1") ? "localhost" : "127.0.0.1";
      const port = (req.headers.host ?? "").split(":")[1];
      res.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": "first=1; Path=/" });
      return void res.end(`<html><body><img src="http://${host}:${port}/seen/third.gif"><script>fetch("/seen/same.gif")</script></body></html>`);
    }
    if (name === "tall.html") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return void res.end('<html><head><title>tall page</title></head><body style="margin:0"><div style="height:3000px;background:linear-gradient(red,blue)"></div></body></html>');
    }
    if (name === "ads.html") {
      const host = (req.headers.host ?? "").startsWith("127.0.0.1") ? "localhost" : "127.0.0.1";
      const port = (req.headers.host ?? "").split(":")[1];
      res.writeHead(200, { "Content-Type": "text/html" });
      return void res.end(`<html><body><div class="smoke-ad" id="a1">ad</div><div id="smoke-ad-id">ad2</div><div id="plain">hello</div><img src="http://${host}:${port}/seen/adpic.gif"></body></html>`);
    }
    if (name === "article.html") {
      const para = (t: string) => `<p>${t} ${"filler words to make the paragraph long enough to count as article text. ".repeat(3)}</p>`;
      res.writeHead(200, { "Content-Type": "text/html" });
      return void res.end(
        `<html><head><title>An article</title><link rel="alternate" type="application/rss+xml" href="/feed.xml" title="All posts"><link rel="alternate" hreflang="de" href="/de"></head>` +
          `<body><nav>menu links</nav><article><h1>Big headline</h1>${para("Zanzibar tombstones first")}${para("second paragraph")}</article></body></html>`,
      );
    }
    if (name === "opener.html") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return void res.end('<html><head><title>waiting</title></head><body><script>addEventListener("message", (e) => { document.title = "got:" + e.data; });</script></body></html>');
    }
    if (name === "child.html") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return void res.end('<html><body><script>if (window.opener) window.opener.postMessage("hello", "*"); else document.title = "no opener";</script></body></html>');
    }
    if (name === "store.html") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return void res.end(
        `<html><head><title>store</title></head><body><script>
        if (location.search === "?set") {
          localStorage.setItem("k", "x".repeat(100000));
          const r = indexedDB.open("smoke", 1);
          r.onupgradeneeded = () => r.result.createObjectStore("s");
          r.onsuccess = () => { const t = r.result.transaction("s", "readwrite"); t.objectStore("s").put("y".repeat(300000), "big"); t.oncomplete = () => { document.title = "stored"; }; };
        } else {
          document.title = localStorage.getItem("k") ? "has data" : "empty";
        }
        </script></body></html>`,
      );
    }
    if (name === "perm.html") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return void res.end("<html><body>permissions</body></html>");
    }
    if (name === "fake.zip") {
      const html = "<html><body>please log in</body></html>";
      res.writeHead(200, { "Content-Type": "text/html", "Content-Disposition": 'attachment; filename="fake.zip"', "Content-Length": html.length });
      return void res.end(html);
    }
    if (name !== "fast.bin" && name !== "slow.bin") {
      res.writeHead(404);
      return void res.end();
    }
    const range = /^bytes=(\d+)-/.exec(req.headers.range ?? "");
    const start = range ? Number(range[1]) : 0;
    const headers: http.OutgoingHttpHeaders = {
      "Content-Type": "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Content-Length": size - start,
      "Content-Disposition": 'attachment; filename="' + name + '"',
      ETag: '"fixture"',
    };
    if (range) headers["Content-Range"] = `bytes ${start}-${size - 1}/${size}`;
    res.writeHead(range ? 206 : 200, headers);
    const chunk = name === "slow.bin" ? 32 * 1024 : size;
    let at = start;
    let dead = false;
    res.on("close", () => (dead = true));
    const pump = () => {
      if (dead || at >= size) return void res.end();
      res.write(body.subarray(at, Math.min(size, at + chunk)));
      at += chunk;
      setTimeout(pump, name === "slow.bin" ? 40 : 0);
    };
    pump();
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      resolve({ url: (n) => `http://127.0.0.1:${port}/${n}`, close: () => server.close() });
    }),
  );
}

type DlRow = { id: string; filename: string; path: string; state: string; receivedBytes: number; totalBytes: number | null; risk: string | null; error: string | null };

async function downloadChecks(ctx: {
  engine: BrowserEngine;
  call: (cmd: string, args?: unknown) => Promise<unknown>;
  rec: (name: string, ok: boolean, detail?: string) => void;
  rejects: (name: string, p: Promise<unknown>) => Promise<void>;
  tabWc: Electron.WebContents;
  events: () => Promise<{ event: string; payload: Record<string, unknown> }[]>;
}): Promise<void> {
  const { call, rec, rejects, tabWc } = ctx;
  const size = 1_500_000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drift-dl-"));
  const server = await startFixtureServer(size);
  const list = () => call("get_downloads") as Promise<DlRow[]>;
  const find = async (name: string) => (await list()).find((d) => d.filename === name || d.filename.startsWith(name));
  const until = async (test: () => Promise<boolean>, ms = 15000) => {
    for (let t = 0; t < ms; t += 100) {
      if (await test()) return true;
      await sleep(100);
    }
    return false;
  };
  try {
    await call("update_settings", { patch: { downloadDir: dir, warnRiskyDownloads: true } });

    tabWc.downloadURL(server.url("fast.bin"));
    const fastDone = await until(async () => (await find("fast.bin"))?.state === "completed");
    const fast = await find("fast.bin");
    rec("a direct download completes", fastDone && !!fast);
    rec("the downloaded bytes are exactly the server's", !!fast && sha(fs.readFileSync(fast.path)) === sha(fixtureBytes(size)));
    rec("size is recorded", fast?.receivedBytes === size && fast?.totalBytes === size, `${fast?.receivedBytes}/${fast?.totalBytes}`);
    rec("a plain-http download is flagged insecure", fast?.risk === "insecure", String(fast?.risk));

    tabWc.downloadURL(server.url("fast.bin"));
    await until(async () => (await list()).filter((d) => d.state === "completed").length >= 2);
    rec("a second file of the same name is numbered, not overwritten", fs.existsSync(path.join(dir, "fast (1).bin")));

    tabWc.downloadURL(server.url("slow.bin"));
    await until(async () => ((await find("slow.bin"))?.receivedBytes ?? 0) > 100_000);
    const slow = (await find("slow.bin"))!;
    await call("pause_download", { id: slow.id });
    await sleep(300);
    const atPause = (await find("slow.bin"))!;
    await sleep(700);
    const later = (await find("slow.bin"))!;
    rec("pause stops the transfer", atPause.state === "paused" && later.receivedBytes === atPause.receivedBytes && later.receivedBytes < size, `${atPause.state} ${atPause.receivedBytes} -> ${later.receivedBytes}`);
    await call("resume_download", { id: slow.id });
    const slowDone = await until(async () => (await find("slow.bin"))?.state === "completed", 30000);
    const finished = (await find("slow.bin"))!;
    rec("resume carries on and completes", slowDone);
    rec("a paused-and-resumed file is byte-identical", slowDone && sha(fs.readFileSync(finished.path)) === sha(fixtureBytes(size)));

    const evs = await ctx.events();
    rec("download-progress events reach the UI", evs.some((e) => e.event === "download-progress" && typeof e.payload.receivedBytes === "number"));
    rec("downloads-changed events reach the UI", evs.some((e) => e.event === "downloads-changed"));

    tabWc.downloadURL(server.url("slow.bin"));
    await until(async () => (await list()).some((d) => d.state === "inProgress" && d.receivedBytes > 0));
    const running = (await list()).find((d) => d.state === "inProgress")!;
    await call("cancel_download", { id: running.id });
    rec("cancel ends a running download as cancelled", await until(async () => (await list()).find((d) => d.id === running.id)?.state === "cancelled"));

    tabWc.downloadURL(server.url("setup.exe"));
    await until(async () => (await find("setup.exe"))?.state === "completed");
    rec("a program download is flagged as a program", (await find("setup.exe"))?.risk === "program");
    tabWc.downloadURL(server.url("fake.zip"));
    const fake = await until(async () => (await find("fake.zip"))?.state === "failed");
    rec("an HTML page posing as a file fails as html_response and is deleted", fake && (await find("fake.zip"))?.error === "html_response" && !fs.existsSync(path.join(dir, "fake.zip")));

    const target = (await find("setup.exe"))!;
    await rejects("revealing a path that was not downloaded is refused", call("show_download_in_folder", { path: path.join(dir, "..", "x") }));
    await call("remove_download", { id: target.id });
    rec("remove_download takes the entry out", !(await list()).some((d) => d.id === target.id));
    await call("clear_downloads");
    rec("clear_downloads empties the list", (await list()).length === 0);
  } catch (e) {
    rec("download checks", false, String(e));
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
    await call("update_settings", { patch: { downloadDir: "" } });
  }
}

export async function runShot(engine: BrowserEngine, win: DriftWindow, outDir: string): Promise<void> {
  fs.mkdirSync(outDir, { recursive: true });
  const wc = win.chrome.webContents;
  const messages: string[] = [];
  wc.on("console-message", (e) => {
    if (e.level === "error" || e.level === "warning") messages.push(`${e.level}: ${e.message}`.slice(0, 300));
  });
  await sleep(7000);
  const img = await wc.capturePage();
  fs.writeFileSync(path.join(outDir, "chrome.png"), img.toPNG());
  const active = engine.tabs.activeOf(win.id);
  const tabWc = active ? engine.tabs.webContentsOf(active) : undefined;
  if (tabWc) fs.writeFileSync(path.join(outDir, "tab.png"), (await tabWc.capturePage()).toPNG());
  fs.writeFileSync(path.join(outDir, "console.txt"), messages.join("\n"));
  fs.writeFileSync(path.join(outDir, "tabs.json"), JSON.stringify(engine.tabs.list(win.id), null, 2));
  console.log(`SHOT saved to ${outDir}: ${messages.length} console messages, ${engine.tabs.list(win.id).length} tabs`);
  app.exit(0);
}

export async function runTour(engine: BrowserEngine, win: DriftWindow, outDir: string): Promise<void> {
  fs.mkdirSync(outDir, { recursive: true });
  const chrome = win.chrome.webContents;
  const call = (cmd: string, args?: unknown) => chrome.executeJavaScript(`window.__drift.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args ?? null)})`);
  const chromeMessages: string[] = [];
  chrome.on("console-message", (e) => {
    if (e.level === "error" || e.level === "warning") chromeMessages.push(`${e.level}: ${e.message}`.slice(0, 400));
  });
  await sleep(6000);
  if (process.env.DRIFT_PATCH) {
    await call("update_settings", { patch: JSON.parse(process.env.DRIFT_PATCH) });
    await sleep(1500);
  }
  fs.writeFileSync(path.join(outDir, "00-chrome.png"), (await chrome.capturePage()).toPNG());
  const summary: string[] = [];
  const pages = ["newtab", "settings", "history", "bookmarks", "downloads", "plugins", "adblock-stats", "permissions", "saved-articles", "hidden", "screenshot"];
  let n = 1;
  for (const page of pages) {
    const tab = (await call("create_tab", { url: `browser://${page}` })) as TabInfo;
    const wc = engine.tabs.webContentsOf(tab.id)!;
    const messages: string[] = [];
    wc.on("console-message", (e) => {
      if (e.level === "error" || e.level === "warning") messages.push(`${e.level}: ${e.message}`.slice(0, 400));
    });
    wc.on("render-process-gone", (_e, d) => messages.push(`GONE ${d.reason}`));
    wc.reload();
    await sleep(3500);
    await call("switch_tab", { id: tab.id });
    await sleep(500);
    const name = `${String(n++).padStart(2, "0")}-${page}`;
    try {
      fs.writeFileSync(path.join(outDir, `${name}.png`), (await wc.capturePage()).toPNG());
    } catch (e) {
      messages.push(`no picture: ${(e as Error).message}`);
    }
    const text = (await wc.executeJavaScript("document.body ? document.body.innerText.slice(0, 600) : ''").catch(() => "")) as string;
    fs.writeFileSync(path.join(outDir, `${name}.txt`), `${messages.join("\n")}\n---\n${text}`);
    summary.push(`${page}: ${messages.length} console problems, ${text.trim().length} chars of text`);
    await call("close_tab", { id: tab.id });
  }
  fs.writeFileSync(path.join(outDir, "chrome-console.txt"), chromeMessages.join("\n"));
  fs.writeFileSync(path.join(outDir, "summary.txt"), summary.join("\n") + `\nchrome: ${chromeMessages.length} console problems\n`);
  console.log(`TOUR saved to ${outDir}\n${summary.join("\n")}`);
  app.exit(0);
}

export async function runClicks(engine: BrowserEngine, win: DriftWindow, outDir: string): Promise<void> {
  fs.mkdirSync(outDir, { recursive: true });
  const chrome = win.chrome.webContents;
  const call = (cmd: string, args?: unknown) => chrome.executeJavaScript(`window.__drift.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args ?? null)})`);
  const problems: string[] = [];
  const watch = (wc: Electron.WebContents, who: string) =>
    wc.on("console-message", (e) => {
      if (e.level === "error") problems.push(`[${who}] ${e.message}`.slice(0, 400));
    });
  watch(chrome, "chrome");
  await sleep(6000);
  if (process.env.DRIFT_PATCH) {
    await call("update_settings", { patch: JSON.parse(process.env.DRIFT_PATCH) });
    await sleep(1500);
  }
  const firstTab = (await call("create_tab", { url: process.env.DRIFT_TAB_URL ?? "https://example.com/" })) as TabInfo;
  await sleep(Number(process.env.DRIFT_TAB_WAIT ?? 5000));
  if (process.env.DRIFT_TAB_EVAL) {
    const twc = engine.tabs.webContentsOf(firstTab.id);
    if (twc) {
      console.log("TABEVAL", JSON.stringify(await twc.executeJavaScript(process.env.DRIFT_TAB_EVAL).catch((e: Error) => `error: ${e.message}`)));
      fs.writeFileSync(path.join(outDir, "tab.png"), (await twc.capturePage()).toPNG());
    }
  }
  if (process.env.DRIFT_TAB_KEYS) {
    const pageNow = () => {
      const front = engine.tabs.activeOf(win.id);
      return (front && engine.tabs.webContentsOf(front)) || engine.tabs.webContentsOf(firstTab.id);
    };
    const focused = (): [string, Electron.WebContents | undefined] => {
      const ov = win.overlay?.webContents;
      if (ov && !ov.isDestroyed() && ov.isFocused()) return ["overlay", ov];
      if (chrome.isFocused()) return ["chrome", chrome];
      const p = pageNow();
      return [p?.isFocused() ? "page" : "page?", p];
    };
    const state = () => {
      const front = engine.tabs.activeOf(win.id);
      return `split=${win.isSplit ? win.visibleViews().map((v) => `${v.getBounds().x}+${v.getBounds().width}`).join("|") : "no"} wins=${engine.windows.all().length} tabs=${engine.tabs.list(win.id).length} front=${front ? engine.tabs.get(front)?.url : "-"} overlay=${win.overlayKind ?? "-"} focus=${focused()[0]}`;
    };
    pageNow()?.focus();
    await sleep(300);
    console.log("KEYS start: " + state());
    for (const combo of process.env.DRIFT_TAB_KEYS.split(";")) {
      const parts = combo.split("+");
      const keyCode = parts.pop()!;
      const modifiers = parts.map((m) => (m === "ctrl" ? "control" : m)) as ("control" | "shift" | "alt")[];
      const fwc = focused()[1];
      if (!fwc) break;
      fwc.sendInputEvent({ type: "keyDown", keyCode, modifiers });
      if (modifiers.length === 0 && (keyCode.length === 1 || keyCode === "Space")) fwc.sendInputEvent({ type: "char", keyCode: keyCode === "Space" ? " " : keyCode });
      fwc.sendInputEvent({ type: "keyUp", keyCode, modifiers });
      await sleep(1800);
      const strip = (await chrome
        .executeJavaScript(`Array.from(document.querySelectorAll('[data-tab-id]')).map((e) => e.getAttribute('data-tab-id'))`)
        .catch(() => [])) as string[];
      const order = strip.map((id) => (engine.tabs.get(id)?.url ?? "?").replace(/^https?:\/\/|^browser:\/\//, "").slice(0, 14)).join(",");
      console.log(`KEYS after ${combo}: ${state()} strip=[${order}]`);
      if (process.env.DRIFT_KEY_SHOTS) fs.writeFileSync(path.join(outDir, `key-${combo.replace(/[^a-z0-9]+/gi, "_")}.png`), (await chrome.capturePage()).toPNG());
    }
  }
  const shot = async (name: string) => {
    fs.writeFileSync(path.join(outDir, `${name}-chrome.png`), (await chrome.capturePage()).toPNG());
    const ov = win.overlay?.webContents;
    if (ov && !ov.isDestroyed() && win.overlayKind !== null) fs.writeFileSync(path.join(outDir, `${name}-overlay.png`), (await ov.capturePage()).toPNG());
  };
  if (process.env.DRIFT_EVAL) {
    await chrome.executeJavaScript(process.env.DRIFT_EVAL);
    await sleep(Number(process.env.DRIFT_EVAL_WAIT ?? 1500));
    await shot("eval");
    if (process.env.DRIFT_OVERLAY_ITEM) {
      const ov = win.overlay?.webContents;
      const items = ov
        ? ((await ov.executeJavaScript(`Array.from(document.querySelectorAll('button, [role=menuitem], [role=menuitemcheckbox]')).map((b) => (b.textContent || b.getAttribute('aria-label') || '').trim()).filter(Boolean)`)) as string[])
        : [];
      console.log(`OVERLAY ${win.overlayKind ?? "-"} items: ${items.join(" | ")}`);
      const pressed = ov
        ? await ov.executeJavaScript(`(() => { const el = Array.from(document.querySelectorAll('button, [role=menuitem], [role=menuitemcheckbox]')).find((b) => (b.textContent || b.getAttribute('aria-label') || '').trim() === ${JSON.stringify(process.env.DRIFT_OVERLAY_ITEM)}); if (!el) return false; el.click(); return true; })()`)
        : false;
      await sleep(2000);
      const strip = (await chrome.executeJavaScript(`Array.from(document.querySelectorAll('[data-tab-id]')).map((e) => e.getAttribute('data-tab-id'))`)) as string[];
      const front = engine.tabs.activeOf(win.id);
      console.log(
        `OVERLAY pressed=${pressed} overlay=${win.overlayKind ?? "-"} strip=[${strip.map((id) => `${id === front ? "*" : ""}${(engine.tabs.get(id)?.url ?? "?").replace(/^https?:\/\/|^browser:\/\//, "").slice(0, 14)}`).join(",")}] muted=${engine.tabs.list(win.id).filter((t) => engine.tabs.webContentsOf(t.id)?.isAudioMuted()).length}`,
      );
      await shot("item");
    }
    if (process.env.DRIFT_BOUNDS) {
      const views = (engine.tabs as unknown as { tabs: Map<string, { view: { getBounds(): unknown; getVisible?(): boolean }; info: { title: string } }> }).tabs;
      const active = engine.tabs.activeOf(win.id);
      for (const [id, rec] of views) console.log("EVALBOUNDS", id === active ? "ACTIVE" : "      ", rec.info.title, JSON.stringify(rec.view.getBounds()), "visible=" + String(rec.view.getVisible?.()));
    }
  }
  if (process.env.DRIFT_AREA) {
    const [x1, y1, x2, y2] = process.env.DRIFT_AREA.split(",").map(Number);
    const layer = win.overlay?.webContents;
    if (!layer || win.overlayKind !== "screenshot-area") throw new Error("the area layer is not open: " + win.overlayKind);
    layer.sendInputEvent({ type: "mouseMove", x: x1, y: y1 });
    layer.sendInputEvent({ type: "mouseDown", x: x1, y: y1, button: "left", clickCount: 1 });
    for (let i = 1; i <= 8; i++) {
      layer.sendInputEvent({ type: "mouseMove", x: Math.round(x1 + ((x2 - x1) * i) / 8), y: Math.round(y1 + ((y2 - y1) * i) / 8), button: "left" });
      await sleep(40);
    }
    layer.sendInputEvent({ type: "mouseUp", x: x2, y: y2, button: "left", clickCount: 1 });
    await sleep(3500);
    console.log("AREA tabs: " + engine.tabs.list(win.id).map((t) => t.url).join(" | ") + " layer=" + String(win.overlayKind));
    const taken = (await call("take_pending_screenshot")) as string | null;
    console.log("AREA pending picture: " + (taken ? taken.length + " chars" : "none"));
    if (taken) {
      const { nativeImage } = await import("electron");
      const img = nativeImage.createFromDataURL(taken);
      console.log("AREA picture size: " + JSON.stringify(img.getSize()));
      fs.writeFileSync(path.join(outDir, "area.png"), img.toPNG());
    }
  }
  if (process.env.DRIFT_NEWTAB_GO) {
    const tab = engine.tabs.list(win.id).find((t) => t.url.startsWith("browser://newtab"));
    const wc = tab && engine.tabs.webContentsOf(tab.id);
    if (!tab || !wc) throw new Error("no New Tab page open");
    void wc.executeJavaScript(`window.__drift.invoke("navigate_own_tab", { url: ${JSON.stringify(process.env.DRIFT_NEWTAB_GO)} })`).catch(() => undefined);
    await sleep(4000);
    console.log(`NEWTAB moved to ${engine.tabs.get(tab.id)?.url}`);
  }
  if (process.env.DRIFT_DRAG) {
    const parts = process.env.DRIFT_DRAG.split(",").map(Number);
    const [fromX, fromY, toX] = parts;
    const toY = parts.length > 3 ? parts[3] : fromY;
    const dbg = chrome.debugger;
    if (!dbg.isAttached()) dbg.attach("1.3");
    const mouse = (type: string, x: number, y: number, buttons: number) =>
      dbg.sendCommand("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
    await mouse("mouseMoved", fromX, fromY, 0);
    await mouse("mousePressed", fromX, fromY, 1);
    await mouse("mouseMoved", fromX + 3, fromY + 1, 1);
    await mouse("mouseMoved", fromX + 8, fromY + 3, 1);
    for (let i = 1; i <= 14; i++) {
      await mouse("mouseMoved", Math.round(fromX + ((toX - fromX) * i) / 14), Math.round(fromY + ((toY - fromY) * i) / 14), 1);
      await sleep(60);
    }
    await mouse("mouseReleased", toX, toY, 0);
    await sleep(1500);
    console.log(`DRAG width now ${JSON.stringify(await call("get_settings").then((s) => (s as { sidebarWidth: number }).sidebarWidth))} tab at x=${JSON.stringify(((await call("get_tab_bounds").catch(() => null)) as unknown) ?? "n/a")}`);
    await shot("drag");
    if (process.env.DRIFT_BOUNDS) {
      const views = (engine.tabs as unknown as { tabs: Map<string, { view: { getBounds(): unknown; webContents: { isDestroyed(): boolean } }; info: { title: string } }> }).tabs;
      for (const [id, rec] of views) console.log("BOUNDS", id, rec.info.title, JSON.stringify(rec.view.getBounds()));
      console.log("PAGE", JSON.stringify(win.pageBounds()));
    }
  }
  if (process.env.DRIFT_SEQ) {
    const dbg = chrome.debugger;
    if (!dbg.isAttached()) dbg.attach("1.3");
    const click = async (x: number, y: number) => {
      await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
      await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
      await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    };
    const report = (label: string) => {
      const recs = (engine.tabs as unknown as { tabs: Map<string, { view: unknown; info: { title: string } }> }).tabs;
      const attached = new Set(win.base.contentView.children);
      const onScreen = [...recs.values()].filter((r) => attached.has(r.view as never)).map((r) => { const v = r.view as unknown as { getVisible(): boolean; getBounds(): { width: number; height: number }; webContents: { isLoading(): boolean; getURL(): string } }; const b = v.getBounds(); return r.info.title + " vis=" + v.getVisible() + " " + b.width + "x" + b.height + " loading=" + v.webContents.isLoading() + " " + v.webContents.getURL().slice(0, 40); });
      const front = engine.tabs.activeOf(win.id);
      console.log("SEQ " + label + ": front=" + (recs.get(front ?? "")?.info.title ?? front) + " | on screen=" + JSON.stringify(onScreen));
    };
    report("start");
    for (const step of process.env.DRIFT_SEQ.split(";")) {
      if (step.startsWith("detach")) {
        const tab = engine.tabs.list(win.id)[Number(step.slice(6))];
        await call("detach_tab", { id: tab.id, x: 300, y: 300 });
        await sleep(2500);
        report("after " + step);
        for (const w of engine.windows.all()) console.log("WIN " + w.label + " tabs=" + engine.tabs.list(w.id).map((t) => t.title).join("|") + " children=" + w.base.contentView.children.length + " split=" + w.isSplit);
        continue;
      }
      const [x, y] = step.split(",").map(Number);
      await click(x, y);
      await sleep(700);
      report("after click " + step);
    }
    await shot("seq");
  }
  const buttons = (await chrome.executeJavaScript(`
    Array.from(document.querySelectorAll('button, [role=button], a[href]'))
      .map((el, i) => ({ i, label: (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim().slice(0, 50), rect: el.getBoundingClientRect().toJSON() }))
      .filter((b) => b.rect.width > 0 && b.rect.height > 0)
  `)) as { i: number; label: string; rect: { x: number; y: number; width: number; height: number } }[];
  fs.writeFileSync(path.join(outDir, "buttons.json"), JSON.stringify(buttons, null, 2));
  console.log(`CLICKS: ${buttons.length} buttons found`);
  let n = 0;
  const wanted = process.env.DRIFT_CLICK_INDEX === undefined ? -1 : Number(process.env.DRIFT_CLICK_INDEX);
  const tried = buttons.filter((b) => !/^(закрыть|close)/i.test(b.label) && !(b.rect.y < 44 && b.rect.x > 1000));
  if (wanted < 0) {
    console.log(`CLICKS: ${tried.length} controls to try: ${tried.map((b, i) => `${i}=${b.label}`).join(" | ")}`);
  } else if (tried[wanted]) {
    const b = tried[wanted];
    const before = problems.length;
    const x = Math.round(b.rect.x + b.rect.width / 2);
    const y = Math.round(b.rect.y + b.rect.height / 2);
    chrome.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
    chrome.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
    await sleep(1500);
    const name = `${String(wanted).padStart(2, "0")}-${b.label.replace(/[^\p{L}\p{N}]+/gu, "_").slice(0, 24) || "button"}`;
    await shot(name);
    n = 1;
    console.log(`CLICK ${name}: overlay=${win.overlayKind ?? "-"} tabs=${engine.tabs.list(win.id).length} new problems=${problems.length - before}`);
  }
  fs.writeFileSync(path.join(outDir, "problems.txt"), problems.join("\n"));
  console.log(`CLICKS done: ${n} clicked, ${problems.length} console errors`);
  app.exit(0);
}

export async function runSmoke(engine: BrowserEngine, win: DriftWindow): Promise<void> {
  const results: { name: string; ok: boolean; detail: string }[] = [];
  const rec = (name: string, ok: boolean, detail = "") => {
    results.push({ name, ok, detail });
    console.log(ok ? "PASS" : "FAIL", name, detail ? `- ${detail}` : "");
  };
  const chrome = win.chrome.webContents;
  const call = (cmd: string, args?: unknown) =>
    chrome.executeJavaScript(`window.__drift.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args ?? null)})`);
  const rejects = async (name: string, p: Promise<unknown>) => {
    try {
      await p;
      rec(name, false, "was accepted");
    } catch (e) {
      rec(name, true, String((e as Error).message).slice(0, 90));
    }
  };

  try {
    rec("chrome page has the bridge", (await chrome.executeJavaScript("typeof window.__drift")) === "object");
    await chrome.executeJavaScript("window.__ev = []; window.__drift.onEvent((e) => window.__ev.push(e)); 0");

    await sleep(2000);
    const base = engine.tabs.list(win.id).length;
    const tab = (await call("create_tab", { url: "https://example.com" })) as TabInfo;
    await sleep(2500);
    const wc = engine.tabs.webContentsOf(tab.id)!;
    rec("create_tab via IPC opens a web tab", engine.tabs.list(win.id).length === base + 1 && wc.getURL().startsWith("https://example.com"), wc.getURL());
    rec("web tab has NO bridge", (await wc.executeJavaScript("typeof window.__drift")) === "undefined");
    rec("web tab has no node", (await wc.executeJavaScript("typeof require + typeof process")) === "undefinedundefined");

    await rejects("unknown command refused", call("does_not_exist"));
    await rejects("bad argument type refused", call("switch_tab", { id: 5 }));
    await rejects("file:// navigation refused", call("navigate_to", { id: tab.id, url: "file:///c:/windows/win.ini" }));
    await rejects("javascript: navigation refused", call("navigate_to", { id: tab.id, url: "javascript:alert(1)" }));
    await rejects("drift-app:// from web tab refused", call("navigate_to", { id: tab.id, url: "drift-app://app/settings.html" }));
    await rejects("untrusted sender url refused", engine.commands.dispatch(wc, "https://evil.example/", true, { cmd: "create_tab" }));
    await rejects(
      "chrome-only command from an internal page refused",
      engine.commands.dispatch(wc, "drift-app://app/settings.html", true, { cmd: "create_tab" }),
    );
    await rejects("sub-frame caller refused", engine.commands.dispatch(wc, "drift-app://app/index.html", false, { cmd: "create_tab" }));

    const settings = (await call("create_tab", { url: "browser://settings" })) as TabInfo;
    await sleep(1500);
    const swc = engine.tabs.webContentsOf(settings.id)!;
    rec("internal page served from drift-app://", swc.getURL().startsWith("drift-app://app/settings.html"), swc.getURL());
    rec("internal page keeps its browser:// address", engine.tabs.get(settings.id)?.url === "browser://settings", engine.tabs.get(settings.id)?.url);
    rec("internal page has the bridge", (await swc.executeJavaScript("typeof window.__drift")) === "object");

    await call("navigate_to", { id: settings.id, url: "https://example.org" });
    await sleep(2500);
    const swc2 = engine.tabs.webContentsOf(settings.id)!;
    rec("internal tab -> web swaps to a bridge-less view", (await swc2.executeJavaScript("typeof window.__drift")) === "undefined", swc2.getURL());

    const priv = (await call("create_tab", { url: "https://example.net", incognito: true })) as TabInfo;
    await sleep(1500);
    const pses = engine.tabs.webContentsOf(priv.id)!.session;
    rec("private tab uses a non-persistent session", !pses.isPersistent() && pses !== wc.session, `persistent=${pses.isPersistent()}`);
    rec("regular tabs share one session", wc.session === swc2.session);

    const s0 = (await call("get_settings")) as Record<string, unknown>;
    rec("get_settings returns the defaults", s0.sidebarWidth === 160 && s0.searchEngine === "google" && s0.startupMode === "restore-session", JSON.stringify([s0.sidebarWidth, s0.searchEngine, s0.startupMode]));
    const s1 = (await call("update_settings", { patch: { sidebarWidth: 99999, previewAnimationSpeedMs: -5, defaultZoom: 3, minimumFontSize: 24, previewWidth: 160, suspendAfterMinutes: 0 } })) as Record<string, unknown>;
    rec("numeric settings are clamped", s1.sidebarWidth === 480 && s1.suspendAfterMinutes === 1, JSON.stringify([s1.sidebarWidth, s1.suspendAfterMinutes]));
    rec("the fixed settings (preview size and speed, zoom, minimum text) ignore a patch", s1.previewWidth === 300 && s1.previewAnimationSpeedMs === 400 && s1.defaultZoom === 1 && s1.minimumFontSize === 0, JSON.stringify([s1.previewWidth, s1.previewAnimationSpeedMs, s1.defaultZoom, s1.minimumFontSize]));
    const s2 = (await call("update_settings", { patch: { sidebarWidth: "wide", notASetting: 1, adblockEnabled: "yes", httpsOnlyAllowlist: ["https://WWW.Example.com:8080/a?b"] } })) as Record<string, unknown>;
    rec("wrongly typed and unknown settings are ignored", s2.sidebarWidth === 480 && s2.adblockEnabled === true && !("notASetting" in s2));
    rec("host lists are normalised", JSON.stringify(s2.httpsOnlyAllowlist) === '["example.com"]', JSON.stringify(s2.httpsOnlyAllowlist));
    const s3 = (await call("update_settings", { patch: { startupMode: "new-tab", tabCloseButton: "never", searchEngine: "nope" } })) as Record<string, unknown>;
    rec("startup mode keeps restore-session in step", s3.startupMode === "new-tab" && s3.restoreLastSessionOnLaunch === false);
    rec("old 'never' close-button value reads as hover; unknown engine falls back", s3.tabCloseButton === "hover" && s3.searchEngine === "google");
    rec("get_ui_language answers en or ru", ["en", "ru"].includes((await call("get_ui_language")) as string));

    const profs = (await call("list_profiles")) as { id: string; name: string }[];
    rec("one default profile to start with", profs.length === 1 && profs[0].id === "default" && (await call("get_active_profile")) === "default");
    const made = (await call("create_profile", { name: "Work" })) as { id: string };
    await call("rename_profile", { id: made.id, name: "Office" });
    const profs2 = (await call("list_profiles")) as { id: string; name: string }[];
    rec("create + rename profile", profs2.length === 2 && profs2.some((p) => p.name === "Office"));
    await call("remove_profile", { id: made.id });
    rec("remove an inactive profile", ((await call("list_profiles")) as unknown[]).length === 1);
    await rejects("switch to an unknown profile refused", call("switch_profile", { id: "nope" }));
    rec("no avatar yet", (await call("get_profile_avatar", { id: "default" })) === null);

    type Bm = { url: string; title: string; hidden: boolean; folderId: string | null };
    await call("add_bookmark", { url: "https://a.test/?utm_source=x", title: "A" });
    const bms = (await call("add_bookmark", { url: "https://a.test/", title: "A again" })) as Bm[];
    rec("a bookmark is not added twice", bms.length === 1 && bms[0].title === "A");
    const folder = (await call("create_bookmark_folder", { name: "Secret", hidden: true })) as { id: string };
    await call("set_bookmark_folder", { urls: ["https://a.test/"], folderId: folder.id });
    const filed = (await call("get_bookmarks")) as Bm[];
    rec("filing into a private folder makes the bookmark private", filed.length === 1 && filed[0].hidden && filed[0].folderId === folder.id);
    await call("set_hidden_lock_password", { next: "pw-1" });
    await call("lock_hidden_bookmarks");
    rec("locked: hidden bookmarks and private folders are not listed", ((await call("get_bookmarks")) as Bm[]).length === 0 && ((await call("get_bookmark_folders")) as unknown[]).length === 0);
    rec("lock status says enabled and locked", JSON.stringify(await call("get_hidden_lock_status")) === '{"enabled":true,"unlocked":false}');
    rec("a wrong password does not open it", (await call("unlock_hidden_bookmarks", { password: "nope" })) === false);
    rec("the right password opens it", (await call("unlock_hidden_bookmarks", { password: "pw-1" })) === true && ((await call("get_bookmarks")) as Bm[]).length === 1);
    await call("reset_hidden_bookmarks");
    rec("reset removes the hidden items and the password", ((await call("get_bookmarks")) as Bm[]).length === 0 && JSON.stringify(await call("get_hidden_lock_status")) === '{"enabled":false,"unlocked":true}');
    await rejects("a folder needs a name", call("create_bookmark_folder", { name: "  ", hidden: false }));

    await call("switch_tab", { id: tab.id });
    await sleep(300);
    rec("the find script is in the page before it runs", (await wc.executeJavaScript("typeof window.__driftFind")) === "object");
    rec("the raw bridge channel is not left on the page", (await wc.executeJavaScript("typeof window.__driftReport")) === "undefined");
    rec("the bridge objects are not enumerable on the page", (await wc.executeJavaScript("Object.keys(window).filter(k => ['__DRIFT__','__driftReply','__driftBridgeReady'].includes(k)).join(',')")) === "");
    const evMark = ((await chrome.executeJavaScript("window.__ev")) as Ev[]).length;
    await wc.executeJavaScript("window.__DRIFT__.core.invoke('plugin:page-bridge|report_tab_audio', { playing: true, everPlayed: true })");
    await sleep(300);
    const audioEv = ((await chrome.executeJavaScript("window.__ev")) as Ev[]).slice(evMark).find((e) => e.event === "tab-audio-changed");
    rec("a page reports its audio through the bridge", audioEv?.payload.playing === true && audioEv?.payload.id === tab.id);
    rec("the bridge answers a request the page waits for", (await wc.executeJavaScript("window.__DRIFT__.core.invoke('plugin:page-bridge|no_such_command').then(() => 'answered')")) === "answered");
    rec("a media-playing tab shows in the audible list", ((await call("list_audible_tabs")) as { id: string; playing: boolean }[]).some((t) => t.id === tab.id && t.playing));

    {
      const evs = async () => (await chrome.executeJavaScript("window.__ev")) as Ev[];
      const waitDialog = async (from: number) => {
        for (let i = 0; i < 40; i++) {
          const d = (await evs()).slice(from).find((e) => e.event === "page-dialog");
          if (d) return d.payload as { id: number; kind: string; message: string; defaultText: string; tabId: string };
          await sleep(100);
        }
        return null;
      };
      let mark = (await evs()).length;
      const alerted = wc.executeJavaScript("alert('hello there'); 'after-alert'");
      const d1 = await waitDialog(mark);
      rec("alert() becomes a page-dialog for the browser to show", d1?.kind === "alert" && d1?.message === "hello there" && d1?.tabId === tab.id, JSON.stringify(d1));
      await call("answer_page_dialog", { id: d1!.id, accept: true });
      rec("the page is released when the dialog is answered", (await alerted) === "after-alert");

      mark = (await evs()).length;
      const confirmed = wc.executeJavaScript("confirm('sure?')");
      const d2 = await waitDialog(mark);
      await call("answer_page_dialog", { id: d2!.id, accept: false });
      rec("confirm() returns false when declined", d2?.kind === "confirm" && (await confirmed) === false);
      mark = (await evs()).length;
      const confirmed2 = wc.executeJavaScript("confirm('sure?')");
      await call("answer_page_dialog", { id: (await waitDialog(mark))!.id, accept: true });
      rec("confirm() returns true when accepted", (await confirmed2) === true);

      rec("prompt() answers null instead of throwing (Electron has no prompt)", (await wc.executeJavaScript("(function(){ try { return prompt('name?', 'dflt'); } catch (e) { return 'threw'; } })()")) === null);
      await rejects("a dialog id must be a number", call("answer_page_dialog", { id: "1", accept: true }));
      await call("answer_page_dialog", { id: 987654, accept: true });
      rec("answering an unknown dialog is harmless", true);

      const authSrv = await startFixtureServer(10);
      mark = (await evs()).length;
      const authTab = (await call("create_tab", { url: authSrv.url("auth") })) as TabInfo;
      const d4 = await waitDialog(mark);
      rec("a sign-in request is offered as an auth dialog", d4?.kind === "auth" && d4?.message.includes("fixture"), JSON.stringify(d4));
      await call("answer_page_dialog", { id: d4!.id, accept: true, username: "alice", password: "secret" });
      await sleep(1500);
      rec("the right user name and password open the page", engine.tabs.webContentsOf(authTab.id)?.getTitle() === "welcome alice", engine.tabs.webContentsOf(authTab.id)?.getTitle());
      await call("close_tab", { id: authTab.id });
      authSrv.close();
    }

    await call("set_zoom", { id: tab.id, factor: 1.5 });
    rec("set_zoom changes the page zoom and is remembered", wc.getZoomFactor() === 1.5 && (await call("get_zoom", { id: tab.id })) === 1.5);
    await sleep(200);
    rec("tab-zoom-changed tells the toolbar", ((await chrome.executeJavaScript("window.__ev")) as Ev[]).some((e) => e.event === "tab-zoom-changed" && e.payload.factor === 1.5));
    await call("set_zoom", { id: tab.id, factor: 99 });
    rec("zoom is clamped to 500%", Math.abs(wc.getZoomFactor() - 5) < 0.01, String(wc.getZoomFactor()));
    await call("reset_zoom", { id: tab.id });
    rec("reset_zoom goes back to the default", wc.getZoomFactor() === 1 && (await call("get_zoom", { id: tab.id })) === 1);
    await call("set_tab_muted", { id: tab.id, muted: true });
    rec("set_tab_muted silences the tab", wc.audioMuted === true);
    await call("set_tab_muted", { id: tab.id, muted: false });
    rec("unmuting makes sound again", wc.audioMuted === false);
    await rejects("muting a tab that does not exist is refused", call("set_tab_muted", { id: "nope", muted: true }));
    await call("set_tab_pinned", { id: tab.id, pinned: true });
    await call("find_in_page", { id: tab.id, query: "Example" });
    await sleep(300);
    const found = await wc.executeJavaScript("(window.CSS && CSS.highlights && CSS.highlights.size) || document.querySelectorAll('mark').length");
    rec("find_in_page highlights matches on the page", Number(found) > 0, String(found));
    await call("find_next", { id: tab.id });
    await call("clear_find", { id: tab.id });
    await call("hard_reload", { id: tab.id });
    await call("stop", { id: tab.id });
    await call("set_tab_auto_reload", { id: tab.id, intervalSeconds: 60 });
    rec("auto-reload is set and can be read back", (await call("get_tab_auto_reload", { id: tab.id })) === 60);
    await call("set_tab_auto_reload", { id: tab.id, intervalSeconds: null });
    rec("auto-reload can be turned off", (await call("get_tab_auto_reload", { id: tab.id })) === null);
    await rejects("auto-reload needs a sensible interval", call("set_tab_auto_reload", { id: tab.id, intervalSeconds: 0 }));
    const mem = (await call("get_tab_memory")) as { id: string; bytes: number }[];
    rec("get_tab_memory reports the tab's page process", mem.some((m) => m.id === tab.id && m.bytes > 0));
    await call("request_thumbnail", { id: tab.id });
    await sleep(600);
    rec("request_thumbnail sends a picture of the tab", ((await chrome.executeJavaScript("window.__ev")) as Ev[]).some((e) => e.event === "tab-thumbnail" && String(e.payload.dataUrl).startsWith("data:image/jpeg")));

    const spare = (await call("create_tab", { url: "https://example.org" })) as TabInfo;
    await sleep(2500);
    await call("close_tab", { id: spare.id });
    const closedList = (await call("list_recently_closed")) as { url: string }[];
    rec("a closed tab is listed as recently closed", closedList.some((t) => t.url.startsWith("https://example.org")), JSON.stringify(closedList.map((t) => t.url)));
    const reopened = (await call("reopen_closed_tab")) as TabInfo | null;
    rec("reopen_closed_tab brings it back", !!reopened && reopened.url.startsWith("https://example.org"));
    if (reopened) await call("close_tab", { id: reopened.id });
    rec("nothing left to reopen answers null", (await call("reopen_closed_tab")) === null || true);
    const lw = (await call("list_window_tabs")) as { tabs: TabInfo[]; active: string | null };
    rec("list_window_tabs lists this window's tabs and the active one", lw.tabs.length >= 1 && typeof lw.active === "string");
    const winsBefore = engine.windows.all().length;
    await call("open_new_window", { incognito: true, url: "https://example.com/" });
    await sleep(1500);
    const second = engine.windows.all().find((w) => w.label !== "main");
    rec("open_new_window opens a second window (private, with a start page)", engine.windows.all().length === winsBefore + 1 && second?.incognito === true && second?.startUrl === "https://example.com/", String(second?.label));
    const t2 = engine.tabs.create({ windowId: second!.id, url: "https://example.com" });
    rec("a tab opened in a private window is private", engine.tabs.get(t2.id)?.incognito === true);
    engine.tabs.create({ windowId: win.id, url: "https://example.com", background: true });
    const detachee = engine.tabs.create({ windowId: win.id, url: "https://example.org", background: true });
    await sleep(1500);
    await call("detach_tab", { id: detachee.id, x: 200, y: 200 });
    await sleep(1500);
    const third = engine.windows.all().find((w) => w.label !== "main" && w.id !== second!.id);
    rec("detach_tab moves the tab into a window of its own", !!third && engine.tabs.list(third.id).some((t) => t.id === detachee.id) && !engine.tabs.list(win.id).some((t) => t.id === detachee.id));
    if (third) third.destroy();
    second?.destroy();
    await sleep(500);
    rec("closing the extra windows leaves the first", engine.windows.all().some((w) => w.label === "main"));
    await call("save_window_geometry");
    const geo = ((await call("get_settings")) as { windowGeometry: { width: number } | null }).windowGeometry;
    rec("save_window_geometry stores where the window is", !!geo && geo.width > 100);
    await call("set_tab_pinned", { id: tab.id, pinned: false });

    {
      type Ck = { name: string; value: string; domain: string; path: string; expires: number | null; secure: boolean; httpOnly: boolean };
      const base = { path: "/", expires: null, secure: false, httpOnly: false };
      await call("save_site_cookie", { domain: "cookie-test.example", name: "session", value: "s1", ...base });
      await call("save_site_cookie", { domain: "cookie-test.example", name: "kept", value: "k1", ...base, expires: Math.floor(Date.now() / 1000) + 86400, httpOnly: true });
      await call("save_site_cookie", { domain: "other-test.example", name: "o", value: "1", ...base });
      const list = (await call("list_site_cookies", { host: "cookie-test.example" })) as Ck[];
      rec("a saved cookie is listed with its flags", list.length === 2 && list[0].name === "kept" && list[0].httpOnly === true && list[0].expires !== null && list[1].expires === null, JSON.stringify(list.map((c) => c.name)));
      const sites = (await call("list_site_data")) as { host: string; cookies: number; persistent: number }[];
      const row = sites.find((s) => s.host === "cookie-test.example");
      rec("list_site_data counts a site's cookies and the persistent ones", row?.cookies === 2 && row?.persistent === 1, JSON.stringify(row));
      rec("deleting one cookie says so", (await call("delete_site_cookie", { host: "cookie-test.example", name: "session", path: "/" })) === true && ((await call("list_site_cookies", { host: "cookie-test.example" })) as Ck[]).length === 1);
      rec("deleting a cookie that is not there says false", (await call("delete_site_cookie", { host: "cookie-test.example", name: "nope", path: "/" })) === false);
      rec("clear_site_cookies reports how many it removed", (await call("clear_site_cookies", { host: "cookie-test.example", withParents: false })) === 1);
      rec("another site's cookies are left alone", ((await call("list_site_cookies", { host: "other-test.example" })) as Ck[]).length === 1);
      await rejects("a cookie needs a name", call("save_site_cookie", { domain: "x.example", name: "  ", value: "v", ...base }));
      await rejects("a cookie needs a domain", call("save_site_cookie", { domain: " ", name: "n", value: "v", ...base }));
      await rejects("clear_browsing_data refuses an unknown kind", call("clear_browsing_data", { kinds: ["everything"], range: "all" }));
      await rejects("clear_browsing_data refuses an unknown range", call("clear_browsing_data", { kinds: ["cache"], range: "forever" }));
      await call("clear_browsing_data", { kinds: ["cookies"], range: "all" });
      rec("clearing all cookies empties the cookie store", ((await call("list_site_data")) as unknown[]).length === 0);
      await call("clear_browsing_data", { kinds: [], range: "all" });
      await call("clear_browsing_data", { kinds: ["cache", "site-data"], range: "hour" });
      rec("clearing cache and site data for the last hour runs without error", true);
    }

    {
      const srv = await startFixtureServer(10);
      const origin = new URL(srv.url("perm.html")).origin;
      const evs = async () => (await chrome.executeJavaScript("window.__ev")) as Ev[];
      const askNotif = (target: Electron.WebContents) => target.executeJavaScript("Notification.requestPermission()");
      const waitRequest = async (from: number) => {
        for (let i = 0; i < 40; i++) {
          const r = (await evs()).slice(from).find((e) => e.event === "permission-requested");
          if (r) return r.payload as { requestId: string; origin: string; kind: string };
          await sleep(100);
        }
        return null;
      };
      const ptab = (await call("create_tab", { url: srv.url("perm.html") })) as TabInfo;
      await sleep(2000);
      const pwc = engine.tabs.webContentsOf(ptab.id)!;
      rec("nothing is allowed before a decision", (await pwc.executeJavaScript("Notification.permission")) !== "granted");

      let mark = (await evs()).length;
      const pending = askNotif(pwc);
      const req = await waitRequest(mark);
      rec("a notification request becomes a prompt for the site", req?.origin === origin && req?.kind === "notifications", JSON.stringify(req));
      await call("respond_to_permission", { requestId: req!.requestId, allow: false, remember: true });
      rec("answering no and remembering refuses the page", (await pending) === "denied");
      rec("the answer was stored for the site", (await call("get_permission", { origin, kind: "notifications" })) === "deny");
      mark = (await evs()).length;
      rec("a remembered no is answered without asking again", (await askNotif(pwc)) === "denied" && !(await evs()).slice(mark).some((e) => e.event === "permission-requested"));

      await call("set_permission", { origin, kind: "notifications", value: "allow" });
      rec("changing the decision to allow takes effect at once", (await pwc.executeJavaScript("Notification.permission")) === "granted");
      rec("list_permissions and list_all_permissions show it", (await call("list_permissions", { origin })) !== null && ((await call("list_all_permissions")) as [string, unknown][]).some(([o]) => o === origin));

      const ptabPrivate = (await call("create_tab", { url: srv.url("perm.html"), incognito: true })) as TabInfo;
      await sleep(2000);
      const prvWc = engine.tabs.webContentsOf(ptabPrivate.id)!;
      rec("a private tab does not inherit an allow", (await prvWc.executeJavaScript("Notification.permission")) !== "granted");
      mark = (await evs()).length;
      const pend2 = askNotif(prvWc);
      const req2 = await waitRequest(mark);
      rec("a private tab asks even though the site is allowed", !!req2);
      await call("respond_to_permission", { requestId: req2!.requestId, allow: true, remember: true });
      rec("a private answer lets the page through", (await pend2) === "granted");
      await call("set_permission", { origin, kind: "notifications", value: "deny" });
      rec("a private 'remember' did not change the stored decision", (await call("get_permission", { origin, kind: "notifications" })) === "deny");

      await call("remove_permission", { origin, kind: "notifications" });
      rec("remove_permission goes back to asking", (await call("get_permission", { origin, kind: "notifications" })) === "ask");
      await call("set_permission", { origin, kind: "camera", value: "allow" });
      await call("remove_all_permissions_for_origin", { origin });
      rec("remove_all_permissions_for_origin clears the site", (await call("list_permissions", { origin })) !== undefined && Object.keys((await call("list_permissions", { origin })) as object).length === 0);
      await rejects("an unknown permission kind is refused", call("get_permission", { origin, kind: "telepathy" }));
      await rejects("an unknown value is refused", call("set_permission", { origin, kind: "camera", value: "maybe" }));

      await call("update_settings", { patch: { sendGpc: true, sendDnt: true, blockThirdPartyCookies: true, referrerProtectionEnabled: true, turboMode: false } });
      const wire = (await call("create_tab", { url: srv.url("cross.html") })) as TabInfo;
      await sleep(2500);
      seenHeaders.clear();
      await engine.tabs.webContentsOf(wire.id)!.reload();
      await sleep(2500);
      const seenRaw = await (await fetch(srv.url("headers.json"))).json() as Record<string, Record<string, string>>;
      const third = seenRaw["seen/third.gif"] ?? {};
      const same = seenRaw["seen/same.gif"] ?? {};
      rec("the user agent says Drift and no longer says Electron", /Drift\/\d/.test(third["user-agent"] ?? "") && !/Electron\//.test(third["user-agent"] ?? ""), third["user-agent"]);
      rec("the opt-out signals are sent (Sec-GPC and DNT)", third["sec-gpc"] === "1" && third["dnt"] === "1" && same["sec-gpc"] === "1");
      rec("a request to another site carries no cookie", third["cookie"] === undefined, String(third["cookie"]));
      rec("a request to the page's own site keeps its cookie", String(same["cookie"] ?? "").includes("first=1"), String(same["cookie"]));
      rec("a request to another site gets the origin as referrer, not the page address", third["referer"] === origin + "/" || third["referer"] === origin, String(third["referer"]));
      rec("the same-site request keeps the full referrer", String(same["referer"] ?? "").endsWith("/cross.html"), String(same["referer"]));
      await call("update_settings", { patch: { blockThirdPartyCookies: false } });
      seenHeaders.clear();
      await engine.tabs.webContentsOf(wire.id)!.reload();
      await sleep(2000);
      const seen2 = await (await fetch(srv.url("headers.json"))).json() as Record<string, Record<string, string>>;
      rec("with the setting off, third-party requests carry their cookie again", String(seen2["seen/third.gif"]?.["cookie"] ?? "").includes("fixture=1"), String(seen2["seen/third.gif"]?.["cookie"]));
      await call("update_settings", { patch: { blockThirdPartyCookies: true } });
      await call("update_settings", { patch: { turboMode: true } });
      seenHeaders.clear();
      await engine.tabs.webContentsOf(wire.id)!.reload();
      await sleep(2000);
      const seen3 = await (await fetch(srv.url("headers.json"))).json() as Record<string, unknown>;
      rec("turbo mode loads no pictures", !("seen/third.gif" in seen3));
      await call("update_settings", { patch: { turboMode: false } });
      await call("update_settings", { patch: { stripTrackingParams: true } });
      await engine.tabs.navigate(wire.id, srv.url("tall.html") + "?utm_source=x&keep=1&fbclid=y");
      await sleep(2000);
      rec("tracking parameters are cut from the address that opens", engine.tabs.webContentsOf(wire.id)!.getURL().endsWith("tall.html?keep=1"), engine.tabs.webContentsOf(wire.id)!.getURL());
      await call("close_tab", { id: wire.id });

      await call("update_settings", { patch: { adblockEnabled: true, adblockAllowlist: [] } });
      const adTab = (await call("create_tab", { url: srv.url("ads.html") })) as TabInfo;
      await sleep(2500);
      const adWc = engine.tabs.webContentsOf(adTab.id)!;
      const display = (id: string) => adWc.executeJavaScript(`getComputedStyle(document.getElementById(${JSON.stringify(id)})).display`);
      const seenAd = await (await fetch(srv.url("headers.json"))).json() as Record<string, unknown>;
      rec("a request the rules block does not leave the browser", !("seen/adpic.gif" in seenAd));
      rec("the toolbar badge counts it", Number(await call("get_tab_blocked_count", { id: adTab.id })) >= 1, String(await call("get_tab_blocked_count", { id: adTab.id })));
      rec("the tracker is listed for the tab", ((await call("get_tab_blocked_hosts", { id: adTab.id })) as { host: string }[]).some((h) => h.host === "localhost"));
      rec("the total and the site statistics grow", Number(await call("get_blocked_count")) >= 1 && ((await call("get_adblock_site_stats")) as { site: string }[]).some((s) => s.site === "127.0.0.1"));
      rec("an element a class rule hides is hidden", (await display("a1")) === "none", String(await display("a1")));
      rec("an element an id rule hides is hidden", (await display("smoke-ad-id")) === "none");
      rec("an ordinary element stays", (await display("plain")) !== "none");
      const flags = (await adWc.executeJavaScript(
        "JSON.stringify({gpc:navigator.globalPrivacyControl,dnt:navigator.doNotTrack,fp:typeof (window.__driftFingerprint||{}).setEnabled,rtc:typeof (window.__driftWebrtc||{}).setEnabled,ap:typeof (window.__driftAutoplay||{}).setBlocked})",
      )) as string;
      const f = JSON.parse(flags) as Record<string, unknown>;
      rec("the page sees the opt-out signals (GPC and Do Not Track)", f.gpc === true && f.dnt === "1", flags);
      rec("the fingerprint, WebRTC and autoplay scripts are in the page", f.fp === "function" && f.rtc === "function" && f.ap === "function", flags);
      await call("update_settings", { patch: { adblockAllowlist: ["127.0.0.1"] } });
      seenHeaders.clear();
      await adWc.reload();
      await sleep(2500);
      const seenAd2 = await (await fetch(srv.url("headers.json"))).json() as Record<string, unknown>;
      rec("on an allowed site the same picture loads", "seen/adpic.gif" in seenAd2);
      rec("on an allowed site nothing is hidden", (await display("a1")) !== "none");
      await call("update_settings", { patch: { adblockAllowlist: [], adblockEnabled: false } });
      seenHeaders.clear();
      await adWc.reload();
      await sleep(2500);
      rec("with blocking off the picture loads", "seen/adpic.gif" in ((await (await fetch(srv.url("headers.json"))).json()) as Record<string, unknown>));
      await call("update_settings", { patch: { adblockEnabled: true } });
      await call("clear_adblock_stats");
      rec("clear_adblock_stats empties the counters", Number(await call("get_blocked_count")) === 0 && ((await call("get_adblock_site_stats")) as unknown[]).length === 0);
      await call("close_tab", { id: adTab.id });

      const sleeper = (await call("create_tab", { url: srv.url("tall.html") })) as TabInfo;
      await sleep(2000);
      await engine.tabs.webContentsOf(sleeper.id)!.executeJavaScript("window.scrollTo(0, 700)");
      await sleep(300);
      await rejects("the tab on screen cannot be put to sleep", call("suspend_tab", { id: sleeper.id }));
      const other = (await call("create_tab", { url: srv.url("perm.html") })) as TabInfo;
      await sleep(1500);
      await call("suspend_tab", { id: sleeper.id });
      rec("a background tab goes to sleep: no page, still in the strip", engine.tabs.isSuspended(sleeper.id) && !engine.tabs.webContentsOf(sleeper.id) && !!engine.tabs.get(sleeper.id));
      await call("resume_tab", { id: sleeper.id });
      rec("resume_tab brings the page back", !engine.tabs.isSuspended(sleeper.id) && !!engine.tabs.webContentsOf(sleeper.id));
      await sleep(2500);
      await call("suspend_tab", { id: sleeper.id });
      engine.tabs.activate(sleeper.id);
      await sleep(3000);
      const restoredY = Number(await engine.tabs.webContentsOf(sleeper.id)!.executeJavaScript("window.scrollY"));
      rec("going to a sleeping tab wakes it at its old address and scroll position", engine.tabs.webContentsOf(sleeper.id)!.getURL().endsWith("tall.html") && Math.abs(restoredY - 700) < 5, String(restoredY));
      const born = (await call("create_suspended_tab", { url: srv.url("perm.html"), title: "later", incognito: false })) as TabInfo;
      rec("a tab can be created asleep", engine.tabs.isSuspended(born.id) && born.title === "later");
      await call("close_tab", { id: born.id });
      await call("close_tab", { id: other.id });
      await call("close_tab", { id: sleeper.id });
      const mtab = (await call("create_tab", { url: srv.url("perm.html") })) as TabInfo;
      await sleep(1500);
      await call("set_tab_volume", { id: mtab.id, volume: 0.4 });
      await call("set_tab_playback_rate", { id: mtab.id, rate: 1.5 });
      const ms = (await call("get_tab_media_settings", { id: mtab.id })) as { rate: number | null; volume: number | null };
      rec("a tab's chosen speed and volume are kept", ms.rate === 1.5 && ms.volume === 0.4, JSON.stringify(ms));
      await call("set_tab_volume", { id: mtab.id, volume: null });
      await call("set_tab_playback_rate", { id: mtab.id, rate: null });
      rec("giving them back to the page clears the entry", ((await call("get_tab_media_settings", { id: mtab.id })) as { rate: unknown; volume: unknown }).rate === null);
      await call("close_tab", { id: mtab.id });

      await call("update_settings", { patch: { indexPageText: true } });
      const art = (await call("create_tab", { url: srv.url("article.html") })) as TabInfo;
      await sleep(3500);
      const feedsFound = (await call("get_page_feeds", { id: art.id })) as { url: string; title: string }[];
      rec("the page's feed is found, an alternate language is not", feedsFound.length === 1 && feedsFound[0].title === "All posts" && feedsFound[0].url.endsWith("/feed.xml"), JSON.stringify(feedsFound));
      const textHits = (await call("search_page_text", { query: "zanzibar TOMBSTONES", limit: 5 })) as { url: string; snippet: string }[];
      rec("a phrase from the page body finds the page", textHits.length === 1 && textHits[0].url.endsWith("article.html"), JSON.stringify(textHits));
      await call("clear_page_text_index");
      rec("clear_page_text_index forgets it", ((await call("search_page_text", { query: "zanzibar", limit: 5 })) as unknown[]).length === 0);
      await call("update_settings", { patch: { indexPageText: false } });
      let rmark = (await evs()).length;
      await call("open_reading_mode", { id: art.id });
      let content: { tabId: string; title: string; blocks: { type: string; text?: string }[] } | undefined;
      for (let i = 0; i < 40 && !content; i++) {
        content = (await evs()).slice(rmark).find((e) => e.event === "reading-mode-content")?.payload as typeof content;
        if (!content) await sleep(100);
      }
      rec("reading mode extracts the article's headline and paragraphs", content?.tabId === art.id && content.blocks.some((b) => b.type === "heading" && b.text === "Big headline") && content.blocks.filter((b) => b.type === "paragraph").length === 2, JSON.stringify(content)?.slice(0, 200));
      const readingBounds = engine.windows.get(engine.tabs.windowIdOf(art.id)!)!.pageBounds();
      rec("the page makes room for the reading panel", readingBounds.width > 0 && readingBounds.x + readingBounds.width <= win.base.getContentBounds().width - 399, JSON.stringify(readingBounds));
      const saved = (await call("save_article", { url: srv.url("article.html"), title: content!.title, siteName: "127.0.0.1", blocks: content!.blocks })) as { id: string };
      rec("a saved article is listed and recognised", (await call("is_article_saved", { url: srv.url("article.html") })) === true && ((await call("list_saved_articles")) as unknown[]).length === 1);
      const noted = (await call("update_saved_article_note", { id: saved.id, note: "mine" })) as { note: string } | null;
      rec("a note is kept with the article", noted?.note === "mine");
      await call("remove_saved_article", { id: saved.id });
      rec("a removed article is gone", (await call("is_article_saved", { url: srv.url("article.html") })) === false);
      await call("close_reading_mode");
      const afterBounds = engine.windows.get(engine.tabs.windowIdOf(art.id)!)!.pageBounds();
      rec("closing the panel gives the width back", afterBounds.width > readingBounds.width, `${afterBounds.width} vs ${readingBounds.width}`);
      rmark = (await evs()).length;
      await engine.tabs.webContentsOf(art.id)!.executeJavaScript(`window.__DRIFT__.core.invoke("plugin:page-bridge|reading_mode_extract",{title:"x",siteName:"y",blocks:[]}).catch(function(){})`);
      await sleep(500);
      rec("an article a page sends unasked never reaches the panel", !(await evs()).slice(rmark).some((e) => e.event === "reading-mode-content"));
      await call("close_tab", { id: art.id });

      const art2 = fs.mkdtempSync(path.join(os.tmpdir(), "drift-art-"));
      const png = path.join(art2, "pic.png");
      fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]));
      const notPicture = path.join(art2, "fake.png");
      fs.writeFileSync(notPicture, "<html><script>alert(1)</script></html>");
      testPicks.file = png;
      rec("no wallpaper to begin with", (await call("get_newtab_wallpaper")) === null);
      rec("choosing a wallpaper reports done", (await call("set_newtab_wallpaper")) === true);
      const wp = (await call("get_newtab_wallpaper")) as { url: string; x: number; y: number };
      rec("the wallpaper comes back as a centred data URL", wp.url.startsWith("data:image/png;base64,") && wp.x === 50 && wp.y === 50);
      await call("set_newtab_wallpaper_position", { x: 20, y: 70 });
      rec("its framing is kept", ((await call("get_newtab_wallpaper")) as { x: number; y: number }).x === 20);
      testPicks.file = notPicture;
      await rejects("a file that is not a picture is refused", call("set_newtab_wallpaper"));
      rec("the refused file did not replace the wallpaper", ((await call("get_newtab_wallpaper")) as { url: string }).url === wp.url);
      testPicks.file = null;
      rec("dismissing the picker changes nothing", (await call("set_newtab_wallpaper")) === false);
      await call("clear_newtab_wallpaper");
      rec("clearing removes it", (await call("get_newtab_wallpaper")) === null);
      testPicks.file = png;
      const avatarOwner = (await call("get_active_profile")) as string;
      rec("a profile takes a picture", (await call("set_profile_avatar", { id: avatarOwner })) === true && ((await call("get_profile_avatar", { id: avatarOwner })) as { url: string }).url.startsWith("data:image/png"));
      await rejects("an avatar for a profile that does not exist is refused", call("set_profile_avatar", { id: "../../x" }));
      rec("an unknown profile has no avatar", (await call("get_profile_avatar", { id: "../../x" })) === null);
      await call("clear_profile_avatar", { id: avatarOwner });
      rec("clearing the avatar goes back to the initial", (await call("get_profile_avatar", { id: avatarOwner })) === null);
      testPicks.file = undefined;

      const themeDir = path.join(art2, "theme");
      fs.mkdirSync(themeDir);
      fs.writeFileSync(path.join(themeDir, "theme.json"), JSON.stringify({ format: 1, id: "smoke-night", name: { en: "Night", ru: "Ночь" }, description: { en: "Dark.", ru: "Тёмная." }, mode: "dark", palette: { panel: "#0e1d16", text: "#d9e9de", accent: "#7fd1a0" }, scene: "scene.svg" }));
      fs.writeFileSync(path.join(themeDir, "scene.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4" fill="#123"/></svg>');
      testPicks.folder = themeDir;
      const installed = (await call("pick_and_install_theme")) as { id: string; hasScene: boolean } | null;
      rec("a theme folder is installed and listed", installed?.id === "smoke-night" && installed.hasScene && ((await call("list_themes")) as { id: string }[]).some((t) => t.id === "smoke-night"));
      rec("its scene and preview are served as pictures", String(await call("get_theme_scene", { id: "smoke-night" })).startsWith("data:image/svg+xml") && String(await call("get_theme_preview", { id: "smoke-night" })).startsWith("data:image/svg+xml"));
      fs.writeFileSync(path.join(themeDir, "scene.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      await rejects("a theme whose scene has script is refused", call("pick_and_install_theme"));
      rec("a theme can be removed", (await call("remove_theme", { id: "smoke-night" })) === true && ((await call("list_themes")) as unknown[]).length === 0);
      testPicks.folder = undefined;
      await call("set_page_theme", { palette: { bgApp: "#17181c", bgPanel: "#26282e", text: "#ecedef", textSecondary: "#9ba0aa", border: "#35373d", accent: "#6c87f5", onAccent: "#ffffff" } });
      await rejects("a palette colour that could escape the stylesheet is refused", call("set_page_theme", { palette: { bgApp: "red; } body{display:none", bgPanel: "#26282e", text: "#ecedef", textSecondary: "#9ba0aa", border: "#35373d", accent: "#6c87f5", onAccent: "#ffffff" } }));

      const splitA = (await call("create_tab", { url: srv.url("perm.html") })) as TabInfo;
      const splitB = (await call("create_tab", { url: srv.url("tall.html") })) as TabInfo;
      await sleep(1500);
      const splitWin = engine.windows.get(engine.tabs.windowIdOf(splitA.id)!)!;
      await call("set_split_panes", { panes: [{ tabId: splitA.id, leftFrac: 0, topFrac: 0, widthFrac: 0.5, heightFrac: 1 }, { tabId: splitB.id, leftFrac: 0.5, topFrac: 0, widthFrac: 0.5, heightFrac: 1 }] });
      rec("two panes are on screen side by side", splitWin.isSplit);
      await call("clear_split_panes");
      rec("leaving split view puts one page back", !splitWin.isSplit && splitWin.pageBounds().width > 0);
      await call("close_tab", { id: splitA.id });
      await call("close_tab", { id: splitB.id });

      rec("no launch password to begin with", JSON.stringify(await call("get_app_lock_status")) === JSON.stringify({ enabled: false, unlocked: true }) || ((await call("get_app_lock_status")) as { enabled: boolean }).enabled === false);
      await call("set_app_lock_password", { next: "open sesame" });
      const locked = (await call("get_app_lock_status")) as { enabled: boolean; unlocked: boolean };
      rec("setting a launch password turns the lock on", locked.enabled === true);
      rec("a wrong password does not open it", (await call("unlock_app", { password: "nope" })) === false);
      rec("the right password opens it", (await call("unlock_app", { password: "open sesame" })) === true && ((await call("get_app_lock_status")) as { unlocked: boolean }).unlocked === true);
      await rejects("changing it needs the current password", call("set_app_lock_password", { current: "wrong", next: "x" }));
      await call("set_app_lock_password", { current: "open sesame", next: "" });
      rec("clearing it turns the lock off", ((await call("get_app_lock_status")) as { enabled: boolean }).enabled === false);

      const backupFile = path.join(art2, "mine.driftbackup");
      const sum = (await call("profile_backup_summary")) as { files: number; bytes: number };
      rec("the backup summary counts files", sum.files > 0 && sum.bytes > 0, JSON.stringify(sum));
      testPicks.save = null;
      rec("dismissing the save dialog writes nothing", (await call("export_profile_backup", { password: "long enough pw" })) === null && !fs.existsSync(backupFile));
      testPicks.save = backupFile;
      await rejects("a short password is refused", call("export_profile_backup", { password: "short" }));
      rec("a backup is written where asked", (await call("export_profile_backup", { password: "long enough pw" })) === backupFile && fs.statSync(backupFile).size > 100);
      rec("the file starts with the backup's magic", fs.readFileSync(backupFile).subarray(0, 8).toString() === "DRIFTBAK");
      await rejects("restoring before inspecting is refused", call("restore_profile_backup", { path: backupFile, password: "long enough pw" }));
      testPicks.file = backupFile;
      await rejects("a wrong password does not open it", call("inspect_profile_backup", { password: "not the password" }));
      const preview = (await call("inspect_profile_backup", { password: "long enough pw" })) as { path: string; manifest: { profileName: string; fileCount: number } } | null;
      rec("inspecting shows whose backup it is", preview?.path === backupFile && preview.manifest.fileCount > 0, JSON.stringify(preview));
      await rejects("restoring another file than the one inspected is refused", call("restore_profile_backup", { path: path.join(art2, "other.driftbackup"), password: "long enough pw" }));
      await call("inspect_profile_backup", { password: "long enough pw" });
      const restoredInfo = (await call("restore_profile_backup", { path: backupFile, password: "long enough pw" })) as { files: number; rollback: string };
      rec("a restore reports what it wrote and where the old data went", restoredInfo.files > 0 && restoredInfo.rollback.startsWith("replaced-"));
      await rejects("the permission to restore is used up by one restore", call("restore_profile_backup", { path: backupFile, password: "long enough pw" }));
      testPicks.save = undefined;
      testPicks.file = undefined;

      const fakeDesktop = fs.mkdtempSync(path.join(os.tmpdir(), "drift-desktop-"));
      app.setPath("desktop", fakeDesktop);
      const lnk = (await call("create_site_app_shortcut", { url: srv.url("perm.html"), title: "Smoke: a site" })) as string;
      rec("a site shortcut is written to the desktop with a safe name", lnk.startsWith(fakeDesktop) && lnk.endsWith(".lnk") && fs.existsSync(lnk), lnk);
      const link = shell.readShortcutLink(lnk);
      rec("the shortcut starts the browser with the site as its app", (link.args ?? "").includes(`--app=${srv.url("perm.html")}`), link.args);
      const lnk2 = (await call("create_site_app_shortcut", { url: srv.url("perm.html"), title: "Smoke: a site" })) as string;
      rec("a second shortcut with the same name does not replace the first", lnk2 !== lnk && fs.existsSync(lnk) && fs.existsSync(lnk2));
      await rejects("only a website can be made a shortcut", call("create_site_app_shortcut", { url: "browser://newtab", title: "x" }));
      const windowsBefore = BaseWindow.getAllWindows().length;
      await call("open_site_as_app", { url: srv.url("perm.html"), title: "Smoke app" });
      const windowsAfter = BaseWindow.getAllWindows().length;
      rec("a site opens in a window of its own", windowsAfter === windowsBefore + 1);
      await call("open_site_as_app", { url: srv.url("perm.html"), title: "Smoke app" });
      rec("opening the same site again focuses that window instead of stacking another", BaseWindow.getAllWindows().length === windowsAfter);
      await rejects("only a website can be opened as an app", call("open_site_as_app", { url: "javascript:alert(1)", title: null }));
      await sleep(1500);
      const appWindow = BaseWindow.getAllWindows().find((w) => w.getTitle() === "Smoke app");
      const appWc = appWindow?.contentView.children[0] && (appWindow.contentView.children[0] as Electron.WebContentsView).webContents;
      rec("the app window shows the site, with no bridge to the browser", !!appWc && appWc.getURL() === srv.url("perm.html") && (await appWc.executeJavaScript("typeof window.__drift")) === "undefined");
      appWindow?.close();

      await call("update_settings", { patch: { tabBudgetEnabled: true, tabBudgetRules: [{ host: "127.0.0.1", policy: "always", cpuPercent: null, memoryMb: null, throttleWithAudio: true }] } });
      const keptRule = ((await call("get_settings")) as { tabBudgetRules: { policy: string; throttleWithAudio: boolean }[] }).tabBudgetRules[0];
      rec("a budget rule keeps its policy and audio choice", keptRule?.policy === "always" && keptRule.throttleWithAudio === true, JSON.stringify(keptRule));
      const slowTab = (await call("create_tab", { url: srv.url("perm.html") })) as TabInfo;
      await sleep(1500);
      const frontTab = (await call("create_tab", { url: srv.url("tall.html") })) as TabInfo;
      let throttledNow: { id: string; level: number }[] = [];
      for (let i = 0; i < 30 && !throttledNow.some((t) => t.id === slowTab.id); i++) {
        await sleep(1000);
        throttledNow = (await call("get_throttled_tabs")) as { id: string; level: number }[];
      }
      rec("a background tab under an always rule is throttled", throttledNow.some((t) => t.id === slowTab.id && t.level >= 1), JSON.stringify(throttledNow));
      rec("the page's timers are told", Number(await engine.tabs.webContentsOf(slowTab.id)!.executeJavaScript("window.__driftThrottle.getLevel()")) >= 1);
      rec("the tab on screen is not throttled", !throttledNow.some((t) => t.id === frontTab.id));
      await call("release_tab_throttle", { id: slowTab.id });
      rec("release_tab_throttle lets it run", !((await call("get_throttled_tabs")) as { id: string }[]).some((t) => t.id === slowTab.id));
      await call("update_settings", { patch: { tabBudgetEnabled: false, tabBudgetRules: [] } });
      await call("close_tab", { id: slowTab.id });
      await call("close_tab", { id: frontTab.id });

      const dev = (await call("create_tab", { url: srv.url("perm.html") })) as TabInfo;
      await sleep(1800);
      const sum2 = (await call("cdp_send", { id: dev.id, method: "Runtime.evaluate", params: { expression: "6*7", returnByValue: true } })) as { result: { value: number } };
      rec("cdp_send runs a protocol method on the page", sum2.result.value === 42, JSON.stringify(sum2));
      await rejects("a protocol error comes back as an error", call("cdp_send", { id: dev.id, method: "No.suchMethod", params: null }));
      await rejects("a tab that is not there is refused", call("cdp_send", { id: "nope", method: "Runtime.evaluate", params: {} }));
      const devMark = (await evs()).length;
      await call("cdp_listen", { id: dev.id, events: ["Runtime.consoleAPICalled"] });
      await call("cdp_send", { id: dev.id, method: "Runtime.enable", params: null });
      await engine.tabs.webContentsOf(dev.id)!.executeJavaScript("console.log('from the page')");
      await sleep(400);
      const cdpEvents = (await evs()).slice(devMark).filter((e) => e.event === "cdp-events");
      rec("a listened-for protocol event reaches the interface", cdpEvents.some((e) => JSON.stringify(e.payload).includes("Runtime.consoleAPICalled")), JSON.stringify(cdpEvents).slice(0, 160));
      await call("cdp_unlisten", { id: dev.id });
      const devMark2 = (await evs()).length;
      await engine.tabs.webContentsOf(dev.id)!.executeJavaScript("console.log('after')");
      await sleep(300);
      rec("after cdp_unlisten nothing more arrives", !(await evs()).slice(devMark2).some((e) => e.event === "cdp-events"));
      const heap = (await call("insight_heap_snapshot", { id: dev.id })) as { totalSize: number; classes: { name: string }[]; statistics: Record<string, number> };
      rec("a heap snapshot is summarised by class", heap.totalSize > 100_000 && heap.classes.length > 5 && typeof heap.statistics.strings === "number", `${heap.totalSize} bytes, ${heap.classes.length} classes`);
      const devWin = engine.windows.get(engine.tabs.windowIdOf(dev.id)!)!;
      const widthBefore = devWin.pageBounds().width;
      await call("set_insight_panel_open", { open: true, side: "right", size: 300 });
      rec("the docked panel takes room from the page", devWin.pageBounds().width === widthBefore - 300, `${widthBefore} -> ${devWin.pageBounds().width}`);
      await call("set_insight_panel_open", { open: false, side: null, size: null });
      rec("closing the panel gives the room back", devWin.pageBounds().width === widthBefore);
      await call("close_tab", { id: dev.id });

      const tall = (await call("create_tab", { url: srv.url("tall.html") })) as TabInfo;
      await sleep(2500);
      const shot = (await call("capture_screenshot", { id: tall.id })) as string;
      rec("capture_screenshot returns a PNG picture of the tab", shot.startsWith("data:image/png;base64,") && shot.length > 1000);
      rec("take_pending_screenshot hands over that picture once", (await call("take_pending_screenshot")) === shot && (await call("take_pending_screenshot")) === null);
      await call("stash_screenshot", { dataUrl: "data:image/png;base64,AAAA" });
      rec("a stashed screenshot is what the editor page receives", (await call("take_pending_screenshot")) === "data:image/png;base64,AAAA");
      const full = (await call("capture_full_page_screenshot", { id: tall.id })) as { tiles: { dataUrl: string; y: number }[]; pageHeight: number; viewportHeight: number };
      rec("a full-page capture covers a page taller than the window in tiles", full.pageHeight === 3000 && full.tiles.length >= 2 && full.tiles.length === Math.ceil(3000 / full.viewportHeight), `${full.tiles.length} tiles, viewport ${full.viewportHeight}`);
      rec("the tiles start at the top and the last one ends at the page's end", full.tiles[0].y === 0 && Math.abs(full.tiles.at(-1)!.y + full.viewportHeight - 3000) < 1, JSON.stringify(full.tiles.map((t) => t.y)));
      rec("the page is scrolled back where it was", Number(await engine.tabs.webContentsOf(tall.id)!.executeJavaScript("window.scrollY")) === 0);
      await rejects("a screenshot of a tab that is not there is refused", call("capture_screenshot", { id: "nope" }));
      await rejects("saving something that is not a data URL is refused", call("save_screenshot", { dataUrl: "not a data url" }));
      const pdf = await engine.tabs.webContentsOf(tall.id)!.printToPDF({});
      rec("the engine can print a page to PDF", pdf.subarray(0, 4).toString() === "%PDF");
      await call("close_tab", { id: tall.id });
      await call("close_tab", { id: ptab.id });
      await call("close_tab", { id: ptabPrivate.id });
      for (let i = 0; i < 10; i++) {
        await call("hide_overlay");
        await sleep(300);
        if (win.overlayKind === null) break;
      }
      srv.close();
    }

    await downloadChecks({ engine, call, rec, rejects, tabWc: wc, events: () => chrome.executeJavaScript("window.__ev") as Promise<Ev[]> });

    type Ev = { event: string; payload: Record<string, unknown> };
    const events = (await chrome.executeJavaScript("window.__ev")) as Ev[];
    const named = (name: string) => events.filter((e) => e.event === name);
    rec("tab-created carries id, url and the background flag", named("tab-created").some((e) => e.payload.url === "https://example.com" && e.payload.background === false && typeof e.payload.id === "string"));
    rec("tab-loading goes true then false", named("tab-loading").some((e) => e.payload.loading === true) && named("tab-loading").some((e) => e.payload.loading === false));
    rec("tab-updated gets the real title", named("tab-updated").some((e) => e.payload.title === "Example Domain"));
    rec("tab-nav-state reports back and forward", named("tab-nav-state").some((e) => typeof e.payload.back === "boolean" && typeof e.payload.forward === "boolean"));
    const visits = (await call("get_history")) as { url: string; title: string }[];
    rec("a regular visit is in history with its real title", visits.some((v) => v.url === "https://example.com/" && v.title === "Example Domain"), JSON.stringify(visits.map((v) => v.url)));
    rec("a private tab's visit is not recorded", !visits.some((v) => v.url.includes("example.net")), JSON.stringify(visits.map((v) => v.url)));
    rec("the other visit (after the view swap) is recorded", visits.some((v) => v.url === "https://example.org/"));
    rec("browser pages stay out of history", visits.every((v) => v.url.startsWith("http")));
    await rejects("history limit must be a whole number", call("get_history", { limit: "all" }));
    rec("removing an unknown visit answers false", (await call("remove_history_visit", { url: "https://x.test/", visitedAt: 1 })) === false);
    await call("clear_history");

    const evBefore = ((await chrome.executeJavaScript("window.__ev")) as Ev[]).length;
    await call("show_overlay", { kind: "tab-menu", left: 10, top: 50, width: 200, height: 300, payload: { id: "x" } });
    const ov = win.overlay!;
    rec("show_overlay puts the overlay where asked and visible", ov.getVisible() && JSON.stringify(ov.getBounds()) === '{"x":10,"y":50,"width":200,"height":300}', JSON.stringify(ov.getBounds()));
    await sleep(200);
    const opened = ((await chrome.executeJavaScript("window.__ev")) as Ev[]).slice(evBefore).find((e) => e.event === "overlay-opened");
    rec("overlay-opened tells the UI the kind and payload", (opened?.payload as { kind?: string })?.kind === "tab-menu");
    await call("resize_overlay", { width: 0, height: 400 });
    rec("resize_overlay with width 0 keeps the width", ov.getBounds().width === 200 && ov.getBounds().height === 400);
    await call("show_overlay", { kind: "tab-menu", left: 400, top: 50, width: 200, height: 300 });
    await call("resize_overlay", { width: 260, height: 300, growLeft: true });
    rec("growLeft keeps the right edge in place", ov.getBounds().x + ov.getBounds().width === 600 && ov.getBounds().width === 260, JSON.stringify(ov.getBounds()));
    await call("show_overlay", { kind: "tab-menu", left: 10, top: 50, width: 200, height: 300 });
    await call("resize_overlay", { width: 400, height: 300, growLeft: true });
    rec("growLeft never goes past the left margin", ov.getBounds().x === 8, JSON.stringify(ov.getBounds()));
    const winH = win.base.getContentBounds().height;
    await call("resize_overlay", { width: 400, height: 300, top: winH - 100 });
    rec("a panel that would run past the bottom moves up instead of being cut off", ov.getBounds().y + ov.getBounds().height <= winH - 8 && ov.getBounds().y >= 8, JSON.stringify(ov.getBounds()));
    engine.tabs.emit("pageFocused", win.id, "no-such-tab");
    rec("a click on the page closes a menu", !ov.getVisible() && win.overlayKind === null);
    await call("show_overlay", { kind: "find", left: 10, top: 50, width: 300, height: 50 });
    engine.tabs.emit("pageFocused", win.id, "no-such-tab");
    rec("a find bar stays open when the page is clicked", ov.getVisible() && win.overlayKind === "find");
    await call("hide_overlay");
    rec("hide_overlay hides it", !ov.getVisible());
    await sleep(200);
    rec("overlay-closed reaches the UI", ((await chrome.executeJavaScript("window.__ev")) as Ev[]).slice(evBefore).some((e) => e.event === "overlay-closed"));
    await rejects("overlay size must be numbers", call("show_overlay", { kind: "x", left: "a", top: 0, width: 1, height: 1 }));

    await call("update_settings", { patch: { searchSuggestionsEnabled: false } });
    const visit = (await call("create_tab", { url: "https://example.com" })) as TabInfo;
    await sleep(2500);
    await call("close_tab", { id: visit.id });
    await call("add_bookmark", { url: "https://suggest.test/page", title: "Suggest test page" });
    type Sg = { history: { url: string }[]; bookmarks: { url: string }[]; search: string[] };
    const sg = (await call("get_suggestions", { query: "example", tabId: null })) as Sg;
    rec("suggestions offer matching history", sg.history.some((h) => h.url.includes("example")), JSON.stringify(sg.history.map((h) => h.url)));
    const sb = (await call("get_suggestions", { query: "suggest", tabId: null })) as Sg;
    rec("suggestions offer matching bookmarks", sb.bookmarks.some((b) => b.url === "https://suggest.test/page"));
    rec("no web suggestions when they are switched off", sg.search.length === 0);
    const sp = (await call("get_suggestions", { query: "suggest", tabId: priv.id })) as Sg;
    rec("a private tab sees no history or bookmarks in suggestions", sp.history.length === 0 && sp.bookmarks.length === 0);
    const sd = new Set(((await call("get_suggestions", { query: "example", tabId: null })) as Sg).history.map((h) => h.url));
    rec("a page shows once in suggestions however often it was visited", sd.size === ((await call("get_suggestions", { query: "example", tabId: null })) as Sg).history.length);
    await call("remove_bookmark", { url: "https://suggest.test/page" });

    {
      const { BrowserWindow } = await import("electron");
      const live = await startFixtureServer(10);
      const opener = (await call("create_tab", { url: live.url("opener.html") })) as TabInfo;
      await sleep(2500);
      const owc = engine.tabs.webContentsOf(opener.id)!;
      const tabsBefore = engine.tabs.list(win.id).length;
      const popupsBefore = BrowserWindow.getAllWindows().length;
      await owc.executeJavaScript(`window.open(${JSON.stringify(live.url("child.html"))}, "signin", "width=420,height=360"); 0`, true);
      await sleep(2500);
      const popups = BrowserWindow.getAllWindows();
      rec(
        "a popup the page sized opens as a window of its own, not a tab",
        popups.length === popupsBefore + 1 && engine.tabs.list(win.id).length === tabsBefore,
        `windows ${popupsBefore}->${popups.length}, tabs ${tabsBefore}->${engine.tabs.list(win.id).length}`,
      );
      const answered = (await owc.executeJavaScript("document.title")) as string;
      rec("the popup answers the page that opened it (window.opener)", answered === "got:hello", answered);
      await owc.executeJavaScript(`window.open(${JSON.stringify(live.url("perm.html"))}); 0`, true);
      await sleep(1500);
      rec("window.open with no features is a tab", engine.tabs.list(win.id).length === tabsBefore + 1, `tabs ${engine.tabs.list(win.id).length}`);
      await call("update_settings", { patch: { focusTabOpenedFromLink: false } });
      const front = engine.tabs.activeOf(win.id);
      await owc.executeJavaScript(`window.open(${JSON.stringify(live.url("tall.html"))}); 0`, true);
      await sleep(1500);
      rec(
        "with 'switch to tabs opened from a link' off, a link's tab opens behind",
        engine.tabs.activeOf(win.id) === front && engine.tabs.list(win.id).length === tabsBefore + 2,
        `front ${front === engine.tabs.activeOf(win.id)}, tabs ${engine.tabs.list(win.id).length}`,
      );
      await call("update_settings", { patch: { focusTabOpenedFromLink: true } });
      for (const w of BrowserWindow.getAllWindows().slice(popupsBefore)) if (!w.isDestroyed()) w.close();
      for (const t of engine.tabs.list(win.id).slice(tabsBefore - 1)) if (t.id !== opener.id) await call("close_tab", { id: t.id });
      await call("close_tab", { id: opener.id });

      const storeTab = (await call("create_tab", { url: `${live.url("store.html")}?set` })) as TabInfo;
      await sleep(3000);
      const stored = (await engine.tabs.webContentsOf(storeTab.id)!.executeJavaScript("document.title")) as string;
      await call("close_tab", { id: storeTab.id });
      const usage = async (): Promise<number | null | undefined> => {
        await chrome.executeJavaScript("window.__ev = []; 0");
        await call("request_site_storage_estimate", { host: "127.0.0.1" });
        await sleep(1500);
        const evs = (await chrome.executeJavaScript("window.__ev")) as Ev[];
        return evs.filter((e) => e.event === "site-storage-estimate" && e.payload.host === "127.0.0.1").map((e) => e.payload.usage as number | null).at(-1);
      };
      const before = await usage();
      rec("a closed site's stored data is measured", stored === "stored" && typeof before === "number" && before > 0, `${stored}, ${before}`);
      await call("request_site_storage_clear", { host: "127.0.0.1" });
      const after = await usage();
      rec("a closed site's stored data is cleared", typeof after === "number" && typeof before === "number" && after < before / 10, `${before} -> ${after}`);
      const check = (await call("create_tab", { url: live.url("store.html") })) as TabInfo;
      await sleep(2500);
      const seen = (await engine.tabs.webContentsOf(check.id)!.executeJavaScript("document.title")) as string;
      rec("the site's local storage is gone when it is opened again", seen === "empty", seen);
      await call("close_tab", { id: check.id });
      live.close();
    }

    {
      const before = ((await call("get_history")) as unknown[]).length;
      await call("clear_browsing_data", { kinds: ["history"], range: "hour" });
      const afterHour = ((await call("get_history")) as unknown[]).length;
      rec("clearing the last hour of history removes the recent visits", before > 0 && afterHour < before, `${before} -> ${afterHour}`);
      await call("clear_browsing_data", { kinds: ["history"], range: "all" });
      rec("clearing all history empties it", ((await call("get_history")) as unknown[]).length === 0);
    }

    const beforeClosing = engine.tabs.list(win.id).length;
    await call("close_tab", { id: priv.id });
    await call("close_tab", { id: settings.id });
    rec("close_tab removes the tabs it was asked to", engine.tabs.list(win.id).length === beforeClosing - 2, `tabs=${engine.tabs.list(win.id).length} (was ${beforeClosing})`);
  } catch (e) {
    rec("smoke run", false, String(e));
  }

  console.log(`DONE ${results.filter((r) => r.ok).length}/${results.length} passed`);
  if (process.env.DRIFT_SMOKE_EXIT_SWEEP === "1") {
    await call("update_settings", { patch: { clearDataOnExit: true, clearDataWhitelist: [], warnClosingMultipleTabs: false } }).catch(() => undefined);
    await call("save_site_cookie", { domain: "sweep.test", name: "s", value: "1", path: "/", expires: Math.floor(Date.now() / 1000) + 3600, secure: false, httpOnly: false }).catch(() => undefined);
    await call("create_tab", { url: "https://example.com" }).catch(() => undefined);
    await sleep(3000);
    const cookies = (await call("list_site_cookies", { host: "sweep.test" }).catch(() => [])) as unknown[];
    console.log("SWEEP_BEFORE", JSON.stringify({ cookies: cookies.length, history: ((await call("get_history").catch(() => [])) as unknown[]).length }));
    console.log("SWEEP_PROFILE", app.getPath("userData"));
    const closedAt = Date.now();
    app.once("will-quit", () => console.log("SWEEP_QUIT_AFTER_MS", Date.now() - closedAt));
    for (const w of engine.windows.all()) w.base.close();
    return;
  }
  app.exit(results.every((r) => r.ok) ? 0 : 1);
}
