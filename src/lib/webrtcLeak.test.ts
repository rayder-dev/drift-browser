import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

const SOURCE = resolve("electron/main/injected/webrtc.inject.js");

function leakFilterScript(enabled = true): string {
  return readFileSync(SOURCE, "utf8").replace("__INITIAL_ENABLED__", String(enabled)).replace("__CONTROL_TOKEN__", JSON.stringify(TOKEN));
}

const TOKEN = "test-token";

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
  emitCandidate(candidate: string | null): void;
}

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
      const dispatched = new Event("icecandidate") as Event & FakeEvent;
      dispatched.candidate = payload;
      this.dispatchEvent(dispatched);
    }
  }
  return PC as unknown as new () => FakePeerConnection;
}

interface LeakFilterApi {
  setEnabled(value: boolean, token?: string): void;
  isEnabled(): boolean;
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

  describe("what a page can reach", () => {
    it("has no way to exempt its own connections from the filter", () => {
      expect("claimExempt" in api).toBe(false);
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
      api.setEnabled(true, TOKEN);
      const pc = new PC();
      const seen = observedCandidates(pc);
      pc.emitCandidate(HOST);

      expect(seen.viaProperty).toEqual([]);
      expect((await pc.createOffer()).sdp).not.toContain("typ host");
    });
  });
});
