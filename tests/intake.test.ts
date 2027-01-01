import { describe, expect, it } from "vitest";
import { parseDDL } from "@/lib/ddl";
import { parseCsv } from "@/lib/files";
import { shapeStandIns } from "@/lib/mapping";
import { importPowerCenter } from "@/lib/powercenter";
import { POWERCENTER_SAMPLE } from "@/lib/powercenter-sample";
import { importSttm } from "@/lib/sttm";
import { synthesize } from "@/lib/synth";

let n = 0;
const id = () => `i${++n}`;

describe("bringing files in", () => {
  it("reads quoted cells, other separators and line breaks inside a cell", () => {
    expect(parseCsv('\uFEFFa;b\r\n"x;1";"say ""hi"""\r\n"two\nlines";\r\n\r\n')).toEqual([["a", "b"], ["x;1", 'say "hi"'], ["two\nlines", ""]]);
  });

  it("only infers a relationship between columns of the same kind", () => {
    const t = (key: string) => parseDDL(`CREATE TABLE dim_carrier (carrier_id ${key}, name VARCHAR(50)); CREATE TABLE loads (load_id INT PRIMARY KEY, carrier_id BIGINT);`).tables[1].columns[1].fk;
    expect(t("INT PRIMARY KEY")).toMatchObject({ table: "dim_carrier", inferred: true });
    expect(t("VARCHAR(20)")).toBeUndefined();
  });

  it("never makes up text for a number, even when a declared key points at text", () => {
    const { tables } = parseDDL("CREATE TABLE c (code VARCHAR(9) PRIMARY KEY); CREATE TABLE l (id INT PRIMARY KEY, code BIGINT REFERENCES c(code));");
    expect(synthesize(tables).l.every((r) => typeof r.code === "number")).toBe(true);
  });

  it("shapes made-up rows like the mapping says the source looks", () => {
    const sheet = importSttm(
      ["Source Table", "Source Column", "Target Table", "Target Column", "Target Data Type", "Transformation Rule", "Mandatory"],
      [["src", "CD", "dim", "carrier_id", "VARCHAR(20)", "Direct move", "Y"], ["src", "EFF_DT", "dim", "effective_date", "DATE", "Convert to date YYYYMMDD", "N"]],
      [], "snowflake", id,
    );
    shapeStandIns(sheet.mappings, sheet.newTables);
    const rows = synthesize(sheet.newTables).src;
    expect(rows.every((r) => r.CD !== null)).toBe(true);
    expect(rows.every((r) => r.EFF_DT === null || /^20\d{6}$/.test(String(r.EFF_DT)))).toBe(true);

    const pc = importPowerCenter(POWERCENTER_SAMPLE, id);
    shapeStandIns(pc.mappings, pc.tables);
    const hdr = synthesize(pc.tables).SHIPMENT_HDR;
    expect(hdr.every((r) => r.CREATED_TXT === null || /^20\d{12}$/.test(String(r.CREATED_TXT)))).toBe(true);
  });
});
