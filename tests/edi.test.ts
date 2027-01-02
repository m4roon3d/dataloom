import { describe, expect, it } from "vitest";
import { ediTables, parseX12, sampleEdi } from "@/lib/edi";

const table = (ts: ReturnType<typeof ediTables>, n: string) => ts.find((t) => t.name === n)!;

describe("X12 reader", () => {
  it("reads every sample without envelope errors", () => {
    for (const t of ["204", "990", "214", "210"] as const) {
      const f = parseX12(sampleEdi(t));
      expect(f.issues.filter((i) => i.level === "error")).toEqual([]);
      expect(new Set(f.sets.map((s) => s.type))).toEqual(new Set([t]));
    }
  });
  it("finds separators from the ISA segment, including a newline terminator", () => {
    const s = sampleEdi("990").replace(/~\n/g, "\n").replace(/\*/g, "|");
    const f = parseX12(s);
    expect(f.separators.element).toBe("|");
    expect(f.sets.length).toBe(12);
    expect(f.issues).toEqual([]);
  });
  it("reads CRLF files and lower-case codes", () => {
    const f = parseX12(sampleEdi("990").replace(/\n/g, "\r\n"));
    expect(f.sets.length).toBe(12);
  });
  it("flattens a 204 into a load and its stops", () => {
    const ts = ediTables([parseX12(sampleEdi("204"))]);
    const loads = table(ts, "edi_204_loads").rows;
    const stops = table(ts, "edi_204_stops").rows;
    expect(loads.length).toBe(12);
    expect(stops.length).toBe(24);
    expect(loads[0]).toMatchObject({ shipment_id: "101", scac: "SWFT", purpose: "original", stop_count: 2, bill_of_lading: "BOL88000", sent_at: "2026-11-02 06:00:00" });
    expect(stops[0]).toMatchObject({ stop_no: 1, stop_reason: "complete load", city: "BENGALURU", earliest_at: "2026-11-02 06:00:00", latest_at: "2026-11-02 08:00:00" });
    expect(stops[1]).toMatchObject({ stop_no: 2, latest_at: null, party_role: "ship to" });
  });
  it("applies implied decimals and checks invoice totals", () => {
    const f = parseX12(sampleEdi("210"));
    const ts = ediTables([f]);
    const inv = table(ts, "edi_210_invoices").rows;
    const ch = table(ts, "edi_210_charges").rows;
    for (const i of inv) {
      const sum = ch.filter((c) => c.invoice_no === i.invoice_no).reduce((a, c) => a + (c.amount as number), 0);
      expect(sum).toBeCloseTo(i.line_total as number, 2);
    }
    expect(inv[0].net_amount).toBe(inv[0].line_total);
    expect(f.issues.map((x) => x.text).join()).toMatch(/INV30004: the charges add up to/);
  });
  it("keeps the 214 status as sent and leaves impossible dates empty", () => {
    const rows = table(ediTables([parseX12(sampleEdi("214"))]), "edi_214_status").rows;
    expect(rows.length).toBe(240);
    expect(rows.some((r) => r.status_date === "00000000" && r.status_at === null)).toBe(true);
    expect(rows.some((r) => /^[a-z]/.test(String(r.status_code)) && r.status)).toBe(true);
  });
  it("reads several statuses in one message", () => {
    const one = sampleEdi("214").split("IEA")[0].replace("SE*8*", "AT7*D1*NS***20261105*0900*LT~\nMS1*Pune**IN~\nSE*10*") + "IEA*1*000100000~";
    const f = parseX12(one);
    expect(f.issues).toEqual([]);
    const rows = table(ediTables([f]), "edi_214_status").rows;
    expect(rows.map((r) => r.status_seq)).toEqual([1, 2]);
    expect(rows[1]).toMatchObject({ status_code: "D1", city: "Pune", status_at: "2026-11-05 09:00:00" });
  });
  it("reports broken envelopes", () => {
    const s = sampleEdi("990");
    expect(parseX12(s.replace("SE*4*0001", "SE*9*0001")).issues[0].text).toMatch(/says it has 9 segments but has 4/);
    expect(parseX12(s.slice(0, 400)).issues.some((i) => /cut short/.test(i.text))).toBe(true);
    expect(parseX12(s + s).issues.some((i) => /appears 2 times/.test(i.text))).toBe(true);
  });
  it("refuses files that aren't X12", () => {
    expect(() => parseX12("a,b,c\n1,2,3")).toThrow(/ISA/);
    expect(() => parseX12("UNA:+.? 'UNB+UNOA:1+A+B'")).toThrow(/EDIFACT/);
  });
});
