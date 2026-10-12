// Runs the real release build and checks what only a running browser can
// show: that the UI paints smoothly while a tab opens, that no white frame
// appears, that checkboxes animate, and that the new shortcuts work.
//
//   npm run check:live
//
// It opens a visible Drift window for about half a minute, so close your own
// Drift first – the script refuses to start next to one rather than touch it.
// The profile (%APPDATA%/com.rayder.my-browser, without the webview data and
// translation models) is copied aside first and put back afterwards, because
// the checks write history and settings.
//
// Under remote debugging WebView2 reports navigator.webdriver = true, which
// anti-bot sites punish; nothing here loads a real site for that reason.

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
const LOG = path.join(LOCAL, "logs", "drift.log");
const SKIP_BACKUP = new Set(["webview2", "translation-models", "EBWebView"]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  – " + detail : ""}`);
};

// ---- minimal CDP over Node's own WebSocket -------------------------------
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
  const key = (k, code, modifiers = 0) =>
    send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, modifiers, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) }).then(() =>
      send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, modifiers }),
    );
  return { send, evaluate, key, close: () => ws.close() };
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

// ---- profile backup ------------------------------------------------------
function backupProfile(dest) {
  fs.cpSync(ROAMING, dest, { recursive: true, filter: (src) => !SKIP_BACKUP.has(path.basename(src)) });
}
function restoreProfile(from) {
  for (const name of fs.readdirSync(from)) {
    fs.cpSync(path.join(from, name), path.join(ROAMING, name), { recursive: true, force: true });
  }
}

// ---- the checks ----------------------------------------------------------
async function main() {
  if (!fs.existsSync(exe)) throw new Error("build first: npm run release");
  const running = execFileSync("tasklist", [], { encoding: "utf8" });
  if (/^(Drift|my-browser)\.exe/im.test(running)) {
    throw new Error("Drift is running – close it first, this script will not touch your own session");
  }

  const backup = fs.mkdtempSync(path.join(os.tmpdir(), "drift-profile-"));
  backupProfile(backup);
  console.log("profile backed up to", backup);

  for (const f of [CHROME_PORT_FILE, TAB_PORT_FILE]) fs.rmSync(f, { force: true });
  const logStart = fs.existsSync(LOG) ? fs.statSync(LOG).size : 0;
  const child = spawn(exe, [], {
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=0" },
    stdio: "ignore",
  });

  let chrome;
  try {
    const chromePort = await portFrom(CHROME_PORT_FILE);
    const page = (await targets(chromePort)).find((t) => t.type === "page" && /index\.html|tauri\.localhost\/?$/.test(t.url));
    if (!page) throw new Error("chrome page not found");
    chrome = await connect(page.webSocketDebuggerUrl);
    await chrome.send("Runtime.enable");
    await sleep(3000);

    // 1. The window paints at all, and which theme it is in (decides whether a
    //    white frame is detectable).
    const bg = await chrome.evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--bg-app').trim()`);
    const m = /#([0-9a-f]{6})/i.exec(typeof bg === "string" ? bg : "");
    const n = m ? parseInt(m[1], 16) : null;
    const dark = n === null ? null : ((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11 < 110;
    check("chrome UI is up", typeof bg === "string" && bg.length > 0, `--bg-app = ${bg}`);

    // The profile may hold a session saved by the last run of the real browser.
    // Left there, the settings checkbox flipped in step 4 ("restore without
    // asking") brings it back in the middle of the checks: its tabs open, the
    // newest takes focus, and focus moving into a page is what closes the open
    // panel – the shortcuts check lost its panel to someone's YouTube tab. The
    // offer lives in the chrome's own state, so it is declined the way a person
    // declines it, with "Not now"; the profile is put back afterwards.
    await chrome.evaluate(
      `(() => { const button = [...document.querySelectorAll('button')].find((b) => /^(Не сейчас|Not now)$/i.test(b.textContent.trim())); if (button) button.click(); return Boolean(button); })()`,
    );
    await sleep(500);

    // 2. New tab: frame gaps in the chrome while the tab opens, and white
    //    frames on screen, sampled in parallel.
    const win = await chrome.send("Browser.getWindowForTarget");
    const b = win.result?.bounds;
    const screen = b && b.width ? { left: b.left ?? 0, top: b.top ?? 0, width: b.width, height: b.height } : { left: 0, top: 0, width: 1600, height: 900 };
    const region = {
      x: Math.round(screen.left + screen.width * 0.25),
      y: Math.round(screen.top + screen.height * 0.4),
      w: Math.round(screen.width * 0.5),
      h: Math.round(screen.height * 0.4),
    };
    await chrome.evaluate(
      `window.__gaps = []; window.__rec = true; (() => { let last = performance.now(); const f = (t) => { window.__gaps.push(t - last); last = t; if (window.__rec) requestAnimationFrame(f); }; requestAnimationFrame(f); })()`,
    );
    const sampler = spawn(
      "powershell",
      ["-NoProfile", "-File", path.join(here, "live-sampler.ps1"), "-X", region.x, "-Y", region.y, "-W", region.w, "-H", region.h, "-Ms", 2600].map(String),
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let samplerOut = "";
    sampler.stdout.on("data", (d) => (samplerOut += d));
    await sleep(700);
    const tabsBefore = await chrome.evaluate(`window.__TAURI__.core.invoke("list_window_tabs").then((r) => r.tabs.length).catch(() => -1)`);
    await chrome.key("t", "KeyT", 2); // Ctrl+T, through the real shortcut path
    await sleep(1800);
    await new Promise((resolve) => sampler.on("close", resolve));
    const gaps = (await chrome.evaluate(`window.__rec = false; window.__gaps`)) ?? [];
    const worst = Math.max(0, ...gaps);
    const over50 = gaps.filter((g) => g > 50).length;
    check("opening a tab keeps the UI painting", worst < 120, `worst frame gap ${Math.round(worst)} ms, ${over50} gaps over 50 ms in ${gaps.length} frames`);

    const tabsAfter = await chrome.evaluate(`window.__TAURI__.core.invoke("list_window_tabs").then((r) => r.tabs.length).catch(() => -1)`);
    check("Ctrl+T opened a tab", tabsAfter > tabsBefore, `${tabsBefore} -> ${tabsAfter}`);

    const frames = samplerOut
      .trim()
      .split(/\r?\n/)
      .map((l) => l.split(",").map(Number))
      .filter((p) => p.length === 2 && !Number.isNaN(p[1]));
    const whiteFrames = frames.filter(([, w]) => w >= 56);
    if (dark) {
      check(
        "no white frame while a tab opens",
        whiteFrames.length === 0,
        `${frames.length} frames sampled, ${whiteFrames.length} mostly white${whiteFrames.length ? " at " + whiteFrames.map(([t]) => t + "ms").join(", ") : ""}`,
      );
    } else {
      console.log("SKIP  white-flash check needs a dark theme (this one is light or unreadable)");
    }

    // 3. Ctrl+Shift+A opens the tab search.
    await chrome.key("A", "KeyA", 2 | 8); // Ctrl+Shift
    await sleep(500);
    const placeholders = (await chrome.evaluate(`[...document.querySelectorAll('input')].map((i) => i.placeholder)`)) ?? [];
    check("Ctrl+Shift+A opens the tab search", placeholders.some((p) => /open tabs|открыт/i.test(p)), `inputs: ${JSON.stringify(placeholders)}`);
    await chrome.key("Escape", "Escape");
    await sleep(300);

    // 4. Checkbox animation, on the Settings page.
    const created = await chrome.evaluate(`window.__TAURI__.core.invoke("create_tab", { url: "browser://settings" }).then((t) => t.id)`);
    await sleep(2500);
    const tabPort = await portFrom(TAB_PORT_FILE, 20);
    const settingsTarget = (await targets(tabPort)).find((t) => t.type === "page" && /settings\.html/.test(t.url));
    if (!settingsTarget) {
      check("checkbox draws its tick", false, "settings page target not found");
    } else {
      const settings = await connect(settingsTarget.webSocketDebuggerUrl);
      await settings.send("Runtime.enable");
      const probe = await settings.evaluate(`(async () => {
        const find = () => [...document.querySelectorAll('input[type=checkbox]')].find((c) => !c.disabled);
        // The page may open on a section with none (What's new): go to Appearance.
        if (!find()) {
          const link = [...document.querySelectorAll('button, a, [role=tab]')].find((e) => /^(Внешний вид|Appearance)$/.test(e.textContent.trim()));
          if (link) { link.click(); await new Promise((r) => setTimeout(r, 500)); }
        }
        const cb = find();
        if (!cb) return { error: 'no checkbox; page says: ' + document.body.innerText.slice(0, 160).replace(/\\s+/g, ' ') };
        const clip = () => getComputedStyle(cb, '::after').clipPath;
        // Unticking is instant by design; the drawing happens when it is ticked.
        if (cb.checked) { cb.click(); await new Promise((r) => setTimeout(r, 450)); }
        const before = { checked: cb.checked, clip: clip(), appearance: getComputedStyle(cb).appearance };
        cb.click();
        await new Promise((r) => setTimeout(r, 90));
        const mid = clip();
        await new Promise((r) => setTimeout(r, 450));
        const after = clip();
        cb.click();
        return { before, mid, after };
      })()`);
      settings.close();
      if (probe?.error) {
        check("checkbox draws its tick", false, String(probe.error));
      } else {
        const ok = probe.before.appearance === "none" && probe.before.clip !== probe.after && probe.mid !== probe.before.clip && probe.mid !== probe.after;
        check("checkbox draws its tick", ok, `clip-path ${probe.before.clip} -> (mid) ${probe.mid} -> ${probe.after}`);
      }
    }

    // 5. The tracker tooltip's command answers.
    const hosts = await chrome.evaluate(
      `window.__TAURI__.core.invoke("get_tab_blocked_hosts", { id: ${JSON.stringify(created)} }).then((r) => (Array.isArray(r) ? r.length : "not a list")).catch((e) => String(e))`,
    );
    check("tracker hosts command answers", typeof hosts === "number", String(hosts));

    // 6. The shortcuts side panel opens in the overlay and lists the rows.
    await chrome.evaluate(`window.__TAURI__.event.emit("open-shortcuts")`);
    await sleep(1500);
    const overlayTarget = (await targets(chromePort)).find((t) => t.type === "page" && /overlay\.html/.test(t.url));
    if (!overlayTarget) {
      check("shortcuts open as a side panel", false, "overlay target not found");
    } else {
      const overlay = await connect(overlayTarget.webSocketDebuggerUrl);
      await overlay.send("Runtime.enable");
      const shown = await overlay.evaluate(`(() => ({ rows: document.querySelectorAll('button[data-recording]').length, width: window.innerWidth, height: window.innerHeight, title: document.querySelector('h1')?.textContent ?? null, root: (document.getElementById('root')?.innerHTML ?? 'no root').replace(/<svg.*?<[\\/]svg>/g, '').slice(0, 220) }))()`);
      overlay.close();
      check("shortcuts open as a side panel", shown?.rows >= 20 && shown.width <= 400, `${JSON.stringify(shown)}`);
    }

    // 6b. A private tab: its "More" menu is no taller than its content, and a
    //     blank tab opened from it is private too.
    const moreMenu = async () => {
      await chrome.evaluate(`document.querySelector('[data-toolbar-anchor="more"]').click()`);
      // The overlay webview and the menu inside it appear a moment after the
      // click, and how long that takes varies; wait for them rather than
      // looking once after a fixed pause.
      let sizes = null;
      for (let attempt = 0; attempt < 10 && !sizes; attempt++) {
        await sleep(attempt === 0 ? 1200 : 500);
        if (attempt === 3) {
          // The first click after the shortcuts-panel step does not open the
          // menu (probably it only dismisses that panel, as a click outside
          // any popup does; not confirmed). A 5 s trace showed the menu never
          // appears on its own after it, and a second click always opens it.
          await chrome.evaluate(`document.querySelector('[data-toolbar-anchor="more"]').click()`);
        }
        const target = (await targets(chromePort)).find((t) => t.type === "page" && /overlay\.html/.test(t.url));
        if (!target) continue;
        const overlay = await connect(target.webSocketDebuggerUrl);
        await overlay.send("Runtime.enable");
        sizes = await overlay.evaluate(`(() => { const menu = document.querySelector('[role="menu"]'); const content = menu?.firstElementChild; const items = [...document.querySelectorAll('[role="menuitem"]')].map((b) => b.innerText.trim()); return menu && content ? { window: window.innerHeight, content: Math.round(content.getBoundingClientRect().height), items } : null; })()`);
        overlay.close();
      }
      await chrome.evaluate(`document.querySelector('[data-toolbar-anchor="more"]').click()`);
      await sleep(300);
      return sizes;
    };
    // 18 = the menu's own padding and border around the measured content.
    const MENU_FRAME = 18;
    const ordinaryMenu = await moreMenu();
    if (ordinaryMenu) {
      console.log(`INFO  ordinary More menu: window ${ordinaryMenu.window}, content ${ordinaryMenu.content} (+${MENU_FRAME} frame)`);
    }
    await chrome.evaluate(`window.__TAURI__.core.invoke("create_tab", { url: null, incognito: true, background: null })`);
    await sleep(2500);
    const privateMenu = await moreMenu();
    if (privateMenu) {
      const slack = privateMenu.window - privateMenu.content - MENU_FRAME;
      const hasBookmarks = privateMenu.items.some((i) => /Bookmarks|Закладки|History|История/.test(i));
      check("private tab's More menu fits its content", slack >= 0 && slack <= 30, `window ${privateMenu.window}, content ${privateMenu.content}`);
      check("private tab's More menu has no bookmarks or history", !hasBookmarks, privateMenu.items.join(" | ").slice(0, 120));
    } else {
      const seen = (await targets(chromePort)).map((t) => `${t.type}:${t.url.split("/").pop().slice(0, 40)}`);
      check("private tab's More menu fits its content", false, `menu not found; targets ${seen.join(", ")}`);
    }
    // The mask on a private tab's New Tab page winks (an animation on the
    // right eye's path that changes its shape).
    const tabPortNow = await portFrom(TAB_PORT_FILE, 20);
    const privatePage = (await targets(tabPortNow)).find((t) => t.type === "page" && /newtab\.html\?incognito=1/.test(t.url));
    if (!privatePage) {
      check("the incognito mask winks", false, "private New Tab target not found");
    } else {
      const page = await connect(privatePage.webSocketDebuggerUrl);
      await page.send("Runtime.enable");
      // The animation is over a second after the page loads, so show the tab
      // again (what switching back to it does) and look right away.
      await page.evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
      await sleep(150);
      const wink = await page.evaluate(`(() => {
        const eye = [...document.querySelectorAll('svg path')].find((p) => p.getAnimations().some((a) => /maskWink/.test(a.animationName)));
        if (!eye) return { error: 'no winking path' };
        const animation = eye.getAnimations().find((a) => /maskWink/.test(a.animationName));
        animation.pause();
        animation.currentTime = 650 + 0;
        const open = getComputedStyle(eye).d;
        animation.currentTime = 650 + 300;
        const shut = getComputedStyle(eye).d;
        return { open, shut };
      })()`);
      page.close();
      check("the incognito mask winks", Boolean(wink && !wink.error && wink.open !== wink.shut), JSON.stringify(wink).slice(0, 140));
    }
    await chrome.key("t", "KeyT", 2);
    await sleep(2500);
    const listed =await chrome.evaluate(`window.__TAURI__.core.invoke("list_window_tabs")`);
    const lastTab = listed?.tabs?.[listed.tabs.length - 1];
    check("a new tab opened from a private one is private", lastTab?.incognito === true, JSON.stringify(lastTab));

    // The `+` button follows the tab in front of it (the last in the strip),
    // not the active one: with a private tab last it opens a private tab.
    const beforePlus = listed?.tabs?.length ?? 0;
    await chrome.evaluate(`document.querySelector('[data-strip-end]').click()`);
    await sleep(2500);
    const afterPlus = await chrome.evaluate(`window.__TAURI__.core.invoke("list_window_tabs")`);
    const plusTab = afterPlus?.tabs?.[afterPlus.tabs.length - 1];
    check("the + button follows the tab in front of it", afterPlus?.tabs?.length === beforePlus + 1 && plusTab?.incognito === true, JSON.stringify(plusTab));

    // 6c. Compact interface is visibly smaller, and the narrowest tab keeps
    //     its icon, sound badge and close button apart.
    const rowHeights = () =>
      chrome.evaluate(`(() => {
        const h = (sel) => document.querySelector(sel)?.getBoundingClientRect().height ?? null;
        const root = document.querySelector('[class*="titleBar"]');
        return { titlebar: h('[class*="titleBar"]'), toolbar: h('[class*="toolbar"]'), bookmarks: h('[class*="bar"][class*="BookmarksBar"], [class*="BookmarksBar_bar"]'), tab: h('[role="tab"], [class*="TabBar_tab"]'), compact: document.querySelector('[data-compact]') !== null };
      })()`);
    // The profile may already be in compact mode: measure the ordinary one first.
    await chrome.evaluate(`window.__TAURI__.core.invoke("update_settings", { patch: { compactUi: false } })`);
    await sleep(1200);
    const normalRows = await rowHeights();
    await chrome.evaluate(`window.__TAURI__.core.invoke("update_settings", { patch: { compactUi: true, minTabWidth: 70, tabShape: "parallelogram" } })`);
    await sleep(1200);
    const compactRows = await rowHeights();
    check(
      "compact interface is clearly smaller",
      compactRows?.compact === true && normalRows?.titlebar - compactRows?.titlebar >= 10 && normalRows?.toolbar - compactRows?.toolbar >= 10,
      `titlebar ${normalRows?.titlebar} -> ${compactRows?.titlebar}, toolbar ${normalRows?.toolbar} -> ${compactRows?.toolbar}, tab ${normalRows?.tab} -> ${compactRows?.tab}`,
    );
    const crowding = await chrome.evaluate(`(() => {
      const strip = document.querySelector('[role="tablist"]');
      if (!strip) return { error: 'no tab strip' };
      const tabs = [...strip.children].filter((el) => el.getBoundingClientRect().width > 0 && el.querySelector('[class*="tabRow"]'));
      const problems = [];
      for (const tab of tabs) {
        const box = tab.getBoundingClientRect();
        const row = tab.querySelector('[class*="tabRow"]');
        if (!row) continue;
        // The slanted shape cuts a corner off each end (10px, see --tab-slant):
        // the left edge leans in at the top, the right edge at the bottom.
        const slanted = strip.getAttribute('data-tab-shape') === 'parallelogram' && !tab.className.includes('tabPinned');
        const slant = slanted ? 10 : 0;
        for (const child of row.children) {
          const r = child.getBoundingClientRect();
          if (r.width <= 0) continue;
          const leftEdge = box.left + slant * Math.max(0, 1 - (r.top - box.top) / box.height);
          const rightEdge = box.right - slant * Math.min(1, (r.bottom - box.top) / box.height);
          if (r.left < leftEdge - 0.5 || r.right > rightEdge + 0.5) problems.push(Math.round(box.width) + 'px tab: ' + (child.className || child.tagName) + ' outside');
        }
      }
      return { tabs: tabs.length, narrowest: Math.round(Math.min(...tabs.map((t) => t.getBoundingClientRect().width))), problems };
    })()`);
    check("tabs keep their parts inside, even the narrowest", crowding && !crowding.error && crowding.problems.length === 0, JSON.stringify(crowding));
    await chrome.evaluate(`window.__TAURI__.core.invoke("update_settings", { patch: { compactUi: false } })`);
    await sleep(600);


    // 7. Closing the window with tabs open asks from the overlay, so the page
    //    behind it is not hidden; Escape answers "keep browsing" and the window
    //    stays. (More than one tab is open by now.)
    await chrome.evaluate(`window.__TAURI__.window.getCurrentWindow().close()`);
    await sleep(1500);
    const closeTarget = (await targets(chromePort)).find((t) => t.type === "page" && /overlay\.html/.test(t.url));
    let asked = null;
    if (closeTarget) {
      const overlay = await connect(closeTarget.webSocketDebuggerUrl);
      await overlay.send("Runtime.enable");
      asked = await overlay.evaluate(`document.querySelector('[role="alertdialog"]')?.innerText ?? null`);
      overlay.close();
    }
    const pageHidden = await chrome.evaluate(`window.__TAURI__.core.invoke("list_window_tabs").then((r) => r.tabs.length)`);
    check("closing asks from the overlay", Boolean(asked), asked ? asked.replace(/\s+/g, " ").slice(0, 70) : "no dialog in the overlay");
    await chrome.key("Escape", "Escape");
    await sleep(600);
    const alive = await chrome.evaluate(`1 + 1`);
    check("Escape keeps the window open", alive === 2 && pageHidden >= 2, `tabs: ${pageHidden}`);

    // 8. How long building a tab's webview took, from the log.
    const log = fs.readFileSync(LOG, "utf8").slice(logStart);
    const built = [...log.matchAll(/webview built in (\d+)ms/g)].map((x) => Number(x[1]));
    if (built.length) console.log(`INFO  webview built in ${built.join(", ")} ms (the first ones include startup)`);
  } finally {
    chrome?.close();
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* already gone */
    }
    await sleep(1500);
    restoreProfile(backup);
    console.log("profile restored");
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error("live check could not run:", e.message);
  process.exit(2);
});
