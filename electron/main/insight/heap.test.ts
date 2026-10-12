// @vitest-environment node
import { describe, expect, it } from "vitest";
import { summarize } from "./heap";

// Graph: root -> A, root -> C; A -> B, A -> D; C -> B, C -weak-> s.
// B is reached two ways, so only the root dominates it; D only through A; s only weakly, so it is not
// part of the heap that is kept alive.
const SNAPSHOT = JSON.stringify({
  snapshot: { meta: { node_fields: ["type", "name", "id", "self_size", "edge_count"], node_types: [["synthetic", "object", "string"]], edge_fields: ["type", "name_or_index", "to_node"], edge_types: [["property", "weak"]] } },
  nodes: [0, 0, 1, 0, 2, 1, 1, 2, 10, 2, 1, 2, 3, 20, 0, 1, 3, 4, 30, 2, 1, 4, 5, 40, 0, 2, 5, 6, 50, 0],
  edges: [0, 0, 5, 0, 0, 15, 0, 0, 10, 0, 0, 20, 0, 0, 10, 1, 0, 25],
  strings: ["", "A", "B", "C", "D", "s"],
});

describe("heap summary", () => {
  it("retained sizes follow the dominator tree, and a weakly held object is not kept alive", () => {
    const s = summarize(SNAPSHOT);
    const get = (name: string) => s.classes.find((c) => c.name === name)!;
    expect(get("A").retainedSize).toBe(10 + 40);
    expect(get("C").retainedSize).toBe(30);
    expect(get("B").retainedSize).toBe(20);
    expect(s.nodeCount).toBe(5);
    expect(s.totalSize).toBe(100);
    expect(s.classes.some((c) => c.name === "(string)")).toBe(false);
  });
  it("a snapshot without fields or nodes is refused", () => {
    expect(() => summarize(JSON.stringify({ snapshot: { meta: { node_fields: [], node_types: [], edge_fields: [], edge_types: [] } }, nodes: [], edges: [], strings: [] }))).toThrow();
    expect(() => summarize("not json")).toThrow();
  });
});
