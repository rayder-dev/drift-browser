// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PENDING_TIMEOUT_MS, PermissionManager, kindsOf, permissionOrigin } from "./manager";
import { PermissionsStore } from "./storage";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "drift-perm-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("PermissionsStore", () => {
  it("answers 'ask' until something is decided, and persists", () => {
    const s = new PermissionsStore(dir);
    expect(s.get("https://a.test", "camera")).toBe("ask");
    s.set("https://a.test", "camera", "allow");
    expect(new PermissionsStore(dir).get("https://a.test", "camera")).toBe("allow");
  });
  it("lists a site's decisions and all sites in address order", () => {
    const s = new PermissionsStore(dir);
    s.set("https://b.test", "microphone", "deny");
    s.set("https://a.test", "camera", "allow");
    s.set("https://a.test", "geolocation", "deny");
    expect(s.listForOrigin("https://a.test")).toEqual({ camera: "allow", geolocation: "deny" });
    expect(s.listAll().map(([o]) => o)).toEqual(["https://a.test", "https://b.test"]);
  });
  it("removing the last decision of a site removes the site", () => {
    const s = new PermissionsStore(dir);
    s.set("https://a.test", "camera", "allow");
    s.remove("https://a.test", "camera");
    expect(s.listAll()).toEqual([]);
    s.set("https://a.test", "camera", "allow");
    s.set("https://a.test", "autoplay", "deny");
    s.removeOrigin("https://a.test");
    expect(s.listAll()).toEqual([]);
  });
  it("drops unknown kinds and values from a file", () => {
    fs.writeFileSync(path.join(dir, "permissions.json"), JSON.stringify({ "https://a.test": { camera: "allow", telepathy: "allow", microphone: "maybe" }, "https://b.test": "junk" }));
    expect(new PermissionsStore(dir).listAll()).toEqual([["https://a.test", { camera: "allow" }]]);
  });
});

describe("PermissionManager", () => {
  const setup = () => {
    const store = new PermissionsStore(dir);
    const asked: { requestId: string; kind: string; tabId: string }[] = [];
    const m = new PermissionManager(store, () => undefined, (tabId, r) => asked.push({ requestId: r.requestId, kind: r.kind, tabId }));
    return { store, m, asked };
  };
  const tab = { id: "t1", incognito: false };
  const answers = () => {
    const got: boolean[] = [];
    return { got, cb: (allow: boolean) => got.push(allow) };
  };

  it("a stored allow answers at once and a stored deny refuses at once", () => {
    const { store, m, asked } = setup();
    store.set("https://a.test", "camera", "allow");
    store.set("https://b.test", "camera", "deny");
    const a = answers();
    m.request(tab, "https://a.test", ["camera"], false, a.cb);
    m.request(tab, "https://b.test", ["camera"], false, a.cb);
    expect(a.got).toEqual([true, false]);
    expect(asked).toEqual([]);
  });
  it("an undecided site is asked, and the answer is stored when asked to remember", () => {
    const { store, m, asked } = setup();
    const a = answers();
    m.request(tab, "https://a.test", ["geolocation"], false, a.cb);
    expect(asked).toHaveLength(1);
    expect(m.respond(asked[0].requestId, true, true).remembered).toBe(true);
    expect(a.got).toEqual([true]);
    expect(store.get("https://a.test", "geolocation")).toBe("allow");
  });
  it("a private tab always asks, ignores a stored allow and never stores its answer", () => {
    const { store, m, asked } = setup();
    store.set("https://a.test", "camera", "allow");
    const a = answers();
    m.request({ id: "p1", incognito: true }, "https://a.test", ["camera"], false, a.cb);
    expect(asked).toHaveLength(1);
    expect(m.respond(asked[0].requestId, false, true).remembered).toBe(false);
    expect(a.got).toEqual([false]);
    expect(store.get("https://a.test", "camera")).toBe("allow");
  });
  it("camera and microphone together: allowed only when both are, refused as soon as one is", () => {
    const { m, asked } = setup();
    const yes = answers();
    m.request(tab, "https://a.test", ["camera", "microphone"], false, yes.cb);
    expect(asked.map((x) => x.kind)).toEqual(["camera", "microphone"]);
    m.respond(asked[0].requestId, true, false);
    expect(yes.got).toEqual([]);
    m.respond(asked[1].requestId, true, false);
    expect(yes.got).toEqual([true]);

    const no = answers();
    m.request(tab, "https://b.test", ["camera", "microphone"], false, no.cb);
    const [cam, mic] = asked.slice(2);
    m.respond(cam.requestId, false, false);
    expect(no.got).toEqual([false]);
    m.respond(mic.requestId, true, false);
    expect(no.got).toEqual([false]);
  });
  it("a stored refusal for one of two kinds refuses the whole request without asking", () => {
    const { store, m, asked } = setup();
    store.set("https://a.test", "microphone", "deny");
    const a = answers();
    m.request(tab, "https://a.test", ["camera", "microphone"], false, a.cb);
    expect(a.got).toEqual([false]);
    expect(asked).toEqual([]);
  });
  it("closing a tab refuses what it was waiting on, and only that tab's", () => {
    const { m, asked } = setup();
    const mine = answers();
    const other = answers();
    m.request(tab, "https://a.test", ["geolocation"], false, mine.cb);
    m.request({ id: "t2", incognito: false }, "https://b.test", ["geolocation"], false, other.cb);
    m.releaseForTab("t1");
    expect(mine.got).toEqual([false]);
    expect(other.got).toEqual([]);
    expect(m.pendingCount()).toBe(1);
    expect(asked).toHaveLength(2);
  });
  it("an unanswered question is refused after the timeout", () => {
    const { m } = setup();
    const a = answers();
    m.request(tab, "https://a.test", ["notifications"], false, a.cb);
    m.releaseExpired();
    expect(a.got).toEqual([]);
    const realNow = Date.now;
    Date.now = () => realNow() + PENDING_TIMEOUT_MS + 1;
    try {
      m.releaseExpired();
    } finally {
      Date.now = realNow;
    }
    expect(a.got).toEqual([false]);
  });
  it("the same question asked again while it is on screen is not stacked, and one answer settles every ask", () => {
    const { m, asked } = setup();
    const a = answers();
    const b = answers();
    m.request(tab, "https://a.test", ["camera"], false, a.cb);
    m.request(tab, "https://a.test", ["camera"], false, b.cb);
    m.request(tab, "https://a.test", ["camera", "microphone"], false, b.cb);
    expect(asked.map((x) => x.kind)).toEqual(["camera", "microphone"]);
    expect(m.pendingCount()).toBe(2);
    m.respond(asked[0].requestId, true, false);
    expect(a.got).toEqual([true]);
    expect(b.got).toEqual([true]);
    m.respond(asked[1].requestId, true, false);
    expect(b.got).toEqual([true, true]);
  });
  it("another tab asking the same thing gets its own question", () => {
    const { m, asked } = setup();
    m.request(tab, "https://a.test", ["camera"], false, () => {});
    m.request({ id: "t2", incognito: false }, "https://a.test", ["camera"], false, () => {});
    expect(asked).toHaveLength(2);
  });
  it("a page cannot keep more than a handful of different questions open", () => {
    const { m, asked } = setup();
    const a = answers();
    for (let i = 0; i < 20; i++) m.request(tab, `https://s${i}.test`, ["camera"], false, a.cb);
    expect(asked).toHaveLength(8);
    expect(a.got).toHaveLength(12);
    expect(a.got.every((x) => x === false)).toBe(true);
  });
  it("answering an unknown or already answered request does nothing", () => {
    const { m, asked } = setup();
    expect(m.respond("999", true, true).remembered).toBe(false);
    const a = answers();
    m.request(tab, "https://a.test", ["geolocation"], false, a.cb);
    m.respond(asked[0].requestId, true, false);
    expect(m.respond(asked[0].requestId, false, false).remembered).toBe(false);
    expect(a.got).toEqual([true]);
  });
});

describe("request mapping", () => {
  it("a media request needs a decision for each device it names", () => {
    expect(kindsOf("media", { mediaTypes: ["video", "audio"] })).toEqual(["camera", "microphone"]);
    expect(kindsOf("media", { mediaTypes: ["audio"] })).toEqual(["microphone"]);
    expect(kindsOf("media", { mediaType: "video" })).toEqual(["camera"]);
  });
  it("location and notifications are managed; anything else is not", () => {
    expect(kindsOf("geolocation", {})).toEqual(["geolocation"]);
    expect(kindsOf("notifications", {})).toEqual(["notifications"]);
    expect(kindsOf("clipboard-read", {})).toBeNull();
    expect(kindsOf("openExternal", {})).toBeNull();
  });
  it("a site is scheme, host and port", () => {
    expect(permissionOrigin("https://a.test/path?q=1")).toBe("https://a.test");
    expect(permissionOrigin("http://127.0.0.1:8080/x")).toBe("http://127.0.0.1:8080");
    expect(permissionOrigin("not a url")).toBeNull();
    expect(permissionOrigin("about:blank")).toBeNull();
  });
});
