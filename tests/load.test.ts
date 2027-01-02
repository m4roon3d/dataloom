import { writeFileSync, mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { parseDDL } from "@/lib/ddl";
import { dbtFiles, duckLoad, loadEffect, loadProblems, loadSQL } from "@/lib/load";
import { context, type LoadConfig, type Mapping } from "@/lib/mapping";
import { DIALECTS } from "@/lib/types";
import { openDuck } from "./duck";

const DDL = `
CREATE TABLE src_customer (id INTEGER, full_name VARCHAR(50), city VARCHAR(50), tier VARCHAR(10), changed_at TIMESTAMP);
CREATE TABLE dim_customer (customer_id INTEGER PRIMARY KEY, name VARCHAR(50), city VARCHAR(50), tier VARCHAR(10), updated_at TIMESTAMP);
CREATE TABLE hist_customer (customer_id INTEGER PRIMARY KEY, name VARCHAR(50), city VARCHAR(50), tier VARCHAR(10), updated_at TIMESTAMP, valid_from TIMESTAMP, valid_to TIMESTAMP, is_current BOOLEAN);
`;
const SRC = `INSERT INTO src_customer VALUES
 (1,' Asha ','Pune','gold','2026-11-01 10:00:00'),
 (2,'Liam','Delhi','basic','2026-11-05 10:00:00'),
 (2,'Liam','Mumbai','basic','2026-11-06 10:00:00'),
 (3,'Mia','Chennai',NULL,'2026-11-07 10:00:00'),
 (4,'Noah','Kochi','gold','2026-10-01 10:00:00')`;
const DIM = `INSERT INTO dim_customer VALUES (1,'Asha','Pune','gold','2026-11-01 10:00:00'),(2,'Liam','Delhi','basic','2026-10-20 10:00:00'),(9,'Old','Agra','gold','2026-09-01 10:00:00')`;
const HIST = `INSERT INTO hist_customer VALUES (1,'Asha','Pune','gold','2026-11-01 10:00:00','2026-01-01 00:00:00',NULL,TRUE),(2,'Liam','Goa','basic','2026-02-01 10:00:00','2026-02-01 10:00:00','2026-10-20 10:00:00',FALSE),(2,'Liam','Delhi','basic','2026-10-20 10:00:00','2026-10-20 10:00:00',NULL,TRUE)`;

const { tables } = parseDDL(DDL);
const mk = (target: string, load: Partial<LoadConfig>): Mapping => ({
  id: "m", name: "Customers", target, driver: "src_customer", updatedAt: 0,
  rows: [
    { target: "customer_id", source: "d::id", rule: "direct", arg: "", note: "" },
    { target: "name", source: "d::full_name", rule: "trim", arg: "", note: "" },
    { target: "city", source: "d::city", rule: "direct", arg: "", note: "" },
    { target: "tier", source: "d::tier", rule: "default", arg: "basic", note: "" },
    { target: "updated_at", source: "d::changed_at", rule: "direct", arg: "", note: "" },
  ],
  load: { mode: "merge", keys: ["customer_id"], order: "updated_at", from: "valid_from", to: "valid_to", current: "is_current", ...load },
});

describe("load patterns", () => {
  let run: Awaited<ReturnType<typeof openDuck>>;
  const reset = async () => {
    for (const s of parseDDL(DDL).tables) await run(`CREATE OR REPLACE TABLE ${s.name} (${s.columns.map((c) => `${c.name} ${c.type}`).join(", ")})`);
    for (const s of [SRC, DIM, HIST]) await run(s);
  };
  beforeAll(async () => {
    run = await openDuck();
    await reset();
  });

  it("previews a merge without touching the target", async () => {
    const m = mk("dim_customer", {});
    const e = await loadEffect(m, context(m, tables, "snowflake")!, run);
    expect(e).toMatchObject({ read: 5, insert: 2, update: 1, same: 1, repeats: 1, noKey: 0 });
    expect(e.rows[0]).toMatchObject({ action: "update", customer_id: 2, city: "Mumbai" });
    expect(e.rows[0].changes).toMatch(/city: Delhi → Mumbai/);
    expect((await run("SELECT COUNT(*) AS n FROM dim_customer")).rows[0].n).toBe(3);
  });
  it("previews history as new versions", async () => {
    const m = mk("hist_customer", { mode: "scd2" });
    const e = await loadEffect(m, context(m, tables, "snowflake")!, run);
    expect(e).toMatchObject({ insert: 2, update: 1, same: 1, repeats: 1 });
  });
  it("counts rows older than the last load", async () => {
    const m = mk("dim_customer", { incremental: true });
    const e = await loadEffect(m, context(m, tables, "snowflake")!, run);
    expect(e.older).toBe(2);
    expect(e.insert + e.update).toBe(2);
  });
  it("warns when an append would repeat keys, and when a full refresh removes rows", async () => {
    const a = mk("dim_customer", { mode: "append" });
    expect((await loadEffect(a, context(a, tables, "snowflake")!, run)).already).toBe(3);
    const f = mk("dim_customer", { mode: "full" });
    expect(await loadEffect(f, context(f, tables, "snowflake")!, run)).toMatchObject({ remove: 3, insert: 5 });
  });

  const final = {
    merge: { table: "dim_customer", sql: "SELECT customer_id, city FROM dim_customer ORDER BY 1", want: [[1, "Pune"], [2, "Mumbai"], [3, "Chennai"], [4, "Kochi"], [9, "Agra"]] },
    full: { table: "dim_customer", sql: "SELECT customer_id, city FROM dim_customer ORDER BY 1, 2", want: [[1, "Pune"], [2, "Delhi"], [2, "Mumbai"], [3, "Chennai"], [4, "Kochi"]] },
    scd2: { table: "hist_customer", sql: "SELECT customer_id, city, is_current, CAST(valid_to AS VARCHAR) AS valid_to FROM hist_customer ORDER BY 1, valid_from", want: [[1, "Pune", true, null], [2, "Goa", false, "2026-10-20 10:00:00"], [2, "Delhi", false, "2026-11-06 10:00:00"], [2, "Mumbai", true, null], [3, "Chennai", true, null], [4, "Kochi", true, null]] },
  } as const;

  for (const mode of ["merge", "full", "scd2"] as const) {
    it(`runs ${mode} in DuckDB, and running it again changes nothing`, async () => {
      await reset();
      const m = mk(final[mode].table, { mode });
      const ctx = context(m, tables, "snowflake")!;
      for (let i = 0; i < 2; i++) {
        for (const s of duckLoad(m, ctx, (t) => `"${t}"`)) await run(s);
        expect((await run(final[mode].sql)).rows.map((r) => Object.values(r))).toEqual(final[mode].want);
      }
    });
    it(`runs the generated ${mode} script on real PostgreSQL, twice`, async () => {
      const pg = new PGlite();
      // a history table holds several rows per key, so its key can't be enforced there
      await pg.exec(DDL.replace(/PRIMARY KEY/g, "") + ";" + [SRC, DIM, HIST].join(";"));
      const m = mk(final[mode].table, { mode });
      const sql = loadSQL(m, context(m, tables, "postgres")!, "postgres");
      for (let i = 0; i < 2; i++) {
        await pg.exec(sql);
        const r = await pg.query(final[mode].sql);
        expect(r.rows.map((x) => Object.values(x as object))).toEqual(final[mode].want);
      }
      await pg.close();
    });
  }
  it("runs incremental merge and append on real PostgreSQL", async () => {
    const pg = new PGlite();
    await pg.exec(DDL.replace(/PRIMARY KEY/g, "") + ";" + [SRC, DIM, HIST].join(";"));
    const m = mk("dim_customer", { incremental: true });
    await pg.exec(loadSQL(m, context(m, tables, "postgres")!, "postgres"));
    expect((await pg.query("SELECT customer_id FROM dim_customer ORDER BY 1")).rows.map((r) => (r as { customer_id: number }).customer_id)).toEqual([1, 2, 3, 9]);
    const a = mk("dim_customer", { mode: "append", incremental: true });
    await pg.exec(loadSQL(a, context(a, tables, "postgres")!, "postgres"));
    expect((await pg.query("SELECT COUNT(*)::int AS n FROM dim_customer")).rows[0]).toEqual({ n: 4 });
    await pg.close();
  });
  it("says what is missing before it generates a merge", () => {
    const m = mk("dim_customer", { keys: [] });
    expect(loadProblems(context(m, tables, "postgres")!, m.load!, m)).toEqual(["Pick the key that identifies a row."]);
  });
  it("adds history columns as a comment when the target lacks them", () => {
    const m = mk("dim_customer", { mode: "scd2" });
    expect(loadSQL(m, context(m, tables, "snowflake")!, "snowflake")).toMatch(/--\s+ALTER TABLE dim_customer ADD COLUMN valid_from TIMESTAMP_NTZ;/);
  });
  it("generates every pattern for every dialect", () => {
    // set SQL_OUT to a folder to keep the scripts, for example to run them through a parser
    const out = process.env.SQL_OUT;
    if (out) mkdirSync(out, { recursive: true });
    for (const d of DIALECTS)
      for (const mode of ["append", "full", "merge", "scd2"] as const)
        for (const incremental of [false, true]) {
          const m = mk(mode === "scd2" ? "hist_customer" : "dim_customer", { mode, incremental });
          m.filter = "d.city <> 'Nowhere'";
          const ctx = context(m, tables, d.id)!;
          const sql = loadSQL(m, ctx, d.id);
          expect(sql).not.toMatch(/undefined|\[object/);
          if (out) writeFileSync(`${out}/${d.id}__${mode}${incremental ? "_inc" : ""}.sql`, sql);
          for (const f of dbtFiles(m, ctx, d.id)) expect(f.content).not.toMatch(/undefined/);
        }
  });
});
