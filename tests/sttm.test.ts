import { describe, expect, it } from "vitest";
import { parseDDL } from "@/lib/ddl";
import { demoMappings } from "@/lib/demo";
import { context, previewSQL, sttmRows, STTM_HEADERS } from "@/lib/mapping";
import { SAMPLE_SCHEMAS } from "@/lib/samples";
import { importSttm, readHeader, readRule } from "@/lib/sttm";
import { readXlsx, sheetTable, writeXlsx } from "@/lib/xlsx";

const tables = parseDDL(SAMPLE_SCHEMAS.find((s) => s.id === "logistics")!.ddl).tables;
let n = 0;
const id = () => `m${++n}`;

describe("mapping sheets", () => {
  it("recognises common headings and refuses ordinary data", () => {
    expect(readHeader(["Target Table", "Target Column", "Source Table", "Source Column", "Transformation Rule"])).toMatchObject({ targetTable: 0, targetColumn: 1, sourceTable: 2, sourceColumn: 3, rule: 4 });
    expect(readHeader(["Src System", "Source Entity", "Source Field Name", "Source Data Type", "Tgt Entity", "Tgt Field Name", "Tgt Data Type", "Mapping Logic", "Comments"])).toMatchObject({ sourceTable: 1, sourceColumn: 2, sourceType: 3, targetTable: 4, targetColumn: 5, targetType: 6, logic: 7, notes: 8 });
    expect(readHeader(["order_id", "customer", "amount"])).toBeNull();
  });
  it("reads rules written in words", () => {
    const r = (rule: string, logic = "", src = true) => readRule(rule, logic, src);
    expect(r("Direct move")).toMatchObject({ rule: "direct", sure: true });
    expect(r("1:1")).toMatchObject({ rule: "direct", sure: true });
    expect(r("Hardcode to 'TMS'", "", false)).toMatchObject({ rule: "constant", arg: "TMS" });
    expect(r("If null then 'NS'")).toMatchObject({ rule: "default", arg: "NS" });
    expect(r("", "NVL(reason_code, 'NS')")).toMatchObject({ rule: "default", arg: "NS" });
    expect(r("Convert to date", "TO_DATE(ev_dt, 'YYYYMMDD HH24:MI:SS')")).toMatchObject({ rule: "parse_date", arg: "%Y%m%d %H:%M:%S" });
    expect(r("Trim and upper case")).toMatchObject({ rule: "upper" });
    expect(r("", "CASE WHEN x = 1 THEN 'a' ELSE 'b' END")).toMatchObject({ rule: "custom", sure: false });
    expect(r("Look up the carrier name in the MDM hub")).toMatchObject({ rule: "direct", sure: false });
  });
  it("round-trips dataloom's own sheet through Excel", () => {
    const [, m] = demoMappings(["a", "b"]);
    const ctx = context(m, tables, "snowflake")!;
    const file = writeXlsx([{ name: "STTM", header: STTM_HEADERS, rows: sttmRows(m, ctx, "snowflake") }]);
    const t = sheetTable(readXlsx(file.slice().buffer as ArrayBuffer)[0], 0);
    const r = importSttm(t.columns, t.rows, tables, "snowflake", id);
    expect(r.newTables).toEqual([]);
    expect(r.reports[0]).toMatchObject({ mapped: 8, total: 8 });
    const back = r.mappings[0];
    expect(back.driver).toBe("shipment_events");
    expect(previewSQL({ ...back, filter: undefined }, context(back, tables, "snowflake")!)).toBe(previewSQL(m, ctx));
  });
  it("creates the tables a sheet describes, and lists what needs a look", () => {
    const r = importSttm(
      ["Target Entity", "Target Attribute", "Target Data Type", "PK", "Source Entity", "Source Attribute", "Source Data Type", "Business Rule"],
      [
        ["DIM_CARRIER", "CARRIER_KEY", "NUMBER(10)", "Y", "TMS_CARRIER", "CARR_ID", "NUMBER(10)", "Direct"],
        [null, "CARRIER_NAME", "VARCHAR(100)", null, null, "CARR_NM", "VARCHAR(80)", "Trim"],
        [null, "REGION", "VARCHAR(20)", null, null, "N/A", null, "Hard code 'APAC'"],
        [null, "RATING", "VARCHAR(5)", null, null, "SCORE", "INTEGER", "Band the score per the carrier policy"],
      ],
      tables, "snowflake", id, "Carrier sheet",
    );
    expect(r.newTables.map((t) => [t.name, t.columns.length])).toEqual([["DIM_CARRIER", 4], ["TMS_CARRIER", 3]]);
    expect(r.newTables[0].columns[0]).toMatchObject({ name: "CARRIER_KEY", pk: true, type: "NUMBER(10)" });
    const m = r.mappings[0];
    expect(m.rows.map((x) => [x.rule, x.source, x.arg])).toEqual([["direct", "d::CARR_ID", ""], ["trim", "d::CARR_NM", ""], ["constant", "", "APAC"], ["direct", "d::SCORE", ""]]);
    expect(r.reports[0].review).toEqual([{ column: "RATING", text: "Rule in words: Band the score per the carrier policy" }]);
    expect(m.rows[3].note).toMatch(/carrier policy/);
  });
  it("says so when a sheet has no mapping", () => {
    expect(() => importSttm(["a", "b"], [["1", "2"]], tables, "snowflake", id)).toThrow(/target column/);
  });
});
