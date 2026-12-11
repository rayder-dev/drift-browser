import { generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { ContentScriptNonces, PendingRequests } from "./bridge";
import { extractFlat } from "./catalog";
import { backgroundMayLoad, sanitizeOpen, sanitizeSnapshot, webUrl } from "./host";
import { isOlderVersion, isValidMatchPattern, parseManifest, requiresNewerBrowser, urlMatchesPattern, validateManifest } from "./manifest";
import { contentType, parsePath, readPluginFile } from "./pageProtocol";
import { SIGNATURE_FILE, sha256Hex, signedMessage, verifyDir } from "./signing";
import { PluginsStore } from "./store";
import { PluginUiState, declaresCommand } from "./ui";
import { readZip } from "./zip";
import { pluginIdFromPageUrl } from "../commands/plugins";

const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "drift-plugin-test-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const MANIFEST = JSON.stringify({
  id: "stashes",
  name: "Stashes",
  version: "1.0.0",
  permissions: ["ui", "storage"],
  background: { script: "background.js" },
  ui: { page: "page.html", toolbarButton: { title: "Stash" }, commands: [{ id: "stash-all", title: "Stash all", takesText: true }] },
});

function source(files: Record<string, string> = {}): string {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "plugin.json"), MANIFEST);
  fs.writeFileSync(path.join(dir, "background.js"), "run()");
  fs.writeFileSync(path.join(dir, "page.html"), "<p>hi</p>");
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
}

describe("match patterns", () => {
  it("accepts only shapes it can reason about", () => {
    for (const ok of ["*://*.example.com/*", "https://example.com/a*", "http://*/*", "*://example.com"]) expect(isValidMatchPattern(ok)).toBe(true);
    for (const bad of ["ftp://example.com/*", "*://ex*ample.com/*", "example.com", "*://*.*/", "file:///*", "://x/"]) expect(isValidMatchPattern(bad)).toBe(false);
  });

  it("compares each part of the address on its own", () => {
    const p = "*://*.example.com/*";
    expect(urlMatchesPattern("https://example.com/", p)).toBe(true);
    expect(urlMatchesPattern("http://a.b.example.com/x?y=1", p)).toBe(true);
    expect(urlMatchesPattern("https://evil.example/#.example.com/", p)).toBe(false);
    expect(urlMatchesPattern("https://notexample.com/", p)).toBe(false);
    expect(urlMatchesPattern("file:///C:/x", "*://*/*")).toBe(false);
    expect(urlMatchesPattern("https://a.test/path/x", "https://a.test/path/*")).toBe(true);
    expect(urlMatchesPattern("https://a.test/other", "https://a.test/path/*")).toBe(false);
  });
});

describe("manifest", () => {
  it("reads a plugin.json and checks it", () => {
    const m = parseManifest(MANIFEST);
    expect(() => validateManifest(m)).not.toThrow();
    expect(m.ui?.commands[0].takesText).toBe(true);
  });

  it("refuses names that could leave the plugin's folder", () => {
    const bad = (patch: object) => () => validateManifest(parseManifest(JSON.stringify({ ...JSON.parse(MANIFEST), ...patch })));
    expect(bad({ id: "../x" })).toThrow();
    expect(bad({ background: { script: "../../secrets.txt" } })).toThrow();
    expect(bad({ icon: "C:\\x.png" })).toThrow();
    expect(bad({ permissions: ["storage"] })).toThrow(/"ui" permission/);
    expect(bad({ background: null })).toThrow(/background script or at least one content script/);
  });

  it("refuses a permission it does not know", () => {
    expect(() => parseManifest(JSON.stringify({ ...JSON.parse(MANIFEST), permissions: ["root"] }))).toThrow(/unknown permission/);
  });

  it("tells a plugin that needs a newer browser before parsing the rest", () => {
    expect(requiresNewerBrowser('{"minBrowserVersion":"9.0.0","oddNewField":{}}', "1.2.3")).toBe("9.0.0");
    expect(requiresNewerBrowser('{"minBrowserVersion":"1.0.0"}', "1.2.3")).toBeNull();
    expect(isOlderVersion("1.9.9", "2.0.0")).toBe(true);
    expect(isOlderVersion("1.0.1", "1.0.1")).toBe(false);
    expect(isOlderVersion("one", "1.0.0")).toBe(false);
  });
});

describe("store", () => {
  it("installs disabled with nothing granted, and enabling grants what was asked for", () => {
    const store = new PluginsStore(tmp());
    store.install(parseManifest(MANIFEST), source());
    expect(store.hasPermission("stashes", "ui")).toBe(false);
    store.setEnabled("stashes", true);
    expect(store.hasPermission("stashes", "ui")).toBe(true);
    expect(store.hasPermission("stashes", "history_read")).toBe(false);
    store.setEnabled("stashes", false);
    expect(store.hasPermission("stashes", "ui")).toBe(false);
    expect(store.hasPermission("ghost", "ui")).toBe(false);
  });

  it("never grants the reserved network permission", () => {
    const store = new PluginsStore(tmp());
    const m = parseManifest(JSON.stringify({ ...JSON.parse(MANIFEST), permissions: ["ui", "network"] }));
    store.install(m, source());
    store.setEnabled("stashes", true);
    expect(store.hasPermission("stashes", "network")).toBe(false);
  });

  it("a reinstall swaps the files and keeps the plugin's stored data", () => {
    const profile = tmp();
    const store = new PluginsStore(profile);
    store.install(parseManifest(MANIFEST), source());
    store.storageSet("stashes", "k", 1);
    store.install(parseManifest(MANIFEST), source({ "background.js": "v2", "storage.json": '{"k":99}' }));
    expect(fs.readFileSync(store.resolveFile("stashes", "background.js")!, "utf8")).toBe("v2");
    expect(store.storageGet("stashes", "k")).toBe(1);
  });

  it("a damaged or older registry row neither stops the start nor is lost, and grants only what the manifest asks", () => {
    const profile = tmp();
    const file = path.join(profile, "plugins", "registry.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const old = { ...JSON.parse(MANIFEST), ui: { page: "page.html", toolbarButton: { title: "Stash" } } };
    fs.writeFileSync(file, JSON.stringify({ installed: [null, { manifest: old, enabled: true, grantedPermissions: ["ui", "history_read"] }] }));
    const store = new PluginsStore(profile);
    const [p] = store.list();
    expect(p.manifest.ui?.extraButtons).toEqual([]);
    expect(store.hasPermission("stashes", "ui")).toBe(true);
    expect(store.hasPermission("stashes", "history_read")).toBe(false);
    expect(() => new PluginUiState().contributions(store.enabledPlugins())).not.toThrow();
    store.setEnabled("stashes", false);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).installed).toContain(null);
  });

  it("keeps what was installed across a restart", () => {
    const profile = tmp();
    new PluginsStore(profile).install(parseManifest(MANIFEST), source());
    expect(new PluginsStore(profile).list().map((p) => p.manifest.id)).toEqual(["stashes"]);
  });

  it("an id that escapes the plugins folder has no folder, and removing it deletes nothing", () => {
    const profile = tmp();
    const store = new PluginsStore(profile);
    fs.writeFileSync(path.join(profile, "history.json"), "{}");
    for (const id of ["..", "../..", "a/b", "a\\b", "/etc", "C:", ""]) {
      expect(store.pluginDir(id)).toBeNull();
      expect(store.resolveFile(id, "x.js")).toBeNull();
    }
    store.uninstall("..");
    expect(fs.existsSync(path.join(profile, "history.json"))).toBe(true);
  });

  it("bounds what one plugin may keep", () => {
    const store = new PluginsStore(tmp());
    store.install(parseManifest(MANIFEST), source());
    expect(() => store.storageSet("stashes", "big", "x".repeat(6 * 1024 * 1024))).toThrow(/storage is full/);
  });
});

describe("interface state", () => {
  const enabled = () => {
    const store = new PluginsStore(tmp());
    store.install(parseManifest(MANIFEST), source());
    store.setEnabled("stashes", true);
    return store;
  };

  it("only enabled plugins holding ui contribute, and a plugin can retitle and hide its own button", () => {
    const store = enabled();
    const ui = new PluginUiState();
    expect(ui.contributions(store.list()).map((p) => p.pluginId)).toEqual(["stashes"]);
    ui.setButton("stashes", "Stash 3 tabs", true, false);
    const button = ui.contributions(store.list())[0].button!;
    expect([button.title, button.disabled, button.hidden]).toEqual(["Stash 3 tabs", true, true]);
    ui.forget("stashes");
    expect(ui.contributions(store.list())[0].button!.title).toBe("Stash");
    store.setEnabled("stashes", false);
    expect(ui.contributions(store.list())).toEqual([]);
  });

  it("delivers only a command the plugin declared", () => {
    const plugin = enabled().get("stashes")!;
    expect(declaresCommand(plugin, "stash-all")).toBe(true);
    expect(declaresCommand(plugin, "@toolbar")).toBe(true);
    expect(declaresCommand(plugin, "format-disk")).toBe(false);
  });

  it("palette rows are bounded and a snapshot licenses closing a tab once", () => {
    const ui = new PluginUiState();
    ui.setPalette("a", Array.from({ length: 50 }, (_, i) => ({ id: `i${i}`, label: "x".repeat(500), sublabel: "" })));
    expect(ui.hasPaletteItem("a", "i19")).toBe(true);
    expect(ui.hasPaletteItem("a", "i20")).toBe(false);
    ui.rememberSnapshot("a", ["1", "2"]);
    expect(ui.takeSnapshotIds("a", ["1", "9"])).toEqual(["1"]);
    expect(ui.takeSnapshotIds("a", ["1"])).toEqual([]);
    expect(ui.takeSnapshotIds("b", ["2"])).toEqual([]);
  });

  it("gives a plugin a few notices a minute", () => {
    const ui = new PluginUiState();
    const t = 1_000_000;
    expect([1, 2, 3, 4].map(() => ui.allowNotice("a", t))).toEqual([true, true, true, false]);
    expect(ui.allowNotice("b", t)).toBe(true);
    expect(ui.allowNotice("a", t + 60_000)).toBe(true);
  });

  it("a popup belongs to one window and goes with its plugin", () => {
    const ui = new PluginUiState();
    ui.openPopup("main", "notes");
    expect(ui.popupPlugin("main")).toBe("notes");
    expect(ui.popupPlugin("win-2")).toBeUndefined();
    ui.forget("notes");
    expect(ui.popupPlugin("main")).toBeUndefined();
  });
});

describe("bridge", () => {
  it("only the plugin a request went to may answer it", async () => {
    const pending = new PendingRequests();
    const id = pending.newId();
    const answer = pending.wait(id, "notes");
    expect(pending.resolve("evil", id, "hijacked")).toBe(false);
    expect(pending.resolve("notes", id, "ok")).toBe(true);
    expect(await answer).toBe("ok");
    expect(pending.resolve("notes", id, "again")).toBe(false);
  });

  it("request ids are long and distinct", () => {
    const pending = new PendingRequests();
    const ids = new Set(Array.from({ length: 64 }, () => pending.newId()));
    expect(ids.size).toBe(64);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("a request that is never answered times out and a closed background rejects its waiters", async () => {
    const pending = new PendingRequests();
    await expect(pending.wait("r1", "a", 10)).rejects.toThrow(/did not reply in time/);
    const waiting = pending.wait("r2", "a");
    pending.cancelFor("a");
    await expect(waiting).rejects.toThrow(/closed before replying/);
  });

  it("a nonce verifies only for its own tab and only until the next navigation", () => {
    const nonces = new ContentScriptNonces();
    const first = nonces.issue("7", "a");
    expect(nonces.verify("7", "a", first)).toBe(true);
    expect(nonces.verify("8", "a", first)).toBe(false);
    expect(nonces.verify("7", "a", "")).toBe(false);
    const second = nonces.issue("7", "a");
    expect(nonces.verify("7", "a", first)).toBe(false);
    expect(nonces.verify("7", "a", second)).toBe(true);
    nonces.clear("7");
    expect(nonces.verify("7", "a", second)).toBe(false);
  });

  it("a nonce speaks for its own plugin only", () => {
    const nonces = new ContentScriptNonces();
    const a = nonces.issue("7", "a");
    const b = nonces.issue("7", "b");
    expect(nonces.verify("7", "a", a)).toBe(true);
    expect(nonces.verify("7", "b", b)).toBe(true);
    expect(nonces.verify("7", "a", b)).toBe(false);
    expect(nonces.verify("7", "b", a)).toBe(false);
  });
});

describe("what a plugin is given", () => {
  it("a snapshot keeps real tabs with real addresses and the groups they point at", () => {
    const clean = sanitizeSnapshot(
      {
        tabs: [
          { id: "1", url: "https://a.test/", groupId: "g1" },
          { id: "2", url: "javascript:alert(1)", groupId: "g2" },
          { id: "3", url: "https://c.test/" },
          { id: "9", url: "https://ghost.test/" },
        ],
        groups: [{ id: "g1", name: "g1" }, { id: "g2" }, { id: "g3" }],
      },
      (id) => ["1", "2", "3"].includes(id),
    );
    expect(clean.tabs.map((t) => t.id)).toEqual(["1", "3"]);
    expect(clean.groups.map((g) => g.id)).toEqual(["g1"]);
  });

  it("a plugin cannot open an address a tab may not navigate to, and opening is bounded", () => {
    const { tabs, groups } = sanitizeOpen(
      [{ url: "https://ok.test/", groupId: "g" }, { url: "javascript:alert(1)" }, { url: "file:///C:/secret.txt" }],
      [{ id: "g" }, { id: "unused" }],
    );
    expect(tabs).toHaveLength(1);
    expect(tabs[0].title).toBe("https://ok.test/");
    expect(groups).toHaveLength(1);
    const many = Array.from({ length: 250 }, (_, i) => ({ url: `https://a.test/${i}` }));
    expect(sanitizeOpen(many, []).tabs).toHaveLength(200);
  });

  it("only web addresses can be bookmarked", () => {
    expect(webUrl("  http://example.com ")).toBe("http://example.com");
    for (const bad of ["javascript:alert(1)", "file:///C:/secret.txt", "browser://settings", "", "not a url", `https://e.com/${"a".repeat(2100)}`]) {
      expect(() => webUrl(bad)).toThrow();
    }
  });

  it("a background page reaches nothing but its own document and data it makes itself", () => {
    for (const ok of ["data:text/html,x", "blob:null/1", "about:blank"]) expect(backgroundMayLoad(ok)).toBe(true);
    for (const bad of ["https://evil.example/?d=secret", "http://192.168.0.1/", "file:///C:/Windows/win.ini", "drift-app://app/index.html", "ftp://x/"]) {
      expect(backgroundMayLoad(bad)).toBe(false);
    }
  });

  it("a plugin page is named by its own address only", () => {
    expect(pluginIdFromPageUrl("drift-app://app/plugin-page.html?id=stashes")).toBe("stashes");
    for (const bad of [
      "drift-app://app/plugin-page.html",
      "drift-app://app/plugin-page.html?id=",
      "drift-app://app/plugin-page.html?id=../x",
      "drift-app://app/plugins.html?id=stashes",
      "https://evil.test/plugin-page.html?id=stashes",
      "drift-plugin://app/stashes/page.html?id=stashes",
    ]) {
      expect(pluginIdFromPageUrl(bad)).toBeNull();
    }
  });
});

describe("plugin files", () => {
  it("only an id and a plain file name parse", () => {
    expect(parsePath("/notes/page.html")).toEqual({ id: "notes", file: "page.html" });
    for (const bad of ["/", "/notes", "/notes/", "//page.html", "/notes/../page.html", "/notes/sub/page.html", "/../page.html", "/notes/%2e%2e", "/no tes/page.html", "/notes/a\\b.html"]) {
      expect(parsePath(bad)).toBeNull();
    }
  });

  it("data files have no type and so are never served", () => {
    expect(contentType("storage.json")).toBeNull();
    expect(contentType("plugin.json")).toBeNull();
    expect(contentType("noextension")).toBeNull();
    expect(contentType("page.html")).toContain("text/html");
  });

  it("a page is served only while the plugin is enabled with ui; a declared icon always", () => {
    const store = new PluginsStore(tmp());
    const manifest = parseManifest(JSON.stringify({ ...JSON.parse(MANIFEST), icon: "icon.svg" }));
    store.install(manifest, source({ "icon.svg": "<svg/>", "other.svg": "<svg/>", "storage.json": '{"secret":1}' }));
    expect(readPluginFile(store, "stashes", "page.html")).toBeNull();
    expect(readPluginFile(store, "stashes", "icon.svg")?.type).toBe("image/svg+xml");
    expect(readPluginFile(store, "stashes", "other.svg")).toBeNull();
    store.setEnabled("stashes", true);
    expect(readPluginFile(store, "stashes", "page.html")?.body.toString()).toBe("<p>hi</p>");
    expect(readPluginFile(store, "stashes", "storage.json")).toBeNull();
    expect(readPluginFile(store, "stashes", "drift-page.js")?.type).toContain("javascript");
    expect(readPluginFile(store, "ghost", "icon.svg")).toBeNull();
  });
});

describe("signing", () => {
  const keys = generateKeyPairSync("ed25519");
  const raw = keys.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");

  function release(files: Record<string, string>, signWith = keys.privateKey): string {
    const dir = tmp();
    const hashes: Record<string, string> = {};
    for (const [name, body] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), body);
      hashes[name] = sha256Hex(Buffer.from(body));
    }
    const m = JSON.parse(files["plugin.json"]);
    const signature = sign(null, signedMessage(m.id, m.version, hashes), signWith).toString("base64");
    fs.writeFileSync(path.join(dir, SIGNATURE_FILE), JSON.stringify({ version: 1, files: hashes, signature }));
    return dir;
  }
  const FILES = { "plugin.json": '{"id":"notes","version":"1.0.0"}', "background.js": "run()" };

  it("accepts a release signed by a trusted key", () => {
    expect(() => verifyDir(release(FILES), [raw])).not.toThrow();
  });

  it("refuses another key, no signature, and any changed, added or missing file", () => {
    const stranger = generateKeyPairSync("ed25519").privateKey;
    expect(() => verifyDir(release(FILES, stranger), [raw])).toThrow(/not one this browser trusts/);
    const unsigned = release(FILES);
    fs.rmSync(path.join(unsigned, SIGNATURE_FILE));
    expect(() => verifyDir(unsigned, [raw])).toThrow(/not signed/);
    const changed = release(FILES);
    fs.writeFileSync(path.join(changed, "background.js"), "steal()");
    expect(() => verifyDir(changed, [raw])).toThrow(/not the ones its author signed/);
    const added = release(FILES);
    fs.writeFileSync(path.join(added, "extra.js"), "steal()");
    expect(() => verifyDir(added, [raw])).toThrow(/not the ones its author signed/);
    const missing = release(FILES);
    fs.rmSync(path.join(missing, "background.js"));
    expect(() => verifyDir(missing, [raw])).toThrow(/not the ones its author signed/);
  });

  it("a signature cannot be moved to another plugin or version", () => {
    const dir = release(FILES);
    fs.writeFileSync(path.join(dir, "plugin.json"), '{"id":"evil","version":"1.0.0"}');
    const signed = JSON.parse(fs.readFileSync(path.join(dir, SIGNATURE_FILE), "utf8"));
    signed.files["plugin.json"] = sha256Hex(Buffer.from('{"id":"evil","version":"1.0.0"}'));
    fs.writeFileSync(path.join(dir, SIGNATURE_FILE), JSON.stringify(signed));
    expect(() => verifyDir(dir, [raw])).toThrow(/not one this browser trusts/);
  });

  it("a damaged signature file is refused", () => {
    const dir = release(FILES);
    fs.writeFileSync(path.join(dir, SIGNATURE_FILE), "{not json");
    expect(() => verifyDir(dir, [raw])).toThrow(/damaged/);
  });
});

describe("release archive", () => {
  function zipOf(entries: [string, string, boolean?][]): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const [name, body, deflate] of entries) {
      const data = Buffer.from(body);
      const packed = deflate ? deflateRawSync(data) : data;
      const nameBytes = Buffer.from(name);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(deflate ? 8 : 0, 8);
      local.writeUInt32LE(packed.length, 18);
      local.writeUInt32LE(data.length, 22);
      local.writeUInt16LE(nameBytes.length, 26);
      locals.push(local, nameBytes, packed);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(deflate ? 8 : 0, 10);
      central.writeUInt32LE(packed.length, 20);
      central.writeUInt32LE(data.length, 24);
      central.writeUInt16LE(nameBytes.length, 28);
      central.writeUInt32LE(offset, 42);
      centrals.push(central, nameBytes);
      offset += 30 + nameBytes.length + packed.length;
    }
    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
  }

  it("reads stored and deflated entries", () => {
    const files = readZip(zipOf([["a/x.txt", "stored"], ["a/y.txt", "deflated ".repeat(50), true]]), { maxEntries: 10, maxFileBytes: 1000 });
    expect(files.map((f) => [f.name, f.data.toString().slice(0, 8)])).toEqual([["a/x.txt", "stored"], ["a/y.txt", "deflated"]]);
  });

  it("extracts the top-level files of the wrapper folder and skips everything else", () => {
    const dest = tmp();
    extractFlat(zipOf([["owner-repo-abc/plugin.json", "{}"], ["owner-repo-abc/background.js", "1"], ["owner-repo-abc/sub/deep.js", "2"], ["owner-repo-abc/a\\b.js", "3"], ["loose.js", "4"]]), dest);
    expect(fs.readdirSync(dest).sort()).toEqual(["background.js", "plugin.json"]);
  });

  it("refuses an archive with no plugin.json, too many files, or a file over the limit", () => {
    expect(() => extractFlat(zipOf([["w/background.js", "1"]]), tmp())).toThrow(/no plugin.json/);
    expect(() => readZip(zipOf([["a", "1"], ["b", "2"], ["c", "3"]]), { maxEntries: 2, maxFileBytes: 100 })).toThrow(/too many files/);
    expect(() => readZip(zipOf([["a", "x".repeat(200)]]), { maxEntries: 2, maxFileBytes: 100 })).toThrow(/implausibly large/);
    expect(() => readZip(Buffer.from("not a zip"), { maxEntries: 2, maxFileBytes: 100 })).toThrow(/bad archive/);
  });
});
