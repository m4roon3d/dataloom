import { strToU8, zipSync } from "fflate";
import { quoteIdent } from "./ddl";
import { toDuck } from "./dialect";
import { dbtFiles, duckLoad, LOAD_MODES, loadEffect, loadOf, loadProblems, loadSQL, type LoadEffect } from "./load";
import { context, type Mapping } from "./mapping";
import { matchColumns, suggestKeys, warehouseSQL, type Pair, type ReconOptions } from "./recon";
import type { CodeFile, Dialect, Table } from "./types";

export type TestKind = "key" | "rows" | "not_null" | "fk" | "sql";
export const TESTS: { id: TestKind; label: string; hint: string }[] = [
  { id: "key", label: "Key is unique and filled", hint: "Fails when a key repeats or is empty." },
  { id: "rows", label: "Table has rows", hint: "Fails when the table is empty." },
  { id: "not_null", label: "Columns are filled", hint: "Fails when any chosen column is empty." },
  { id: "fk", label: "References exist", hint: "Fails when a foreign key points at a row that isn't there." },
  { id: "sql", label: "Custom SQL", hint: "Write a query that returns the bad rows. Any row fails the test." },
];

export type Step = { id: string; name: string; /** "warn" reports the failure and lets later steps run */ onFail: "stop" | "warn" } & (
  | { kind: "load"; mappingId: string }
  | { kind: "test"; table: string; test: TestKind; columns: string[]; sql?: string }
  | { kind: "reconcile"; source: string; target: string; keys: string[]; options: ReconOptions }
);

export interface Pipeline {
  id: string;
  name: string;
  schedule: string; // cron, or "" for on demand
  steps: Step[];
  updatedAt: number;
}

export const SCHEDULES = [
  { id: "", label: "On demand" },
  { id: "*/15 * * * *", label: "Every 15 minutes" },
  { id: "0 * * * *", label: "Every hour" },
  { id: "0 2 * * *", label: "Every day at 02:00" },
  { id: "0 6 * * 1-5", label: "Weekdays at 06:00" },
  { id: "0 3 * * 0", label: "Sundays at 03:00" },
  { id: "0 4 1 * *", label: "First of the month at 04:00" },
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || "step";

/** Tables a step reads and writes. */
export function stepTables(s: Step, mappings: Mapping[], tables: Table[], dialect: Dialect): { reads: string[]; writes: string[] } {
  if (s.kind === "load") {
    const m = mappings.find((x) => x.id === s.mappingId);
    const ctx = m && context(m, tables, dialect);
    if (!m || !ctx) return { reads: [], writes: [] };
    const sql = loadSQL({ ...m, load: { ...loadOf(m, ctx.target.columns), mode: "append", incremental: false } }, ctx, dialect);
    const reads = [...new Set(ctx.nodes.filter((n) => n.key === "d" || new RegExp(`JOIN [^\\n]* AS ${n.alias}\\n`).test(sql)).map((n) => n.table))];
    return { reads, writes: [m.target] };
  }
  if (s.kind === "reconcile") return { reads: [s.source, s.target], writes: [] };
  if (s.test === "sql") return { reads: [s.table, ...tables.filter((t) => t.name !== s.table && new RegExp(`\\b${t.name}\\b`, "i").test(s.sql ?? "")).map((t) => t.name)].filter(Boolean), writes: [] };
  const t = tables.find((x) => x.name === s.table);
  return { reads: [s.table, ...(s.test === "fk" ? (t?.columns.filter((c) => c.fk).map((c) => c.fk!.table) ?? []) : [])], writes: [] };
}

/** Which earlier steps each step waits for: the loads that write what it reads, and the checks that guard those tables. */
export function dependencies(p: Pipeline, mappings: Mapping[], tables: Table[], dialect: Dialect): Map<string, string[]> {
  const io = new Map(p.steps.map((s) => [s.id, stepTables(s, mappings, tables, dialect)]));
  const out = new Map<string, string[]>();
  p.steps.forEach((s, i) => {
    const me = io.get(s.id)!;
    const need = new Set<string>();
    for (const e of p.steps.slice(0, i)) {
      const o = io.get(e.id)!;
      if (e.kind === "load" && o.writes.some((w) => me.reads.includes(w) || me.writes.includes(w))) need.add(e.id);
      if (e.kind !== "load" && e.onFail === "stop" && s.kind === "load" && o.reads.some((r) => me.reads.includes(r))) need.add(e.id);
    }
    // drop what another dependency already waits for
    const reach = (id: string): string[] => (out.get(id) ?? []).flatMap((x) => [x, ...reach(x)]);
    const indirect = new Set([...need].flatMap(reach));
    out.set(s.id, [...need].filter((x) => !indirect.has(x)));
  });
  return out;
}

/** Steps in waves: everything in one wave can run at the same time. */
export function waves(p: Pipeline, deps: Map<string, string[]>): Step[][] {
  const at = new Map<string, number>();
  for (const s of p.steps) at.set(s.id, Math.max(-1, ...(deps.get(s.id) ?? []).map((d) => at.get(d) ?? 0)) + 1);
  const out: Step[][] = [];
  for (const s of p.steps) (out[at.get(s.id)!] ??= []).push(s);
  return out.filter(Boolean);
}

/** Order loads so that a table is written before it is read. */
export function sortLoads(ms: Mapping[], tables: Table[], dialect: Dialect): Mapping[] {
  const io = new Map(ms.map((m) => [m.id, stepTables({ id: m.id, name: "", onFail: "stop", kind: "load", mappingId: m.id }, ms, tables, dialect)]));
  const out: Mapping[] = [];
  const visit = (m: Mapping, path: Set<string>) => {
    if (out.includes(m) || path.has(m.id)) return;
    path.add(m.id);
    for (const o of ms) if (o !== m && io.get(o.id)!.writes.some((w) => io.get(m.id)!.reads.includes(w))) visit(o, path);
    if (!out.includes(m)) out.push(m);
  };
  for (const m of [...ms].sort((a, b) => a.updatedAt - b.updatedAt)) visit(m, new Set());
  return out;
}

export function draftPipeline(name: string, ms: Mapping[], tables: Table[], dialect: Dialect, id: () => string): Pipeline {
  const steps: Step[] = [];
  for (const m of sortLoads(ms, tables, dialect)) {
    const t = tables.find((x) => x.name === m.target);
    steps.push({ id: id(), kind: "load", mappingId: m.id, name: `Load ${m.target}`, onFail: "stop" });
    if (!t) continue;
    const cfg = loadOf(m, t.columns);
    if (cfg.keys.length) steps.push({ id: id(), kind: "test", table: t.name, test: "key", columns: cfg.keys, name: `${m.target} key`, onFail: "stop" });
    if (t.columns.some((c) => c.fk && tables.some((x) => x.name === c.fk!.table))) steps.push({ id: id(), kind: "test", table: t.name, test: "fk", columns: [], name: `${m.target} references`, onFail: "warn" });
  }
  return { id: id(), name, schedule: "0 2 * * *", steps, updatedAt: Date.now() };
}

// ---------------- SQL for checks ----------------

type Ref = (t: string) => string;

/** A query that returns the failing rows. Empty means the test passes. */
export function testSQL(s: Extract<Step, { kind: "test" }>, tables: Table[], mappings: Mapping[], d: Dialect | "duckdb", ref: Ref): string {
  const qd = d === "duckdb" ? "postgres" : d;
  const q = (c: string) => quoteIdent(c, qd);
  const t = tables.find((x) => x.name === s.table);
  const T = ref(s.table);
  switch (s.test) {
    case "key": {
      const keys = s.columns.length ? s.columns : (t?.columns.filter((c) => c.pk).map((c) => c.name) ?? []);
      if (!keys.length) return `SELECT 'no key chosen' AS problem`;
      // a history table repeats its key once per version, so only current rows count
      const hist = mappings.map((m) => (m.target === s.table && t ? loadOf(m, t.columns) : null)).find((c) => c?.mode === "scd2");
      const where = hist ? `\nWHERE ${q(hist.current)} = ${d === "tsql" ? "1" : "TRUE"}` : "";
      return `SELECT ${keys.map(q).join(", ")}, COUNT(*) AS row_count\nFROM ${T}${where}\nGROUP BY ${keys.map(q).join(", ")}\nHAVING COUNT(*) > 1 OR ${keys.map((k) => `${q(k)} IS NULL`).join(" OR ")}`;
    }
    case "rows":
      return `SELECT COUNT(*) AS row_count\nFROM ${T}\nHAVING COUNT(*) = 0`;
    case "not_null":
      return s.columns.length ? `SELECT ${[...new Set([...(t?.columns.filter((c) => c.pk).map((c) => c.name) ?? []), ...s.columns])].map(q).join(", ")}\nFROM ${T}\nWHERE ${s.columns.map((c) => `${q(c)} IS NULL`).join(" OR ")}` : `SELECT 'no columns chosen' AS problem`;
    case "fk": {
      const fks = t?.columns.filter((c) => c.fk && tables.some((x) => x.name === c.fk!.table) && (!s.columns.length || s.columns.includes(c.name))) ?? [];
      if (!fks.length) return `SELECT 'no foreign keys on ${s.table}' AS problem`;
      return fks.map((c) => `SELECT '${c.name}' AS column_name, CAST(a.${q(c.name)} AS ${d === "bigquery" || d === "databricks" ? "STRING" : d === "tsql" ? "NVARCHAR(4000)" : "VARCHAR"}) AS missing_value, COUNT(*) AS row_count\nFROM ${T} AS a\nLEFT JOIN ${ref(c.fk!.table)} AS b ON b.${q(c.fk!.column)} = a.${q(c.name)}\nWHERE a.${q(c.name)} IS NOT NULL AND b.${q(c.fk!.column)} IS NULL\nGROUP BY a.${q(c.name)}`).join("\nUNION ALL\n");
    }
    case "sql": {
      let sql = (s.sql ?? "").trim().replace(/;\s*$/, "") || "SELECT 'no query written' AS problem";
      if (d === "duckdb") sql = toDuck(sql, "postgres").sql;
      for (const x of tables) sql = sql.replace(new RegExp(`(\\b(?:FROM|JOIN)\\s+)(["\`\\[]?)${x.name}\\2(?![\\w.])\\]?`, "gi"), (_m, k: string) => `${k}${ref(x.name)}`);
      return sql;
    }
  }
}

const passSQL = (failing: string) => `SELECT CASE WHEN COUNT(*) = 0 THEN 1 ELSE 0 END AS passed\nFROM (\n${failing.replace(/\nORDER BY [^\n]*$/i, "").split("\n").map((l) => "  " + l).join("\n")}\n) AS failing`;

function reconParts(s: Extract<Step, { kind: "reconcile" }>, tables: Table[]): { src: Table; tgt: Table; keys: Pair[]; cols: Pair[] } | null {
  const src = tables.find((t) => t.name === s.source);
  const tgt = tables.find((t) => t.name === s.target);
  if (!src || !tgt) return null;
  const common = matchColumns(src, tgt);
  const keys = s.keys.length ? common.filter((p) => s.keys.includes(p.s)) : suggestKeys(src, tgt);
  return { src, tgt, keys, cols: common.filter((p) => !keys.includes(p) && !keys.some((k) => k.s === p.s)) };
}

/** What stops a step from running, in words. */
export function stepProblems(s: Step, mappings: Mapping[], tables: Table[], dialect: Dialect): string[] {
  if (s.kind === "load") {
    const m = mappings.find((x) => x.id === s.mappingId);
    if (!m) return ["Its mapping was deleted."];
    const ctx = context(m, tables, dialect);
    if (!ctx) return [`${[m.driver, m.target].filter((n) => !tables.some((t) => t.name === n)).join(" and ")} isn't in this workspace.`];
    return loadProblems(ctx, loadOf(m, ctx.target.columns), m);
  }
  if (s.kind === "reconcile") {
    const p = reconParts(s, tables);
    return !p ? ["Pick a source and a target that are in this workspace."] : !p.keys.length ? ["The two tables share no column to match on."] : [];
  }
  if (!tables.some((t) => t.name === s.table)) return [`${s.table || "The table"} isn't in this workspace.`];
  if (s.test === "sql" && !s.sql?.trim()) return ["Write the query."];
  if (s.test === "not_null" && !s.columns.length) return ["Pick the columns."];
  return [];
}

// ---------------- running in the sandbox ----------------

export type StepState = "waiting" | "running" | "passed" | "failed" | "warned" | "skipped";
export interface StepRun {
  state: StepState;
  text: string;
  ms?: number;
  effect?: LoadEffect;
  columns?: string[];
  rows?: Record<string, unknown>[];
  failing?: number;
}
type Run = (sql: string) => Promise<{ columns: string[]; rows: Record<string, unknown>[] }>;

const SBX = "pipeline_run";
export const sandboxRef: Ref = (t) => `${SBX}."${t.replace(/"/g, '""')}"`;

/** Run every step on copies of the workspace tables. The workspace itself is never changed. */
export async function runPipeline(p: Pipeline, env: { mappings: Mapping[]; tables: Table[]; dialect: Dialect; run: Run }, onStep: (id: string, r: StepRun) => void): Promise<Map<string, StepRun>> {
  const { mappings, tables, dialect, run } = env;
  const deps = dependencies(p, mappings, tables, dialect);
  const done = new Map<string, StepRun>();
  const set = (id: string, r: StepRun) => (done.set(id, r), onStep(id, r));
  await run(`DROP SCHEMA IF EXISTS ${SBX} CASCADE`);
  await run(`CREATE SCHEMA ${SBX}`);
  const used = new Set(p.steps.flatMap((s) => Object.values(stepTables(s, mappings, tables, dialect)).flat()));
  for (const t of used) if (tables.some((x) => x.name === t)) await run(`CREATE TABLE ${sandboxRef(t)} AS SELECT * FROM "${t.replace(/"/g, '""')}"`);
  const n = (x: number) => x.toLocaleString("en-US");
  const rowsWord = (x: number) => `${n(x)} row${x === 1 ? "" : "s"}`;

  for (const s of p.steps) {
    const broken = (deps.get(s.id) ?? []).find((d) => ["failed", "skipped"].includes(done.get(d)?.state ?? ""));
    if (broken) {
      set(s.id, { state: "skipped", text: `Skipped because “${p.steps.find((x) => x.id === broken)!.name}” did not pass.` });
      continue;
    }
    const problems = stepProblems(s, mappings, tables, dialect);
    if (problems.length) {
      set(s.id, { state: "failed", text: problems[0] });
      continue;
    }
    set(s.id, { state: "running", text: "Running" });
    const t0 = performance.now();
    try {
      if (s.kind === "load") {
        const m = mappings.find((x) => x.id === s.mappingId)!;
        const ctx = context(m, tables, dialect)!;
        const e = await loadEffect(m, ctx, run, sandboxRef);
        for (const q of duckLoad(m, ctx, sandboxRef)) await run(q);
        const bits = [
          e.mode === "full" ? `${rowsWord(e.remove)} cleared` : "",
          `${rowsWord(e.insert)} added`,
          e.mode === "merge" ? `${n(e.update)} updated` : e.mode === "scd2" ? `${n(e.update)} new version${e.update === 1 ? "" : "s"}` : "",
          e.mode === "merge" || e.mode === "scd2" ? `${n(e.same)} unchanged` : "",
          e.older ? `${n(e.older)} older rows left out` : "",
          e.repeats ? `${n(e.repeats)} repeated key${e.repeats === 1 ? "" : "s"} dropped` : "",
          e.noKey ? `${n(e.noKey)} without a key dropped` : "",
        ].filter(Boolean);
        const after = await run(`SELECT * FROM ${sandboxRef(m.target)} LIMIT 200`);
        set(s.id, { state: "passed", text: bits.join(", "), ms: performance.now() - t0, effect: e, columns: after.columns, rows: after.rows });
      } else {
        let sql: string;
        if (s.kind === "test") sql = testSQL(s, tables, mappings, "duckdb", sandboxRef);
        else {
          const r = reconParts(s, tables)!;
          await run(`CREATE OR REPLACE TABLE __recon_source AS SELECT * FROM ${sandboxRef(r.src.name)}`);
          await run(`CREATE OR REPLACE TABLE __recon_target AS SELECT * FROM ${sandboxRef(r.tgt.name)}`);
          sql = toDuck(warehouseSQL({ ...r.src, name: "__recon_source" }, { ...r.tgt, name: "__recon_target" }, r.keys, r.cols, s.options, "postgres"), "postgres").sql;
        }
        const count = Number((await run(`SELECT COUNT(*) AS n FROM (${sql.replace(/;\s*$/, "")}) AS x`)).rows[0].n);
        if (!count) set(s.id, { state: "passed", text: s.kind === "test" ? "No failing rows" : "Source and target match", ms: performance.now() - t0 });
        else {
          const bad = await run(`SELECT * FROM (${sql.replace(/;\s*$/, "")}) AS x LIMIT 200`);
          set(s.id, { state: s.onFail === "warn" ? "warned" : "failed", text: s.kind === "test" ? `${rowsWord(count)} fail this test` : `${n(count)} key${count === 1 ? " differs" : "s differ"}`, ms: performance.now() - t0, columns: bad.columns, rows: bad.rows, failing: count });
        }
      }
    } catch (x) {
      set(s.id, { state: s.onFail === "warn" ? "warned" : "failed", text: (x instanceof Error ? x.message : String(x)).split("\n")[0], ms: performance.now() - t0 });
    }
  }
  return done;
}

// ---------------- export: Airflow ----------------

const py = (s: string) => JSON.stringify(s);

export function stepFiles(p: Pipeline): Map<string, string> {
  const seen = new Set<string>();
  return new Map(
    p.steps.map((s, i) => {
      let n = `${String(i + 1).padStart(2, "0")}_${slug(s.name)}`;
      while (seen.has(n)) n += "_x";
      seen.add(n);
      return [s.id, n];
    }),
  );
}

export function airflowFiles(p: Pipeline, mappings: Mapping[], tables: Table[], d: Dialect, tz = "UTC"): CodeFile[] {
  const deps = dependencies(p, mappings, tables, d);
  const files = stepFiles(p);
  const dag = slug(p.name);
  const ref: Ref = (t) => quoteIdent(t, d);
  const out: CodeFile[] = [];
  const conn = { snowflake: "snowflake_default", bigquery: "google_cloud_default", postgres: "postgres_default", databricks: "databricks_default", tsql: "mssql_default" }[d];
  const pkg = { snowflake: "apache-airflow-providers-snowflake", bigquery: "apache-airflow-providers-google", postgres: "apache-airflow-providers-postgres", databricks: "apache-airflow-providers-databricks", tsql: "apache-airflow-providers-microsoft-mssql" }[d];
  const tasks: string[] = [];
  for (const s of p.steps) {
    const f = files.get(s.id)!;
    const path = `dags/sql/${dag}/${f}.sql`;
    const id = f.replace(/^\d+_/, "");
    const taskId = [...files.values()].filter((x) => x.replace(/^\d+_/, "") === id).length > 1 ? f : id;
    const v = `t${f.slice(0, 2)}`;
    if (s.kind === "load") {
      const m = mappings.find((x) => x.id === s.mappingId);
      const ctx = m && context(m, tables, d);
      if (!m || !ctx) continue;
      out.push({ name: path, language: "sql", content: loadSQL(m, ctx, d) + "\n" });
      if (d === "bigquery") tasks.push(`    ${v} = BigQueryInsertJobOperator(\n        task_id=${py(taskId)},\n        gcp_conn_id=CONN_ID,\n        configuration={\n            "query": {\n                "query": "{% include '${f}.sql' %}",\n                "useLegacySql": False,\n                "defaultDataset": {"projectId": PROJECT, "datasetId": DATASET},\n            }\n        },\n    )`);
      else if (d === "databricks") tasks.push(`    ${v} = DatabricksSqlOperator(\n        task_id=${py(taskId)},\n        databricks_conn_id=CONN_ID,\n        catalog=CATALOG,\n        schema=SCHEMA,\n        sql=${py(`${f}.sql`)},\n    )`);
      else tasks.push(`    ${v} = SQLExecuteQueryOperator(\n        task_id=${py(taskId)},\n        conn_id=CONN_ID,\n        sql=${py(`${f}.sql`)},\n        split_statements=${d === "snowflake" ? "True" : "False"},\n    )`);
      continue;
    }
    let sql: string;
    if (s.kind === "test") {
      const q = testSQL(s, tables, mappings, d, ref);
      sql = `-- ${s.name}: 1 when the test passes\n${passSQL(q)}`;
    } else {
      const r = reconParts(s, tables);
      if (!r) continue;
      sql = warehouseSQL(r.src, r.tgt, r.keys, r.cols, s.options, d, true);
    }
    out.push({ name: path, language: "sql", content: sql + "\n" });
    if (d === "bigquery") tasks.push(`    ${v} = BigQueryCheckOperator(\n        task_id=${py(taskId)},\n        gcp_conn_id=CONN_ID,\n        sql=${py(`${f}.sql`)},\n        use_legacy_sql=False,\n    )`);
    else if (d === "databricks") tasks.push(`    ${v} = PythonOperator(\n        task_id=${py(taskId)},\n        python_callable=check,\n        op_kwargs={"file": ${py(`${f}.sql`)}},\n    )`);
    else tasks.push(`    ${v} = SQLCheckOperator(\n        task_id=${py(taskId)},\n        conn_id=CONN_ID,\n        sql=${py(`${f}.sql`)},\n    )`);
  }
  const links: string[] = [];
  const have = (id: string) => tasks.some((t) => t.trimStart().startsWith(`t${files.get(id)!.slice(0, 2)} =`));
  for (const s of p.steps) {
    const ds = (deps.get(s.id) ?? []).filter(have);
    if (ds.length && have(s.id)) links.push(`    ${ds.length > 1 ? `[${ds.map((x) => `t${files.get(x)!.slice(0, 2)}`).join(", ")}]` : `t${files.get(ds[0])!.slice(0, 2)}`} >> t${files.get(s.id)!.slice(0, 2)}`);
  }
  const loads = p.steps.some((s) => s.kind === "load");
  const checks = p.steps.some((s) => s.kind !== "load");
  const imports =
    d === "bigquery"
      ? `from airflow.providers.google.cloud.operators.bigquery import ${[checks && "BigQueryCheckOperator", loads && "BigQueryInsertJobOperator"].filter(Boolean).join(", ")}`
      : d === "databricks"
        ? [checks && "from airflow.providers.databricks.hooks.databricks_sql import DatabricksSqlHook", loads && "from airflow.providers.databricks.operators.databricks_sql import DatabricksSqlOperator"].filter(Boolean).join("\n")
        : `from airflow.providers.common.sql.operators.sql import ${[checks && "SQLCheckOperator", loads && "SQLExecuteQueryOperator"].filter(Boolean).join(", ")}`;
  const consts = d === "bigquery" ? `PROJECT = "my-project"  # change to your project\nDATASET = "analytics"  # dataset that holds the tables\n` : d === "databricks" ? `CATALOG = "main"  # change to your catalog\nSCHEMA = "analytics"  # schema that holds the tables\n` : "";
  const pyOp = d === "databricks" && checks;
  const dagPy = `"""${p.name}

Generated by dataloom. The SQL for each task is in dags/sql/${dag}/.
Needs ${pkg} and the Airflow connection ${conn}.
"""
from datetime import timedelta
from pathlib import Path

import pendulum

try:  # Airflow 3
    from airflow.sdk import DAG
except ImportError:  # Airflow 2
    from airflow import DAG
${pyOp ? "\ntry:  # Airflow 3\n    from airflow.providers.standard.operators.python import PythonOperator\nexcept ImportError:  # Airflow 2\n    from airflow.operators.python import PythonOperator\n" : ""}${imports}

CONN_ID = ${py(conn)}
${consts}SQL_DIR = Path(__file__).parent / "sql" / ${py(dag)}
${pyOp ? `

def check(file: str) -> None:
    """Fail the task unless the query returns 1."""
    hook = DatabricksSqlHook(databricks_conn_id=CONN_ID, catalog=CATALOG, schema=SCHEMA)
    row = hook.get_first((SQL_DIR / file).read_text())
    if not row or not row[0]:
        raise ValueError(f"{file} found failing rows")
` : ""}
with DAG(
    dag_id=${py(dag)},
    description=${py(p.name)},
    schedule=${p.schedule ? py(p.schedule) : "None"},
    start_date=pendulum.datetime(2026, 1, 1, tz=${py(tz)}),
    catchup=False,
    max_active_runs=1,
    default_args={"retries": 2, "retry_delay": timedelta(minutes=5)},
    template_searchpath=[str(SQL_DIR)],
    tags=["dataloom"],
) as dag:
${tasks.join("\n\n") || "    pass"}
${links.length ? "\n" + links.join("\n") + "\n" : ""}`;
  return [{ name: `dags/${dag}.py`, language: "python", content: dagPy }, ...out];
}

// ---------------- export: dbt ----------------

export function dbtProject(p: Pipeline, mappings: Mapping[], tables: Table[], d: Dialect): CodeFile[] {
  const name = slug(p.name).replace(/^(\d)/, "p_$1");
  const loads = p.steps.filter((s): s is Extract<Step, { kind: "load" }> => s.kind === "load").map((s) => mappings.find((m) => m.id === s.mappingId)).filter((m): m is Mapping => !!m && !!context(m, tables, d));
  // two loads into one table need two model names
  const modelOf = new Map<string, string>();
  const taken = new Map<string, string>();
  for (const m of loads) {
    if (modelOf.has(m.id)) continue;
    const n = taken.has(m.target) ? `${m.target}__${m.driver}` : m.target;
    modelOf.set(m.id, n);
    if (!taken.has(m.target)) taken.set(m.target, n);
  }
  const order = loads.map((m) => m.id);
  const sources = new Set<string>();
  /** a model can only ref() what is built before it; anything else is a source */
  const refFor = (at: number): Ref => (t) => {
    const made = loads.find((m, i) => m.target === t && i < at);
    if (made) return `{{ ref('${taken.get(t)}') }}`;
    sources.add(t);
    return `{{ source('raw', '${t}') }}`;
  };
  const files: CodeFile[] = [];
  loads.forEach((m) => {
    const ctx = context(m, tables, d)!;
    files.push(...dbtFiles(m, ctx, d, { name: modelOf.get(m.id), tableRef: refFor(order.indexOf(m.id)) }));
  });
  const last = refFor(loads.length);
  const stepName = stepFiles(p);
  for (const s of p.steps) {
    if (s.kind === "load") continue;
    const cfg = s.onFail === "warn" ? `{{ config(severity='warn') }}\n` : "";
    const f = `tests/${stepName.get(s.id)!.replace(/^\d+_/, "")}.sql`;
    if (s.kind === "test") {
      // dbt snapshots name their history columns themselves
      const q = testSQL(s, tables, mappings, d, last);
      const snap = loads.some((m) => m.target === s.table && loadOf(m, tables.find((t) => t.name === s.table)!.columns).mode === "scd2");
      files.push({ name: f, language: "sql", content: `${cfg}-- ${s.name}: dbt fails this test when it returns rows\n${snap ? q.replace(/\nWHERE \S+ = (?:TRUE|1)\n/, "\nWHERE dbt_valid_to IS NULL\n") : q}\n` });
    } else {
      const r = reconParts(s, tables);
      if (!r) continue;
      const q = warehouseSQL({ ...r.src, name: "__SRC__" }, { ...r.tgt, name: "__TGT__" }, r.keys, r.cols, s.options, d).replace(/["`\[]?__SRC__["`\]]?/g, (x) => (/^["`\[]/.test(x) ? last(r.src.name) : r.src.name)).replace(/["`\[]?__TGT__["`\]]?/g, (x) => (/^["`\[]/.test(x) ? last(r.tgt.name) : r.tgt.name));
      files.push({ name: f, language: "sql", content: `${cfg}${q}\n` });
    }
  }
  const adapter = { snowflake: "snowflake", bigquery: "bigquery", postgres: "postgres", databricks: "databricks", tsql: "sqlserver" }[d];
  const yq = (s: string) => JSON.stringify(s);
  files.unshift(
    { name: "dbt_project.yml", language: "yaml", content: `name: ${name}\nversion: "1.0.0"\nconfig-version: 2\nprofile: ${name}\n\nmodel-paths: ["models"]\nsnapshot-paths: ["snapshots"]\ntest-paths: ["tests"]\n` },
    { name: "profiles.example.yml", language: "yaml", content: `# Copy to ~/.dbt/profiles.yml and fill in your connection.\n${name}:\n  target: dev\n  outputs:\n    dev:\n      type: ${adapter}\n      # account, user, database, schema … see the dbt-${adapter} docs\n      threads: 4\n` },
  );
  if (sources.size)
    files.push({
      name: "models/sources.yml", language: "yaml",
      content: ["version: 2", "", "sources:", "  - name: raw", `    description: "Tables this project reads but doesn't build"`, `    schema: "{{ var('raw_schema', target.schema) }}"`, "    tables:", ...[...sources].sort().flatMap((t) => [`      - name: ${t}`, ...(tables.find((x) => x.name === t)?.description ? [`        description: ${yq(tables.find((x) => x.name === t)!.description!)}`] : [])])].join("\n") + "\n",
    });
  return files;
}

export const LOAD_LABEL = (m: Mapping, cols: Table["columns"]) => LOAD_MODES.find((x) => x.id === loadOf(m, cols).mode)!.label;

export function zipFiles(root: string, files: CodeFile[]): Uint8Array {
  return zipSync(Object.fromEntries(files.map((f) => [`${root}/${f.name}`, strToU8(f.content)])));
}
