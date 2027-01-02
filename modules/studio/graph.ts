import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { Table } from "@/lib/types";
import type { TableNodeData } from "./TableNode";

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

export function buildGraph(tables: Table[], selected: string | null) {
  const lv = levels(tables);
  const { up, down } = lineageSets(tables, selected);
  const cols = new Map<number, number>();
  const nodes: Node[] = [];
  const X = 330;
  const sorted = [...tables].sort((a, b) => (lv.get(a.name)! - lv.get(b.name)!) || a.name.localeCompare(b.name));
  for (const t of sorted) {
    const l = lv.get(t.name) ?? 0;
    const y = cols.get(l) ?? 0;
    const h = 38 + t.columns.length * 22 + 10;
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
      const color = !selected ? "var(--edge)" : lit ? (down.has(t.name) && parent !== selected ? "var(--color-good-400)" : t.name === selected || up.has(parent) ? "var(--color-thread-400)" : "var(--color-good-400)") : "var(--edge-dim)";
      edges.push({
        id: `${t.name}.${c.name}->${parent}`,
        source: t.name,
        sourceHandle: `l-${c.name}`,
        target: parent,
        targetHandle: `r-${c.fk.column}`,
        type: "smoothstep",
        
        style: { stroke: color, strokeWidth: lit ? 1.8 : 1.2, strokeDasharray: c.fk.inferred ? "5 4" : undefined },
        markerStart: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
      });
    }
  }
  return { nodes, edges };
}
