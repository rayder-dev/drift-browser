// Port of src-tauri/src/insight/mod.rs: heap snapshot analysis for the developer tools' Memory pane.
// A V8 heap snapshot of an ordinary site is tens or hundreds of megabytes of JSON; shipping it to the
// interface would freeze it, so it is digested here and only the summary goes to the panel: objects
// grouped by constructor, with count, shallow size and retained size. Retained sizes come from the
// dominator tree (Cooper, Harvey and Kennedy's iterative algorithm) over the graph without weak edges.

export interface HeapObject {
  id: number;
  name: string;
  selfSize: number;
  retainedSize: number;
}
export interface HeapClass {
  name: string;
  count: number;
  selfSize: number;
  retainedSize: number;
  /** The largest instances by retained size. */
  objects: HeapObject[];
}
export interface HeapSummary {
  totalSize: number;
  nodeCount: number;
  classes: HeapClass[];
  /** What the heap is made of: code, strings, JS arrays, typed arrays, system objects, the rest. */
  statistics: Record<string, number>;
}

const MAX_CLASSES = 400;
const MAX_OBJECTS = 50;
const NONE = 0xffffffff;

/** The group a node is counted under, as Chrome names them; null for synthetic nodes. */
function className(kind: string, name: string): string | null {
  switch (kind) {
    case "object":
    case "native":
      // `Window / https://example.com`: the part after the slash is the instance, not the class.
      return name === "" ? "(anonymous)" : name.split(" / ")[0];
    case "closure": return "(closure)";
    case "string": case "concatenated string": case "sliced string": return "(string)";
    case "array": return "(array)";
    case "regexp": return "RegExp";
    case "number": case "heap number": return "(number)";
    case "hidden": return "(system)";
    case "code": return "(compiled code)";
    case "bigint": return "(bigint)";
    case "object shape": return "(object shape)";
    case "synthetic": return null;
    default: return `(${kind})`;
  }
}

function statisticsBucket(kind: string, name: string): string {
  switch (kind) {
    case "code": return "code";
    case "string": case "concatenated string": case "sliced string": return "strings";
    case "hidden": case "object shape": case "array": return "system";
  }
  if (kind === "object" && name === "Array") return "jsArrays";
  if ((kind === "native" || kind === "object") && ((name.endsWith("Array") && name !== "Array") || name === "ArrayBuffer")) return "typedArrays";
  return "other";
}

interface RawSnapshot {
  snapshot: { meta: { node_fields: string[]; node_types: unknown[]; edge_fields: string[]; edge_types: unknown[] } };
  nodes: number[];
  edges: number[];
  strings: string[];
}

const typeNames = (types: unknown[]): string[] => (Array.isArray(types[0]) ? (types[0] as unknown[]).map((s) => (typeof s === "string" ? s : "")) : []);

/** Reads a whole `.heapsnapshot` document and summarises it. */
export function summarize(json: string): HeapSummary {
  const snap = JSON.parse(json) as RawSnapshot;
  const meta = snap.snapshot.meta;
  const nfc = meta.node_fields.length;
  const efc = meta.edge_fields.length;
  if (nfc === 0 || efc === 0) throw new Error("heap snapshot has no fields");
  const field = (fields: string[], name: string) => {
    const i = fields.indexOf(name);
    if (i < 0) throw new Error(`heap snapshot has no \`${name}\` field`);
    return i;
  };
  const nType = field(meta.node_fields, "type");
  const nName = field(meta.node_fields, "name");
  const nId = field(meta.node_fields, "id");
  const nSelf = field(meta.node_fields, "self_size");
  const nEdges = field(meta.node_fields, "edge_count");
  const eType = field(meta.edge_fields, "type");
  const eTo = field(meta.edge_fields, "to_node");
  const nodeTypes = typeNames(meta.node_types);
  const weakEdge = typeNames(meta.edge_types).indexOf("weak");

  const count = Math.floor(snap.nodes.length / nfc);
  if (count === 0) throw new Error("heap snapshot is empty");
  const node = (i: number, f: number) => snap.nodes[i * nfc + f];

  // Successor lists in CSR form, weak edges left out.
  const firstEdge = new Uint32Array(count + 1);
  const succ: number[] = [];
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    firstEdge[i] = succ.length;
    for (let k = 0; k < node(i, nEdges); k++) {
      const base = cursor * efc;
      cursor++;
      if (base + efc > snap.edges.length) break;
      if (weakEdge >= 0 && snap.edges[base + eType] === weakEdge) continue;
      const to = Math.floor(snap.edges[base + eTo] / nfc);
      if (to < count) succ.push(to);
    }
  }
  firstEdge[count] = succ.length;

  // Depth-first postorder from the root (node 0), iteratively.
  const postIndex = new Uint32Array(count).fill(NONE);
  const order: number[] = [];
  const visited = new Uint8Array(count);
  const stack: [number, number][] = [[0, firstEdge[0]]];
  visited[0] = 1;
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    const [n, c] = top;
    if (c < firstEdge[n + 1]) {
      top[1]++;
      const to = succ[c];
      if (!visited[to]) {
        visited[to] = 1;
        stack.push([to, firstEdge[to]]);
      }
    } else {
      postIndex[n] = order.length;
      order.push(n);
      stack.pop();
    }
  }
  const reachable = order.length;

  // Predecessors among reachable nodes, by postorder number, in CSR form.
  const predStart = new Uint32Array(reachable + 1);
  for (const n of order) {
    for (let e = firstEdge[n]; e < firstEdge[n + 1]; e++) {
      const to = postIndex[succ[e]];
      if (to !== NONE) predStart[to + 1]++;
    }
  }
  for (let i = 0; i < reachable; i++) predStart[i + 1] += predStart[i];
  const preds = new Uint32Array(predStart[reachable]);
  const fill = Uint32Array.from(predStart);
  order.forEach((n, p) => {
    for (let e = firstEdge[n]; e < firstEdge[n + 1]; e++) {
      const to = postIndex[succ[e]];
      if (to !== NONE) preds[fill[to]++] = p;
    }
  });

  // Cooper-Harvey-Kennedy on postorder numbers: the root is the highest.
  const root = reachable - 1;
  const idom = new Uint32Array(reachable).fill(NONE);
  idom[root] = root;
  for (let changed = true; changed; ) {
    changed = false;
    for (let b = root - 1; b >= 0; b--) {
      let next = NONE;
      for (let k = predStart[b]; k < predStart[b + 1]; k++) {
        const p = preds[k];
        if (idom[p] === NONE) continue;
        if (next === NONE) next = p;
        else {
          let f1 = p;
          let f2 = next;
          while (f1 !== f2) {
            while (f1 < f2) f1 = idom[f1];
            while (f2 < f1) f2 = idom[f2];
          }
          next = f1;
        }
      }
      if (next !== NONE && idom[b] !== next) {
        idom[b] = next;
        changed = true;
      }
    }
  }

  // Retained sizes: a dominator always comes later in postorder.
  const retained = order.map((n) => node(n, nSelf));
  for (let p = 0; p < root; p++) {
    const d = idom[p];
    if (d !== NONE && d !== p) retained[d] += retained[p];
  }

  const kindOf = (n: number) => nodeTypes[node(n, nType)] ?? "";
  const nameOf = (n: number) => snap.strings[node(n, nName)] ?? "";
  const classOf = order.map((n) => className(kindOf(n), nameOf(n)));

  interface Acc { count: number; selfSize: number; retained: number; objects: HeapObject[] }
  const classes = new Map<string, Acc>();
  const statistics: Record<string, number> = {};
  let total = 0;
  order.forEach((n, p) => {
    const selfSize = node(n, nSelf);
    total += selfSize;
    const bucket = statisticsBucket(kindOf(n), nameOf(n));
    statistics[bucket] = (statistics[bucket] ?? 0) + selfSize;
    const cls = classOf[p];
    if (cls === null) return;
    let acc = classes.get(cls);
    if (!acc) classes.set(cls, (acc = { count: 0, selfSize: 0, retained: 0, objects: [] }));
    acc.count++;
    acc.selfSize += selfSize;
    // An instance held only through another instance of the same class is already inside that one's retained size.
    const d = idom[p];
    const nested = d !== NONE && d !== p && classOf[d] === cls;
    if (!nested) acc.retained += retained[p];
    const object: HeapObject = { id: node(n, nId), name: Array.from(nameOf(n)).slice(0, 200).join(""), selfSize, retainedSize: retained[p] };
    if (acc.objects.length < MAX_OBJECTS) acc.objects.push(object);
    else {
      let minAt = 0;
      for (let i = 1; i < acc.objects.length; i++) if (acc.objects[i].retainedSize < acc.objects[minAt].retainedSize) minAt = i;
      if (acc.objects[minAt].retainedSize < object.retainedSize) acc.objects[minAt] = object;
    }
  });

  const out: HeapClass[] = [...classes].map(([name, a]) => ({
    name,
    count: a.count,
    selfSize: a.selfSize,
    retainedSize: a.retained,
    objects: a.objects.sort((x, y) => y.retainedSize - x.retainedSize),
  }));
  out.sort((x, y) => y.retainedSize - x.retainedSize);
  return { totalSize: total, nodeCount: reachable, classes: out.slice(0, MAX_CLASSES), statistics };
}
