"use client";
import { fromDuck } from "./dialect";
import { exec, runQuery } from "./duckdb";
import { mulberry32 } from "./samples";
import type { Column, Dialect, Table } from "./types";

export interface Pair {
  s: string;
  t: string;
}

export interface ReconOptions {
  trim: boolean;
  ignoreCase: boolean;
  tolerance: number; // absolute, for numeric columns
}

export interface ReconResult {
  source: string;
  target: string;
  keys: Pair[];
  cols: Pair[];
  sourceRows: number;
  targetRows: number;
  matched: number;
  sourceOnly: number;
  targetOnly: number;
  changed: number;
  sourceDupKeys: number;
  targetDupKeys: number;
  byColumn: { col: Pair; mismatches: number }[];
  totals: { col: Pair; source: number | null; target: number | null }[];
  schema: { onlySource: string[]; onlyTarget: string[]; typeDiffs: { col: Pair; s: string; t: string }[] };
  samples: { sourceOnly: Record<string, unknown>[]; targetOnly: Record<string, unknown>[]; changed: Record<string, unknown>[] };
  ms: number;
}

const qi = (s: string) => `"${s.replace(/"/g, '""')}"`;
const lc = (s: string) => s.toLowerCase();

export function matchColumns(src: Table, tgt: Table): Pair[] {
  const byName = new Map(tgt.columns.map((c) => [lc(c.name), c.name]));
  return src.columns.filter((c) => byName.has(lc(c.name))).map((c) => ({ s: c.name, t: byName.get(lc(c.name))! }));
}

export function suggestKeys(src: Table, tgt: Table): Pair[] {
  const common = matchColumns(src, tgt);
  const pk = src.columns.filter((c) => c.pk).map((c) => lc(c.name));
  const byPk = common.filter((p) => pk.includes(lc(p.s)));
  if (byPk.length) return byPk;
  const idLike = common.find((p) => /(^id$|_id$|_key$|_no$|number$|_ref$|^code$)/i.test(p.s));
  return idLike ? [idLike] : common.slice(0, 1);
}

const isNumCol = (c?: Column) => c?.category === "number";
const isText = (c?: Column) => !c || c.category === "string" || c.category === "json";

function norm(expr: string, c: Column | undefined, o: ReconOptions) {
  if (!isText(c)) return expr;
  let e = `CAST(${expr} AS VARCHAR)`;
  if (o.trim) e = `TRIM(${e})`;
  if (o.ignoreCase) e = `LOWER(${e})`;
  return e;
}

/** A null-safe "values differ" expression for one compared column pair. */
function diffExpr(a: string, b: string, sc: Column | undefined, tc: Column | undefined, o: ReconOptions): string {
  if (isNumCol(sc) || isNumCol(tc)) {
    const x = isNumCol(sc) ? `CAST(${a} AS DOUBLE)` : `TRY_CAST(TRIM(CAST(${a} AS VARCHAR)) AS DOUBLE)`;
    const y = isNumCol(tc) ? `CAST(${b} AS DOUBLE)` : `TRY_CAST(TRIM(CAST(${b} AS VARCHAR)) AS DOUBLE)`;
    return `(${x} IS NULL AND ${y} IS NOT NULL) OR (${x} IS NOT NULL AND ${y} IS NULL) OR ABS(${x} - ${y}) > ${o.tolerance}`;
  }
  return `${norm(a, sc, o)} IS DISTINCT FROM ${norm(b, tc, o)}`;
}

function keyExpr(col: string, c: Column | undefined, o: ReconOptions) {
  return isText(c) ? norm(col, c, { ...o, ignoreCase: o.ignoreCase }) : `CAST(${col} AS VARCHAR)`;
}

/** The SQL that builds the comparison table: one row per key with side flags and per-column diffs. */
export function reconSQL(src: Table, tgt: Table, keys: Pair[], cols: Pair[], o: ReconOptions): string {
  const p = reconParts(src, tgt, keys, cols, o);
  return `WITH ${p.ctes}\n${p.select}`;
}

function reconParts(src: Table, tgt: Table, keys: Pair[], cols: Pair[], o: ReconOptions): { ctes: string; select: string } {
  const sc = (n: string) => src.columns.find((c) => c.name === n);
  const tc = (n: string) => tgt.columns.find((c) => c.name === n);
  const sKeys = keys.map((k, i) => `${keyExpr(qi(k.s), sc(k.s), o)} AS k${i}`).join(", ");
  const tKeys = keys.map((k, i) => `${keyExpr(qi(k.t), tc(k.t), o)} AS k${i}`).join(", ");
  const sCols = cols.map((c, i) => `${qi(c.s)} AS c${i}`).join(", ");
  const tCols = cols.map((c, i) => `${qi(c.t)} AS c${i}`).join(", ");
  const on = keys.map((_k, i) => `s.k${i} = t.k${i}`).join(" AND ");
  const diffs = cols.map((c, i) => `CASE WHEN s.__in = 1 AND t.__in = 1 AND (${diffExpr(`s.c${i}`, `t.c${i}`, sc(c.s), tc(c.t), o)}) THEN 1 ELSE 0 END AS d${i}`);
  const ctes = `s AS (
  SELECT * FROM (
    SELECT ${sKeys}${cols.length ? `, ${sCols}` : ""}, 1 AS __in,
      ROW_NUMBER() OVER (PARTITION BY ${keys.map((k) => qi(k.s)).join(", ")} ORDER BY ${keys.map((k) => qi(k.s)).join(", ")}) AS __rn
    FROM ${qi(src.name)}
  ) x WHERE __rn = 1
), t AS (
  SELECT * FROM (
    SELECT ${tKeys}${cols.length ? `, ${tCols}` : ""}, 1 AS __in,
      ROW_NUMBER() OVER (PARTITION BY ${keys.map((k) => qi(k.t)).join(", ")} ORDER BY ${keys.map((k) => qi(k.t)).join(", ")}) AS __rn
    FROM ${qi(tgt.name)}
  ) y WHERE __rn = 1
)`;
  const select = `SELECT ${keys.map((_k, i) => `COALESCE(s.k${i}, t.k${i}) AS k${i}`).join(", ")},
  CASE WHEN s.__in = 1 AND t.__in = 1 THEN 'both' WHEN s.__in = 1 THEN 'source_only' ELSE 'target_only' END AS side${cols.length ? ",\n  " + cols.map((_c, i) => `s.c${i} AS s${i}, t.c${i} AS t${i}`).join(", ") + ",\n  " + diffs.join(",\n  ") : ""}
FROM s FULL OUTER JOIN t ON ${on}`;
  return { ctes, select };
}

export async function reconcile(src: Table, tgt: Table, keys: Pair[], cols: Pair[], o: ReconOptions): Promise<ReconResult> {
  const t0 = performance.now();
  if (!keys.length) throw new Error("Pick at least one key column.");
  await exec(`CREATE OR REPLACE TABLE __recon AS ${reconSQL(src, tgt, keys, cols, o)}`);
  const anyDiff = cols.length ? cols.map((_c, i) => `d${i} = 1`).join(" OR ") : "1 = 0";
  const sum = (
    await runQuery(`SELECT
      COUNT(*) FILTER (WHERE side = 'both') AS matched,
      COUNT(*) FILTER (WHERE side = 'source_only') AS source_only,
      COUNT(*) FILTER (WHERE side = 'target_only') AS target_only,
      COUNT(*) FILTER (WHERE side = 'both' AND (${anyDiff})) AS changed
      ${cols.map((_c, i) => `, COUNT(*) FILTER (WHERE d${i} = 1) AS m${i}`).join("")}
    FROM __recon`)
  ).rows[0];
  const counts = async (t: Table, ks: string[]) => {
    const kx = ks.map(qi).join(", ");
    const r = (await runQuery(`SELECT (SELECT COUNT(*) FROM ${qi(t.name)}) AS n, (SELECT COUNT(*) FROM (SELECT ${kx} FROM ${qi(t.name)} GROUP BY ${kx} HAVING COUNT(*) > 1)) AS dups`)).rows[0];
    return { n: Number(r.n), dups: Number(r.dups) };
  };
  const sCnt = await counts(src, keys.map((k) => k.s));
  const tCnt = await counts(tgt, keys.map((k) => k.t));

  const numeric = cols.filter((c) => isNumCol(src.columns.find((x) => x.name === c.s)) || isNumCol(tgt.columns.find((x) => x.name === c.t)));
  const totals: ReconResult["totals"] = [];
  for (const c of numeric.slice(0, 6)) {
    const r = (await runQuery(`SELECT (SELECT SUM(TRY_CAST(${qi(c.s)} AS DOUBLE)) FROM ${qi(src.name)}) AS a, (SELECT SUM(TRY_CAST(${qi(c.t)} AS DOUBLE)) FROM ${qi(tgt.name)}) AS b`)).rows[0];
    totals.push({ col: c, source: r.a === null ? null : Number(r.a), target: r.b === null ? null : Number(r.b) });
  }

  // make leading or trailing spaces visible in the sample
  const show = (c: string) => `CASE WHEN CAST(${c} AS VARCHAR) <> TRIM(CAST(${c} AS VARCHAR)) THEN '"' || CAST(${c} AS VARCHAR) || '"' ELSE CAST(${c} AS VARCHAR) END`;
  const keyCols = keys.map((k, i) => `k${i} AS ${qi(k.s)}`).join(", ");
  const sideSample = async (side: string) =>
    (await runQuery(`SELECT ${keyCols}${cols.length ? ", " + cols.map((c, i) => `${side === "source_only" ? "s" : "t"}${i} AS ${qi(side === "source_only" ? c.s : c.t)}`).join(", ") : ""} FROM __recon WHERE side = '${side}' ORDER BY ALL LIMIT 200`)).rows;
  const changedRows = cols.length
    ? (
        await runQuery(
          cols
            .map((c, i) => `SELECT ${keyCols}, '${c.s.replace(/'/g, "''")}' AS "column", ${show(`s${i}`)} AS source_value, ${show(`t${i}`)} AS target_value FROM __recon WHERE d${i} = 1`)
            .join("\nUNION ALL\n") + `\nORDER BY ALL LIMIT 500`,
        )
      ).rows
    : [];

  const sByName = new Map(src.columns.map((c) => [lc(c.name), c]));
  const tByName = new Map(tgt.columns.map((c) => [lc(c.name), c]));
  const typeDiffs = matchColumns(src, tgt)
    .map((p) => ({ col: p, s: sByName.get(lc(p.s))!, t: tByName.get(lc(p.t))! }))
    .filter((x) => x.s.category !== x.t.category)
    .map((x) => ({ col: x.col, s: x.s.type, t: x.t.type }));

  return {
    source: src.name,
    target: tgt.name,
    keys,
    cols,
    sourceRows: sCnt.n,
    targetRows: tCnt.n,
    matched: Number(sum.matched),
    sourceOnly: Number(sum.source_only),
    targetOnly: Number(sum.target_only),
    changed: Number(sum.changed),
    sourceDupKeys: sCnt.dups,
    targetDupKeys: tCnt.dups,
    byColumn: cols.map((c, i) => ({ col: c, mismatches: Number(sum[`m${i}`]) })),
    totals,
    schema: {
      onlySource: src.columns.filter((c) => !tByName.has(lc(c.name))).map((c) => c.name),
      onlyTarget: tgt.columns.filter((c) => !sByName.has(lc(c.name))).map((c) => c.name),
      typeDiffs,
    },
    samples: { sourceOnly: await sideSample("source_only"), targetOnly: await sideSample("target_only"), changed: changedRows },
    ms: performance.now() - t0,
  };
}

/** A standalone reconciliation query to run in the warehouse, in the chosen dialect. */
export function warehouseSQL(src: Table, tgt: Table, keys: Pair[], cols: Pair[], o: ReconOptions, d: Dialect, asCheck = false): string {
  const anyDiff = cols.length ? cols.map((_c, i) => `d${i} = 1`).join(" OR ") : "1 = 0";
  const parts = reconParts(src, tgt, keys, cols, o);
  const duck = `-- Reconcile ${src.name} (source) against ${tgt.name} (target) on ${keys.map((k) => k.s).join(", ")}
${asCheck ? "-- Returns 1 when every key matches, else 0." : "-- Returns one row per key that is missing on a side or has a changed value."}
WITH ${parts.ctes}, recon AS (
${parts.select
  .split("\n")
  .map((l) => "  " + l)
  .join("\n")}
)
${asCheck ? "SELECT CASE WHEN COUNT(*) = 0 THEN 1 ELSE 0 END AS passed" : "SELECT *"}
FROM recon
WHERE side <> 'both' OR ${anyDiff}${asCheck ? "" : `\nORDER BY side, ${keys.map((_k, i) => `k${i}`).join(", ")}`}`;
  let out = fromDuck(duck, d).sql;
  if (d === "tsql") out = out.replace(/\bAS VARCHAR\)/g, "AS NVARCHAR(4000))").replace(/\bAS DOUBLE\)/g, "AS FLOAT)");
  if (d === "bigquery") out = out.replace(/\bAS VARCHAR\)/g, "AS STRING)").replace(/\bAS DOUBLE\)/g, "AS FLOAT64)").replace(/\bTRY_CAST\(/g, "SAFE_CAST(");
  if (d === "databricks") out = out.replace(/\bAS VARCHAR\)/g, "AS STRING)");
  if (d === "bigquery" || d === "databricks") out = out.replace(/"([^"\n]+)"/g, "`$1`");
  return out;
}

export function reportMarkdown(r: ReconResult, o: ReconOptions): string {
  const pass = r.sourceOnly === 0 && r.targetOnly === 0 && r.changed === 0 && r.sourceDupKeys === 0 && r.targetDupKeys === 0;
  const L = [
    `# Reconciliation: ${r.source} → ${r.target}`,
    "",
    `Run on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC in dataloom. Key: ${r.keys.map((k) => (k.s === k.t ? k.s : `${k.s} = ${k.t}`)).join(", ")}. Options: ${[o.trim && "trim text", o.ignoreCase && "ignore case", o.tolerance > 0 && `numeric tolerance ${o.tolerance}`].filter(Boolean).join(", ") || "exact match"}.`,
    "",
    `**Result: ${pass ? "PASS, the datasets match" : "FAIL, differences found"}**`,
    "",
    "| Check | Source | Target |",
    "| --- | --- | --- |",
    `| Rows | ${r.sourceRows.toLocaleString()} | ${r.targetRows.toLocaleString()} |`,
    `| Duplicate keys | ${r.sourceDupKeys} | ${r.targetDupKeys} |`,
    `| Keys only on this side | ${r.sourceOnly} | ${r.targetOnly} |`,
    ...r.totals.map((t) => `| SUM(${t.col.s}) | ${t.source?.toLocaleString(undefined, { maximumFractionDigits: 2 }) ?? "∅"} | ${t.target?.toLocaleString(undefined, { maximumFractionDigits: 2 }) ?? "∅"} |`),
    "",
    `Matched keys: ${r.matched.toLocaleString()}, of which ${r.changed.toLocaleString()} have at least one changed value.`,
    "",
    "| Column | Mismatches |",
    "| --- | --- |",
    ...r.byColumn.map((c) => `| ${c.col.s} | ${c.mismatches} |`),
  ];
  if (r.schema.onlySource.length || r.schema.onlyTarget.length || r.schema.typeDiffs.length) {
    L.push("", "## Schema differences", "");
    if (r.schema.onlySource.length) L.push(`- Only in source: ${r.schema.onlySource.join(", ")}`);
    if (r.schema.onlyTarget.length) L.push(`- Only in target: ${r.schema.onlyTarget.join(", ")}`);
    for (const t of r.schema.typeDiffs) L.push(`- ${t.col.s}: ${t.s} in source, ${t.t} in target`);
  }
  return L.join("\n") + "\n";
}

// ---------------- demo pair ----------------

/** A source extract and a warehouse load of the same orders, with realistic drift between them. */
export function demoPair(): { source: string; target: string } {
  const rnd = mulberry32(214);
  const statuses = ["placed", "shipped", "delivered", "returned"];
  const names = ["Asha Rao", "Liam Smith", "Priya Iyer", "Noah Chen", "Mia Garcia", "Kabir Das", "Emma Brown", "Arjun Nair", "Zara Khan", "Leo Martin"];
  const head = "order_id,customer_name,order_date,status,quantity,amount";
  const src: string[] = [head];
  const tgt: string[] = [head];
  for (let i = 0; i < 400; i++) {
    const id = 50001 + i;
    const name = names[Math.floor(rnd() * names.length)];
    const date = new Date(Date.UTC(2026, 10, 1) + Math.floor(rnd() * 60) * 86400000).toISOString().slice(0, 10);
    const status = statuses[Math.floor(rnd() * statuses.length)];
    const qty = 1 + Math.floor(rnd() * 5);
    const amount = (qty * (20 + rnd() * 380)).toFixed(2);
    src.push([id, name, date, status, qty, amount].join(","));
    const r = rnd();
    if (i % 67 === 11) continue; // dropped in the load
    let tName = name;
    let tStatus = status;
    let tAmount = amount;
    if (r < 0.025) tAmount = (Number(amount) * 1.18).toFixed(2); // tax applied twice
    else if (r < 0.045) tStatus = status.toUpperCase();
    else if (r < 0.06) tName = name + " ";
    else if (r < 0.07) tAmount = (Number(amount) + 0.004).toFixed(3); // rounding
    tgt.push([id, tName.includes(" ") && tName.endsWith(" ") ? `"${tName}"` : tName, date, tStatus, qty, tAmount].join(","));
    if (i === 120 || i === 333) tgt.push([id, tName, date, tStatus, qty, tAmount].join(",")); // loaded twice
  }
  for (let j = 0; j < 4; j++) tgt.push([59001 + j, names[j], "2026-12-30", "placed", 1, (49.99 + j).toFixed(2)].join(",")); // late arrivals not in the extract
  return { source: src.join("\n"), target: tgt.join("\n") };
}
