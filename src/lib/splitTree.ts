export type Zone = "left" | "right" | "top" | "bottom" | "center";

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type SplitNode =
  | { kind: "leaf"; tabId: string }
  | {
      kind: "split";
      id: number;
      dir: "v" | "h";
      ratio: number;
      a: SplitNode;
      b: SplitNode;
    };

export const MIN_RATIO = 0.15;

let nextId = 1;

export const leaf = (tabId: string): SplitNode => ({ kind: "leaf", tabId });

export function leaves(node: SplitNode | null): string[] {
  if (!node) return [];
  return node.kind === "leaf" ? [node.tabId] : [...leaves(node.a), ...leaves(node.b)];
}

export interface PaneLayout {
  tabId: string;
  rect: Rect;
}

export interface DividerLayout {
  id: number;
  dir: "v" | "h";
  position: number;
  span: Rect;
  min: number;
  max: number;
}

export function layoutTree(
  node: SplitNode | null,
  rect: Rect = { left: 0, top: 0, width: 1, height: 1 },
): { panes: PaneLayout[]; dividers: DividerLayout[] } {
  if (!node) return { panes: [], dividers: [] };
  if (node.kind === "leaf") return { panes: [{ tabId: node.tabId, rect }], dividers: [] };
  let first: Rect;
  let second: Rect;
  let divider: DividerLayout;
  if (node.dir === "v") {
    const cut = rect.width * node.ratio;
    first = { ...rect, width: cut };
    second = { ...rect, left: rect.left + cut, width: rect.width - cut };
    divider = {
      id: node.id,
      dir: "v",
      position: rect.left + cut,
      span: rect,
      min: rect.left + rect.width * MIN_RATIO,
      max: rect.left + rect.width * (1 - MIN_RATIO),
    };
  } else {
    const cut = rect.height * node.ratio;
    first = { ...rect, height: cut };
    second = { ...rect, top: rect.top + cut, height: rect.height - cut };
    divider = {
      id: node.id,
      dir: "h",
      position: rect.top + cut,
      span: rect,
      min: rect.top + rect.height * MIN_RATIO,
      max: rect.top + rect.height * (1 - MIN_RATIO),
    };
  }
  const a = layoutTree(node.a, first);
  const b = layoutTree(node.b, second);
  return { panes: [...a.panes, ...b.panes], dividers: [divider, ...a.dividers, ...b.dividers] };
}

export function removeLeaf(node: SplitNode | null, tabId: string): SplitNode | null {
  if (!node) return null;
  if (node.kind === "leaf") return node.tabId === tabId ? null : node;
  const a = removeLeaf(node.a, tabId);
  const b = removeLeaf(node.b, tabId);
  if (a === null) return b;
  if (b === null) return a;
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

function replaceLeaf(node: SplitNode, tabId: string, by: SplitNode): SplitNode {
  if (node.kind === "leaf") return node.tabId === tabId ? by : node;
  return { ...node, a: replaceLeaf(node.a, tabId, by), b: replaceLeaf(node.b, tabId, by) };
}

function swapLeaves(node: SplitNode, one: string, other: string): SplitNode {
  if (node.kind === "leaf") return node.tabId === one ? leaf(other) : node.tabId === other ? leaf(one) : node;
  return { ...node, a: swapLeaves(node.a, one, other), b: swapLeaves(node.b, one, other) };
}

export function dropOnto(root: SplitNode, dragged: string, target: string, zone: Zone): SplitNode {
  if (dragged === target) return root;
  const inTree = leaves(root).includes(dragged);
  if (zone === "center") {
    return inTree ? swapLeaves(root, dragged, target) : replaceLeaf(root, target, leaf(dragged));
  }
  const without = inTree ? removeLeaf(root, dragged) : root;
  if (!without) return root;
  const dir: "v" | "h" = zone === "left" || zone === "right" ? "v" : "h";
  const draggedFirst = zone === "left" || zone === "top";
  const cut: SplitNode = {
    kind: "split",
    id: nextId++,
    dir,
    ratio: 0.5,
    a: draggedFirst ? leaf(dragged) : leaf(target),
    b: draggedFirst ? leaf(target) : leaf(dragged),
  };
  return replaceLeaf(without, target, cut);
}

export function setDividerPosition(root: SplitNode | null, id: number, position: number): SplitNode | null {
  if (!root) return root;
  const found = layoutTree(root).dividers.find((d) => d.id === id);
  if (!found) return root;
  const size = found.dir === "v" ? found.span.width : found.span.height;
  const start = found.dir === "v" ? found.span.left : found.span.top;
  const ratio = Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, (position - start) / size));
  const apply = (node: SplitNode): SplitNode => {
    if (node.kind === "leaf") return node;
    if (node.id === id) return { ...node, ratio };
    return { ...node, a: apply(node.a), b: apply(node.b) };
  };
  return apply(root);
}

export function zoneAt(rect: Rect, x: number, y: number): Zone {
  const u = rect.width > 0 ? (x - rect.left) / rect.width : 0.5;
  const v = rect.height > 0 ? (y - rect.top) / rect.height : 0.5;
  const edges: [Zone, number][] = [
    ["left", u],
    ["right", 1 - u],
    ["top", v],
    ["bottom", 1 - v],
  ];
  const nearest = edges.reduce((best, e) => (e[1] < best[1] ? e : best));
  return nearest[1] < 0.25 ? nearest[0] : "center";
}

export function zoneRect(rect: Rect, zone: Zone): Rect {
  switch (zone) {
    case "left":
      return { ...rect, width: rect.width / 2 };
    case "right":
      return { ...rect, left: rect.left + rect.width / 2, width: rect.width / 2 };
    case "top":
      return { ...rect, height: rect.height / 2 };
    case "bottom":
      return { ...rect, top: rect.top + rect.height / 2, height: rect.height / 2 };
    default:
      return rect;
  }
}
