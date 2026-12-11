// @vitest-environment node
import { describe, expect, it } from "vitest";
import { browserRegistration } from "../commands/system";
import { attribute, declaredIcons, icoBytes, iconSize, safeFileName, sameSite, titleFor } from "../siteApp/icon";
import { appWindowKey, desktopExec, labelFor, websiteUrl } from "../siteApp";
import { parseLaunch } from "./launch";

const argv = (...rest: string[]) => ["C:\\Program Files\\Drift\\Drift.exe", ...rest];

describe("launch arguments", () => {
  it("a bare url is a page, quotes are not part of it, a shortcut wins over a stray url", () => {
    expect(parseLaunch(argv("https://example.com/a?b=1"))).toEqual({ kind: "page", url: "https://example.com/a?b=1" });
    expect(parseLaunch(argv('"https://example.com/"'))).toEqual({ kind: "page", url: "https://example.com/" });
    expect(parseLaunch(argv("--app=https://example.com/"))).toEqual({ kind: "app", url: "https://example.com/" });
    expect(parseLaunch(argv("https://other.test/", "--app=https://example.com/"))).toEqual({ kind: "app", url: "https://example.com/" });
  });
  it("nothing but a web address is accepted from outside", () => {
    for (const a of ["file:///C:/Windows/win.ini", "javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "C:\\Users\\me\\notes.txt", "not a url", "browser://settings", "browser://hidden", "about:blank", "drift-app://app/settings.html"]) {
      expect(parseLaunch(argv(a)), a).toBeNull();
    }
    expect(parseLaunch(argv("--app=javascript:alert(1)"))).toBeNull();
    expect(parseLaunch(argv("--app=browser://settings"))).toBeNull();
  });
  it("flags and an empty line ask for nothing; the first page wins", () => {
    expect(parseLaunch(argv("--no-sandbox"))).toBeNull();
    expect(parseLaunch(argv())).toBeNull();
    expect(parseLaunch(argv("https://a.test/", "https://b.test/"))).toEqual({ kind: "page", url: "https://a.test/" });
  });
});

describe("site apps", () => {
  it("only a website can be made an app, and two hosts that sanitise alike keep apart", () => {
    expect(websiteUrl("https://example.com/x").hostname).toBe("example.com");
    for (const bad of ["browser://newtab", "file:///x", "javascript:1", "nope"]) expect(() => websiteUrl(bad), bad).toThrow();
    expect(labelFor(new URL("https://a.b.com/"))).not.toBe(labelFor(new URL("https://a-b.com/")));
    expect(labelFor(new URL("https://a.b.com/"))).toMatch(/^site-app-a-b-com-[0-9a-f]{12}$/);
  });
  it("a site's own subdomains stay in its window, other sites do not", () => {
    const home = new URL("https://www.youtube.com/");
    expect(sameSite(new URL("https://consent.youtube.com/x"), home)).toBe(true);
    expect(sameSite(new URL("https://example.com/"), home)).toBe(false);
    expect(sameSite(new URL("http://127.0.0.1:1/"), new URL("http://127.0.0.1:2/"))).toBe(true);
    expect(sameSite(new URL("http://localhost/"), new URL("http://127.0.0.1/"))).toBe(false);
    expect(titleFor(home)).toBe("youtube.com");
  });
  it("a title that is a Windows device name still makes a usable file name", () => {
    for (const title of ["CON", "nul", "Com1.", "lpt9.txt", "aux "]) {
      const stem = safeFileName(title).split(".")[0].trimEnd().toLowerCase();
      expect(["con", "nul", "com1", "lpt9", "aux"], title).not.toContain(stem);
    }
    expect(safeFileName("Console")).toBe("Console");
    expect(safeFileName('a<b>c:d"e/f\\g|h?i*j')).toBe("a-b-c-d-e-f-g-h-i-j");
    expect(safeFileName("   ")).toBe("Site");
    expect(Array.from(safeFileName("x".repeat(200))).length).toBe(64);
  });
  it("declared icons are read largest first and attributes come quoted or not", () => {
    const html = `<head><link rel="shortcut icon" href="/favicon.ico" sizes="16x16"><link rel="icon" href="/s/144.png" sizes="144x144"><link rel='apple-touch-icon' href='/touch.png'><link rel="stylesheet" href="/x.css"><link rel=icon href=/bare.png></head>`;
    expect(declaredIcons(html, new URL("https://www.youtube.com/watch?v=x")).map((u) => u.pathname)).toEqual(["/touch.png", "/s/144.png", "/favicon.ico", "/bare.png"]);
    expect(attribute('<link rel=icon href="/a b.png">', "href")).toBe("/a b.png");
    expect(attribute("<link rel=icon>", "href")).toBeNull();
  });
  it("icons are measured by their bytes and wrapped for the shell", () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]), Buffer.from([0, 0, 0, 144, 0, 0, 0, 144]), Buffer.alloc(8)]);
    expect(iconSize(png)).toBe(144);
    const ico = icoBytes(png)!;
    expect(ico.subarray(0, 6)).toEqual(Buffer.from([0, 0, 1, 0, 1, 0]));
    expect(ico[6]).toBe(144);
    expect(ico.length).toBe(png.length + 22);
    expect(iconSize(ico)).toBe(144);
    expect(icoBytes(Buffer.from("<html>"))).toBeNull();
    expect(iconSize(Buffer.from("<html>"))).toBeNull();
  });
});

describe("default browser registration", () => {
  it("names the executable in every command and registers http and https", () => {
    const rows = browserRegistration("C:\\Apps\\Drift.exe");
    expect(rows.some(([k, n, d]) => k.endsWith("URLAssociations") && n === "https" && d === "DriftHTML")).toBe(true);
    expect(rows.some(([k, , d]) => k.endsWith("DriftHTML\\shell\\open\\command") && d === '"C:\\Apps\\Drift.exe" "%1"')).toBe(true);
    expect(rows.every(([k]) => !k.startsWith("HKEY") && !k.startsWith("HKLM"))).toBe(true);
  });

  it("doubles % in a Linux shortcut's Exec line, so an encoded address is not read as field codes", () => {
    expect(desktopExec(["/opt/drift/drift", "--app=https://ru.wikipedia.org/wiki/%D0%9F"])).toBe('"/opt/drift/drift" "--app=https://ru.wikipedia.org/wiki/%%D0%%9F"');
    expect(desktopExec(['a"b$c'])).toBe('"a\\"b\\$c"');
  });

  it("does not offer itself for .html files, which a tab cannot open", () => {
    const rows = browserRegistration("C:\\Apps\\Drift.exe");
    expect(rows.some(([k]) => k.endsWith("FileAssociations"))).toBe(false);
  });

  it("an app window answers reload, back, forward and close keys itself", () => {
    const k = (key: string, mods: Partial<{ control: boolean; alt: boolean; shift: boolean }> = {}) =>
      appWindowKey({ type: "keyDown", key, control: false, meta: false, alt: false, shift: false, ...mods });
    expect(k("F5")).toBe("reload");
    expect(k("R", { control: true })).toBe("reload");
    expect(k("r", { control: true, shift: true })).toBe("hard-reload");
    expect(k("F5", { control: true })).toBe("hard-reload");
    expect(k("ArrowLeft", { alt: true })).toBe("back");
    expect(k("ArrowRight", { alt: true })).toBe("forward");
    expect(k("w", { control: true })).toBe("close");
    expect(k("r")).toBeNull();
    expect(k("r", { control: true, alt: true })).toBeNull();
    expect(appWindowKey({ type: "keyUp", key: "F5", control: false, meta: false, alt: false, shift: false })).toBeNull();
  });
  it("tells an unpackaged engine which app to start", () => {
    const rows = browserRegistration("C:\\e\\Drift.exe", '"C:\\src\\app"');
    expect(rows.some(([k, , d]) => k.endsWith("DriftHTML\\shell\\open\\command") && d === '"C:\\e\\Drift.exe" "C:\\src\\app" "%1"')).toBe(true);
  });
});
