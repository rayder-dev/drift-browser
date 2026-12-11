// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushAll } from "../storage/atomicFile";
import { isExecutable, isHtmlMasquerading, riskOf, safeFileName, uniqueDownloadPath } from "./safety";
import { DownloadsStore } from "./storage";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "drift-dl-unit-"));
});
afterEach(() => {
  flushAll();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("risk and file rules", () => {
  it("programs are recognised whatever the case, dots or spaces", () => {
    for (const n of ["setup.exe", "SETUP.EXE", "setup.exe.", "setup.exe ", "run.PS1", "app.msix", "x.jar", "tool.py"]) expect(isExecutable(n), n).toBe(true);
    for (const n of ["notes.txt", "photo.png", "archive.zip", "readme", "exe"]) expect(isExecutable(n), n).toBe(false);
  });
  it("a program wearing a document's extension is 'disguised'", () => {
    expect(riskOf("invoice.pdf.exe", "https://a.test/x")).toBe("disguised");
    expect(riskOf("setup.exe", "https://a.test/x")).toBe("program");
    expect(riskOf("invoice.pdf.exe.", "https://a.test/x")).toBe("disguised");
    expect(riskOf("movie.mp4.scr", "https://a.test/x")).toBe("disguised");
  });
  it("an ordinary file over plain http is 'insecure', over https it is fine", () => {
    expect(riskOf("ubuntu-26.04.1-desktop-amd64.iso", "https://a.test/x")).toBe("image");
    expect(riskOf("backup.vhdx", "https://a.test/x")).toBe("image");
    expect(riskOf("invoice.pdf.iso", "https://a.test/x")).toBe("disguised");
    expect(riskOf("a.zip", "http://a.test/a.zip")).toBe("insecure");
    expect(riskOf("a.zip", "HTTP://a.test/a.zip")).toBe("insecure");
    expect(riskOf("a.zip", "https://a.test/a.zip")).toBeNull();
  });
  it("an HTML answer to a request for a non-page file is masquerading", () => {
    expect(isHtmlMasquerading("text/html; charset=utf-8", "report.pdf")).toBe(true);
    expect(isHtmlMasquerading("text/html", "page.html")).toBe(false);
    expect(isHtmlMasquerading("text/html", "index.php")).toBe(false);
    expect(isHtmlMasquerading("application/pdf", "report.pdf")).toBe(false);
  });
  it("file names are made safe to create", () => {
    expect(safeFileName("..")).toBe("download");
    expect(safeFileName("invoice‮fdp.exe")).toBe("invoicefdp.exe");
    expect(safeFileName("a/b\\c.txt")).toBe("a_b_c.txt");
    expect(safeFileName('we?ird:"name".txt')).toBe("we_ird__name_.txt");
    expect(safeFileName("trailing. . ")).toBe("trailing");
    expect(safeFileName("")).toBe("download");
    expect(safeFileName("x".repeat(500))).toHaveLength(200);
    const long = safeFileName(`${"x".repeat(500)}.pdf`);
    expect(long).toHaveLength(200);
    expect(long.endsWith(".pdf")).toBe(true);
    expect(safeFileName("CON.txt")).toBe("_CON.txt");
    expect(safeFileName("nul")).toBe("_nul");
    expect(safeFileName("console.txt")).toBe("console.txt");
  });
});

describe("uniqueDownloadPath", () => {
  it("is the plain name when nothing is in the way", () => {
    expect(uniqueDownloadPath(dir, "a.zip")).toBe(path.join(dir, "a.zip"));
  });
  it("numbers before the extension, and avoids names reserved by a running download", () => {
    fs.writeFileSync(path.join(dir, "a.zip"), "");
    const reserved = new Set([path.join(dir, "a (1).zip")]);
    expect(uniqueDownloadPath(dir, "a.zip", reserved)).toBe(path.join(dir, "a (2).zip"));
  });
  it("handles a name with no extension", () => {
    fs.writeFileSync(path.join(dir, "README"), "");
    expect(uniqueDownloadPath(dir, "README")).toBe(path.join(dir, "README (1)"));
  });
});

describe("DownloadsStore", () => {
  it("lists newest first and numbers ids from the highest on file", () => {
    const s = new DownloadsStore(dir);
    const a = s.start("https://a.test/a", "a", "/d/a", false);
    const b = s.start("https://a.test/b", "b", "/d/b", false);
    expect(Number(b)).toBe(Number(a) + 1);
    expect(s.list().map((e) => e.filename)).toEqual(["b", "a"]);
  });
  it("a download running at shutdown comes back interrupted (failed if the engine fetched it)", () => {
    fs.writeFileSync(
      path.join(dir, "downloads.json"),
      JSON.stringify([
        { id: "1", url: "https://a.test/1", filename: "1", path: "/d/1", state: "inProgress", startedAt: 1 },
        { id: "2", url: "https://a.test/2", filename: "2", path: "/d/2", state: "inProgress", startedAt: 2, byEngine: true },
        { id: "3", url: "https://a.test/3", filename: "3", path: "/d/3", state: "completed", startedAt: 3 },
      ]),
    );
    const s = new DownloadsStore(dir);
    expect(s.get("1")?.state).toBe("interrupted");
    expect(s.get("2")?.state).toBe("failed");
    expect(s.get("3")?.state).toBe("completed");
    expect(s.start("https://a.test/4", "4", "/d/4", false)).toBe("4");
  });
  it("an old file loads with the newer fields defaulted", () => {
    fs.writeFileSync(path.join(dir, "downloads.json"), JSON.stringify([{ id: "1", url: "https://a.test/f", filename: "f", path: "/d/f", state: "completed", startedAt: 5 }]));
    const e = new DownloadsStore(dir).get("1")!;
    expect(e).toMatchObject({ source: "direct", error: null, pageUrl: null, supportsRange: null, byEngine: false, receivedBytes: 0 });
  });
  it("a private download is never written to disk", () => {
    const s = new DownloadsStore(dir);
    s.start("https://a.test/pub", "pub", "/d/pub", false);
    s.start("https://a.test/priv", "priv", "/d/priv", true);
    flushAll();
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "downloads.json"), "utf8")) as { filename: string }[];
    expect(onDisk.map((e) => e.filename)).toEqual(["pub"]);
  });
  it("keeps at most 500 entries, dropping the oldest", () => {
    const s = new DownloadsStore(dir);
    for (let i = 0; i < 510; i++) s.start(`https://a.test/${i}`, `f${i}`, `/d/${i}`, false);
    const list = s.list();
    expect(list).toHaveLength(500);
    expect(list[0].filename).toBe("f509");
    expect(list.at(-1)?.filename).toBe("f10");
  });
  it("clearSince removes finished ones from the boundary on and leaves older ones and those under way", () => {
    const s = new DownloadsStore(dir);
    const done = s.start("https://a.test/old", "old", "/d/old", false);
    s.setState(done, "completed");
    const running = s.start("https://a.test/run", "run", "/d/run", false);
    const cut = Date.now() + 1000;
    expect(s.clearSince(cut)).toHaveLength(0);
    expect(s.clearSince(0).map((e) => e.id)).toEqual([done]);
    expect(s.list().map((e) => e.id)).toEqual([running]);
  });
  it("private downloads can be dropped together, leaving the ordinary ones and one still under way", () => {
    const s = new DownloadsStore(dir);
    const pub = s.start("https://a.test/pub", "pub", "/d/pub", false);
    s.setState(pub, "completed");
    const done = s.start("https://a.test/priv", "priv", "/d/priv", true);
    s.setState(done, "completed");
    const running = s.start("https://a.test/run", "run", "/d/run", true);
    const gone = s.removeWhere((e) => e.incognito && e.state !== "inProgress");
    expect(gone.map((e) => e.id)).toEqual([done]);
    expect(s.list().map((e) => e.id).sort()).toEqual([pub, running].sort());
  });
  it("over the limit, the oldest finished ones go before a paused one", () => {
    const s = new DownloadsStore(dir);
    const paused = s.start("https://a.test/p", "p", "/d/p", false);
    s.setState(paused, "paused");
    for (let i = 0; i < 505; i++) s.setState(s.start(`https://a.test/${i}`, `f${i}`, `/d/${i}`, false), "completed");
    expect(s.list()).toHaveLength(500);
    expect(s.get(paused)?.state).toBe("paused");
  });
  it("finishing clears the failure and keeps the resume data only while it is useful", () => {
    const s = new DownloadsStore(dir);
    const id = s.start("https://a.test/f", "f", "/d/f", false);
    s.setFailure(id, "network", "reset");
    s.setResume(id, { urlChain: ["https://a.test/f"], mimeType: "x", offset: 5, length: 10, lastModified: "", eTag: "e", startTime: 1 });
    expect(s.resumeOf(id)?.offset).toBe(5);
    s.finish(id, "/d/f2", "f2");
    expect(s.get(id)).toMatchObject({ state: "completed", error: null, detail: null, filename: "f2" });
    expect(s.resumeOf(id)).toBeUndefined();
  });
});
