import { mapType, quoteIdent, toDuckType } from "./ddl";
import { fromClause, RULES, rowExpr, selectList, type Ctx, type LoadConfig, type LoadMode, type Mapping } from "./mapping";
import type { CodeFile, Column, Dialect } from "./types";

export const LOAD_MODES: { id: LoadMode; label: string; hint: string }[] = [
  { id: "append", label: "Append", hint: "Add every mapped row to the target. Suits events and logs." },
  { id: "full", label: "Full refresh", hint: "Empty the target and load it again. Simple, and right for small tables." },
  { id: "merge", label: "Merge", hint: "Insert new keys and update the ones that changed. The target keeps the latest version only." },
  { id: "scd2", label: "Keep history", hint: "Slowly changing dimension, type 2. A change closes the current row and adds a new one, so you can see the value on any date." },
];

const find = (cols: Column[], re: RegExp, fallback: string) => cols.find((c) => re.test(c.name))?.name ?? fallback;

/** Load settings with sensible defaults for this target. */
export function loadOf(m: Mapping, cols: Column[]): LoadConfig {
  const pk = cols.filter((c) => c.pk).map((c) => c.name);
  const base: LoadConfig = {
    mode: "append",
    keys: pk.length ? pk : cols.slice(0, 1).map((c) => c.name),
    order: (cols.find((c) => c.category === "timestamp" && /updat|modif|chang/i.test(c.name)) ?? cols.find((c) => c.category === "timestamp" && /event|sent|status_at|_at$/i.test(c.name) && !/valid_|effective|expir|^end/i.test(c.name)))?.name,
    incremental: false,
    from: find(cols, /^(valid_from|effective_from|eff_from|effective_start|start_date|row_start|valid_from_dt|dbt_valid_from)$/i, "valid_from"),
    to: find(cols, /^(valid_to|effective_to|eff_to|effective_end|end_date|row_end|valid_to_dt|dbt_valid_to)$/i, "valid_to"),
    current: find(cols, /^(is_current|current_flag|is_active_row|current_ind|is_latest)$/i, "is_current"),
  };
  const cfg = { ...base, ...m.load };
  const names = new Set(cols.map((c) => c.name));
  cfg.keys = cfg.keys.filter((k) => names.has(k));
  if (cfg.order && !names.has(cfg.order)) cfg.order = undefined;
  return cfg;
}

/** Target columns the load fills in by itself, so they need no mapping. */
export const managedColumns = (cfg: LoadConfig) => (cfg.mode === "scd2" ? [cfg.from, cfg.to, cfg.current] : []);

/** History columns the target doesn't have yet. */
export const missingHistory = (ctx: Ctx, cfg: LoadConfig) => managedColumns(cfg).filter((n) => !ctx.target.columns.some((c) => c.name.toLowerCase() === n.toLowerCase()));

/** What stops this load from being generated or run. */
export function loadProblems(ctx: Ctx, cfg: LoadConfig, m: Mapping): string[] {
  const out: string[] = [];
  const mapped = (n: string) => m.rows.some((r) => r.target === n && rowExpr(r, ctx, "duckdb"));
  if (cfg.mode === "merge" || cfg.mode === "scd2") {
    if (!cfg.keys.length) out.push("Pick the key that identifies a row.");
    for (const k of cfg.keys) if (!mapped(k)) out.push(`The key ${k} has no source yet.`);
    if (cfg.keys.some((k) => managedColumns(cfg).includes(k))) out.push("The key can't be one of the history columns.");
  }
  if (cfg.incremental && cfg.mode !== "full" && (!cfg.order || !mapped(cfg.order))) out.push("Loading only newer rows needs a mapped column that shows how new a row is.");
  return out;
}

/** Snowflake and PostgreSQL put NULLs first when sorting down, which would let an undated row win. */
const nullsLast = (d: Dialect) => (d === "snowflake" || d === "postgres" ? " NULLS LAST" : "");
const trueLit = (d: Dialect) => (d === "tsql" ? "1" : "TRUE");
const falseLit = (d: Dialect) => (d === "tsql" ? "0" : "FALSE");

function nowVar(d: Dialect) {
  return { snowflake: "$load_ts", bigquery: "load_ts", postgres: "CURRENT_TIMESTAMP", databricks: "CURRENT_TIMESTAMP()", tsql: "@load_ts" }[d];
}

/** "any of these columns differs", null-safe. */
function changed(cols: string[], a: string, b: string, d: Dialect): string {
  const q = (c: string) => quoteIdent(c, d);
  if (d === "tsql") return `EXISTS (SELECT ${cols.map((c) => `${a}.${q(c)}`).join(", ")} EXCEPT SELECT ${cols.map((c) => `${b}.${q(c)}`).join(", ")})`;
  const each = cols.map((c) => `${a}.${q(c)} IS DISTINCT FROM ${b}.${q(c)}`);
  return each.length === 1 ? each[0] : `(\n    ${each.join("\n    OR ")}\n  )`;
}

interface Parts {
  cfg: LoadConfig;
  target: string;
  cols: Column[];
  keys: string[];
  others: string[];
  q: (c: string) => string;
  /** mapped rows, filtered to newer rows when incremental, one per key for merge and history */
  source: string;
  note: string[];
}

function parts(m: Mapping, ctx: Ctx, d: Dialect, ref: (t: string) => string): Parts {
  const cfg = loadOf(m, ctx.target.columns);
  const q = (c: string) => quoteIdent(c, d);
  const skip = managedColumns(cfg);
  const cols = ctx.target.columns.filter((c) => !skip.includes(c.name));
  const keys = cfg.keys;
  const others = cols.map((c) => c.name).filter((c) => !keys.includes(c));
  const target = ref(ctx.target.name);
  const note: string[] = [];

  const where: string[] = [];
  const ord = cfg.order ? cols.find((c) => c.name === cfg.order) : undefined;
  if (cfg.incremental && ord && cfg.mode !== "full") {
    const r = m.rows.find((x) => x.target === ord.name);
    const e = r ? rowExpr(r, ctx, d) : null;
    if (e) {
      const floor = ord.category === "number" ? "-1" : `CAST('1900-01-01' AS ${mapType(ord, d)})`;
      where.push(`${e} > (SELECT COALESCE(MAX(${q(ord.name)}), ${floor}) FROM ${target})`);
    }
  }
  const sel = (ind = "") => `SELECT\n  ${selectList(m, ctx, d, skip).join(",\n  ")}\n${fromClause(m, ctx, ref, d, where)}`.split("\n").map((l) => ind + l).join("\n");
  let source = sel();
  if (cfg.mode === "merge" || cfg.mode === "scd2") {
    if (!ord) note.push("No newest-row column is set: when a key arrives more than once, any one of its rows is kept.");
    source = [
      `SELECT ${cols.map((c) => q(c.name)).join(", ")}`,
      `FROM (`,
      `  SELECT m.*, ROW_NUMBER() OVER (PARTITION BY ${keys.map(q).join(", ")} ORDER BY ${ord ? `${q(ord.name)} DESC${nullsLast(d)}` : keys.map(q).join(", ")}) AS row_num`,
      `  FROM (`,
      sel("    "),
      `  ) AS m`,
      `) AS r`,
      `WHERE row_num = 1`,
    ].join("\n");
  }
  return { cfg, target, cols, keys, others, q, source, note };
}

const indent = (s: string, n = 2) => s.split("\n").map((l) => " ".repeat(n) + l).join("\n");

/** The load script for a mapping in one dialect. */
export function loadSQL(m: Mapping, ctx: Ctx, d: Dialect): string {
  const ref = (t: string) => quoteIdent(t, d);
  const p = parts(m, ctx, d, ref);
  const { cfg, target, cols, keys, others, q } = p;
  const skip = managedColumns(cfg);
  const unmapped = cols.filter((c) => !m.rows.some((r) => r.target === c.name && rowExpr(r, ctx, d)));
  const mode = LOAD_MODES.find((x) => x.id === cfg.mode)!;
  const head = [
    `-- ${m.name}: load ${ctx.target.name} from ${ctx.driver.name}`,
    `-- ${mode.label}${cfg.incremental && cfg.order && cfg.mode !== "full" ? `, rows newer than the last ${cfg.order}` : ""}. Generated by dataloom from the source-to-target mapping.`,
    ...(unmapped.length ? [`-- Unmapped (loaded as NULL): ${unmapped.map((c) => c.name).join(", ")}`] : []),
    ...p.note.map((n) => `-- ${n}`),
  ];
  const list = cols.map((c) => q(c.name)).join(", ");
  const onKeys = (a: string, b: string) => keys.map((k) => `${a}.${q(k)} = ${b}.${q(k)}`).join(" AND ");
  const begin = { snowflake: "BEGIN;", bigquery: "BEGIN TRANSACTION;", postgres: "BEGIN;", databricks: "", tsql: "BEGIN TRANSACTION;" }[d];
  const commit = { snowflake: "COMMIT;", bigquery: "COMMIT TRANSACTION;", postgres: "COMMIT;", databricks: "", tsql: "COMMIT TRANSACTION;" }[d];

  if (cfg.mode === "append") return [...head, `INSERT INTO ${target} (${list})`, p.source + ";"].join("\n");

  if (cfg.mode === "full") {
    if (d === "snowflake") return [...head, `INSERT OVERWRITE INTO ${target} (${list})`, p.source + ";"].join("\n");
    if (d === "databricks") return [...head, `INSERT OVERWRITE ${target} (${list})`, p.source + ";"].join("\n");
    return [...head, begin, `TRUNCATE TABLE ${target};`, `INSERT INTO ${target} (${list})`, p.source + ";", commit].join("\n");
  }

  if (!keys.length) return [...head, "-- Pick the key that identifies a row to generate this load."].join("\n");

  if (cfg.mode === "merge") {
    return [
      ...head,
      ...(d === "postgres" ? ["-- MERGE needs PostgreSQL 15 or later."] : []),
      `MERGE INTO ${target} AS t`,
      `USING (`,
      indent(p.source),
      `) AS s`,
      `ON ${onKeys("t", "s")}`,
      ...(others.length ? [`WHEN MATCHED AND ${changed(others, "t", "s", d)}`, `  THEN UPDATE SET\n    ${others.map((c) => `${q(c)} = s.${q(c)}`).join(",\n    ")}`] : []),
      `WHEN NOT MATCHED`,
      `  THEN INSERT (${list})\n  VALUES (${cols.map((c) => `s.${q(c.name)}`).join(", ")});`,
    ].join("\n");
  }

  // ---- history (SCD type 2) ----
  const miss = missingHistory(ctx, cfg);
  const ts = { snowflake: "TIMESTAMP_NTZ", bigquery: "TIMESTAMP", postgres: "TIMESTAMP", databricks: "TIMESTAMP", tsql: "DATETIME2" }[d];
  const bool = d === "tsql" ? "BIT" : "BOOLEAN";
  const addCols = miss.map((c) => `ALTER TABLE ${target} ADD ${d === "tsql" || d === "databricks" ? "" : "COLUMN "}${q(c)} ${c === cfg.current ? bool : ts};`);
  const alter = addCols.length ? ["-- The target has no history columns yet. Run once before the first load:", ...addCols.map((l) => `--   ${l}`)] : [];
  // a version starts when the source says it changed, or at load time when the source doesn't say
  const ord = cfg.order ? cols.find((c) => c.name === cfg.order && (c.category === "timestamp" || c.category === "date")) : undefined;
  const start = (a: string) => (ord ? (ord.category === "date" ? `CAST(${a}.${q(ord.name)} AS ${ts})` : `${a}.${q(ord.name)}`) : nowVar(d));
  const track = others.filter((c) => c !== cfg.order);
  const diff = (a: string, b: string) => (track.length ? changed(track, a, b, d) : d === "tsql" ? "1 = 0" : "FALSE");
  const hist = [cfg.from, cfg.to, cfg.current].map(q);
  const isCur = (a: string) => `${a}.${q(cfg.current)} = ${trueLit(d)}`;
  const nullTs = `CAST(NULL AS ${ts})`;
  const top = [...head, ...(d === "postgres" ? ["-- MERGE needs PostgreSQL 15 or later."] : []), ...alter];

  if (d === "databricks") {
    // Delta commits one statement at a time, so close and insert happen in a single MERGE:
    // changed rows appear twice, once with their key (closes the old version) and once without (inserts the new one).
    return [
      ...top,
      `MERGE INTO ${target} AS t`,
      `USING (`,
      `  WITH src AS (`,
      indent(p.source, 4),
      `  )`,
      `  SELECT ${keys.map((k, i) => `src.${q(k)} AS match_key_${i + 1}`).join(", ")}, src.* FROM src`,
      `  UNION ALL`,
      `  SELECT ${keys.map((_k, i) => `NULL AS match_key_${i + 1}`).join(", ")}, src.*`,
      `  FROM src`,
      `  INNER JOIN ${target} AS c ON ${onKeys("c", "src")} AND ${isCur("c")}`,
      `  WHERE ${diff("c", "src")}`,
      `) AS s`,
      `ON ${keys.map((k, i) => `t.${q(k)} = s.match_key_${i + 1}`).join(" AND ")}`,
      `WHEN MATCHED AND ${isCur("t")} AND ${diff("t", "s")}`,
      `  THEN UPDATE SET ${q(cfg.to)} = ${start("s")}, ${q(cfg.current)} = ${falseLit(d)}`,
      `WHEN NOT MATCHED`,
      `  THEN INSERT (${list}, ${hist.join(", ")})`,
      `  VALUES (${cols.map((c) => `s.${q(c.name)}`).join(", ")}, ${start("s")}, ${nullTs}, ${trueLit(d)});`,
    ].join("\n");
  }

  const stg = d === "tsql" ? `#stg_${ctx.target.name}` : `stg_${ctx.target.name}`;
  const open = {
    snowflake: [`SET load_ts = CURRENT_TIMESTAMP()::TIMESTAMP_NTZ;`, `CREATE OR REPLACE TEMPORARY TABLE ${stg} AS\n${p.source};`, begin],
    bigquery: [`DECLARE load_ts TIMESTAMP DEFAULT CURRENT_TIMESTAMP();`, `CREATE TEMP TABLE ${stg} AS\n${p.source};`, begin],
    postgres: [begin, `CREATE TEMP TABLE ${stg} ON COMMIT DROP AS\n${p.source};`],
    tsql: [`DECLARE @load_ts DATETIME2 = SYSUTCDATETIME();`, `DROP TABLE IF EXISTS ${stg};`, `SELECT * INTO ${stg}\nFROM (\n${indent(p.source)}\n) AS x;`, begin],
  }[d];
  return [
    ...top,
    ...open,
    ``,
    `-- 1. Close the current version of every row that changed`,
    `MERGE INTO ${target} AS t`,
    `USING ${stg} AS s`,
    `ON ${onKeys("t", "s")} AND ${isCur("t")}`,
    `WHEN MATCHED AND ${diff("t", "s")}`,
    `  THEN UPDATE SET ${q(cfg.to)} = ${start("s")}, ${q(cfg.current)} = ${falseLit(d)};`,
    ``,
    `-- 2. Insert new keys and the new version of changed rows`,
    `INSERT INTO ${target} (${list}, ${hist.join(", ")})`,
    `SELECT ${cols.map((c) => `s.${q(c.name)}`).join(", ")}, ${start("s")}, ${nullTs}, ${trueLit(d)}`,
    `FROM ${stg} AS s`,
    `LEFT JOIN ${target} AS t ON ${onKeys("t", "s")} AND ${isCur("t")}`,
    `WHERE t.${q(keys[0])} IS NULL;`,
    ``,
    commit,
  ].join("\n");
}

// ---------------- dbt ----------------

const yq = (s: string) => JSON.stringify(s);

/** The dbt files for a mapping. `tableRef` decides between ref() and source(). */
export function dbtFiles(m: Mapping, ctx: Ctx, d: Dialect, opts: { name?: string; tableRef?: (t: string) => string } = {}): CodeFile[] {
  const cfg = loadOf(m, ctx.target.columns);
  const ref = opts.tableRef ?? ((t: string) => `{{ ref('${t}') }}`);
  const name = opts.name ?? ctx.target.name;
  const skip = managedColumns(cfg);
  const cols = ctx.target.columns.filter((c) => !skip.includes(c.name));
  const ord = cfg.order;
  const keys = cfg.keys;
  const lower = (s: string) => s.replace(/^(SELECT|FROM|WHERE)\b/gm, (x) => x.toLowerCase()).replace(/^(LEFT|INNER) JOIN /gm, (x) => x.toLowerCase()).replace(/^ {2}ON /gm, "  on ").replace(/^ {2}AND /gm, "  and ");
  const inc = cfg.mode === "append" || cfg.mode === "merge";
  const r = ord ? m.rows.find((x) => x.target === ord) : undefined;
  const ordExpr = r ? rowExpr(r, ctx, d) : null;
  const body = lower(`SELECT\n  ${selectList(m, ctx, d, skip).join(",\n  ")}\n${fromClause(m, ctx, ref, d)}`);
  const hasWhere = !!m.filter?.trim();
  const newer = inc && cfg.incremental && ordExpr ? `\n{% if is_incremental() %}\n${hasWhere ? "  and" : "where"} ${ordExpr} > (select coalesce(max(${quoteIdent(ord!, d)}), ${ctx.target.columns.find((c) => c.name === ord)?.category === "number" ? "-1" : "cast('1900-01-01' as timestamp)"}) from {{ this }})\n{% endif %}` : "";
  const keyCfg = keys.length === 1 ? `'${keys[0]}'` : `[${keys.map((k) => `'${k}'`).join(", ")}]`;
  const comment = `-- ${m.name}: ${ctx.target.name} from ${ctx.driver.name} (generated by dataloom)`;
  const dedupe = (q: string) =>
    [
      `with mapped as (`,
      indent(q),
      `), ranked as (`,
      `  select mapped.*, row_number() over (partition by ${keys.map((k) => quoteIdent(k, d)).join(", ")} order by ${ord ? `${quoteIdent(ord, d)} desc${nullsLast(d).toLowerCase()}` : keys.map((k) => quoteIdent(k, d)).join(", ")}) as row_num`,
      `  from mapped`,
      `)`,
      `select ${cols.map((c) => quoteIdent(c.name, d)).join(", ")}`,
      `from ranked`,
      `where row_num = 1`,
    ].join("\n");

  const files: CodeFile[] = [];
  if (cfg.mode === "scd2") {
    const byTime = ord && ctx.target.columns.find((c) => c.name === ord)?.category === "timestamp";
    const stage = `stg_${name}`;
    files.push({ name: `models/${stage}.sql`, language: "sql", content: [`{{ config(materialized='view') }}`, ``, comment, dedupe(body)].join("\n") + "\n" });
    files.push({
      name: `snapshots/${name}.sql`,
      language: "sql",
      content: [
        `{% snapshot ${name} %}`,
        `{{`,
        `  config(`,
        `    target_schema='snapshots',`,
        `    unique_key=${keys.length === 1 ? keyCfg : yq(keys.join(" || '|' || "))},`,
        ...(byTime ? [`    strategy='timestamp',`, `    updated_at='${ord}'`] : [`    strategy='check',`, `    check_cols='all'`]),
        `  )`,
        `}}`,
        `-- dbt adds dbt_valid_from and dbt_valid_to. The current version has an empty dbt_valid_to.`,
        `select * from {{ ref('${stage}') }}`,
        `{% endsnapshot %}`,
      ].join("\n") + "\n",
    });
  } else {
    const conf =
      cfg.mode === "full"
        ? `{{ config(materialized='table') }}`
        : cfg.mode === "merge"
          ? `{{ config(materialized='incremental', incremental_strategy='merge', unique_key=${keyCfg}) }}`
          : `{{ config(materialized='incremental', incremental_strategy='append') }}`;
    files.push({ name: `models/${name}.sql`, language: "sql", content: [conf, ``, comment, cfg.mode === "merge" && keys.length ? dedupe(body + newer) : body + newer].join("\n") + "\n" });
  }

  const y = ["version: 2", "", cfg.mode === "scd2" ? "snapshots:" : "models:", `  - name: ${name}`, `    description: ${yq(`Built from ${ctx.driver.name} by the ${m.name} mapping`)}`, "    columns:"];
  for (const c of cols) {
    const row = m.rows.find((x) => x.target === c.name);
    const opt = ctx.options.find((o) => o.value === row?.source);
    const desc = [row?.note, opt ? `From ${opt.node.table}.${opt.column.name}${row && row.rule !== "direct" ? ` (${RULES.find((x) => x.id === row.rule)?.label.toLowerCase()})` : ""}` : row?.rule === "constant" ? `Constant ${row.arg}` : ""].filter(Boolean).join(". ");
    y.push(`      - name: ${c.name}`);
    if (desc) y.push(`        description: ${yq(desc)}`);
    const tests: string[] = [];
    if (c.pk || c.nullable === false) tests.push("          - not_null");
    if (c.pk && cfg.mode !== "scd2") tests.push("          - unique");
    if (c.fk) tests.push("          - relationships:", `              to: ${(opts.tableRef ? opts.tableRef(c.fk.table) : `{{ ref('${c.fk.table}') }}`).replace(/^\{\{\s*|\s*\}\}$/g, "")}`, `              field: ${c.fk.column}`, "              config:", "                severity: warn");
    if (tests.length) y.push("        tests:", ...tests);
  }
  files.push({ name: `${cfg.mode === "scd2" ? "snapshots" : "models"}/${name}.yml`, language: "yaml", content: y.join("\n") + "\n" });
  return files;
}

// ---------------- the sandbox: what would this load do, and doing it ----------------

const dq = (s: string) => `"${s.replace(/"/g, '""')}"`;
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Mapped rows in target types, with bookkeeping columns: __rn (1 = the row kept for its key) and __new (passes the newer-rows filter). */
export function stageSQL(m: Mapping, ctx: Ctx, ref: (t: string) => string = dq): string {
  const cfg = loadOf(m, ctx.target.columns);
  const skip = managedColumns(cfg);
  const cols = ctx.target.columns.filter((c) => !skip.includes(c.name));
  const keyed = (cfg.mode === "merge" || cfg.mode === "scd2") && cfg.keys.length;
  const ord = cfg.order && cols.some((c) => c.name === cfg.order) ? cfg.order : undefined;
  const incr = cfg.incremental && ord && cfg.mode !== "full";
  return [
    `WITH q AS (`,
    `SELECT ${selectList(m, ctx, "duckdb", skip).join(", ")}`,
    fromClause(m, ctx, ref, "duckdb"),
    `), typed AS (SELECT ${cols.map((c) => `TRY_CAST(${dq(c.name)} AS ${toDuckType(c.type)}) AS ${dq(c.name)}`).join(", ")} FROM q)`,
    `SELECT *, ${incr ? `COALESCE(${dq(ord)} > (SELECT MAX(TRY_CAST(${dq(ord)} AS ${toDuckType(cols.find((c) => c.name === ord)!.type)})) FROM ${ref(ctx.target.name)}), (SELECT MAX(${dq(ord)}) FROM ${ref(ctx.target.name)}) IS NULL AND ${dq(ord)} IS NOT NULL)` : "TRUE"} AS __new, ${keyed ? `ROW_NUMBER() OVER (PARTITION BY ${cfg.keys.map(dq).join(", ")} ORDER BY ${ord ? `${dq(ord)} DESC NULLS LAST` : "1"})` : "1"} AS __rn FROM typed`,
  ].join("\n");
}

const same = (cols: string[], a: string, b: string) => cols.map((c) => `${a}.${dq(c)} = ${b}.${dq(c)}`).join(" AND ");
const differs = (cols: string[], a: string, b: string) => (cols.length ? cols.map((c) => `${a}.${dq(c)} IS DISTINCT FROM ${b}.${dq(c)}`).join(" OR ") : "FALSE");

export interface LoadEffect {
  mode: LoadMode;
  read: number;
  older: number;
  repeats: number;
  noKey: number;
  insert: number;
  update: number;
  same: number;
  remove: number;
  already: number;
  columns: string[];
  rows: Record<string, unknown>[];
}

/** Work out what the load would do to the target as it is now. Changes nothing. */
export async function loadEffect(m: Mapping, ctx: Ctx, run: (sql: string) => Promise<{ columns: string[]; rows: Record<string, unknown>[] }>, ref: (t: string) => string = dq): Promise<LoadEffect> {
  const cfg = loadOf(m, ctx.target.columns);
  const skip = managedColumns(cfg);
  const cols = ctx.target.columns.filter((c) => !skip.includes(c.name));
  const keys = cfg.keys;
  const keyed = cfg.mode === "merge" || cfg.mode === "scd2";
  const track = cols.map((c) => c.name).filter((c) => !keys.includes(c) && !(cfg.mode === "scd2" && c === cfg.order));
  const hasCur = ctx.target.columns.some((c) => c.name === cfg.current);
  const cur = cfg.mode === "scd2" && hasCur ? `(SELECT * FROM ${ref(ctx.target.name)} WHERE ${dq(cfg.current)})` : ref(ctx.target.name);
  await run(`CREATE OR REPLACE TABLE __load_stage AS ${stageSQL(m, ctx, ref)}`);
  const first = dq(keys[0] ?? cols[0].name);
  const nullKey = keyed ? keys.map((k) => `s.${dq(k)} IS NULL`).join(" OR ") : "FALSE";
  const action =
    cfg.mode === "full"
      ? "'insert'"
      : `CASE WHEN NOT s.__new THEN 'older' WHEN ${nullKey} THEN 'no key' WHEN s.__rn > 1 THEN 'repeat' ${keyed ? `WHEN t.${first} IS NULL THEN 'insert' WHEN ${differs(track, "t", "s")} THEN '${cfg.mode === "scd2" ? "new version" : "update"}' ELSE 'same'` : "ELSE 'insert'"} END`;
  const join = keyed && keys.length ? `LEFT JOIN ${cur} AS t ON ${same(keys, "t", "s")}` : "";
  const show = (c: string) => `COALESCE(CAST(${c} AS VARCHAR), 'NULL')`;
  const change = keyed && track.length ? `CASE WHEN t.${first} IS NULL THEN NULL ELSE CONCAT_WS('; ', ${track.map((c) => `CASE WHEN t.${dq(c)} IS DISTINCT FROM s.${dq(c)} THEN ${lit(c + ": ")} || ${show(`t.${dq(c)}`)} || ' → ' || ${show(`s.${dq(c)}`)} END`).join(", ")}) END` : "NULL";
  await run(`CREATE OR REPLACE TABLE __load_effect AS SELECT ${action} AS action, ${change} AS changes, ${cols.map((c) => `s.${dq(c.name)}`).join(", ")} FROM __load_stage AS s ${join}`);
  const counts = Object.fromEntries((await run(`SELECT action, COUNT(*) AS n FROM __load_effect GROUP BY action`)).rows.map((r) => [String(r.action), Number(r.n)]));
  const remove = cfg.mode === "full" ? Number((await run(`SELECT COUNT(*) AS n FROM ${ref(ctx.target.name)}`)).rows[0].n) : 0;
  const pk = ctx.target.columns.filter((c) => c.pk).map((c) => c.name);
  const already =
    cfg.mode === "append" && pk.length ? Number((await run(`SELECT COUNT(*) AS n FROM __load_stage AS s INNER JOIN ${ref(ctx.target.name)} AS t ON ${same(pk, "t", "s")} WHERE s.__new`)).rows[0].n) : 0;
  const sample = await run(
    `SELECT action, ${keyed ? "changes, " : ""}${cols.map((c) => dq(c.name)).join(", ")} FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY action) AS __i FROM __load_effect) WHERE __i <= 60 ORDER BY CASE action WHEN 'update' THEN 1 WHEN 'new version' THEN 1 WHEN 'insert' THEN 2 WHEN 'no key' THEN 3 WHEN 'repeat' THEN 4 WHEN 'same' THEN 5 ELSE 6 END, ${first}`,
  );
  const read = Object.values(counts).reduce((a, b) => a + b, 0);
  return { mode: cfg.mode, read, older: counts.older ?? 0, repeats: counts.repeat ?? 0, noKey: counts["no key"] ?? 0, insert: counts.insert ?? 0, update: counts.update ?? counts["new version"] ?? 0, same: counts.same ?? 0, remove, already, columns: sample.columns, rows: sample.rows };
}

/** Statements that carry out the load in DuckDB against `ref(target)`. */
export function duckLoad(m: Mapping, ctx: Ctx, ref: (t: string) => string): string[] {
  const cfg = loadOf(m, ctx.target.columns);
  const skip = managedColumns(cfg);
  const cols = ctx.target.columns.filter((c) => !skip.includes(c.name)).map((c) => c.name);
  const tgt = ref(ctx.target.name);
  const list = cols.map(dq).join(", ");
  const pick = `SELECT ${cols.map((c) => `s.${dq(c)}`).join(", ")}`;
  const out = [`CREATE OR REPLACE TABLE __run_stage AS ${stageSQL(m, ctx, ref)}`];
  const keys = cfg.keys;
  const keep = `s.__new AND s.__rn = 1${keys.length ? ` AND ${keys.map((k) => `s.${dq(k)} IS NOT NULL`).join(" AND ")}` : ""}`;
  if (cfg.mode === "full") return [...out, `DELETE FROM ${tgt}`, `INSERT INTO ${tgt} (${list}) ${pick} FROM __run_stage AS s`];
  if (cfg.mode === "append") return [...out, `INSERT INTO ${tgt} (${list}) ${pick} FROM __run_stage AS s WHERE s.__new`];
  const others = cols.filter((c) => !keys.includes(c));
  if (cfg.mode === "merge")
    return [
      ...out,
      ...(others.length ? [`UPDATE ${tgt} AS t SET ${others.map((c) => `${dq(c)} = s.${dq(c)}`).join(", ")} FROM __run_stage AS s WHERE ${same(keys, "t", "s")} AND ${keep} AND (${differs(others, "t", "s")})`] : []),
      `INSERT INTO ${tgt} (${list}) ${pick} FROM __run_stage AS s WHERE ${keep} AND NOT EXISTS (SELECT 1 FROM ${tgt} AS t WHERE ${same(keys, "t", "s")})`,
    ];
  const track = others.filter((c) => c !== cfg.order);
  const ord = cfg.order && ctx.target.columns.some((c) => c.name === cfg.order && (c.category === "timestamp" || c.category === "date")) ? `CAST(s.${dq(cfg.order)} AS TIMESTAMP)` : "CURRENT_TIMESTAMP";
  return [
    ...out,
    `ALTER TABLE ${tgt} ADD COLUMN IF NOT EXISTS ${dq(cfg.from)} TIMESTAMP`,
    `ALTER TABLE ${tgt} ADD COLUMN IF NOT EXISTS ${dq(cfg.to)} TIMESTAMP`,
    `ALTER TABLE ${tgt} ADD COLUMN IF NOT EXISTS ${dq(cfg.current)} BOOLEAN`,
    `UPDATE ${tgt} SET ${dq(cfg.current)} = TRUE WHERE ${dq(cfg.current)} IS NULL`,
    `UPDATE ${tgt} AS t SET ${dq(cfg.to)} = ${ord}, ${dq(cfg.current)} = FALSE FROM __run_stage AS s WHERE ${same(keys, "t", "s")} AND t.${dq(cfg.current)} AND ${keep} AND (${differs(track, "t", "s")})`,
    `INSERT INTO ${tgt} (${list}, ${dq(cfg.from)}, ${dq(cfg.to)}, ${dq(cfg.current)}) ${pick}, ${ord}, NULL, TRUE FROM __run_stage AS s WHERE ${keep} AND NOT EXISTS (SELECT 1 FROM ${tgt} AS t WHERE ${same(keys, "t", "s")} AND t.${dq(cfg.current)})`,
  ];
}
