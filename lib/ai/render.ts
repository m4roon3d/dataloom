import { generateDDL } from "../ddl";
import { fromDuck } from "../dialect";
import type { CodeFile, Dialect, Table } from "../types";
import { DIALECTS } from "../types";
import type { ColRef, Dim, Filter, Join, Metric, QueryIR } from "./ir";

const q = (name: string) => (/^[a-z_][a-z0-9_]*$/.test(name) && !/^(order|group|user|date|year|month|day|week|quarter|select|from|where|limit|plan|role|status)$/.test(name) ? name : `"${name}"`);
const col = (r: ColRef) => `${r.alias}.${q(r.col.name)}`;

export function neededJoins(ir: QueryIR): Join[] {
  const needed = new Set<string>();
  const add = (r?: ColRef) => r && needed.add(r.alias);
  ir.dims.forEach((d) => add(d.ref));
  ir.metrics.forEach((m) => add(m.ref));
  ir.filters.forEach((f) => add(f.ref));
  for (const j of [...ir.joins].reverse()) if (needed.has(j.alias)) needed.add(j.left.alias);
  return ir.joins.filter((j) => needed.has(j.alias));
}

function dimExpr(d: Dim): string {
  if (d.kind === "time") return `DATE_TRUNC('${d.grain}', ${col(d.ref)})`;
  return col(d.ref);
}

function metricExpr(m: Metric): string {
  switch (m.fn) {
    case "count":
      return "COUNT(*)";
    case "count_distinct":
      return `COUNT(DISTINCT ${col(m.ref!)})`;
    case "avg":
      return `ROUND(AVG(${col(m.ref!)}), 2)`;
    case "sum":
      return `ROUND(SUM(${col(m.ref!)}), 2)`;
    default:
      return `${m.fn.toUpperCase()}(${col(m.ref!)})`;
  }
}

function filterExpr(f: Filter): string {
  const c = col(f.ref);
  switch (f.kind) {
    case "since":
      return `${c} >= CURRENT_DATE - INTERVAL ${f.unit === "week" ? f.n * 7 : f.unit === "quarter" ? f.n * 3 : f.n} ${f.unit === "week" ? "DAY" : f.unit === "quarter" ? "MONTH" : f.unit.toUpperCase()}`;
    case "this":
      return `${c} >= DATE_TRUNC('${f.unit}', CURRENT_DATE)`;
    case "year":
      return `${c} >= '${f.year}-01-01' AND ${c} < '${f.year + 1}-01-01'`;
    case "eq":
      return `${c} = '${f.value.replace(/'/g, "''")}'`;
    case "in":
      return `${c} IN (${f.values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ")})`;
  }
}

function fromClause(ir: QueryIR, joins = neededJoins(ir)): string {
  let s = `FROM ${q(ir.base.name)} AS ${ir.baseAlias}`;
  for (const j of joins) {
    const left = j.left.col.nullable && !j.left.col.pk ? "LEFT JOIN" : "JOIN";
    s += `\n${left} ${q(j.table.name)} AS ${j.alias}\n  ON ${col(j.left)} = ${col(j.right)}`;
  }
  return s;
}

function whereClause(ir: QueryIR) {
  return ir.filters.length ? `\nWHERE ${ir.filters.map(filterExpr).join("\n  AND ")}` : "";
}

/** Canonical (DuckDB-flavoured) SQL for an IR. */
export function renderCanonical(ir: QueryIR): string {
  const dims = ir.dims.map((d) => `${dimExpr(d)} AS ${q(d.as)}`);
  const mets = ir.metrics.map((m) => `${metricExpr(m)} AS ${q(m.as)}`);
  const groupBy = ir.dims.length ? `\nGROUP BY ${ir.dims.map((_, i) => i + 1).join(", ")}` : "";

  switch (ir.pattern) {
    case "listing": {
      const cols = ir.base.columns.slice(0, 12).map((c) => `${ir.baseAlias}.${q(c.name)}`);
      return `SELECT\n  ${cols.join(",\n  ")}\n${fromClause(ir)}${whereClause(ir)}${ir.order ? `\nORDER BY ${ir.order.expr} ${ir.order.desc ? "DESC" : "ASC"}` : ""}\nLIMIT ${ir.limit ?? 100}`;
    }
    case "running_total":
    case "mom_growth": {
      const t = ir.dims.find((d) => d.kind === "time")!;
      const m = ir.metrics[0];
      const others = ir.dims.filter((d) => d !== t);
      const part = others.length ? `PARTITION BY ${others.map((d) => q(d.as)).join(", ")} ` : "";
      const inner = `SELECT\n    ${[...ir.dims.map((d) => `${dimExpr(d)} AS ${q(d.as)}`), ...ir.metrics.map((x) => `${metricExpr(x)} AS ${q(x.as)}`)].join(",\n    ")}\n  ${fromClause(ir).replace(/\n/g, "\n  ")}${whereClause(ir).replace(/\n/g, "\n  ")}\n  GROUP BY ${ir.dims.map((_, i) => i + 1).join(", ")}`;
      if (ir.pattern === "running_total") {
        return `WITH periods AS (\n  ${inner}\n)\nSELECT\n  ${[...ir.dims.map((d) => q(d.as)), q(m.as)].join(",\n  ")},\n  SUM(${q(m.as)}) OVER (${part}ORDER BY ${q(t.as)} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running_${m.as}\nFROM periods\nORDER BY ${[...others.map((d) => q(d.as)), q(t.as)].join(", ")}`;
      }
      return `WITH periods AS (\n  ${inner}\n)\nSELECT\n  ${[...ir.dims.map((d) => q(d.as)), q(m.as)].join(",\n  ")},\n  LAG(${q(m.as)}) OVER (${part}ORDER BY ${q(t.as)}) AS previous_${m.as},\n  ROUND(100.0 * (${q(m.as)} - LAG(${q(m.as)}) OVER (${part}ORDER BY ${q(t.as)}))\n        / NULLIF(LAG(${q(m.as)}) OVER (${part}ORDER BY ${q(t.as)}), 0), 1) AS growth_pct\nFROM periods\nORDER BY ${[...others.map((d) => q(d.as)), q(t.as)].join(", ")}`;
    }
    case "top_per_group": {
      const g = ir.extra!.groupDim!;
      const m = ir.metrics[0];
      return `WITH ranked AS (\n  SELECT\n    ${[...dims, ...mets].join(",\n    ")},\n    ROW_NUMBER() OVER (PARTITION BY ${dimExpr(g)} ORDER BY ${metricExpr(m)} DESC) AS rank_in_group\n  ${fromClause(ir).replace(/\n/g, "\n  ")}${whereClause(ir).replace(/\n/g, "\n  ")}${groupBy.replace(/\n/g, "\n  ")}\n)\nSELECT *\nFROM ranked\nWHERE rank_in_group <= ${ir.extra!.perN ?? 3}\nORDER BY ${q(g.as)}, rank_in_group`;
    }
    case "cohort": {
      const t = ir.dims[0] as Extract<Dim, { kind: "time" }>;
      const ent = ir.extra!.entityCol!;
      const e = q(ent.col.name);
      const dt = q(t.ref.col.name);
      const tbl = q(ir.base.name);
      return `WITH activity AS (\n  SELECT DISTINCT\n    ${e},\n    DATE_TRUNC('month', ${dt}) AS activity_month\n  FROM ${tbl}\n),\ncohorts AS (\n  SELECT ${e}, MIN(activity_month) AS cohort_month\n  FROM activity\n  GROUP BY ${e}\n),\ncohort_size AS (\n  SELECT cohort_month, COUNT(*) AS cohort_size\n  FROM cohorts\n  GROUP BY cohort_month\n)\nSELECT\n  c.cohort_month,\n  DATE_DIFF('month', c.cohort_month, a.activity_month) AS months_since_first,\n  COUNT(DISTINCT a.${e}) AS active,\n  s.cohort_size,\n  ROUND(100.0 * COUNT(DISTINCT a.${e}) / s.cohort_size, 1) AS retention_pct\nFROM cohorts AS c\nJOIN activity AS a\n  ON a.${e} = c.${e}\nJOIN cohort_size AS s\n  ON s.cohort_month = c.cohort_month\nGROUP BY 1, 2, 4\nORDER BY 1, 2`;
    }
    case "duplicates": {
      const k = ir.dims[0].ref.col.name;
      return `SELECT\n  ${q(k)},\n  COUNT(*) AS copies\nFROM ${q(ir.base.name)}\nGROUP BY ${q(k)}\nHAVING COUNT(*) > 1\nORDER BY copies DESC`;
    }
    case "anti_join": {
      const { parent, child, childFk } = ir.extra!;
      const pk = parent!.columns.find((c) => c.pk) ?? parent!.columns[0];
      const cols = parent!.columns.slice(0, 6).map((c) => `${ir.baseAlias}.${q(c.name)}`);
      const ca = "x";
      const extraWhere = ir.filters.length ? `\n    AND ${ir.filters.map((f) => filterExpr({ ...f, ref: { ...f.ref, alias: ca } } as Filter)).join("\n    AND ")}` : "";
      return `SELECT\n  ${cols.join(",\n  ")}\nFROM ${q(parent!.name)} AS ${ir.baseAlias}\nWHERE NOT EXISTS (\n  SELECT 1\n  FROM ${q(child!.name)} AS ${ca}\n  WHERE ${ca}.${q(childFk!.name)} = ${ir.baseAlias}.${q(pk.name)}${extraWhere}\n)\nORDER BY ${ir.baseAlias}.${q(pk.name)}`;
    }
    default: {
      const order = ir.order ? `\nORDER BY ${q(ir.order.expr)} ${ir.order.desc ? "DESC" : "ASC"}` : "";
      return `SELECT\n  ${[...dims, ...mets].join(",\n  ")}\n${fromClause(ir)}${whereClause(ir)}${groupBy}${order}${ir.limit ? `\nLIMIT ${ir.limit}` : ""}`;
    }
  }
}

function header(ir: QueryIR, dialect: Dialect, comment = "--") {
  const label = DIALECTS.find((d) => d.id === dialect)!.label;
  const tables = [ir.base.name, ...neededJoins(ir).map((j) => j.table.name), ir.extra?.child?.name].filter(Boolean);
  const lines = [`${comment} Generated by DataForge OS · ${label}`, `${comment} Tables: ${[...new Set(tables)].join(", ")}`];
  for (const a of ir.assumptions.slice(0, 4)) lines.push(`${comment} Assumes: ${a.replace(/'/g, "")}`);
  return lines.join("\n");
}

export function renderSQL(ir: QueryIR, dialect: Dialect): CodeFile[] {
  const canon = renderCanonical(ir);
  const { sql } = fromDuck(canon, dialect);
  return [{ name: `${ir.name}.sql`, language: "sql", content: `${header(ir, dialect)}\n${sql};\n` }];
}

// ---------------- dbt ----------------

export function renderDbt(ir: QueryIR, dialect: Dialect, allTables: Table[]): CodeFile[] {
  const joins = neededJoins(ir);
  const srcTables = [ir.base, ...joins.map((j) => j.table), ...(ir.extra?.child ? [ir.extra.child] : [])];
  const uniq = [...new Map(srcTables.map((t) => [t.name, t])).values()];
  let body = renderCanonical(ir);
  // swap physical tables for CTEs that read dbt sources
  const ctes = uniq.map((t) => `${t.name} AS (\n  SELECT * FROM {{ source('raw', '${t.name}') }}\n)`);
  for (const t of uniq) body = body.replace(new RegExp(`(FROM|JOIN) ${t.name}\\b`, "g"), `$1 ${t.name}`);
  const time = ir.dims.find((d) => d.kind === "time") as Extract<Dim, { kind: "time" }> | undefined;
  const incremental = !!time && (ir.pattern === "basic");
  const keyCols = ir.dims.map((d) => d.as);
  let finalSql: string;
  if (/^WITH /.test(body)) finalSql = `WITH ${ctes.join(",\n")},\n${body.slice(5)}`;
  else finalSql = `WITH ${ctes.join(",\n")},\nfinal AS (\n  ${body.replace(/\n/g, "\n  ")}\n)\nSELECT * FROM final`;
  if (incremental) {
    const filter = `\n{% if is_incremental() %}\n  -- reprocess the latest ${time!.grain} so late-arriving rows are picked up\n  WHERE ${q(time!.as)} >= (SELECT MAX(${q(time!.as)}) FROM {{ this }})\n{% endif %}`;
    finalSql += filter;
  }
  const translated = fromDuck(finalSql, dialect).sql;
  const config = incremental
    ? `{{\n  config(\n    materialized='incremental',\n    unique_key=[${keyCols.map((k) => `'${k}'`).join(", ")}],\n    incremental_strategy='${dialect === "bigquery" || dialect === "snowflake" || dialect === "databricks" || dialect === "postgres" ? "merge" : "delete+insert"}',\n    on_schema_change='append_new_columns'${dialect === "bigquery" ? `,\n    partition_by={'field': '${time!.as}', 'data_type': 'date', 'granularity': '${time!.grain === "day" || time!.grain === "week" ? "day" : time!.grain === "year" ? "year" : "month"}'}` : ""}${dialect === "snowflake" ? `,\n    cluster_by=['${time!.as}']` : ""}\n  )\n}}`
    : `{{ config(materialized='${ir.pattern === "listing" ? "view" : "table"}') }}`;
  const sqlFile: CodeFile = { name: `models/marts/${ir.name}.sql`, language: "sql", content: `${config}\n\n${header(ir, dialect)}\n${translated}\n` };

  const outCols = outputColumns(ir);
  const yml: string[] = ["version: 2", "", "sources:", "  - name: raw", "    schema: raw", "    tables:"];
  for (const t of uniq) {
    yml.push(`      - name: ${t.name}`);
    const pk = t.columns.find((c) => c.pk);
    if (pk) {
      yml.push("        columns:", `          - name: ${pk.name}`, "            data_tests: [unique, not_null]");
    }
    const fresh = t.columns.find((c) => c.category === "timestamp" && /created|_at$/.test(c.name));
    if (fresh) yml.push(`        loaded_at_field: ${fresh.name}`, "        freshness:", "          warn_after: {count: 24, period: hour}", "          error_after: {count: 48, period: hour}");
  }
  yml.push("", "models:", `  - name: ${ir.name}`, `    description: "${describe(ir).replace(/"/g, "'")}"`);
  if (keyCols.length > 1) yml.push("    data_tests:", "      - dbt_utils.unique_combination_of_columns:", "          combination_of_columns:", ...keyCols.map((k) => `            - ${k}`));
  yml.push("    columns:");
  for (const c of outCols) {
    yml.push(`      - name: ${c.name}`, `        description: "${c.desc.replace(/"/g, "'")}"`);
    const tests: string[] = [];
    if (c.notNull) tests.push("not_null");
    if (keyCols.length === 1 && c.name === keyCols[0] && ir.pattern === "basic") tests.push("unique");
    if (c.values?.length) {
      yml.push("        data_tests:");
      for (const t of tests) yml.push(`          - ${t}`);
      yml.push("          - accepted_values:", `              arguments:`, `                values: [${c.values.map((v) => `'${v}'`).join(", ")}]`);
    } else if (tests.length) yml.push(`        data_tests: [${tests.join(", ")}]`);
  }
  void allTables;
  return [sqlFile, { name: "models/marts/schema.yml", language: "yaml", content: yml.join("\n") + "\n" }];
}

function describe(ir: QueryIR): string {
  const m = ir.metrics.map((x) => x.as.replace(/_/g, " ")).join(", ");
  const d = ir.dims.map((x) => x.as.replace(/_/g, " ")).join(", ");
  switch (ir.pattern) {
    case "anti_join":
      return `${ir.extra!.parent!.name} rows that have no matching ${ir.extra!.child!.name} rows.`;
    case "cohort":
      return `Monthly retention cohorts built from ${ir.base.name}.`;
    case "duplicates":
      return `Keys in ${ir.base.name} that appear more than once.`;
    case "listing":
      return `Cleaned view of ${ir.base.name}.`;
  }
  return `${m || "rows"}${d ? ` by ${d}` : ""} from ${ir.base.name}.`;
}

function outputColumns(ir: QueryIR): { name: string; desc: string; notNull?: boolean; values?: string[] }[] {
  if (ir.pattern === "listing") return ir.base.columns.slice(0, 12).map((c) => ({ name: c.name, desc: c.comment ?? `${c.name} from ${ir.base.name}`, notNull: !!c.pk }));
  if (ir.pattern === "cohort") return [
    { name: "cohort_month", desc: "Month of first activity", notNull: true },
    { name: "months_since_first", desc: "Months since the cohort month", notNull: true },
    { name: "active", desc: "Distinct active entities" },
    { name: "cohort_size", desc: "Entities in the cohort" },
    { name: "retention_pct", desc: "Share of the cohort active" },
  ];
  if (ir.pattern === "anti_join") return ir.extra!.parent!.columns.slice(0, 6).map((c) => ({ name: c.name, desc: c.comment ?? c.name, notNull: !!c.pk }));
  const out: { name: string; desc: string; notNull?: boolean; values?: string[] }[] = ir.dims.map((d) => ({
    name: d.as,
    desc: d.kind === "time" ? `${d.grain} of ${d.ref.table.name}.${d.ref.col.name}` : `${d.ref.table.name}.${d.ref.col.name}`,
    notNull: d.kind === "time" || !d.ref.col.nullable,
    values: d.kind === "col" && d.ref.col.comment && /,|\bor\b/.test(d.ref.col.comment) ? d.ref.col.comment.split(/,\s*|\s+or\s+/).map((s) => s.trim()).filter((s) => /^[\w-]+$/.test(s)) : undefined,
  }));
  for (const m of ir.metrics) out.push({ name: m.as, desc: m.ref ? `${m.fn.toUpperCase()} of ${m.ref.table.name}.${m.ref.col.name}` : "Row count", notNull: m.fn === "count" });
  if (ir.pattern === "running_total") out.push({ name: `running_${ir.metrics[0].as}`, desc: "Cumulative total" });
  if (ir.pattern === "mom_growth") out.push({ name: `previous_${ir.metrics[0].as}`, desc: "Value in the previous period" }, { name: "growth_pct", desc: "Change vs previous period, %" });
  if (ir.pattern === "top_per_group") out.push({ name: "rank_in_group", desc: "Rank within the group", notNull: true });
  return out;
}

// ---------------- PySpark ----------------

const pyCol = (r: ColRef) => `F.col("${r.alias}.${r.col.name}")`;

function pyFilter(f: Filter): string {
  const c = pyCol(f.ref);
  switch (f.kind) {
    case "since":
      return f.unit === "day" || f.unit === "week"
        ? `${c} >= F.date_sub(F.current_date(), ${f.unit === "week" ? f.n * 7 : f.n})`
        : `${c} >= F.add_months(F.current_date(), -${f.unit === "year" ? f.n * 12 : f.unit === "quarter" ? f.n * 3 : f.n})`;
    case "this":
      return `${c} >= F.date_trunc("${f.unit}", F.current_timestamp())`;
    case "year":
      return `F.year(${c}) == ${f.year}`;
    case "eq":
      return `${c} == "${f.value}"`;
    case "in":
      return `${c}.isin(${f.values.map((v) => `"${v}"`).join(", ")})`;
  }
}

export function renderPySpark(ir: QueryIR, dialect: Dialect): CodeFile[] {
  const joins = neededJoins(ir);
  const tablesUsed = [...new Map([ir.base, ...joins.map((j) => j.table), ...(ir.extra?.child ? [ir.extra.child] : [])].map((t) => [t.name, t])).values()];
  const target = dialect === "databricks" ? `main.analytics.${ir.name}` : `analytics.${ir.name}`;
  const L: string[] = [];
  L.push(`"""`, `${ir.name}: ${describe(ir)}`, ``, `Generated by DataForge OS. Reads raw tables, deduplicates on the primary key,`, `applies the transformation, runs data-quality checks and MERGEs into a Delta table.`, `"""`);
  L.push(`from pyspark.sql import SparkSession, DataFrame, Window`, `from pyspark.sql import functions as F`, `from delta.tables import DeltaTable`, ``);
  L.push(`spark = SparkSession.builder.appName("${ir.name}").getOrCreate()`, `SOURCE_SCHEMA = "raw"`, `TARGET_TABLE = "${target}"`, ``);
  L.push(`def latest_by_key(df: DataFrame, key: str, order_col: str | None) -> DataFrame:`, `    """Keep one row per key: the most recently updated one."""`, `    if order_col is None:`, `        return df.dropDuplicates([key])`, `    w = Window.partitionBy(key).orderBy(F.col(order_col).desc_nulls_last())`, `    return df.withColumn("_rn", F.row_number().over(w)).filter("_rn = 1").drop("_rn")`, ``, ``);
  L.push(`# 1. Extract`);
  const aliasOf = new Map<string, string>([[ir.base.name, ir.baseAlias], ...joins.map((j) => [j.table.name, j.alias] as [string, string])]);
  if (ir.extra?.child) aliasOf.set(ir.extra.child.name, "x");
  for (const t of tablesUsed) {
    const pk = t.columns.find((c) => c.pk);
    const ord = t.columns.find((c) => c.category === "timestamp" && /updated|modified|created|_at$/.test(c.name));
    L.push(`${t.name} = latest_by_key(spark.table(f"{SOURCE_SCHEMA}.${t.name}"), ${pk ? `"${pk.name}"` : `"${t.columns[0].name}"`}, ${ord ? `"${ord.name}"` : "None"}).alias("${aliasOf.get(t.name)}")`);
  }
  L.push(``, `# 2. Transform`);
  if (ir.pattern === "anti_join") {
    const pk = ir.extra!.parent!.columns.find((c) => c.pk)!;
    L.push(`result = ${ir.extra!.parent!.name}.join(`, `    ${ir.extra!.child!.name},`, `    F.col("${ir.baseAlias}.${pk.name}") == F.col("x.${ir.extra!.childFk!.name}"),`, `    "left_anti",`, `)`);
  } else if (ir.pattern === "basic" || ir.pattern === "running_total" || ir.pattern === "mom_growth" || ir.pattern === "listing" || ir.pattern === "duplicates") {
    L.push(`df = ${ir.base.name}`);
    for (const j of joins) L.push(`df = df.join(${j.table.name}, ${pyCol(j.left)} == ${pyCol(j.right)}, "${j.left.col.nullable && !j.left.col.pk ? "left" : "inner"}")`);
    for (const f of ir.filters) L.push(`df = df.filter(${pyFilter(f)})`);
    if (ir.pattern === "listing") {
      L.push(`result = df.select(${ir.base.columns.slice(0, 12).map((c) => `"${ir.baseAlias}.${c.name}"`).join(", ")})`);
    } else {
      const dims = ir.dims.map((d) => (d.kind === "time" ? `F.date_trunc("${d.grain}", ${pyCol(d.ref)}).cast("date").alias("${d.as}")` : `${pyCol(d.ref)}.alias("${d.as}")`));
      const aggs = ir.metrics.map((m) => {
        switch (m.fn) {
          case "count":
            return `F.count(F.lit(1)).alias("${m.as}")`;
          case "count_distinct":
            return `F.countDistinct(${pyCol(m.ref!)}).alias("${m.as}")`;
          case "avg":
            return `F.round(F.avg(${pyCol(m.ref!)}), 2).alias("${m.as}")`;
          case "sum":
            return `F.round(F.sum(${pyCol(m.ref!)}), 2).alias("${m.as}")`;
          default:
            return `F.${m.fn}(${pyCol(m.ref!)}).alias("${m.as}")`;
        }
      });
      L.push(`result = (`, `    df.groupBy(`, ...dims.map((d) => `        ${d},`), `    )`, `    .agg(`, ...aggs.map((a) => `        ${a},`), `    )`, `)`);
      if (ir.pattern === "duplicates") L.push(`result = result.filter(F.col("copies") > 1)`);
      const t = ir.dims.find((d) => d.kind === "time");
      if ((ir.pattern === "running_total" || ir.pattern === "mom_growth") && t) {
        const others = ir.dims.filter((d) => d !== t).map((d) => `"${d.as}"`);
        L.push(`w = Window${others.length ? `.partitionBy(${others.join(", ")})` : ""}.orderBy("${t.as}")`);
        const m = ir.metrics[0].as;
        if (ir.pattern === "running_total") L.push(`result = result.withColumn("running_${m}", F.sum("${m}").over(w.rowsBetween(Window.unboundedPreceding, Window.currentRow)))`);
        else L.push(`result = (`, `    result.withColumn("previous_${m}", F.lag("${m}").over(w))`, `    .withColumn("growth_pct", F.round(100 * (F.col("${m}") - F.col("previous_${m}")) / F.col("previous_${m}"), 1))`, `)`);
      }
      if (ir.order && ir.pattern === "basic") L.push(`result = result.orderBy(F.col("${ir.order.expr}").${ir.order.desc ? "desc" : "asc"}())`);
      if (ir.limit && ir.pattern === "basic") L.push(`result = result.limit(${ir.limit})`);
    }
  } else {
    // cohort / top-per-group: express the window logic in Spark SQL
    for (const t of tablesUsed) L.push(`${t.name}.createOrReplaceTempView("${t.name}")`);
    L.push(`result = spark.sql("""`, ...fromDuck(renderCanonical(ir), "databricks").sql.split("\n").map((l) => "    " + l), `""")`);
  }
  const keys = ir.pattern === "listing" ? [ir.base.columns.find((c) => c.pk)?.name ?? ir.base.columns[0].name] : ir.pattern === "anti_join" ? [ir.extra!.parent!.columns.find((c) => c.pk)!.name] : ir.pattern === "cohort" ? ["cohort_month", "months_since_first"] : ir.dims.map((d) => d.as);
  L.push(``, `# 3. Data-quality checks (fail fast before writing)`, `row_count = result.count()`, `assert row_count > 0, "No rows produced; check the source tables and filters"`);
  for (const k of keys) L.push(`assert result.filter(F.col("${k}").isNull()).count() == 0, "Null ${k}"`);
  L.push(`dupes = result.groupBy(${keys.map((k) => `"${k}"`).join(", ")}).count().filter("count > 1").count()`, `assert dupes == 0, f"{dupes} duplicate keys"`);
  L.push(``, `# 4. Load: MERGE so re-runs are idempotent`, `if spark.catalog.tableExists(TARGET_TABLE):`, `    (`, `        DeltaTable.forName(spark, TARGET_TABLE).alias("t")`, `        .merge(result.alias("s"), "${keys.map((k) => `t.${k} = s.${k}`).join(" AND ")}")`, `        .whenMatchedUpdateAll()`, `        .whenNotMatchedInsertAll()`, `        .execute()`, `    )`, `else:`);
  const time = ir.dims.find((d) => d.kind === "time");
  L.push(`    result.write.format("delta")${time ? `.partitionBy("${time.as}")` : ""}.saveAsTable(TARGET_TABLE)`, ``, `print(f"Loaded {row_count} rows into {TARGET_TABLE}")`);
  return [{ name: `jobs/${ir.name}.py`, language: "python", content: L.join("\n") + "\n" }];
}

// ---------------- DDL ----------------

export function renderDDL(ir: QueryIR | null, prompt: string, tables: Table[], dialect: Dialect): CodeFile[] {
  const p = prompt.toLowerCase();
  const named = tables.filter((t) => p.includes(t.name.toLowerCase()) || p.includes(t.name.toLowerCase().replace(/^(dim|fact)_/, "")));
  const pick = named.length ? named : tables;
  let out = `-- Generated by DataForge OS · ${DIALECTS.find((d) => d.id === dialect)!.label} DDL\n-- ${pick.length} table(s) with keys${dialect === "bigquery" ? ", partitioning and clustering" : dialect === "snowflake" ? " and clustering keys" : dialect === "databricks" ? " and liquid clustering" : ""}\n\n`;
  out += generateDDL(pick, dialect, { warehouseHints: true });
  const wantsSummary = /summary|aggregate|mart|rollup|daily|monthly|by |per /.test(p);
  if (ir && wantsSummary && ir.metrics.length && ir.pattern === "basic") {
    const ds = dialect === "bigquery" ? "analytics" : dialect === "tsql" ? "dbo" : dialect === "snowflake" ? "ANALYTICS.PUBLIC" : dialect === "databricks" ? "main.analytics" : "public";
    const sel = fromDuck(renderCanonical({ ...ir, limit: null, order: null }), dialect).sql;
    out += `\n\n-- Summary table for: "${prompt.trim()}"\n`;
    if (dialect === "tsql") out += `SELECT *\nINTO ${ds}.${ir.name}\nFROM (\n${sel}\n) AS src;`;
    else out += `CREATE ${dialect === "snowflake" ? "OR REPLACE " : ""}TABLE ${ds}.${ir.name}${dialect === "bigquery" && ir.dims.some((d) => d.kind === "time") ? `\nPARTITION BY ${ir.dims.find((d) => d.kind === "time")!.as}` : ""} AS\n${sel};`;
  }
  return [{ name: `ddl_${dialect}.sql`, language: "sql", content: out + "\n" }];
}
