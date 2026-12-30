"use client";
import { categorize } from "./ddl";
import { runQuery } from "./duckdb";
import type { TypeCategory } from "./types";

export interface ColumnProfile {
  name: string;
  duckType: string;
  category: TypeCategory;
  inferred: string; // human label, e.g. "integer", "date", "text (mixed)"
  count: number;
  nulls: number;
  nullPct: number;
  distinct: number;
  min: string | null;
  max: string | null;
  mean: number | null;
  std: number | null;
  q25: number | null;
  q50: number | null;
  q75: number | null;
  top: { value: string; n: number }[];
  hist: { bin: number; lo: number; hi: number; n: number }[];
  keyCandidate: boolean;
}

export type Severity = "high" | "medium" | "low";

export interface Anomaly {
  id: string;
  severity: Severity;
  column: string | null;
  title: string;
  detail: string;
  examples?: string[];
  sql: string;
}

export interface Profile {
  table: string;
  rows: number;
  columns: ColumnProfile[];
  anomalies: Anomaly[];
  duplicateRows: number;
  nullCellPct: number;
  preview: { columns: string[]; rows: Record<string, unknown>[] };
  keyColumn: string | null;
  ms: number;
}

const qi = (s: string) => `"${s.replace(/"/g, '""')}"`;
const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

function label(duckType: string): string {
  const t = duckType.toUpperCase();
  if (/INT/.test(t)) return "integer";
  if (/DOUBLE|FLOAT|DECIMAL|REAL/.test(t)) return "decimal";
  if (/^DATE$/.test(t)) return "date";
  if (/TIMESTAMP/.test(t)) return "timestamp";
  if (/BOOL/.test(t)) return "boolean";
  if (/STRUCT|MAP|\[\]|JSON|LIST/.test(t)) return "nested";
  return "text";
}

export async function profileTable(table: string, raw: string | null): Promise<Profile> {
  const t0 = performance.now();
  const T = qi(table);
  const desc = await runQuery(`DESCRIBE ${T}`);
  const cols = desc.rows.map((r) => ({ name: String(r.column_name), type: String(r.column_type) }));
  const rows = Number((await runQuery(`SELECT COUNT(*) AS n FROM ${T}`)).rows[0].n);
  const summ = await runQuery(`SUMMARIZE ${T}`);
  const sBy = new Map(summ.rows.map((r) => [String(r.column_name), r]));
  const distinctQ = await runQuery(`SELECT ${cols.map((c, i) => `COUNT(DISTINCT ${qi(c.name)}) AS d${i}, COUNT(${qi(c.name)}) AS c${i}`).join(", ")} FROM ${T}`);
  const dRow = distinctQ.rows[0];

  const profiles: ColumnProfile[] = [];
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    const s = sBy.get(c.name) ?? {};
    const count = Number(dRow[`c${i}`]);
    const distinct = Number(dRow[`d${i}`]);
    const category = categorize(c.type.replace(/^HUGEINT|UBIGINT/, "BIGINT"));
    const numeric = category === "number";
    const p: ColumnProfile = {
      name: c.name,
      duckType: c.type,
      category,
      inferred: label(c.type),
      count,
      nulls: rows - count,
      nullPct: rows ? ((rows - count) / rows) * 100 : 0,
      distinct,
      min: s.min === null || s.min === undefined ? null : String(s.min),
      max: s.max === null || s.max === undefined ? null : String(s.max),
      mean: numeric ? num(s.avg) : null,
      std: numeric ? num(s.std) : null,
      q25: numeric ? num(s.q25) : null,
      q50: numeric ? num(s.q50) : null,
      q75: numeric ? num(s.q75) : null,
      top: [],
      hist: [],
      keyCandidate: false,
    };
    if (!numeric || distinct <= 12) {
      const top = await runQuery(`SELECT CAST(${qi(c.name)} AS VARCHAR) AS v, COUNT(*) AS n FROM ${T} WHERE ${qi(c.name)} IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 6`);
      p.top = top.rows.map((r) => ({ value: String(r.v), n: Number(r.n) }));
    }
    if (numeric && distinct > 12 && p.min !== null && p.max !== null && Number(p.max) > Number(p.min)) {
      const lo = Number(p.min);
      const hi = Number(p.max);
      const w = (hi - lo) / 14;
      const h = await runQuery(`SELECT LEAST(13, FLOOR((${qi(c.name)} - ${lo}) / ${w}))::INT AS b, COUNT(*) AS n FROM ${T} WHERE ${qi(c.name)} IS NOT NULL GROUP BY 1 ORDER BY 1`);
      const byBin = new Map(h.rows.map((r) => [Number(r.b), Number(r.n)]));
      p.hist = Array.from({ length: 14 }, (_, b) => ({ bin: b, lo: lo + b * w, hi: lo + (b + 1) * w, n: byBin.get(b) ?? 0 }));
    }
    profiles.push(p);
  }

  // ----- key candidate -----
  const idLike = profiles.filter((p) => /(^id$|_id$|_key$|^key$|_no$|number$)/i.test(p.name) && p.category !== "boolean");
  const key = idLike.find((p) => p.distinct >= Math.max(1, p.count) * 0.9) ?? (profiles[0] && profiles[0].distinct >= profiles[0].count * 0.95 && profiles[0].count > 1 ? profiles[0] : undefined);
  if (key) key.keyCandidate = true;

  // ----- anomalies -----
  const anomalies: Anomaly[] = [];
  const add = (a: Omit<Anomaly, "id">) => anomalies.push({ ...a, id: `${a.column ?? "table"}:${a.title}` });

  if (key && key.distinct < key.count) {
    const dupes = await runQuery(`SELECT CAST(${qi(key.name)} AS VARCHAR) AS k, COUNT(*) AS n FROM ${T} WHERE ${qi(key.name)} IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1 ORDER BY 2 DESC LIMIT 5`);
    const nDup = Number((await runQuery(`SELECT COUNT(*) AS n FROM (SELECT ${qi(key.name)} FROM ${T} WHERE ${qi(key.name)} IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1)`)).rows[0].n);
    add({ severity: "high", column: key.name, title: "Duplicate primary key", detail: `${nDup} ${key.name} value${nDup === 1 ? "" : "s"} appear more than once (${key.count - key.distinct} extra rows). Deduplicate before loading, or MERGE will fail or double count.`, examples: dupes.rows.map((r) => `${r.k} ×${r.n}`), sql: `SELECT ${qi(key.name)}, COUNT(*) AS copies\nFROM ${T}\nGROUP BY 1\nHAVING COUNT(*) > 1\nORDER BY copies DESC` });
  }
  if (key && key.nulls > 0) add({ severity: "high", column: key.name, title: "Null key values", detail: `${key.nulls} rows have no ${key.name}.`, sql: `SELECT *\nFROM ${T}\nWHERE ${qi(key.name)} IS NULL` });

  const dupRows = Number((await runQuery(`SELECT (SELECT COUNT(*) FROM ${T}) - (SELECT COUNT(*) FROM (SELECT DISTINCT * FROM ${T})) AS n`)).rows[0].n);
  if (dupRows > 0) add({ severity: "medium", column: null, title: "Exact duplicate rows", detail: `${dupRows} rows are exact copies of another row.`, sql: `SELECT *, COUNT(*) AS copies\nFROM ${T}\nGROUP BY ALL\nHAVING COUNT(*) > 1` });

  for (const p of profiles) {
    const C = qi(p.name);
    if (p.nullPct >= 20) add({ severity: p.nullPct >= 50 ? "medium" : "low", column: p.name, title: "Many missing values", detail: `${p.nullPct.toFixed(1)}% of ${p.name} is empty.`, sql: `SELECT *\nFROM ${T}\nWHERE ${C} IS NULL\nLIMIT 100` });
    else if (p.nulls > 0 && p.nullPct >= 3) add({ severity: "low", column: p.name, title: "Missing values", detail: `${p.nulls} rows (${p.nullPct.toFixed(1)}%) have no ${p.name}.`, sql: `SELECT *\nFROM ${T}\nWHERE ${C} IS NULL\nLIMIT 100` });
    if (rows > 1 && p.distinct === 1 && p.nulls === 0) add({ severity: "low", column: p.name, title: "Constant column", detail: `Every row has the same ${p.name} (${p.top[0]?.value ?? p.min}). It carries no information.`, sql: `SELECT DISTINCT ${C} FROM ${T}` });

    if (p.category === "number" && p.q25 !== null && p.q75 !== null) {
      const iqr = p.q75 - p.q25;
      if (/qty|quantity|amount|price|revenue|total|cost|count|units|balance|age/i.test(p.name) && p.min !== null && Number(p.min) < 0) {
        const n = Number((await runQuery(`SELECT COUNT(*) AS n FROM ${T} WHERE ${C} < 0`)).rows[0].n);
        add({ severity: "medium", column: p.name, title: "Negative values", detail: `${n} rows have a negative ${p.name}, which is unusual for this kind of column.`, sql: `SELECT *\nFROM ${T}\nWHERE ${C} < 0` });
      }
      if (iqr > 0) {
        const hiF = p.q75 + 3 * iqr;
        const loF = p.q25 - 3 * iqr;
        const o = await runQuery(`SELECT COUNT(*) AS n, MAX(${C}) AS mx FROM ${T} WHERE ${C} > ${hiF} OR ${C} < ${loF}`);
        const n = Number(o.rows[0].n);
        if (n > 0 && n < rows * 0.05) add({ severity: "medium", column: p.name, title: "Extreme outliers", detail: `${n} value${n > 1 ? "s" : ""} sit far outside the typical range (beyond 3× IQR); the largest is ${Number(o.rows[0].mx).toLocaleString()}, against a median of ${p.q50?.toLocaleString()}.`, sql: `SELECT *\nFROM ${T}\nWHERE ${C} > ${hiF.toFixed(2)} OR ${C} < ${loF.toFixed(2)}\nORDER BY ${C} DESC` });
      }
    }

    // mixed types: read the raw text and see what parses
    if (raw && p.category === "string") {
      const R = qi(raw);
      const m = await runQuery(`SELECT COUNT(${C}) AS n, COUNT(TRY_CAST(${C} AS DOUBLE)) AS num, COUNT(TRY_CAST(${C} AS DATE)) AS dt, COUNT(*) FILTER (WHERE regexp_matches(${C}, '^\\d{1,2}/\\d{1,2}/\\d{4}$')) AS slash FROM ${R} WHERE TRIM(${C}) <> ''`);
      const n = Number(m.rows[0].n);
      const nn = Number(m.rows[0].num);
      const nd = Number(m.rows[0].dt);
      const ns = Number(m.rows[0].slash);
      if (n > 0 && nn / n >= 0.6 && nn < n) {
        const ex = await runQuery(`SELECT DISTINCT ${C} AS v FROM ${R} WHERE ${C} IS NOT NULL AND TRIM(${C}) <> '' AND TRY_CAST(${C} AS DOUBLE) IS NULL LIMIT 5`);
        p.inferred = "number (mixed)";
        add({ severity: "high", column: p.name, title: "Mixed types", detail: `${((nn / n) * 100).toFixed(1)}% of ${p.name} is numeric, but ${n - nn} values are not, so the whole column was read as text.`, examples: ex.rows.map((r) => String(r.v)), sql: `SELECT *\nFROM ${T}\nWHERE TRY_CAST(${C} AS DOUBLE) IS NULL AND ${C} IS NOT NULL` });
      } else if (n > 0 && (nd + ns) / n >= 0.6 && nd < n) {
        const ex = await runQuery(`SELECT DISTINCT ${C} AS v FROM ${R} WHERE ${C} IS NOT NULL AND TRY_CAST(${C} AS DATE) IS NULL LIMIT 5`);
        p.inferred = "date (mixed formats)";
        add({ severity: "high", column: p.name, title: "Mixed date formats", detail: `${n - nd} values in ${p.name} do not use the ISO yyyy-mm-dd format, so the column was read as text.`, examples: ex.rows.map((r) => String(r.v)), sql: `SELECT *\nFROM ${T}\nWHERE TRY_CAST(${C} AS DATE) IS NULL AND ${C} IS NOT NULL` });
      }
    }

    if (p.category === "string" && p.distinct > 1 && p.distinct <= 60) {
      const norm = Number((await runQuery(`SELECT COUNT(DISTINCT LOWER(TRIM(${C}))) AS n FROM ${T}`)).rows[0].n);
      if (norm < p.distinct) {
        const ex = await runQuery(`SELECT LOWER(TRIM(${C})) AS k, STRING_AGG(DISTINCT '"' || ${C} || '"', ', ') AS variants FROM ${T} GROUP BY 1 HAVING COUNT(DISTINCT ${C}) > 1 LIMIT 4`);
        add({ severity: "medium", column: p.name, title: "Inconsistent casing or spacing", detail: `${p.distinct - norm} extra variant${p.distinct - norm > 1 ? "s" : ""} of the same value differ only by case or whitespace.`, examples: ex.rows.map((r) => String(r.variants)), sql: `SELECT ${C}, COUNT(*) AS n\nFROM ${T}\nGROUP BY 1\nORDER BY LOWER(TRIM(${C}))` });
      }
      const ph = await runQuery(`SELECT COUNT(*) AS n FROM ${T} WHERE UPPER(TRIM(${C})) IN ('N/A', 'NA', 'NULL', 'NONE', '-', '?', 'UNKNOWN', 'TBD')`);
      const nph = Number(ph.rows[0].n);
      if (nph > 0) add({ severity: "low", column: p.name, title: "Placeholder values", detail: `${nph} rows use a placeholder such as "N/A" instead of a real value or NULL.`, sql: `SELECT *\nFROM ${T}\nWHERE UPPER(TRIM(${C})) IN ('N/A', 'NA', 'NULL', 'NONE', '-', '?', 'UNKNOWN', 'TBD')` });
    }
  }

  // date gaps on date-like columns (including text that is mostly dates)
  for (const p of profiles) {
    const isDate = p.category === "date" || p.category === "timestamp" || /date/.test(p.inferred);
    if (!isDate) continue;
    const C = qi(p.name);
    const expr = p.category === "string" ? `TRY_CAST(${C} AS DATE)` : `CAST(${C} AS DATE)`;
    const g = await runQuery(`WITH d AS (SELECT DISTINCT ${expr} AS dt FROM ${T} WHERE ${expr} IS NOT NULL),
g AS (SELECT dt, DATE_DIFF('day', LAG(dt) OVER (ORDER BY dt), dt) AS gap FROM d)
SELECT (SELECT MEDIAN(gap) FROM g) AS med, (SELECT COUNT(*) FROM d) AS days, dt, gap FROM g WHERE gap IS NOT NULL ORDER BY gap DESC LIMIT 1`);
    if (g.rows.length) {
      const med = Number(g.rows[0].med);
      const gap = Number(g.rows[0].gap);
      if (Number(g.rows[0].days) >= 10 && gap >= Math.max(4, med * 4)) {
        const end = String(g.rows[0].dt);
        add({ severity: "medium", column: p.name, title: "Sudden date gap", detail: `No rows for ${gap - 1} days before ${end}, while dates are normally ${med <= 1 ? "daily" : `${med} days apart`}. Check for a failed load in that window.`, sql: `WITH d AS (\n  SELECT DISTINCT ${expr} AS dt FROM ${T}\n)\nSELECT dt, LAG(dt) OVER (ORDER BY dt) AS previous_dt,\n       DATE_DIFF('day', LAG(dt) OVER (ORDER BY dt), dt) AS gap_days\nFROM d\nQUALIFY gap_days > 1\nORDER BY gap_days DESC` });
      }
      const fut = await runQuery(`SELECT COUNT(*) AS n FROM ${T} WHERE ${expr} > CURRENT_DATE + INTERVAL 1 DAY`);
      if (Number(fut.rows[0].n) > 0) add({ severity: "low", column: p.name, title: "Dates in the future", detail: `${fut.rows[0].n} rows are dated after today.`, sql: `SELECT *\nFROM ${T}\nWHERE ${expr} > CURRENT_DATE` });
    }
  }

  const order: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  anomalies.sort((a, b) => order[a.severity] - order[b.severity]);
  const preview = await runQuery(`SELECT * FROM ${T} LIMIT 60`);
  const nullCells = profiles.reduce((n, p) => n + p.nulls, 0);
  return {
    table,
    rows,
    columns: profiles,
    anomalies,
    duplicateRows: dupRows,
    nullCellPct: rows && profiles.length ? (nullCells / (rows * profiles.length)) * 100 : 0,
    preview: { columns: preview.columns, rows: preview.rows },
    keyColumn: key?.name ?? null,
    ms: performance.now() - t0,
  };
}
