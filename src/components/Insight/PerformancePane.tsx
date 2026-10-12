import { MouseEvent as ReactMouseEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronRight, Circle, RefreshCw, RotateCw, Square, Trash2 } from "lucide-react";
import { t, N_ } from "../../i18n";
import { useSignal } from "./cdp";
import { formatBytes, formatMs, locationLabel } from "./format";
import type { Payload } from "./protocol";
import type { DevtoolsSession } from "./session";
import { Column, cx, DataGrid, Empty, Filter, Select, SubTabs, ToolButton, Toolbar, ToolSep, useSize } from "./ui";
import s from "./DevTools.module.css";

// ---- small charts --------------------------------------------------------------------

function Sparkline({ values, max }: { values: number[]; max?: number }) {
  const top = Math.max(max ?? 0, ...values, 1e-9);
  const points = values.map((v, i) => `${(i / Math.max(values.length - 1, 1)) * 100},${30 - (v / top) * 28}`).join(" ");
  return (
    <svg className={s.sparkline} viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden>
      {values.length > 1 && <polyline points={points} />}
    </svg>
  );
}

// ---- Performance monitor ---------------------------------------------------------------

const MONITOR = [
  { id: "cpu", label: N_("CPU usage"), format: (v: number) => `${v.toFixed(1)}%`, max: 100 },
  { id: "heap", label: N_("JS heap size"), format: (v: number) => formatBytes(v) },
  { id: "nodes", label: N_("DOM nodes"), format: (v: number) => Math.round(v).toLocaleString() },
  { id: "listeners", label: N_("JS event listeners"), format: (v: number) => Math.round(v).toLocaleString() },
  { id: "documents", label: N_("Documents"), format: (v: number) => String(Math.round(v)) },
  { id: "frames", label: N_("Document frames"), format: (v: number) => String(Math.round(v)) },
  { id: "layouts", label: N_("Layouts / sec"), format: (v: number) => v.toFixed(1) },
  { id: "styles", label: N_("Style recalcs / sec"), format: (v: number) => v.toFixed(1) },
] as const;

type MonitorId = (typeof MONITOR)[number]["id"];

function Monitor({ session, active }: { session: DevtoolsSession; active: boolean }) {
  const [series, setSeries] = useState<Record<MonitorId, number[]>>(() => Object.fromEntries(MONITOR.map((m) => [m.id, []])) as unknown as Record<MonitorId, number[]>);
  const last = useRef<Record<string, number> | null>(null);

  useEffect(() => {
    if (!active) return;
    let live = true;
    session.cdp.fire("Performance.enable", { timeDomain: "timeTicks" });
    const tick = async () => {
      try {
        const { metrics } = await session.cdp.send("Performance.getMetrics");
        if (!live) return;
        const m: Record<string, number> = Object.fromEntries((metrics as { name: string; value: number }[]).map((x) => [x.name, x.value]));
        const prev = last.current;
        last.current = m;
        if (!prev) return;
        const dt = Math.max(m.Timestamp - prev.Timestamp, 0.001);
        const sample: Record<MonitorId, number> = {
          cpu: Math.min(100, ((m.TaskDuration - prev.TaskDuration) / dt) * 100),
          heap: m.JSHeapUsedSize,
          nodes: m.Nodes,
          listeners: m.JSEventListeners,
          documents: m.Documents,
          frames: m.Frames,
          layouts: (m.LayoutCount - prev.LayoutCount) / dt,
          styles: (m.RecalcStyleCount - prev.RecalcStyleCount) / dt,
        };
        setSeries((old) => {
          const next = { ...old };
          for (const key of Object.keys(sample) as MonitorId[]) next[key] = [...old[key], sample[key]].slice(-60);
          return next;
        });
      } catch {
        /* the page went away */
      }
    };
    void tick();
    const timer = window.setInterval(tick, 1000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [active, session]);

  return (
    <div className={s.monitorGrid}>
      {MONITOR.map((m) => {
        const values = series[m.id];
        const current = values[values.length - 1];
        return (
          <div key={m.id} className={s.metricCard}>
            <div className={s.metricLabel}>{t(m.label)}</div>
            <div className={s.metricValue}>{current === undefined ? "–" : m.format(current)}</div>
            <Sparkline values={values} max={"max" in m ? m.max : undefined} />
          </div>
        );
      })}
    </div>
  );
}

// ---- CPU profile ----------------------------------------------------------------------------

interface ProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number; scriptId: string };
  children?: number[];
}

interface Profile {
  nodes: ProfileNode[];
  startTime: number;
  endTime: number;
  samples: number[];
  timeDeltas: number[];
}

interface Bar {
  depth: number;
  start: number;
  end: number;
  node: ProfileNode;
}

interface Analysed {
  duration: number;
  self: Map<number, number>;
  total: Map<number, number>;
  parent: Map<number, number>;
  nodes: Map<number, ProfileNode>;
  bars: Bar[];
  maxDepth: number;
}

const SYNTHETIC = new Set(["(root)", "(program)", "(idle)", "(garbage collector)"]);

/** Times per node and the flame chart's bars, in milliseconds from the
 * start of the recording. */
export function analyseProfile(profile: Profile): Analysed {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const self = new Map<number, number>();
  const times: number[] = [];
  let now = 0;
  for (let i = 0; i < profile.samples.length; i++) {
    now += profile.timeDeltas[i] ?? 0;
    times.push(now / 1000);
  }
  const end = (profile.endTime - profile.startTime) / 1000;
  const bars: Bar[] = [];
  let open: Bar[] = [];
  let maxDepth = 0;
  for (let i = 0; i < profile.samples.length; i++) {
    const at = times[i];
    const next = i + 1 < times.length ? times[i + 1] : end;
    const id = profile.samples[i];
    self.set(id, (self.get(id) ?? 0) + Math.max(0, next - at));
    const stack: ProfileNode[] = [];
    for (let n: number | undefined = id; n !== undefined; n = parent.get(n)) {
      const node = nodes.get(n);
      if (node && !SYNTHETIC.has(node.callFrame.functionName)) stack.unshift(node);
      else if (node && node.callFrame.functionName !== "(root)" && node.callFrame.functionName !== "(idle)" && n === id) stack.unshift(node);
    }
    let d = 0;
    while (d < stack.length && d < open.length && open[d].node.id === stack[d].id) {
      open[d].end = next;
      d++;
    }
    for (let k = d; k < open.length; k++) bars.push(open[k]);
    open = open.slice(0, d);
    for (let k = d; k < stack.length; k++) open.push({ depth: k, start: at, end: next, node: stack[k] });
    maxDepth = Math.max(maxDepth, stack.length);
  }
  bars.push(...open);
  const total = new Map<number, number>();
  const sum = (id: number): number => {
    const node = nodes.get(id)!;
    const value = (self.get(id) ?? 0) + (node.children ?? []).reduce((n, c) => n + sum(c), 0);
    total.set(id, value);
    return value;
  };
  const root = profile.nodes.find((n) => !parent.has(n.id));
  if (root) sum(root.id);
  return { duration: end, self, total, parent, nodes, bars, maxDepth };
}

function colorFor(url: string, name: string): string {
  if (name === "(garbage collector)") return "hsl(30 60% 60%)";
  if (name === "(program)") return "hsl(220 10% 62%)";
  let hash = 0;
  for (const c of url || name) hash = (hash * 31 + c.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 55% 62%)`;
}

function FlameChart({ data, onOpen }: { data: Analysed; onOpen: (node: ProfileNode) => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const { width, height } = useSize(box);
  const [view, setView] = useState({ start: 0, end: Math.max(data.duration, 1) });
  const [hover, setHover] = useState<{ bar: Bar; x: number; y: number } | null>(null);
  const ROW = 17;

  useEffect(() => setView({ start: 0, end: Math.max(data.duration, 1) }), [data]);

  useEffect(() => {
    const el = canvas.current;
    if (!el || width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = width * dpr;
    el.height = height * dpr;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);
    const scale = width / (view.end - view.start);
    ctx.font = "11px sans-serif";
    ctx.textBaseline = "middle";
    for (const bar of data.bars) {
      if (bar.end < view.start || bar.start > view.end) continue;
      const x = (bar.start - view.start) * scale;
      const w = Math.max(1, (bar.end - bar.start) * scale);
      const y = bar.depth * ROW;
      if (y > height) continue;
      ctx.fillStyle = colorFor(bar.node.callFrame.url, bar.node.callFrame.functionName);
      ctx.fillRect(x, y, w - 0.5, ROW - 1);
      if (w > 30) {
        ctx.fillStyle = "#1b1e24";
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w - 2, ROW);
        ctx.clip();
        ctx.fillText(bar.node.callFrame.functionName || t("(anonymous)"), Math.max(x, 0) + 3, y + ROW / 2);
        ctx.restore();
      }
    }
  }, [data, view, width, height]);

  const barAt = (e: ReactMouseEvent): Bar | null => {
    const rect = canvas.current!.getBoundingClientRect();
    const time = view.start + ((e.clientX - rect.left) / rect.width) * (view.end - view.start);
    const depth = Math.floor((e.clientY - rect.top) / ROW);
    return data.bars.find((b) => b.depth === depth && b.start <= time && b.end >= time) ?? null;
  };

  return (
    <div
      ref={box}
      className={s.flame}
      onWheel={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const at = view.start + ((e.clientX - rect.left) / rect.width) * (view.end - view.start);
        const factor = e.deltaY > 0 ? 1.25 : 0.8;
        const start = Math.max(0, at - (at - view.start) * factor);
        const end = Math.min(Math.max(data.duration, 1), at + (view.end - at) * factor);
        if (end - start > 0.05) setView({ start, end });
      }}
    >
      <canvas
        ref={canvas}
        style={{ width, height }}
        onMouseMove={(e) => {
          const bar = barAt(e);
          setHover(bar ? { bar, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY } : null);
          if (e.buttons === 1) {
            const span = view.end - view.start;
            const shift = (-e.movementX / width) * span;
            const start = Math.max(0, Math.min(Math.max(data.duration, 1) - span, view.start + shift));
            setView({ start, end: start + span });
          }
        }}
        onMouseLeave={() => setHover(null)}
        onDoubleClick={(e) => {
          const bar = barAt(e);
          if (bar) onOpen(bar.node);
        }}
      />
      {hover && (
        <div className={s.flameTip} style={{ left: Math.min(hover.x + 12, width - 220), top: hover.y + 14 }}>
          <b>{formatMs(hover.bar.end - hover.bar.start)}</b> {hover.bar.node.callFrame.functionName || t("(anonymous)")}
          <div className={s.dim}>{locationLabel(hover.bar.node.callFrame.url, hover.bar.node.callFrame.lineNumber)}</div>
        </div>
      )}
    </div>
  );
}

interface FunctionRow {
  key: string;
  name: string;
  node: ProfileNode;
  self: number;
  total: number;
}

function bottomUp(data: Analysed): FunctionRow[] {
  const rows = new Map<string, FunctionRow>();
  for (const node of data.nodes.values()) {
    const f = node.callFrame;
    if (f.functionName === "(root)") continue;
    const key = `${f.functionName}|${f.url}|${f.lineNumber}|${f.columnNumber}`;
    const row = rows.get(key) ?? { key, name: f.functionName || t("(anonymous)"), node, self: 0, total: 0 };
    row.self += data.self.get(node.id) ?? 0;
    // A recursive function's inner calls are inside its outer one already.
    let nested = false;
    for (let p = data.parent.get(node.id); p !== undefined; p = data.parent.get(p)) {
      const pf = data.nodes.get(p)!.callFrame;
      if (pf.functionName === f.functionName && pf.url === f.url && pf.lineNumber === f.lineNumber) {
        nested = true;
        break;
      }
    }
    if (!nested) row.total += data.total.get(node.id) ?? 0;
    rows.set(key, row);
  }
  return [...rows.values()].filter((r) => r.total > 0 || r.self > 0).sort((a, b) => b.self - a.self);
}

function CallTree({ data, onOpen }: { data: Analysed; onOpen: (node: ProfileNode) => void }) {
  const root = [...data.nodes.values()].find((n) => !data.parent.has(n.id));
  const [open, setOpen] = useState<Set<number>>(() => new Set(root ? [root.id] : []));
  if (!root) return null;
  const rows: ReactNode[] = [];
  const visit = (id: number, depth: number) => {
    const node = data.nodes.get(id)!;
    const total = data.total.get(id) ?? 0;
    if (total <= 0) return;
    const kids = (node.children ?? []).filter((c) => (data.total.get(c) ?? 0) > 0).sort((a, b) => (data.total.get(b) ?? 0) - (data.total.get(a) ?? 0));
    rows.push(
      <div key={id} className={s.treeRow}>
        <span className={s.treeNum}>{formatMs(data.self.get(id) ?? 0)}</span>
        <span className={s.treeNum}>{formatMs(total)}</span>
        <span className={s.treeNum}>{((total / Math.max(data.duration, 1e-9)) * 100).toFixed(1)}%</span>
        <span className={s.treeName} style={{ paddingLeft: depth * 12 }}>
          {kids.length > 0 ? (
            <button type="button" className={s.domTwisty} onClick={() => setOpen((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; })}>
              <ChevronRight size={11} className={cx(s.objToggle, open.has(id) && s.objToggleOpen)} />
            </button>
          ) : (
            <span className={s.domTwisty} />
          )}
          {node.callFrame.functionName || t("(anonymous)")}
          {node.callFrame.url && (
            <button type="button" className={s.link} onClick={() => onOpen(node)}>
              {locationLabel(node.callFrame.url, node.callFrame.lineNumber)}
            </button>
          )}
        </span>
      </div>,
    );
    if (open.has(id)) kids.forEach((c) => visit(c, depth + 1));
  };
  visit(root.id, 0);
  return (
    <div className={s.callTree}>
      <div className={cx(s.treeRow, s.treeHead)}>
        <span>{t("Self time")}</span>
        <span>{t("Total time")}</span>
        <span>%</span>
        <span>{t("Function")}</span>
      </div>
      {rows}
    </div>
  );
}

function CpuProfiler({ session }: { session: DevtoolsSession }) {
  useSignal(session.emulation.changed);
  const [recording, setRecording] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [view, setView] = useState<"flame" | "bottomUp" | "tree">("flame");
  const [error, setError] = useState("");
  const data = useMemo(() => (profile ? analyseProfile(profile) : null), [profile]);
  const rows = useMemo(() => (data ? bottomUp(data) : []), [data]);

  async function start(reload: boolean) {
    setError("");
    try {
      await session.cdp.send("Profiler.enable");
      await session.cdp.send("Profiler.setSamplingInterval", { interval: 100 });
      await session.cdp.send("Profiler.start");
      setRecording(true);
      if (reload) session.cdp.fire("Page.reload");
    } catch (e) {
      setError(String(e));
    }
  }

  async function stop() {
    try {
      const { profile } = await session.cdp.send("Profiler.stop");
      setProfile(profile);
    } catch (e) {
      setError(String(e));
    }
    setRecording(false);
  }

  const open = (node: ProfileNode) => session.showLocation(node.callFrame.scriptId, node.callFrame.url, node.callFrame.lineNumber, node.callFrame.columnNumber);
  const columns: Column<FunctionRow>[] = [
    { id: "self", label: t("Self time"), width: "90px", align: "right", render: (r) => formatMs(r.self), sort: (a, b) => a.self - b.self },
    { id: "total", label: t("Total time"), width: "90px", align: "right", render: (r) => formatMs(r.total), sort: (a, b) => a.total - b.total },
    {
      id: "name",
      label: t("Function"),
      width: "1fr",
      render: (r) => (
        <>
          {r.name}{" "}
          {r.node.callFrame.url && (
            <button type="button" className={s.link} onClick={() => open(r.node)}>
              {locationLabel(r.node.callFrame.url, r.node.callFrame.lineNumber)}
            </button>
          )}
        </>
      ),
    },
  ];

  return (
    <div className={s.profiler}>
      <Toolbar>
        {recording ? (
          <ToolButton icon={Square} title={t("Stop")} label={t("Stop")} active tone="record" onClick={() => void stop()} />
        ) : (
          <>
            <ToolButton icon={Circle} title={t("Record")} label={t("Record")} onClick={() => void start(false)} />
            <ToolButton icon={RotateCw} title={t("Record and reload")} label={t("Record and reload")} onClick={() => void start(true)} />
          </>
        )}
        <ToolSep />
        <Select
          title={t("CPU throttling")}
          value={session.emulation.rendering.cpuThrottle}
          onChange={(rate) => session.emulation.setRendering({ cpuThrottle: rate })}
          options={[
            { value: 1, label: t("No CPU throttling") },
            { value: 4, label: t("4× slowdown") },
            { value: 6, label: t("6× slowdown") },
            { value: 20, label: t("20× slowdown") },
          ]}
        />
        {data && (
          <>
            <ToolSep />
            <SubTabs
              value={view}
              onChange={setView}
              tabs={[
                { id: "flame", label: t("Flame chart") },
                { id: "bottomUp", label: t("Bottom-up") },
                { id: "tree", label: t("Call tree") },
              ]}
            />
            <span className={s.dim}>{formatMs(data.duration)}</span>
          </>
        )}
      </Toolbar>
      {error && <div className={s.notice}>{error}</div>}
      {recording && <Empty>{t("Recording… Do what you want to measure on the page, then press Stop.")}</Empty>}
      {!recording && !data && <Empty>{t("Record a CPU profile to see where the page spends its time.")}</Empty>}
      {!recording && data && view === "flame" && <FlameChart data={data} onOpen={open} />}
      {!recording && data && view === "bottomUp" && <DataGrid columns={columns} rows={rows} rowKey={(r) => r.key} />}
      {!recording && data && view === "tree" && <CallTree data={data} onOpen={open} />}
    </div>
  );
}

// ---- Web Vitals ------------------------------------------------------------------------------

const VITALS_SCRIPT = `(async function(){
  function read(type, extra){return new Promise(function(resolve){try{var o=new PerformanceObserver(function(l){resolve(l.getEntries());o.disconnect();});o.observe(Object.assign({type:type,buffered:true},extra||{}));setTimeout(function(){try{o.disconnect()}catch(e){}resolve([]);},400);}catch(e){resolve([]);}});}
  var r=await Promise.all([read('largest-contentful-paint'),read('layout-shift'),read('event',{durationThreshold:16}),read('paint')]);
  var lcp=r[0][r[0].length-1];
  var cls=0,win=0,first=0,last=0;
  r[1].forEach(function(e){if(e.hadRecentInput)return;if(win&&e.startTime-last<1000&&e.startTime-first<5000){win+=e.value;}else{win=e.value;first=e.startTime;}last=e.startTime;cls=Math.max(cls,win);});
  var inp=0,inpName='';r[2].forEach(function(e){if(e.interactionId&&e.duration>inp){inp=e.duration;inpName=e.name;}});
  var fcp=r[3].filter(function(e){return e.name==='first-contentful-paint'})[0];
  var nav=performance.getEntriesByType('navigation')[0];
  function el(n){if(!n)return '';var s=n.nodeName.toLowerCase();if(n.id)s+='#'+n.id;if(n.className&&typeof n.className==='string')s+='.'+n.className.trim().split(/\\s+/).slice(0,2).join('.');return s;}
  function seg(a,b){return nav&&b>a?Math.round(b-a):0}
  return JSON.stringify({
    lcp:lcp?lcp.startTime:null,lcpElement:lcp?el(lcp.element):'',cls:r[1].length?cls:0,inp:inp||null,inpEvent:inpName,
    fcp:fcp?fcp.startTime:null,ttfb:nav?nav.responseStart:null,
    timing:nav?{dns:seg(nav.domainLookupStart,nav.domainLookupEnd),connect:seg(nav.connectStart,nav.connectEnd),request:seg(nav.requestStart,nav.responseStart),response:seg(nav.responseStart,nav.responseEnd),dom:seg(nav.responseEnd,nav.domContentLoadedEventEnd),load:seg(nav.domContentLoadedEventEnd,nav.loadEventEnd),total:Math.round(nav.duration)}:null
  });
})()`;

const VITALS = [
  { id: "lcp", label: N_("Largest Contentful Paint (LCP)"), good: 2500, poor: 4000, unit: "ms" },
  { id: "cls", label: N_("Cumulative Layout Shift (CLS)"), good: 0.1, poor: 0.25, unit: "" },
  { id: "inp", label: N_("Interaction to Next Paint (INP)"), good: 200, poor: 500, unit: "ms" },
  { id: "fcp", label: N_("First Contentful Paint (FCP)"), good: 1800, poor: 3000, unit: "ms" },
  { id: "ttfb", label: N_("Time to First Byte (TTFB)"), good: 800, poor: 1800, unit: "ms" },
] as const;

function WebVitals({ session, active }: { session: DevtoolsSession; active: boolean }) {
  const [vitals, setVitals] = useState<Payload | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!active) return;
    let live = true;
    session.cdp
      .send("Runtime.evaluate", { expression: VITALS_SCRIPT, awaitPromise: true, returnByValue: true, silent: true })
      .then(({ result }) => live && setVitals(JSON.parse(String(result.value))))
      .catch(() => live && setVitals({}));
    return () => {
      live = false;
    };
  }, [session, active, nonce, session.url]);

  if (!vitals) return <Empty>{t("Loading…")}</Empty>;
  const timing = vitals.timing as Record<string, number> | null;
  const segments = timing
    ? [
        ["DNS", timing.dns],
        [t("Connect"), timing.connect],
        [t("Request"), timing.request],
        [t("Response"), timing.response],
        [t("DOM processing"), timing.dom],
        [t("Load"), timing.load],
      ]
    : [];
  return (
    <div className={s.vitals}>
      <Toolbar>
        <ToolButton icon={RefreshCw} title={t("Refresh")} label={t("Refresh")} onClick={() => setNonce((n) => n + 1)} />
        <span className={s.dim}>{t("Measured on this page as you use it. Interact with the page to get INP.")}</span>
      </Toolbar>
      <div className={s.monitorGrid}>
        {VITALS.map((v) => {
          const value = vitals[v.id] as number | null | undefined;
          const rating = value == null ? "" : value <= v.good ? s.good : value <= v.poor ? s.fair : s.poor;
          const detail = v.id === "lcp" ? vitals.lcpElement : v.id === "inp" ? vitals.inpEvent : "";
          return (
            <div key={v.id} className={s.metricCard}>
              <div className={s.metricLabel}>{v.label}</div>
              <div className={cx(s.metricValue, rating)}>{value == null ? "–" : v.unit === "ms" ? formatMs(value) : value.toFixed(3)}</div>
              {detail && <div className={s.dim}>{detail}</div>}
            </div>
          );
        })}
      </div>
      {timing && (
        <div className={s.appSection}>
          <h4 className={s.appSubtitle}>{t("Page load: {0}", { 0: formatMs(timing.total) })}</h4>
          {segments.map(([label, value]) => (
            <div key={label} className={s.timingRow}>
              <span className={s.kvKey}>{label}</span>
              <span className={s.timingTrack}>
                <span className={s.timingBar} style={{ width: `${Math.max(0.5, (Number(value) / Math.max(timing.total, 1)) * 100)}%` }} />
              </span>
              <span className={s.timingValue}>{formatMs(Number(value))}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function PerformancePane({ session, active }: { session: DevtoolsSession; active: boolean }) {
  const [tab, setTab] = useState<"monitor" | "profile" | "vitals">("vitals");
  return (
    <div className={s.performance}>
      <SubTabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "vitals", label: t("Web Vitals") },
          { id: "profile", label: t("CPU profile") },
          { id: "monitor", label: t("Performance monitor") },
        ]}
      />
      <div className={s.fill}>
        {tab === "monitor" && <Monitor session={session} active={active} />}
        {tab === "profile" && <CpuProfiler session={session} />}
        {tab === "vitals" && <WebVitals session={session} active={active} />}
      </div>
    </div>
  );
}

// ---- Memory ---------------------------------------------------------------------------------

interface HeapClass {
  name: string;
  count: number;
  selfSize: number;
  retainedSize: number;
  objects: { id: number; name: string; selfSize: number; retainedSize: number }[];
}

interface HeapSummary {
  totalSize: number;
  nodeCount: number;
  classes: HeapClass[];
  statistics: Record<string, number>;
}

interface Snapshot {
  id: number;
  title: string;
  summary: HeapSummary;
}

const STATISTICS = [
  { id: "code", label: N_("Code") },
  { id: "strings", label: N_("Strings") },
  { id: "jsArrays", label: N_("JS arrays") },
  { id: "typedArrays", label: N_("Typed arrays") },
  { id: "system", label: N_("System objects") },
  { id: "other", label: N_("Other") },
];

function SnapshotView({ snapshot, base }: { snapshot: Snapshot; base?: Snapshot }) {
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const total = snapshot.summary.totalSize;
  const baseByName = new Map((base?.summary.classes ?? []).map((c) => [c.name, c]));
  const classes = snapshot.summary.classes.filter((c) => !filter || c.name.toLowerCase().includes(filter.toLowerCase()));
  const pct = (n: number) => `${((n / Math.max(total, 1)) * 100).toFixed(0)}%`;
  return (
    <div className={s.snapshot}>
      <div className={s.heapStats}>
        <span>
          {t("Total: {0}", { 0: formatBytes(total) })} · {t("{0} objects", { 0: snapshot.summary.nodeCount.toLocaleString() })}
        </span>
        <div className={s.statBar}>
          {STATISTICS.map((stat, i) => (
            <span key={stat.id} className={s[`stat${i}`]} style={{ width: pct(snapshot.summary.statistics[stat.id] ?? 0) }} title={`${t(stat.label)}: ${formatBytes(snapshot.summary.statistics[stat.id] ?? 0)}`} />
          ))}
        </div>
        <div className={s.statLegend}>
          {STATISTICS.map((stat, i) => (
            <span key={stat.id}>
              <span className={cx(s.legendDot, s[`stat${i}`])} />
              {t(stat.label)} {formatBytes(snapshot.summary.statistics[stat.id] ?? 0)}
            </span>
          ))}
        </div>
      </div>
      <Toolbar>
        <Filter value={filter} onChange={setFilter} placeholder={t("Class filter")} />
      </Toolbar>
      <div className={s.callTree}>
        <div className={cx(s.heapRow, s.treeHead)}>
          <span>{t("Constructor")}</span>
          <span>{t("Count")}</span>
          <span>{t("Shallow size")}</span>
          <span>{t("Retained size")}</span>
          {base && <span>{t("Δ size")}</span>}
        </div>
        {classes.map((c) => {
          const was = baseByName.get(c.name);
          const isOpen = open.has(c.name);
          return (
            <div key={c.name}>
              <div className={s.heapRow}>
                <span className={s.treeName}>
                  <button
                    type="button"
                    className={s.domTwisty}
                    onClick={() => setOpen((prev) => { const next = new Set(prev); if (next.has(c.name)) next.delete(c.name); else next.add(c.name); return next; })}
                  >
                    <ChevronRight size={11} className={cx(s.objToggle, isOpen && s.objToggleOpen)} />
                  </button>
                  {c.name} <span className={s.dim}>×{c.count.toLocaleString()}</span>
                </span>
                <span className={s.treeNum}>{c.count.toLocaleString()}</span>
                <span className={s.treeNum}>
                  {formatBytes(c.selfSize)} <span className={s.dim}>{pct(c.selfSize)}</span>
                </span>
                <span className={s.treeNum}>
                  {formatBytes(c.retainedSize)} <span className={s.dim}>{pct(c.retainedSize)}</span>
                </span>
                {base && (
                  <span className={cx(s.treeNum, (c.selfSize - (was?.selfSize ?? 0)) > 0 ? s.poor : s.good)}>
                    {(c.selfSize - (was?.selfSize ?? 0) >= 0 ? "+" : "") + formatBytes(c.selfSize - (was?.selfSize ?? 0))}
                  </span>
                )}
              </div>
              {isOpen &&
                c.objects.map((o) => (
                  <div key={o.id} className={cx(s.heapRow, s.heapObject)}>
                    <span className={s.treeName}>
                      {o.name || c.name} <span className={s.dim}>@{o.id}</span>
                    </span>
                    <span />
                    <span className={s.treeNum}>{formatBytes(o.selfSize)}</span>
                    <span className={s.treeNum}>{formatBytes(o.retainedSize)}</span>
                    {base && <span />}
                  </div>
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface SamplingNode {
  callFrame: ProfileNode["callFrame"];
  selfSize: number;
  children: SamplingNode[];
}

export function MemoryPane({ session, active }: { session: DevtoolsSession; active: boolean }) {
  const [heap, setHeap] = useState<number[]>([]);
  const [used, setUsed] = useState<{ used: number; total: number } | null>(null);
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [compare, setCompare] = useState<number | "none">("none");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [sampling, setSampling] = useState(false);
  const [allocations, setAllocations] = useState<FunctionRow[] | null>(null);

  useEffect(() => {
    if (!active) return;
    let live = true;
    const tick = async () => {
      try {
        const { usedSize, totalSize } = await session.cdp.send("Runtime.getHeapUsage");
        if (!live) return;
        setUsed({ used: usedSize, total: totalSize });
        setHeap((prev) => [...prev, usedSize].slice(-60));
      } catch {
        /* the page went away */
      }
    };
    void tick();
    const timer = window.setInterval(tick, 2000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [active, session]);

  async function takeSnapshot() {
    setBusy(t("Taking heap snapshot…"));
    setError("");
    try {
      const summary = await invoke<HeapSummary>("insight_heap_snapshot", { id: session.tabId });
      const id = (snapshots[snapshots.length - 1]?.id ?? 0) + 1;
      setSnapshots((prev) => [...prev, { id, title: t("Snapshot {0}", { 0: id }), summary }]);
      setSelected(id);
      setAllocations(null);
    } catch (e) {
      setError(String(e));
    }
    setBusy("");
  }

  async function toggleSampling() {
    if (!sampling) {
      await session.cdp.send("HeapProfiler.enable").catch(() => {});
      await session.cdp.send("HeapProfiler.startSampling", { samplingInterval: 16384 }).catch((e) => setError(String(e)));
      setSampling(true);
      return;
    }
    try {
      const { profile } = await session.cdp.send("HeapProfiler.stopSampling");
      const rows = new Map<string, FunctionRow>();
      const visit = (node: SamplingNode, chain: Set<string>): number => {
        const f = node.callFrame;
        const key = `${f.functionName}|${f.url}|${f.lineNumber}`;
        const row = rows.get(key) ?? { key, name: f.functionName || t("(anonymous)"), node: { id: 0, callFrame: f }, self: 0, total: 0 };
        row.self += node.selfSize;
        rows.set(key, row);
        const subtotal: number = node.selfSize + node.children.reduce((n, c) => n + visit(c, new Set([...chain, key])), 0);
        if (!chain.has(key)) row.total += subtotal;
        return subtotal;
      };
      visit(profile.head, new Set());
      setAllocations([...rows.values()].filter((r) => r.self > 0 || r.total > 0).sort((a, b) => b.self - a.self));
      setSelected(null);
    } catch (e) {
      setError(String(e));
    }
    setSampling(false);
  }

  const snapshot = snapshots.find((x) => x.id === selected);
  const base = compare === "none" ? undefined : snapshots.find((x) => x.id === compare);
  const allocationColumns: Column<FunctionRow>[] = [
    { id: "self", label: t("Self size"), width: "100px", align: "right", render: (r) => formatBytes(r.self), sort: (a, b) => a.self - b.self },
    { id: "total", label: t("Total size"), width: "100px", align: "right", render: (r) => formatBytes(r.total), sort: (a, b) => a.total - b.total },
    {
      id: "fn",
      label: t("Function"),
      width: "1fr",
      render: (r) => (
        <>
          {r.name}{" "}
          {r.node.callFrame.url && (
            <button type="button" className={s.link} onClick={() => session.showLocation(r.node.callFrame.scriptId, r.node.callFrame.url, r.node.callFrame.lineNumber, r.node.callFrame.columnNumber)}>
              {locationLabel(r.node.callFrame.url, r.node.callFrame.lineNumber)}
            </button>
          )}
        </>
      ),
    },
  ];

  return (
    <div className={s.memory}>
      <Toolbar>
        <ToolButton icon={Circle} title={t("Take heap snapshot")} label={t("Take heap snapshot")} disabled={Boolean(busy)} onClick={() => void takeSnapshot()} />
        <ToolButton
          icon={sampling ? Square : Circle}
          tone="record"
          active={sampling}
          title={sampling ? t("Stop allocation sampling") : t("Start allocation sampling")}
          label={sampling ? t("Stop sampling") : t("Allocation sampling")}
          onClick={() => void toggleSampling()}
        />
        <ToolButton icon={Trash2} title={t("Collect garbage")} label={t("Collect garbage")} onClick={() => session.cdp.fire("HeapProfiler.collectGarbage")} />
        <ToolSep />
        {used && (
          <span className={s.heapNow}>
            {t("JS heap: {0} of {1}", { 0: formatBytes(used.used), 1: formatBytes(used.total) })}
            <Sparkline values={heap} />
          </span>
        )}
      </Toolbar>
      {error && <div className={s.notice}>{error}</div>}
      {busy && <Empty>{busy}</Empty>}
      <div className={s.memoryBody}>
        {snapshots.length > 0 && (
          <div className={s.snapshotList}>
            {snapshots.map((x) => (
              <div key={x.id} className={cx(s.snapshotItem, selected === x.id && s.navItemActive)}>
                <button type="button" className={s.fileTabLabel} onClick={() => { setSelected(x.id); setAllocations(null); }}>
                  {x.title}
                  <span className={s.dim}>{formatBytes(x.summary.totalSize)}</span>
                </button>
                <button type="button" className={s.rowRemove} title={t("Delete")} onClick={() => setSnapshots((prev) => prev.filter((p) => p.id !== x.id))}>
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        <div className={s.fill}>
          {snapshot && (
            <>
              {snapshots.length > 1 && (
                <Toolbar>
                  <Select
                    title={t("Compare with")}
                    value={compare}
                    onChange={setCompare}
                    options={[{ value: "none" as const, label: t("Summary") }, ...snapshots.filter((x) => x.id !== snapshot.id).map((x) => ({ value: x.id, label: t("Compared to {0}", { 0: x.title }) }))]}
                  />
                </Toolbar>
              )}
              <SnapshotView snapshot={snapshot} base={base} />
            </>
          )}
          {!snapshot && allocations && <DataGrid columns={allocationColumns} rows={allocations} rowKey={(r) => r.key} />}
          {!snapshot && !allocations && !busy && (
            <Empty>
              {sampling
                ? t("Sampling allocations… Use the page, then stop to see which functions allocated memory.")
                : t("Take a heap snapshot to see what objects the page keeps in memory, or record allocation sampling to see which functions allocate it.")}
            </Empty>
          )}
        </div>
      </div>
    </div>
  );
}
