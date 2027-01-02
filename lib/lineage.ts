import { context, joinOn, RULES, rowExpr, type Mapping } from "./mapping";
import type { Dialect, Snippet, Table } from "./types";

/** Column-level lineage, read from the mappings. */

export interface ColRef {
  table: string;
  column: string;
}
export type EdgeKind = "value" | "join";
export interface LineageEdge {
  id: string;
  from: ColRef;
  to: ColRef;
  /** value: the data itself. join: decides which row is looked up. */
  kind: EdgeKind;
  mappingId: string;
  mapping: string;
  rule: string;
  sql: string;
  note: string;
}
export interface RowFilter {
  mappingId: string;
  mapping: string;
  target: string;
  sql: string;
  cols: ColRef[];
}
export interface Lineage {
  edges: LineageEdge[];
  filters: RowFilter[];
  /** tables in load order, with the level they sit at */
  levels: Map<string, number>;
}

export const colKey = (c: ColRef) => `${c.table}\u0000${c.column}`;

export function buildLineage(mappings: Mapping[], tables: Table[], dialect: Dialect): Lineage {
  const edges: LineageEdge[] = [];
  const filters: RowFilter[] = [];
  const feeds: [string, string][] = [];
  for (const m of mappings) {
    const ctx = context(m, tables, dialect);
    if (!ctx) continue;
    const cols = (text: string): { key: string; table: string; column: string }[] => {
      const out: { key: string; table: string; column: string }[] = [];
      for (const n of ctx.nodes) {
        const t = tables.find((x) => x.name === n.table);
        for (const hit of text.matchAll(new RegExp(`(?<![\\w.])${n.alias}\\.(?:"([^"]+)"|\`([^\`]+)\`|\\[([^\\]]+)\\]|(\\w+))`, "g"))) {
          const name = hit[1] ?? hit[2] ?? hit[3] ?? hit[4];
          const c = t?.columns.find((x) => x.name.toLowerCase() === name.toLowerCase());
          if (c && !out.some((o) => o.key === n.key && o.column === c.name)) out.push({ key: n.key, table: n.table, column: c.name });
        }
      }
      return out;
    };
    for (const tc of ctx.target.columns) {
      const r = m.rows.find((x) => x.target === tc.name);
      const sql = r ? rowExpr(r, ctx, dialect) : null;
      if (!r || !sql) continue;
      const refs = cols(rowExpr(r, ctx, "duckdb") ?? "");
      const to = { table: m.target, column: tc.name };
      const add = (from: ColRef, kind: EdgeKind) => {
        const id = `${m.id}:${colKey(from)}>${tc.name}:${kind}`;
        if (edges.some((e) => e.id === id) || (from.table === to.table && from.column === to.column)) return;
        edges.push({ id, from, to, kind, mappingId: m.id, mapping: m.name, rule: RULES.find((x) => x.id === r.rule)?.label ?? r.rule, sql, note: r.note });
        if (from.table !== to.table) feeds.push([from.table, to.table]);
      };
      for (const c of refs) add({ table: c.table, column: c.column }, "value");
      // a looked-up value also depends on the columns that find its row
      const seen = new Set<string>();
      const viaJoin = (key: string) => {
        const n = ctx.nodes.find((x) => x.key === key);
        if (!n || key === "d" || seen.has(key)) return;
        seen.add(key);
        for (const c of cols(joinOn(n, ctx, "duckdb"))) {
          if (!refs.some((x) => x.table === c.table && x.column === c.column)) add({ table: c.table, column: c.column }, "join");
          viaJoin(c.key);
        }
      };
      for (const c of refs) viaJoin(c.key);
    }
    if (m.filter?.trim()) filters.push({ mappingId: m.id, mapping: m.name, target: m.target, sql: m.filter.trim(), cols: cols(m.filter).map(({ table, column }) => ({ table, column })) });
  }
  // longest path, so a table always sits to the right of everything that feeds it
  const levels = new Map<string, number>();
  const level = (t: string, path: Set<string>): number => {
    if (levels.has(t)) return levels.get(t)!;
    if (path.has(t)) return 0;
    path.add(t);
    const l = Math.max(-1, ...feeds.filter(([, b]) => b === t).map(([a]) => level(a, path))) + 1;
    path.delete(t);
    levels.set(t, l);
    return l;
  };
  for (const [a, b] of feeds) level(a, new Set()), level(b, new Set());
  return { edges, filters, levels };
}

export interface Trace {
  start: ColRef;
  up: { edge: LineageEdge; depth: number }[];
  down: { edge: LineageEdge; depth: number }[];
  upCols: Set<string>;
  downCols: Set<string>;
  edgeIds: Set<string>;
  /** loads whose row filter uses this column or something derived from it */
  filters: RowFilter[];
  /** saved code that reads this column or something derived from it */
  snippets: { snippet: Snippet; via: ColRef }[];
}

export function trace(l: Lineage, start: ColRef, snippets: Snippet[] = []): Trace {
  const walk = (dir: "up" | "down") => {
    const out: { edge: LineageEdge; depth: number }[] = [];
    const cols = new Set<string>([colKey(start)]);
    let front = [start];
    for (let depth = 1; front.length && depth < 30; depth++) {
      const next: ColRef[] = [];
      for (const c of front)
        for (const e of l.edges) {
          const near = dir === "up" ? e.to : e.from;
          const far = dir === "up" ? e.from : e.to;
          if (colKey(near) !== colKey(c) || out.some((o) => o.edge.id === e.id)) continue;
          out.push({ edge: e, depth });
          if (!cols.has(colKey(far))) cols.add(colKey(far)), next.push(far);
        }
      front = next;
    }
    cols.delete(colKey(start));
    return { out, cols };
  };
  const u = walk("up");
  const d = walk("down");
  const reach = [start, ...[...d.cols].map((k) => ({ table: k.split("\u0000")[0], column: k.split("\u0000")[1] }))];
  const used: Trace["snippets"] = [];
  for (const s of snippets) {
    const code = s.files.map((f) => f.content).join("\n");
    const via = reach.find((c) => s.sources.includes(c.table) && new RegExp(`\\b${c.column}\\b`, "i").test(code));
    if (via) used.push({ snippet: s, via });
  }
  return { start, up: u.out, down: d.out, upCols: u.cols, downCols: d.cols, edgeIds: new Set([...u.out, ...d.out].map((x) => x.edge.id)), filters: l.filters.filter((f) => f.cols.some((c) => reach.some((r) => colKey(r) === colKey(c)))), snippets: used };
}

export function lineageCSV(l: Lineage): string {
  const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return ["Source table,Source column,Target table,Target column,Kind,Rule,Logic,Mapping,Notes", ...l.edges.map((e) => [e.from.table, e.from.column, e.to.table, e.to.column, e.kind === "value" ? "Value" : "Join key", e.rule, e.sql, e.mapping, e.note].map(cell).join(","))].join("\r\n");
}
