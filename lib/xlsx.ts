import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/** A small Excel reader and writer. Reads values (not formatting), which is all a data tool needs. */

export type CellType = "n" | "s" | "b" | "d";
export interface Cell {
  v: string;
  t: CellType;
}
export interface Sheet {
  name: string;
  rows: (Cell | null)[][];
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unesc = (s: string) =>
  s.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e] ?? m))).replace(/_x([0-9A-Fa-f]{4})_/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
const attr = (tag: string, name: string) => tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1];
/** Drop namespace prefixes on elements (<x:row> → <row>), which some tools write. */
const plain = (xml: string) => (/<\w+:(worksheet|workbook|sst|styleSheet)\b/.test(xml.slice(0, 2000)) ? xml.replace(/<(\/?)\w+:/g, "<$1") : xml);
const texts = (xml: string) => {
  let out = "";
  for (const m of xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/t>)/g)) out += m[1] ?? "";
  return unesc(out);
};

const colIndex = (ref: string) => {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
};

const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const isDateFormat = (code: string) => /[ymdhs]/i.test(code.replace(/"[^"]*"|\\.|\[(?!h+\]|m+\]|s+\])[^\]]*\]|_.|\*./gi, "").replace(/general/gi, ""));

function serialToIso(n: number, d1904: boolean): string {
  const days = d1904 ? n + 1462 : n;
  if (days < 1) {
    const s = Math.round(days * 86400);
    return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((x) => String(x).padStart(2, "0")).join(":");
  }
  // Excel counts a 29 Feb 1900 that never existed
  const ms = Math.round((days - (days < 60 ? 25568 : 25569)) * 86400) * 1000;
  const iso = new Date(ms).toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
}

export const isXlsx = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b;

export function readXlsx(buf: ArrayBuffer): Sheet[] {
  const bytes = new Uint8Array(buf);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error("This is an old .xls file or a password-protected workbook. Save it as .xlsx without a password and try again.");
  if (!isXlsx(bytes)) throw new Error("This doesn't look like an Excel workbook.");
  const zip = unzipSync(bytes, { filter: (f) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/i.test(f.name) });
  const file = (n: string) => {
    const k = Object.keys(zip).find((x) => x.toLowerCase() === n.toLowerCase());
    return k ? plain(strFromU8(zip[k])) : "";
  };
  const wb = file("xl/workbook.xml");
  if (!wb) throw new Error("This zip file isn't an Excel workbook.");
  const d1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(wb);
  const rels = new Map([...file("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], "Id")!, attr(m[0], "Target")!]));
  const shared = [...file("xl/sharedStrings.xml").matchAll(/<si(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) => texts(m[1] ?? ""));
  const styles = file("xl/styles.xml");
  const custom = new Map([...styles.matchAll(/<numFmt\b[^>]*>/g)].map((m) => [Number(attr(m[0], "numFmtId")), unesc(attr(m[0], "formatCode") ?? "")]));
  const xfs = styles.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/)?.[0] ?? "";
  const dateStyle = [...xfs.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = Number(attr(m[0], "numFmtId") ?? 0);
    return custom.has(id) ? isDateFormat(custom.get(id)!) : BUILTIN_DATES.has(id);
  });

  const out: Sheet[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const target = rels.get(attr(m[0], "r:id") ?? attr(m[0], "id") ?? "") ?? "";
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    const xml = file(path);
    if (!xml) continue; // chart sheets have no cells
    const rows: (Cell | null)[][] = [];
    const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
    let r: RegExpExecArray | null;
    let next = 0;
    while ((r = rowRe.exec(xml))) {
      const at = attr(r[1], "r");
      const ri = at ? Number(at) - 1 : next;
      next = ri + 1;
      const row: (Cell | null)[] = [];
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let c: RegExpExecArray | null;
      let ci = 0;
      while ((c = cellRe.exec(r[2] ?? ""))) {
        const ref = attr(c[1], "r");
        const idx = ref ? colIndex(ref) : ci;
        ci = idx + 1;
        const body = c[2] ?? "";
        const t = attr(c[1], "t");
        const raw = body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/)?.[1];
        let cell: Cell | null = null;
        if (t === "s") cell = raw !== undefined ? { v: shared[Number(raw)] ?? "", t: "s" } : null;
        else if (t === "inlineStr") cell = { v: texts(body), t: "s" };
        else if (t === "str") cell = raw !== undefined ? { v: unesc(raw), t: "s" } : null;
        else if (t === "b") cell = { v: raw === "1" ? "true" : "false", t: "b" };
        else if (t === "d") cell = raw ? { v: raw.replace("T", " ").replace(/Z$/, ""), t: "d" } : null;
        else if (t !== "e" && raw !== undefined && raw !== "") {
          const n = Number(raw);
          if (dateStyle[Number(attr(c[1], "s") ?? 0)] && Number.isFinite(n) && n >= 0) cell = { v: serialToIso(n, d1904), t: "d" };
          else cell = { v: Number.isFinite(n) ? String(Number(n.toPrecision(15))) : raw, t: "n" };
        }
        if (cell && cell.v === "") cell = null;
        while (row.length < idx) row.push(null);
        row[idx] = cell;
      }
      while (rows.length < ri && ri - rows.length < 100000) rows.push([]);
      rows[ri] = row;
    }
    out.push({ name: unesc(attr(m[0], "name") ?? `Sheet${out.length + 1}`), rows });
  }
  if (!out.length) throw new Error("This workbook has no sheets with data.");
  return out;
}

const filled = (r?: (Cell | null)[]) => (r ?? []).filter(Boolean).length;

/** Row that most likely holds the column names: title lines above a table are skipped. */
export function guessHeader(rows: (Cell | null)[][]): number {
  let best = 0;
  let bestScore = -1;
  const limit = Math.min(rows.length, 25);
  const widest = Math.max(1, ...rows.slice(0, 60).map(filled));
  for (let i = 0; i < limit; i++) {
    const r = rows[i] ?? [];
    const n = filled(r);
    if (!n) continue;
    const text = r.filter((c) => c?.t === "s").length / n;
    const unique = new Set(r.filter(Boolean).map((c) => c!.v.trim().toLowerCase())).size / n;
    const below = filled(rows[i + 1]);
    const score = (n / widest) * 3 + text * 2 + unique + (below >= n * 0.5 ? 1 : 0) - i * 0.05;
    if (score > bestScore + 0.001) (best = i), (bestScore = score);
  }
  return best;
}

export interface SheetTable {
  columns: string[];
  rows: (string | null)[][];
  /** columns that must stay text, such as codes with leading zeros */
  text: string[];
}

export function sheetTable(s: Sheet, header: number): SheetTable {
  const body = s.rows.slice(header + 1).filter((r) => filled(r));
  const width = Math.max(filled(s.rows[header]) ? (s.rows[header]?.length ?? 0) : 0, 0);
  const used = Array.from({ length: Math.max(width, ...body.slice(0, 5000).map((r) => r.length), 0) }, (_, i) => i).filter((i) => s.rows[header]?.[i] || body.some((r) => r[i]));
  const names: string[] = [];
  for (const i of used) {
    const base = (s.rows[header]?.[i]?.v ?? "").replace(/\s+/g, " ").trim() || `column_${i + 1}`;
    let n = base;
    for (let k = 2; names.some((x) => x.toLowerCase() === n.toLowerCase()); k++) n = `${base}_${k}`;
    names.push(n);
  }
  const text = used.map((i, k) => (body.some((r) => r[i]?.t === "s" && /^[\s\d.,:/+-]+$/.test(r[i]!.v)) ? names[k] : "")).filter(Boolean);
  return { columns: names, rows: body.map((r) => used.map((i) => r[i]?.v ?? null)), text };
}

// ---------------- writing ----------------

const esc = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const colName = (i: number): string => (i >= 26 ? colName(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));
const sheetName = (s: string, used: Set<string>) => {
  const base = s.replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 28) || "Sheet";
  let n = base;
  for (let k = 2; used.has(n.toLowerCase()); k++) n = `${base} ${k}`;
  used.add(n.toLowerCase());
  return n;
};

/** Write sheets with a styled header row, frozen panes, filters and sensible column widths. */
export function writeXlsx(sheets: { name: string; header: string[]; rows: (string | number | null)[][] }[]): Uint8Array {
  const used = new Set<string>();
  const names = sheets.map((s) => sheetName(s.name, used));
  const files: Record<string, Uint8Array> = {};
  const put = (n: string, x: string) => (files[n] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${x}`));
  put("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`);
  put("_rels/.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  put("xl/workbook.xml", `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`);
  put("xl/_rels/workbook.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  put("xl/styles.xml", `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF17392E"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>`);
  sheets.forEach((s, i) => {
    const cell = (v: string | number | null, r: number, c: number, st: number) => (v === null || v === "" ? "" : typeof v === "number" ? `<c r="${colName(c)}${r}" s="${st}"><v>${v}</v></c>` : `<c r="${colName(c)}${r}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`);
    const widths = s.header.map((h, c) => Math.min(52, Math.max(10, h.length + 4, ...s.rows.slice(0, 300).map((r) => String(r[c] ?? "").length + 2))));
    const last = `${colName(Math.max(0, s.header.length - 1))}${s.rows.length + 1}`;
    put(
      `xl/worksheets/sheet${i + 1}.xml`,
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"${i === 0 ? ' tabSelected="1"' : ""}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData><row r="1" ht="20" customHeight="1">${s.header.map((h, c) => cell(h, 1, c, 1)).join("")}</row>${s.rows.map((r, ri) => `<row r="${ri + 2}">${r.map((v, c) => cell(v, ri + 2, c, 2)).join("")}</row>`).join("")}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`,
    );
  });
  return zipSync(files);
}
