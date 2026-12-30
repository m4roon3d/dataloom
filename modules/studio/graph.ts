import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { Snippet, Table } from "@/lib/types";
import type { SnippetNodeData, TableNodeData } from "./TableNode";

export function lineageSets(tables: Table[], selected: string | null) {
  const up = new Set<string>();
  const down = new Set<string>();
  if (!selected) return { up, down };
  const parents = (n: string) => tables.find((t) => t.name === n)?.columns.filter((c) => c.fk).map((c) => c.fk!.table) ?? [];
  const children = (n: string) => tables.filter((t) => t.columns.some((c) => c.fk?.table === n)).map((t) => t.name);
  const walk = (n: string, next: (x: string) => string[], into: Set<string>) => {
    for (const x of next(n)) if (x !== selected && !into.has(x)) (into.add(x), walk(x, next, into));
  };
  walk(selected, parents, up);
  walk(selected, children, down);
  return { up, down };
}

function levels(tables: Table[]): Map<string, number> {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const memo = new Map<string, number>();
  const lvl = (t: Table, seen: Set<string>): number => {
    if (memo.has(t.name)) return memo.get(t.name)!;
    if (seen.has(t.name)) return 0;
    seen.add(t.name);
    let l = 0;
    for (const c of t.columns) {
      const p = c.fk && c.fk.table !== t.name ? byName.get(c.fk.table) : undefined;
      if (p) l = Math.max(l, lvl(p, seen) + 1);
    }
    memo.set(t.name, l);
    return l;
  };
  tables.forEach((t) => lvl(t, new Set()));
  return memo;
}

export function buildGraph(tables: Table[], snippets: Snippet[], selected: string | null, mode: "er" | "lineage") {
  const lv = levels(tables);
  const { up, down } = lineageSets(tables, selected);
  const cols = new Map<number, number>();
  const nodes: Node[] = [];
  const X = 330;
  const sorted = [...tables].sort((a, b) => (lv.get(a.name)! - lv.get(b.name)!) || a.name.localeCompare(b.name));
  for (const t of sorted) {
    const l = lv.get(t.name) ?? 0;
    const y = cols.get(l) ?? 0;
    const h = 44 + t.columns.length * 22 + 10;
    cols.set(l, y + h + 36);
    const role: TableNodeData["role"] = !selected ? "normal" : t.name === selected ? "selected" : up.has(t.name) ? "upstream" : down.has(t.name) ? "downstream" : "dim";
    nodes.push({ id: t.name, type: "table", position: { x: l * X, y }, data: { table: t, role } satisfies TableNodeData });
  }
  // centre each column vertically
  const maxH = Math.max(...cols.values(), 0);
  for (const n of nodes) {
    const l = lv.get(n.id) ?? 0;
    n.position.y += (maxH - (cols.get(l) ?? 0)) / 2;
  }
  const edges: Edge[] = [];
  for (const t of tables) {
    for (const c of t.columns) {
      if (!c.fk || !tables.some((x) => x.name === c.fk!.table)) continue;
      const parent = c.fk.table;
      const lit = selected && (t.name === selected || parent === selected || (up.has(parent) && (up.has(t.name) || t.name === selected)) || (down.has(t.name) && (down.has(parent) || parent === selected)));
      const color = !selected ? "var(--edge)" : lit ? (down.has(t.name) && parent !== selected ? "var(--color-emerald-400)" : t.name === selected || up.has(parent) ? "var(--color-cyan-400)" : "var(--color-emerald-400)") : "var(--edge-dim)";
      edges.push({
        id: `${t.name}.${c.name}->${parent}`,
        source: t.name,
        sourceHandle: `l-${c.name}`,
        target: parent,
        targetHandle: `r-${c.fk.column}`,
        type: "smoothstep",
        animated: !!lit,
        style: { stroke: color, strokeWidth: lit ? 2 : 1.4, strokeDasharray: c.fk.inferred ? "5 4" : undefined },
        markerStart: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
        label: lit ? c.name : undefined,
        labelStyle: { fill: "var(--color-zinc-400)", fontSize: 10, fontFamily: "var(--font-mono)" },
        labelBgStyle: { fill: "var(--color-ink-900)" },
      });
    }
  }
  if (mode === "lineage") {
    const maxL = Math.max(0, ...lv.values()) + 1;
    let y = 0;
    for (const s of snippets.slice(0, 24)) {
      const srcs = s.sources.filter((x) => tables.some((t) => t.name === x));
      if (!srcs.length) continue;
      const role: SnippetNodeData["role"] = !selected ? "normal" : srcs.includes(selected) || srcs.some((x) => down.has(x)) ? "downstream" : "dim";
      nodes.push({ id: "snip:" + s.id, type: "snippet", position: { x: maxL * X + 40, y }, data: { title: s.title, kind: s.kind, role } satisfies SnippetNodeData });
      y += 96;
      for (const src of srcs) {
        const lit = role === "downstream";
        edges.push({ id: `${src}->snip:${s.id}`, source: src, sourceHandle: "out", target: "snip:" + s.id, targetHandle: "in", type: "default", animated: lit, style: { stroke: lit ? "var(--color-emerald-400)" : selected ? "var(--edge-dim)" : "var(--snippet)", strokeWidth: 1.4, strokeDasharray: "4 4" }, markerEnd: { type: MarkerType.ArrowClosed, color: lit ? "var(--color-emerald-400)" : "var(--snippet)" } });
      }
    }
  }
  return { nodes, edges };
}
