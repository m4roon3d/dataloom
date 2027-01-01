import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { duckCreateTable, generateDDL, parseDDL } from "@/lib/ddl";
import { demoMappings } from "@/lib/demo";
import { ediTables, parseX12, sampleEdi } from "@/lib/edi";
import { buildLineage, trace } from "@/lib/lineage";
import { airflowFiles, dbtProject, dependencies, draftPipeline, runPipeline, waves, type Pipeline } from "@/lib/pipeline";
import { SAMPLE_SCHEMAS } from "@/lib/samples";
import { synthesize } from "@/lib/synth";
import { DIALECTS, type Table } from "@/lib/types";
import { categorize } from "@/lib/ddl";
import { rowsToCSV } from "@/lib/duckdb";
import { openDuck } from "./duck";

const edi = ediTables([parseX12(sampleEdi("214"))]).find((t) => t.name === "edi_214_status")!;
const ediTable: Table = { name: edi.name, source: "file", sampleRows: [], columns: edi.columns.map((c) => ({ ...c, category: categorize(c.type), nullable: true })) };
const tables = [...parseDDL(SAMPLE_SCHEMAS.find((s) => s.id === "logistics")!.ddl).tables, ediTable];
const maps = demoMappings(["a", "b"], 1);
let k = 0;
const pipe = draftPipeline("Carrier status", maps, tables, "snowflake", () => `s${++k}`);
const lit = (v: unknown) => (v === null || v === undefined ? "NULL" : typeof v === "number" || typeof v === "boolean" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

describe("pipelines", () => {
  let run: Awaited<ReturnType<typeof openDuck>>;
  const data = synthesize(tables.filter((t) => t.source !== "file"));
  data[edi.name] = edi.rows;
  beforeAll(async () => {
    run = await openDuck();
    for (const t of tables) {
      await run(duckCreateTable(t));
      const rows = data[t.name];
      for (let i = 0; i < rows.length; i += 500) await run(`INSERT INTO "${t.name}" VALUES ${rows.slice(i, i + 500).map((r) => `(${t.columns.map((c) => lit(r[c.name])).join(",")})`).join(",")}`);
    }
    void rowsToCSV;
  });

  it("orders steps by what they read and write", () => {
    expect(pipe.steps.map((s) => s.name)).toEqual(["Load shipment_events", "shipment_events key", "shipment_events references", "Load shipment_tracking", "shipment_tracking key", "shipment_tracking references"]);
    const deps = dependencies(pipe, maps, tables, "snowflake");
    expect(deps.get(pipe.steps[3].id)).toEqual([pipe.steps[1].id]);
    expect(waves(pipe, deps).map((w) => w.length)).toEqual([1, 2, 1, 2]);
  });
  it("runs on copies and leaves the workspace alone", async () => {
    const before = (await run("SELECT COUNT(*) AS n FROM shipment_events")).rows[0].n;
    const res = await runPipeline(pipe, { mappings: maps, tables, dialect: "snowflake", run }, () => {});
    const states = pipe.steps.map((s) => res.get(s.id)!.state);
    expect(states).toEqual(["passed", "passed", "warned", "passed", "passed", "warned"]);
    expect(res.get(pipe.steps[0].id)!.text).toMatch(/234 rows added, 0 updated/);
    expect((await run("SELECT COUNT(*) AS n FROM shipment_events")).rows[0].n).toBe(before);
    expect((await run("SELECT COUNT(*) AS n, COUNT(DISTINCT shipment_id) AS d FROM pipeline_run.shipment_tracking")).rows[0]).toMatchObject({ d: expect.any(Number) });
  });
  it("skips what depends on a failed step", async () => {
    const p: Pipeline = { ...pipe, steps: pipe.steps.map((s, i) => (i === 1 && s.kind === "test" ? { ...s, test: "sql", sql: "SELECT 1 AS x FROM shipment_events LIMIT 1" } : s)) };
    const res = await runPipeline(p, { mappings: maps, tables, dialect: "snowflake", run }, () => {});
    expect(res.get(p.steps[1].id)).toMatchObject({ state: "failed", failing: 1 });
    expect(res.get(p.steps[3].id)!.state).toBe("skipped");
  });
  it("runs every exported Airflow script on real PostgreSQL", async () => {
    const pg = new PGlite();
    await pg.exec(generateDDL(tables, "postgres", { dataset: "public" }).replace(/,\n\s+CONSTRAINT fk_[^\n]*?(?=,?\n)/g, "").replace(/ NOT NULL/g, ""));
    for (const t of tables) for (let i = 0; i < data[t.name].length; i += 500) await pg.exec(`INSERT INTO ${t.name} VALUES ${data[t.name].slice(i, i + 500).map((r) => `(${t.columns.map((c) => lit(r[c.name])).join(",")})`).join(",")}`);
    const out: unknown[] = [];
    for (const f of airflowFiles(pipe, maps, tables, "postgres").filter((x) => x.language === "sql")) {
      if (/SELECT CASE WHEN COUNT/.test(f.content)) out.push(((await pg.query(f.content)).rows[0] as { passed: number }).passed);
      else await pg.exec(f.content), out.push("ok");
    }
    expect(out).toEqual(["ok", 1, 0, "ok", 1, 0]);
    await pg.close();
  });
  it("exports Airflow and dbt projects for every dialect", () => {
    const p: Pipeline = { ...pipe, steps: [...pipe.steps, { id: "r", kind: "reconcile", name: "Invoices match loads", source: "freight_invoices", target: "loads", keys: ["load_id"], options: { trim: true, ignoreCase: false, tolerance: 0 }, onFail: "warn" }, { id: "n", kind: "test", name: "Tracking filled", table: "shipment_tracking", test: "not_null", columns: ["last_event_at"], onFail: "stop" }] };
    const scd = maps.map((m, i) => (i === 1 ? { ...m, load: { ...m.load!, mode: "scd2" as const } } : m));
    for (const d of DIALECTS) {
      const air = airflowFiles(p, maps, tables, d.id, "Asia/Kolkata");
      const dbt = dbtProject(p, maps, tables, d.id);
      const dbtHist = dbtProject(p, scd, tables, d.id);
      for (const f of [...air, ...dbt, ...dbtHist]) expect(f.content, f.name).not.toMatch(/undefined|\[object|__SRC__|__TGT__/);
      expect(dbt.find((f) => f.name === "models/shipment_tracking.sql")!.content).toMatch(/\{\{ ref\('shipment_events'\) \}\}/);
      expect(dbt.find((f) => f.name === "models/shipment_events.sql")!.content).toMatch(/\{\{ source\('raw', 'edi_214_status'\) \}\}/);
      const root = process.env.SQL_OUT;
      if (root)
        for (const [dir, fs] of [[`air_${d.id}`, air], [`dbt_${d.id}`, dbt], [`dbth_${d.id}`, dbtHist]] as const)
          for (const f of fs) {
            mkdirSync(dirname(join(root, dir, f.name)), { recursive: true });
            writeFileSync(join(root, dir, f.name), f.content);
            if (f.language === "sql" && dir.startsWith("air_")) writeFileSync(join(root, `${d.id}__air_${f.name.split("/").pop()}`), f.content);
          }
    }
  });
});

describe("column lineage", () => {
  const l = buildLineage(maps, tables, "snowflake");
  it("follows a column across two loads", () => {
    const t = trace(l, { table: "edi_214_status", column: "status_code" });
    expect(t.down.map((x) => `${x.depth} ${x.edge.to.table}.${x.edge.to.column}`).sort()).toEqual(["1 shipment_events.edi_status_code", "2 shipment_tracking.is_delivered", "2 shipment_tracking.last_status_code"]);
    expect(trace(l, { table: "shipment_tracking", column: "is_delivered" }).up.map((x) => `${x.edge.from.table}.${x.edge.from.column}`)).toEqual(["shipment_events.edi_status_code", "edi_214_status.status_code"]);
  });
  it("includes the keys that find a looked-up value", () => {
    const up = trace(l, { table: "shipment_tracking", column: "carrier_name" }).up.filter((x) => x.depth === 1);
    expect(up.map((x) => `${x.edge.kind} ${x.edge.from.table}.${x.edge.from.column}`).sort()).toEqual(["join carriers.carrier_id", "join loads.carrier_id", "join loads.load_id", "join shipment_events.shipment_id", "join shipments.load_id", "join shipments.shipment_id", "value carriers.carrier_name"]);
  });
  it("places tables after everything that feeds them", () => {
    expect(l.levels.get("edi_214_status")).toBe(0);
    expect(l.levels.get("shipment_events")).toBe(1);
    expect(l.levels.get("shipment_tracking")).toBe(2);
  });
});
