import { app } from "electron";
import type { TabInfo } from "../shared/ipc";
import type { BrowserEngine } from "./engine/BrowserEngine";
import type { DriftWindow } from "./engine/WindowManager";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Phase 2 smoke test: the security rules and the tab engine, end to end. Run with DRIFT_SMOKE=1. */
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
    // Collect every event the chrome page receives, to check what the engine tells the UI.
    await chrome.executeJavaScript("window.__ev = []; window.__drift.onEvent((e) => window.__ev.push(e)); 0");

    // The real UI may open its own first tab on startup; count relative to what is there.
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

    const priv = (await call("create_tab", { url: "https://example.com", incognito: true })) as TabInfo;
    await sleep(1500);
    const pses = engine.tabs.webContentsOf(priv.id)!.session;
    rec("private tab uses a non-persistent session", !pses.isPersistent() && pses !== wc.session, `persistent=${pses.isPersistent()}`);
    rec("regular tabs share one session", wc.session === swc2.session);

    // Settings: defaults, limits, lockstep and tolerance for bad input.
    const s0 = (await call("get_settings")) as Record<string, unknown>;
    rec("get_settings returns the defaults", s0.sidebarWidth === 160 && s0.searchEngine === "google" && s0.startupMode === "restore-session");
    const s1 = (await call("update_settings", { patch: { sidebarWidth: 99999, previewAnimationSpeedMs: -5, suspendAfterMinutes: 0 } })) as Record<string, unknown>;
    rec("numeric settings are clamped", s1.sidebarWidth === 480 && s1.previewAnimationSpeedMs === 0 && s1.suspendAfterMinutes === 1, JSON.stringify([s1.sidebarWidth, s1.previewAnimationSpeedMs, s1.suspendAfterMinutes]));
    const s2 = (await call("update_settings", { patch: { sidebarWidth: "wide", notASetting: 1, adblockEnabled: "yes", httpsOnlyAllowlist: ["https://WWW.Example.com:8080/a?b"] } })) as Record<string, unknown>;
    rec("wrongly typed and unknown settings are ignored", s2.sidebarWidth === 480 && s2.adblockEnabled === true && !("notASetting" in s2));
    rec("host lists are normalised", JSON.stringify(s2.httpsOnlyAllowlist) === '["example.com"]', JSON.stringify(s2.httpsOnlyAllowlist));
    const s3 = (await call("update_settings", { patch: { startupMode: "new-tab", tabCloseButton: "never", searchEngine: "nope" } })) as Record<string, unknown>;
    rec("startup mode keeps restore-session in step", s3.startupMode === "new-tab" && s3.restoreLastSessionOnLaunch === false);
    rec("old 'never' close-button value reads as hover; unknown engine falls back", s3.tabCloseButton === "hover" && s3.searchEngine === "google");
    rec("get_ui_language answers en or ru", ["en", "ru"].includes((await call("get_ui_language")) as string));

    // Profiles (switching restarts the app, so only the safe paths are exercised here).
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

    // Bookmarks and the hidden lock.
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

    // Navigation events and history. Tabs visited example.com (regular and private) and example.org.
    type Ev = { event: string; payload: Record<string, unknown> };
    const events = (await chrome.executeJavaScript("window.__ev")) as Ev[];
    const named = (name: string) => events.filter((e) => e.event === name);
    rec("tab-created carries id, url and the background flag", named("tab-created").some((e) => e.payload.url === "https://example.com" && e.payload.background === false && typeof e.payload.id === "string"));
    rec("tab-loading goes true then false", named("tab-loading").some((e) => e.payload.loading === true) && named("tab-loading").some((e) => e.payload.loading === false));
    rec("tab-updated gets the real title", named("tab-updated").some((e) => e.payload.title === "Example Domain"));
    rec("tab-nav-state reports back and forward", named("tab-nav-state").some((e) => typeof e.payload.back === "boolean" && typeof e.payload.forward === "boolean"));
    const visits = (await call("get_history")) as { url: string; title: string }[];
    rec("a regular visit is in history with its real title", visits.some((v) => v.url === "https://example.com/" && v.title === "Example Domain"), JSON.stringify(visits.map((v) => v.url)));
    rec("a private tab's visit is not recorded", visits.filter((v) => v.url === "https://example.com/").length === 1);
    rec("the other visit (after the view swap) is recorded", visits.some((v) => v.url === "https://example.org/"));
    rec("browser pages stay out of history", visits.every((v) => v.url.startsWith("http")));
    await rejects("history limit must be a whole number", call("get_history", { limit: "all" }));
    rec("removing an unknown visit answers false", (await call("remove_history_visit", { url: "https://x.test/", visitedAt: 1 })) === false);
    await call("clear_history");

    await call("close_tab", { id: priv.id });
    await call("close_tab", { id: settings.id });
    rec("close_tab removes the tabs it was asked to", engine.tabs.list(win.id).length === base + 1, `tabs=${engine.tabs.list(win.id).length}`);
  } catch (e) {
    rec("smoke run", false, String(e));
  }

  console.log(`DONE ${results.filter((r) => r.ok).length}/${results.length} passed`);
  app.exit(results.every((r) => r.ok) ? 0 : 1);
}
