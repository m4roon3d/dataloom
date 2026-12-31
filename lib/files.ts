"use client";
import { set as idbSet } from "idb-keyval";
import { categorize, resolveKeys } from "./ddl";
import { loadFileTable, runQuery } from "./duckdb";
import { useWorkspace } from "./store";
import type { Table } from "./types";

export type FileFormat = "csv" | "json" | "parquet";
export type FileContent = string | ArrayBuffer;

export const ACCEPT = ".csv,.tsv,.txt,.json,.jsonl,.ndjson,.parquet,.pq";
export const MAX_BYTES = 30 * 1024 * 1024;

export function sanitizeName(name: string) {
  const s = name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[a-z_]/.test(s) ? s || "uploaded" : `t_${s}`;
}

export function formatOf(fileName: string): FileFormat {
  if (/\.(parquet|pq)$/i.test(fileName)) return "parquet";
  if (/\.json(l|lines)?$|\.ndjson$/i.test(fileName)) return "json";
  return "csv";
}

/** Read a picked or dropped file: text for CSV/JSON, bytes for Parquet. */
export async function readUpload(f: File): Promise<{ name: string; format: FileFormat; content: FileContent; bytes: number }> {
  if (f.size > MAX_BYTES) throw new Error(`That file is ${(f.size / 1e6).toFixed(1)} MB. dataloom works in your browser and takes files up to 30 MB.`);
  const format = formatOf(f.name);
  const content = format === "parquet" ? await f.arrayBuffer() : await f.text();
  return { name: sanitizeName(f.name), format, content, bytes: f.size };
}

function cellValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return Number(v);
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return null;
    const iso = v.toISOString();
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
  }
  if (v instanceof Uint8Array) return Array.from(v, (b) => b.toString(16).padStart(2, "0")).join("");
  if (typeof v === "object") return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? Number(x) : x));
  return v;
}

/** Decode a Parquet file in the browser (hyparquet) into flat rows. */
export async function parquetToRows(buf: ArrayBuffer): Promise<{ columns: string[]; rows: Record<string, unknown>[] }> {
  const [{ parquetReadObjects, parquetMetadata }, { compressors }] = await Promise.all([import("hyparquet"), import("hyparquet-compressors")]);
  const meta = parquetMetadata(buf);
  const columns = meta.schema.slice(1).filter((s) => !s.num_children).map((s) => s.name);
  const raw = (await parquetReadObjects({ file: buf, compressors })) as Record<string, unknown>[];
  const keys = raw.length ? Object.keys(raw[0]) : columns;
  // a timestamp column keeps its time even on rows that fall at midnight
  const tsCols = new Set(keys.filter((k) => raw.some((r) => r[k] instanceof Date && !isNaN((r[k] as Date).getTime()) && !(r[k] as Date).toISOString().endsWith("T00:00:00.000Z"))));
  const rows = raw.map((r) => {
    const o: Record<string, unknown> = {};
    for (const k of keys) {
      const v = r[k];
      o[k] = tsCols.has(k) && v instanceof Date && !isNaN(v.getTime()) ? v.toISOString().slice(0, 19).replace("T", " ") : cellValue(v);
    }
    return o;
  });
  return { columns: keys, rows };
}

/** Describe a loaded DuckDB table as a workspace table (keys and FKs inferred). */
export async function tableFromDuck(name: string, format: FileFormat, fileKey: string, description?: string): Promise<Table> {
  const desc = await runQuery(`DESCRIBE "${name}"`);
  const cnt = Number((await runQuery(`SELECT COUNT(*) AS n FROM "${name}"`)).rows[0].n);
  const sample = await runQuery(`SELECT * FROM "${name}" LIMIT 5`);
  const cols = desc.rows.map((r) => ({ name: String(r.column_name), type: String(r.column_type) }));
  const stats = cols.length
    ? (await runQuery(`SELECT ${cols.map((c, i) => `COUNT(DISTINCT "${c.name}") AS d${i}, COUNT("${c.name}") AS c${i}`).join(", ")} FROM "${name}"`)).rows[0]
    : {};
  const keyIdx = cols.findIndex((c, i) => /(^id$|_id$|_key$|^key$|_no$|number$)/i.test(c.name) && Number(stats[`d${i}`]) === cnt && Number(stats[`c${i}`]) === cnt && cnt > 0);
  return {
    name,
    source: "file",
    fileKey,
    fileFormat: format,
    rowCount: cnt,
    sampleRows: sample.rows,
    description: description ?? `Uploaded ${format.toUpperCase()} file`,
    columns: cols.map((c, i) => ({ name: c.name, type: c.type, category: categorize(c.type), pk: i === keyIdx, nullable: Number(stats[`c${i}`]) < cnt })),
  };
}

/** Store file content, load it into DuckDB and add it to the shared workspace. */
export async function registerFileTable(name: string, format: FileFormat, content: FileContent, description?: string): Promise<Table> {
  const existing = useWorkspace.getState().activeTables;
  if (existing.some((t) => t.name === name && t.source !== "file")) name = `${name}_file`;
  const key = `file:${name}`;
  await idbSet(key, content);
  await loadFileTable(name, content, format);
  const table = await tableFromDuck(name, format, key, description);
  const all = [...existing.filter((t) => t.name !== name), table];
  resolveKeys(all);
  const resolved = all.find((t) => t.name === name)!;
  useWorkspace.getState().registerTable(resolved);
  return resolved;
}
