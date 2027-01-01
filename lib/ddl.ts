import type { Column, Dialect, Table, TypeCategory } from "./types";

/** Strip -- and /* *\/ comments, keeping string literals intact. */
function stripComments(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (c === "'") {
      const j = findStringEnd(sql, i);
      out += sql.slice(i, j + 1);
      i = j + 1;
    } else if (c === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
    } else if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function findStringEnd(s: string, start: number): number {
  let i = start + 1;
  while (i < s.length) {
    if (s[i] === "'" && s[i + 1] === "'") i += 2;
    else if (s[i] === "'") return i;
    else i++;
  }
  return s.length - 1;
}

/** Split on a separator only at parenthesis depth 0 and outside quotes. */
export function splitTopLevel(s: string, sep = ","): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") {
      const j = findStringEnd(s, i);
      cur += s.slice(i, j + 1);
      i = j;
      continue;
    }
    if (c === "(" || c === "[" || c === "<") depth++;
    if (c === ")" || c === "]" || c === ">") depth--;
    if (c === sep && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

export function unquote(id: string): string {
  return id.trim().replace(/^[`"\[]|[`"\]]$/g, "");
}

/** "db.schema.table" → { schema, name } */
function splitQualified(id: string): { schema?: string; name: string } {
  const parts = id.split(/\.(?=(?:[^"`]*["`][^"`]*["`])*[^"`]*$)/).map(unquote);
  const name = parts[parts.length - 1];
  const schema = parts.length > 1 ? parts[parts.length - 2] : undefined;
  return { schema, name: name.toLowerCase() === name ? name : name };
}

export function categorize(type: string): TypeCategory {
  const t = type.toUpperCase();
  if (/^(BOOL|BOOLEAN|BIT)\b/.test(t)) return "boolean";
  if (/^(DATE)\b/.test(t) && !/DATETIME/.test(t)) return "date";
  if (/(TIMESTAMP|DATETIME|SMALLDATETIME|DATETIMEOFFSET|TIME)/.test(t)) return "timestamp";
  if (/^(INT|INTEGER|BIGINT|SMALLINT|TINYINT|INT64|INT32|NUMBER|NUMERIC|DECIMAL|DEC|FLOAT|FLOAT64|DOUBLE|REAL|MONEY|SMALLMONEY|BIGNUMERIC|HUGEINT|SERIAL|BIGSERIAL|UBIGINT|UINTEGER)/.test(t)) return "number";
  if (/^(JSON|JSONB|VARIANT|OBJECT|ARRAY|SUPER|STRUCT|MAP)/.test(t)) return "json";
  return "string";
}

/** Map any warehouse type to a DuckDB type for the in-browser sandbox. */
export function toDuckType(type: string): string {
  const t = type.toUpperCase().trim();
  const cat = categorize(t);
  if (cat === "boolean") return "BOOLEAN";
  if (cat === "date") return "DATE";
  if (cat === "timestamp") return /^TIME\b/.test(t) ? "TIME" : "TIMESTAMP";
  if (cat === "json") return "VARCHAR";
  if (cat === "number") {
    const m = t.match(/^(?:NUMBER|NUMERIC|DECIMAL|DEC)\s*\(\s*(\d+)\s*(?:,\s*(\d+))?\s*\)/);
    if (m) {
      const p = Math.min(38, parseInt(m[1], 10));
      const s = m[2] ? parseInt(m[2], 10) : 0;
      return s === 0 ? "BIGINT" : `DECIMAL(${p},${Math.min(s, p)})`;
    }
    if (/^(FLOAT|DOUBLE|REAL|FLOAT64|MONEY|SMALLMONEY|NUMERIC|DECIMAL|NUMBER|BIGNUMERIC)/.test(t)) return "DOUBLE";
    return "BIGINT";
  }
  return "VARCHAR";
}

const CONSTRAINT_START = /^(CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|INDEX|KEY|CLUSTERED|PERIOD\s+FOR)\b/i;

function parseColumnList(s: string): string[] {
  const m = s.match(/\(([^)]*)\)/);
  return m ? m[1].split(",").map((x) => unquote(x.trim())).filter(Boolean) : [];
}

export interface ParseResult {
  tables: Table[];
  errors: string[];
}

export function parseDDL(input: string): ParseResult {
  const sql = stripComments(input);
  const errors: string[] = [];
  const tables: Table[] = [];
  const re = /CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:GLOBAL|LOCAL)\s+)?(?:TEMP(?:ORARY)?\s+|TRANSIENT\s+|EXTERNAL\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"\[\]\w.$-]+)\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) {
    const { schema, name } = splitQualified(m[1]);
    // find matching close paren
    let depth = 1;
    let i = re.lastIndex;
    for (; i < sql.length && depth > 0; i++) {
      if (sql[i] === "'") i = findStringEnd(sql, i);
      else if (sql[i] === "(") depth++;
      else if (sql[i] === ")") depth--;
    }
    if (depth !== 0) {
      errors.push(`Table ${name}: missing closing parenthesis`);
      continue;
    }
    const body = sql.slice(re.lastIndex, i - 1);
    re.lastIndex = i;
    const columns: Column[] = [];
    const tablePks: string[] = [];
    const tableFks: { cols: string[]; table: string; refCols: string[] }[] = [];
    for (const item of splitTopLevel(body)) {
      if (CONSTRAINT_START.test(item)) {
        const rest = item.replace(/^CONSTRAINT\s+[`"\[\]\w]+\s+/i, "");
        if (/^PRIMARY\s+KEY/i.test(rest)) tablePks.push(...parseColumnList(rest));
        else if (/^FOREIGN\s+KEY/i.test(rest)) {
          const fm = rest.match(/FOREIGN\s+KEY\s*\(([^)]*)\)\s*REFERENCES\s+([`"\[\]\w.$-]+)\s*(\(([^)]*)\))?/i);
          if (fm) {
            tableFks.push({
              cols: fm[1].split(",").map((x) => unquote(x)),
              table: splitQualified(fm[2]).name,
              refCols: fm[4] ? fm[4].split(",").map((x) => unquote(x)) : [],
            });
          }
        }
        continue;
      }
      const cm = item.match(/^([`"\[][^`"\]]+[`"\]]|[\w$]+)\s+([\s\S]*)$/);
      if (!cm) {
        if (item.trim()) errors.push(`Table ${name}: could not read "${item.slice(0, 40)}"`);
        continue;
      }
      const colName = unquote(cm[1]);
      const rest = cm[2];
      // type = everything until a known column keyword
      const typeMatch = rest.match(/^([\w]+(?:\s+(?:VARYING|PRECISION|WITH(?:OUT)?\s+TIME\s+ZONE))?(?:\s*\([^)]*\))?(?:\s*<[^>]*>)?(?:\[\])?)/i);
      const type = typeMatch ? typeMatch[1].replace(/\s+/g, " ").trim() : "VARCHAR";
      const after = rest.slice(typeMatch ? typeMatch[0].length : 0);
      const col: Column = {
        name: colName,
        type,
        category: categorize(type),
        nullable: !/NOT\s+NULL/i.test(after),
      };
      if (/PRIMARY\s+KEY/i.test(after) || /^(SERIAL|BIGSERIAL)$/i.test(type) || /\bIDENTITY\b|AUTOINCREMENT/i.test(after) && /PRIMARY/i.test(after)) col.pk = true;
      const ref = after.match(/REFERENCES\s+([`"\[\]\w.$-]+)\s*(?:\(\s*([`"\[\]\w$]+)\s*\))?/i);
      if (ref) col.fk = { table: splitQualified(ref[1]).name, column: ref[2] ? unquote(ref[2]) : "" };
      const com = after.match(/COMMENT\s+'((?:[^']|'')*)'/i) || after.match(/OPTIONS\s*\(\s*description\s*=\s*"([^"]*)"/i);
      if (com) col.comment = com[1].replace(/''/g, "'");
      columns.push(col);
    }
    for (const pk of tablePks) {
      const c = columns.find((c) => c.name.toLowerCase() === pk.toLowerCase());
      if (c) c.pk = true;
    }
    for (const fk of tableFks) {
      fk.cols.forEach((cn, idx) => {
        const c = columns.find((c) => c.name.toLowerCase() === cn.toLowerCase());
        if (c) c.fk = { table: fk.table, column: fk.refCols[idx] || "" };
      });
    }
    if (!columns.length) errors.push(`Table ${name}: no columns found`);
    tables.push({ name, schema, columns, sampleRows: [], source: "ddl" });
  }
  // ALTER TABLE ... ADD [CONSTRAINT x] FOREIGN KEY (a) REFERENCES t(b)
  const alterRe = /ALTER\s+TABLE\s+([`"\[\]\w.$-]+)\s+ADD\s+(?:CONSTRAINT\s+[`"\[\]\w]+\s+)?(PRIMARY\s+KEY\s*\([^)]*\)|FOREIGN\s+KEY\s*\(([^)]*)\)\s*REFERENCES\s+([`"\[\]\w.$-]+)\s*(?:\(([^)]*)\))?)/gi;
  while ((m = alterRe.exec(sql))) {
    const t = tables.find((t) => t.name.toLowerCase() === splitQualified(m![1]).name.toLowerCase());
    if (!t) continue;
    if (/^PRIMARY/i.test(m[2])) {
      for (const pk of parseColumnList(m[2])) {
        const c = t.columns.find((c) => c.name.toLowerCase() === pk.toLowerCase());
        if (c) c.pk = true;
      }
    } else if (m[3]) {
      const cols = m[3].split(",").map(unquote);
      const refCols = m[5] ? m[5].split(",").map(unquote) : [];
      cols.forEach((cn, idx) => {
        const c = t.columns.find((c) => c.name.toLowerCase() === cn.toLowerCase());
        if (c) c.fk = { table: splitQualified(m![4]).name, column: refCols[idx] || "" };
      });
    }
  }
  if (!tables.length && sql.trim()) errors.push("No CREATE TABLE statements found.");
  resolveKeys(tables);
  return { tables, errors };
}

/** Fill in missing FK target columns, drop dangling refs, and infer FKs from naming (x_id → x). */
export function resolveKeys(tables: Table[]) {
  const byName = new Map(tables.map((t) => [t.name.toLowerCase(), t]));
  const pkOf = (t: Table) => t.columns.find((c) => c.pk)?.name;
  for (const t of tables) {
    for (const c of t.columns) {
      if (c.fk) {
        const target = byName.get(c.fk.table.toLowerCase());
        if (!target) continue; // keep: references a table not loaded
        c.fk.table = target.name;
        if (!c.fk.column) c.fk.column = pkOf(target) || c.name;
      }
    }
  }
  // inference
  for (const t of tables) {
    for (const c of t.columns) {
      if (c.fk || c.pk || !/_id$|_key$/i.test(c.name)) continue;
      const stem = c.name.replace(/_(id|key)$/i, "").toLowerCase();
      const candidates = [stem, stem + "s", stem + "es", "dim_" + stem, "dim_" + stem + "s", stem.replace(/y$/, "ies")];
      for (const cand of candidates) {
        const target = byName.get(cand);
        if (target && target !== t) {
          const pk = target.columns.find((x) => x.pk) || target.columns.find((x) => x.name.toLowerCase() === c.name.toLowerCase());
          // a number never refers to a text key, whatever the names suggest
          if (pk && (pk.category === "number") === (c.category === "number")) {
            c.fk = { table: target.name, column: pk.name, inferred: true };
            break;
          }
        }
      }
    }
  }
}

// ---------- DDL generation -----------------------------------------------------

export function mapType(c: Column, d: Dialect): string {
  const t = c.type.toUpperCase();
  const decimal = t.match(/\((\d+)\s*,\s*(\d+)\)/);
  switch (c.category) {
    case "boolean":
      return d === "tsql" ? "BIT" : "BOOLEAN";
    case "date":
      return "DATE";
    case "timestamp":
      return { snowflake: "TIMESTAMP_NTZ", bigquery: "TIMESTAMP", postgres: "TIMESTAMP", databricks: "TIMESTAMP", tsql: "DATETIME2" }[d];
    case "json":
      return { snowflake: "VARIANT", bigquery: "JSON", postgres: "JSONB", databricks: "STRING", tsql: "NVARCHAR(MAX)" }[d];
    case "number": {
      const isInt = /^(INT|INTEGER|BIGINT|SMALLINT|TINYINT|INT64|SERIAL|BIGSERIAL|HUGEINT)/.test(t) || /^(NUMBER|NUMERIC|DECIMAL)\s*\(\s*\d+\s*(,\s*0\s*)?\)$/.test(t) || (/^NUMBER$/.test(t) && c.pk);
      if (isInt) return { snowflake: "NUMBER(38,0)", bigquery: "INT64", postgres: "BIGINT", databricks: "BIGINT", tsql: "BIGINT" }[d];
      const p = decimal ? decimal[1] : "18";
      const s = decimal ? decimal[2] : "2";
      if (/FLOAT|DOUBLE|REAL/.test(t)) return { snowflake: "FLOAT", bigquery: "FLOAT64", postgres: "DOUBLE PRECISION", databricks: "DOUBLE", tsql: "FLOAT" }[d];
      return { snowflake: `NUMBER(${p},${s})`, bigquery: `NUMERIC(${p},${s})`, postgres: `NUMERIC(${p},${s})`, databricks: `DECIMAL(${p},${s})`, tsql: `DECIMAL(${p},${s})` }[d];
    }
    default: {
      const len = t.match(/\((\d+)\)/)?.[1];
      return { snowflake: "VARCHAR", bigquery: "STRING", postgres: len ? `VARCHAR(${len})` : "TEXT", databricks: "STRING", tsql: `NVARCHAR(${len || 255})` }[d];
    }
  }
}

export function quoteIdent(name: string, d: Dialect): string {
  if (/^[a-z_][a-z0-9_]*$/i.test(name) && !RESERVED.has(name.toUpperCase())) return name;
  if (d === "bigquery" || d === "databricks") return "`" + name + "`";
  if (d === "tsql") return "[" + name + "]";
  return '"' + name + '"';
}
const RESERVED = new Set(["ORDER", "GROUP", "USER", "SELECT", "FROM", "WHERE", "TABLE", "DATE", "TIMESTAMP", "LIMIT", "KEY", "VALUE", "TO", "BY"]);

export function generateDDL(tables: Table[], d: Dialect, opts: { warehouseHints?: boolean; dataset?: string } = {}): string {
  const out: string[] = [];
  const ds = opts.dataset ?? (d === "bigquery" ? "analytics" : d === "tsql" ? "dbo" : d === "snowflake" ? "ANALYTICS.PUBLIC" : d === "databricks" ? "main.analytics" : "public");
  for (const t of tables) {
    const fq = `${ds}.${quoteIdent(t.name, d)}`;
    const lines = t.columns.map((c) => {
      let l = `  ${quoteIdent(c.name, d)} ${mapType(c, d)}`;
      if (!c.nullable || c.pk) l += " NOT NULL";
      if (c.comment) {
        if (d === "bigquery") l += ` OPTIONS(description="${c.comment.replace(/"/g, "'")}")`;
        else if (d === "snowflake" || d === "databricks") l += ` COMMENT '${c.comment.replace(/'/g, "''")}'`;
      }
      return l;
    });
    const pks = t.columns.filter((c) => c.pk).map((c) => quoteIdent(c.name, d));
    if (pks.length) {
      if (d === "bigquery") lines.push(`  PRIMARY KEY (${pks.join(", ")}) NOT ENFORCED`);
      else if (d === "databricks") lines.push(`  CONSTRAINT pk_${t.name} PRIMARY KEY (${pks.join(", ")})`);
      else lines.push(`  CONSTRAINT pk_${t.name} PRIMARY KEY (${pks.join(", ")})`);
    }
    for (const c of t.columns.filter((c) => c.fk && tables.some((x) => x.name === c.fk!.table))) {
      const ref = `${ds}.${quoteIdent(c.fk!.table, d)}(${quoteIdent(c.fk!.column, d)})`;
      if (d === "bigquery") lines.push(`  FOREIGN KEY (${quoteIdent(c.name, d)}) REFERENCES ${ref} NOT ENFORCED`);
      else lines.push(`  CONSTRAINT fk_${t.name}_${c.name} FOREIGN KEY (${quoteIdent(c.name, d)}) REFERENCES ${ref}`);
    }
    const head = d === "snowflake" ? "CREATE OR REPLACE TABLE" : d === "tsql" ? "CREATE TABLE" : d === "postgres" ? "CREATE TABLE IF NOT EXISTS" : "CREATE TABLE IF NOT EXISTS";
    let stmt = `${head} ${fq} (\n${lines.join(",\n")}\n)`;
    if (opts.warehouseHints) {
      const dateCol = t.columns.find((c) => c.category === "date" || c.category === "timestamp");
      const fks = t.columns.filter((c) => c.fk).map((c) => quoteIdent(c.name, d)).slice(0, 4);
      const isFact = fks.length >= 1 && !!dateCol;
      if (d === "bigquery" && dateCol && isFact) {
        stmt += `\nPARTITION BY ${dateCol.category === "date" ? quoteIdent(dateCol.name, d) : `DATE(${quoteIdent(dateCol.name, d)})`}`;
        if (fks.length) stmt += `\nCLUSTER BY ${fks.join(", ")}`;
      } else if (d === "snowflake" && dateCol && isFact) {
        stmt += `\nCLUSTER BY (${dateCol.category === "date" ? quoteIdent(dateCol.name, d) : `TO_DATE(${quoteIdent(dateCol.name, d)})`})`;
      } else if (d === "databricks") {
        stmt += `\nUSING DELTA`;
        if (isFact) stmt += `\nCLUSTER BY (${[dateCol ? quoteIdent(dateCol.name, d) : null, ...fks.slice(0, 1)].filter(Boolean).join(", ")})`;
      }
      if (t.description) {
        if (d === "bigquery") stmt += `\nOPTIONS(description="${t.description.replace(/"/g, "'")}")`;
        else if (d === "snowflake" || d === "databricks") stmt += `\nCOMMENT = '${t.description.replace(/'/g, "''")}'`.replace("COMMENT =", d === "databricks" ? "COMMENT" : "COMMENT =");
      }
    }
    out.push(stmt + ";");
  }
  return out.join("\n\n");
}

/** DuckDB DDL for the sandbox (no constraints, so dirty data can still be loaded). */
export function duckCreateTable(t: Table): string {
  const cols = t.columns.map((c) => `"${c.name}" ${toDuckType(c.type)}`).join(", ");
  return `CREATE OR REPLACE TABLE "${t.name}" (${cols})`;
}

/** DDL that keeps types, keys and descriptions exactly as the workspace holds them, so it can be parsed back without loss. */
export function tablesToDDLText(tables: Table[]): string {
  const q = (n: string) => quoteIdent(n, "postgres");
  return tables
    .map((t) => {
      const pks = t.columns.filter((c) => c.pk);
      const lines = t.columns.map((c) => {
        let l = `  ${q(c.name)} ${c.type}`;
        if (c.pk && pks.length === 1) l += " PRIMARY KEY";
        else if (c.nullable === false) l += " NOT NULL";
        if (c.fk && !c.fk.inferred) l += ` REFERENCES ${q(c.fk.table)}(${q(c.fk.column)})`;
        if (c.comment) l += ` COMMENT '${c.comment.replace(/'/g, "''")}'`;
        return l;
      });
      if (pks.length > 1) lines.push(`  PRIMARY KEY (${pks.map((c) => q(c.name)).join(", ")})`);
      return `CREATE TABLE ${q(t.name)} (\n${lines.join(",\n")}\n);`;
    })
    .join("\n\n");
}
