"use client";
import { del as idbDel } from "idb-keyval";
import { looksLikeEdifact, looksLikeX12, ediTables, parseX12, sampleEdi, type EdiTable } from "./edi";
import { rowsToCSV } from "./duckdb";
import { demoMappings } from "./demo";
import { parseDDL } from "./ddl";
import { askSheet, checkSize, fillTable, formatOf, isExcelName, parseCsv, registerFileTable, registerUpload, sanitizeName, sheetUpload, tableFor, type Upload } from "./files";
import { shapeStandIns } from "./mapping";
import { draftPipeline } from "./pipeline";
import { importPowerCenter, looksLikePowerCenter } from "./powercenter";
import { importSttm, readHeader } from "./sttm";
import { hasOwnWork, uid, useRuntime, useWorkspace, useWorkspaces, type Toast } from "./store";
import { importBackup, looksLikeBackup } from "./workspaces";
import { readXlsx, sheetTable } from "./xlsx";

/** One way in for every kind of file: work out what it is, bring it in, and say where it went. */

export const ANY_ACCEPT = ".csv,.tsv,.txt,.json,.jsonl,.ndjson,.parquet,.pq,.xlsx,.xlsm,.sql,.ddl,.edi,.x12,.204,.210,.214,.990,.xml,.dataloom";

export type Landed = { href: string } | null;
const toast = (t: string, tone: "ok" | "err" | "info" = "ok", action?: Toast["action"]) => useRuntime.getState().toast(t, tone, action);
const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;

async function ready() {
  const t0 = Date.now();
  while (useRuntime.getState().dbStatus !== "ready" && Date.now() - t0 < 45000) await new Promise((r) => setTimeout(r, 120));
}

export function bringInPowerCenter(text: string, fileName: string): Landed {
  const r = importPowerCenter(text, uid);
  const ws = useWorkspace.getState();
  // real rows that are already here stay, under the name they have
  const loaded = new Map(ws.activeTables.filter((t) => t.source === "file").map((t) => [t.name.toLowerCase(), t]));
  const here = (n: string) => loaded.get(n.toLowerCase())?.name ?? n;
  for (const m of r.mappings) {
    const d = loaded.get(m.driver.toLowerCase());
    if (d) m.rows = m.rows.map((x) => { const [node, c] = x.source.split("::"); return node === "d" ? { ...x, source: `d::${d.columns.find((k) => k.name.toLowerCase() === c.toLowerCase())?.name ?? c}` } : x; });
    (m.driver = here(m.driver)), (m.target = here(m.target)), (m.joins = m.joins?.map((j) => ({ ...j, table: here(j.table) })));
  }
  r.tables = r.tables.filter((t) => !loaded.has(t.name.toLowerCase()));
  shapeStandIns(r.mappings, r.tables);
  ws.addTables(r.tables);
  for (const m of [...r.mappings].reverse()) useWorkspace.getState().saveMapping(m);
  useRuntime.getState().set({
    report: {
      title: r.mappings.length ? "PowerCenter mappings imported" : "PowerCenter tables imported",
      intro: `${fileName}: ${plural(r.tables.length, "table")} and ${plural(r.mappings.length, "mapping")}. The tables hold sample rows until you load real ones.`,
      items: r.reports.map((x) => ({ title: `${x.mapping} → ${x.target}`, mapped: x.mapped, total: x.total, mappingId: r.mappings.find((m) => m.origin === `PowerCenter ${x.folder}/${x.mapping}` && m.target === x.target)?.id, notes: x.notes })),
    },
  });
  return { href: r.mappings.length ? "/mapping/" : "/schema/" };
}

export function bringInSttm(header: string[], rows: (string | null)[][], name: string): Landed {
  const ws = useWorkspace.getState();
  const r = importSttm(header, rows, ws.activeTables, ws.activeDialect, uid, name);
  shapeStandIns(r.mappings, r.newTables);
  if (r.newTables.length) ws.addTables(r.newTables);
  for (const m of [...r.mappings].reverse()) useWorkspace.getState().saveMapping(m);
  useRuntime.getState().set({
    report: {
      title: r.mappings.length === 1 ? "Mapping sheet imported" : `${r.mappings.length} mappings imported`,
      intro: r.newTables.length ? `${r.newTables.map((t) => t.name).join(", ")} ${r.newTables.length === 1 ? "was" : "were"} not in the workspace, so ${r.newTables.length === 1 ? "it was" : "they were"} created from the sheet with sample rows.` : "Every table in the sheet was already in the workspace.",
      items: r.reports.map((x, i) => ({ title: x.mapping, mapped: x.mapped, total: x.total, mappingId: r.mappings[i].id, notes: x.review.map((n) => ({ ...n, level: "review" as const })) })),
    },
  });
  return { href: "/mapping/" };
}

export async function registerEdiTables(ts: EdiTable[]): Promise<string[]> {
  const out: string[] = [];
  for (const t of ts) {
    const table = await registerFileTable(t.name, "csv", rowsToCSV(t.columns.map((c) => c.name), t.rows).replace(/(^|,)\\N(?=,|$)/gm, "$1"), t.description, {
      types: Object.fromEntries(t.columns.map((c) => [c.name, c.type])),
      comments: Object.fromEntries(t.columns.filter((c) => c.comment).map((c) => [c.name, c.comment!])),
      origin: "edi",
    });
    out.push(table.name);
  }
  return out;
}

/** Sort one file into the right place. Returns the page to show, or null when there is nothing to show. */
export async function bringIn(f: File): Promise<Landed> {
  checkSize(f);
  if (isExcelName(f.name)) {
    const sheets = readXlsx(await f.arrayBuffer());
    const pick = await askSheet(f.name, sheets, true);
    if (!pick) return null;
    if (pick.as === "mapping") {
      const t = sheetTable(sheets[pick.sheet], pick.header);
      return bringInSttm(t.columns, t.rows, f.name.replace(/\.[^.]+$/, ""));
    }
    return addData(sheetUpload(f.name, sheets, pick.sheet, pick.header, f.size));
  }
  if (formatOf(f.name) === "parquet") {
    return addData({ name: sanitizeName(f.name), format: "parquet", content: await f.arrayBuffer(), bytes: f.size });
  }
  const text = await f.text();
  if (looksLikeBackup(text)) {
    const added = await importBackup(text);
    useWorkspaces.getState().open(added[0].id);
    useWorkspaces.getState().refresh();
    toast(`Restored ${added.length === 1 ? added[0].name : plural(added.length, "workspace")}`);
    return { href: "/" };
  }
  if (looksLikePowerCenter(text)) return bringInPowerCenter(text, f.name);
  if (/\.xml$/i.test(f.name)) throw new Error("This XML file isn't a PowerCenter export. dataloom looks for a POWERMART element.");
  if (looksLikeX12(text) || looksLikeEdifact(text)) {
    parseX12(text); // throws a readable message when it isn't X12
    useRuntime.getState().set({ ediText: { name: f.name, text } });
    return { href: "/edi/" };
  }
  if (/\.(sql|ddl)$/i.test(f.name) || /^\s*(--[^\n]*\n\s*)*CREATE\s+(OR\s+REPLACE\s+)?(\w+\s+)?TABLE\b/i.test(text)) {
    const { tables, errors } = parseDDL(text);
    if (!tables.length) {
      useWorkspace.getState().sendToSqlLab({ prompt: "", target: "sql", sql: text.trim() });
      return { href: "/sql/" };
    }
    if (useWorkspace.getState().activeTables.length && hasOwnWork()) {
      useWorkspace.getState().addTables(tables);
      toast(`Added ${plural(tables.length, "table")} to the schema`);
    } else {
      useWorkspace.getState().applyDDL(text, null);
      toast(`Loaded ${plural(tables.length, "table")}${errors.length ? `, with ${plural(errors.length, "warning")}` : ""}`);
    }
    return { href: "/schema/" };
  }
  const format = formatOf(f.name);
  if (format === "csv") {
    const first = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0].split(/[,;\t]/).map((c) => c.replace(/^"|"$/g, ""));
    if (readHeader(first)) {
      const grid = parseCsv(text);
      return bringInSttm(grid[0], grid.slice(1).map((r) => r.map((c) => c || null)), f.name.replace(/\.[^.]+$/, ""));
    }
  }
  return addData({ name: sanitizeName(f.name), format, content: text, bytes: f.size });
}

/** Add a data file as a table. When the schema describes a table by that name, offer to fill it. */
async function addData(u: Upload): Promise<Landed> {
  await ready();
  const described = tableFor(u.name);
  const t = await registerUpload(u);
  toast(`Added ${t.name} with ${plural(t.rowCount ?? 0, "row")}`, "ok", described && { label: `Use as ${described.name}`, run: () => void fill(described.name, u, t.name) });
  useRuntime.getState().set({ intent: `profiler:table:${t.name}` });
  return { href: "/profiler/" };
}

/** Swap a table's made-up rows for the ones in a file. */
export async function fill(name: string, u: Upload, drop?: string) {
  const ws = useWorkspace.getState();
  const t = ws.activeTables.find((x) => x.name === name);
  if (!t) return;
  try {
    const { table, missing } = await fillTable(t, u);
    if (drop) {
      const key = ws.activeTables.find((x) => x.name === drop)?.fileKey;
      ws.removeTable(drop);
      if (key) await idbDel(key);
    }
    toast(`${name} now holds ${plural(table.rowCount ?? 0, "row")} from your file${missing.length ? `. Not in the file, so left empty: ${missing.slice(0, 4).join(", ")}${missing.length > 4 ? ` and ${missing.length - 4} more` : ""}` : ""}`);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), "err");
  }
}

/** Logistics sample, 240 raw X12 status messages, two linked mappings and a pipeline that runs them. */
export async function loadLogisticsDemo(): Promise<void> {
  const ws = useWorkspace.getState();
  const own = hasOwnWork(ws);
  if (own && !ws.savedMappings.some((m) => m.name === "EDI 214 to shipment_events")) useWorkspaces.getState().create("Logistics demo", "logistics");
  else if (!ws.activeTables.some((t) => t.name === "shipment_tracking")) ws.loadSample("logistics");
  await ready();
  const t = ediTables([parseX12(sampleEdi("214"))]).filter((x) => x.name === "edi_214_status");
  await registerEdiTables(t);
  const s = useWorkspace.getState();
  const idOf = (name: string) => s.savedMappings.find((m) => m.name === name)?.id ?? uid();
  const maps = demoMappings([idOf("EDI 214 to shipment_events"), idOf("Latest status per shipment")]);
  s.saveMapping(maps[1]);
  s.saveMapping(maps[0]);
  const now = useWorkspace.getState();
  if (!now.savedPipelines.some((p) => p.name === "Carrier status")) now.savePipeline(draftPipeline("Carrier status", maps, now.activeTables, now.activeDialect, uid));
}

