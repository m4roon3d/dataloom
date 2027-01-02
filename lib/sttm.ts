import { categorize } from "./ddl";
import { joinTree, RULES, sourceOptions, type Mapping, type MapRow, type Rule } from "./mapping";
import type { Column, Dialect, Table } from "./types";

/** Turns a source-to-target mapping sheet, from any template, into working mappings. */

export interface SttmColumns {
  targetTable?: number;
  targetColumn: number;
  targetType?: number;
  nullable?: number;
  key?: number;
  sourceTable?: number;
  sourceColumn: number;
  sourceType?: number;
  rule?: number;
  logic?: number;
  notes?: number;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Recognise the sheet's columns by their headings, or null when it isn't a mapping sheet. */
export function readHeader(header: string[]): SttmColumns | null {
  const h = header.map(norm);
  const pick = (...res: RegExp[]) => {
    for (const re of res) {
      const i = h.findIndex((x) => re.test(x));
      if (i >= 0) return i;
    }
    return undefined;
  };
  const T = "(?:target|tgt|trg|destination|dest|to)";
  const S = "(?:source|src|from)";
  const COL = "(?:column|columns|col|field|fields|attribute|attr|element)";
  const TAB = "(?:table|entity|object|file|dataset|model)";
  const targetColumn = pick(new RegExp(`^${T}( ${TAB})? ${COL}( name)?$`), new RegExp(`\\b${T}\\b.*\\b${COL}\\b(?!.*(type|length|desc))`), new RegExp(`^${COL} ${T}$`));
  const sourceColumn = pick(new RegExp(`^${S}( ${TAB})? ${COL}( name)?$`), new RegExp(`\\b${S}\\b.*\\b${COL}\\b(?!.*(type|length|desc))`), new RegExp(`^${COL} ${S}$`));
  if (targetColumn === undefined || sourceColumn === undefined) return null;
  const out: SttmColumns = {
    targetColumn,
    sourceColumn,
    targetTable: pick(new RegExp(`^${T} (?:${TAB})( name)?$`), new RegExp(`^${T}$`)),
    sourceTable: pick(new RegExp(`^${S} (?:${TAB})( name)?$`), new RegExp(`^${S}$`)),
    targetType: pick(new RegExp(`\\b${T}\\b.*\\b(data ?type|type|format)\\b`)),
    sourceType: pick(new RegExp(`\\b${S}\\b.*\\b(data ?type|type|format)\\b`)),
    nullable: pick(/\bnull(able|s)?\b/, /\bmandatory\b|\brequired\b/),
    key: pick(/^(key|pk|pk fk|primary key|key type)$/),
    logic: pick(/\b(logic|expression|sql|formula|derivation)\b/),
    rule: pick(/\b(transformation|transform|mapping)\b.*\b(rule|type)\b/, /^(transformation|transformations|rule|rules|transform)$/),
    notes: pick(/\b(note|notes|comment|comments|remark|remarks)\b/, /\bbusiness rule\b/, /\bdescription\b/),
  };
  // many templates only have a "Business Rule" column
  if (out.rule === undefined && out.logic === undefined) {
    out.rule = pick(/\brules?\b/, /\btransform/);
    if (out.rule === out.notes) out.notes = undefined;
  }
  return out;
}

export interface SttmReport {
  mapping: string;
  target: string;
  mapped: number;
  total: number;
  review: { column: string; text: string }[];
}
export interface SttmResult {
  mappings: Mapping[];
  /** tables the sheet names that the workspace doesn't have */
  newTables: Table[];
  reports: SttmReport[];
}

const clean = (s: string | null | undefined) => (s ?? "").replace(/\u00a0/g, " ").trim();
const ident = (s: string) => clean(s).replace(/^.*\./, "").replace(/["`\[\]]/g, "");
const ORACLE: [RegExp, string][] = [[/yyyy/gi, "%Y"], [/hh24/gi, "%H"], [/hh(12)?/gi, "%I"], [/mi/gi, "%M"], [/(?<=%[HI]:?)mm/g, "%M"], [/mon/gi, "%b"], [/mm/gi, "%m"], [/dd/gi, "%d"], [/ss/gi, "%S"], [/\byy\b/gi, "%y"]];
function dateFormat(s: string): string | null {
  const m = s.match(/'([^']*(?:yy|dd|mm|%)[^']*)'/i)?.[1] ?? s.match(/\b(?:(?:yyyy|yy|mm|mon|dd)[-/. ]?){2,3}(?:[ T]?hh(?:24|12)?:?(?:mi|mm):?(?:ss)?)?/i)?.[0];
  if (!m) return null;
  if (m.includes("%")) return m;
  return ORACLE.reduce((f, [re, to]) => f.replace(re, to), m);
}

const OWN = new Map(RULES.map((r) => [r.label.toLowerCase(), r]));

/** Read a rule written in words or SQL. `sure` is false when a person should look at it. */
export function readRule(ruleText: string, logicText: string, hasSource: boolean, target?: Column): { rule: Rule; arg: string; sure: boolean; sql?: boolean } {
  const rule = clean(ruleText);
  const logic = clean(logicText);
  // dataloom's own sheet: "Default if null (NS)"
  const own = rule.match(/^(.*?)(?:\s*\((.*)\))?$/s);
  const known = own && (OWN.get(own[1].trim().toLowerCase()) ?? OWN.get(rule.toLowerCase()));
  if (known) {
    if (known.id === "custom") return { rule: "custom", arg: logic, sure: !!logic, sql: true };
    return { rule: known.id, arg: known.needsArg ? (own![2] ?? "") : "", sure: true };
  }
  const text = [rule, logic].filter(Boolean).join(" ");
  const t = text.toLowerCase();
  const quoted = text.match(/'([^']*)'|"([^"]*)"|“([^”]*)”/);
  const value = quoted ? (quoted[1] ?? quoted[2] ?? quoted[3]) : text.match(/(?:to|as|with|=|:)\s*([\w.+-]+)\s*$/i)?.[1];
  if (!t || /^(direct( (move|map|mapping|load|copy))?|straight( (move|map|pull|copy))?|as[- ]is|1\s*[:-]\s*1|one[- ]to[- ]one|pass[- ]?through|copy|move|none|n\/?a|no (transformation|change)s?|same)\.?$/.test(t)) return { rule: "direct", arg: "", sure: hasSource || !t };
  const isSql = /\bcase\s+when\b|\bselect\b/i.test(logic || rule) || /^[\s(]*[a-z_]+\s*\([\s\S]*\)\s*$/i.test(logic || rule) || /\|\||\s[+*/]\s/.test(logic || rule);
  const simple = !/\bcase\b/i.test(t);
  if (simple && /\b(to_date|to_timestamp|strptime|parse|convert)\b/.test(t) && dateFormat(text)) return { rule: "parse_date", arg: dateFormat(text)!, sure: true };
  if (simple && target && (target.category === "date" || target.category === "timestamp") && dateFormat(text) && hasSource) return { rule: "parse_date", arg: dateFormat(text)!, sure: true };
  if (simple && hasSource && value !== undefined && /\b(nvl|coalesce|ifnull|isnull)\s*\(|\b(if|when) (null|blank|empty|missing)\b|\bnull\b.*\b(then|to|as)\b|\bdefault\b/.test(t) && !/\b(nvl|coalesce|ifnull|isnull)\s*\([^()]*\(/.test(t)) return { rule: "default", arg: value, sure: true };
  if (!hasSource && value !== undefined && /\b(hard ?-?cod\w*|constant|default\w*|literal|fixed|set to|populate|always)\b/.test(t)) return { rule: "constant", arg: value, sure: true };
  if (!hasSource && /^'[^']*'$|^-?\d+(\.\d+)?$/.test(text)) return { rule: "constant", arg: text.replace(/^'|'$/g, ""), sure: true };
  if (isSql) {
    const flat = (logic || rule).replace(/\s+/g, "").toUpperCase();
    if (/^(TRIM|LTRIM\(RTRIM|RTRIM\(LTRIM)\([\w."]+\)+$/.test(flat) && hasSource) return { rule: "trim", arg: "", sure: true };
    if (/^UPPER\((TRIM\()?[\w."]+\)+$/.test(flat) && hasSource) return { rule: "upper", arg: "", sure: true };
    if (/^LOWER\((TRIM\()?[\w."]+\)+$/.test(flat) && hasSource) return { rule: "lower", arg: "", sure: true };
    return { rule: "custom", arg: logic || rule, sure: false, sql: true };
  }
  if (hasSource && /\bupper( ?case)?\b/.test(t)) return { rule: "upper", arg: "", sure: true };
  if (hasSource && /\blower( ?case)?\b/.test(t)) return { rule: "lower", arg: "", sure: true };
  if (hasSource && /\b(trim|remove (leading|trailing|extra)? ?(spaces|blanks|whitespace))\b/.test(t)) return { rule: "trim", arg: "", sure: true };
  if (hasSource && /^(cast|convert|change)\b.*\b(to|as|type)\b/.test(t)) return { rule: "cast", arg: "", sure: true };
  return { rule: "direct", arg: "", sure: false };
}

export function importSttm(header: string[], rows: (string | null)[][], tables: Table[], dialect: Dialect, newId: () => string, fallbackName = "Imported mapping", now = Date.now()): SttmResult {
  const h = readHeader(header);
  if (!h) throw new Error("This sheet has no target column and source column headings, so it can't be read as a mapping.");
  const at = (r: (string | null)[], i?: number) => (i === undefined ? "" : clean(r[i]));
  const newTables: Table[] = [];
  const known = () => [...tables, ...newTables];
  const findTable = (n: string) => known().find((t) => t.name.toLowerCase() === n.toLowerCase());

  // carry table names down merged or blank cells
  let tt = "";
  let st = "";
  const lines = rows
    .map((r) => {
      tt = ident(at(r, h.targetTable)) || tt;
      const own = ident(at(r, h.sourceTable));
      const sc = ident(at(r, h.sourceColumn));
      const noSource = !sc || /^(n\/?a|none|-|null|constant|\(constant\))$/i.test(sc);
      if (own && !/^(n\/?a|none|-|constant|\(constant\))$/i.test(own)) st = own;
      return { r, target: ident(at(r, h.targetColumn)), table: tt, source: noSource ? "" : sc, sourceTable: noSource ? "" : st };
    })
    .filter((x) => x.target);
  if (!lines.length) throw new Error("The sheet has headings but no mapped columns under them.");

  // without a target table column, pick the workspace table that shares the most column names
  const names = new Set(lines.map((l) => l.target.toLowerCase()));
  const guess = () => [...tables].map((t) => ({ t, n: t.columns.filter((c) => names.has(c.name.toLowerCase())).length })).sort((a, b) => b.n - a.n)[0];
  const byTarget = new Map<string, typeof lines>();
  for (const l of lines) {
    const key = l.table || (guess()?.n ? guess()!.t.name : fallbackName.toLowerCase().replace(/[^a-z0-9_]+/g, "_"));
    byTarget.set(key, [...(byTarget.get(key) ?? []), l]);
  }

  // create tables the sheet describes and the workspace lacks
  const typeOr = (s: string) => (/^[a-z]/i.test(s) ? s.toUpperCase() : "VARCHAR(255)");
  const ensure = (name: string, cols: { name: string; type: string; pk?: boolean; required?: boolean }[]) => {
    const hit = findTable(name);
    if (hit && !newTables.includes(hit)) return;
    const t: Table = hit ?? { name, columns: [], sampleRows: [], source: "ddl", description: "Created from a mapping sheet" };
    for (const c of cols) if (!t.columns.some((x) => x.name.toLowerCase() === c.name.toLowerCase())) t.columns.push({ name: c.name, type: typeOr(c.type), category: categorize(typeOr(c.type)), pk: c.pk || undefined, nullable: !(c.pk || c.required) });
    if (!hit) newTables.push(t);
  };
  for (const [name, ls] of byTarget) {
    ensure(name, ls.map((l) => ({ name: l.target, type: at(l.r, h.targetType), pk: /\b(pk|primary)\b/i.test(at(l.r, h.key)) || (h.key !== undefined && /^(y|yes|x|true)$/i.test(at(l.r, h.key))), required: h.nullable !== undefined && (/mandatory|required/i.test(header[h.nullable]) ? /^(y|yes|true|m)$/i.test(at(l.r, h.nullable)) : /^(n|no|not null|false)$/i.test(at(l.r, h.nullable))) })));
    for (const s of new Set(ls.map((l) => l.sourceTable).filter(Boolean))) ensure(s, ls.filter((l) => l.sourceTable === s).map((l) => ({ name: l.source, type: at(l.r, h.sourceType) })));
  }

  const out: SttmResult = { mappings: [], newTables, reports: [] };
  for (const [name, ls] of byTarget) {
    const target = findTable(name)!;
    const count = new Map<string, number>();
    for (const l of ls) if (l.sourceTable) count.set(l.sourceTable, (count.get(l.sourceTable) ?? 0) + 1);
    const review: SttmReport["review"] = [];
    // the driver is the source that reaches the most other sources, then the one used most
    const srcs = [...count.keys()].map((n) => findTable(n)).filter((t): t is Table => !!t);
    const reach = (t: Table) => joinTree(t, known()).filter((n) => srcs.some((s) => s.name === n.table)).length;
    const driver = [...srcs].sort((a, b) => reach(b) - reach(a) || (count.get(b.name) ?? 0) - (count.get(a.name) ?? 0))[0] ?? known().find((t) => t.name !== target.name) ?? target;
    const nodes = joinTree(driver, known());
    const options = sourceOptions(nodes, known());
    const mrows: MapRow[] = target.columns.map((tc) => {
      const l = ls.find((x) => x.target.toLowerCase() === tc.name.toLowerCase());
      const empty: MapRow = { target: tc.name, source: "", rule: "direct", arg: "", note: "" };
      if (!l) return empty;
      const opt = l.source ? options.find((o) => o.node.table.toLowerCase() === l.sourceTable.toLowerCase() && o.column.name.toLowerCase() === l.source.toLowerCase()) ?? (l.sourceTable ? undefined : options.find((o) => o.column.name.toLowerCase() === l.source.toLowerCase())) : undefined;
      const ruleText = at(l.r, h.rule);
      const logicText = at(l.r, h.logic);
      const notes = at(l.r, h.notes);
      if (l.source && !opt) {
        const t = findTable(l.sourceTable);
        review.push({ column: tc.name, text: !t ? `The source table ${l.sourceTable || "(blank)"} isn't in the workspace.` : !t.columns.some((c) => c.name.toLowerCase() === l.source.toLowerCase()) ? `${l.source} isn't a column of ${t.name}.` : `${t.name} isn't linked to ${driver.name} by a foreign key. Add the join, then pick ${l.source}.` });
      }
      const rr = readRule(ruleText, logicText, !!opt, tc);
      let arg = rr.arg;
      if (rr.rule === "custom") {
        // table.column → alias.column, and the bare source column → {src}
        for (const n of nodes) arg = arg.replace(new RegExp(`\\b${n.table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`, "gi"), `${n.alias}.`);
        if (opt) arg = arg.replace(new RegExp(`(?<![\\w.'"])${l.source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w('"])`, "gi"), "{src}");
      }
      const words = [ruleText, logicText].filter(Boolean).join(". ");
      if (!rr.sure && words) review.push({ column: tc.name, text: rr.rule === "custom" ? "SQL copied from the sheet. Check that it runs." : `Rule in words: ${words}` });
      return { target: tc.name, source: opt?.value ?? "", rule: rr.rule, arg, note: [notes, !rr.sure && rr.rule !== "custom" ? words : ""].filter(Boolean).join(". "), ...(rr.rule === "custom" ? { lang: dialect } : {}) };
    });
    for (const l of ls) if (!target.columns.some((c) => c.name.toLowerCase() === l.target.toLowerCase())) review.push({ column: l.target, text: `${target.name} has no column with this name.` });
    const m: Mapping = { id: newId(), name: byTarget.size > 1 || !fallbackName ? `${driver.name} to ${target.name}` : fallbackName, target: target.name, driver: driver.name, rows: mrows, updatedAt: now, origin: "Mapping sheet" };
    out.mappings.push(m);
    out.reports.push({ mapping: m.name, target: target.name, mapped: mrows.filter((r) => r.source || ((r.rule === "constant" || r.rule === "custom") && r.arg)).length, total: target.columns.length, review });
  }
  return out;
}

