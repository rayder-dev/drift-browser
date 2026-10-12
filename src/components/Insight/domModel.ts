import { Cdp, Signal } from "./cdp";
import { HIGHLIGHT_CONFIG, type DomNode, type Payload } from "./protocol";

/** A node of the inspected document, as the Elements tree keeps it. */
export interface DNode {
  id: number;
  parentId?: number;
  backendId: number;
  type: number;
  name: string;
  localName: string;
  value: string;
  attrs: [string, string][];
  childCount: number;
  /** Child ids once loaded; undefined until the protocol has sent them. */
  children?: number[];
  shadowRoots: number[];
  shadowRootType?: string;
  contentDocument?: number;
  templateContent?: number;
  pseudo: Record<string, number>;
  pseudoType?: string;
  frameId?: string;
  documentURL?: string;
  publicId?: string;
}

/** One line of the Elements tree. */
export interface Row {
  id: number;
  depth: number;
  /** The closing tag of an expanded element. */
  closing?: boolean;
}

export const ELEMENT_NODE = 1;
export const TEXT_NODE = 3;
export const COMMENT_NODE = 8;
export const DOCUMENT_NODE = 9;
export const DOCTYPE_NODE = 10;
export const FRAGMENT_NODE = 11;

const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

export function isVoidElement(node: DNode): boolean {
  return node.type === ELEMENT_NODE && VOID_ELEMENTS.has(node.localName);
}

export class DomModel {
  readonly changed = new Signal();
  readonly selectionChanged = new Signal();
  /** Bumped whenever something that could change the selected element's
   * styles happens. */
  readonly stylesChanged = new Signal();
  nodes = new Map<number, DNode>();
  rootId?: number;
  expanded = new Set<number>();
  selectedId: number | null = null;
  /** When each node last changed — for the brief flash Chrome gives a
   * node the page just modified. */
  modifiedAt = new Map<number, number>();
  private loading: Promise<void> | null = null;
  private wanted = false;

  constructor(private cdp: Cdp) {
    cdp.on("DOM.documentUpdated", () => {
      this.reset();
      if (this.wanted) void this.ensureDocument();
    });
    cdp.on("DOM.setChildNodes", (p) => {
      const parent = this.nodes.get(p.parentId);
      if (!parent) return;
      const children = p.nodes.map((n: DomNode) => this.register(n, parent.id));
      parent.children = children;
      parent.childCount = children.length;
      this.changed.notifySoon();
    });
    cdp.on("DOM.childNodeInserted", (p) => {
      const parent = this.nodes.get(p.parentNodeId);
      if (!parent) return;
      const id = this.register(p.node, parent.id);
      if (parent.children) {
        const after = parent.children.indexOf(p.previousNodeId);
        parent.children.splice(after + 1, 0, id);
      }
      parent.childCount++;
      this.touch(id);
    });
    cdp.on("DOM.childNodeRemoved", (p) => {
      const parent = this.nodes.get(p.parentNodeId);
      if (parent?.children) parent.children = parent.children.filter((c) => c !== p.nodeId);
      if (parent) parent.childCount = Math.max(0, parent.childCount - 1);
      this.forget(p.nodeId);
      if (parent) this.touch(parent.id);
    });
    cdp.on("DOM.childNodeCountUpdated", (p) => {
      const node = this.nodes.get(p.nodeId);
      if (!node) return;
      node.childCount = p.childNodeCount;
      this.touch(node.id);
    });
    cdp.on("DOM.attributeModified", (p) => {
      const node = this.nodes.get(p.nodeId);
      if (!node) return;
      const existing = node.attrs.find(([name]) => name === p.name);
      if (existing) existing[1] = p.value;
      else node.attrs.push([p.name, p.value]);
      this.touch(node.id);
      if (node.id === this.selectedId) this.stylesChanged.notifySoon();
    });
    cdp.on("DOM.attributeRemoved", (p) => {
      const node = this.nodes.get(p.nodeId);
      if (!node) return;
      node.attrs = node.attrs.filter(([name]) => name !== p.name);
      this.touch(node.id);
      if (node.id === this.selectedId) this.stylesChanged.notifySoon();
    });
    cdp.on("DOM.characterDataModified", (p) => {
      const node = this.nodes.get(p.nodeId);
      if (!node) return;
      node.value = p.characterData;
      this.touch(node.id);
    });
    cdp.on("DOM.inlineStyleInvalidated", (p) => {
      if (this.selectedId !== null && p.nodeIds.includes(this.selectedId)) this.stylesChanged.notifySoon();
    });
    cdp.on("DOM.shadowRootPushed", (p) => {
      const host = this.nodes.get(p.hostId);
      if (!host) return;
      host.shadowRoots.push(this.register(p.root, host.id));
      this.changed.notifySoon();
    });
    cdp.on("DOM.shadowRootPopped", (p) => {
      const host = this.nodes.get(p.hostId);
      if (host) host.shadowRoots = host.shadowRoots.filter((id) => id !== p.rootId);
      this.forget(p.rootId);
      this.changed.notifySoon();
    });
    cdp.on("DOM.pseudoElementAdded", (p) => {
      const parent = this.nodes.get(p.parentId);
      if (!parent) return;
      const id = this.register(p.pseudoElement, parent.id);
      parent.pseudo[p.pseudoElement.pseudoType] = id;
      this.changed.notifySoon();
    });
    cdp.on("DOM.pseudoElementRemoved", (p) => {
      const parent = this.nodes.get(p.parentId);
      if (parent) {
        for (const [kind, id] of Object.entries(parent.pseudo)) if (id === p.pseudoElementId) delete parent.pseudo[kind];
      }
      this.forget(p.pseudoElementId);
      this.changed.notifySoon();
    });
  }

  private touch(id: number) {
    this.modifiedAt.set(id, performance.now());
    this.changed.notifySoon();
  }

  private reset() {
    this.nodes.clear();
    this.rootId = undefined;
    this.expanded.clear();
    this.modifiedAt.clear();
    this.selectedId = null;
    this.loading = null;
    this.changed.notifySoon();
    this.selectionChanged.notify();
  }

  private register(node: DomNode, parentId?: number): number {
    const attrs: [string, string][] = [];
    const raw = node.attributes ?? [];
    for (let i = 0; i + 1 < raw.length; i += 2) attrs.push([raw[i], raw[i + 1]]);
    const existing = this.nodes.get(node.nodeId);
    const entry: DNode = {
      id: node.nodeId,
      parentId,
      backendId: node.backendNodeId,
      type: node.nodeType,
      name: node.nodeName,
      localName: node.localName,
      value: node.nodeValue,
      attrs,
      childCount: node.childNodeCount ?? node.children?.length ?? 0,
      children: existing?.children,
      shadowRoots: [],
      shadowRootType: node.shadowRootType,
      pseudo: {},
      pseudoType: node.pseudoType,
      frameId: node.frameId,
      documentURL: node.documentURL,
      publicId: node.publicId,
    };
    this.nodes.set(entry.id, entry);
    if (node.children) entry.children = node.children.map((c) => this.register(c, entry.id));
    if (node.shadowRoots) entry.shadowRoots = node.shadowRoots.map((c) => this.register(c, entry.id));
    if (node.contentDocument) entry.contentDocument = this.register(node.contentDocument, entry.id);
    if (node.templateContent) entry.templateContent = this.register(node.templateContent, entry.id);
    for (const pseudo of node.pseudoElements ?? []) {
      entry.pseudo[pseudo.pseudoType ?? "before"] = this.register(pseudo, entry.id);
    }
    if (entry.contentDocument !== undefined && entry.childCount === 0) entry.childCount = 1;
    return entry.id;
  }

  private forget(id: number) {
    const node = this.nodes.get(id);
    if (!node) return;
    this.nodes.delete(id);
    this.expanded.delete(id);
    if (this.selectedId === id) {
      this.selectedId = node.parentId ?? null;
      this.selectionChanged.notify();
    }
    for (const child of this.childIds(node)) this.forget(child);
  }

  /** Everything shown under a node, in Chrome's order. */
  childIds(node: DNode): number[] {
    const ids: number[] = [];
    if (node.templateContent !== undefined) ids.push(node.templateContent);
    ids.push(...node.shadowRoots);
    if (node.pseudo.marker !== undefined) ids.push(node.pseudo.marker);
    if (node.pseudo.before !== undefined) ids.push(node.pseudo.before);
    if (node.contentDocument !== undefined) ids.push(node.contentDocument);
    ids.push(...(node.children ?? []));
    if (node.pseudo.after !== undefined) ids.push(node.pseudo.after);
    return ids;
  }

  hasChildren(node: DNode): boolean {
    return (
      node.childCount > 0 ||
      node.shadowRoots.length > 0 ||
      node.contentDocument !== undefined ||
      node.templateContent !== undefined ||
      Object.keys(node.pseudo).length > 0
    );
  }

  /** The single short text child an element shows inline, as in
   * `<title>Example</title>`, if it has one. */
  inlineText(node: DNode): string | null {
    if (node.type !== ELEMENT_NODE || node.shadowRoots.length > 0 || Object.keys(node.pseudo).length > 0) return null;
    if (!node.children || node.children.length !== 1 || node.childCount !== 1) return null;
    const child = this.nodes.get(node.children[0]);
    if (!child || child.type !== TEXT_NODE || child.value.length > 80 || child.value.includes("\n")) return null;
    return child.value;
  }

  ensureDocument(): Promise<void> {
    this.wanted = true;
    if (this.rootId !== undefined) return Promise.resolve();
    if (!this.loading) {
      this.loading = (async () => {
        try {
          const { root } = await this.cdp.send("DOM.getDocument", { depth: 2, pierce: true });
          this.nodes.clear();
          this.rootId = this.register(root);
          // Open on <html> and <body>, with <body> selected, as Chrome does.
          const doc = this.nodes.get(this.rootId);
          const html = doc?.children?.map((id) => this.nodes.get(id)).find((n) => n?.localName === "html");
          if (html) {
            this.expanded.add(html.id);
            const body = html.children?.map((id) => this.nodes.get(id)).find((n) => n?.localName === "body");
            if (body) {
              await this.expand(body.id);
              if (this.selectedId === null) this.select(body.id);
            }
          }
          this.changed.notifySoon();
        } catch {
          this.loading = null;
        }
      })();
    }
    return this.loading;
  }

  async expand(id: number) {
    const node = this.nodes.get(id);
    if (!node) return;
    this.expanded.add(id);
    this.changed.notifySoon();
    if (node.children === undefined && node.childCount > 0) {
      await this.cdp.send("DOM.requestChildNodes", { nodeId: id, depth: 1, pierce: true }).catch(() => {});
    }
  }

  collapse(id: number) {
    this.expanded.delete(id);
    this.changed.notifySoon();
  }

  /** Expands a node and everything under it. */
  async expandAll(id: number) {
    await this.cdp.send("DOM.requestChildNodes", { nodeId: id, depth: -1, pierce: true }).catch(() => {});
    const walk = (nodeId: number) => {
      const node = this.nodes.get(nodeId);
      if (!node || !this.hasChildren(node)) return;
      this.expanded.add(nodeId);
      this.childIds(node).forEach(walk);
    };
    walk(id);
    this.changed.notifySoon();
  }

  rows(): Row[] {
    const rows: Row[] = [];
    if (this.rootId === undefined) return rows;
    const root = this.nodes.get(this.rootId);
    if (!root) return rows;
    const visit = (id: number, depth: number) => {
      const node = this.nodes.get(id);
      if (!node) return;
      rows.push({ id, depth });
      if (!this.expanded.has(id) || !this.hasChildren(node) || this.inlineText(node) !== null) return;
      this.childIds(node).forEach((child) => visit(child, depth + 1));
      if (node.type === ELEMENT_NODE) rows.push({ id, depth, closing: true });
    };
    // The document itself is not a row; its children are the top level.
    this.childIds(root).forEach((id) => visit(id, 0));
    return rows;
  }

  select(id: number | null) {
    if (this.selectedId === id) return;
    this.selectedId = id;
    if (id !== null) this.cdp.fire("DOM.setInspectedNode", { nodeId: id });
    this.selectionChanged.notify();
    this.changed.notifySoon();
  }

  /** Expands every ancestor of `id` and selects it. */
  reveal(id: number) {
    let parent = this.nodes.get(id)?.parentId;
    while (parent !== undefined) {
      this.expanded.add(parent);
      parent = this.nodes.get(parent)?.parentId;
    }
    this.select(id);
    this.changed.notify();
  }

  async revealBackend(backendNodeId: number) {
    await this.ensureDocument();
    const { nodeIds } = await this.cdp.send("DOM.pushNodesByBackendIdsToFrontend", { backendNodeIds: [backendNodeId] });
    if (nodeIds?.[0]) this.reveal(nodeIds[0]);
  }

  async revealObject(objectId: string) {
    await this.ensureDocument();
    const { nodeId } = await this.cdp.send("DOM.requestNode", { objectId });
    if (nodeId) this.reveal(nodeId);
  }

  highlight(id: number | null) {
    if (id === null) this.cdp.fire("Overlay.hideHighlight");
    else this.cdp.fire("Overlay.highlightNode", { highlightConfig: HIGHLIGHT_CONFIG, nodeId: id });
  }

  ancestors(id: number): DNode[] {
    const chain: DNode[] = [];
    let node = this.nodes.get(id);
    while (node) {
      if (node.type === ELEMENT_NODE) chain.unshift(node);
      node = node.parentId !== undefined ? this.nodes.get(node.parentId) : undefined;
    }
    return chain;
  }

  attr(node: DNode, name: string): string | undefined {
    return node.attrs.find(([n]) => n === name)?.[1];
  }

  /** `div#id.class`, the label Chrome uses in breadcrumbs. */
  label(node: DNode): string {
    if (node.type !== ELEMENT_NODE) return node.name.toLowerCase();
    if (node.pseudoType) return `::${node.pseudoType}`;
    const id = this.attr(node, "id");
    const classes = (this.attr(node, "class") ?? "").trim().split(/\s+/).filter(Boolean);
    return node.localName + (id ? `#${id}` : "") + classes.map((c) => `.${c}`).join("");
  }

  /** A selector that matches this element, as short as Chrome's "Copy
   * selector". */
  selector(id: number): string {
    const parts: string[] = [];
    let node = this.nodes.get(id);
    while (node && node.type === ELEMENT_NODE) {
      const elementId = this.attr(node, "id");
      if (elementId && /^[A-Za-z][\w-]*$/.test(elementId)) {
        parts.unshift(`#${elementId}`);
        break;
      }
      let part = node.localName;
      const parent = node.parentId !== undefined ? this.nodes.get(node.parentId) : undefined;
      const siblings = (parent?.children ?? []).map((c) => this.nodes.get(c)).filter((n) => n?.type === ELEMENT_NODE) as DNode[];
      const sameTag = siblings.filter((s) => s.localName === node!.localName);
      if (sameTag.length > 1) part += `:nth-child(${siblings.indexOf(node) + 1})`;
      parts.unshift(part);
      node = parent;
    }
    return parts.join(" > ");
  }

  xpath(id: number): string {
    const parts: string[] = [];
    let node = this.nodes.get(id);
    while (node && node.type === ELEMENT_NODE) {
      const elementId = this.attr(node, "id");
      if (elementId) {
        parts.unshift(`//*[@id="${elementId}"]`);
        return parts.join("/");
      }
      const parent = node.parentId !== undefined ? this.nodes.get(node.parentId) : undefined;
      const sameTag = (parent?.children ?? [])
        .map((c) => this.nodes.get(c))
        .filter((n) => n?.type === ELEMENT_NODE && n.localName === node!.localName);
      parts.unshift(sameTag.length > 1 ? `${node.localName}[${sameTag.indexOf(node) + 1}]` : node.localName);
      node = parent;
    }
    return "/" + parts.join("/");
  }

  // ---- edits --------------------------------------------------------------

  private async edit(method: string, params: object): Promise<Payload> {
    const result = await this.cdp.send(method, params);
    this.cdp.fire("DOM.markUndoableState");
    this.stylesChanged.notifySoon();
    return result;
  }

  setAttributesAsText(id: number, text: string, name?: string) {
    return this.edit("DOM.setAttributesAsText", { nodeId: id, text, name });
  }

  removeAttribute(id: number, name: string) {
    return this.edit("DOM.removeAttribute", { nodeId: id, name });
  }

  async setNodeName(id: number, name: string) {
    const { nodeId } = await this.edit("DOM.setNodeName", { nodeId: id, name });
    if (nodeId) this.reveal(nodeId);
  }

  setNodeValue(id: number, value: string) {
    return this.edit("DOM.setNodeValue", { nodeId: id, value });
  }

  async outerHTML(id: number): Promise<string> {
    const { outerHTML } = await this.cdp.send("DOM.getOuterHTML", { nodeId: id });
    return outerHTML;
  }

  setOuterHTML(id: number, html: string) {
    return this.edit("DOM.setOuterHTML", { nodeId: id, outerHTML: html });
  }

  removeNode(id: number) {
    return this.edit("DOM.removeNode", { nodeId: id });
  }

  undo() {
    this.cdp.fire("DOM.undo");
  }

  redo() {
    this.cdp.fire("DOM.redo");
  }

  async search(query: string): Promise<number[]> {
    await this.ensureDocument();
    const { searchId, resultCount } = await this.cdp.send("DOM.performSearch", { query, includeUserAgentShadowDOM: false });
    try {
      if (!resultCount) return [];
      const { nodeIds } = await this.cdp.send("DOM.getSearchResults", {
        searchId,
        fromIndex: 0,
        toIndex: Math.min(resultCount, 1000),
      });
      return nodeIds;
    } finally {
      this.cdp.fire("DOM.discardSearchResults", { searchId });
    }
  }
}
