import { splitTopLevel } from "./ddl";
import type { Dialect } from "./types";

/**
 * A pragmatic SQL dialect translator. It does not build a full AST; it rewrites the
 * function calls, interval arithmetic, quoting and LIMIT/TOP forms that differ between
 * warehouses. Every rewrite it applies is reported, so users can see what changed.
 *
 * Pipeline: source dialect → canonical (DuckDB-compatible) → target dialect.
 */

type CallRewriter = (name: string, args: string[]) => string | null;

/** Apply fn to every call of a function whose name matches, innermost calls first. */
function rewriteCalls(sql: string, names: string[], fn: CallRewriter): string {
  const set = new Set(names.map((n) => n.toUpperCase()));
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      const j = stringEnd(sql, i);
      out += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i);
      const end = nl === -1 ? sql.length : nl;
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    const m = /^[A-Za-z_][\w]*/.exec(sql.slice(i));
    if (m && (i === 0 || !/[\w.$]/.test(sql[i - 1]))) {
      const word = m[0];
      let k = i + word.length;
      while (sql[k] === " ") k++;
      if (sql[k] === "(" && set.has(word.toUpperCase())) {
        const close = matchParen(sql, k);
        if (close > 0) {
          const inner = rewriteCalls(sql.slice(k + 1, close), names, fn);
          const args = inner.trim() === "" ? [] : splitTopLevel(inner);
          const rep = fn(word.toUpperCase(), args);
          out += rep ?? `${word}(${inner})`;
          i = close + 1;
          continue;
        }
      }
      out += word;
      i += word.length;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function stringEnd(s: string, start: number) {
  let i = start + 1;
  while (i < s.length) {
    if (s[i] === "'" && s[i + 1] === "'") i += 2;
    else if (s[i] === "'") return i;
    else i++;
  }
  return s.length - 1;
}

function matchParen(s: string, open: number) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "-" && s[i + 1] === "-") {
      const nl = s.indexOf("\n", i);
      i = nl === -1 ? s.length : nl;
      continue;
    }
    if (s[i] === "'") i = stringEnd(s, i);
    else if (s[i] === "(") depth++;
    else if (s[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

/** Run fn only on the parts of sql that are outside string literals. */
function outsideStrings(sql: string, fn: (s: string) => string): string {
  let out = "";
  let buf = "";
  for (let i = 0; i < sql.length; i++) {
    if (sql[i] === "-" && sql[i + 1] === "-") {
      out += fn(buf);
      buf = "";
      const nl = sql.indexOf("\n", i);
      const end = nl === -1 ? sql.length : nl;
      out += sql.slice(i, end);
      i = end - 1;
      continue;
    }
    if (sql[i] === "'") {
      out += fn(buf);
      buf = "";
      const j = stringEnd(sql, i);
      out += sql.slice(i, j + 1);
      i = j;
    } else buf += sql[i];
  }
  return out + fn(buf);
}

const unitOf = (u: string) => u.replace(/['"]/g, "").trim().toLowerCase().replace(/s$/, "");
const isBareUnit = (a?: string) => !!a && /^(year|quarter|month|week|day|hour|minute|second|isoweek|dayofweek|date)s?$/i.test(a.trim());
const durFn: Record<string, (n: string) => string> = {
  day: (n) => `to_days(CAST(${n} AS INTEGER))`,
  week: (n) => `to_days(7 * CAST(${n} AS INTEGER))`,
  month: (n) => `to_months(CAST(${n} AS INTEGER))`,
  quarter: (n) => `to_months(3 * CAST(${n} AS INTEGER))`,
  year: (n) => `to_years(CAST(${n} AS INTEGER))`,
  hour: (n) => `to_hours(CAST(${n} AS BIGINT))`,
  minute: (n) => `to_minutes(CAST(${n} AS BIGINT))`,
  second: (n) => `to_seconds(CAST(${n} AS DOUBLE))`,
};
const interval = (n: string, unit: string) => (/^-?\d+$/.test(n.trim()) ? `INTERVAL ${n.trim().replace("-", "")} ${unit.toUpperCase()}` : (durFn[unit] ?? durFn.day)(n));
/** x ± n units, keeping the sign of a literal n */
const addInterval = (x: string, n: string, unit: string) => (/^\s*-\d+\s*$/.test(n) ? `(${x} - ${interval(n, unit)})` : `(${x} + ${interval(n, unit)})`);

export interface TranslateResult {
  sql: string;
  notes: string[];
}

/** Source dialect → DuckDB (also the canonical form). */
export function toDuck(sqlIn: string, from: Dialect | "duckdb", tableNames: string[] = []): TranslateResult {
  const notes = new Set<string>();
  let sql = sqlIn;
  if (from === "duckdb") return { sql, notes: [] };

  // quoting
  sql = outsideStrings(sql, (s) => {
    let r = s.replace(/`([^`]+)`/g, (_m, id) => {
      notes.add("Backtick identifiers → double quotes");
      return id.includes(".") ? id.split(".").map((p: string) => `"${p}"`).join(".") : `"${id}"`;
    });
    if (from === "tsql") r = r.replace(/\[([A-Za-z_][\w ]*)\]/g, (_m, id) => (notes.add("[bracket] identifiers → double quotes"), `"${id}"`));
    return r;
  });

  // strip warehouse qualifiers in front of known tables (db.schema.table → table)
  if (tableNames.length) {
    const names = tableNames.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const re = new RegExp(`(?:"?[\\w-]+"?\\.){1,2}"?(${names})"?(?![\\w])`, "gi");
    sql = outsideStrings(sql, (s) => s.replace(re, (_m, t) => (notes.add("Dropped database/schema prefixes for the sandbox"), t)));
  }

  // T-SQL TOP n → LIMIT n
  if (from === "tsql") {
    const top = sql.match(/\bSELECT\s+(DISTINCT\s+)?TOP\s*\(?\s*(\d+)\s*\)?\s+/i);
    if (top) {
      sql = sql.replace(top[0], `SELECT ${top[1] || ""}`);
      sql = sql.replace(/;\s*$/, "") + `\nLIMIT ${top[2]}`;
      notes.add("TOP n → LIMIT n");
    }
  }

  const names = ["DATEADD", "DATE_ADD", "DATE_SUB", "TIMESTAMP_ADD", "TIMESTAMP_SUB", "DATETIME_ADD", "DATETIME_SUB", "TIMESTAMPADD", "DATE_TRUNC", "TIMESTAMP_TRUNC", "DATETIME_TRUNC", "DATETRUNC", "DATEDIFF", "DATE_DIFF", "TIMESTAMP_DIFF", "DATEPART", "IFF", "IIF", "NVL", "NVL2", "ISNULL", "LEN", "GETDATE", "SYSDATE", "SYSDATETIME", "CURRENT_TIMESTAMP", "CURRENT_DATE", "NOW", "SAFE_CAST", "TRY_TO_NUMBER", "TRY_TO_DECIMAL", "TO_DATE", "TO_TIMESTAMP", "SAFE_DIVIDE", "COUNTIF", "LISTAGG", "DIV0", "ZEROIFNULL", "ADD_MONTHS", "TO_VARCHAR"];
  sql = rewriteCalls(sql, names, (name, a) => {
    switch (name) {
      case "DATEADD":
      case "TIMESTAMPADD":
        if (a.length === 3) {
          notes.add(`${name}(unit, n, x) → x + interval`);
          return addInterval(a[2], a[1], unitOf(a[0]));
        }
        return null;
      case "DATE_ADD":
      case "DATE_SUB":
      case "TIMESTAMP_ADD":
      case "TIMESTAMP_SUB":
      case "DATETIME_ADD":
      case "DATETIME_SUB": {
        if (a.length !== 2) return null;
        const op = name.endsWith("SUB") ? "-" : "+";
        if (/^INTERVAL\b/i.test(a[1])) {
          notes.add(`${name}(x, INTERVAL …) → x ${op} INTERVAL`);
          return `(${a[0]} ${op} ${a[1]})`;
        }
        notes.add(`${name}(x, n days) → x ${op} interval`);
        return op === "+" ? addInterval(a[0], a[1], "day") : `(${a[0]} - ${interval(a[1], "day")})`;
      }
      case "DATE_TRUNC":
      case "TIMESTAMP_TRUNC":
      case "DATETIME_TRUNC":
        if (a.length === 2 && isBareUnit(a[1]) && !isBareUnit(a[0])) {
          notes.add("DATE_TRUNC(x, UNIT) → DATE_TRUNC('unit', x)");
          return `DATE_TRUNC('${unitOf(a[1])}', ${a[0]})`;
        }
        if (name !== "DATE_TRUNC") {
          notes.add(`${name} → DATE_TRUNC`);
          return `DATE_TRUNC(${a.join(", ")})`;
        }
        if (a.length === 2 && isBareUnit(a[0])) return `DATE_TRUNC('${unitOf(a[0])}', ${a[1]})`;
        return null;
      case "DATETRUNC":
        if (a.length === 2) {
          notes.add("DATETRUNC(unit, x) → DATE_TRUNC('unit', x)");
          return `DATE_TRUNC('${unitOf(a[0])}', ${a[1]})`;
        }
        return null;
      case "DATEDIFF":
        if (a.length === 3) {
          notes.add("DATEDIFF(unit, a, b) → DATE_DIFF('unit', a, b)");
          return `DATE_DIFF('${unitOf(a[0])}', ${a[1]}, ${a[2]})`;
        }
        if (a.length === 2) {
          notes.add("DATEDIFF(end, start) → DATE_DIFF('day', start, end)");
          return `DATE_DIFF('day', ${a[1]}, ${a[0]})`;
        }
        return null;
      case "DATE_DIFF":
      case "TIMESTAMP_DIFF":
        if (a.length === 3 && isBareUnit(a[2])) {
          notes.add("DATE_DIFF(a, b, UNIT) → DATE_DIFF('unit', b, a)");
          return `DATE_DIFF('${unitOf(a[2])}', ${a[1]}, ${a[0]})`;
        }
        return null;
      case "DATEPART":
        if (a.length === 2) {
          notes.add("DATEPART → DATE_PART");
          return `DATE_PART('${unitOf(a[0])}', ${a[1]})`;
        }
        return null;
      case "IFF":
      case "IIF":
        notes.add(`${name} → IF`);
        return `IF(${a.join(", ")})`;
      case "NVL":
      case "ISNULL":
        if (a.length === 2) {
          notes.add(`${name} → COALESCE`);
          return `COALESCE(${a.join(", ")})`;
        }
        return null;
      case "NVL2":
        notes.add("NVL2 → CASE");
        return `CASE WHEN ${a[0]} IS NOT NULL THEN ${a[1]} ELSE ${a[2]} END`;
      case "LEN":
        notes.add("LEN → LENGTH");
        return `LENGTH(${a.join(", ")})`;
      case "GETDATE":
      case "SYSDATE":
      case "SYSDATETIME":
      case "CURRENT_TIMESTAMP":
      case "NOW":
        if (a.length === 0) {
          if (name !== "CURRENT_TIMESTAMP" && name !== "NOW") notes.add(`${name}() → CURRENT_TIMESTAMP`);
          return "CURRENT_TIMESTAMP";
        }
        return null;
      case "CURRENT_DATE":
        return a.length === 0 ? "CURRENT_DATE" : null;
      case "SAFE_CAST":
        notes.add("SAFE_CAST → TRY_CAST");
        return `TRY_CAST(${a.join(", ")})`;
      case "TRY_TO_NUMBER":
      case "TRY_TO_DECIMAL":
        notes.add(`${name} → TRY_CAST(… AS DOUBLE)`);
        return `TRY_CAST(${a[0]} AS DOUBLE)`;
      case "TO_DATE":
        if (a.length === 1) {
          notes.add("TO_DATE(x) → CAST(x AS DATE)");
          return `CAST(${a[0]} AS DATE)`;
        }
        return null;
      case "TO_TIMESTAMP":
        if (a.length === 1) return `CAST(${a[0]} AS TIMESTAMP)`;
        return null;
      case "TO_VARCHAR":
        if (a.length === 1) return `CAST(${a[0]} AS VARCHAR)`;
        return null;
      case "SAFE_DIVIDE":
      case "DIV0":
        notes.add(`${name}(a, b) → a / NULLIF(b, 0)`);
        return `(${a[0]} / NULLIF(${a[1]}, 0))`;
      case "ZEROIFNULL":
        return `COALESCE(${a[0]}, 0)`;
      case "COUNTIF":
        notes.add("COUNTIF → COUNT_IF");
        return `COUNT_IF(${a[0]})`;
      case "LISTAGG":
        notes.add("LISTAGG → STRING_AGG");
        return `STRING_AGG(${a[0]}, ${a[1] ?? "','"})`;
      case "ADD_MONTHS":
        notes.add("ADD_MONTHS → + interval");
        return addInterval(a[0], a[1], "month");
    }
    return null;
  });

  // BigQuery-style CURRENT_DATE() inside expressions already handled; bare SYSDATE (Oracle-ish)
  sql = outsideStrings(sql, (s) => s.replace(/\bSYSDATE\b(?!\s*\()/gi, "CURRENT_TIMESTAMP"));
  return { sql, notes: [...notes] };
}

/** A strptime format (%Y-%m-%d) in the notation of the target warehouse. */
export function strptimeTo(fmt: string, d: Dialect): string {
  if (d === "bigquery") return fmt;
  const sfpg: Record<string, string> = { "%Y": "YYYY", "%y": "YY", "%m": "MM", "%d": "DD", "%H": "HH24", "%I": "HH12", "%M": "MI", "%S": "SS", "%b": "MON", "%B": d === "postgres" ? "MONTH" : "MMMM", "%f": d === "postgres" ? "US" : "FF", "%p": "AM" };
  const spark: Record<string, string> = { "%Y": "yyyy", "%y": "yy", "%m": "MM", "%d": "dd", "%H": "HH", "%I": "hh", "%M": "mm", "%S": "ss", "%b": "MMM", "%B": "MMMM", "%f": "SSSSSS", "%p": "a" };
  const map = d === "databricks" || d === "tsql" ? spark : sfpg;
  return fmt.replace(/%[a-zA-Z]/g, (t) => map[t] ?? t);
}

/** T-SQL has no free-form date parser, so known formats map to a CONVERT style and run-together digits are split first. */
export function tsqlParse(e: string, fmt: string, type: "DATE" | "DATETIME2" = "DATETIME2"): string {
  const style: Record<string, number> = { "%Y-%m-%d": 23, "%Y%m%d": 112, "%d/%m/%Y": 103, "%m/%d/%Y": 101, "%d.%m.%Y": 104, "%d-%m-%Y": 105, "%m-%d-%Y": 110, "%d %b %Y": 106, "%Y-%m-%d %H:%M:%S": 120, "%Y-%m-%d %H:%M": 120, "%Y-%m-%dT%H:%M:%S": 126, "%Y/%m/%d": 111 };
  if (style[fmt]) return `TRY_CONVERT(${type}, ${e}, ${style[fmt]})`;
  if (fmt === "%Y%m%d%H%M%S" || fmt === "%Y%m%d%H%M") return `TRY_CONVERT(${type}, CONCAT(LEFT(${e}, 8), ' ', SUBSTRING(${e}, 9, 2), ':', SUBSTRING(${e}, 11, 2)${fmt.endsWith("%S") ? `, ':', SUBSTRING(${e}, 13, 2)` : ""}))`;
  return `TRY_CONVERT(${type}, ${e}) /* format ${fmt}: add a CONVERT style if needed */`;
}

/** Type names and boolean literals inside CASTs, for expressions written in the neutral (DuckDB) form. */
export function castTypes(sql: string, to: Dialect): string {
  const t: Partial<Record<Dialect, Record<string, string>>> = {
    bigquery: { VARCHAR: "STRING", DOUBLE: "FLOAT64", BIGINT: "INT64", INTEGER: "INT64", DECIMAL: "NUMERIC" },
    databricks: { VARCHAR: "STRING" },
    tsql: { VARCHAR: "NVARCHAR(4000)", DOUBLE: "FLOAT", TIMESTAMP: "DATETIME2", BOOLEAN: "BIT" },
    postgres: { DOUBLE: "DOUBLE PRECISION" },
    snowflake: { TIMESTAMP: "TIMESTAMP_NTZ", DOUBLE: "FLOAT" },
  };
  const map = t[to] ?? {};
  return outsideStrings(sql, (s) => s.replace(/\bAS (VARCHAR|DOUBLE|BIGINT|INTEGER|DECIMAL|TIMESTAMP|BOOLEAN)(?=\)|\()/g, (m, x: string) => (map[x] ? `AS ${map[x]}` : m)));
}

const TS_UNIT: Record<string, string> = { day: "DAY", week: "WEEK", month: "MONTH", quarter: "QUARTER", year: "YEAR", hour: "HOUR", minute: "MINUTE", second: "SECOND" };

/** Canonical (DuckDB) → target dialect. */
export function fromDuck(sqlIn: string, to: Dialect): TranslateResult {
  const notes = new Set<string>();
  let sql = sqlIn;

  // interval arithmetic: <operand> ± INTERVAL n UNIT  /  INTERVAL 'n unit'
  const operand = String.raw`(\b[\w."]+(?:\(\))?|\([^()]*\))`;
  const ivl = new RegExp(operand + String.raw`\s*([+-])\s*INTERVAL\s+'?\s*(\d+)\s*'?\s*'?(day|week|month|quarter|year|hour|minute|second)s?'?`, "gi");
  sql = outsideStrings(sql, (seg) => seg.replace(ivl, (_m, x: string, op: string, n: string, u: string) => {
    const unit = u.toLowerCase();
    const signed = op === "-" ? `-${n}` : n;
    switch (to) {
      case "snowflake":
      case "tsql":
        notes.add("Interval arithmetic → DATEADD(unit, n, x)");
        return `DATEADD(${unit}, ${signed}, ${x})`;
      case "bigquery":
        notes.add("Interval arithmetic → DATE_ADD / DATE_SUB");
        return `${/timestamp|_at\b|now/i.test(x) ? "TIMESTAMP" : "DATE"}_${op === "-" ? "SUB" : "ADD"}(${x}, INTERVAL ${n} ${TS_UNIT[unit]})`;
      case "databricks":
        if (unit === "day") {
          notes.add("Interval arithmetic → DATE_ADD / DATE_SUB");
          return `${op === "-" ? "DATE_SUB" : "DATE_ADD"}(${x}, ${n})`;
        }
        if (unit === "month" || unit === "year" || unit === "quarter") {
          notes.add("Month intervals → ADD_MONTHS");
          const months = unit === "year" ? Number(n) * 12 : unit === "quarter" ? Number(n) * 3 : Number(n);
          return `ADD_MONTHS(${x}, ${op === "-" ? -months : months})`;
        }
        return `${x} ${op} INTERVAL ${n} ${TS_UNIT[unit]}S`;
      case "postgres":
        notes.add("Interval literal → INTERVAL 'n unit'");
        return `${x} ${op} INTERVAL '${n} ${unit}${n === "1" ? "" : "s"}'`;
    }
    return _m;
  }));

  sql = rewriteCalls(sql, ["DATE_TRUNC", "DATE_DIFF", "TRY_CAST", "COUNT_IF", "IF", "STRING_AGG", "LENGTH", "DATE_PART", "to_days", "to_months", "to_years", "TRY_STRPTIME", "STRPTIME", "STRFTIME", "SUBSTR", "INSTR", "LPAD", "RPAD", "LAST_DAY", "MOD", "CEIL", "CHR", "TRUNC"], (name, a) => {
    switch (name) {
      case "TRY_STRPTIME":
      case "STRPTIME": {
        const f = a[1]?.match(/^'(.*)'$/)?.[1];
        if (!f) return null;
        const safe = name === "TRY_STRPTIME";
        notes.add(`${name} → ${to === "bigquery" ? "PARSE_TIMESTAMP" : to === "tsql" ? "TRY_CONVERT" : "TO_TIMESTAMP"}`);
        if (to === "bigquery") return `${safe ? "SAFE." : ""}PARSE_TIMESTAMP(${a[1]}, ${a[0]})`;
        if (to === "snowflake") return `${safe ? "TRY_" : ""}TO_TIMESTAMP(${a[0]}, '${strptimeTo(f, to)}')`;
        if (to === "tsql") return tsqlParse(a[0], f);
        return `TO_TIMESTAMP(${a[0]}, '${strptimeTo(f, to)}')`;
      }
      case "STRFTIME": {
        const f = a[1]?.match(/^'(.*)'$/)?.[1];
        if (!f) return null;
        if (to === "bigquery") return `FORMAT_TIMESTAMP(${a[1]}, ${a[0]})`;
        if (to === "databricks") return `DATE_FORMAT(${a[0]}, '${strptimeTo(f, to)}')`;
        if (to === "tsql") return `FORMAT(${a[0]}, '${strptimeTo(f, "databricks")}')`;
        return `TO_CHAR(${a[0]}, '${strptimeTo(f, to)}')`;
      }
      case "SUBSTR":
        return to === "tsql" ? `SUBSTRING(${a[0]}, ${a[1]}, ${a[2] ?? `LEN(${a[0]})`})` : null;
      case "INSTR":
        return to === "tsql" || to === "snowflake" ? `CHARINDEX(${a[1]}, ${a[0]})` : to === "postgres" ? `STRPOS(${a[0]}, ${a[1]})` : null;
      case "LPAD":
        return to === "tsql" ? `RIGHT(CONCAT(REPLICATE(${a[2] ?? "' '"}, ${a[1]}), ${a[0]}), ${a[1]})` : null;
      case "RPAD":
        return to === "tsql" ? `LEFT(CONCAT(${a[0]}, REPLICATE(${a[2] ?? "' '"}, ${a[1]})), ${a[1]})` : null;
      case "LAST_DAY":
        return to === "tsql" ? `EOMONTH(${a[0]})` : to === "postgres" ? `CAST(DATE_TRUNC('month', ${a[0]}) + INTERVAL '1 month' - INTERVAL '1 day' AS DATE)` : null;
      case "MOD":
        return to === "tsql" ? `(${a[0]} % ${a[1]})` : null;
      case "CEIL":
        return to === "tsql" ? `CEILING(${a[0]})` : null;
      case "CHR":
        return to === "tsql" ? `CHAR(${a[0]})` : null;
      case "TRUNC":
        return to === "tsql" ? `ROUND(${a[0]}, ${a[1] ?? "0"}, 1)` : null;
      case "DATE_TRUNC": {
        if (a.length !== 2) return null;
        const u = unitOf(a[0]);
        if (to === "bigquery") {
          notes.add("DATE_TRUNC('unit', x) → DATE_TRUNC(x, UNIT)");
          return `DATE_TRUNC(${a[1]}, ${u.toUpperCase()})`;
        }
        if (to === "tsql") {
          notes.add("DATE_TRUNC → DATETRUNC (SQL Server 2022+)");
          return `DATETRUNC(${u}, ${a[1]})`;
        }
        if (to === "databricks") return `DATE_TRUNC('${u.toUpperCase()}', ${a[1]})`;
        return `DATE_TRUNC('${u}', ${a[1]})`;
      }
      case "DATE_DIFF": {
        if (a.length !== 3) return null;
        const u = unitOf(a[0]);
        if (to === "snowflake" || to === "tsql") {
          notes.add("DATE_DIFF → DATEDIFF(unit, a, b)");
          return `DATEDIFF(${u}, ${a[1]}, ${a[2]})`;
        }
        if (to === "bigquery") {
          notes.add("DATE_DIFF('unit', a, b) → DATE_DIFF(b, a, UNIT)");
          return `DATE_DIFF(${a[2]}, ${a[1]}, ${u.toUpperCase()})`;
        }
        if (to === "databricks") {
          notes.add("DATE_DIFF → DATEDIFF");
          return u === "day" ? `DATEDIFF(${a[2]}, ${a[1]})` : `DATEDIFF(${u.toUpperCase()}, ${a[1]}, ${a[2]})`;
        }
        if (to === "postgres") {
          notes.add("DATE_DIFF → date subtraction / AGE()");
          if (u === "day") return `(${a[2]}::date - ${a[1]}::date)`;
          if (u === "month") return `(EXTRACT(YEAR FROM AGE(${a[2]}, ${a[1]})) * 12 + EXTRACT(MONTH FROM AGE(${a[2]}, ${a[1]})))`;
          if (u === "year") return `EXTRACT(YEAR FROM AGE(${a[2]}, ${a[1]}))`;
          return `EXTRACT(EPOCH FROM (${a[2]} - ${a[1]})) / ${u === "hour" ? 3600 : u === "minute" ? 60 : 1}`;
        }
        return null;
      }
      case "TRY_CAST":
        if (to === "bigquery") {
          notes.add("TRY_CAST → SAFE_CAST");
          return `SAFE_CAST(${a.join(", ")})`;
        }
        if (to === "postgres") {
          notes.add("TRY_CAST → CAST (PostgreSQL has no TRY_CAST; bad values will error)");
          return `CAST(${a.join(", ")})`;
        }
        return null;
      case "COUNT_IF":
        if (to === "bigquery") return (notes.add("COUNT_IF → COUNTIF"), `COUNTIF(${a[0]})`);
        if (to === "postgres") return (notes.add("COUNT_IF → COUNT(*) FILTER (WHERE …)"), `COUNT(*) FILTER (WHERE ${a[0]})`);
        if (to === "tsql") return (notes.add("COUNT_IF → SUM(CASE …)"), `SUM(CASE WHEN ${a[0]} THEN 1 ELSE 0 END)`);
        return null;
      case "IF":
        if (a.length !== 3) return null;
        if (to === "snowflake") return (notes.add("IF → IFF"), `IFF(${a.join(", ")})`);
        if (to === "tsql") return (notes.add("IF → IIF"), `IIF(${a.join(", ")})`);
        if (to === "postgres") return (notes.add("IF → CASE"), `CASE WHEN ${a[0]} THEN ${a[1]} ELSE ${a[2]} END`);
        return null;
      case "STRING_AGG":
        if (to === "snowflake") return (notes.add("STRING_AGG → LISTAGG"), `LISTAGG(${a.join(", ")})`);
        if (to === "databricks") return (notes.add("STRING_AGG → array_join(collect_list())"), `ARRAY_JOIN(COLLECT_LIST(${a[0]}), ${a[1] ?? "','"})`);
        return null;
      case "LENGTH":
        if (to === "tsql") return (notes.add("LENGTH → LEN"), `LEN(${a.join(", ")})`);
        return null;
      case "DATE_PART":
        if (to === "tsql") return `DATEPART(${unitOf(a[0])}, ${a[1]})`;
        if (to === "bigquery") return `EXTRACT(${unitOf(a[0]).toUpperCase()} FROM ${a[1]})`;
        return null;
      case "TO_DAYS":
      case "TO_MONTHS":
      case "TO_YEARS": {
        const n = a[0].replace(/^CAST\((.*) AS \w+\)$/i, "$1");
        const unit = name === "TO_DAYS" ? "DAY" : name === "TO_MONTHS" ? "MONTH" : "YEAR";
        return to === "postgres" ? `(${n}) * INTERVAL '1 ${unit.toLowerCase()}'` : `INTERVAL (${n}) ${unit}`;
      }
    }
    return null;
  });

  sql = outsideStrings(sql, (s) => {
    let r = s;
    if (to === "bigquery") {
      r = r.replace(/\bCURRENT_DATE\b(?!\s*\()/gi, () => (notes.add("CURRENT_DATE → CURRENT_DATE()"), "CURRENT_DATE()"));
      r = r.replace(/\bCURRENT_TIMESTAMP\b(?!\s*\()/gi, "CURRENT_TIMESTAMP()");
    }
    if (to === "tsql") {
      r = r.replace(/\bCURRENT_DATE\b(?!\s*\()/gi, () => (notes.add("CURRENT_DATE → CAST(GETDATE() AS DATE)"), "CAST(GETDATE() AS DATE)"));
      r = r.replace(/\bCURRENT_TIMESTAMP\b(?!\s*\()/gi, "SYSDATETIME()");
    }
    if (to === "bigquery" || to === "tsql") {
      r = r.replace(/([\w."]+|\([^()]*\))::([A-Za-z]+(?:\(\d+(?:,\s*\d+)?\))?)/g, (_m, e, t) => (notes.add(":: casts → CAST(… AS …)"), `CAST(${e} AS ${t.toUpperCase()})`));
    }
    if (to === "bigquery" || to === "tsql") {
      r = r.replace(/([\w."]+)\s+ILIKE\s+/gi, (_m, e) => (notes.add("ILIKE → LOWER(…) LIKE LOWER(…)"), `LOWER(${e}) LIKE `));
    }
    if (to === "bigquery" || to === "databricks") r = r.replace(/"([A-Za-z_][\w ]*)"/g, (_m, id) => (notes.add("Double-quoted identifiers → backticks"), "`" + id + "`"));
    if (to === "tsql") r = r.replace(/"([A-Za-z_][\w ]*)"/g, (_m, id) => (notes.add("Double-quoted identifiers → [brackets]"), `[${id}]`));
    return r;
  });
  if ((to === "bigquery" || to === "tsql") && /LOWER\([^)]*\) LIKE '/.test(sql)) {
    sql = sql.replace(/LOWER\(([^)]*)\) LIKE ('(?:[^']|'')*')/g, "LOWER($1) LIKE LOWER($2)");
  }

  if (to === "tsql") {
    const lim = sql.match(/\bLIMIT\s+(\d+)\s*;?\s*$/i);
    if (lim) {
      sql = sql.replace(/\s*\bLIMIT\s+\d+\s*;?\s*$/i, "");
      // put TOP on the last top-level SELECT (the outer query after any CTEs)
      const idx = lastTopLevelSelect(sql);
      if (idx >= 0) {
        sql = sql.slice(0, idx) + sql.slice(idx).replace(/^SELECT(\s+DISTINCT)?/i, (m) => `${m} TOP ${lim[1]}`);
        notes.add("LIMIT n → SELECT TOP n");
      }
    }
    if (/\bQUALIFY\b/i.test(sql)) notes.add("QUALIFY is not supported in T-SQL; wrap the window in a subquery");
  }
  if (to === "postgres" && /\bQUALIFY\b/i.test(sql)) notes.add("QUALIFY is not supported in PostgreSQL; wrap the window in a subquery");
  return { sql, notes: [...notes] };
}

function lastTopLevelSelect(sql: string): number {
  let depth = 0;
  let last = -1;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'") i = stringEnd(sql, i);
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && /^SELECT\b/i.test(sql.slice(i, i + 7)) && (i === 0 || /\W/.test(sql[i - 1]))) last = i;
  }
  return last;
}

export function translate(sql: string, from: Dialect, to: Dialect, tableNames: string[] = []): TranslateResult {
  if (from === to) return { sql, notes: [] };
  const a = toDuck(sql, from, tableNames);
  const b = fromDuck(a.sql, to);
  return { sql: b.sql, notes: [...new Set([...a.notes, ...b.notes])] };
}

/**
 * The DuckDB-Wasm sandbox has no time-zone (ICU) support offline, which breaks
 * CURRENT_DATE / today(). Replace "now" functions with literals for the user's local date.
 */
export function freezeNow(sql: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const d = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const ts = `${d} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  return outsideStrings(sql, (s) =>
    s
      .replace(/\bCURRENT_DATE\b(\s*\(\s*\))?/gi, `DATE '${d}'`)
      .replace(/\btoday\s*\(\s*\)/gi, `DATE '${d}'`)
      .replace(/\b(?:CURRENT_TIMESTAMP|LOCALTIMESTAMP)\b(\s*\(\s*\))?|\b(?:now|get_current_timestamp)\s*\(\s*\)/gi, `TIMESTAMP '${ts}'`),
  );
}
