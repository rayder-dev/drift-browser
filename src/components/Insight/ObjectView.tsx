import { Fragment, ReactNode, useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { t } from "../../i18n";
import { copyText, locationLabel } from "./format";
import { HIGHLIGHT_CONFIG, type ObjectPreview, type PropertyDescriptor, type PropertyPreview, type RemoteObject } from "./protocol";
import type { DevtoolsSession } from "./session";
import { cx, useMenu } from "./ui";
import s from "./DevTools.module.css";

// How the tools show a JavaScript value: inline, as Chrome's console does
// (`{a: 1, b: "x"}`, `(3) [1, 2, 3]`, `div#main.page`), and as a tree that
// opens onto the object's properties, fetched from the page on demand.

const MAX_INLINE = 100;

function primitiveClass(type: string, subtype?: string): string {
  if (subtype === "null") return s.vNull;
  switch (type) {
    case "string":
      return s.vString;
    case "number":
    case "bigint":
      return s.vNumber;
    case "boolean":
      return s.vBoolean;
    case "undefined":
      return s.vNull;
    case "symbol":
      return s.vSymbol;
    case "function":
      return s.vFunction;
    default:
      return s.vObject;
  }
}

function clip(text: string, max = MAX_INLINE): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function previewValue(p: PropertyPreview): ReactNode {
  if (p.valuePreview) return <PreviewView preview={p.valuePreview} nested />;
  if (p.type === "string") return <span className={s.vString}>{`"${clip(p.value ?? "", 50)}"`}</span>;
  if (p.type === "function") return <span className={s.vFunction}>ƒ</span>;
  if (p.type === "object" && p.subtype !== "null") return <span className={s.vObject}>{clip(p.value ?? "", 50)}</span>;
  return <span className={primitiveClass(p.type, p.subtype)}>{p.value}</span>;
}

function PreviewView({ preview, nested }: { preview: ObjectPreview; nested?: boolean }) {
  const isArray = preview.subtype === "array" || preview.subtype === "typedarray";
  const description = preview.description ?? "";
  if (nested && !isArray && preview.subtype !== "map" && preview.subtype !== "set") {
    return <span className={s.vObject}>{description === "Object" ? "{…}" : clip(description, 40)}</span>;
  }
  if (preview.entries) {
    return (
      <span className={s.vObject}>
        {description} {"{"}
        {preview.entries.map((entry, i) => (
          <Fragment key={i}>
            {i > 0 && ", "}
            {entry.key && (
              <>
                <PreviewView preview={entry.key} nested />
                {" => "}
              </>
            )}
            <PreviewView preview={entry.value} nested />
          </Fragment>
        ))}
        {preview.overflow && ", …"}
        {"}"}
      </span>
    );
  }
  if (isArray) {
    const length = /\((\d+)\)/.exec(description)?.[1];
    return (
      <span className={s.vObject}>
        {length ? `(${length}) ` : ""}[
        {preview.properties.map((p, i) => (
          <Fragment key={p.name}>
            {i > 0 && ", "}
            {/^\d+$/.test(p.name) ? null : <span className={s.objKey}>{p.name}: </span>}
            {previewValue(p)}
          </Fragment>
        ))}
        {preview.overflow && ", …"}]
      </span>
    );
  }
  return (
    <span className={s.vObject}>
      {description && description !== "Object" ? `${description} ` : ""}
      {"{"}
      {preview.properties.map((p, i) => (
        <Fragment key={p.name}>
          {i > 0 && ", "}
          <span className={s.objKey}>{p.name}</span>: {previewValue(p)}
        </Fragment>
      ))}
      {preview.overflow && ", …"}
      {"}"}
    </span>
  );
}

/** A value on one line. Strings are unquoted when they are a console
 * message's own text, quoted everywhere else. */
export function ValueInline({
  obj,
  session,
  quoteStrings = true,
}: {
  obj: RemoteObject;
  session?: DevtoolsSession;
  quoteStrings?: boolean;
}) {
  if (obj.type === "string") {
    const text = String(obj.value ?? "");
    return quoteStrings ? <span className={s.vString}>{JSON.stringify(text)}</span> : <span>{text}</span>;
  }
  if (obj.type === "object" && obj.subtype === "node" && obj.objectId) {
    return <NodeValue obj={obj} session={session} />;
  }
  if (obj.type === "function") {
    const description = obj.description ?? "";
    const head = description.startsWith("class ")
      ? description.split("{")[0].trim()
      : `ƒ ${(/^(?:async\s+)?(?:function\s*\*?\s*)?([\w$]*)\s*\(/.exec(description)?.[1] ?? obj.className ?? "")}()`;
    return <span className={s.vFunction}>{head}</span>;
  }
  if (obj.type === "object" && obj.subtype === "error") {
    return <span className={s.vError}>{obj.description}</span>;
  }
  if (obj.preview && obj.type === "object" && obj.subtype !== "null") {
    return <PreviewView preview={obj.preview} />;
  }
  if (obj.type === "object" && obj.subtype !== "null") {
    return <span className={s.vObject}>{obj.description}</span>;
  }
  const text = obj.unserializableValue ?? (obj.type === "undefined" ? "undefined" : obj.description ?? String(obj.value));
  return <span className={primitiveClass(obj.type, obj.subtype)}>{text}</span>;
}

function NodeValue({ obj, session }: { obj: RemoteObject; session?: DevtoolsSession }) {
  return (
    <button
      type="button"
      className={cx(s.vNode, s.linkLike)}
      title={t("Reveal in Elements")}
      onMouseEnter={() => session?.cdp.fire("Overlay.highlightNode", { highlightConfig: HIGHLIGHT_CONFIG, objectId: obj.objectId })}
      onMouseLeave={() => session?.cdp.fire("Overlay.hideHighlight")}
      onClick={(e) => {
        e.stopPropagation();
        if (session && obj.objectId) void session.dom.revealObject(obj.objectId).then(() => session.show("elements"));
      }}
    >
      {obj.description}
    </button>
  );
}

function isExpandable(obj: RemoteObject | undefined): boolean {
  return Boolean(obj?.objectId) && obj?.subtype !== "null";
}

/** Copies a value: JSON for objects, the value itself for the rest. */
export async function copyValue(session: DevtoolsSession, obj: RemoteObject) {
  if (!obj.objectId) {
    await copyText(obj.type === "string" ? String(obj.value) : (obj.unserializableValue ?? obj.description ?? String(obj.value)));
    return;
  }
  const { result } = await session.cdp.send("Runtime.callFunctionOn", {
    objectId: obj.objectId,
    functionDeclaration:
      "function(){try{if(this instanceof Node)return this.outerHTML||this.textContent;return JSON.stringify(this,null,2)}catch(e){return String(this)}}",
    returnByValue: true,
  });
  await copyText(String(result.value ?? ""));
}

/** "Store as global variable": puts the value in `temp1`, `temp2`… and
 * says so in the console, as Chrome does. */
export async function storeAsGlobal(session: DevtoolsSession, obj: RemoteObject) {
  const declaration =
    "function(){let i=1;while(('temp'+i) in globalThis)i++;globalThis['temp'+i]=this;return 'temp'+i}";
  const { result } = obj.objectId
    ? await session.cdp.send("Runtime.callFunctionOn", { objectId: obj.objectId, functionDeclaration: declaration, returnByValue: true })
    : await session.cdp.send("Runtime.evaluate", {
        expression: `(${declaration}).call(${JSON.stringify(obj.value ?? null)})`,
        returnByValue: true,
      });
  session.console.addInput(String(result.value));
  session.console.addResult(obj, false);
  session.show("console");
}

interface Prop {
  name: string;
  value?: RemoteObject;
  getter?: RemoteObject;
  dim: boolean;
  internal: boolean;
}

function sortProps(props: Prop[]): Prop[] {
  const index = (name: string) => (/^\d+$/.test(name) ? Number(name) : -1);
  return props.sort((a, b) => {
    if (a.internal !== b.internal) return a.internal ? 1 : -1;
    const ia = index(a.name);
    const ib = index(b.name);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    if (a.name === "__proto__") return 1;
    if (b.name === "__proto__") return -1;
    return a.name.localeCompare(b.name);
  });
}

function PropertyList({ objectId, session, depth }: { objectId: string; session: DevtoolsSession; depth: number }) {
  const [props, setProps] = useState<Prop[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    session.cdp
      .send("Runtime.getProperties", { objectId, ownProperties: true, generatePreview: true, accessorPropertiesOnly: false })
      .then((r) => {
        if (!live) return;
        const own: Prop[] = (r.result as PropertyDescriptor[])
          .filter((p) => p.value || p.get)
          .map((p) => ({
            name: p.symbol ? (p.symbol.description ?? p.name) : p.name,
            value: p.value,
            getter: !p.value && p.get && p.get.type !== "undefined" ? p.get : undefined,
            dim: p.enumerable === false,
            internal: false,
          }));
        const internal: Prop[] = [...(r.internalProperties ?? []), ...(r.privateProperties ?? [])].map(
          (p: { name: string; value?: RemoteObject }) => ({ name: p.name, value: p.value, dim: true, internal: true }),
        );
        setProps(sortProps([...own, ...internal]));
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [objectId, session]);

  if (error) return <div className={s.objError}>{error}</div>;
  if (!props) return <div className={s.objLoading}>…</div>;
  if (props.length === 0) return <div className={s.objLoading}>{t("No properties")}</div>;

  // Long arrays open in ranges of a hundred, as in Chrome.
  const indexed = props.filter((p) => /^\d+$/.test(p.name));
  if (indexed.length > 100) {
    const rest = props.filter((p) => !/^\d+$/.test(p.name));
    const groups: Prop[][] = [];
    for (let i = 0; i < indexed.length; i += 100) groups.push(indexed.slice(i, i + 100));
    return (
      <div className={s.objChildren}>
        {groups.map((group) => (
          <RangeGroup key={group[0].name} props={group} objectId={objectId} session={session} depth={depth} />
        ))}
        {rest.map((p) => (
          <PropRow key={p.name} prop={p} parentId={objectId} session={session} depth={depth} />
        ))}
      </div>
    );
  }

  return (
    <div className={s.objChildren}>
      {props.map((p) => (
        <PropRow key={`${p.internal ? "i" : ""}${p.name}`} prop={p} parentId={objectId} session={session} depth={depth} />
      ))}
    </div>
  );
}

function RangeGroup({ props, objectId, session, depth }: { props: Prop[]; objectId: string; session: DevtoolsSession; depth: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" className={s.objRow} onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronRight size={11} className={cx(s.objToggle, open && s.objToggleOpen)} />
        <span className={s.objKey}>
          [{props[0].name} … {props[props.length - 1].name}]
        </span>
      </button>
      {open && (
        <div className={s.objChildren}>
          {props.map((p) => (
            <PropRow key={p.name} prop={p} parentId={objectId} session={session} depth={depth} />
          ))}
        </div>
      )}
    </div>
  );
}

function PropRow({ prop, parentId, session, depth }: { prop: Prop; parentId: string; session: DevtoolsSession; depth: number }) {
  const [value, setValue] = useState<RemoteObject | undefined>(prop.value);
  if (!value && prop.getter) {
    return (
      <div className={s.objRow}>
        <span className={s.objToggleSpace} />
        <span className={cx(s.objKey, prop.dim && s.objKeyDim)}>{prop.name}</span>:&nbsp;
        <button
          type="button"
          className={s.getterButton}
          title={t("Invoke property getter")}
          onClick={async () => {
            const { result } = await session.cdp.send("Runtime.callFunctionOn", {
              objectId: parentId,
              functionDeclaration: "function(n){return this[n]}",
              arguments: [{ value: prop.name }],
              generatePreview: true,
            });
            setValue(result);
          }}
        >
          (…)
        </button>
      </div>
    );
  }
  if (!value) return null;
  if (prop.name === "[[FunctionLocation]]" && value.value && typeof value.value === "object") {
    const location = value.value as { scriptId: string; lineNumber: number; columnNumber: number };
    const script = session.debugger.scripts.get(location.scriptId);
    return (
      <div className={s.objRow}>
        <span className={s.objToggleSpace} />
        <span className={cx(s.objKey, s.objKeyDim)}>{prop.name}</span>:&nbsp;
        <button
          type="button"
          className={s.link}
          onClick={() => session.showLocation(location.scriptId, script?.url, location.lineNumber, location.columnNumber)}
        >
          {locationLabel(script?.url || `VM${location.scriptId}`, location.lineNumber)}
        </button>
      </div>
    );
  }
  return <ObjectTree obj={value} name={prop.name} dimName={prop.dim} session={session} depth={depth + 1} />;
}

/** A value that opens into its properties. */
export function ObjectTree({
  obj,
  name,
  dimName,
  session,
  depth = 0,
  open: initiallyOpen = false,
  quoteStrings = true,
}: {
  obj: RemoteObject;
  name?: string;
  dimName?: boolean;
  session: DevtoolsSession;
  depth?: number;
  open?: boolean;
  quoteStrings?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [openMenu, menu] = useMenu();
  const expandable = isExpandable(obj) && depth < 40;

  const header = (
    <>
      {expandable ? (
        <ChevronRight size={11} className={cx(s.objToggle, open && s.objToggleOpen)} />
      ) : (
        <span className={s.objToggleSpace} />
      )}
      {name !== undefined && (
        <>
          <span className={cx(s.objKey, dimName && s.objKeyDim)}>{name}</span>:&nbsp;
        </>
      )}
      {open && obj.type === "object" && obj.subtype !== "node" ? (
        <span className={s.vObject}>{obj.description}</span>
      ) : (
        <ValueInline obj={obj} session={session} quoteStrings={quoteStrings} />
      )}
    </>
  );

  const onContextMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    openMenu(e, [
      { label: t("Copy value"), onClick: () => void copyValue(session, obj) },
      { label: t("Store as global variable"), onClick: () => void storeAsGlobal(session, obj) },
    ]);
  };

  return (
    <div className={s.objTree}>
      {expandable ? (
        // Not a <button>: the value inside can be a button of its own (a
        // node that reveals itself in Elements).
        <div
          role="button"
          tabIndex={0}
          className={s.objRow}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " " || (e.key === "ArrowRight" && !open) || (e.key === "ArrowLeft" && open)) {
              e.preventDefault();
              setOpen(!open);
            }
          }}
          onContextMenu={onContextMenu}
        >
          {header}
        </div>
      ) : (
        <div className={s.objRow} onContextMenu={onContextMenu}>
          {header}
        </div>
      )}
      {open && expandable && obj.objectId && <PropertyList objectId={obj.objectId} session={session} depth={depth} />}
      {menu}
    </div>
  );
}
