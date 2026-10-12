import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Ban, Braces, Circle, ClipboardCopy, X } from "lucide-react";
import { t } from "../../i18n";
import { createTab } from "../../lib/tauriApi";
import { useSignal } from "./cdp";
import { CodeView } from "./CodeView";
import { SourceLink } from "./ConsolePane";
import { asCurl, asFetch, asHar, asPowerShell, copyText, formatBytes, formatMs, urlName } from "./format";
import { JsonTree, parseJson } from "./JsonTree";
import { THROTTLING, TYPE_GROUPS, typeGroupOf, type NetRequest } from "./networkModel";
import { prettyPrint } from "./prettyPrint";
import type { DevtoolsSession } from "./session";
import { languageOf } from "./syntax";
import { Check, Column, cx, DataGrid, Empty, Filter, Select, Split, SubTabs, ToolButton, Toolbar, ToolSep, useMenu, useSize } from "./ui";
import s from "./DevTools.module.css";

type DetailTab = "headers" | "payload" | "preview" | "response" | "initiator" | "timing" | "cookies" | "messages";

function statusLabel(r: NetRequest): string {
  if (r.blockedByDrift) return t("(blocked: ads)");
  if (r.canceled) return t("(canceled)");
  if (r.blockedReason) return `(blocked:${r.blockedReason})`;
  if (r.failed) return t("(failed)");
  if (r.status === undefined) return t("(pending)");
  return String(r.status);
}

function typeLabel(r: NetRequest): string {
  if (r.resourceType === "Image" && r.mimeType?.startsWith("image/")) return r.mimeType.slice(6).replace("+xml", "");
  return r.resourceType.toLowerCase();
}

function sizeLabel(r: NetRequest): string {
  if (r.fromCache === "memory") return t("(memory cache)");
  if (r.fromCache === "disk") return t("(disk cache)");
  if (r.fromCache === "service worker") return "(ServiceWorker)";
  if (r.fromCache === "prefetch") return t("(prefetch cache)");
  if (!r.finished && r.transferSize === 0) return "";
  return formatBytes(r.transferSize);
}

function duration(r: NetRequest): number | undefined {
  return r.endTime !== undefined && r.startTime ? (r.endTime - r.startTime) * 1000 : undefined;
}

function isError(r: NetRequest): boolean {
  return Boolean(r.failed || r.blockedByDrift || (r.status !== undefined && r.status >= 400));
}

function headerValue(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

function matches(r: NetRequest, filter: string): boolean {
  const query = filter.trim();
  if (!query) return true;
  const regex = /^\/(.+)\/([a-z]*)$/.exec(query);
  if (regex) {
    try {
      return new RegExp(regex[1], regex[2]).test(r.url);
    } catch {
      return true;
    }
  }
  return query.split(/\s+/).every((word) => {
    const negate = word.startsWith("-") && word.length > 1;
    const term = negate ? word.slice(1) : word;
    const colon = term.indexOf(":");
    let hit: boolean;
    if (colon > 0) {
      const [key, value] = [term.slice(0, colon).toLowerCase(), term.slice(colon + 1).toLowerCase()];
      if (key === "status-code") hit = String(r.status ?? "") === value;
      else if (key === "method") hit = r.method.toLowerCase() === value;
      else if (key === "domain") hit = (() => { try { return new URL(r.url).host.toLowerCase().includes(value); } catch { return false; } })();
      else if (key === "mime-type") hit = (r.mimeType ?? "").toLowerCase().includes(value);
      else if (key === "is" && value === "running") hit = !r.finished;
      else hit = r.url.toLowerCase().includes(term.toLowerCase());
    } else {
      hit = r.url.toLowerCase().includes(term.toLowerCase());
    }
    return negate ? !hit : hit;
  });
}

export function NetworkPane({ session, active }: { session: DevtoolsSession; active: boolean }) {
  const model = session.network;
  useSignal(model.changed);
  const [filter, setFilter] = useState("");
  const [groups, setGroups] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [disableCache, setDisableCache] = useState(false);
  const [throttle, setThrottle] = useState("none");
  const [blocked, setBlocked] = useState<string[]>([]);
  const [openMenu, menu] = useMenu();
  const box = useRef<HTMLDivElement | null>(null);
  const { width } = useSize(box);

  useEffect(() => {
    const reveal = session.reveal.value();
    if (active && reveal?.pane === "network" && reveal.requestKey) setSelected(reveal.requestKey);
  }, [active, session.reveal]);

  const shown = model.requests.filter((r) => (groups.size === 0 || groups.has(typeGroupOf(r))) && matches(r, filter));
  const selectedRequest = selected ? model.requests.find((r) => r.key === selected) : undefined;

  const range = useMemo(() => {
    let start = Infinity;
    let end = 0;
    for (const r of shown) {
      if (!r.startTime) continue;
      start = Math.min(start, r.startTime);
      end = Math.max(end, r.endTime ?? r.responseTime ?? r.startTime);
    }
    return { start, end: Math.max(end, start + 0.001) };
  }, [shown]);

  function waterfall(r: NetRequest): ReactNode {
    if (!r.startTime || !Number.isFinite(range.start)) return null;
    const span = range.end - range.start;
    const left = ((r.startTime - range.start) / span) * 100;
    const responseAt = r.responseTime ?? r.endTime ?? r.startTime;
    const end = r.endTime ?? (r.finished ? responseAt : range.end);
    const wait = Math.max(((responseAt - r.startTime) / span) * 100, 0.3);
    const download = Math.max(((end - responseAt) / span) * 100, 0);
    return (
      <div className={s.waterfall}>
        <span className={cx(s.wfWait, isError(r) && s.wfError)} style={{ left: `${left}%`, width: `${wait}%` }} />
        <span className={cx(s.wfDownload, isError(r) && s.wfError)} style={{ left: `${left + wait}%`, width: `${download}%` }} />
      </div>
    );
  }

  function initiatorCell(r: NetRequest): ReactNode {
    const i = r.initiator;
    if (!i) return t("Other");
    const frame = i.stack?.callFrames?.[0];
    if (frame) return <SourceLink session={session} url={frame.url} line={frame.lineNumber} column={frame.columnNumber} scriptId={frame.scriptId} />;
    if (i.url) return <SourceLink session={session} url={i.url} line={i.lineNumber} />;
    if (i.type === "preflight") return t("Preflight");
    if (i.type === "redirect") return t("Redirect");
    return t("Other");
  }

  const narrow = Boolean(selectedRequest) && width < 900;
  const columns: Column<NetRequest>[] = [
    {
      id: "name",
      label: t("Name"),
      width: "minmax(140px, 1fr)",
      render: (r) => (
        <span className={s.netName}>
          {urlName(r.url)}
        </span>
      ),
      title: (r) => r.url,
      sort: (a, b) => urlName(a.url).localeCompare(urlName(b.url)),
    },
  ];
  if (!narrow) {
    columns.push(
      { id: "status", label: t("Status"), width: "76px", render: (r) => statusLabel(r), title: (r) => r.errorText ?? r.statusText ?? "", sort: (a, b) => (a.status ?? 0) - (b.status ?? 0) },
      { id: "type", label: t("Type"), width: "80px", render: typeLabel, sort: (a, b) => typeLabel(a).localeCompare(typeLabel(b)) },
      { id: "initiator", label: t("Initiator"), width: "minmax(80px, 0.6fr)", render: initiatorCell },
      { id: "size", label: t("Size"), width: "84px", align: "right", render: sizeLabel, title: (r) => `${formatBytes(r.transferSize)} / ${formatBytes(r.resourceSize)}`, sort: (a, b) => a.transferSize - b.transferSize },
      { id: "time", label: t("Time"), width: "68px", align: "right", render: (r) => (r.finished ? formatMs(duration(r)) : t("Pending")), sort: (a, b) => (duration(a) ?? 1e12) - (duration(b) ?? 1e12) },
      { id: "waterfall", label: t("Waterfall"), width: "minmax(100px, 0.8fr)", render: waterfall, sort: (a, b) => a.startTime - b.startTime },
    );
  }

  async function copyAs(r: NetRequest, kind: "curl" | "fetch" | "powershell") {
    const postData = await model.postData(r);
    await copyText(kind === "curl" ? asCurl(r, postData) : kind === "fetch" ? asFetch(r, postData) : asPowerShell(r, postData));
  }

  function setBlockedUrls(urls: string[]) {
    setBlocked(urls);
    session.cdp.fire("Network.setBlockedURLs", { urls });
  }

  function rowMenu(e: React.MouseEvent, r: NetRequest) {
    let host = "";
    try {
      host = new URL(r.url).host;
    } catch {
      /* not a URL */
    }
    const domainPattern = host ? `*${host}*` : "";
    openMenu(e, [
      { label: t("Open in new tab"), onClick: () => void createTab(r.url, false, true) },
      { separator: true },
      { label: t("Copy URL"), onClick: () => void copyText(r.url) },
      { label: t("Copy as cURL"), onClick: () => void copyAs(r, "curl") },
      { label: t("Copy as fetch"), onClick: () => void copyAs(r, "fetch") },
      { label: t("Copy as PowerShell"), onClick: () => void copyAs(r, "powershell") },
      {
        label: t("Copy response"),
        onClick: async () => {
          const { body, base64Encoded } = await model.responseBody(r);
          await copyText(base64Encoded ? decodeBase64(body) : body);
        },
      },
      { label: t("Copy all as HAR"), onClick: () => void copyText(asHar(shown)) },
      { separator: true },
      { label: t("Replay XHR"), disabled: r.resourceType !== "XHR", onClick: () => session.cdp.fire("Network.replayXHR", { requestId: r.requestId }) },
      { label: t("Block request URL"), checked: blocked.includes(r.url), onClick: () => setBlockedUrls(blocked.includes(r.url) ? blocked.filter((u) => u !== r.url) : [...blocked, r.url]) },
      { label: t("Block request domain"), disabled: !host, checked: blocked.includes(domainPattern), onClick: () => setBlockedUrls(blocked.includes(domainPattern) ? blocked.filter((u) => u !== domainPattern) : [...blocked, domainPattern]) },
      { separator: true },
      { label: t("Clear browser cache"), onClick: () => session.cdp.fire("Network.clearBrowserCache") },
    ]);
  }

  const finishedAt = model.requests.reduce((max, r) => Math.max(max, r.endTime ?? 0), 0);
  const firstStart = model.requests.reduce((min, r) => (r.startTime ? Math.min(min, r.startTime) : min), Infinity);
  const transferred = shown.reduce((n, r) => n + r.transferSize, 0);
  const resources = shown.reduce((n, r) => n + r.resourceSize, 0);
  const since = (time?: number) => (time && Number.isFinite(firstStart) ? formatMs((time - firstStart) * 1000) : "–");

  const table = (
    <div className={s.netMain}>
      <DataGrid
        columns={columns}
        rows={shown}
        rowKey={(r) => r.key}
        selected={selected}
        onSelect={(r) => setSelected(r.key)}
        onContextMenu={rowMenu}
        rowClass={(r) => cx(isError(r) && s.netError, !r.finished && s.netPending)}
        stickToBottom
        empty={
          <div className={s.netEmpty}>
            <div>{model.recording ? t("Recording network activity…") : t("Not recording.")}</div>
            <div className={s.dim}>{t("Reload the page to see the requests it makes.")}</div>
            <button type="button" className={s.primaryButton} onClick={() => session.cdp.fire("Page.reload", { ignoreCache: false })}>
              {t("Reload")}
            </button>
          </div>
        }
      />
    </div>
  );

  return (
    <div ref={box} className={s.network}>
      <Toolbar>
        <ToolButton
          icon={Circle}
          tone="record"
          active={model.recording}
          title={model.recording ? t("Stop recording network log") : t("Record network log")}
          onClick={() => model.setRecording(!model.recording)}
        />
        <ToolButton icon={Ban} title={t("Clear network log")} onClick={() => model.clear()} />
        <ToolSep />
        <Filter value={filter} onChange={setFilter} placeholder={t("Filter")} />
        <Check
          label={t("Preserve log")}
          checked={model.preserveLog}
          onChange={(v) => model.setPreserveLog(v)}
        />
        <Check
          label={t("Disable cache")}
          checked={disableCache}
          onChange={(v) => {
            setDisableCache(v);
            session.cdp.fire("Network.setCacheDisabled", { cacheDisabled: v });
          }}
        />
        <Select
          title={t("Throttling")}
          value={throttle}
          onChange={(id) => {
            setThrottle(id);
            const preset = THROTTLING.find((p) => p.id === id)!;
            session.cdp.fire("Network.emulateNetworkConditions", {
              offline: preset.offline,
              latency: preset.latency,
              downloadThroughput: preset.down,
              uploadThroughput: preset.up,
            });
          }}
          options={THROTTLING.map((p) => ({ value: p.id, label: t(p.label) }))}
        />
        <ToolSep />
        <ToolButton icon={ClipboardCopy} title={t("Copy all as HAR")} onClick={() => void copyText(asHar(shown))} label="HAR" />
      </Toolbar>
      <div className={s.chips}>
        <button type="button" className={cx(s.chip, groups.size === 0 && s.chipActive)} onClick={() => setGroups(new Set())}>
          {t("All")}
        </button>
        {TYPE_GROUPS.map((g) => (
          <button
            key={g.id}
            type="button"
            className={cx(s.chip, groups.has(g.id) && s.chipActive)}
            onClick={(e) => {
              const next = new Set(e.ctrlKey || e.metaKey ? groups : []);
              if (groups.has(g.id) && (e.ctrlKey || e.metaKey)) next.delete(g.id);
              else next.add(g.id);
              setGroups(next);
            }}
          >
            {t(g.label)}
          </button>
        ))}
        {blocked.length > 0 && (
          <button type="button" className={cx(s.chip, s.chipWarn)} onClick={() => setBlockedUrls([])} title={blocked.join("\n")}>
            {t("{0} blocked patterns – clear", { 0: blocked.length })}
          </button>
        )}
      </div>
      <div className={s.fill}>
        <Split
          id="network"
          initial={Math.max(360, Math.round(width * 0.55))}
          min={220}
          hideSecond={!selectedRequest}
          first={table}
          second={selectedRequest ? <RequestDetail key={selectedRequest.key} session={session} request={selectedRequest} onClose={() => setSelected(null)} /> : null}
        />
      </div>
      <div className={s.statusBar}>
        <span>{t("{0} / {1} requests", { 0: shown.length, 1: model.requests.length })}</span>
        <span>{t("{0} transferred", { 0: formatBytes(transferred) })}</span>
        <span>{t("{0} resources", { 0: formatBytes(resources) })}</span>
        <span>{t("Finish: {0}", { 0: since(finishedAt) })}</span>
        {model.domContentLoaded && <span className={s.dclMark}>DOMContentLoaded: {since(model.domContentLoaded)}</span>}
        {model.load && <span className={s.loadMark}>{t("Load: {0}", { 0: since(model.load) })}</span>}
      </div>
      {menu}
    </div>
  );
}

// ---- one request ----------------------------------------------------------------

function HeaderBlock({ title, headers, raw }: { title: string; headers?: Record<string, string>; raw?: string }) {
  const [showRaw, setShowRaw] = useState(false);
  const entries = Object.entries(headers ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return (
    <details className={s.section} open>
      <summary className={s.sectionTitle}>
        {title} <span className={s.dim}>({entries.length})</span>
        {raw && (
          <button
            type="button"
            className={s.textButton}
            onClick={(e) => {
              e.preventDefault();
              setShowRaw(!showRaw);
            }}
          >
            {showRaw ? t("Parsed") : t("Raw")}
          </button>
        )}
      </summary>
      {showRaw && raw ? (
        <pre className={s.rawHeaders}>{raw}</pre>
      ) : (
        entries.map(([name, value]) => (
          <div key={name} className={s.kv}>
            <span className={s.kvKey}>{name}</span>
            <span className={s.kvValue}>{value}</span>
          </div>
        ))
      )}
    </details>
  );
}

function KeyValues({ title, rows }: { title: string; rows: [string, ReactNode][] }) {
  return (
    <details className={s.section} open>
      <summary className={s.sectionTitle}>{title}</summary>
      {rows.map(([key, value], i) => (
        <div key={i} className={s.kv}>
          <span className={s.kvKey}>{key}</span>
          <span className={s.kvValue}>{value}</span>
        </div>
      ))}
    </details>
  );
}

function useBody(session: DevtoolsSession, r: NetRequest) {
  const [body, setBody] = useState<{ text: string; base64: boolean } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    if (!r.finished) return;
    session.network
      .responseBody(r)
      .then((b) => live && setBody({ text: b.body, base64: b.base64Encoded }))
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [session, r, r.finished]);
  return { body, error };
}

function decodeBase64(text: string): string {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
  } catch {
    return text;
  }
}

function RequestDetail({ session, request: r, onClose }: { session: DevtoolsSession; request: NetRequest; onClose: () => void }) {
  const [tab, setTab] = useState<DetailTab>("headers");
  let query: [string, string][] = [];
  try {
    query = [...new URL(r.url).searchParams];
  } catch {
    /* not a URL with a query */
  }
  const hasPayload = query.length > 0 || r.hasPostData || r.postData !== undefined;
  const hasCookies = Boolean(r.requestCookies?.length || headerValue(r.responseHeaders, "set-cookie"));
  const isSocket = r.resourceType === "WebSocket" || r.resourceType === "EventSource";
  const tabs: { id: DetailTab; label: string }[] = [
    { id: "headers", label: t("Headers") },
    ...(hasPayload ? [{ id: "payload" as const, label: t("Payload") }] : []),
    ...(isSocket ? [{ id: "messages" as const, label: t("Messages") }] : [{ id: "preview" as const, label: t("Preview") }, { id: "response" as const, label: t("Response") }]),
    { id: "initiator", label: t("Initiator") },
    { id: "timing", label: t("Timing") },
    ...(hasCookies ? [{ id: "cookies" as const, label: t("Cookies") }] : []),
  ];
  const current = tabs.some((x) => x.id === tab) ? tab : "headers";

  return (
    <div className={s.detail}>
      <SubTabs<DetailTab>
        tabs={tabs}
        value={current}
        onChange={setTab}
        end={<ToolButton icon={X} title={t("Close")} onClick={onClose} />}
      />
      <div className={s.detailBody}>
        {current === "headers" && <HeadersTab request={r} />}
        {current === "payload" && <PayloadTab session={session} request={r} query={query} />}
        {current === "preview" && <BodyTab session={session} request={r} preview />}
        {current === "response" && <BodyTab session={session} request={r} />}
        {current === "initiator" && <InitiatorTab session={session} request={r} />}
        {current === "timing" && <TimingTab request={r} />}
        {current === "cookies" && <CookiesTab request={r} />}
        {current === "messages" && <MessagesTab request={r} />}
      </div>
    </div>
  );
}

function HeadersTab({ request: r }: { request: NetRequest }) {
  const statusClass = r.status === undefined ? "" : r.status >= 400 ? s.dotRed : r.status >= 300 ? s.dotYellow : s.dotGreen;
  return (
    <>
      <KeyValues
        title={t("General")}
        rows={[
          [t("Request URL"), r.url],
          [t("Request Method"), r.method],
          [
            t("Status Code"),
            <>
              {statusClass && <span className={cx(s.dot, statusClass)} />}
              {r.status !== undefined ? `${r.status} ${r.statusText ?? ""}` : statusLabel(r)}
              {r.fromCache ? ` (${r.fromCache})` : ""}
            </>,
          ],
          ...(r.remoteAddress ? [[t("Remote Address"), r.remoteAddress] as [string, ReactNode]] : []),
          ...(r.errorText ? [[t("Error"), r.errorText] as [string, ReactNode]] : []),
          ...(r.blockedByDrift ? [[t("Blocked"), t("Stopped by the ad blocker")] as [string, ReactNode]] : []),
          ...(r.protocol ? [[t("Protocol"), r.protocol] as [string, ReactNode]] : []),
          ...(r.priority ? [[t("Priority"), r.priority] as [string, ReactNode]] : []),
        ]}
      />
      {r.responseHeaders && <HeaderBlock title={t("Response Headers")} headers={r.responseHeaders} raw={r.responseHeadersText} />}
      <HeaderBlock title={t("Request Headers")} headers={r.requestHeaders} />
    </>
  );
}

function PayloadTab({ session, request: r, query }: { session: DevtoolsSession; request: NetRequest; query: [string, string][] }) {
  const [postData, setPostData] = useState<string | undefined>(r.postData);
  useEffect(() => {
    void session.network.postData(r).then(setPostData);
  }, [session, r]);
  const type = headerValue(r.requestHeaders, "content-type") ?? "";
  const json = postData !== undefined ? parseJson(postData) : undefined;
  return (
    <>
      {query.length > 0 && <KeyValues title={t("Query String Parameters")} rows={query.map(([k, v]) => [k, v])} />}
      {postData !== undefined &&
        (type.includes("application/x-www-form-urlencoded") ? (
          <KeyValues title={t("Form Data")} rows={[...new URLSearchParams(postData)].map(([k, v]) => [k, v])} />
        ) : (
          <details className={s.section} open>
            <summary className={s.sectionTitle}>{t("Request Payload")}</summary>
            {json !== undefined ? <JsonTree value={json} open /> : <pre className={s.rawHeaders}>{postData}</pre>}
          </details>
        ))}
    </>
  );
}

function BodyTab({ session, request: r, preview }: { session: DevtoolsSession; request: NetRequest; preview?: boolean }) {
  const { body, error } = useBody(session, r);
  const [pretty, setPretty] = useState(false);
  if (!r.finished) return <Empty>{t("This request has not finished yet.")}</Empty>;
  if (error) return <Empty>{t("This request has no response data available.")}</Empty>;
  if (!body) return <Empty>{t("Loading…")}</Empty>;
  const mime = r.mimeType ?? "";
  if (preview && mime.startsWith("image/")) {
    const src = body.base64 ? `data:${mime};base64,${body.text}` : `data:${mime};charset=utf-8,${encodeURIComponent(body.text)}`;
    return (
      <div className={s.imagePreview}>
        <img src={src} alt={urlName(r.url)} />
      </div>
    );
  }
  if (body.base64 && !/json|text|javascript|xml|css|html|svg/.test(mime)) {
    return <Empty>{t("Binary data, {0}.", { 0: formatBytes(r.resourceSize) })}</Empty>;
  }
  const text = body.base64 ? decodeBase64(body.text) : body.text;
  if (preview) {
    const json = parseJson(text);
    if (json !== undefined) return <div className={s.jsonPreview}><JsonTree value={json} open /></div>;
    if (mime.includes("html")) return <iframe className={s.htmlPreview} sandbox="" srcDoc={text} title={urlName(r.url)} />;
  }
  const language = languageOf(r.url, mime);
  const formatted = pretty ? prettyPrint(text, language) : null;
  return (
    <div className={s.bodyView}>
      <CodeView text={formatted?.text ?? text} language={language} />
      {(language === "js" || language === "css" || language === "json") && (
        <div className={s.codeFooter}>
          <ToolButton icon={Braces} title={t("Pretty print")} active={pretty} onClick={() => setPretty(!pretty)} />
        </div>
      )}
    </div>
  );
}

function InitiatorTab({ session, request: r }: { session: DevtoolsSession; request: NetRequest }) {
  const i = r.initiator;
  if (!i) return <Empty>{t("No initiator data.")}</Empty>;
  const frames: { functionName: string; url: string; lineNumber: number; columnNumber: number; scriptId: string }[] = [];
  for (let stack = i.stack; stack; stack = stack.parent) frames.push(...stack.callFrames);
  return (
    <div className={s.section}>
      <div className={s.kv}>
        <span className={s.kvKey}>{t("Type")}</span>
        <span className={s.kvValue}>{i.type}</span>
      </div>
      {i.url && (
        <div className={s.kv}>
          <span className={s.kvKey}>URL</span>
          <span className={s.kvValue}>
            <SourceLink session={session} url={i.url} line={i.lineNumber} />
          </span>
        </div>
      )}
      {frames.length > 0 && (
        <div className={s.stack}>
          {frames.map((f, idx) => (
            <div key={idx} className={s.stackFrame}>
              <span>{f.functionName || t("(anonymous)")}</span>
              <SourceLink session={session} url={f.url} line={f.lineNumber} column={f.columnNumber} scriptId={f.scriptId} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TimingTab({ request: r }: { request: NetRequest }) {
  const timing = r.timing;
  const total = duration(r);
  if (!timing) {
    return (
      <div className={s.section}>
        <div className={s.kv}>
          <span className={s.kvKey}>{t("Total")}</span>
          <span className={s.kvValue}>{formatMs(total)}</span>
        </div>
      </div>
    );
  }
  const seg = (a: number, b: number) => (a >= 0 && b >= 0 && b >= a ? b - a : undefined);
  const firstActivity = [timing.dnsStart, timing.connectStart, timing.sendStart].filter((v: number) => v >= 0);
  const phases: [string, number | undefined, number][] = [
    [t("Queueing"), (timing.requestTime - r.startTime) * 1000, 0],
    [t("Stalled"), firstActivity.length ? Math.min(...firstActivity) : undefined, 0],
    [t("DNS Lookup"), seg(timing.dnsStart, timing.dnsEnd), timing.dnsStart],
    [t("Initial connection"), seg(timing.connectStart, timing.connectEnd), timing.connectStart],
    ["SSL", seg(timing.sslStart, timing.sslEnd), timing.sslStart],
    [t("Request sent"), seg(timing.sendStart, timing.sendEnd), timing.sendStart],
    [t("Waiting for server response"), seg(timing.sendEnd, timing.receiveHeadersEnd), timing.sendEnd],
    [t("Content Download"), r.endTime !== undefined ? (r.endTime - timing.requestTime) * 1000 - timing.receiveHeadersEnd : undefined, timing.receiveHeadersEnd],
  ];
  const span = Math.max(total ?? 0, 1);
  const queue = Math.max(0, (timing.requestTime - r.startTime) * 1000);
  return (
    <div className={s.section}>
      {phases
        .filter(([, value]) => value !== undefined && value >= 0.01)
        .map(([label, value, start], i) => (
          <div key={i} className={s.timingRow}>
            <span className={s.kvKey}>{label}</span>
            <span className={s.timingTrack}>
              <span className={cx(s.timingBar, i >= 6 && s.timingBarAccent)} style={{ left: `${(i === 0 ? 0 : ((queue + start) / span) * 100)}%`, width: `${Math.max(0.5, ((value ?? 0) / span) * 100)}%` }} />
            </span>
            <span className={s.timingValue}>{formatMs(value)}</span>
          </div>
        ))}
      <div className={s.timingRow}>
        <span className={s.kvKey}>
          <b>{t("Total")}</b>
        </span>
        <span />
        <span className={s.timingValue}>
          <b>{formatMs(total)}</b>
        </span>
      </div>
    </div>
  );
}

function CookiesTab({ request: r }: { request: NetRequest }) {
  const setCookie = headerValue(r.responseHeaders, "set-cookie");
  return (
    <>
      {r.requestCookies && r.requestCookies.length > 0 && (
        <details className={s.section} open>
          <summary className={s.sectionTitle}>{t("Request Cookies")}</summary>
          <table className={s.smallTable}>
            <thead>
              <tr>
                <th>{t("Name")}</th>
                <th>{t("Value")}</th>
                <th>{t("Domain")}</th>
                <th>{t("Path")}</th>
                <th>HttpOnly</th>
                <th>Secure</th>
              </tr>
            </thead>
            <tbody>
              {r.requestCookies.map((c, i) => (
                <tr key={i} className={c.blockedReasons.length ? s.netError : undefined} title={c.blockedReasons.join(", ")}>
                  <td>{c.cookie.name}</td>
                  <td>{c.cookie.value}</td>
                  <td>{c.cookie.domain}</td>
                  <td>{c.cookie.path}</td>
                  <td>{c.cookie.httpOnly ? "✓" : ""}</td>
                  <td>{c.cookie.secure ? "✓" : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {setCookie && (
        <details className={s.section} open>
          <summary className={s.sectionTitle}>{t("Response Cookies")}</summary>
          {setCookie.split("\n").map((line, i) => (
            <div key={i} className={s.kv}>
              <span className={s.kvValue}>{line}</span>
            </div>
          ))}
        </details>
      )}
    </>
  );
}

function MessagesTab({ request: r }: { request: NetRequest }) {
  const [filter, setFilter] = useState("");
  const frames = (r.wsFrames ?? []).filter((f) => !filter || f.data.toLowerCase().includes(filter.toLowerCase()));
  const start = r.wsFrames?.[0]?.time ?? 0;
  return (
    <div className={s.messages}>
      <Toolbar>
        <Filter value={filter} onChange={setFilter} placeholder={t("Filter")} />
        <span className={s.dim}>{t("{0} messages", { 0: r.wsFrames?.length ?? 0 })}</span>
      </Toolbar>
      {frames.length === 0 && <Empty>{t("No messages yet.")}</Empty>}
      {frames.map((f, i) => (
        <div key={i} className={cx(s.wsFrame, f.sent ? s.wsSent : s.wsReceived)}>
          {f.sent ? <ArrowUp size={11} /> : <ArrowDown size={11} />}
          <span className={s.wsData}>{f.opcode === 2 ? t("Binary message") : f.data}</span>
          <span className={s.dim}>{f.data.length}</span>
          <span className={s.dim}>{formatMs((f.time - start) * 1000)}</span>
        </div>
      ))}
    </div>
  );
}

