// Runs the real release build against public conformance and security test
// pages and reports what the browser does with them.
//
//   node scripts/web-suite.mjs            badssl, mixed content, same-origin, WebRTC, Acid3, html5test
//   node scripts/web-suite.mjs --bench    adds Speedometer (a few minutes)
//
// Same rules as check-live: it refuses to start next to a running Drift, backs
// the profile up first and puts it back, and opens a visible window. Under
// remote debugging WebView2 reports navigator.webdriver = true, which anti-bot
// sites punish, so a failure on a big commercial site means little here.

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const exe = path.join(here, "..", "src-tauri", "target", "release", "my-browser.exe");
const LOCAL = path.join(process.env.LOCALAPPDATA ?? "", "com.rayder.my-browser");
const ROAMING = path.join(process.env.APPDATA ?? "", "com.rayder.my-browser");
const CHROME_PORT_FILE = path.join(LOCAL, "EBWebView", "DevToolsActivePort");
const TAB_PORT_FILE = path.join(ROAMING, "profiles", "default", "webview2", "EBWebView", "DevToolsActivePort");
const SKIP_BACKUP = new Set(["webview2", "translation-models", "EBWebView"]);
const BENCH = process.argv.includes("--bench");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const report = (group, name, ok, detail = "") => {
  results.push({ group, name, ok });
  console.log(`${ok === null ? "INFO" : ok ? "PASS" : "FAIL"}  [${group}] ${name}${detail ? "  – " + detail : ""}`);
};

async function targets(port) {
  return (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const i = ++id;
      pending.set(i, resolve);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) {
      return { error: r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text };
    }
    return r.result?.result?.value;
  };
  return { send, evaluate, close: () => ws.close() };
}

async function portFrom(file, tries = 120) {
  for (let i = 0; i < tries; i++) {
    try {
      const port = fs.readFileSync(file, "utf8").split("\n")[0].trim();
      await targets(port);
      return port;
    } catch {
      await sleep(500);
    }
  }
  throw new Error("no DevTools port at " + file);
}

function backupProfile(dest) {
  fs.cpSync(ROAMING, dest, { recursive: true, filter: (src) => !SKIP_BACKUP.has(path.basename(src)) });
}
function restoreProfile(from) {
  for (const name of fs.readdirSync(from)) {
    fs.cpSync(path.join(from, name), path.join(ROAMING, name), { recursive: true, force: true });
  }
}

async function main() {
  if (!fs.existsSync(exe)) throw new Error("build first: npm run release");
  if (/^(Drift|my-browser)\.exe/im.test(execFileSync("tasklist", [], { encoding: "utf8" }))) {
    throw new Error("Drift is running – close it first, this script will not touch your own session");
  }
  const backup = fs.mkdtempSync(path.join(os.tmpdir(), "drift-profile-"));
  backupProfile(backup);
  console.log("profile backed up to", backup);

  for (const f of [CHROME_PORT_FILE, TAB_PORT_FILE]) fs.rmSync(f, { force: true });
  const child = spawn(exe, [], {
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=0" },
    stdio: "ignore",
  });

  let chrome;
  try {
    // All webviews share one profile folder now, so there is a single debugging
    // port, in the profile's folder. The older layout had a second one.
    const chromePort = await portFrom(TAB_PORT_FILE);
    const page = (await targets(chromePort)).find((t) => t.type === "page" && /index\.html|tauri\.localhost\/?$/.test(t.url));
    if (!page) throw new Error("chrome page not found");
    chrome = await connect(page.webSocketDebuggerUrl);
    await chrome.send("Runtime.enable");
    await sleep(3000);
    // Declines a restored-session offer, as check-live does.
    await chrome.evaluate(
      `(() => { const b = [...document.querySelectorAll('button')].find((b) => /^(Не сейчас|Not now)$/i.test(b.textContent.trim())); if (b) b.click(); })()`,
    );
    const tabPort = await portFrom(TAB_PORT_FILE);

    // Opens `url` in a fresh tab and returns what the tab ended up showing.
    // `probe` runs inside the page once it has settled.
    async function visit(url, { settleMs = 4000, probe } = {}) {
      const before = new Set((await targets(tabPort)).map((t) => t.id));
      const tab = await chrome.evaluate(`window.__TAURI__.core.invoke("create_tab", { url: ${JSON.stringify(url)} }).then((t) => t.id).catch((e) => "ERR " + e)`);
      if (typeof tab !== "string" || tab.startsWith("ERR")) return { error: String(tab), url: "", title: "", text: "" };
      let target;
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && !target) {
        await sleep(500);
        target = (await targets(tabPort)).find((t) => t.type === "page" && !before.has(t.id));
      }
      await sleep(settleMs);
      target = (await targets(tabPort)).find((t) => t.id === target?.id) ?? target;
      const out = { tab, url: target?.url ?? "", title: target?.title ?? "", text: "", probe: undefined };
      if (target) {
        try {
          const cdp = await connect(target.webSocketDebuggerUrl);
          await cdp.send("Runtime.enable");
          out.text = String((await cdp.evaluate(`document.body ? document.body.innerText.slice(0, 600) : ''`)) ?? "");
          if (probe) out.probe = await cdp.evaluate(probe);
          cdp.close();
        } catch (e) {
          out.error = String(e);
        }
      }
      return { ...out, close: () => chrome.evaluate(`window.__TAURI__.core.invoke("close_tab", { id: ${JSON.stringify(tab)}, next: null }).catch(() => {})`) };
    }

    // The browser's own failure page is a data: document and prints the
    // engine's ERR_ code in its small print. Words like "certificate" are not
    // a signal: badssl's own pages are full of them.
    const looksLikeErrorPage = (r) => /^(data:|chrome-error:)/.test(r.url) || /\bERR_[A-Z_]{4,}\b/.test(r.text);
    const brief = (r) => `url=${r.url.slice(0, 60)} title="${(r.title || "").slice(0, 40)}" text="${(r.text || "").replace(/\s+/g, " ").slice(0, 60)}"`;

    // ---- 1. certificates: must be refused, not silently opened --------------
    const bad = [
      "expired", "wrong.host", "self-signed", "untrusted-root", "revoked", "pinning-test",
      "no-common-name", "no-subject", "incomplete-chain", "sha1-intermediate", "rc4", "rc4-md5",
      "dh480", "dh512", "null", "10000-sans", "invalid-expected-sct",
    ];
    for (const sub of bad) {
      const r = await visit(`https://${sub}.badssl.com/`, { settleMs: 6000 });
      if (r.error && !r.url) {
        report("badssl", sub, null, `could not run: ${r.error}`);
        continue;
      }
      // Opened = the site's own page is showing: its address, not our error
      // page, and a real body. A blank page is "unknown", not a pass.
      const blank = !r.text.trim() && (!r.title || r.title === "about:blank");
      const loaded = r.url.startsWith(`https://${sub}.badssl.com`) && !looksLikeErrorPage(r) && !blank;
      report("badssl", sub, blank ? null : !loaded, `${loaded ? "OPENED SILENTLY " : blank ? "BLANK " : "refused "}${brief(r)}`);
      await r.close?.();
    }
    const control = await visit("https://badssl.com/", { settleMs: 5000 });
    report("badssl", "badssl.com (valid cert opens)", control.url.startsWith("https://badssl.com") && !looksLikeErrorPage(control), brief(control));
    await control.close?.();

    // ---- 2. mixed content ---------------------------------------------------
    const mixedProbe = `(() => performance.getEntriesByType('resource').filter((e) => e.name.startsWith('http://')).map((e) => ({ n: e.name.slice(0, 70), t: e.initiatorType, size: e.transferSize })))()`;
    for (const sub of ["mixed-script", "mixed-favicon", "mixed"]) {
      const r = await visit(`https://${sub}.badssl.com/`, { settleMs: 3500, probe: mixedProbe });
      const active = (Array.isArray(r.probe) ? r.probe : []).filter((e) => e.t === "script" || e.t === "link" || e.t === "css");
      report("mixed content", sub, active.every((e) => !e.size), `http: resources seen: ${JSON.stringify(r.probe ?? r.error ?? [])}`);
      await r.close?.();
    }

    // ---- 3. same-origin policy, from inside a real https page --------------
    const sop = await visit("https://badssl.com/", {
      settleMs: 2500,
      probe: `(async () => {
        const out = {};
        try { await fetch('https://example.com/', { cache: 'no-store' }).then((r) => r.text()); out.crossFetch = 'READ'; } catch (e) { out.crossFetch = 'blocked (' + e.name + ')'; }
        try {
          const f = document.createElement('iframe'); f.src = 'https://example.org/'; document.body.append(f);
          await new Promise((res) => { f.onload = res; setTimeout(res, 5000); });
          out.iframeDoc = f.contentDocument ? 'READ' : 'null';
        } catch (e) { out.iframeDoc = 'blocked (' + e.name + ')'; }
        try { const w = window.open('https://example.net/'); out.openerDoc = w && w.document ? 'READ' : 'null'; if (w) w.close(); } catch (e) { out.openerDoc = 'blocked (' + e.name + ')'; }
        return out;
      })()`,
    });
    const p = sop.probe ?? {};
    report("same-origin", "cross-origin fetch is blocked", /^blocked/.test(p.crossFetch ?? ""), p.crossFetch);
    report("same-origin", "cross-origin iframe is unreadable", p.iframeDoc !== "READ", p.iframeDoc);
    report("same-origin", "cross-origin window is unreadable", p.openerDoc !== "READ", p.openerDoc);
    await sop.close?.();

    // ---- 4. what the browser tells a site about itself ---------------------
    const leaks = await visit("https://example.com/", {
      settleMs: 1500,
      probe: `(async () => {
        const ice = await new Promise((resolve) => {
          const out = [];
          const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
          pc.createDataChannel('x');
          pc.onicecandidate = (e) => { if (e.candidate) out.push(e.candidate.candidate); else resolve(out); };
          pc.createOffer().then((o) => pc.setLocalDescription(o));
          setTimeout(() => resolve(out), 6000);
        });
        return {
          webdriver: navigator.webdriver, ua: navigator.userAgent,
          brands: navigator.userAgentData ? navigator.userAgentData.brands.map((b) => b.brand) : null,
          languages: navigator.languages, cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory,
          ice: ice.map((c) => c.split(' ').slice(4, 8).join(' ')),
        };
      })()`,
    });
    const info = leaks.probe ?? {};
    const isPrivate = (c) => /\b(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d+/.test(c);
    const hasIp = (c) => /\b\d+\.\d+\.\d+\.\d+\b/.test(c);
    const ice = Array.isArray(info.ice) ? info.ice : [];
    report("privacy", "user agent / brands", null, `${info.ua} | ${JSON.stringify(info.brands)}`);
    report("privacy", "navigator.webdriver (true is the CDP artefact, not a bug)", null, String(info.webdriver));
    // A public (srflx) address through STUN is how WebRTC works in stock Edge
    // too; only a VPN-aware policy hides it. A reading, not a pass mark.
    report("privacy", "WebRTC public (srflx) address, same as stock Edge", null, `candidates: ${JSON.stringify(ice.filter((c) => hasIp(c) && !isPrivate(c)))}`);
    report("privacy", "WebRTC does not reveal a LAN IP", ice.filter(isPrivate).length === 0, ice.filter(isPrivate).join(", ") || "none");
    await leaks.close?.();

    // ---- 5. rendering / DOM scores -----------------------------------------
    const acid = await visit("http://acid3.acidtests.org/", {
      settleMs: 25000,
      probe: `(() => { const s = document.getElementById('score'); return s ? s.textContent : document.body.innerText.slice(0, 80); })()`,
    });
    // Chromium itself no longer scores 100 (removed SVG fonts and similar), so
    // this is a reading, not a pass mark. Compare with stock Edge.
    report("acid3", "score", null, `score ${String(acid.probe).trim()} (page ${acid.url})`);
    await acid.close?.();

    const h5 = await visit("https://html5test.co/", {
      settleMs: 15000,
      probe: `(() => { const m = document.body.innerText.match(/(\\d+)\\s*(?:\\/|out of)\\s*(\\d+)|(\\d{3})\\s*points?/i); return m ? m[0] : document.body.innerText.slice(0, 160); })()`,
    });
    report("html5test", "score", null, String(h5.probe).replace(/\s+/g, " "));
    await h5.close?.();

    if (BENCH) {
      const sp = await visit("https://browserbench.org/Speedometer3.1/?startAutomatically", {
        settleMs: 240000,
        probe: `(() => { const n = document.getElementById('result-number'); return n ? n.textContent : document.body.innerText.slice(0, 160); })()`,
      });
      report("speedometer", "score", null, String(sp.probe).replace(/\s+/g, " "));
      await sp.close?.();
    }
  } finally {
    chrome?.close();
    child.kill();
    await sleep(1500);
    try {
      execFileSync("taskkill", ["/F", "/IM", "my-browser.exe"], { stdio: "ignore" });
    } catch {}
    await sleep(1000);
    restoreProfile(backup);
    console.log("profile restored from", backup);
  }
  const failed = results.filter((r) => r.ok === false);
  console.log(`\n${results.filter((r) => r.ok).length} passed, ${failed.length} failed`);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((e) => {
  console.error("web-suite failed:", e);
  process.exitCode = 2;
});
