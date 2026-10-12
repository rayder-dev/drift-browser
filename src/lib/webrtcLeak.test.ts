/**
 * The WebRTC leak filter, exercised against a stand-in `RTCPeerConnection`.
 *
 * The script (`src-tauri/src/webrtc.rs`) patches the prototype of whatever
 * `RTCPeerConnection` the engine provides, so a fake one with the same shape
 * — the same accessors, the same promise-returning methods — is enough to
 * drive every path. The script is read out of the Rust source rather than
 * copied here, so what is tested is what actually ships.
 *
 * The cases that matter are the ones where a filter can look like it works
 * while the address still escapes: the SDP route when a page never uses
 * trickle ICE, `getStats()`, and the `c=` line that re-states the address
 * after the candidate lines have been cleaned. And the ones where the filter
 * itself breaks the page: swallowing the end-of-gathering sentinel, or
 * blocking the local connections Picture-in-Picture mirrors video over.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

const SOURCE = resolve("src-tauri/src/webrtc.rs");

/** The script as `webrtc::script(true)` would produce it. */
function leakFilterScript(enabled = true): string {
  const rust = readFileSync(SOURCE, "utf8");
  const start = rust.indexOf('const TEMPLATE: &str = r##"');
  const end = rust.indexOf('"##;', start);
  if (start === -1 || end === -1) throw new Error("the WebRTC script is not where this expects");
  const template = rust.slice(rust.indexOf('r##"', start) + 4, end);
  return template.replace("__INITIAL_ENABLED__", String(enabled));
}

const HOST = "candidate:1 1 udp 2122260223 192.168.1.24 51234 typ host generation 0";
const MDNS = "candidate:2 1 udp 2122260223 f4a1e0c2-9d3b.local 51235 typ host generation 0";
const SRFLX = "candidate:3 1 udp 1686052607 203.0.113.9 51234 typ srflx raddr 192.168.1.24 rport 51234";
const RELAY = "candidate:4 1 udp 41885439 198.51.100.7 3478 typ relay raddr 0.0.0.0 rport 0";

const SDP = [
  "v=0",
  "o=- 4611731400430051336 2 IN IP4 127.0.0.1",
  "s=-",
  "t=0 0",
  "m=audio 51234 UDP/TLS/RTP/SAVPF 111",
  "c=IN IP4 192.168.1.24",
  `a=${HOST}`,
  `a=${MDNS}`,
  `a=${SRFLX}`,
  `a=${RELAY}`,
  "a=end-of-candidates",
  "",
].join("\r\n");

type FakeEvent = { candidate: { candidate: string } | null };

interface FakePeerConnection extends EventTarget {
  sdp: string;
  stats: Array<Record<string, unknown>>;
  onicecandidate: ((event: FakeEvent) => void) | null;
  readonly localDescription: { type: string; sdp: string };
  createOffer(): Promise<{ type: string; sdp: string }>;
  createAnswer(): Promise<{ type: string; sdp: string }>;
  getStats(): Promise<Map<string, Record<string, unknown>>>;
  /** Fires what the engine would fire, down both delivery routes. */
  emitCandidate(candidate: string | null): void;
}

/**
 * A fresh minimal `RTCPeerConnection` class with the shape the script
 * patches: promise methods, `localDescription` and `onicecandidate`
 * accessors, `getStats`, and real EventTarget plumbing.
 *
 * Built per install rather than subclassed from one shared base, because the
 * script reads its accessors with `getOwnPropertyDescriptor` on exactly the
 * prototype it was handed — on a subclass they live one level up and would
 * be invisible, which is not how a real `RTCPeerConnection` is shaped.
 */
function makeFakeClass() {
  const handlers = new WeakMap<object, ((event: FakeEvent) => void) | null>();

  class PC extends EventTarget {
    sdp = SDP;
    stats: Array<Record<string, unknown>> = [];

    createOffer() {
      return Promise.resolve({ type: "offer", sdp: this.sdp });
    }
    createAnswer() {
      return Promise.resolve({ type: "answer", sdp: this.sdp });
    }
    get localDescription() {
      return { type: "offer", sdp: this.sdp };
    }
    get onicecandidate() {
      return handlers.get(this) ?? null;
    }
    set onicecandidate(handler) {
      handlers.set(this, handler);
    }
    getStats() {
      return Promise.resolve(new Map(this.stats.map((s, i) => [String(i), s])));
    }

    emitCandidate(candidate: string | null) {
      const payload = candidate === null ? null : { candidate };
      handlers.get(this)?.({ candidate: payload });
      // The addEventListener path wraps with the connection as `this`,
      // which only a real dispatch reproduces.
      const dispatched = new Event("icecandidate") as Event & FakeEvent;
      dispatched.candidate = payload;
      this.dispatchEvent(dispatched);
    }
  }
  return PC as unknown as new () => FakePeerConnection;
}

/**
 * Installs the script over a fresh fake class and a fresh `window`. A new
 * window each time because `__driftWebrtc` is deliberately non-configurable
 * — the page must not be able to delete or replace it — so it cannot be
 * cleaned off a shared global between tests.
 */
interface LeakFilterApi {
  setEnabled(value: boolean): void;
  isEnabled(): boolean;
  /** Returns the exemption function the first time only; null after. */
  claimExempt(): ((connection: object) => void) | null;
}

function install(enabled = true) {
  const PC = makeFakeClass();
  const win: Record<string, unknown> = {
    RTCPeerConnection: PC,
    RTCSessionDescription: undefined,
  };
  new Function("window", leakFilterScript(enabled))(win);
  return { PC, api: win.__driftWebrtc as LeakFilterApi };
}

/** Every candidate the page was allowed to see, by both routes. */
function observedCandidates(pc: FakePeerConnection) {
  const viaProperty: Array<string | null> = [];
  const viaListener: Array<string | null> = [];
  pc.onicecandidate = (event) => viaProperty.push(event.candidate?.candidate ?? null);
  pc.addEventListener("icecandidate", (event) =>
    viaListener.push((event as Event & FakeEvent).candidate?.candidate ?? null),
  );
  return { viaProperty, viaListener };
}

describe("WebRTC local-address leak filter", () => {
  let PC: ReturnType<typeof install>["PC"];
  let api: ReturnType<typeof install>["api"];
  beforeEach(() => {
    ({ PC, api } = install());
  });

  describe("trickled candidates", () => {
    it("drops host and mDNS candidates on both delivery routes", () => {
      const pc = new PC();
      const seen = observedCandidates(pc);
      [HOST, MDNS, SRFLX, RELAY].forEach((c) => pc.emitCandidate(c));

      expect(seen.viaProperty).toEqual([SRFLX, RELAY]);
      expect(seen.viaListener).toEqual([SRFLX, RELAY]);
    });

    it("still delivers the end-of-gathering sentinel", () => {
      // A page that waits for this before sending its offer never sends one
      // at all if the filter swallows it along with the host candidates.
      const pc = new PC();
      const seen = observedCandidates(pc);
      pc.emitCandidate(HOST);
      pc.emitCandidate(null);

      expect(seen.viaProperty).toEqual([null]);
      expect(seen.viaListener).toEqual([null]);
    });

    it("gives the page back its own handler, not the wrapper", () => {
      const pc = new PC();
      const handler = () => {};
      pc.onicecandidate = handler;
      expect(pc.onicecandidate).toBe(handler);
    });

    it("lets a page remove a listener it added", () => {
      const pc = new PC();
      const seen: string[] = [];
      const listener = (event: Event) =>
        seen.push((event as Event & FakeEvent).candidate!.candidate);
      pc.addEventListener("icecandidate", listener);
      pc.removeEventListener("icecandidate", listener);
      pc.emitCandidate(SRFLX);

      expect(seen).toEqual([]);
    });
  });

  describe("SDP", () => {
    it("strips host candidate lines from an offer but keeps the rest", async () => {
      const { sdp } = await new PC().createOffer();

      expect(sdp).not.toContain("192.168.1.24 51234");
      expect(sdp).not.toContain(".local");
      expect(sdp).toContain(`a=${SRFLX}`);
      expect(sdp).toContain(`a=${RELAY}`);
    });

    it("rewrites a connection line that re-states the private address", async () => {
      // The candidate lines are only half the leak: `c=` carries the
      // selected address once gathering settles.
      const { sdp } = await new PC().createOffer();

      expect(sdp).toContain("c=IN IP4 0.0.0.0");
      expect(sdp).not.toContain("c=IN IP4 192.168.1.24");
    });

    it("filters localDescription, the route a non-trickling page reads", async () => {
      expect(new PC().localDescription.sdp).not.toContain("typ host");
    });

    it("preserves CRLF line endings byte for byte", async () => {
      const { sdp } = await new PC().createOffer();

      expect(sdp.split("\n").every((line, i, all) => i === all.length - 1 || line.endsWith("\r")))
        .toBe(true);
      expect(sdp).not.toContain("\n\n");
    });

    it("leaves an SDP with nothing to hide untouched", async () => {
      const pc = new PC();
      pc.sdp = ["v=0", "s=-", `a=${RELAY}`, ""].join("\r\n");

      expect((await pc.createOffer()).sdp).toBe(pc.sdp);
    });
  });

  describe("getStats", () => {
    it("blanks the address on host candidate stats", async () => {
      const pc = new PC();
      pc.stats = [
        { type: "local-candidate", candidateType: "host", address: "192.168.1.24" },
        { type: "local-candidate", candidateType: "srflx", address: "203.0.113.9" },
      ];
      const report = await pc.getStats();
      const values = [...report.values()];

      expect(values[0].address).toBe("");
      expect(values[1].address).toBe("203.0.113.9");
    });
  });

  describe("the exemption Picture-in-Picture depends on", () => {
    it("is handed out exactly once, so a page script cannot claim it", () => {
      expect(typeof api.claimExempt()).toBe("function");
      expect(api.claimExempt()).toBeNull();
    });

    it("lets an exempted connection keep its host candidates", async () => {
      // PiP mirrors between two local documents with no ICE servers, so
      // `typ host` is every candidate it can ever gather.
      const exempt = api.claimExempt()!;
      const pc = new PC();
      exempt(pc);
      const seen = observedCandidates(pc);
      pc.emitCandidate(HOST);

      expect(seen.viaProperty).toEqual([HOST]);
      expect((await pc.createOffer()).sdp).toContain("typ host");
    });

    it("does not exempt any other connection", () => {
      const exempt = api.claimExempt()!;
      exempt(new PC());
      const other = new PC();
      const seen = observedCandidates(other);
      other.emitCandidate(HOST);

      expect(seen.viaProperty).toEqual([]);
    });
  });

  describe("the setting being off", () => {
    it("passes everything through untouched", async () => {
      ({ PC } = install(false));
      const pc = new PC();
      const seen = observedCandidates(pc);
      pc.emitCandidate(HOST);

      expect(seen.viaProperty).toEqual([HOST]);
      expect((await pc.createOffer()).sdp).toBe(SDP);
    });

    it("starts filtering as soon as Rust flips the flag on an open tab", async () => {
      ({ PC, api } = install(false));
      api.setEnabled(true);
      const pc = new PC();
      const seen = observedCandidates(pc);
      pc.emitCandidate(HOST);

      expect(seen.viaProperty).toEqual([]);
      expect((await pc.createOffer()).sdp).not.toContain("typ host");
    });
  });
});
