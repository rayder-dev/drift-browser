//! Heap snapshot analysis for the developer tools' Memory pane.
//!
//! A V8 heap snapshot of an ordinary site runs to tens or hundreds of
//! megabytes of JSON. Shipping that across the IPC bridge to the chrome and
//! parsing it there would freeze the interface for seconds, so the snapshot
//! is gathered and digested here instead (see
//! `commands::insight::insight_heap_snapshot`) and only the summary — what
//! Chrome's "Summary" view shows — goes to the panel: objects grouped by
//! constructor, with their count, shallow size and retained size.
//!
//! Retained sizes come from the dominator tree, computed with the iterative
//! algorithm of Cooper, Harvey and Kennedy over the graph without its weak
//! edges, as Chrome does.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct Snapshot {
    snapshot: SnapshotHeader,
    nodes: Vec<u64>,
    edges: Vec<u64>,
    strings: Vec<String>,
}

#[derive(Deserialize)]
struct SnapshotHeader {
    meta: SnapshotMeta,
}

#[derive(Deserialize)]
struct SnapshotMeta {
    node_fields: Vec<String>,
    node_types: Vec<serde_json::Value>,
    edge_fields: Vec<String>,
    edge_types: Vec<serde_json::Value>,
}

/// One object in a class's list.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HeapObject {
    pub id: u64,
    pub name: String,
    pub self_size: u64,
    pub retained_size: u64,
}

/// One row of the Summary: every object sharing a constructor.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeapClass {
    pub name: String,
    pub count: u64,
    pub self_size: u64,
    pub retained_size: u64,
    /// The largest instances by retained size, at most `MAX_OBJECTS`.
    pub objects: Vec<HeapObject>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeapSummary {
    pub total_size: u64,
    pub node_count: u64,
    pub classes: Vec<HeapClass>,
    /// What the heap is made of, the way Chrome's "Statistics" view breaks
    /// it down: code, strings, JS arrays, typed arrays, system objects, rest.
    pub statistics: HashMap<String, u64>,
}

const MAX_CLASSES: usize = 400;
const MAX_OBJECTS: usize = 50;

/// The group a node is counted under, as Chrome names them.
fn class_name(kind: &str, name: &str) -> Option<String> {
    Some(match kind {
        "object" | "native" => {
            if name.is_empty() {
                "(anonymous)".to_string()
            } else {
                // `Window / https://example.com` and friends: the part after
                // the slash is the instance, not the class.
                name.split(" / ").next().unwrap_or(name).to_string()
            }
        }
        "closure" => "(closure)".into(),
        "string" | "concatenated string" | "sliced string" => "(string)".into(),
        "array" => "(array)".into(),
        "regexp" => "RegExp".into(),
        "number" | "heap number" => "(number)".into(),
        "hidden" => "(system)".into(),
        "code" => "(compiled code)".into(),
        "bigint" => "(bigint)".into(),
        "object shape" => "(object shape)".into(),
        "synthetic" => return None,
        other => format!("({other})"),
    })
}

fn statistics_bucket(kind: &str, name: &str) -> &'static str {
    match kind {
        "code" => "code",
        "string" | "concatenated string" | "sliced string" => "strings",
        "hidden" | "object shape" | "array" => "system",
        "object" if name == "Array" => "jsArrays",
        "native" | "object" if (name.ends_with("Array") && name != "Array") || name == "ArrayBuffer" => {
            "typedArrays"
        }
        _ => "other",
    }
}

fn field_index(fields: &[String], name: &str) -> Result<usize, String> {
    fields
        .iter()
        .position(|f| f == name)
        .ok_or_else(|| format!("heap snapshot has no `{name}` field"))
}

fn type_names(types: &[serde_json::Value]) -> Vec<String> {
    types
        .first()
        .and_then(|v| v.as_array())
        .map(|a| a.iter().map(|s| s.as_str().unwrap_or("").to_string()).collect())
        .unwrap_or_default()
}

/// Reads a whole `.heapsnapshot` document and summarises it.
pub fn summarize(json: &str) -> Result<HeapSummary, String> {
    let snap: Snapshot = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let meta = &snap.snapshot.meta;
    let nfc = meta.node_fields.len();
    let efc = meta.edge_fields.len();
    if nfc == 0 || efc == 0 {
        return Err("heap snapshot has no fields".into());
    }
    let n_type = field_index(&meta.node_fields, "type")?;
    let n_name = field_index(&meta.node_fields, "name")?;
    let n_id = field_index(&meta.node_fields, "id")?;
    let n_self = field_index(&meta.node_fields, "self_size")?;
    let n_edges = field_index(&meta.node_fields, "edge_count")?;
    let e_type = field_index(&meta.edge_fields, "type")?;
    let e_to = field_index(&meta.edge_fields, "to_node")?;
    let node_types = type_names(&meta.node_types);
    let edge_types = type_names(&meta.edge_types);
    let weak_edge = edge_types.iter().position(|t| t == "weak");

    let count = snap.nodes.len() / nfc;
    if count == 0 {
        return Err("heap snapshot is empty".into());
    }
    let node = |i: usize, field: usize| snap.nodes[i * nfc + field];

    // Successor lists in CSR form, weak edges left out.
    let mut first_edge: Vec<u32> = Vec::with_capacity(count + 1);
    let mut succ: Vec<u32> = Vec::with_capacity(snap.edges.len() / efc);
    let mut edge_cursor = 0usize;
    for i in 0..count {
        first_edge.push(succ.len() as u32);
        for _ in 0..node(i, n_edges) {
            let base = edge_cursor * efc;
            edge_cursor += 1;
            if base + efc > snap.edges.len() {
                break;
            }
            if weak_edge == Some(snap.edges[base + e_type] as usize) {
                continue;
            }
            let to = snap.edges[base + e_to] as usize / nfc;
            if to < count {
                succ.push(to as u32);
            }
        }
    }
    first_edge.push(succ.len() as u32);

    // Depth-first postorder from the root (node 0), iteratively.
    const NONE: u32 = u32::MAX;
    let mut post_index = vec![NONE; count];
    let mut order: Vec<u32> = Vec::with_capacity(count); // postorder -> node
    let mut visited = vec![false; count];
    let mut stack: Vec<(u32, u32)> = vec![(0, first_edge[0])];
    visited[0] = true;
    while let Some(top) = stack.last_mut() {
        let (n, cursor) = (top.0, top.1);
        if cursor < first_edge[n as usize + 1] {
            top.1 += 1;
            let to = succ[cursor as usize];
            if !visited[to as usize] {
                visited[to as usize] = true;
                stack.push((to, first_edge[to as usize]));
            }
        } else {
            post_index[n as usize] = order.len() as u32;
            order.push(n);
            stack.pop();
        }
    }
    let reachable = order.len();

    // Predecessors among reachable nodes, by postorder number, in CSR form.
    let mut pred_start = vec![0u32; reachable + 1];
    for &n in &order {
        for e in first_edge[n as usize]..first_edge[n as usize + 1] {
            let to = post_index[succ[e as usize] as usize];
            if to != NONE {
                pred_start[to as usize + 1] += 1;
            }
        }
    }
    for i in 0..reachable {
        pred_start[i + 1] += pred_start[i];
    }
    let mut preds = vec![0u32; pred_start[reachable] as usize];
    let mut fill = pred_start.clone();
    for (p, &n) in order.iter().enumerate() {
        for e in first_edge[n as usize]..first_edge[n as usize + 1] {
            let to = post_index[succ[e as usize] as usize];
            if to != NONE {
                preds[fill[to as usize] as usize] = p as u32;
                fill[to as usize] += 1;
            }
        }
    }

    // Cooper–Harvey–Kennedy on postorder numbers: the root is the highest.
    let root = (reachable - 1) as u32;
    let mut idom = vec![NONE; reachable];
    idom[root as usize] = root;
    let mut changed = true;
    while changed {
        changed = false;
        for b in (0..root).rev() {
            let mut new_idom = NONE;
            for &p in &preds[pred_start[b as usize] as usize..pred_start[b as usize + 1] as usize] {
                if idom[p as usize] == NONE {
                    continue;
                }
                new_idom = if new_idom == NONE {
                    p
                } else {
                    let (mut f1, mut f2) = (p, new_idom);
                    while f1 != f2 {
                        while f1 < f2 {
                            f1 = idom[f1 as usize];
                        }
                        while f2 < f1 {
                            f2 = idom[f2 as usize];
                        }
                    }
                    f1
                };
            }
            if new_idom != NONE && idom[b as usize] != new_idom {
                idom[b as usize] = new_idom;
                changed = true;
            }
        }
    }

    // Retained sizes: a dominator always comes later in postorder.
    let mut retained: Vec<u64> = order.iter().map(|&n| node(n as usize, n_self)).collect();
    for p in 0..root as usize {
        let d = idom[p];
        if d != NONE && d as usize != p {
            retained[d as usize] += retained[p];
        }
    }

    let kind_of = |n: usize| -> &str {
        node_types
            .get(node(n, n_type) as usize)
            .map(String::as_str)
            .unwrap_or("")
    };
    let name_of = |n: usize| -> &str {
        snap.strings
            .get(node(n, n_name) as usize)
            .map(String::as_str)
            .unwrap_or("")
    };
    let class_of: Vec<Option<String>> = order
        .iter()
        .map(|&n| class_name(kind_of(n as usize), name_of(n as usize)))
        .collect();

    struct Acc {
        count: u64,
        self_size: u64,
        retained: u64,
        objects: Vec<HeapObject>,
    }
    let mut classes: HashMap<&str, Acc> = HashMap::new();
    let mut statistics: HashMap<String, u64> = HashMap::new();
    let mut total = 0u64;
    for (p, &n) in order.iter().enumerate() {
        let n = n as usize;
        let self_size = node(n, n_self);
        total += self_size;
        *statistics
            .entry(statistics_bucket(kind_of(n), name_of(n)).to_string())
            .or_default() += self_size;
        let Some(class) = class_of[p].as_deref() else { continue };
        let acc = classes.entry(class).or_insert(Acc {
            count: 0,
            self_size: 0,
            retained: 0,
            objects: Vec::new(),
        });
        acc.count += 1;
        acc.self_size += self_size;
        // An instance held only through another instance of the same class
        // is already inside that one's retained size.
        let d = idom[p];
        let nested = d != NONE && d as usize != p && class_of[d as usize].as_deref() == Some(class);
        if !nested {
            acc.retained += retained[p];
        }
        let object = HeapObject {
            id: node(n, n_id),
            name: name_of(n).chars().take(200).collect(),
            self_size,
            retained_size: retained[p],
        };
        if acc.objects.len() < MAX_OBJECTS {
            acc.objects.push(object);
        } else if let Some((min_at, min_size)) = acc
            .objects
            .iter()
            .enumerate()
            .map(|(i, o)| (i, o.retained_size))
            .min_by_key(|&(_, size)| size)
        {
            if min_size < object.retained_size {
                acc.objects[min_at] = object;
            }
        }
    }

    let mut classes: Vec<HeapClass> = classes
        .into_iter()
        .map(|(name, mut acc)| {
            acc.objects.sort_by(|a, b| b.retained_size.cmp(&a.retained_size));
            HeapClass {
                name: name.to_string(),
                count: acc.count,
                self_size: acc.self_size,
                retained_size: acc.retained,
                objects: acc.objects,
            }
        })
        .collect();
    classes.sort_by(|a, b| b.retained_size.cmp(&a.retained_size));
    classes.truncate(MAX_CLASSES);

    Ok(HeapSummary {
        total_size: total,
        node_count: reachable as u64,
        classes,
        statistics,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // Graph: root -> A, root -> C; A -> B, A -> D; C -> B, C -weak-> s.
    // B is reached two ways, so only the root dominates it; D only through
    // A; s only weakly, so it is not part of the heap that is kept alive.
    #[test]
    fn retained_sizes_follow_the_dominator_tree() {
        let json = r#"{
          "snapshot": {"meta": {
            "node_fields": ["type","name","id","self_size","edge_count"],
            "node_types": [["synthetic","object","string"]],
            "edge_fields": ["type","name_or_index","to_node"],
            "edge_types": [["property","weak"]]
          }},
          "nodes": [
            0,0,1,0,2,
            1,1,2,10,2,
            1,2,3,20,0,
            1,3,4,30,2,
            1,4,5,40,0,
            2,5,6,50,0
          ],
          "edges": [
            0,0,5, 0,0,15,
            0,0,10, 0,0,20,
            0,0,10, 1,0,25
          ],
          "strings": ["","A","B","C","D","s"]
        }"#;
        let summary = summarize(json).unwrap();
        let get = |name: &str| summary.classes.iter().find(|c| c.name == name).unwrap();
        assert_eq!(get("A").retained_size, 10 + 40);
        assert_eq!(get("B").retained_size, 20);
        assert_eq!(get("C").retained_size, 30);
        assert_eq!(get("D").retained_size, 40);
        assert!(summary.classes.iter().all(|c| c.name != "(string)"));
        assert_eq!(summary.total_size, 100);
        assert_eq!(summary.node_count, 5);
    }

    #[test]
    fn instances_inside_their_own_class_are_not_counted_twice() {
        // root -> A1 -> A2: A2's size is already inside A1's.
        let json = r#"{
          "snapshot": {"meta": {
            "node_fields": ["type","name","id","self_size","edge_count"],
            "node_types": [["synthetic","object"]],
            "edge_fields": ["type","name_or_index","to_node"],
            "edge_types": [["property"]]
          }},
          "nodes": [0,0,1,0,1, 1,1,2,5,1, 1,1,3,7,0],
          "edges": [0,0,5, 0,0,10],
          "strings": ["","A"]
        }"#;
        let summary = summarize(json).unwrap();
        assert_eq!(summary.classes[0].count, 2);
        assert_eq!(summary.classes[0].retained_size, 12);
    }
}
