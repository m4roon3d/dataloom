import { mapType, quoteIdent, toDuckType } from "./ddl";
import { toDuck } from "./dialect";
import type { Column, Dialect, Table } from "./types";

export type Rule = "direct" | "trim" | "upper" | "lower" | "cast" | "default" | "parse_date" | "constant" | "custom";

export const RULES: { id: Rule; label: string; hint: string; needsArg?: string }[] = [
  { id: "direct", label: "Direct", hint: "Copy the value as is." },
  { id: "trim", label: "Trim", hint: "Remove leading and trailing spaces." },
  { id: "upper", label: "Trim + upper", hint: "Trim and upper-case, for codes." },
  { id: "lower", label: "Trim + lower", hint: "Trim and lower-case." },
  { id: "cast", label: "Cast to target type", hint: "Convert to the target column's type." },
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
}

export interface Mapping {
  id: string;
  name: string;
  target: string;
  driver: string;
  rows: MapRow[];
  updatedAt: number;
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
}

export function joinTree(driver: Table, tables: Table[], depth = 2): JoinNode[] {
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

function strptimeTo(fmt: string, d: Dialect): string {
  if (d === "bigquery") return fmt;
  const sfpg: Record<string, string> = { "%Y": "YYYY", "%y": "YY", "%m": "MM", "%d": "DD", "%H": "HH24", "%M": "MI", "%S": "SS", "%b": "MON", "%f": "FF" };
  const spark: Record<string, string> = { "%Y": "yyyy", "%y": "yy", "%m": "MM", "%d": "dd", "%H": "HH", "%M": "mm", "%S": "ss", "%b": "MMM", "%f": "SSSSSS" };
  const map = d === "databricks" ? spark : sfpg;
  return fmt.replace(/%[a-zA-Z]/g, (t) => map[t] ?? t);
}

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
  const nodes = joinTree(driver, tables);
  return { target, driver, nodes, options: sourceOptions(nodes, tables), dialect };
}

/** The value expression for one row, in the given dialect ("duckdb" for the sandbox). */
export function rowExpr(r: MapRow, ctx: Ctx, d: Dialect | "duckdb"): string | null {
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
          return `TRY_CONVERT(${asDate ? "DATE" : "DATETIME2"}, TRIM(${e})) /* format ${fmt}: add a CONVERT style if needed */`;
      }
      return null;
    }
    case "custom": {
      if (!r.arg.trim()) return null;
      const body = r.arg.replaceAll("{src}", src);
      // custom expressions are written in the workspace dialect; the sandbox translates them
      return d === "duckdb" ? toDuck(body, ctx.dialect).sql : body;
    }
  }
}

function neededNodes(m: Mapping, ctx: Ctx): JoinNode[] {
  const keys = new Set<string>();
  for (const r of m.rows) {
    const k = r.source.split("::")[0];
    if (!k) continue;
    let cur: string | undefined = k;
    while (cur && cur !== "d") {
      keys.add(cur);
      cur = ctx.nodes.find((n) => n.key === cur)?.parent;
    }
    // custom expressions may name other joins by alias
    if (r.rule === "custom") for (const n of ctx.nodes) if (new RegExp(`\\b${n.alias}\\.`).test(r.arg)) keys.add(n.key);
  }
  return ctx.nodes.filter((n) => n.key !== "d" && keys.has(n.key));
}

function fromClause(m: Mapping, ctx: Ctx, tableRef: (t: string) => string, qd: Dialect): string {
  const lines = [`FROM ${tableRef(ctx.driver.name)} AS d`];
  for (const n of neededNodes(m, ctx)) {
    const parent = ctx.nodes.find((x) => x.key === n.parent)!;
    lines.push(`LEFT JOIN ${tableRef(n.table)} AS ${n.alias}\n  ON ${n.alias}.${quoteIdent(n.pkColumn!, qd)} = ${parent.alias}.${quoteIdent(n.fkColumn!, qd)}`);
  }
  return lines.join("\n");
}

export function selectList(m: Mapping, ctx: Ctx, d: Dialect | "duckdb"): string[] {
  const qd = d === "duckdb" ? "postgres" : d;
  return ctx.target.columns.map((tc) => {
    const r = m.rows.find((x) => x.target === tc.name);
    const e = r ? rowExpr(r, ctx, d) : null;
    return `${e ?? "NULL"} AS ${quoteIdent(tc.name, qd)}`;
  });
}

/** Query used by the sandbox preview and checks. */
export function previewSQL(m: Mapping, ctx: Ctx): string {
  return `SELECT\n  ${selectList(m, ctx, "duckdb").join(",\n  ")}\n${fromClause(m, ctx, (t) => `"${t}"`, "postgres")}`;
}

export function insertSQL(m: Mapping, ctx: Ctx, d: Dialect): string {
  const cols = ctx.target.columns.map((c) => quoteIdent(c.name, d));
  const unmapped = ctx.target.columns.filter((c) => !m.rows.some((r) => r.target === c.name && rowExpr(r, ctx, d)));
  return [
    `-- ${m.name}: load ${ctx.target.name} from ${ctx.driver.name}`,
    `-- Generated by dataloom from the source-to-target mapping.${unmapped.length ? `\n-- Unmapped (loaded as NULL): ${unmapped.map((c) => c.name).join(", ")}` : ""}`,
    `INSERT INTO ${quoteIdent(ctx.target.name, d)} (${cols.join(", ")})`,
    `SELECT\n  ${selectList(m, ctx, d).join(",\n  ")}`,
    fromClause(m, ctx, (t) => quoteIdent(t, d), d) + ";",
  ].join("\n");
}

export function dbtModel(m: Mapping, ctx: Ctx, d: Dialect): { sql: string; yml: string } {
  const sql = [
    `{{ config(materialized='table') }}`,
    ``,
    `-- ${m.name}: ${ctx.target.name} from ${ctx.driver.name} (generated by dataloom)`,
    `select\n  ${selectList(m, ctx, d).join(",\n  ")}`,
    fromClause(m, ctx, (t) => `{{ ref('${t}') }}`, d).replace(/^FROM/m, "from").replace(/LEFT JOIN/g, "left join").replace(/ ON /g, " on ").replace(/\n  ON /g, "\n  on "),
  ].join("\n");
  const y = ["version: 2", "", "models:", `  - name: ${ctx.target.name}`, `    description: "Built from ${ctx.driver.name} by the ${m.name.replace(/"/g, "'")} mapping"`, "    columns:"];
  for (const c of ctx.target.columns) {
    const r = m.rows.find((x) => x.target === c.name);
    const opt = ctx.options.find((o) => o.value === r?.source);
    const desc = [r?.note, opt ? `From ${opt.node.table}.${opt.column.name}${r && r.rule !== "direct" ? ` (${RULES.find((x) => x.id === r.rule)?.label.toLowerCase()})` : ""}` : r?.rule === "constant" ? `Constant ${r.arg}` : ""].filter(Boolean).join(". ");
    y.push(`      - name: ${c.name}`);
    if (desc) y.push(`        description: ${JSON.stringify(desc)}`);
    const tests: string[] = [];
    if (c.pk || c.nullable === false) tests.push("          - not_null");
    if (c.pk) tests.push("          - unique");
    if (c.fk) tests.push("          - relationships:", `              to: ref('${c.fk.table}')`, `              field: ${c.fk.column}`);
    if (tests.length) y.push("        tests:", ...tests);
  }
  return { sql: sql + "\n", yml: y.join("\n") + "\n" };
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
        path.unshift(`${parent?.table}.${cur.fkColumn} = ${cur.table}.${cur.pkColumn}`);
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
export function checkQueries(m: Mapping, ctx: Ctx, tables: Table[]): { sql: string; describe: (row: Record<string, unknown>) => Check[] } {
  const sel = selectList(m, ctx, "duckdb");
  const parts: string[] = ["COUNT(*) AS n_rows"];
  const tcols = ctx.target.columns;
  tcols.forEach((c, i) => {
    const q = `"${c.name}"`;
    parts.push(`COUNT(*) FILTER (WHERE ${q} IS NOT NULL AND TRY_CAST(${q} AS ${toDuckType(c.type)}) IS NULL) AS bad${i}`);
    parts.push(`COUNT(*) FILTER (WHERE ${q} IS NULL) AS nul${i}`);
    if (c.pk) parts.push(`COUNT(${q}) - COUNT(DISTINCT ${q}) AS dup${i}`);
    if (c.fk && tables.some((t) => t.name === c.fk!.table)) parts.push(`COUNT(*) FILTER (WHERE ${q} IS NOT NULL AND CAST(${q} AS VARCHAR) NOT IN (SELECT CAST("${c.fk.column}" AS VARCHAR) FROM "${c.fk.table}" WHERE "${c.fk.column}" IS NOT NULL)) AS orph${i}`);
  });
  const sql = `WITH out AS (\nSELECT\n  ${sel.join(",\n  ")}\n${fromClause(m, ctx, (t) => `"${t}"`, "postgres")}\n)\nSELECT ${parts.join(", ")} FROM out`;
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

// ---------------- demo ----------------

/** A raw EDI 214 extract (one row per AT7 status segment) with typical problems. */
export function demoEdi214(): string {
  let seed = 214;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const codes = ["X3", "AF", "X6", "X6", "X1", "D1"];
  const cities = ["BENGALURU", "Chennai", "MUMBAI", "Pune ", "Hyderabad", "DELHI"];
  const lines = ["isa_control_no,shipment_id,scac,at7_status_code,at7_reason_code,at7_date_time,ms1_city,ms1_country,l11_reference"];
  for (let i = 0; i < 240; i++) {
    const ship = rnd() < 0.03 ? 90000 + i : 1 + Math.floor(rnd() * 600); // a few ids the TMS has never seen
    let code = codes[Math.floor(rnd() * codes.length)];
    if (rnd() < 0.06) code = ` ${code.toLowerCase()}`;
    const reason = rnd() < 0.8 ? "NS" : rnd() < 0.5 ? "" : "AG";
    const d = new Date(Date.UTC(2026, 10, 1) + Math.floor(rnd() * 55 * 24 * 60) * 60000);
    let dt = d.toISOString().slice(0, 16).replace(/[-T:]/g, "");
    if (rnd() < 0.02) dt = "000000000000"; // bad date from the carrier
    const city = cities[Math.floor(rnd() * cities.length)];
    lines.push([100000 + i, ship, ["SWFT", "BLHL", "NSLG", "DLVF"][Math.floor(rnd() * 4)], code, reason, dt, city, "IN", `PO-${400000 + Math.floor(rnd() * 99999)}`].join(","));
  }
  return lines.join("\n");
}

export function demoMapping(id: string): Mapping {
  return {
    id,
    name: "EDI 214 to shipment_events",
    target: "shipment_events",
    driver: "raw_edi_214",
    updatedAt: Date.now(),
    rows: [
      { target: "event_id", source: "d::isa_control_no", rule: "cast", arg: "", note: "ISA control number is unique per status message" },
      { target: "shipment_id", source: "d::shipment_id", rule: "direct", arg: "", note: "B10 shipment id from the carrier" },
      { target: "edi_status_code", source: "d::at7_status_code", rule: "upper", arg: "", note: "AT7-01 status code; carriers send mixed case" },
      { target: "reason_code", source: "d::at7_reason_code", rule: "default", arg: "NS", note: "AT7-02; NS (normal status) when blank" },
      { target: "event_at", source: "d::at7_date_time", rule: "parse_date", arg: "%Y%m%d%H%M", note: "AT7-05 date + AT7-06 time, local to the event city" },
      { target: "city", source: "d::ms1_city", rule: "trim", arg: "", note: "MS1-01 city" },
    ],
  };
}
