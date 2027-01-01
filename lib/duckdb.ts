"use client";
import type { AsyncDuckDB, AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import { duckCreateTable, toDuckType } from "./ddl";
import { freezeNow } from "./dialect";
import type { QueryResult, Table } from "./types";

let dbPromise: Promise<{ db: AsyncDuckDB; conn: AsyncDuckDBConnection }> | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function pickBundle() {
  const duckdb = await import("@duckdb/duckdb-wasm");
  const base = new URL(`${process.env.NEXT_PUBLIC_BASE_PATH || ""}/duckdb/`, window.location.origin).href;
  return duckdb.selectBundle({
    mvp: { mainModule: base + "duckdb-mvp.wasm", mainWorker: base + "duckdb-browser-mvp.worker.js" },
    eh: { mainModule: base + "duckdb-eh.wasm", mainWorker: base + "duckdb-browser-eh.worker.js" },
  });
}

/** The engine files this browser uses, relative to the app, for the offline copy. */
export async function engineFiles() {
  const b = await pickBundle();
  return [b.mainModule, b.mainWorker!].map((u) => u.slice(u.lastIndexOf("duckdb/")));
}

export function getDuck() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const duckdb = await import("@duckdb/duckdb-wasm");
      const bundle = await pickBundle();
      const worker = new Worker(bundle.mainWorker!);
      const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
      // without a connection or a saved copy the engine would wait for ever
      const stuck = new Promise<never>((_, no) => setTimeout(() => !navigator.onLine && no(new Error("You're offline and the query engine isn't saved on this device yet. Open dataloom once with a connection.")), 12000));
      stuck.catch(() => {});
      await Promise.race([db.instantiate(bundle.mainModule, bundle.pthreadWorker), stuck]);
      await db.open({ query: { castBigIntToDouble: true, castDecimalToDouble: true, castTimestampToDate: true } });
      const conn = await db.connect();
      return { db, conn };
    })();
    dbPromise.catch(() => (dbPromise = null));
  }
  return dbPromise;
}

/** Serialize calls so table reloads and user queries never interleave. */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn);
  queue = p.catch(() => undefined);
  return p;
}

function normalize(v: unknown, typeId?: number): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return Number(v);
  if (v instanceof Date) {
    const iso = v.toISOString();
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
  }
  if (typeof v === "number" && (typeId === 8 || typeId === 10)) {
    const iso = new Date(v).toISOString();
    return typeId === 8 ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
  }
  if (typeof v === "object") {
    try {
      const anyV = v as { toJSON?: () => unknown; toArray?: () => unknown[] };
      if (typeof anyV.toJSON === "function") return JSON.parse(JSON.stringify(anyV.toJSON(), (_k, x) => (typeof x === "bigint" ? Number(x) : x)));
      return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? Number(x) : x)));
    } catch {
      return String(v);
    }
  }
  return v;
}

if (typeof window !== "undefined") (window as unknown as { __dataloom: unknown }).__dataloom = { runQuery: (sql: string) => runQuery(sql) };

export async function runQuery(sql: string, limit = 2000): Promise<QueryResult> {
  const { conn } = await getDuck();
  return serial(async () => {
    const t0 = performance.now();
    const res = await conn.query(freezeNow(sql));
    const ms = performance.now() - t0;
    const fields = res.schema.fields;
    const columns = fields.map((f) => f.name);
    const rows: Record<string, unknown>[] = [];
    const n = Math.min(res.numRows, limit);
    for (let i = 0; i < n; i++) {
      const r = res.get(i);
      const o: Record<string, unknown> = {};
      fields.forEach((f) => (o[f.name] = normalize(r?.[f.name as keyof typeof r], (f.type as { typeId?: number }).typeId)));
      rows.push(o);
    }
    return { columns, rows, ms, total: res.numRows } as QueryResult & { total: number };
  });
}

/** Run several statements, returning nothing. */
export async function exec(sql: string) {
  const { conn } = await getDuck();
  return serial(() => conn.query(sql));
}

const NULL_MARK = "\\N";

/** Rows → CSV text. Uses only DuckDB's core CSV reader, so no extension download is needed. */
export function rowsToCSV(columns: string[], rows: Record<string, unknown>[]): string {
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return NULL_MARK;
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) || s === NULL_MARK ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = columns.map((c) => `"${c.replace(/"/g, '""')}"`).join(",");
  return [head, ...rows.map((r) => columns.map((c) => cell(r[c])).join(","))].join("\n");
}

export async function loadRows(t: Table, rows: Record<string, unknown>[]) {
  const { db, conn } = await getDuck();
  const file = `__${t.name}.csv`;
  await db.registerFileText(file, rowsToCSV(t.columns.map((c) => c.name), rows));
  const cols = t.columns.map((c) => `'${c.name.replace(/'/g, "''")}': '${toDuckType(c.type)}'`).join(", ");
  await serial(async () => {
    await conn.query(duckCreateTable(t));
    if (rows.length) await conn.query(`INSERT INTO "${t.name}" SELECT * FROM read_csv('${file}', header=true, nullstr='${NULL_MARK}', quote='"', escape='"', columns={${cols}})`);
  });
  await db.dropFile(file);
}

/** Parse JSON (array, NDJSON or an object holding an array) into flat rows. */
export function jsonToRows(text: string): { columns: string[]; rows: Record<string, unknown>[] } {
  let data: unknown;
  const trimmed = text.trim();
  try {
    data = JSON.parse(trimmed);
  } catch {
    data = trimmed.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
  }
  if (!Array.isArray(data) && data && typeof data === "object") {
    const arr = Object.values(data as Record<string, unknown>).find(Array.isArray);
    data = arr ?? [data];
  }
  const rows = (data as unknown[]).map((r) => (r && typeof r === "object" && !Array.isArray(r) ? (r as Record<string, unknown>) : { value: r }));
  const columns: string[] = [];
  for (const r of rows.slice(0, 5000)) for (const k of Object.keys(r)) if (!columns.includes(k)) columns.push(k);
  return { columns, rows };
}

export async function loadFileTable(name: string, content: string | ArrayBuffer, format: "csv" | "json" | "parquet", types?: Record<string, string>) {
  const { db, conn } = await getDuck();
  const file = `__file_${name}.csv`;
  let csv = typeof content === "string" ? content : "";
  let extra = "";
  if (format === "json" || format === "parquet") {
    const { columns, rows } =
      format === "json" ? jsonToRows(typeof content === "string" ? content : new TextDecoder().decode(content)) : await (await import("./files")).parquetToRows(content as ArrayBuffer);
    csv = rowsToCSV(columns, rows);
    extra = `, nullstr='${NULL_MARK}'`;
  }
  const q = (x: string) => `'${x.replace(/'/g, "''")}'`;
  const typed = types && Object.keys(types).length ? `, types={${Object.entries(types).map(([c, t]) => `${q(c)}: ${q(t)}`).join(", ")}}` : "";
  await db.registerFileText(file, csv);
  await serial(async () => {
    await conn.query(`CREATE OR REPLACE TABLE "${name}" AS SELECT * FROM read_csv('${file}', header=true, sample_size=-1${extra}${typed})`);
    await conn.query(`CREATE OR REPLACE VIEW "${name}__raw" AS SELECT * FROM read_csv('${file}', header=true, all_varchar=true${extra})`);
  });
}

export async function dropTable(name: string) {
  await exec(`DROP TABLE IF EXISTS "${name}"; DROP VIEW IF EXISTS "${name}__raw";`);
}

export async function listDuckTables(): Promise<string[]> {
  const r = await runQuery("SELECT table_name FROM information_schema.tables WHERE table_schema = 'main'");
  return r.rows.map((x) => String(x.table_name));
}
