import { generateDDL, mapType, quoteIdent } from "./ddl";
import type { Column, Dialect, Table } from "./types";

export type ChangeKind = "add_table" | "drop_table" | "add_column" | "drop_column" | "type_change" | "set_not_null" | "drop_not_null" | "pk_change" | "add_fk" | "drop_fk" | "possible_rename" | "comment";
export type Risk = "safe" | "check" | "breaking";

export interface Change {
  kind: ChangeKind;
  table: string;
  column?: string;
  from?: string;
  to?: string;
  risk: Risk;
  note: string;
}

const lc = (s: string) => s.toLowerCase();

function typeRank(c: Column): number {
  const t = c.type.toUpperCase();
  if (c.category === "boolean") return 0;
  if (/TINYINT/.test(t)) return 1;
  if (/SMALLINT/.test(t)) return 2;
  if (/^INT|INTEGER/.test(t)) return 3;
  if (/BIGINT|INT64/.test(t)) return 4;
  if (/DECIMAL|NUMERIC|NUMBER/.test(t)) return 5;
  if (/FLOAT|DOUBLE|REAL/.test(t)) return 6;
  return -1;
}

function len(c: Column): number | null {
  const m = c.type.match(/\((\d+)(?:\s*,\s*(\d+))?\)/);
  return m ? Number(m[1]) : null;
}

/** Is changing a column from `a` to `b` a safe widening? */
function widening(a: Column, b: Column): Risk {
  if (a.category === b.category) {
    if (a.category === "string") {
      const la = len(a);
      const lb = len(b);
      if (lb === null) return "safe";
      if (la === null || lb < la) return "breaking";
      return "safe";
    }
    if (a.category === "number") {
      const ra = typeRank(a);
      const rb = typeRank(b);
      if (ra >= 0 && rb >= 0 && rb < ra) return "breaking";
      const sa = a.type.match(/,\s*(\d+)\)/)?.[1];
      const sb = b.type.match(/,\s*(\d+)\)/)?.[1];
      const pa = len(a);
      const pb = len(b);
      if (pa !== null && pb !== null && (pb < pa || (sa && sb && Number(sb) < Number(sa)))) return "breaking";
      return "safe";
    }
    return "safe";
  }
  if (b.category === "string") return "check";
  if (a.category === "date" && b.category === "timestamp") return "safe";
  return "breaking";
}

const typeKey = (c: Column) => c.type.toUpperCase().replace(/\s+/g, "");

export function diffSchemas(before: Table[], after: Table[]): Change[] {
  const out: Change[] = [];
  const bMap = new Map(before.map((t) => [lc(t.name), t]));
  const aMap = new Map(after.map((t) => [lc(t.name), t]));
  for (const t of after) if (!bMap.has(lc(t.name))) out.push({ kind: "add_table", table: t.name, risk: "safe", note: `New table with ${t.columns.length} columns.` });
  for (const t of before) if (!aMap.has(lc(t.name))) out.push({ kind: "drop_table", table: t.name, risk: "breaking", note: "Table is removed. Anything that reads it will fail." });

  for (const a of after) {
    const b = bMap.get(lc(a.name));
    if (!b) continue;
    const bc = new Map(b.columns.map((c) => [lc(c.name), c]));
    const ac = new Map(a.columns.map((c) => [lc(c.name), c]));
    const added = a.columns.filter((c) => !bc.has(lc(c.name)));
    const dropped = b.columns.filter((c) => !ac.has(lc(c.name)));
    // a drop and an add of the same type in one table is likely a rename
    const renamed = new Set<string>();
    for (const d of dropped) {
      const dt = new Set(d.name.toLowerCase().split(/_+/).filter((w) => w.length > 2 && !["is", "the", "flag", "code", "id"].includes(w)));
      const shares = (x: Column) => x.name.toLowerCase().split(/_+/).some((w) => dt.has(w));
      const twin = added.find((x) => !renamed.has(x.name) && typeKey(x) === typeKey(d) && (x.name.includes(d.name) || d.name.includes(x.name) || shares(x) || (added.length === 1 && dropped.length === 1)));
      if (twin) {
        renamed.add(twin.name);
        renamed.add(`drop:${d.name}`);
        out.push({ kind: "possible_rename", table: a.name, column: twin.name, from: d.name, to: twin.name, risk: "check", note: `${d.name} looks renamed to ${twin.name} (same type). A rename keeps the data; a drop and add loses it.` });
      }
    }
    for (const c of added) {
      if (renamed.has(c.name)) continue;
      const required = c.nullable === false || c.pk;
      out.push({ kind: "add_column", table: a.name, column: c.name, to: c.type, risk: required ? "check" : "safe", note: required ? "New NOT NULL column. Existing rows need a default or a backfill first." : "New nullable column." });
    }
    for (const c of dropped) {
      if (renamed.has(`drop:${c.name}`)) continue;
      out.push({ kind: "drop_column", table: a.name, column: c.name, from: c.type, risk: "breaking", note: "Column is removed. Queries, views and loads that use it will fail." });
    }
    for (const c of a.columns) {
      const old = bc.get(lc(c.name));
      if (!old) continue;
      if (typeKey(old) !== typeKey(c)) {
        const r = widening(old, c);
        out.push({ kind: "type_change", table: a.name, column: c.name, from: old.type, to: c.type, risk: r, note: r === "safe" ? "Widening change; existing values fit." : r === "check" ? "Type family changes. Check how existing values convert." : "Narrowing or incompatible change. Some existing values may not fit." });
      }
      const oldNN = old.nullable === false || !!old.pk;
      const newNN = c.nullable === false || !!c.pk;
      if (!oldNN && newNN && !c.pk) out.push({ kind: "set_not_null", table: a.name, column: c.name, risk: "check", note: "Becomes NOT NULL. Fails if any existing row is null." });
      if (oldNN && !newNN && !old.pk) out.push({ kind: "drop_not_null", table: a.name, column: c.name, risk: "safe", note: "Now allows nulls. Downstream code may need to handle them." });
      if (!!old.pk !== !!c.pk) out.push({ kind: "pk_change", table: a.name, column: c.name, risk: "check", note: c.pk ? "Joins the primary key." : "Leaves the primary key." });
      const ofk = old.fk ? `${lc(old.fk.table)}.${lc(old.fk.column)}` : "";
      const nfk = c.fk && !c.fk.inferred ? `${lc(c.fk.table)}.${lc(c.fk.column)}` : "";
      const ofkDeclared = old.fk && !old.fk.inferred ? ofk : "";
      if (nfk && nfk !== ofkDeclared) out.push({ kind: "add_fk", table: a.name, column: c.name, to: `${c.fk!.table}.${c.fk!.column}`, risk: "check", note: "New foreign key. Fails if existing rows point at missing parents." });
      if (ofkDeclared && !nfk) out.push({ kind: "drop_fk", table: a.name, column: c.name, from: `${old.fk!.table}.${old.fk!.column}`, risk: "safe", note: "Foreign key removed." });
      if ((old.comment ?? "") !== (c.comment ?? "")) out.push({ kind: "comment", table: a.name, column: c.name, risk: "safe", note: "Description changed." });
    }
  }
  const order: Record<Risk, number> = { breaking: 0, check: 1, safe: 2 };
  return out.sort((x, y) => order[x.risk] - order[y.risk]);
}

function fq(t: string, d: Dialect, ds?: string) {
  const schema = ds ?? (d === "bigquery" ? "analytics" : d === "tsql" ? "dbo" : d === "snowflake" ? "ANALYTICS.PUBLIC" : d === "databricks" ? "main.analytics" : "public");
  return `${schema}.${quoteIdent(t, d)}`;
}

/** Turn the change list into a migration script for one dialect. */
export function migrationSQL(changes: Change[], before: Table[], after: Table[], d: Dialect): string {
  const find = (ts: Table[], t: string, c?: string) => {
    const tab = ts.find((x) => lc(x.name) === lc(t));
    return { tab, col: c ? tab?.columns.find((x) => lc(x.name) === lc(c)) : undefined };
  };
  const q = (s: string) => quoteIdent(s, d);
  const L: string[] = [`-- Migration generated by dataloom for ${d}`, `-- Review before running. Breaking changes are marked.`, ""];
  if (d === "postgres" || d === "tsql") L.push(d === "tsql" ? "BEGIN TRANSACTION;" : "BEGIN;", "");
  for (const ch of changes) {
    const T = fq(ch.table, d);
    const tag = ch.risk === "breaking" ? "-- BREAKING: " : ch.risk === "check" ? "-- CHECK: " : "-- ";
    switch (ch.kind) {
      case "add_table": {
        const { tab } = find(after, ch.table);
        if (tab) L.push(tag + ch.note, generateDDL([tab], d), "");
        break;
      }
      case "drop_table":
        L.push(tag + ch.note, `-- DROP TABLE ${T};`, "");
        break;
      case "possible_rename":
        L.push(tag + ch.note, d === "tsql" ? `EXEC sp_rename '${T.replace(/[[\]]/g, "")}.${ch.from}', '${ch.to}', 'COLUMN';` : `ALTER TABLE ${T} RENAME COLUMN ${q(ch.from!)} TO ${q(ch.to!)};`, "");
        if (d === "databricks") L.push("-- Delta needs column mapping for renames: ALTER TABLE ... SET TBLPROPERTIES ('delta.columnMapping.mode' = 'name')", "");
        break;
      case "add_column": {
        const { col } = find(after, ch.table, ch.column);
        if (!col) break;
        const nn = col.nullable === false || col.pk;
        const type = mapType(col, d);
        L.push(tag + ch.note);
        if (d === "tsql" && nn) L.push("-- Added as NULL first: backfill, then set NOT NULL.");
        if (d === "tsql") L.push(`ALTER TABLE ${T} ADD ${q(col.name)} ${type} NULL;`);
        else L.push(`ALTER TABLE ${T} ADD COLUMN ${q(col.name)} ${type};`);
        if (nn) {
          L.push(`-- UPDATE ${T} SET ${q(col.name)} = <default> WHERE ${q(col.name)} IS NULL;`);
          if (d === "tsql") L.push(`-- ALTER TABLE ${T} ALTER COLUMN ${q(col.name)} ${type} NOT NULL;`);
          else if (d !== "bigquery") L.push(`-- ALTER TABLE ${T} ALTER COLUMN ${q(col.name)} SET NOT NULL;`);
        }
        L.push("");
        break;
      }
      case "drop_column":
        L.push(tag + ch.note, `ALTER TABLE ${T} DROP COLUMN ${q(ch.column!)};`, "");
        break;
      case "type_change": {
        const { col } = find(after, ch.table, ch.column);
        if (!col) break;
        const type = mapType(col, d);
        L.push(tag + `${ch.column}: ${ch.from} → ${ch.to}. ${ch.note}`);
        if (d === "postgres") L.push(`ALTER TABLE ${T} ALTER COLUMN ${q(col.name)} TYPE ${type} USING ${q(col.name)}::${type};`);
        else if (d === "tsql") L.push(`ALTER TABLE ${T} ALTER COLUMN ${q(col.name)} ${type}${col.nullable === false || col.pk ? " NOT NULL" : " NULL"};`);
        else if (d === "databricks") L.push(`ALTER TABLE ${T} ALTER COLUMN ${q(col.name)} TYPE ${type};`, "-- Delta allows only some type changes in place (type widening). Otherwise rewrite the table.");
        else L.push(`ALTER TABLE ${T} ALTER COLUMN ${q(col.name)} SET DATA TYPE ${type};`);
        if (d === "bigquery") L.push("-- BigQuery only allows widening changes such as INT64 → NUMERIC.");
        L.push("");
        break;
      }
      case "set_not_null": {
        const { col } = find(after, ch.table, ch.column);
        L.push(tag + ch.note, `-- SELECT COUNT(*) FROM ${T} WHERE ${q(ch.column!)} IS NULL;  -- must be 0`);
        if (d === "bigquery") L.push("-- BigQuery cannot add NOT NULL to an existing column. Recreate the table or keep it nullable.");
        else if (d === "tsql" && col) L.push(`ALTER TABLE ${T} ALTER COLUMN ${q(col.name)} ${mapType(col, d)} NOT NULL;`);
        else L.push(`ALTER TABLE ${T} ALTER COLUMN ${q(ch.column!)} SET NOT NULL;`);
        L.push("");
        break;
      }
      case "drop_not_null": {
        const { col } = find(after, ch.table, ch.column);
        L.push(tag + ch.note, d === "tsql" && col ? `ALTER TABLE ${T} ALTER COLUMN ${q(col.name)} ${mapType(col, d)} NULL;` : `ALTER TABLE ${T} ALTER COLUMN ${q(ch.column!)} DROP NOT NULL;`, "");
        break;
      }
      case "pk_change": {
        const { tab } = find(after, ch.table);
        if (L.some((l) => l.includes(`PRIMARY KEY`) && l.includes(T))) break;
        const pks = tab?.columns.filter((c) => c.pk).map((c) => q(c.name)) ?? [];
        L.push(tag + "Primary key changes.");
        if (d === "postgres") L.push(`ALTER TABLE ${T} DROP CONSTRAINT IF EXISTS pk_${ch.table};`);
        else if (d === "tsql" || d === "databricks") L.push(`ALTER TABLE ${T} DROP CONSTRAINT pk_${ch.table};`);
        else if (d === "snowflake" || d === "bigquery") L.push(`ALTER TABLE ${T} DROP PRIMARY KEY;`);
        if (pks.length) L.push(`ALTER TABLE ${T} ADD ${d === "bigquery" ? "" : `CONSTRAINT pk_${ch.table} `}PRIMARY KEY (${pks.join(", ")})${d === "bigquery" ? " NOT ENFORCED" : ""};`);
        L.push("");
        break;
      }
      case "add_fk": {
        const [pt, pc] = ch.to!.split(".");
        L.push(tag + ch.note, `ALTER TABLE ${T} ADD ${d === "bigquery" ? "" : `CONSTRAINT fk_${ch.table}_${ch.column} `}FOREIGN KEY (${q(ch.column!)}) REFERENCES ${fq(pt, d)}(${q(pc)})${d === "bigquery" ? " NOT ENFORCED" : ""};`, "");
        break;
      }
      case "drop_fk":
        L.push(tag + ch.note, d === "bigquery" ? `-- ALTER TABLE ${T} DROP CONSTRAINT <fk name>;` : `ALTER TABLE ${T} DROP CONSTRAINT fk_${ch.table}_${ch.column};`, "");
        break;
      case "comment": {
        const { col } = find(after, ch.table, ch.column);
        const text = (col?.comment ?? "").replace(/'/g, "''");
        if (d === "snowflake" || d === "postgres") L.push(`COMMENT ON COLUMN ${T}.${q(ch.column!)} IS '${text}';`, "");
        else if (d === "databricks") L.push(`ALTER TABLE ${T} ALTER COLUMN ${q(ch.column!)} COMMENT '${text}';`, "");
        else if (d === "bigquery") L.push(`ALTER TABLE ${T} ALTER COLUMN ${q(ch.column!)} SET OPTIONS (description = '${text}');`, "");
        else L.push(`-- Description for ${ch.column}: use sp_updateextendedproperty 'MS_Description'.`, "");
        break;
      }
    }
  }
  if (d === "postgres" || d === "tsql") L.push(d === "tsql" ? "COMMIT TRANSACTION;" : "COMMIT;");
  if (!changes.length) L.push("-- No differences.");
  return L.join("\n").replace(/\n{3,}/g, "\n\n");
}
