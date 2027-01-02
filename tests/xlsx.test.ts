import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { guessHeader, readXlsx, sheetTable, writeXlsx } from "@/lib/xlsx";

const load = (p: string) => {
  const b = readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

describe("Excel reader", () => {
  const sheets = readXlsx(load("tests/fixtures/orders.xlsx"));
  it("lists sheets in order", () => expect(sheets.map((s) => s.name)).toEqual(["Orders & more", "Codes"]));
  it("skips title rows and blank rows", () => {
    expect(guessHeader(sheets[0].rows)).toBe(3);
    const t = sheetTable(sheets[0], 3);
    expect(t.columns).toEqual(["Order ID", "Postcode", "Ordered at", "Ship date", "Amount", "Paid", "Customer name", "Order ID_2"]);
    expect(t.rows.length).toBe(3);
    expect(t.rows[0]).toEqual(["1", "00123", "2026-11-02 14:30:00", "2026-11-04", "1250.5", "true", "Asha <Rao> & co", "9"]);
    expect(t.rows[1].slice(0, 7)).toEqual(["2", "04567", "2026-11-03", "1999-12-31", "0.3", "false", null]);
    expect(t.rows[2][3]).toBe("1900-01-15");
  });
  it("keeps codes with leading zeros as text", () => expect(sheetTable(sheets[0], 3).text).toEqual(["Postcode"]));
  it("reads back what it writes", () => {
    const out = writeXlsx([{ name: "A/B: map", header: ["Column", "Logic"], rows: [["a & b", "CASE WHEN x < 1 THEN 'y' END"], ["n", 12.5], ["empty", null]] }]);
    const [s] = readXlsx(out.slice().buffer as ArrayBuffer);
    expect(s.name).toBe("A B  map");
    const t = sheetTable(s, 0);
    expect(t.rows).toEqual([["a & b", "CASE WHEN x < 1 THEN 'y' END"], ["n", "12.5"], ["empty", null]]);
  });
  it("explains files it can't open", () => {
    expect(() => readXlsx(new Uint8Array([0xd0, 0xcf, 1, 2]).buffer)).toThrow(/\.xls|password/);
    expect(() => readXlsx(new Uint8Array([1, 2, 3, 4]).buffer)).toThrow(/Excel/);
  });
});
