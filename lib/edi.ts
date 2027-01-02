/** X12 reader: splits an interchange into segments, checks its envelope and turns 204, 210, 214 and 990 into flat tables. */

export interface Segment {
  id: string;
  el: string[]; // el[0] is element 01
  line: number; // 1-based position in the file
}

export interface TxnSet {
  type: string; // ST01
  control: string;
  segments: Segment[]; // ST … SE
  isa: Interchange;
  group: { id: string; sender: string; receiver: string; control: string; version: string };
}

export interface Interchange {
  sender: string;
  receiver: string;
  control: string;
  at: string | null;
  version: string;
  test: boolean;
  componentSep: string;
}

export interface EdiIssue {
  level: "error" | "warn";
  line?: number;
  text: string;
}

export interface EdiFile {
  separators: { element: string; component: string; segment: string };
  interchanges: Interchange[];
  sets: TxnSet[];
  segments: Segment[];
  issues: EdiIssue[];
}

export interface EdiTable {
  name: string;
  description: string;
  columns: { name: string; type: string; comment?: string; pk?: boolean }[];
  rows: Record<string, unknown>[];
}

export const SET_NAMES: Record<string, string> = {
  "204": "Load tender",
  "990": "Response to a load tender",
  "214": "Shipment status",
  "210": "Freight invoice",
  "997": "Functional acknowledgment",
  "211": "Bill of lading",
  "820": "Payment order",
  "850": "Purchase order",
  "856": "Advance ship notice",
  "940": "Warehouse shipping order",
  "945": "Warehouse shipping advice",
  "810": "Invoice",
};

const SEG_NAMES: Record<string, string> = {
  ISA: "Interchange header", GS: "Group header", ST: "Transaction header", SE: "Transaction trailer", GE: "Group trailer", IEA: "Interchange trailer",
  B2: "Load tender, beginning", B2A: "Purpose", B1: "Tender response, beginning", B3: "Invoice, beginning", B10: "Shipment status, beginning", L11: "Reference number", G62: "Date and time",
  MS3: "Interline carrier", AT5: "Handling requirement", NTE: "Note", N1: "Party", N2: "Party, more names", N3: "Street address", N4: "City, state, postcode", G61: "Contact", N7: "Equipment", N7B: "Equipment, more",
  S5: "Stop", LAD: "Lading detail", AT8: "Weight and quantity", L3: "Totals", LX: "Line number", AT7: "Status details", MS1: "Location", MS2: "Equipment or container", C3: "Currency", ITD: "Payment terms", N9: "Reference number",
  L0: "Quantity and weight", L1: "Rate and charges", L5: "Description", L4: "Measurement", L7: "Tariff reference", V9: "Event detail", K1: "Remarks", PLD: "Pallets", R3: "Route", OID: "Order detail", POD: "Proof of delivery", M7: "Seal numbers", H3: "Special handling", SPO: "Shipment purchase order",
};
export const segmentName = (id: string) => SEG_NAMES[id] ?? "Segment";

const EL_NAMES: Record<string, string[]> = {
  ISA: ["Auth qualifier", "Auth info", "Security qualifier", "Security info", "Sender qualifier", "Sender", "Receiver qualifier", "Receiver", "Date", "Time", "Repetition separator", "Version", "Control number", "Acknowledgment requested", "Test or production", "Component separator"],
  GS: ["Group type", "Sender code", "Receiver code", "Date", "Time", "Control number", "Agency", "Version"],
  ST: ["Transaction type", "Control number"], SE: ["Segment count", "Control number"], GE: ["Transaction count", "Control number"], IEA: ["Group count", "Control number"],
  B2: ["Tariff service", "Carrier (SCAC)", "Location code", "Shipment ID", "Weight unit", "Payment method"], B2A: ["Purpose", "Application type"],
  B1: ["Carrier (SCAC)", "Shipment ID", "Date", "Response"],
  B3: ["Shipment qualifier", "Invoice number", "Shipment ID", "Payment method", "Weight unit", "Invoice date", "Net amount due (cents)", "Correction", "Delivery date", "Date qualifier", "Carrier (SCAC)", "Date"],
  B10: ["Carrier reference (PRO)", "Shipment ID", "Carrier (SCAC)"],
  L11: ["Reference", "Reference type", "Description"], N9: ["Reference type", "Reference", "Description"], G62: ["Date type", "Date", "Time type", "Time", "Time zone"],
  N1: ["Role", "Name", "ID type", "ID"], N3: ["Address line 1", "Address line 2"], N4: ["City", "State", "Postcode", "Country"], N7: ["Equipment initial", "Equipment number", "Weight", "Weight type", "Tare", "Weight allowance", "Dunnage", "Volume", "Volume unit", "Ownership", "Equipment type"],
  S5: ["Stop number", "Stop reason", "Weight", "Weight unit", "Units", "Unit type", "Volume", "Volume unit", "Description"],
  L3: ["Weight", "Weight type", "Rate", "Rate type", "Charge (cents)", "Advances", "Prepaid", "Special charge", "Volume", "Volume unit", "Quantity"],
  LX: ["Line number"], AT7: ["Status", "Reason", "Appointment status", "Appointment reason", "Date", "Time", "Time zone"], AT8: ["Weight type", "Weight unit", "Weight", "Lading quantity", "Quantity"],
  MS1: ["City", "State", "Country", "Longitude", "Latitude"], MS2: ["Carrier (SCAC)", "Equipment number", "Equipment type"], MS3: ["Carrier (SCAC)", "Routing", "City", "Mode"],
  C3: ["Currency"], L0: ["Line", "Billed quantity", "Quantity type", "Weight", "Weight type", "Volume", "Volume unit", "Lading quantity", "Packaging"],
  L1: ["Line", "Rate", "Rate type", "Charge (cents)", "Advances", "Prepaid", "Rate combination", "Charge code"], L5: ["Line", "Description", "Commodity code", "Commodity type"], K1: ["Remark", "Remark 2"], NTE: ["Note type", "Note"],
};
export const elementName = (seg: string, i: number) => EL_NAMES[seg]?.[i] ?? `${seg}${String(i + 1).padStart(2, "0")}`;

const STATUS: Record<string, string> = {
  X3: "Arrived at pickup", AF: "Departed pickup", X6: "En route to delivery", X1: "Arrived at delivery", D1: "Unloading complete", CP: "Loading complete", AG: "Estimated delivery", AA: "Pickup appointment", AB: "Delivery appointment", X4: "Arrived at terminal", P1: "Departed terminal", X5: "Arrived at delivery loading dock",
  X2: "Estimated arrival at consignee's dock", SD: "Shipment delayed", A7: "Refused by consignee", AH: "Attempted delivery", CA: "Cancelled", J1: "Delivered to connecting line", OA: "Out-gated", I1: "In-gated", R1: "Received from prior carrier", AV: "Available for delivery", AM: "Loaded on truck", AR: "Arrived at rail ramp",
};
const REASON: Record<string, string> = {
  NS: "Normal status", NA: "Normal appointment", AG: "Consignee related", AM: "Shipper related", AI: "Mechanical breakdown", AO: "Weather or natural disaster", AJ: "Other carrier related", AD: "Customer requested future delivery", AF: "Accident", BG: "Other", AH: "Driver related", AL: "Previous stop", AQ: "Recipient unavailable", A1: "Missed delivery", A2: "Incorrect address", B1: "Consignee closed", BE: "Road conditions",
};
const PURPOSE: Record<string, string> = { "00": "original", "01": "cancellation", "04": "change", "05": "replace", "06": "confirmation" };
const STOP: Record<string, string> = { CL: "complete load", CU: "complete unload", LD: "load", UL: "unload", PL: "part load", PU: "part unload", DR: "drop trailer" };
const ANSWER: Record<string, string> = { A: "accepted", D: "declined", C: "accepted with changes", R: "delete", E: "counter offer" };
const PARTY: Record<string, string> = { SH: "shipper", CN: "consignee", SF: "ship from", ST: "ship to", BT: "bill to", PW: "pickup", PF: "freight bill to", CA: "carrier" };
const CHARGE: Record<string, string> = { "400": "freight", "405": "fuel surcharge", FUE: "fuel surcharge", DET: "detention", "260": "detention", LHS: "linehaul", LUM: "lumper", "SOC": "stop-off charge", TON: "truck order not used" };

export const codeText = (seg: string, i: number, v: string): string | undefined =>
  seg === "AT7" && i === 0 ? STATUS[v] : seg === "AT7" && i === 1 ? REASON[v] : seg === "B2A" && i === 0 ? PURPOSE[v] : seg === "S5" && i === 1 ? STOP[v] : seg === "B1" && i === 3 ? ANSWER[v] : seg === "N1" && i === 0 ? PARTY[v] : seg === "L1" && i === 7 ? CHARGE[v] : seg === "ST" && i === 0 ? SET_NAMES[v] : undefined;

export const looksLikeX12 = (text: string) => /^\s*ISA[^A-Za-z0-9\s]/.test(text.slice(0, 200).replace(/^\uFEFF/, ""));
export const looksLikeEdifact = (text: string) => /^\s*(UNA|UNB\+)/.test(text.slice(0, 200).replace(/^\uFEFF/, ""));

export function parseX12(raw: string): EdiFile {
  const text = raw.replace(/^\uFEFF/, "").replace(/^\s+/, "");
  if (looksLikeEdifact(text)) throw new Error("This is an EDIFACT file. dataloom reads X12 (files that start with ISA).");
  if (!text.startsWith("ISA")) throw new Error("This doesn't look like an X12 file. It should start with an ISA segment.");
  const element = text[3];
  // ISA has 16 fixed elements: the character after ISA16 ends every segment
  let pos = 3;
  for (let i = 0; i < 16; i++) {
    pos = text.indexOf(element, pos);
    if (pos < 0) throw new Error("The ISA segment is cut short: it needs 16 elements.");
    pos++;
  }
  const component = text[pos];
  let segment = text[pos + 1] ?? "~";
  if (segment === "\r") segment = "\n";
  const issues: EdiIssue[] = [];
  const segments: Segment[] = [];
  let line = 0;
  for (const part of text.split(segment)) {
    const s = part.replace(/[\r\n]/g, "").trim();
    if (!s) continue;
    line++;
    const [id, ...el] = s.split(element);
    segments.push({ id: id.trim().toUpperCase(), el: el.map((x) => x), line });
  }

  const interchanges: Interchange[] = [];
  const sets: TxnSet[] = [];
  let isa: Interchange | null = null;
  let group: TxnSet["group"] | null = null;
  let cur: TxnSet | null = null;
  let groupsIn = 0;
  let setsIn = 0;
  const t = (x?: string) => (x ?? "").trim();
  for (const s of segments) {
    const e = (n: number) => t(s.el[n - 1]);
    if (s.id === "ISA") {
      if (isa) issues.push({ level: "error", line: s.line, text: `Interchange ${isa.control} has no IEA trailer.` });
      isa = { sender: e(6), receiver: e(8), control: e(13), at: stamp(e(9), e(10)), version: e(12), test: e(15) === "T", componentSep: component };
      interchanges.push(isa);
      groupsIn = 0;
      if (s.el.length !== 16) issues.push({ level: "error", line: s.line, text: `ISA has ${s.el.length} elements instead of 16.` });
    } else if (s.id === "GS") {
      group = { id: e(1), sender: e(2), receiver: e(3), control: e(6), version: e(8) };
      groupsIn++;
      setsIn = 0;
    } else if (s.id === "ST") {
      if (cur) issues.push({ level: "error", line: s.line, text: `Transaction ${cur.type} ${cur.control} has no SE trailer.` });
      cur = { type: e(1), control: e(2), segments: [s], isa: isa ?? { sender: "", receiver: "", control: "", at: null, version: "", test: false, componentSep: component }, group: group ?? { id: "", sender: "", receiver: "", control: "", version: "" } };
      sets.push(cur);
      setsIn++;
    } else if (s.id === "SE") {
      if (!cur) issues.push({ level: "error", line: s.line, text: "SE trailer without an ST header." });
      else {
        cur.segments.push(s);
        if (Number(e(1)) !== cur.segments.length) issues.push({ level: "error", line: s.line, text: `Transaction ${cur.type} ${cur.control} says it has ${e(1)} segments but has ${cur.segments.length}.` });
        if (e(2) !== cur.control) issues.push({ level: "error", line: s.line, text: `Transaction control numbers don't match: ST ${cur.control}, SE ${e(2)}.` });
        cur = null;
      }
    } else if (s.id === "GE") {
      if (group && Number(e(1)) !== setsIn) issues.push({ level: "error", line: s.line, text: `Group ${group.control} says it has ${e(1)} transactions but has ${setsIn}.` });
      if (group && e(2) !== group.control) issues.push({ level: "error", line: s.line, text: `Group control numbers don't match: GS ${group.control}, GE ${e(2)}.` });
      group = null;
    } else if (s.id === "IEA") {
      if (isa && Number(e(1)) !== groupsIn) issues.push({ level: "error", line: s.line, text: `Interchange ${isa.control} says it has ${e(1)} groups but has ${groupsIn}.` });
      if (isa && e(2) !== isa.control) issues.push({ level: "error", line: s.line, text: `Interchange control numbers don't match: ISA ${isa.control}, IEA ${e(2)}.` });
      isa = null;
    } else if (cur) cur.segments.push(s);
  }
  if (cur) issues.push({ level: "error", text: `Transaction ${cur.type} ${cur.control} has no SE trailer. The file may be cut short.` });
  else if (isa) issues.push({ level: "error", text: `Interchange ${isa.control} has no IEA trailer. The file may be cut short.` });
  const seen = new Map<string, number>();
  for (const i of interchanges) seen.set(i.control, (seen.get(i.control) ?? 0) + 1);
  for (const [c, n] of seen) if (n > 1) issues.push({ level: "warn", text: `Interchange control number ${c} appears ${n} times. The same message may have been sent twice.` });
  const other = [...new Set(sets.map((s) => s.type).filter((x) => !["204", "210", "214", "990"].includes(x)))];
  for (const o of other) issues.push({ level: "warn", text: `${o}${SET_NAMES[o] ? ` (${SET_NAMES[o].toLowerCase()})` : ""} has no flat layout here. Its segments are in the edi_segments table.` });
  for (const s of sets) {
    const need = { "204": "B2", "210": "B3", "214": "B10", "990": "B1" }[s.type];
    if (need && !s.segments.some((x) => x.id === need)) issues.push({ level: "error", line: s.segments[0].line, text: `Transaction ${s.type} ${s.control} has no ${need} segment, so it has no shipment ID.` });
  }
  return { separators: { element, component, segment }, interchanges, sets, segments, issues };
}

/** X12 date (YYMMDD or CCYYMMDD) and time (HHMM[SS]) → "YYYY-MM-DD HH:MM:SS", or null when it isn't a real date. */
function stamp(d: string, tm = ""): string | null {
  const day = date(d);
  if (!day) return null;
  const m = tm.match(/^(\d{2})(\d{2})(\d{2})?/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return `${day} 00:00:00`;
  return `${day} ${m[1]}:${m[2]}:${m[3] && Number(m[3]) < 60 ? m[3] : "00"}`;
}
function date(d: string): string | null {
  const s = d.trim();
  const full = /^\d{6}$/.test(s) ? (Number(s.slice(0, 2)) > 69 ? "19" : "20") + s : s;
  if (!/^\d{8}$/.test(full)) return null;
  const y = +full.slice(0, 4);
  const m = +full.slice(4, 6);
  const day = +full.slice(6, 8);
  const x = new Date(Date.UTC(y, m - 1, day));
  if (y < 1900 || x.getUTCMonth() !== m - 1 || x.getUTCDate() !== day) return null;
  return `${full.slice(0, 4)}-${full.slice(4, 6)}-${full.slice(6, 8)}`;
}
const num = (v: string): number | null => (v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
/** N2 amounts carry two implied decimals: 125050 is 1250.50. An amount that already has a point is left alone. */
const cents = (v: string): number | null => {
  const n = num(v);
  return n === null ? null : v.includes(".") ? n : Math.round(n) / 100;
};

type Col = EdiTable["columns"][number];
const V = "VARCHAR";
const common: Col[] = [
  { name: "isa_control_no", type: V, comment: "ISA13 interchange control number" },
  { name: "st_control_no", type: V, comment: "ST02 transaction control number" },
  { name: "sender_id", type: V, comment: "ISA06 sender" },
  { name: "receiver_id", type: V, comment: "ISA08 receiver" },
  { name: "sent_at", type: "TIMESTAMP", comment: "ISA09 date and ISA10 time" },
];

/** Flat tables for the transaction types in the file. Column names match across files, so files can be loaded into one table. */
export function ediTables(files: EdiFile[]): EdiTable[] {
  const sets = files.flatMap((f) => f.sets);
  const out: EdiTable[] = [];
  const base = (s: TxnSet) => ({ isa_control_no: s.isa.control, st_control_no: s.control, sender_id: s.isa.sender, receiver_id: s.isa.receiver, sent_at: s.isa.at });
  const el = (s: Segment | undefined, n: number) => (s?.el[n - 1] ?? "").trim();
  const str = (v: string) => v || null;
  const of = (type: string) => sets.filter((s) => s.type === type);
  const add = (name: string, description: string, columns: Col[], rows: Record<string, unknown>[]) => rows.length && out.push({ name, description, columns, rows });
  const ref = (segs: Segment[], ...q: string[]) => {
    for (const s of segs) {
      if (s.id === "L11" && q.includes(el(s, 2))) return str(el(s, 1));
      if (s.id === "N9" && q.includes(el(s, 1))) return str(el(s, 2));
    }
    return null;
  };

  // ---- 204 load tender ----
  const loads: Record<string, unknown>[] = [];
  const stops: Record<string, unknown>[] = [];
  for (const s of of("204")) {
    const g = s.segments;
    const first = g.findIndex((x) => x.id === "S5");
    const head = first < 0 ? g : g.slice(0, first);
    const b2 = head.find((x) => x.id === "B2");
    const b2a = head.find((x) => x.id === "B2A");
    const l3 = g.find((x) => x.id === "L3");
    const n7 = head.find((x) => x.id === "N7");
    const ship = str(el(b2, 4));
    const n = g.filter((x) => x.id === "S5").length;
    loads.push({
      shipment_id: ship, ...base(s), scac: str(el(b2, 2)), purpose_code: str(el(b2a, 1)), purpose: PURPOSE[el(b2a, 1)] ?? null, payment_method: str(el(b2, 6)), equipment_no: str(el(n7, 2)), equipment_type: str(el(n7, 11)), stop_count: n,
      weight: num(el(l3, 1)), total_charge: cents(el(l3, 5)), purchase_order: ref(g, "PO"), bill_of_lading: ref(g, "BM", "MB"), note: str(head.filter((x) => x.id === "NTE").map((x) => el(x, 2)).join(" ")),
    });
    let i = first;
    while (i >= 0 && i < g.length) {
      let j = i + 1;
      while (j < g.length && g[j].id !== "S5" && g[j].id !== "L3" && g[j].id !== "SE") j++;
      const part = g.slice(i, j);
      const s5 = part[0];
      if (s5.id !== "S5") break;
      const g62 = part.filter((x) => x.id === "G62");
      const n1 = part.find((x) => x.id === "N1");
      const n4 = part.find((x) => x.id === "N4");
      stops.push({
        shipment_id: ship, stop_no: num(el(s5, 1)), isa_control_no: s.isa.control, st_control_no: s.control, stop_reason_code: str(el(s5, 2)), stop_reason: STOP[el(s5, 2)] ?? null, location_name: str(el(n1, 2)), location_code: str(el(n1, 4)), party_role: PARTY[el(n1, 1)] ?? str(el(n1, 1)),
        address: str(el(part.find((x) => x.id === "N3"), 1)), city: str(el(n4, 1)), state: str(el(n4, 2)), postal_code: str(el(n4, 3)), country: str(el(n4, 4)),
        earliest_at: g62[0] ? stamp(el(g62[0], 2), el(g62[0], 4)) : null, latest_at: g62.length > 1 ? stamp(el(g62[g62.length - 1], 2), el(g62[g62.length - 1], 4)) : null, weight: num(el(s5, 3)), weight_unit: str(el(s5, 4)), units: num(el(s5, 5)), unit_type: str(el(s5, 6)), purchase_order: ref(part, "PO"),
      });
      i = g[j]?.id === "S5" ? j : -1;
    }
  }
  add("edi_204_loads", "Load tenders, one row per 204", [
    { name: "shipment_id", type: V, comment: "B2-04 shipment ID" }, ...common, { name: "scac", type: V, comment: "B2-02 carrier" }, { name: "purpose_code", type: V, comment: "B2A-01" }, { name: "purpose", type: V, comment: "original, change, cancellation or replace" }, { name: "payment_method", type: V, comment: "B2-06" },
    { name: "equipment_no", type: V, comment: "N7-02" }, { name: "equipment_type", type: V, comment: "N7-11" }, { name: "stop_count", type: "INTEGER", comment: "Number of S5 stops" }, { name: "weight", type: "DECIMAL(12,2)", comment: "L3-01" }, { name: "total_charge", type: "DECIMAL(12,2)", comment: "L3-05, two implied decimals" },
    { name: "purchase_order", type: V, comment: "L11 with PO" }, { name: "bill_of_lading", type: V, comment: "L11 with BM or MB" }, { name: "note", type: V, comment: "NTE-02" },
  ], loads);
  add("edi_204_stops", "Load tender stops, one row per S5", [
    { name: "shipment_id", type: V, comment: "B2-04 shipment ID" }, { name: "stop_no", type: "INTEGER", comment: "S5-01" }, common[0], common[1], { name: "stop_reason_code", type: V, comment: "S5-02" }, { name: "stop_reason", type: V, comment: "load, unload, complete load…" }, { name: "location_name", type: V, comment: "N1-02" }, { name: "location_code", type: V, comment: "N1-04" }, { name: "party_role", type: V, comment: "N1-01" },
    { name: "address", type: V, comment: "N3-01" }, { name: "city", type: V, comment: "N4-01" }, { name: "state", type: V, comment: "N4-02" }, { name: "postal_code", type: V, comment: "N4-03" }, { name: "country", type: V, comment: "N4-04" }, { name: "earliest_at", type: "TIMESTAMP", comment: "First G62 of the stop" }, { name: "latest_at", type: "TIMESTAMP", comment: "Last G62 of the stop, when there is more than one" },
    { name: "weight", type: "DECIMAL(12,2)", comment: "S5-03" }, { name: "weight_unit", type: V, comment: "S5-04" }, { name: "units", type: "INTEGER", comment: "S5-05" }, { name: "unit_type", type: V, comment: "S5-06" }, { name: "purchase_order", type: V, comment: "L11 with PO" },
  ], stops);

  // ---- 990 response ----
  add("edi_990_responses", "Tender responses, one row per 990", [
    { name: "shipment_id", type: V, comment: "B1-02 shipment ID" }, ...common, { name: "scac", type: V, comment: "B1-01 carrier" }, { name: "response_date", type: "DATE", comment: "B1-03" }, { name: "response_code", type: V, comment: "B1-04" }, { name: "response", type: V, comment: "accepted or declined" }, { name: "carrier_reference", type: V, comment: "N9 with CN" }, { name: "remark", type: V, comment: "K1-01" },
  ], of("990").map((s) => {
    const b = s.segments.find((x) => x.id === "B1");
    return { shipment_id: str(el(b, 2)), ...base(s), scac: str(el(b, 1)), response_date: date(el(b, 3)), response_code: str(el(b, 4)), response: ANSWER[el(b, 4)] ?? null, carrier_reference: ref(s.segments, "CN", "2I"), remark: str(el(s.segments.find((x) => x.id === "K1"), 1)) };
  }));

  // ---- 214 status ----
  const status: Record<string, unknown>[] = [];
  for (const s of of("214")) {
    const b = s.segments.find((x) => x.id === "B10");
    const g = s.segments;
    let seq = 0;
    g.forEach((x, i) => {
      if (x.id !== "AT7") return;
      seq++;
      let j = i + 1;
      while (j < g.length && !["AT7", "LX", "SE"].includes(g[j].id)) j++;
      const part = g.slice(i, j);
      const ms1 = part.find((y) => y.id === "MS1");
      const ms2 = part.find((y) => y.id === "MS2");
      status.push({
        shipment_id: str(el(b, 2)), status_seq: seq, ...base(s), carrier_reference: str(el(b, 1)), scac: str(el(b, 3)), status_code: x.el[0] || null, status: STATUS[el(x, 1).toUpperCase()] ?? null, reason_code: str(el(x, 2)), reason: REASON[el(x, 2).toUpperCase()] ?? null, appointment_code: str(el(x, 3)),
        status_date: str(el(x, 5)), status_time: str(el(x, 6)), time_zone: str(el(x, 7)), status_at: stamp(el(x, 5), el(x, 6)), city: ms1?.el[0] || null, state: str(el(ms1, 2)), country: str(el(ms1, 3)), equipment_no: str(el(ms2, 2)), purchase_order: ref(g, "PO"),
      });
    });
  }
  add("edi_214_status", "Carrier status messages, one row per AT7", [
    { name: "shipment_id", type: V, comment: "B10-02 shipment ID" }, { name: "status_seq", type: "INTEGER", comment: "Position of the AT7 in its message" }, ...common, { name: "carrier_reference", type: V, comment: "B10-01 PRO number" }, { name: "scac", type: V, comment: "B10-03 carrier" }, { name: "status_code", type: V, comment: "AT7-01, as sent" }, { name: "status", type: V, comment: "AT7-01 in words" }, { name: "reason_code", type: V, comment: "AT7-02" }, { name: "reason", type: V, comment: "AT7-02 in words" }, { name: "appointment_code", type: V, comment: "AT7-03" },
    { name: "status_date", type: V, comment: "AT7-05, as sent" }, { name: "status_time", type: V, comment: "AT7-06, as sent" }, { name: "time_zone", type: V, comment: "AT7-07" }, { name: "status_at", type: "TIMESTAMP", comment: "AT7-05 and AT7-06, empty when the date isn't real" }, { name: "city", type: V, comment: "MS1-01, as sent" }, { name: "state", type: V, comment: "MS1-02" }, { name: "country", type: V, comment: "MS1-03" }, { name: "equipment_no", type: V, comment: "MS2-02" }, { name: "purchase_order", type: V, comment: "L11 with PO" },
  ], status);

  // ---- 210 invoice ----
  const inv: Record<string, unknown>[] = [];
  const charges: Record<string, unknown>[] = [];
  for (const s of of("210")) {
    const g = s.segments;
    const b3 = g.find((x) => x.id === "B3");
    const l3 = g.find((x) => x.id === "L3");
    const party = (...q: string[]) => str(el(g.find((x) => x.id === "N1" && q.includes(el(x, 1))), 2));
    const lines = g.filter((x) => x.id === "L1");
    const sum = lines.reduce((a, x) => a + (cents(el(x, 4)) ?? 0), 0);
    const net = cents(el(b3, 7));
    inv.push({
      invoice_no: str(el(b3, 2)), shipment_id: str(el(b3, 3)), ...base(s), scac: str(el(b3, 11)), payment_method: str(el(b3, 4)), invoice_date: date(el(b3, 6)), delivery_date: date(el(b3, 9)), net_amount: net, currency: str(el(g.find((x) => x.id === "C3"), 1)), bill_to: party("BT", "PF"), shipper: party("SH", "SF"), consignee: party("CN", "ST"), weight: num(el(l3, 1)),
      line_total: lines.length ? Math.round(sum * 100) / 100 : null, purchase_order: ref(g, "PO"), bill_of_lading: ref(g, "BM", "MB"),
    });
    let line = 0;
    let desc = "";
    let wt: number | null = null;
    for (const x of g) {
      if (x.id === "LX") (line = num(el(x, 1)) ?? line + 1), (desc = ""), (wt = null);
      if (x.id === "L5") desc = el(x, 2);
      if (x.id === "L0") wt = num(el(x, 4));
      if (x.id === "L1") charges.push({ invoice_no: str(el(b3, 2)), line_no: line || null, isa_control_no: s.isa.control, charge_code: str(el(x, 8)), charge_type: CHARGE[el(x, 8)] ?? null, description: str(desc), rate: num(el(x, 2)), rate_type: str(el(x, 3)), weight: wt, amount: cents(el(x, 4)) });
    }
    if (net !== null && lines.length && Math.abs(sum - net) > 0.005) files[0]?.issues.push({ level: "warn", line: b3?.line, text: `Invoice ${el(b3, 2)}: the charges add up to ${sum.toFixed(2)} but the invoice says ${net.toFixed(2)}.` });
  }
  add("edi_210_invoices", "Freight invoices, one row per 210", [
    { name: "invoice_no", type: V, comment: "B3-02 invoice number" }, { name: "shipment_id", type: V, comment: "B3-03 shipment ID" }, ...common, { name: "scac", type: V, comment: "B3-11 carrier" }, { name: "payment_method", type: V, comment: "B3-04" }, { name: "invoice_date", type: "DATE", comment: "B3-06" }, { name: "delivery_date", type: "DATE", comment: "B3-09" }, { name: "net_amount", type: "DECIMAL(12,2)", comment: "B3-07, two implied decimals" }, { name: "currency", type: V, comment: "C3-01" },
    { name: "bill_to", type: V, comment: "N1 with BT" }, { name: "shipper", type: V, comment: "N1 with SH" }, { name: "consignee", type: V, comment: "N1 with CN" }, { name: "weight", type: "DECIMAL(12,2)", comment: "L3-01" }, { name: "line_total", type: "DECIMAL(12,2)", comment: "Sum of the L1 charges" }, { name: "purchase_order", type: V, comment: "N9 or L11 with PO" }, { name: "bill_of_lading", type: V, comment: "N9 or L11 with BM" },
  ], inv);
  add("edi_210_charges", "Freight invoice charges, one row per L1", [
    { name: "invoice_no", type: V, comment: "B3-02 invoice number" }, { name: "line_no", type: "INTEGER", comment: "LX-01" }, common[0], { name: "charge_code", type: V, comment: "L1-08" }, { name: "charge_type", type: V, comment: "L1-08 in words" }, { name: "description", type: V, comment: "L5-02" }, { name: "rate", type: "DECIMAL(14,4)", comment: "L1-02" }, { name: "rate_type", type: V, comment: "L1-03" }, { name: "weight", type: "DECIMAL(12,2)", comment: "L0-04" }, { name: "amount", type: "DECIMAL(12,2)", comment: "L1-04, two implied decimals" },
  ], charges);

  // ---- everything else, and the raw view ----
  const width = 16;
  const raw: Record<string, unknown>[] = [];
  for (const s of sets) s.segments.forEach((x, i) => raw.push({ isa_control_no: s.isa.control, set_type: s.type, st_control_no: s.control, position: i + 1, segment: x.id, ...Object.fromEntries(Array.from({ length: width }, (_, k) => [`e${String(k + 1).padStart(2, "0")}`, str((x.el[k] ?? "").trim())])) }));
  add("edi_segments", "Every segment as sent, one row each", [
    common[0], { name: "set_type", type: V, comment: "ST01" }, common[1], { name: "position", type: "INTEGER", comment: "Position in the transaction" }, { name: "segment", type: V, comment: "Segment ID" }, ...Array.from({ length: width }, (_, k) => ({ name: `e${String(k + 1).padStart(2, "0")}`, type: V, comment: `Element ${k + 1}` })),
  ], raw);
  return out;
}

// ---------------- samples ----------------

const envelope = (type: string, group: string, control: number, when: string, sender: string, receiver: string, bodies: string[][]) => {
  const pad = (s: string, n: number) => s.padEnd(n).slice(0, n);
  const c = String(control).padStart(9, "0");
  const out = [`ISA*00*${pad("", 10)}*00*${pad("", 10)}*02*${pad(sender, 15)}*ZZ*${pad(receiver, 15)}*${when.slice(2, 8)}*${when.slice(8, 12)}*U*00401*${c}*0*P*>`, `GS*${group}*${sender}*${receiver}*${when.slice(0, 8)}*${when.slice(8, 12)}*${control}*X*004010`];
  bodies.forEach((b, i) => {
    const st = String(i + 1).padStart(4, "0");
    out.push(`ST*${type}*${st}`, ...b, `SE*${b.length + 2}*${st}`);
  });
  out.push(`GE*${bodies.length}*${control}`, `IEA*1*${c}`);
  return out.join("~\n") + "~\n";
};

const SITES = [
  ["Peenya Plant", "FAC001", "14 Industrial Estate", "Bengaluru", "KA", "560058"],
  ["Sriperumbudur DC", "FAC002", "NH 48 Km 41", "Chennai", "TN", "602105"],
  ["Bhiwandi Cross Dock", "FAC003", "Gala 7 Mankoli", "Mumbai", "MH", "421302"],
  ["Chakan DC", "FAC004", "Plot 22 Phase II", "Pune", "MH", "410501"],
  ["Shamshabad Store Hub", "FAC005", "Airport Road", "Hyderabad", "TG", "501218"],
];
const CARRIERS = ["SWFT", "BLHL", "NSLG", "DLVF"];

function lcg(seedIn: number) {
  let seed = seedIn;
  return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
}
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace(/[-T:]/g, "");

/** Invented messages that tell one story: tendered, answered, tracked and invoiced. Shipment IDs match the Logistics TMS sample. */
export function sampleEdi(type: "204" | "990" | "214" | "210"): string {
  const r = lcg(type === "214" ? 214 : 77);
  const t0 = Date.UTC(2026, 10, 2, 6, 0);
  if (type === "214") {
    const codes = ["X3", "AF", "X6", "X6", "X1", "D1"];
    const cities = ["BENGALURU", "Chennai", "MUMBAI", "Pune ", "Hyderabad", "DELHI"];
    const files: string[] = [];
    for (let i = 0; i < 240; i++) {
      const ship = r() < 0.03 ? 90000 + i : 1 + Math.floor(r() * 600); // a few IDs the TMS has never seen
      let code = codes[Math.floor(r() * codes.length)];
      if (r() < 0.06) code = code.toLowerCase();
      const reason = r() < 0.8 ? "NS" : r() < 0.5 ? "" : "AG";
      const at = ymd(Date.UTC(2026, 10, 1) + Math.floor(r() * 55 * 24 * 60) * 60000);
      const bad = r() < 0.02;
      const scac = CARRIERS[Math.floor(r() * 4)];
      files.push(
        envelope("214", "QM", 100000 + i, at, scac, "DATALOOMTMS", [
          [`B10*PRO${700000 + i}*${ship}*${scac}`, `L11*PO-${400000 + Math.floor(r() * 99999)}*PO`, "LX*1", `AT7*${code}*${reason}***${bad ? "00000000" : at.slice(0, 8)}*${bad ? "0000" : at.slice(8, 12)}*LT`, `MS1*${cities[Math.floor(r() * cities.length)]}**IN`, `MS2*${scac}*TRL${1000 + Math.floor(r() * 8999)}*TL`],
        ]),
      );
    }
    return files.join("");
  }
  const bodies: string[][] = [];
  const n = type === "204" ? 12 : type === "990" ? 12 : 10;
  for (let i = 0; i < n; i++) {
    const ship = 101 + i * 7;
    const scac = CARRIERS[i % 4];
    const a = SITES[i % 5];
    const b = SITES[(i * 2 + 1) % 5 === i % 5 ? (i + 1) % 5 : (i * 2 + 1) % 5];
    const wt = 8000 + Math.floor(r() * 12000);
    const line = 240000 + Math.floor(r() * 400000);
    const fuel = Math.round(line * 0.18);
    const pu = t0 + i * 36 * 3600000;
    if (type === "204")
      bodies.push([
        `B2**${scac}**${ship}**PP`, `B2A*${i === 7 ? "04" : i === 10 ? "01" : "00"}*LT`, `L11*BOL${88000 + i}*BM`, `N7**TRL${5000 + i}*********TL`, ...(i % 4 === 0 ? ["NTE*ZZZ*CALL SITE 1 HOUR BEFORE ARRIVAL"] : []),
        `S5*1*CL*${wt}*K*${20 + i}*PLT`, `L11*PO-${410000 + i * 13}*PO`, `G62*37*${ymd(pu).slice(0, 8)}*I*${ymd(pu).slice(8, 12)}*LT`, `G62*38*${ymd(pu + 7200000).slice(0, 8)}*K*${ymd(pu + 7200000).slice(8, 12)}*LT`, `N1*SF*${a[0].toUpperCase()}*93*${a[1]}`, `N3*${a[2].toUpperCase()}`, `N4*${a[3].toUpperCase()}*${a[4]}*${a[5]}*IN`,
        `S5*2*CU*${wt}*K*${20 + i}*PLT`, `G62*53*${ymd(pu + 86400000).slice(0, 8)}*G*${ymd(pu + 86400000).slice(8, 12)}*LT`, `N1*ST*${b[0].toUpperCase()}*93*${b[1]}`, `N3*${b[2].toUpperCase()}`, `N4*${b[3].toUpperCase()}*${b[4]}*${b[5]}*IN`, `L3*${wt}*G***${line + fuel}`,
      ]);
    else if (type === "990") bodies.push([`B1*${scac}*${ship}*${ymd(pu - 86400000).slice(0, 8)}*${i % 5 === 3 ? "D" : "A"}`, `N9*CN*PRO${700500 + i}`, ...(i % 5 === 3 ? ["K1*NO EQUIPMENT AVAILABLE"] : [])]);
    else
      bodies.push([
        `B3**INV${30000 + i}*${ship}*PP**${ymd(pu + 3 * 86400000).slice(0, 8)}*${line + fuel + (i === 4 ? 7500 : 0)}**${ymd(pu + 86400000).slice(0, 8)}*035*${scac}`, "C3*INR", `N9*BM*BOL${88000 + i}`, `N1*SH*${a[0].toUpperCase()}`, `N1*CN*${b[0].toUpperCase()}`, "N1*BT*DATALOOM FREIGHT AUDIT",
        "LX*1", `L5*1*LINEHAUL`, `L0*1***${wt}*G`, `L1*1*${(line / 100 / (wt / 1000)).toFixed(4)}*PM*${line}****400`, "LX*2", "L5*2*FUEL SURCHARGE", `L1*2***${fuel}****405`, `L3*${wt}*G***${line + fuel}`,
      ]);
  }
  const grp = { "204": "SM", "990": "GF", "210": "IM" }[type];
  return envelope(type, grp, { "204": 200001, "990": 300001, "210": 400001 }[type], ymd(t0), type === "204" ? "DATALOOMTMS" : "CARRIERHUB", type === "204" ? "CARRIERHUB" : "DATALOOMTMS", bodies);
}
