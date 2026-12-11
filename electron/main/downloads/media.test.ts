import { createCipheriv } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Failure } from "./failure";
import { Headers, fetchFollowing, hlsAddresses, decryptSegment, failureFromFfmpeg, failureFromYtdlp, fileNameFor, ffmpegArgs, needsAnotherContainer, netscapeCookieFile, parseYtdlpProgress, sanitizeFileName } from "./jobs";
import { audioRendition, hlsProtection, mpdProtection, parseHls, pickVariant, variantLabel } from "./manifest";
import { MediaSniffer, classify, type Observed } from "./mediaSniffer";
import { Tools, expectedHash } from "./tools";

const MB = 1024 * 1024;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("what a page loads", () => {
  it("playlists and manifests are found by type or by name", () => {
    expect(classify("https://c.test/a/master.m3u8?t=1", 200, "application/vnd.apple.mpegurl", null)).toBe("hls");
    expect(classify("https://c.test/a.m3u8", 200, "text/plain", null)).toBe("hls");
    expect(classify("https://c.test/m.mpd", 200, "application/dash+xml", null)).toBe("dash");
  });

  it("pieces of a stream are not candidates", () => {
    expect(classify("https://c.test/seg-1.ts", 200, "video/mp2t", 2 * MB)).toBeNull();
    expect(classify("https://c.test/init.m4s", 200, "video/mp4", 2 * MB)).toBeNull();
    expect(classify("https://c.test/audio.aac", 200, "audio/aac", 2 * MB)).toBeNull();
    expect(classify("https://r1.googlevideo.com/videoplayback?id=1", 200, "video/mp4", 2 * MB)).toBeNull();
    expect(classify("https://c.test/v.mp4?range=0-999", 206, "video/mp4", 2 * MB)).toBeNull();
  });

  it("small responses and failures are ignored", () => {
    expect(classify("https://c.test/ad.mp4", 200, "video/mp4", 50_000)).toBeNull();
    expect(classify("https://c.test/v.mp4", 404, "video/mp4", 9 * MB)).toBeNull();
    expect(classify("https://c.test/ping.mp3", 200, "audio/mpeg", null)).toBeNull();
    expect(classify("blob:https://c.test/uuid", 200, "video/mp4", 9 * MB)).toBeNull();
  });

  it("real files are found by type or by extension", () => {
    expect(classify("https://c.test/v.mp4", 200, "video/mp4", 9 * MB)).toBe("direct");
    expect(classify("https://c.test/stream", 200, "video/webm", null)).toBe("direct");
    expect(classify("https://c.test/dl/clip.mkv", 200, "application/octet-stream", 40 * MB)).toBe("direct");
    expect(classify("https://c.test/app.bin", 200, "application/octet-stream", 40 * MB)).toBeNull();
    expect(classify("https://c.test/song.mp3", 206, "audio/mpeg", 5 * MB)).toBe("direct");
  });

  const seen = (url: string, referer: string | null = null): Observed => ({ url, status: 200, contentType: "video/mp4", size: 9 * MB, referer, origin: null, pageUrl: "https://site.test/watch" });

  it("a refreshed token updates the candidate instead of adding one", () => {
    const sniffer = new MediaSniffer();
    expect(sniffer.observe("t1", seen("https://c.test/v.mp4?token=a"))).not.toBeNull();
    expect(sniffer.observe("t1", seen("https://c.test/v.mp4?token=b", "https://site.test/"))).toBeNull();
    const list = sniffer.list("t1");
    expect(list).toHaveLength(1);
    expect(list[0].url).toBe("https://c.test/v.mp4?token=b");
    expect(list[0].referer).toBe("https://site.test/");
  });

  it("tabs are separate, clearing forgets one, and a tab keeps a bounded number", () => {
    const sniffer = new MediaSniffer();
    sniffer.observe("t1", seen("https://c.test/a.mp4"));
    sniffer.observe("t2", seen("https://c.test/b.mp4"));
    expect(sniffer.count("t1")).toBe(1);
    expect(sniffer.clear("t1")).toBe(true);
    expect(sniffer.clear("t1")).toBe(false);
    expect(sniffer.count("t2")).toBe(1);
    for (let i = 0; i < 60; i++) sniffer.observe("t3", seen(`https://c.test/v${i}.mp4`));
    expect(sniffer.count("t3")).toBe(40);
    expect(sniffer.get("t3", sniffer.list("t3")[0].id)).toBeDefined();
  });
});

describe("playlists", () => {
  const BASE = "https://cdn.test/video/master.m3u8";
  const MASTER = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="audio/en.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2",AUDIO="aud"',
    "low/index.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,AUDIO="aud"',
    "https://other.test/hi/index.m3u8",
  ].join("\n");

  it("a master playlist lists variants with whole addresses, and the best is chosen unless one is asked for", () => {
    const p = parseHls(MASTER, BASE);
    if (p.kind !== "master") throw new Error("expected a master playlist");
    expect(p.variants.map((v) => v.url)).toEqual(["https://cdn.test/video/low/index.m3u8", "https://other.test/hi/index.m3u8"]);
    expect(variantLabel(p.variants[0])).toBe("360p");
    expect(pickVariant(p.variants, null)?.height).toBe(1080);
    expect(pickVariant(p.variants, "https://cdn.test/video/low/index.m3u8")?.height).toBe(360);
    expect(pickVariant(p.variants, "https://nowhere.test/x.m3u8")?.height).toBe(1080);
    expect(audioRendition(p.variants[1], p.renditions)?.uri).toBe("https://cdn.test/video/audio/en.m3u8");
  });

  it("a media playlist lists segments with their keys, byte ranges and an end", () => {
    const text = [
      "#EXTM3U",
      "#EXT-X-MEDIA-SEQUENCE:7",
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x000102030405060708090a0b0c0d0e0f',
      "#EXTINF:4.0,",
      "seg1.m4s",
      "#EXT-X-BYTERANGE:100@0",
      "#EXTINF:2.5,",
      "seg2.m4s",
      "#EXT-X-ENDLIST",
    ].join("\n");
    const p = parseHls(text, "https://cdn.test/v/media.m3u8");
    if (p.kind !== "media") throw new Error("expected a media playlist");
    expect(p.ended).toBe(true);
    expect(p.init?.url).toBe("https://cdn.test/v/init.mp4");
    expect(p.segments.map((s) => [s.url, s.sequence, s.duration])).toEqual([["https://cdn.test/v/seg1.m4s", 7, 4], ["https://cdn.test/v/seg2.m4s", 8, 2.5]]);
    expect(p.segments[0].key?.method).toBe("AES-128");
    expect(p.segments[0].key?.uri).toBe("https://cdn.test/v/key.bin");
    expect(p.segments[0].key?.iv?.toString("hex")).toBe("000102030405060708090a0b0c0d0e0f");
    expect(p.segments[1].range).toEqual([100, 0]);
  });

  it("something that is not a playlist is refused", () => {
    expect(() => parseHls("<html></html>", BASE)).toThrow(/not an HLS playlist/);
  });

  it("protection is told from plain encryption", () => {
    expect(hlsProtection('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"')).toBeNull();
    expect(hlsProtection('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="k"')).toEqual({ kind: "sampleAes" });
    expect(hlsProtection('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x",KEYFORMAT="com.apple.streamingkeydelivery"')?.kind).toBe("drm");
    expect(hlsProtection('#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES-CTR,KEYFORMAT="urn:uuid:EDEF8BA9-79D6-4ACE-A3C8-27DCD51D21ED"')?.kind).toBe("drm");
    expect(mpdProtection("<MPD><Period></Period></MPD>")).toBeNull();
    expect(mpdProtection('<MPD><ContentProtection schemeIdUri="urn:uuid:edef8ba9"/></MPD>')).toBe("urn:uuid:edef8ba9");
  });

  it("a segment encrypted with AES-128 is undone with its key and iv", () => {
    const key = Buffer.from("00112233445566778899aabbccddeeff", "hex");
    const iv = Buffer.alloc(16, 7);
    const cipher = createCipheriv("aes-128-cbc", key, iv);
    const sealed = Buffer.concat([cipher.update("a segment of video"), cipher.final()]);
    expect(decryptSegment(sealed, key, iv).toString()).toBe("a segment of video");
    expect(() => decryptSegment(sealed, Buffer.alloc(16, 1), iv)).toThrow(Failure);
  });
});

describe("who is asking", () => {
  it("the cookie goes only to its own host and below", () => {
    const h = new Headers(null, null, "a=1", "https://www.site.test/watch");
    expect(h.cookieFor("https://www.site.test/x.m3u8")).toBe("a=1");
    expect(h.cookieFor("https://cdn.www.site.test/seg")).toBe("a=1");
    expect(h.cookieFor("https://evil.test/seg")).toBeNull();
    expect(h.cookieFor("https://site.test/seg")).toBeNull();
    expect(h.cookieFor("https://notwww.site.test.evil/seg")).toBeNull();
    expect(new Headers(null, null, "", "https://a.test/").cookieFor("https://a.test/")).toBeNull();
  });

  it("ffmpeg gets the cookie only when every address is in scope, and a header value cannot end its line", () => {
    const h = new Headers("https://site.test/", "https://site.test", "a=1", "https://site.test/");
    expect(h.ffmpegBlock(["https://site.test/a.m3u8", "https://cdn.site.test/b.m3u8"])).toContain("Cookie: a=1");
    expect(h.ffmpegBlock(["https://site.test/a.m3u8", "https://evil.test/b.m3u8"])).not.toContain("Cookie");
    expect(h.ffmpegBlock(["https://site.test/a.m3u8"], false)).not.toContain("Cookie");
    const sneaky = new Headers("https://site.test/\r\nX-Evil: 1", null);
    expect(sneaky.forUrl("https://site.test/").Referer).toBe("https://site.test/X-Evil: 1");
  });

  it("ffmpeg is told to read only the network, copy without re-encoding, and join separate picture and sound", () => {
    const args = ffmpegArgs(["https://a.test/v.m3u8", "https://a.test/a.m3u8"], new Headers("https://a.test/"), "UA", "mp4", "out.part", true);
    expect(args.join(" ")).toContain("-protocol_whitelist http,https,tcp,tls,crypto");
    expect(args).toContain("-c");
    expect(args[args.indexOf("-c") + 1]).toBe("copy");
    expect(args.join(" ")).toContain("-map 0:v:0 -map 1:a:0");
    expect(args.at(-1)).toBe("out.part");
    expect(ffmpegArgs(["https://a.test/v.m3u8"], new Headers(), "UA", "mp4", "o", true).join(" ")).not.toContain("-map");
  });

  it("the cookies for yt-dlp are written for the page's registrable domain only, and a hostile value is dropped", () => {
    const file = netscapeCookieFile("a=1; b=2; bad\nname=3; =x", "https://www.example.co.uk/watch", 123)!;
    expect(file).toContain(".example.co.uk\tTRUE\t/\tFALSE\t123\ta\t1");
    expect(file).toContain("\tb\t2");
    expect(file).not.toContain("bad");
    expect(netscapeCookieFile("", "https://a.test/", 1)).toBeNull();
  });
});

describe("what went wrong", () => {
  it("a status becomes a code and a line of evidence", () => {
    expect(Failure.http(403, "Forbidden").code).toBe("http_403");
    expect(Failure.http(403, "Forbidden").detail).toBe("403 Forbidden");
  });

  it("asking differently is worth it for refusals and not for protection", () => {
    expect(Failure.http(403, "Forbidden").anotherMethodMayWork()).toBe(true);
    expect(Failure.html("text/html").anotherMethodMayWork()).toBe(true);
    expect(Failure.network("tls").anotherMethodMayWork()).toBe(true);
    expect(Failure.http(502, "Bad Gateway").anotherMethodMayWork()).toBe(true);
    expect(Failure.drm("widevine").anotherMethodMayWork()).toBe(false);
    expect(Failure.drm("widevine").isFinal()).toBe(true);
    expect(Failure.http(403, "Forbidden").isFinal()).toBe(false);
  });

  it("evidence is one clipped line", () => {
    const f = Failure.toolFailed("ffmpeg", `line one\n  line two ${"x".repeat(1000)}`);
    expect(f.detail).not.toContain("\n");
    expect([...(f.detail ?? "")].length).toBeLessThanOrEqual(301);
    expect(Failure.network("   ").detail).toBeNull();
  });

  it("ffmpeg's and yt-dlp's complaints are read for a status, a codec problem and DRM", () => {
    expect(failureFromFfmpeg(["x", "Server returned 403 Forbidden (access denied)"]).code).toBe("http_403");
    expect(failureFromFfmpeg(["", "something broke", ""]).code).toBe("tool_failed_ffmpeg");
    expect(needsAnotherContainer(["Could not find tag for codec opus in stream #1"])).toBe(true);
    expect(needsAnotherContainer(["fine"])).toBe(false);
    expect(failureFromYtdlp("HTTP Error 429: Too Many Requests").code).toBe("http_429");
    expect(failureFromYtdlp("This video is DRM protected").code).toBe("drm");
    expect(failureFromYtdlp("Unsupported URL: https://x.test").code).toBe("no_stream");
    expect(failureFromYtdlp("boom").code).toBe("tool_failed_ytdlp");
  });

  it("yt-dlp's progress lines are read, and anything else is not", () => {
    expect(parseYtdlpProgress("DRIFT 1500 3000 NA")).toEqual([1500, 3000]);
    expect(parseYtdlpProgress("DRIFT 1500 NA 4000")).toEqual([1500, 4000]);
    expect(parseYtdlpProgress("DRIFT NA NA NA")).toBeNull();
    expect(parseYtdlpProgress("[download] 50%")).toBeNull();
  });
});

describe("file names", () => {
  it("a name is made safe", () => {
    expect(sanitizeFileName('a<b>c:d"e/f\\g|h?i*j')).toBe("a b c d e f g h i j");
    expect(sanitizeFileName("CON")).toBe("video");
    expect(sanitizeFileName("nul.txt")).toBe("video");
    expect(sanitizeFileName("  ..  ")).toBe("video");
    expect([...sanitizeFileName("x".repeat(500))]).toHaveLength(120);
  });

  it("the title names the file, else the last part of the address; a stream is always mp4", () => {
    expect(fileNameFor("My: Clip", "https://c.test/v.webm", "direct", "video/webm")).toBe("My Clip.webm");
    expect(fileNameFor(null, "https://c.test/dir/Big%20Buck.mkv", "direct", "")).toBe("Big Buck.mkv");
    expect(fileNameFor(null, "https://c.test/stream", "direct", "video/quicktime")).toBe("stream.mov");
    expect(fileNameFor("t", "https://c.test/a.m3u8", "hls", "")).toBe("t.mp4");
    expect(fileNameFor(null, "https://c.test/", "page", "")).toBe("video.mp4");
  });
});

describe("tools", () => {
  it("a checksum is read for the named file only", () => {
    const hash = "66674953fe251b89f4d08c5f0e35e0728679bd67ab3d7d05c0562af101dd3e7a";
    const sums = `${"a".repeat(64)}  yt-dlp\n${hash}  yt-dlp.exe\n${"b".repeat(64)}  other.exe\n`;
    expect(expectedHash(sums, "yt-dlp.exe")).toBe(hash);
    expect(expectedHash(sums, "yt-dlp")).toBe("a".repeat(64));
    expect(expectedHash(sums, "missing.exe")).toBeNull();
    expect(expectedHash(`${"C".repeat(64)} *ffmpeg.zip`, "ffmpeg.zip")).toBe("c".repeat(64));
    expect(expectedHash("not-a-hash  yt-dlp", "yt-dlp")).toBeNull();
  });

  it("a tool is found in the tools folder, and not otherwise", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drift-tools-"));
    dirs.push(dir);
    const tools = new Tools(dir);
    const exe = process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp";
    const before = tools.find("ytdlp");
    fs.writeFileSync(path.join(dir, exe), "x");
    expect(tools.find("ytdlp")).toBe(path.join(dir, exe));
    expect(before === null || before !== path.join(dir, exe)).toBe(true);
  });
});

describe("following a stream's redirects", () => {
  const recorder = (routes: Record<string, { status: number; location?: string }>) => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const impl = (async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, headers: init.headers });
      const r = routes[url] ?? { status: 200 };
      return new Response(r.status === 200 ? "ok" : null, { status: r.status, headers: r.location ? { location: r.location } : {} });
    }) as unknown as typeof fetch;
    return { seen, impl };
  };
  const page = new Headers("https://video.test/watch", null, "session=secret", "https://video.test/watch");

  it("sends the page's cookie only to its own site, not to where it is redirected", async () => {
    const { seen, impl } = recorder({ "https://video.test/m.m3u8": { status: 302, location: "https://evil.test/m.m3u8" } });
    const res = await fetchFollowing("https://video.test/m.m3u8", page, {}, new AbortController().signal, impl);
    expect(res.status).toBe(200);
    expect(seen.map((s) => s.url)).toEqual(["https://video.test/m.m3u8", "https://evil.test/m.m3u8"]);
    expect(seen[0].headers.Cookie).toBe("session=secret");
    expect(seen[1].headers.Cookie).toBeUndefined();
  });

  it("refuses a redirect into the local network or to another scheme", async () => {
    const local = recorder({ "https://video.test/a": { status: 301, location: "http://192.168.0.1/admin" } });
    await expect(fetchFollowing("https://video.test/a", page, {}, new AbortController().signal, local.impl)).rejects.toMatchObject({ code: "no_stream" });
    expect(local.seen).toHaveLength(1);
    const file = recorder({ "https://video.test/b": { status: 302, location: "file:///C:/Windows/win.ini" } });
    await expect(fetchFollowing("https://video.test/b", page, {}, new AbortController().signal, file.impl)).rejects.toMatchObject({ code: "no_stream" });
  });
});

describe("what a media playlist makes its reader fetch", () => {
  it("lists segments on every host, the key and the init section", () => {
    const text = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXT-X-KEY:METHOD=AES-128,URI="https://keys.test/k"\n#EXTINF:4,\nseg1.ts\n#EXTINF:4,\nhttps://cdn.other.test/seg2.ts\n#EXT-X-ENDLIST';
    const urls = hlsAddresses(text, "https://video.test/v/index.m3u8");
    expect(urls).toEqual(expect.arrayContaining(["https://video.test/v/seg1.ts", "https://cdn.other.test/seg2.ts", "https://video.test/v/init.mp4", "https://keys.test/k"]));
    const page = new Headers("https://video.test/", null, "session=secret", "https://video.test/");
    expect(urls!.every((u) => page.cookieFor(u) !== null)).toBe(false);
    expect(hlsAddresses("not a playlist", "https://video.test/")).toBeNull();
  });
});
