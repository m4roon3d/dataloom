import { mkdirSync, writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { duckCreateTable, generateDDL, resolveKeys } from "@/lib/ddl";
import { loadEffect, loadSQL } from "@/lib/load";
import { context, previewSQL } from "@/lib/mapping";
import { importPowerCenter, looksLikePowerCenter, parseExpr, pcDateFormat, renderExpr } from "@/lib/powercenter";
import { POWERCENTER_SAMPLE } from "@/lib/powercenter-sample";
import { DIALECTS } from "@/lib/types";
import { openDuck } from "./duck";

const sql = (e: string, notes: string[] = []) => renderExpr(parseExpr(e), { port: (n) => `d.${n}`, note: (t) => notes.push(t) });
let n = 0;
const load = (xml = POWERCENTER_SAMPLE) => importPowerCenter(xml, () => `id${++n}`, 0);

const ROWS = {
  SHIPMENT_HDR: `(1, 10, ' po-1 ', 'X3', '20261102093000', 16000, 1200.50, TIMESTAMP '2026-11-02 10:00:00'),
    (2, 11, 'po-2', 'D1', '20261103120000', NULL, 800, TIMESTAMP '2026-11-03 10:00:00'),
    (3, 10, 'po-3', 'ZZ', 'not a date', 7000, 500, TIMESTAMP '2026-11-03 11:00:00'),
    (4, 12, 'po-4', 'AF', '20261104080000', 7000, 0, TIMESTAMP '2026-11-04 10:00:00'),
    (5, 12, 'po-5', 'AF', '20261104080000', 7000, 90, TIMESTAMP '2026-11-04 10:00:00')`,
  LOAD_PLAN: `(10, 1, 'TL'), (11, 2, 'LTL'), (12, 99, 'AIR')`,
  CARRIER_MASTER: `(1, 'Swift Lines', 'SWFT'), (2, 'Blue Haul', 'BLHL')`,
};

describe("Informatica expressions", () => {
  it("translates the common functions", () => {
    expect(sql("IIF(ISNULL(A), 0, A)")).toBe("CASE WHEN d.A IS NULL THEN 0 ELSE d.A END");
    expect(sql("DECODE(S, 'A', 1, NULL, 2, 3)")).toBe("CASE WHEN d.S = 'A' THEN 1 WHEN d.S IS NULL THEN 2 ELSE 3 END");
    expect(sql("DECODE(TRUE, A > 1, 'x', 'y')")).toBe("CASE WHEN d.A > 1 THEN 'x' ELSE 'y' END");
    expect(sql("A || '-' || B")).toBe("CONCAT(COALESCE(CAST(d.A AS VARCHAR), ''), '-', COALESCE(CAST(d.B AS VARCHAR), ''))");
    expect(sql("(A + B) * 2 > 4 AND NOT (C = 1 OR D = 2)")).toBe("((d.A + d.B) * 2) > 4 AND NOT (d.C = 1 OR d.D = 2)");
    expect(sql("ADD_TO_DATE(D, 'DD', -3)")).toBe("(d.D - INTERVAL 3 DAY)");
    expect(sql("DATE_DIFF(A, B, 'DD')")).toBe("DATE_DIFF('day', d.B, d.A)");
    expect(sql("REPLACESTR(1, A, 'x', 'y', NULL)")).toBe("REPLACE(REPLACE(d.A, 'x', ''), 'y', '')");
    expect(sql("'it''s' -- note\n")).toBe("'it''s'");
  });
  it("flags what needs a person", () => {
    const notes: string[] = [];
    expect(sql("IIF(A = 1, ERROR('bad'), $$REGION)", notes)).toContain("THEN NULL ELSE '$$REGION'");
    expect(notes.join(" ")).toMatch(/rejects the row.*parameter \$\$REGION/);
    expect(() => sql("SUM(A)")).toThrow(/aggregate/);
    expect(() => parseExpr("IIF(A, 'open")).toThrow(/closing quote/);
  });
  it("reads date formats", () => {
    expect(pcDateFormat("MM/DD/YYYY HH24:MI:SS")).toBe("%m/%d/%Y %H:%M:%S");
    expect(pcDateFormat("YYYY-MM-DDTHH24:MI")).toBe("%Y-%m-%dT%H:%M");
    expect(pcDateFormat("J")).toBeNull();
  });
});

describe("PowerCenter import", () => {
  const r = load();
  const m = r.mappings[0];
  it("recognises the file", () => expect(looksLikePowerCenter(POWERCENTER_SAMPLE)).toBe(true));
  it("maps every target column and picks the right driver", () => {
    expect(r.tables.map((t) => t.name).sort()).toEqual(["CARRIER_MASTER", "DW_SHIPMENT", "LOAD_PLAN", "SHIPMENT_HDR"]);
    expect(r.reports[0]).toMatchObject({ mapped: 12, total: 12 });
    expect(m).toMatchObject({ driver: "SHIPMENT_HDR", target: "DW_SHIPMENT", load: { mode: "merge", keys: ["SHIPMENT_KEY"] } });
    expect(m.joins).toMatchObject([{ table: "LOAD_PLAN", kind: "inner", on: [{ left: "d::LOAD_ID", right: "LOAD_ID" }] }, { table: "CARRIER_MASTER", kind: "left", on: [{ left: "x:pc1::CARRIER_ID", right: "CARRIER_ID" }] }]);
    expect(m.rows.find((x) => x.target === "ORDER_REF")).toMatchObject({ rule: "upper", source: "d::ORDER_REF" });
    expect(m.rows.find((x) => x.target === "CREATED_AT")).toMatchObject({ rule: "parse_date", arg: "%Y%m%d%H%M%S" });
    expect(m.rows.find((x) => x.target === "SOURCE_SYSTEM")).toMatchObject({ rule: "constant", arg: "TMS" });
  });
  it("gives the same rows PowerCenter would, in DuckDB", async () => {
    const run = await openDuck();
    for (const t of r.tables) await run(duckCreateTable(t));
    for (const [t, v] of Object.entries(ROWS)) await run(`INSERT INTO ${t} VALUES ${v}`);
    const ctx = context(m, r.tables, "snowflake")!;
    const out = (await run(`${previewSQL(m, ctx)} ORDER BY 1`)).rows;
    expect(out.map((x) => [x.SHIPMENT_KEY, x.ORDER_REF, x.STATUS, x.WEIGHT_TONNES, x.MODE_NAME, x.SIZE_BAND, x.CARRIER_NAME, x.SCAC, x.SOURCE_SYSTEM])).toEqual([
      [1, "PO-1", "At pickup", 16, "Truckload", "heavy", "Swift Lines", "SWFT", "TMS"],
      [2, "PO-2", "Delivered", 0, "Part load", "light", "Blue Haul", "BLHL", "TMS"],
      [5, "PO-5", "Departed", 7, "Other", "medium", null, null, "TMS"],
    ]);
    expect(await loadEffect(m, ctx, run)).toMatchObject({ read: 3, insert: 3 });
  });
  it("runs the generated load on real PostgreSQL", async () => {
    const pg = new PGlite();
    const ddl = generateDDL(r.tables, "postgres").replace(/,\n\s+CONSTRAINT fk_[^\n]*?(?=,?\n)/g, "");
    await pg.exec(ddl);
    for (const [t, v] of Object.entries(ROWS)) await pg.exec(`INSERT INTO ${t} VALUES ${v.replace("'not a date'", "NULL")}`);
    await pg.exec(loadSQL(m, context(m, r.tables, "postgres")!, "postgres"));
    const res = await pg.query(`SELECT shipment_key::int AS k, status, size_band, carrier_name FROM dw_shipment ORDER BY 1`);
    expect(res.rows).toEqual([{ k: 1, status: "At pickup", size_band: "heavy", carrier_name: "Swift Lines" }, { k: 2, status: "Delivered", size_band: "light", carrier_name: "Blue Haul" }, { k: 5, status: "Departed", size_band: "medium", carrier_name: null }]);
    await pg.close();
    if (process.env.SQL_OUT) {
      mkdirSync(process.env.SQL_OUT, { recursive: true });
      for (const d of DIALECTS) writeFileSync(`${process.env.SQL_OUT}/${d.id}__pc.sql`, loadSQL(m, context(m, r.tables, d.id)!, d.id));
    }
  });
  it("reports transformations it doesn't read instead of guessing", () => {
    const x = load(POWERCENTER_SAMPLE.replace(/TYPE="Filter"/g, 'TYPE="Aggregator"').replace(/TRANSFORMATION_TYPE="Filter"/g, 'TRANSFORMATION_TYPE="Aggregator"'));
    expect(x.reports[0].mapped).toBe(0);
    expect(x.reports[0].notes[0].text).toMatch(/Aggregator/);
    expect(x.mappings[0].rows.every((y) => !y.source && !y.arg)).toBe(true);
  });
  it("reads an unconnected lookup", () => {
    const x = load(
      POWERCENTER_SAMPLE.replace("'TMS'", ":LKP.LKP_CARRIER(SHIPMENT_ID)").replace('NAME="SCAC" PICTURETEXT="" PORTTYPE="LOOKUP/OUTPUT"', 'NAME="SCAC" PICTURETEXT="" PORTTYPE="LOOKUP/RETURN/OUTPUT"'),
    );
    const row = x.mappings[0].rows.find((y) => y.target === "SOURCE_SYSTEM")!;
    expect(row.rule).toBe("direct");
    expect(row.source).toMatch(/^x:pc\d::SCAC$/);
    expect(x.mappings[0].joins!.length).toBe(3);
  });
  it("rejects files with nothing in them", () => {
    expect(() => load("<POWERMART></POWERMART>")).toThrow(/No folder/);
  });
  it("keeps table links valid", () => {
    const t = structuredClone(r.tables);
    resolveKeys(t);
    expect(t.find((x) => x.name === "SHIPMENT_HDR")!.columns.find((c) => c.name === "LOAD_ID")!.fk).toMatchObject({ table: "LOAD_PLAN", column: "LOAD_ID" });
  });
});
