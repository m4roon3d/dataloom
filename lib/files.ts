"use client";
import { set as idbSet } from "idb-keyval";
import { categorize, resolveKeys, toDuckType } from "./ddl";
import { jsonToRows, loadFileTable, runQuery } from "./duckdb";
import { useRuntime, useWorkspace, type SheetAsk } from "./store";
import { readHeader } from "./sttm";
import type { Table } from "./types";
import { fileKeyFor } from "./workspaces";
import { guessHeader, readXlsx, sheetTable, type Sheet } from "./xlsx";

export type FileFormat = "csv" | "json" | "parquet";
export type FileContent = string | ArrayBuffer;

export const ACCEPT = ".csv,.tsv,.txt,.json,.jsonl,.ndjson,.parquet,.pq,.xlsx,.xlsm";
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

export const isExcelName = (n: string) => /\.(xlsx|xlsm|xls)$/i.test(n);

export interface Upload {
  name: string;
  format: FileFormat;
  content: FileContent;
  bytes: number;
  /** text columns that only look like numbers, such as postcodes */
  types?: Record<string, string>;
  origin?: Table["origin"];
  description?: string;
}

export function checkSize(f: File) {
  if (!f.size) throw new Error("This file is empty.");
  if (f.size > MAX_BYTES) throw new Error(`That file is ${(f.size / 1e6).toFixed(1)} MB. dataloom works in your browser and takes files up to 30 MB.`);
}

const csvCell = (v: string | null) => (v === null ? "" : /[",\n\r]/.test(v) || v === "" ? `"${v.replace(/"/g, '""')}"` : v);
export const gridCSV = (columns: string[], rows: (string | null)[][]) => [columns, ...rows].map((r) => r.map(csvCell).join(",")).join("\n");

/** Ask which sheet and header row to read, unless there is nothing to choose. */
export function askSheet(fileName: string, sheets: Sheet[], allowMapping: boolean): Promise<Parameters<SheetAsk["done"]>[0]> {
  const withData = sheets.filter((s) => s.rows.some((r) => r.some(Boolean)));
  if (!withData.length) throw new Error("This workbook is empty.");
  const only = withData.length === 1 ? sheets.indexOf(withData[0]) : -1;
  if (only >= 0) {
    const header = guessHeader(sheets[only].rows);
    const mapping = allowMapping && !!readHeader((sheets[only].rows[header] ?? []).map((c) => c?.v ?? ""));
    if (!mapping) return Promise.resolve({ sheet: only, header, as: "data" });
  }
  return new Promise((done) => useRuntime.getState().set({ sheetAsk: { fileName, sheets, allowMapping, done: (a) => (useRuntime.getState().set({ sheetAsk: null }), done(a)) } }));
}

export function sheetUpload(fileName: string, sheets: Sheet[], sheet: number, header: number, bytes: number): Upload {
  const t = sheetTable(sheets[sheet], header);
  if (!t.rows.length) throw new Error(`The sheet ${sheets[sheet].name} has no rows under its headings.`);
  const many = sheets.filter((s) => s.rows.length).length > 1;
  return {
    name: sanitizeName(many ? `${fileName.replace(/\.[^.]+$/, "")}_${sheets[sheet].name}.x` : fileName),
    format: "csv",
    content: gridCSV(t.columns, t.rows),
    bytes,
    types: Object.fromEntries(t.text.map((c) => [c, "VARCHAR"])),
    origin: "excel",
    description: `Sheet ${sheets[sheet].name} of ${fileName}`,
  };
}

/** Read a picked or dropped data file. Excel workbooks may ask which sheet. Resolves to null when the person cancels. */
export async function readUpload(f: File): Promise<Upload | null> {
  checkSize(f);
  if (isExcelName(f.name)) {
    const sheets = readXlsx(await f.arrayBuffer());
    const pick = await askSheet(f.name, sheets, false);
    return pick && sheetUpload(f.name, sheets, pick.sheet, pick.header, f.size);
  }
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
export async function registerFileTable(name: string, format: FileFormat, content: FileContent, description?: string, opts: { types?: Record<string, string>; origin?: Table["origin"]; comments?: Record<string, string> } = {}): Promise<Table> {
  const existing = useWorkspace.getState().activeTables;
  if (existing.some((t) => t.name.toLowerCase() === name.toLowerCase() && t.source !== "file")) name = `${name}_file`;
  const key = fileKeyFor(name);
  await idbSet(key, content);
  await loadFileTable(name, content, format, opts.types);
  const table = await tableFromDuck(name, format, key, description);
  if (opts.types && Object.keys(opts.types).length) table.fileTypes = opts.types;
  if (opts.origin) table.origin = opts.origin;
  if (opts.comments) for (const c of table.columns) if (opts.comments[c.name]) c.comment = opts.comments[c.name];
  const all = [...useWorkspace.getState().activeTables.filter((t) => t.name !== name), table];
  resolveKeys(all);
  const resolved = all.find((t) => t.name === name)!;
  useWorkspace.getState().registerTable(resolved);
  return resolved;
}

/** Read delimited text into cells, quotes and line breaks inside them included. */
export function parseCsv(raw: string): string[][] {
  const text = raw.replace(/^\uFEFF/, "");
  const head = text.split(/\r?\n/, 1)[0];
  const sep = [",", ";", "\t"].sort((a, b) => head.split(b).length - head.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) row.push(cell), (cell = "");
    else if (c === "\n") row.push(cell.replace(/\r$/, "")), rows.push(row), (row = []), (cell = "");
    else cell += c;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** The described table a file probably belongs to: same name, but still holding made-up rows. */
export const tableFor = (name: string) => useWorkspace.getState().activeTables.find((t) => t.source !== "file" && t.name.toLowerCase() === name.toLowerCase());

/**
 * Put a file's rows into a table that only had made-up ones. The table keeps its name, keys,
 * relationships and the way its columns are written, so mappings and pipelines carry on working.
 */
export async function fillTable(t: Table, u: Upload): Promise<{ table: Table; missing: string[] }> {
  let columns: string[];
  let rows: (string | null)[][];
  if (u.format === "csv") {
    const [head = [], ...rest] = parseCsv(typeof u.content === "string" ? u.content : new TextDecoder().decode(u.content));
    columns = head;
    rows = rest.map((r) => r.map((c) => (c === "" ? null : c)));
  } else {
    const got = u.format === "json" ? jsonToRows(typeof u.content === "string" ? u.content : new TextDecoder().decode(u.content)) : await parquetToRows(u.content as ArrayBuffer);
    columns = got.columns;
    rows = got.rows.map((r) => columns.map((c) => (r[c] === null || r[c] === undefined ? null : typeof r[c] === "object" ? JSON.stringify(r[c]) : String(r[c]))));
  }
  const plain = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
  const known = new Map(t.columns.map((c) => [plain(c.name), c]));
  const found = columns.filter((c) => known.has(plain(c)));
  if (!found.length) throw new Error(`None of the columns in this file are in ${t.name}. It has ${t.columns.slice(0, 4).map((c) => c.name).join(", ")}${t.columns.length > 4 ? " and more" : ""}.`);
  const missing = t.columns.filter((c) => !columns.some((x) => plain(x) === plain(c.name))).map((c) => c.name);
  const content = gridCSV([...columns.map((c) => known.get(plain(c))?.name ?? c), ...missing], rows.map((r) => [...columns.map((_, i) => r[i] ?? null), ...missing.map(() => null)]));
  // Text stays text, so codes keep their leading zeros. Everything else takes the type its values have.
  const types = Object.fromEntries([...t.columns.filter((c) => c.category === "string" || missing.includes(c.name)).map((c) => [c.name, toDuckType(c.type)])]);
  const key = fileKeyFor(t.name);
  await loadFileTable(t.name, content, "csv", types);
  await idbSet(key, content);
  const got = await tableFromDuck(t.name, "csv", key, t.description ?? u.description);
  const table: Table = { ...got, schema: t.schema, fileTypes: types, origin: u.origin, columns: got.columns.map((c) => { const d = known.get(plain(c.name)); return d ? { ...c, pk: d.pk, fk: d.fk, nullable: d.nullable, comment: d.comment } : { ...c, pk: undefined }; }) };
  const ws = useWorkspace.getState();
  ws.replaceTable(table);
  return { table, missing };
}

export const registerUpload = (u: Upload) => registerFileTable(u.name, u.format, u.content, u.description, { types: u.types, origin: u.origin });
