import { toDuck } from "../dialect";
import type { Dialect, Table } from "../types";

export interface PlanStep {
  kind: "cte" | "scan" | "join" | "filter" | "aggregate" | "window" | "having" | "sort" | "limit" | "project";
  title: string;
  detail: string;
}

export interface Explanation {
  steps: PlanStep[];
  tips: string[];
  warnings: string[];
}

/** Cut a clause at the first ')' that closes a parenthesis opened before it. */
function trimUnbalanced(s: string) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")" && --depth < 0) return s.slice(0, i);
  }
  return s;
}

function strip(sql: string) {
  return sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/'(?:[^']|'')*'/g, "'…'");
}

/** A readable, logical-order breakdown of a query plus dialect-specific tuning tips. */
export function explainQuery(sqlIn: string, dialect: Dialect, tables: Table[]): Explanation {
  const { sql: canon } = toDuck(sqlIn, dialect, tables.map((t) => t.name));
  const sql = strip(canon);
  const up = sql.toUpperCase();
  const steps: PlanStep[] = [];
  const tips: string[] = [];
  const warnings: string[] = [];
  const byName = new Map(tables.map((t) => [t.name.toLowerCase(), t]));

  const ctes = [...sql.matchAll(/(?:\bWITH|,)\s*([A-Za-z_]\w*)\s+AS\s*\(/gi)].map((m) => m[1]);
  for (const c of ctes) steps.push({ kind: "cte", title: `Build CTE ${c}`, detail: "Evaluated as an inline view (most engines inline or materialise it once)." });

  const sources = [...sql.matchAll(/\b(FROM|JOIN)\s+([A-Za-z_"][\w."]*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/gi)];
  const scanned = new Set<string>();
  for (const m of sources) {
    const name = m[2].replace(/"/g, "").split(".").pop()!.toLowerCase();
    if (ctes.map((c) => c.toLowerCase()).includes(name) || scanned.has(name) || name === "(") continue;
    scanned.add(name);
    const t = byName.get(name);
    const rows = t?.rowCount ? `${t.rowCount.toLocaleString()} rows in the sandbox` : t ? "row count not loaded yet" : "not in the workspace";
    steps.push({ kind: "scan", title: `Scan ${name}`, detail: t ? `${t.columns.length} columns, ${rows}.` : rows });
  }
  if (/SELECT\s+\*/i.test(sql)) warnings.push("SELECT * reads every column. On columnar warehouses that scans (and bills) more data than needed.");

  const joinRe = /\b((?:LEFT|RIGHT|FULL|INNER|CROSS)(?:\s+OUTER)?\s+)?JOIN\s+([A-Za-z_"][\w."]*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?\s*(?:ON\s+([\s\S]*?)(?=\b(?:LEFT|RIGHT|FULL|INNER|CROSS|JOIN|WHERE|GROUP|ORDER|HAVING|QUALIFY|LIMIT|UNION|WINDOW)\b|\)|$))?/gi;
  for (const m of sql.matchAll(joinRe)) {
    const kind = (m[1] || "INNER ").trim().toUpperCase();
    const target = m[2].replace(/"/g, "").split(".").pop()!;
    const on = (m[4] || "").replace(/\s+/g, " ").trim();
    let detail = on ? `Match on ${on}.` : "No join condition: every row pairs with every row.";
    const t = byName.get(target.toLowerCase());
    const keyCol = on.match(/\.\s*"?(\w+)"?\s*=\s*\w+\.\s*"?(\w+)"?/);
    if (t && keyCol) {
      const pk = t.columns.find((c) => c.pk);
      if (pk && (keyCol[1] === pk.name || keyCol[2] === pk.name)) detail += ` Joins to ${target}'s primary key, so each row matches at most one ${target} row (no fan-out).`;
      else warnings.push(`The join to ${target} is not on its primary key. Check for duplicate matches inflating counts and sums.`);
    }
    if (!on && !/CROSS/.test(kind)) warnings.push(`Join to ${target} has no ON clause.`);
    steps.push({ kind: "join", title: `${kind.replace(" OUTER", "")} JOIN ${target}`, detail: `${detail}${/LEFT/.test(kind) ? " Rows without a match are kept with NULLs." : ""}` });
  }

  const where = up.lastIndexOf("WHERE ") >= 0 ? sql.slice(up.lastIndexOf("WHERE ") + 6).split(/\b(?:GROUP\s+BY|ORDER\s+BY|HAVING|QUALIFY|LIMIT|WINDOW)\b/i)[0] : "";
  if (where.trim()) {
    const w = trimUnbalanced(where).replace(/\s+/g, " ").trim();
    steps.push({ kind: "filter", title: "Filter rows", detail: `Keep rows where ${w.slice(0, 220)}${w.length > 220 ? "…" : ""}.` });
    if (/\b(LOWER|UPPER|CAST|DATE_TRUNC|YEAR|TO_DATE)\s*\([^)]*\)\s*(=|>|<)/i.test(w)) warnings.push("A function wraps a filtered column. That can stop partition pruning or index use; compare the raw column to a computed constant instead.");
    if (/NOT\s+IN\s*\(\s*SELECT/i.test(w)) warnings.push("NOT IN (subquery) returns nothing if the subquery yields a NULL. NOT EXISTS is safer.");
  } else if (scanned.size) {
    tips.push("There is no WHERE clause, so every row is scanned. Add a date filter if you only need recent data.");
  }

  const aggs = [...new Set([...sql.matchAll(/\b(COUNT|SUM|AVG|MIN|MAX|STRING_AGG|COUNT_IF|APPROX_COUNT_DISTINCT|ARRAY_AGG)\s*\(/gi)].map((m) => m[1].toUpperCase()))];
  const groupBy = sql.match(/GROUP\s+BY\s+([\s\S]*?)(?=\b(?:HAVING|ORDER|QUALIFY|LIMIT|WINDOW)\b|\)|;|$)/i);
  if (aggs.length || groupBy) {
    steps.push({ kind: "aggregate", title: groupBy ? "Group and aggregate" : "Aggregate all rows", detail: `${groupBy ? `Hash-group by ${groupBy[1].replace(/\s+/g, " ").trim()}` : "One output row"}${aggs.length ? `, computing ${aggs.join(", ")}` : ""}.` });
    if (/COUNT\s*\(\s*DISTINCT/i.test(sql)) tips.push(dialect === "bigquery" ? "COUNT(DISTINCT) is exact but costly at scale; APPROX_COUNT_DISTINCT is ~1% off and much cheaper." : dialect === "snowflake" ? "For very large tables, APPROX_COUNT_DISTINCT (HyperLogLog) is far cheaper than COUNT(DISTINCT)." : "COUNT(DISTINCT) needs a full shuffle/sort; consider an approximate count on very large data.");
  }
  if (/\bHAVING\b/i.test(sql)) steps.push({ kind: "having", title: "Filter groups", detail: `Keep groups where ${(sql.match(/HAVING\s+([\s\S]*?)(?=\b(?:ORDER|QUALIFY|LIMIT)\b|$)/i)?.[1] ?? "").trim()}.` });
  const windows = [...sql.matchAll(/\b(ROW_NUMBER|RANK|DENSE_RANK|LAG|LEAD|SUM|AVG|COUNT|FIRST_VALUE|LAST_VALUE|NTILE)\s*\([^()]*\)\s*OVER\s*\(([^()]*)\)/gi)];
  if (windows.length) {
    const fns = [...new Set(windows.map((w) => w[1].toUpperCase()))];
    const parts = [...new Set(windows.map((w) => w[2].replace(/\s+/g, " ").trim()))];
    steps.push({ kind: "window", title: `Window functions: ${fns.join(", ")}`, detail: `Sort and scan each window: ${parts.slice(0, 2).join(" | ")}.` });
  }
  if (/\bQUALIFY\b/i.test(sql)) steps.push({ kind: "filter", title: "QUALIFY", detail: "Filter on the window results without a wrapping subquery." });
  const ord = sql.match(/ORDER\s+BY\s+([^;]*?)(?=\bLIMIT\b|;|$)/gi);
  if (ord) steps.push({ kind: "sort", title: "Sort the result", detail: `${trimUnbalanced(ord[ord.length - 1]).replace(/\s+/g, " ").trim()}.` });
  const lim = sql.match(/LIMIT\s+(\d+)/gi);
  if (lim) steps.push({ kind: "limit", title: `Return ${lim[lim.length - 1].replace(/LIMIT\s+/i, "")} rows`, detail: ord ? "With ORDER BY, engines use a top-N heap instead of a full sort." : "Without ORDER BY, which rows come back is not guaranteed." });
  steps.push({ kind: "project", title: "Project output columns", detail: "Compute the SELECT list and return it." });

  const datey = tables.find((t) => scanned.has(t.name.toLowerCase()) && t.columns.some((c) => c.category === "date" || c.category === "timestamp") && t.columns.some((c) => c.fk));
  switch (dialect) {
    case "snowflake":
      tips.push("Snowflake prunes micro-partitions on clustered columns. Filter on the raw date column so pruning works, and check Query Profile for 'Partitions scanned'.");
      if (datey) tips.push(`If ${datey.name} grows past ~1 TB, consider CLUSTER BY on its date column.`);
      break;
    case "bigquery":
      tips.push("BigQuery bills bytes scanned. Select only needed columns and filter on the partition column; use a dry run to see bytes before running.");
      if (datey) tips.push(`Partition ${datey.name} by its date and cluster by the join keys to cut scanned bytes.`);
      break;
    case "postgres":
      tips.push("Index foreign key columns used in joins, and run EXPLAIN (ANALYZE, BUFFERS) to see actual row counts against estimates.");
      break;
    case "databricks":
      tips.push("Delta skips files using column stats. Liquid clustering (or Z-ORDER) on filter and join keys helps, and Photon speeds up aggregations.");
      break;
    case "tsql":
      tips.push("Check the actual execution plan for scans versus seeks. A covering nonclustered index on join and filter columns usually helps most; columnstore suits large aggregations.");
      break;
  }
  return { steps, tips, warnings };
}
