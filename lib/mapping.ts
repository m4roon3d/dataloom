import { mapType, quoteIdent, toDuckType } from "./ddl";
import { castTypes, fromDuck, strptimeTo, toDuck, translate, tsqlParse } from "./dialect";
import type { Column, Dialect, Table } from "./types";

/** Dialect an expression was written in. "duckdb" is the neutral form used by imports. */
export type Lang = Dialect | "duckdb";

export type Rule = "direct" | "trim" | "upper" | "lower" | "cast" | "default" | "parse_date" | "constant" | "custom";

export const RULES: { id: Rule; label: string; hint: string; needsArg?: string }[] = [
  { id: "direct", label: "Direct", hint: "Copy the value as is." },
  { id: "trim", label: "Trim", hint: "Remove leading and trailing spaces." },
  { id: "upper", label: "Trim + upper", hint: "Trim and upper-case, for codes." },
  { id: "lower", label: "Trim + lower", hint: "Trim and lower-case." },
  { id: "cast", label: "Cast to type", hint: "Convert to the target column's type." },
  { id: "default", label: "Default if null", hint: "Use a fallback when the source is empty.", needsArg: "Default value" },
  { id: "parse_date", label: "Parse date/time", hint: "Read text dates with a format such as %Y%m%d or %d/%m/%Y.", needsArg: "Format, e.g. %Y%m%d%H%M" },
  { id: "constant", label: "Constant", hint: "Same value on every row; no source needed.", needsArg: "Value" },
  { id: "custom", label: "Custom SQL", hint: "Any expression in your dialect. {src} stands for the source column.", needsArg: "Expression, e.g. CASE WHEN {src} = 'Y' THEN TRUE ELSE FALSE END" },
];

export interface MapRow {
  target: string;
  source: string; // `${nodeKey}::${column}` or ""
  rule: Rule;
  arg: string;
  note: string;
  auto?: number; // confidence of the automatic match, 0-100
  /** custom rules only: the dialect the expression was written in, so it can follow a dialect switch */
  lang?: Lang;
}

export type LoadMode = "append" | "full" | "merge" | "scd2";

/** How the mapped rows reach the target. Column names are target columns. */
export interface LoadConfig {
  mode: LoadMode;
  /** business key that identifies a row (merge and history) */
  keys: string[];
  /** column that says which version of a row is newest */
  order?: string;
  /** read only rows newer than the newest one already loaded */
  incremental?: boolean;
  /** history columns on the target */
  from: string;
  to: string;
  current: string;
}

/** A join that doesn't follow a foreign key. */
export interface ExtraJoin {
  id: string;
  table: string;
  kind: "left" | "inner";
  /** left: `${nodeKey}::${column}`, or `expr:…` for an expression in the neutral form. right: column on `table` */
  on: { left: string; right: string }[];
}

export interface Mapping {
  id: string;
  name: string;
  target: string;
  driver: string;
  rows: MapRow[];
  updatedAt: number;
  load?: LoadConfig;
  joins?: ExtraJoin[];
  /** row filter; refers to tables by alias (d is the source) */
  filter?: string;
  filterLang?: Lang;
  /** where the mapping came from, when it was imported */
  origin?: string;
}

/** A table reachable from the driver through foreign keys (many-to-one only, so rows never multiply). */
export interface JoinNode {
  key: string; // "d" for the driver, else "<parentKey>><fkColumn>"
  table: string;
  alias: string;
  parent?: string; // parent node key
  fkColumn?: string; // column on the parent node's table
  pkColumn?: string; // column on this table
  label: string;
  /** set for joins added by hand or by an import */
  extra?: ExtraJoin;
}

export function joinTree(driver: Table, tables: Table[], depth = 3, joins: ExtraJoin[] = []): JoinNode[] {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const out: JoinNode[] = [{ key: "d", table: driver.name, alias: "d", label: driver.name }];
  let frontier = [out[0]];
  let n = 1;
  for (let lvl = 0; lvl < depth; lvl++) {
    const next: JoinNode[] = [];
    for (const node of frontier) {
      const t = byName.get(node.table);
      if (!t) continue;
      for (const c of t.columns) {
        if (!c.fk || c.fk.table === t.name || !byName.has(c.fk.table)) continue;
        if (out.some((o) => o.table === c.fk!.table && o.parent === node.key && o.fkColumn === c.name)) continue;
        const j: JoinNode = { key: `${node.key}>${c.name}`, table: c.fk.table, alias: `j${n++}`, parent: node.key, fkColumn: c.name, pkColumn: c.fk.column, label: `${c.fk.table} via ${node.key === "d" ? "" : node.label.split(" via ")[0] + "."}${c.name}` };
        out.push(j);
        next.push(j);
      }
    }
    frontier = next;
  }
  joins.forEach((x, i) => {
    if (byName.has(x.table)) out.push({ key: `x:${x.id}`, table: x.table, alias: `x${i + 1}`, parent: x.on[0] && !x.on[0].left.startsWith("expr:") ? x.on[0].left.split("::")[0] : "d", label: `${x.table} (added join)`, extra: x });
  });
  return out;
}

export interface SourceOption {
  value: string;
  node: JoinNode;
  column: Column;
}

export function sourceOptions(nodes: JoinNode[], tables: Table[]): SourceOption[] {
  return nodes.flatMap((n) => {
    const t = tables.find((x) => x.name === n.table);
    return t ? t.columns.map((c) => ({ value: `${n.key}::${c.name}`, node: n, column: c })) : [];
  });
}

// ---------------- automatic matching ----------------

const SYN: Record<string, string> = { qty: "quantity", amt: "amount", dt: "date", desc: "description", descr: "description", num: "number", no: "number", nbr: "number", cd: "code", stat: "status", ts: "at", time: "at", datetime: "at", cust: "customer", prod: "product", addr: "address", ref: "reference", po: "order" };
const GENERIC = new Set(["id", "key", "code", "number", "at", "date", "name", "type", "status", "total", "amount", "flag", "value", "is", "count"]);
const tokens = (s: string) =>
  s
    .toLowerCase()
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((t) => SYN[t] ?? t)
    .filter((t) => !/^(src|tgt|raw|stg|in|out|the|[a-z]\d+|\d+)$/.test(t));

function score(target: string, source: string): number {
  const a = target.toLowerCase();
  const b = source.toLowerCase();
  if (a === b) return 100;
  const ta = tokens(target);
  const tb = tokens(source);
  if (ta.join("_") === tb.join("_") && ta.length) return 92;
  const A = new Set(ta);
  const B = new Set(tb);
  const shared = [...A].filter((x) => B.has(x));
  const inter = shared.length;
  if (!inter) return 0;
  // "id", "status" or "total" alone say nothing about which column it is
  if (shared.every((x) => GENERIC.has(x)) && inter < A.size) return 0;
  const jac = inter / new Set([...A, ...B]).size;
  const cover = inter / A.size;
  return Math.round(40 + 45 * Math.max(jac, cover * 0.85));
}

export function autoMap(target: Table, opts: SourceOption[], keep: MapRow[] = []): MapRow[] {
  return target.columns.map((tc) => {
    const prev = keep.find((r) => r.target === tc.name && (r.source || r.rule === "constant" || r.rule === "custom"));
    if (prev && prev.auto === undefined) return prev; // keep what the user set
    let best: SourceOption | null = null;
    let bestScore = 0;
    for (const o of opts) {
      let s = score(tc.name, o.column.name);
      if (!s) continue;
      if (o.node.key === "d") s += 3; // prefer the driver table
      if (o.node.key !== "d" && o.column.pk && o.node.pkColumn === o.column.name) s -= 10; // the join key itself: take it from the driver
      if (s > bestScore) {
        best = o;
        bestScore = s;
      }
    }
    if (!best || bestScore < 55) return { target: tc.name, source: "", rule: "direct", arg: "", note: "", auto: 0 };
    const rule: Rule = tc.category !== best.column.category ? (tc.category === "date" || tc.category === "timestamp") && best.column.category === "string" ? "parse_date" : "cast" : tc.category === "string" && best.column.category === "string" ? "trim" : "direct";
    return { target: tc.name, source: best.value, rule, arg: rule === "parse_date" ? "%Y-%m-%d" : "", note: "", auto: Math.min(100, bestScore) };
  });
}

// ---------------- SQL generation ----------------

function literal(v: string, c: Column | undefined): string {
  const t = v.trim();
  if (/^'.*'$/.test(t) || /^null$/i.test(t)) return t;
  if (c?.category === "number" && /^-?\d+(\.\d+)?$/.test(t)) return t;
  if (c?.category === "boolean" && /^(true|false)$/i.test(t)) return t.toUpperCase();
  return `'${t.replace(/'/g, "''")}'`;
}

export interface Ctx {
  target: Table;
  driver: Table;
  nodes: JoinNode[];
  options: SourceOption[];
  dialect: Dialect;
}

export function context(m: Mapping, tables: Table[], dialect: Dialect): Ctx | null {
  const target = tables.find((t) => t.name === m.target);
  const driver = tables.find((t) => t.name === m.driver);
  if (!target || !driver) return null;
  const nodes = joinTree(driver, tables, 3, m.joins);
  return { target, driver, nodes, options: sourceOptions(nodes, tables), dialect };
}

/** Move an expression from the dialect it was written in to another one. */
export function inDialect(expr: string, from: Lang, to: Lang): string {
  if (from === to) return expr;
  if (to === "duckdb") return toDuck(expr, from).sql;
  if (from === "duckdb") return castTypes(fromDuck(expr, to).sql, to);
  return translate(expr, from, to).sql;
}

/** The value expression for one row, in the given dialect ("duckdb" for the sandbox). */
export function rowExpr(r: MapRow, ctx: Ctx, d: Lang): string | null {
  const tc = ctx.target.columns.find((c) => c.name === r.target);
  const opt = ctx.options.find((o) => o.value === r.source);
  const qd = d === "duckdb" ? "postgres" : d;
  const src = opt ? `${opt.node.alias}.${quoteIdent(opt.column.name, qd)}` : "NULL";
  if (!opt && r.rule !== "constant" && r.rule !== "custom") return null;
  const castTo = tc ? (d === "duckdb" ? toDuckType(tc.type) : mapType(tc, d)) : "VARCHAR";
  const text = (e: string) => (opt && opt.column.category !== "string" ? `CAST(${e} AS ${d === "duckdb" || d === "postgres" || d === "snowflake" ? "VARCHAR" : d === "tsql" ? "NVARCHAR(4000)" : "STRING"})` : e);
  switch (r.rule) {
    case "direct":
      return src;
    case "trim":
      return `TRIM(${text(src)})`;
    case "upper":
      return `UPPER(TRIM(${text(src)}))`;
    case "lower":
      return `LOWER(TRIM(${text(src)}))`;
    case "cast":
      // Snowflake's TRY_CAST only takes text input
      if (d === "duckdb") return `TRY_CAST(${src} AS ${castTo})`;
      if (d === "bigquery") return `SAFE_CAST(${src} AS ${castTo})`;
      if (d === "postgres" || (d === "snowflake" && opt && opt.column.category !== "string")) return `CAST(${src} AS ${castTo})`;
      return `TRY_CAST(${src} AS ${castTo})`;
    case "default":
      // blank text counts as missing too
      return opt && opt.column.category === "string" ? `COALESCE(NULLIF(TRIM(${src}), ''), ${literal(r.arg, tc)})` : `COALESCE(${src}, ${literal(r.arg, tc)})`;
    case "constant":
      return r.arg.trim() ? literal(r.arg, tc) : "NULL";
    case "parse_date": {
      const fmt = r.arg.trim() || "%Y-%m-%d";
      const e = text(src);
      const asDate = tc?.category === "date";
      switch (d) {
        case "duckdb":
          return asDate ? `CAST(TRY_STRPTIME(TRIM(${e}), '${fmt}') AS DATE)` : `TRY_STRPTIME(TRIM(${e}), '${fmt}')`;
        case "bigquery":
          return asDate ? `SAFE.PARSE_DATE('${fmt}', TRIM(${e}))` : `SAFE.PARSE_TIMESTAMP('${fmt}', TRIM(${e}))`;
        case "snowflake":
          return asDate ? `TRY_TO_DATE(TRIM(${e}), '${strptimeTo(fmt, d)}')` : `TRY_TO_TIMESTAMP(TRIM(${e}), '${strptimeTo(fmt, d)}')`;
        case "postgres":
          return asDate ? `TO_DATE(TRIM(${e}), '${strptimeTo(fmt, d)}')` : `TO_TIMESTAMP(TRIM(${e}), '${strptimeTo(fmt, d)}')`;
        case "databricks":
          return asDate ? `TO_DATE(TRIM(${e}), '${strptimeTo(fmt, d)}')` : `TO_TIMESTAMP(TRIM(${e}), '${strptimeTo(fmt, d)}')`;
        case "tsql":
          return tsqlParse(`TRIM(${e})`, fmt, asDate ? "DATE" : "DATETIME2");
      }
      return null;
    }
    case "custom": {
      if (!r.arg.trim()) return null;
      const lang = r.lang ?? ctx.dialect;
      const own = opt ? `${opt.node.alias}.${quoteIdent(opt.column.name, lang === "duckdb" ? "postgres" : lang)}` : "NULL";
      return inDialect(r.arg.replaceAll("{src}", own), lang, d);
    }
  }
}

function neededNodes(m: Mapping, ctx: Ctx): JoinNode[] {
  const keys = new Set<string>();
  const add = (k: string) => {
    if (!k || k === "d" || keys.has(k)) return;
    const n = ctx.nodes.find((x) => x.key === k);
    if (!n) return;
    keys.add(k);
    if (n.extra) n.extra.on.forEach((o) => (o.left.startsWith("expr:") ? byAlias(o.left) : add(o.left.split("::")[0])));
    else if (n.parent) add(n.parent);
  };
  const byAlias = (text: string): void => {
    for (const n of ctx.nodes) if (new RegExp(`\\b${n.alias}\\.`).test(text)) add(n.key);
  };
  for (const r of m.rows) {
    add(r.source.split("::")[0]);
    if (r.rule === "custom") byAlias(r.arg); // custom expressions may name other joins by alias
  }
  if (m.filter) byAlias(m.filter);
  for (const n of ctx.nodes) if (n.extra?.kind === "inner") add(n.key); // an inner join always decides which rows survive
  return ctx.nodes.filter((n) => n.key !== "d" && keys.has(n.key));
}

/** The ON condition for a join, as text. */
export function joinOn(n: JoinNode, ctx: Ctx, d: Lang): string {
  const qd = d === "duckdb" ? "postgres" : d;
  const alias = (k: string) => ctx.nodes.find((x) => x.key === k)?.alias ?? "d";
  if (n.extra)
    return (
      n.extra.on
        .map((o) => {
          if (o.left.startsWith("expr:")) return `${n.alias}.${quoteIdent(o.right, qd)} = ${inDialect(o.left.slice(5), "duckdb", d)}`;
          const [k, c] = o.left.split("::");
          return `${n.alias}.${quoteIdent(o.right, qd)} = ${alias(k)}.${quoteIdent(c ?? "", qd)}`;
        })
        .join(" AND ") || (qd === "tsql" ? "1 = 1" : "TRUE")
    );
  return `${n.alias}.${quoteIdent(n.pkColumn!, qd)} = ${alias(n.parent!)}.${quoteIdent(n.fkColumn!, qd)}`;
}

/** FROM, joins and the mapping's own filter. `where` adds further conditions. */
export function fromClause(m: Mapping, ctx: Ctx, tableRef: (t: string) => string, d: Lang, where: string[] = []): string {
  const lines = [`FROM ${tableRef(ctx.driver.name)} AS d`];
  for (const n of neededNodes(m, ctx)) lines.push(`${n.extra?.kind === "inner" ? "INNER" : "LEFT"} JOIN ${tableRef(n.table)} AS ${n.alias}\n  ON ${joinOn(n, ctx, d)}`);
  const conds = [m.filter?.trim() ? `(${inDialect(m.filter.trim(), m.filterLang ?? ctx.dialect, d)})` : "", ...where].filter(Boolean);
  if (conds.length) lines.push(`WHERE ${conds.join("\n  AND ")}`);
  return lines.join("\n");
}

export function selectList(m: Mapping, ctx: Ctx, d: Lang, skip: string[] = []): string[] {
  const qd = d === "duckdb" ? "postgres" : d;
  return ctx.target.columns.filter((c) => !skip.includes(c.name)).map((tc) => {
    const r = m.rows.find((x) => x.target === tc.name);
    const e = r ? rowExpr(r, ctx, d) : null;
    return `${e ?? "NULL"} AS ${quoteIdent(tc.name, qd)}`;
  });
}

/** Query used by the sandbox preview and checks. */
export function previewSQL(m: Mapping, ctx: Ctx): string {
  return `SELECT\n  ${selectList(m, ctx, "duckdb").join(",\n  ")}\n${fromClause(m, ctx, (t) => `"${t}"`, "duckdb")}`;
}

// ---------------- STTM sheet ----------------

export const STTM_HEADERS = ["Target Table", "Target Column", "Target Type", "Nullable", "Key", "Source Table", "Source Column", "Source Type", "Join Path", "Transformation Rule", "Transformation Logic", "Business Rule / Notes", "Status"];

export function sttmRows(m: Mapping, ctx: Ctx, d: Dialect): string[][] {
  return ctx.target.columns.map((tc) => {
    const r = m.rows.find((x) => x.target === tc.name);
    const opt = ctx.options.find((o) => o.value === r?.source);
    const expr = r ? rowExpr(r, ctx, d) : null;
    const path: string[] = [];
    if (opt && opt.node.key !== "d") {
      let cur: JoinNode | undefined = opt.node;
      while (cur && cur.key !== "d") {
        const parent: JoinNode | undefined = ctx.nodes.find((n) => n.key === cur!.parent);
        if (cur.extra) path.unshift(cur.extra.on.map((o) => o.left.startsWith("expr:") ? `${o.left.slice(5)} = ${cur!.table}.${o.right}` : `${ctx.nodes.find((n) => n.key === o.left.split("::")[0])?.table ?? "?"}.${o.left.split("::")[1]} = ${cur!.table}.${o.right}`).join(" AND "));
        else path.unshift(`${parent?.table}.${cur.fkColumn} = ${cur.table}.${cur.pkColumn}`);
        cur = parent;
      }
    }
    const rule = r ? RULES.find((x) => x.id === r.rule)!.label + (r.arg && r.rule !== "custom" ? ` (${r.arg})` : "") : "";
    return [
      ctx.target.name,
      tc.name,
      mapType(tc, d),
      tc.pk || tc.nullable === false ? "N" : "Y",
      [tc.pk ? "PK" : "", tc.fk ? `FK → ${tc.fk.table}.${tc.fk.column}` : ""].filter(Boolean).join(", "),
      opt ? opt.node.table : r?.rule === "constant" ? "(constant)" : "",
      opt ? opt.column.name : "",
      opt ? opt.column.type : "",
      path.join(" → "),
      expr ? rule : "",
      expr ?? "",
      r?.note ?? "",
      expr ? "Mapped" : tc.pk || tc.nullable === false ? "Unmapped (required)" : "Unmapped",
    ];
  });
}

export function sttmCSV(m: Mapping, ctx: Ctx, d: Dialect): string {
  const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return "\uFEFF" + [STTM_HEADERS, ...sttmRows(m, ctx, d)].map((r) => r.map(cell).join(",")).join("\r\n");
}

// ---------------- checks ----------------

export interface Check {
  level: "error" | "warn" | "ok";
  column?: string;
  text: string;
}

/** SQL for the sandbox checks: cast failures, nulls in required columns, duplicate keys, orphan foreign keys. */
export function checkQueries(m: Mapping, ctx: Ctx, tables: Table[], skip: string[] = []): { sql: string; describe: (row: Record<string, unknown>) => Check[] } {
  const sel = selectList(m, ctx, "duckdb", skip);
  const parts: string[] = ["COUNT(*) AS n_rows"];
  const tcols = ctx.target.columns.filter((c) => !skip.includes(c.name));
  tcols.forEach((c, i) => {
    const q = `"${c.name}"`;
    parts.push(`COUNT(*) FILTER (WHERE ${q} IS NOT NULL AND TRY_CAST(${q} AS ${toDuckType(c.type)}) IS NULL) AS bad${i}`);
    parts.push(`COUNT(*) FILTER (WHERE ${q} IS NULL) AS nul${i}`);
    if (c.pk) parts.push(`COUNT(${q}) - COUNT(DISTINCT ${q}) AS dup${i}`);
    if (c.fk && tables.some((t) => t.name === c.fk!.table)) parts.push(`COUNT(*) FILTER (WHERE ${q} IS NOT NULL AND CAST(${q} AS VARCHAR) NOT IN (SELECT CAST("${c.fk.column}" AS VARCHAR) FROM "${c.fk.table}" WHERE "${c.fk.column}" IS NOT NULL)) AS orph${i}`);
  });
  const sql = `WITH out AS (\nSELECT\n  ${sel.join(",\n  ")}\n${fromClause(m, ctx, (t) => `"${t}"`, "duckdb")}\n)\nSELECT ${parts.join(", ")} FROM out`;
  return {
    sql,
    describe: (row) => {
      const out: Check[] = [];
      const n = Number(row.n_rows);
      tcols.forEach((c, i) => {
        const mapped = m.rows.some((r) => r.target === c.name && rowExpr(r, ctx, "duckdb"));
        const required = c.pk || c.nullable === false;
        const bad = Number(row[`bad${i}`] ?? 0);
        const nul = Number(row[`nul${i}`] ?? 0);
        const dup = Number(row[`dup${i}`] ?? 0);
        const orph = Number(row[`orph${i}`] ?? 0);
        if (!mapped && required) out.push({ level: "error", column: c.name, text: "Required column has no source." });
        else if (!mapped) out.push({ level: "warn", column: c.name, text: "No source: loads as NULL." });
        if (bad) out.push({ level: "error", column: c.name, text: `${bad} value${bad > 1 ? "s" : ""} won't convert to ${c.type}.` });
        if (mapped && required && nul) out.push({ level: "error", column: c.name, text: `${nul} of ${n} rows are NULL but the column is required. Check the parse format or add a default.` });
        else if (mapped && nul && nul === n && n > 0) out.push({ level: "warn", column: c.name, text: "Every row is NULL. The rule may not match the data." });
        if (dup) out.push({ level: "error", column: c.name, text: `${dup} duplicate key value${dup > 1 ? "s" : ""}.` });
        if (orph) out.push({ level: "warn", column: c.name, text: `${orph} value${orph > 1 ? "s" : ""} not found in ${c.fk!.table}.${c.fk!.column}.` });
      });
      if (!out.some((x) => x.level !== "ok")) out.push({ level: "ok", text: `All ${tcols.length} target columns pass on ${n.toLocaleString()} rows.` });
      return out;
    },
  };
}

/**
 * Tables made from a mapping sheet or an ETL export start with invented rows. Shape those rows
 * like the mapping says the source looks, so the checks speak about the mapping and not about the filler.
 */
export function shapeStandIns(mappings: Mapping[], made: Table[]) {
  const by = new Map(made.map((t) => [t.name.toLowerCase(), t]));
  for (const m of mappings) {
    const src = by.get(m.driver.toLowerCase());
    if (!src) continue;
    const target = made.find((t) => t.name === m.target);
    for (const r of m.rows) {
      const [node, name] = r.source.split("::");
      const c = node === "d" ? src.columns.find((x) => x.name === name) : undefined;
      if (!c) continue;
      if (r.rule === "parse_date" && r.arg && c.category === "string") c.dateText = r.arg;
      const tc = target?.columns.find((x) => x.name === r.target);
      if (tc && (tc.pk || tc.nullable === false) && r.rule !== "default") c.nullable = false;
    }
  }
}
