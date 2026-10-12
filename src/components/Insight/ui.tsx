import {
  createContext,
  CSSProperties,
  Fragment,
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Check as CheckIcon, Search, type LucideIcon } from "lucide-react";
import s from "./DevTools.module.css";

/** The panel's root element: menus and popups are kept inside it, since
 * anything drawn past its edge would be under the page's own surface. */
export const PanelContext = createContext<{ root: HTMLElement | null }>({ root: null });

export function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}

export function Toolbar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx(s.toolbar, className)}>{children}</div>;
}

export function ToolButton({
  icon: Icon,
  title,
  onClick,
  active,
  disabled,
  tone,
  label,
}: {
  icon: LucideIcon;
  title: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  /** `record` paints an active button red, like Chrome's record dot. */
  tone?: "record";
  label?: string;
}) {
  return (
    <button
      type="button"
      className={cx(s.toolButton, active && s.toolButtonActive, active && tone === "record" && s.toolButtonRecord)}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={14} strokeWidth={2} />
      {label && <span>{label}</span>}
    </button>
  );
}

export function ToolSep() {
  return <span className={s.toolSep} aria-hidden />;
}

export function Check({
  label,
  checked,
  onChange,
  title,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  title?: string;
}) {
  return (
    <label className={s.check} title={title}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function Select<T extends string | number>({
  value,
  options,
  onChange,
  title,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  title: string;
}) {
  return (
    <select
      className={s.select}
      value={String(value)}
      title={title}
      aria-label={title}
      onChange={(e) => {
        const picked = options.find((o) => String(o.value) === e.target.value);
        if (picked) onChange(picked.value);
      }}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Filter({
  value,
  onChange,
  placeholder,
  onKeyDown,
  inputRef,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  return (
    <div className={s.filter}>
      <Search size={12} strokeWidth={2.25} className={s.filterIcon} />
      <input
        ref={inputRef}
        className={s.filterInput}
        type="text"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}

function loadSize(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(`drift.devtools.split.${key}`);
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value > 0 ? value : fallback;
  } catch {
    return fallback;
  }
}

/** Two panes with a draggable divider. `size` is the second pane's — the
 * sidebar's — width (or height, stacked), remembered under `id`. */
export function Split({
  id,
  vertical,
  initial,
  min = 120,
  first,
  second,
  hideSecond,
  sideFirst,
}: {
  id: string;
  /** Stacked top and bottom rather than side by side. */
  vertical?: boolean;
  initial: number;
  min?: number;
  first: ReactNode;
  second: ReactNode;
  hideSecond?: boolean;
  /** The side pane goes left of (or above) the main one. */
  sideFirst?: boolean;
}) {
  const key = `${id}.${vertical ? "v" : "h"}`;
  const [size, setSize] = useState(() => loadSize(key, initial));
  const box = useRef<HTMLDivElement | null>(null);

  function startDrag(e: ReactMouseEvent) {
    e.preventDefault();
    const rect = box.current?.getBoundingClientRect();
    if (!rect) return;
    let latest = size;
    const move = (ev: MouseEvent) => {
      const total = vertical ? rect.height : rect.width;
      const offset = sideFirst
        ? vertical
          ? ev.clientY - rect.top
          : ev.clientX - rect.left
        : vertical
          ? rect.bottom - ev.clientY
          : rect.right - ev.clientX;
      latest = Math.round(Math.max(min, Math.min(total - min, offset)));
      setSize(latest);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      try {
        localStorage.setItem(`drift.devtools.split.${key}`, String(latest));
      } catch {
        /* not remembered, then */
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  return (
    <div ref={box} className={cx(s.split, vertical ? s.splitColumn : s.splitRow)}>
      <div className={s.splitMain} style={{ order: sideFirst ? 3 : 1 }}>
        {first}
      </div>
      {!hideSecond && (
        <>
          {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
          <div className={vertical ? s.dividerH : s.dividerV} style={{ order: 2 }} onMouseDown={startDrag} />
          <div className={s.splitSide} style={{ order: sideFirst ? 1 : 3, ...(vertical ? { height: size } : { width: size }) }}>
            {second}
          </div>
        </>
      )}
    </div>
  );
}

export function SubTabs<T extends string>({
  tabs,
  value,
  onChange,
  end,
}: {
  tabs: { id: T; label: string; badge?: number | string }[];
  value: T;
  onChange: (id: T) => void;
  end?: ReactNode;
}) {
  return (
    <div className={s.subTabs} role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={value === tab.id}
          className={cx(s.subTab, value === tab.id && s.subTabActive)}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
          {tab.badge !== undefined && tab.badge !== 0 && <span className={s.badge}>{tab.badge}</span>}
        </button>
      ))}
      {end && <div className={s.subTabsEnd}>{end}</div>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className={s.empty}>{children}</div>;
}

// ---- context menus ----------------------------------------------------------

export interface MenuItem {
  label?: string;
  onClick?: () => void;
  disabled?: boolean;
  checked?: boolean;
  separator?: boolean;
}

/** A context menu kept inside the panel. Returns the opener and the element
 * to render. */
export function useMenu(): [(e: { clientX: number; clientY: number; preventDefault?: () => void }, items: MenuItem[]) => void, ReactNode] {
  const { root } = useContext(PanelContext);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);

  const open = useCallback(
    (e: { clientX: number; clientY: number; preventDefault?: () => void }, items: MenuItem[]) => {
      e.preventDefault?.();
      setMenu({ x: e.clientX, y: e.clientY, items });
    },
    [],
  );

  useLayoutEffect(() => {
    const el = ref.current;
    if (!menu || !el) return;
    const bounds = root?.getBoundingClientRect() ?? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    const rect = el.getBoundingClientRect();
    const left = Math.max(bounds.left + 4, Math.min(menu.x, bounds.right - rect.width - 4));
    const top = Math.max(bounds.top + 4, Math.min(menu.y, bounds.bottom - rect.height - 4));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.visibility = "visible";
  }, [menu, root]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e.type === "mousedown" && ref.current?.contains(e.target as Node)) return;
      setMenu(null);
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", key);
    };
  }, [menu]);

  const element = menu ? (
    <div ref={ref} className={s.menu} role="menu" style={{ left: menu.x, top: menu.y, visibility: "hidden" }}>
      {menu.items.map((item, i) =>
        item.separator ? (
          <div key={i} className={s.menuSep} />
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            className={s.menuItem}
            disabled={item.disabled}
            onClick={() => {
              setMenu(null);
              item.onClick?.();
            }}
          >
            <span className={s.menuCheck}>{item.checked && <CheckIcon size={12} />}</span>
            {item.label}
          </button>
        ),
      )}
    </div>
  ) : null;

  return [open, element];
}

// ---- inline editing ---------------------------------------------------------

export function InlineInput({
  initial,
  onCommit,
  onCancel,
  className,
  multiline,
  style,
}: {
  initial: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
  className?: string;
  multiline?: boolean;
  style?: CSSProperties;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(value);
    else onCancel();
  };
  const keyDown = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    } else if (e.key === "Enter" && (!multiline || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Tab" && !multiline) {
      e.preventDefault();
      finish(true);
    }
  };
  if (multiline) {
    return (
      <textarea
        className={cx(s.inlineInput, s.inlineArea, className)}
        style={style}
        value={value}
        autoFocus
        spellCheck={false}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={keyDown}
        onBlur={() => finish(true)}
        onClick={(e) => e.stopPropagation()}
      />
    );
  }
  return (
    <input
      className={cx(s.inlineInput, className)}
      style={style}
      value={value}
      autoFocus
      spellCheck={false}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={keyDown}
      onBlur={() => finish(true)}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

// ---- long lists --------------------------------------------------------------

/** Follows an element's size. */
export function useSize(ref: React.RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** Renders only the rows in view — the DOM tree of a big page or a busy
 * network log runs to tens of thousands of rows. */
export function VirtualList({
  count,
  rowHeight,
  render,
  className,
  scrollTo,
  stickToBottom,
  onKeyDown,
  tabIndex,
  role,
  label,
  onMouseLeave,
}: {
  count: number;
  rowHeight: number;
  render: (index: number, style: CSSProperties) => ReactNode;
  className?: string;
  /** A row to bring into view whenever this changes. */
  scrollTo?: { index: number; seq: number } | null;
  stickToBottom?: boolean;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  tabIndex?: number;
  role?: string;
  label?: string;
  onMouseLeave?: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { height } = useSize(ref);
  const [top, setTop] = useState(0);
  const atBottom = useRef(true);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !scrollTo) return;
    const y = scrollTo.index * rowHeight;
    if (y < el.scrollTop) el.scrollTop = y;
    else if (y + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = y + rowHeight - el.clientHeight;
  }, [scrollTo, rowHeight]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stickToBottom && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [count, stickToBottom]);

  const first = Math.max(0, Math.floor(top / rowHeight) - 10);
  const last = Math.min(count, Math.ceil((top + height) / rowHeight) + 10);
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) {
    rows.push(<Fragment key={i}>{render(i, { position: "absolute", top: i * rowHeight, left: 0, right: 0, height: rowHeight })}</Fragment>);
  }

  return (
    <div
      ref={ref}
      className={cx(s.vlist, className)}
      tabIndex={tabIndex}
      role={role}
      aria-label={label}
      onKeyDown={onKeyDown}
      onMouseLeave={onMouseLeave}
      onScroll={(e) => {
        const el = e.currentTarget;
        setTop(el.scrollTop);
        atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
      }}
    >
      <div style={{ height: count * rowHeight, position: "relative", minWidth: "100%" }}>{rows}</div>
    </div>
  );
}

export interface Column<T> {
  id: string;
  label: string;
  /** A CSS grid track: `1fr`, `80px`, `minmax(…)`. */
  width: string;
  render: (row: T) => ReactNode;
  sort?: (a: T, b: T) => number;
  align?: "right";
  title?: (row: T) => string;
}

/** A sortable table with a fixed header and virtualized rows. */
export function DataGrid<T>({
  columns,
  rows,
  rowKey,
  selected,
  onSelect,
  onActivate,
  onContextMenu,
  rowClass,
  empty,
  stickToBottom,
  rowHeight = 22,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  selected?: string | null;
  onSelect?: (row: T) => void;
  onActivate?: (row: T) => void;
  onContextMenu?: (e: ReactMouseEvent, row: T) => void;
  rowClass?: (row: T) => string | undefined;
  empty?: ReactNode;
  stickToBottom?: boolean;
  rowHeight?: number;
}) {
  const [sort, setSort] = useState<{ id: string; dir: 1 | -1 } | null>(null);
  const template = columns.map((c) => c.width).join(" ");
  const sorter = sort ? columns.find((c) => c.id === sort.id)?.sort : undefined;
  const shown = sorter && sort ? [...rows].sort((a, b) => sorter(a, b) * sort.dir) : rows;
  const selectedIndex = selected ? shown.findIndex((r) => rowKey(r) === selected) : -1;
  const [scrollTo, setScrollTo] = useState<{ index: number; seq: number } | null>(null);

  const move = (delta: number) => {
    if (shown.length === 0) return;
    const next = Math.max(0, Math.min(shown.length - 1, (selectedIndex < 0 ? -1 : selectedIndex) + delta));
    onSelect?.(shown[next]);
    setScrollTo({ index: next, seq: Date.now() });
  };

  return (
    <div className={s.grid}>
      <div className={s.gridHead} style={{ gridTemplateColumns: template }}>
        {columns.map((c) => (
          <button
            key={c.id}
            type="button"
            className={cx(s.gridHeadCell, c.align === "right" && s.alignRight)}
            disabled={!c.sort}
            onClick={() =>
              setSort((prev) => (prev?.id === c.id ? (prev.dir === 1 ? { id: c.id, dir: -1 } : null) : { id: c.id, dir: 1 }))
            }
          >
            {c.label}
            {sort?.id === c.id && <span className={s.sortMark}>{sort.dir === 1 ? "▲" : "▼"}</span>}
          </button>
        ))}
      </div>
      {shown.length === 0 && empty ? (
        <Empty>{empty}</Empty>
      ) : (
        <VirtualList
          count={shown.length}
          rowHeight={rowHeight}
          stickToBottom={stickToBottom && !sort}
          scrollTo={scrollTo}
          tabIndex={0}
          role="grid"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              move(1);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              move(-1);
            } else if (e.key === "Enter" && selectedIndex >= 0) {
              onActivate?.(shown[selectedIndex]);
            }
          }}
          render={(index, style) => {
            const row = shown[index];
            const key = rowKey(row);
            return (
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events
              <div
                role="row"
                tabIndex={-1}
                aria-selected={key === selected}
                className={cx(s.gridRow, index % 2 === 1 && s.gridRowOdd, key === selected && s.gridRowSelected, rowClass?.(row))}
                style={{ ...style, gridTemplateColumns: template }}
                onClick={() => onSelect?.(row)}
                onDoubleClick={() => onActivate?.(row)}
                onContextMenu={(e) => {
                  onSelect?.(row);
                  onContextMenu?.(e, row);
                }}
              >
                {columns.map((c) => (
                  <div key={c.id} className={cx(s.gridCell, c.align === "right" && s.alignRight)} title={c.title?.(row)}>
                    {c.render(row)}
                  </div>
                ))}
              </div>
            );
          }}
        />
      )}
    </div>
  );
}
