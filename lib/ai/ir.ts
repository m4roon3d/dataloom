import { enumFromComment } from "../synth";
import type { Column, Table } from "../types";

/** A small, schema-aware intermediate representation of an analytics question. */

export type Grain = "day" | "week" | "month" | "quarter" | "year";
export type AggFn = "count" | "count_distinct" | "sum" | "avg" | "min" | "max";

export interface ColRef {
  alias: string;
  table: Table;
  col: Column;
}

export type Dim = { kind: "col"; ref: ColRef; as: string } | { kind: "time"; ref: ColRef; grain: Grain; as: string };

export interface Metric {
  fn: AggFn;
  ref?: ColRef;
  as: string;
}

export type Filter =
  | { kind: "since"; ref: ColRef; n: number; unit: Grain }
  | { kind: "year"; ref: ColRef; year: number }
  | { kind: "this"; ref: ColRef; unit: Grain }
  | { kind: "eq"; ref: ColRef; value: string }
  | { kind: "in"; ref: ColRef; values: string[] };

export interface Join {
  table: Table;
  alias: string;
  left: ColRef; // child fk column
  right: ColRef; // parent key
}

export type Pattern = "basic" | "running_total" | "mom_growth" | "top_per_group" | "cohort" | "duplicates" | "anti_join" | "listing";

export interface QueryIR {
  base: Table;
  baseAlias: string;
  joins: Join[];
  dims: Dim[];
  metrics: Metric[];
  filters: Filter[];
  order: { expr: string; desc: boolean } | null;
  limit: number | null;
  pattern: Pattern;
  assumptions: string[];
  name: string; // suggested model name
  /** for anti_join / cohort / top_per_group */
  extra?: { parent?: Table; child?: Table; childFk?: Column; groupDim?: Dim; perN?: number; entityCol?: ColRef };
}

const STOP = new Set(["the", "a", "an", "of", "for", "and", "or", "in", "on", "with", "to", "me", "show", "give", "list", "get", "find", "what", "which", "who", "is", "are", "was", "were", "by", "per", "each", "from", "all", "how", "many", "much", "please", "query", "sql", "write", "that", "this", "their", "them", "have", "has", "did", "do", "does", "over", "last", "top", "than", "more", "less", "between", "build", "create", "make", "model", "pipeline", "table", "tables", "etl", "dbt", "pyspark", "data"]);

export const singular = (w: string) => (w.endsWith("ies") ? w.slice(0, -3) + "y" : w.endsWith("sses") ? w.slice(0, -2) : w.endsWith("ses") || w.endsWith("xes") ? w.slice(0, -2) : w.endsWith("s") && !w.endsWith("ss") && w.length > 3 ? w.slice(0, -1) : w);

export function tokens(s: string): string[] {
  return s.toLowerCase().replace(/[^a-z0-9_\s-]/g, " ").split(/[\s-]+/).filter(Boolean);
}

const tableStem = (t: Table) => t.name.toLowerCase().replace(/^(dim|fact|fct|stg|raw|src|d|f)_/, "");
const colWords = (c: Column) => c.name.toLowerCase().split("_").map(singular);

const SYN: Record<string, string[]> = {
  revenue: ["amount", "revenue", "total", "sales", "price", "mrr", "value", "gmv"],
  sales: ["amount", "revenue", "sales", "total"],
  spend: ["amount", "spend", "total", "cost"],
  gmv: ["amount", "gmv", "total"],
  mrr: ["mrr", "amount"],
  money: ["amount", "balance"],
  volume: ["amount", "quantity"],
  units: ["quantity", "units"],
  customer: ["customer"],
  client: ["customer", "account"],
  user: ["user"],
  signup: ["signup", "user"],
  merchant: ["merchant"],
  product: ["product"],
  item: ["product", "item"],
  balance: ["balance"],
  plan: ["plan"],
  channel: ["channel"],
};

/** Tables reachable from `from` by following foreign keys child → parent. */
export function reachable(from: Table, tables: Table[], maxDepth = 3) {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const out: { table: Table; path: { child: Table; fk: Column; parent: Table }[] }[] = [{ table: from, path: [] }];
  const seen = new Set([from.name]);
  let frontier = [out[0]];
  for (let d = 0; d < maxDepth; d++) {
    const next: typeof out = [];
    for (const node of frontier) {
      for (const c of node.table.columns) {
        if (!c.fk) continue;
        const parent = byName.get(c.fk.table);
        if (!parent || seen.has(parent.name)) continue;
        seen.add(parent.name);
        const n = { table: parent, path: [...node.path, { child: node.table, fk: c, parent }] };
        out.push(n);
        next.push(n);
      }
    }
    frontier = next;
  }
  return out;
}

export function knownValues(t: Table, c: Column): string[] {
  const e = enumFromComment(c.comment);
  if (e) return e;
  const vals = new Set<string>();
  for (const r of t.sampleRows) if (r[c.name] !== null && r[c.name] !== undefined) vals.add(String(r[c.name]));
  return [...vals];
}

const COUNTRY: Record<string, string> = { india: "IN", indian: "IN", usa: "US", us: "US", america: "US", american: "US", uk: "GB", britain: "GB", germany: "DE", german: "DE", singapore: "SG", uae: "AE", dubai: "AE", australia: "AU", canada: "CA", france: "FR", japan: "JP", brazil: "BR", netherlands: "NL" };
const GRAIN_WORDS: Record<string, Grain> = { day: "day", daily: "day", date: "day", week: "week", weekly: "week", month: "month", monthly: "month", quarter: "quarter", quarterly: "quarter", year: "year", yearly: "year", annual: "year", annually: "year" };
const NUM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twenty: 20, fifty: 50, hundred: 100 };

function isLabel(c: Column) {
  return c.category === "string" && /name|title|label|email|code/.test(c.name.toLowerCase());
}

export function mainDate(t: Table): Column | undefined {
  const dates = t.columns.filter((c) => c.category === "date" || c.category === "timestamp");
  return (
    dates.find((c) => c.fk && /date/.test(c.name)) ||
    dates.find((c) => /^(order|event|txn|transaction|posted|created|signup|started)_?(date|at)$/.test(c.name.toLowerCase())) ||
    dates.find((c) => /date|_at$/.test(c.name.toLowerCase()) && !/cancel|end|last|updated/.test(c.name.toLowerCase())) ||
    dates[0]
  );
}

function moneyCol(t: Table): Column | undefined {
  const nums = t.columns.filter((c) => c.category === "number" && !c.pk && !c.fk);
  return nums.find((c) => /amount|revenue|sales|total|mrr|value|price|balance/.test(c.name.toLowerCase())) || nums.find((c) => !/qty|quantity|year|month|score|id$/.test(c.name.toLowerCase())) || nums[0];
}

export function buildIR(prompt: string, tables: Table[]): QueryIR {
  const p = prompt.toLowerCase();
  const toks = tokens(prompt);
  const stoks = toks.map(singular);
  const sset = new Set(stoks);
  const assumptions: string[] = [];

  // ---------- pick the base table ----------
  const facts = tables.filter((t) => t.columns.some((c) => c.fk));
  const scoreTable = (t: Table) => {
    let s = 0;
    const stem = singular(tableStem(t));
    const stemParts = stem.split("_").map(singular);
    if (sset.has(stem) || stemParts.every((w) => sset.has(w))) s += 5;
    else if (stemParts.some((w) => sset.has(w) && !STOP.has(w))) s += 2;
    for (const c of t.columns) {
      if (colWords(c).some((w) => sset.has(w) && !STOP.has(w) && w !== "id")) s += 0.6;
    }
    for (const w of stoks) for (const syn of SYN[w] ?? []) if (t.columns.some((c) => c.name.toLowerCase().includes(syn) && c.category === "number")) s += 1.5;
    if (facts.includes(t)) s += 0.5;
    for (const c of t.columns) {
      if (c.category !== "string" || c.pk) continue;
      for (const v of knownValues(t, c)) if (v.length > 2 && sset.has(singular(v.toLowerCase()))) s += 6;
    }
    return s;
  };
  const wantsMoney = /revenue|sales|spend|gmv|amount|value|mrr|balance|volume|sum|total|average|avg|mean|aov/.test(p);
  let ranked = [...tables].sort((a, b) => scoreTable(b) - scoreTable(a));
  if (/(never|without|no |haven't|have not|didn't|did not|inactive)/.test(p)) {
    // anti-join: the entity table is the "parent", the activity table is the child
  }
  let base = ranked[0];
  if (wantsMoney && !moneyCol(base)) base = ranked.find((t) => moneyCol(t)) ?? base;
  // prefer the fact table when the best match is a dimension that a fact references
  const factRef = facts.find((f) => f !== base && f.columns.some((c) => c.fk?.table === base.name) && scoreTable(f) >= scoreTable(base) - 3);
  if (factRef && (/by |per |each|count|how many|number of|total|sum|revenue|average/.test(p)) && !new RegExp(`\\b${singular(tableStem(base))}s? (with|that|who)`).test(p)) {
    if (stoks.some((w) => tableStem(factRef).includes(w)) || wantsMoney || /how many|number of|count/.test(p)) base = factRef;
  }

  const activeEnt = p.match(/\b(?:active|engaged)\s+(\w+)/)?.[1];
  if (activeEnt) {
    const entT = tables.find((t) => singular(tableStem(t)) === singular(activeEnt));
    const act = entT && facts.find((f) => f !== entT && f.columns.some((c) => c.fk?.table === entT.name) && mainDate(f));
    if (act) base = act;
  }
  const topBy = p.match(/\b(?:top|bottom|best|worst|highest|lowest)\s+(?:(\d+|\w+)\s+)?([a-z_]+)\s+by\s+([a-z_ ]+?)(?=\s+(?:in|for|over|during|last|this|since|from|where|who|with)\b|[,.;]|$)/);
  const aliasOf = (t: Table) => {
    const stem = tableStem(t);
    const a = stem.split("_").map((w) => w[0]).join("").slice(0, 3) || "t";
    return a;
  };
  const used = new Set<string>();
  const mkAlias = (t: Table) => {
    let a = aliasOf(t);
    let i = 2;
    while (used.has(a)) a = aliasOf(t) + i++;
    used.add(a);
    return a;
  };
  const baseAlias = mkAlias(base);
  const reach = reachable(base, tables);
  const joins: Join[] = [];
  const aliasFor = new Map<string, string>([[base.name, baseAlias]]);
  const ensureJoin = (t: Table): string => {
    if (aliasFor.has(t.name)) return aliasFor.get(t.name)!;
    const node = reach.find((r) => r.table.name === t.name);
    if (!node) return baseAlias;
    for (const step of node.path) {
      if (aliasFor.has(step.parent.name)) continue;
      const childAlias = aliasFor.get(step.child.name)!;
      const pa = mkAlias(step.parent);
      aliasFor.set(step.parent.name, pa);
      const pcol = step.parent.columns.find((c) => c.name === step.fk.fk!.column) ?? step.parent.columns[0];
      joins.push({ table: step.parent, alias: pa, left: { alias: childAlias, table: step.child, col: step.fk }, right: { alias: pa, table: step.parent, col: pcol } });
    }
    return aliasFor.get(t.name)!;
  };
  const ref = (t: Table, c: Column): ColRef => ({ alias: ensureJoin(t), table: t, col: c });

  /** find the best column for a phrase among the base + reachable tables */
  const findCol = (phrase: string, pred: (c: Column) => boolean = () => true): ColRef | null => {
    const ws = tokens(phrase).map(singular).filter((w) => !STOP.has(w));
    if (!ws.length) return null;
    let best: { r: { table: Table }; c: Column; s: number } | null = null;
    for (const r of reach) {
      for (const c of r.table.columns) {
        if (!pred(c)) continue;
        const cw = colWords(c);
        let s = 0;
        if (cw.includes(ws[ws.length - 1])) s += 4;
        const cmt = c.comment ? tokens(c.comment).map(singular) : [];
        for (const w of ws) if (cmt.includes(w) && w.length > 3) s += 1.2;
        for (const w of ws) {
          if (cw.includes(w)) s += 3;
          else if (c.name.toLowerCase().includes(w) && w.length > 2) s += 1.5;
          if (singular(tableStem(r.table)) === w || tableStem(r.table).split("_").map(singular).includes(w)) s += isLabel(c) ? 2.5 : c.pk ? 0.5 : 0.2;
          for (const syn of SYN[w] ?? []) if (c.name.toLowerCase().includes(syn)) s += 1;
        }
        if (s === 0) continue;
        if (c.pk || c.fk) s -= 0.8;
        if (r.table !== base) s -= 0.3 * (reach.find((x) => x.table === r.table)?.path.length ?? 0);
        if (!best || s > best.s) best = { r, c, s };
      }
    }
    return best ? ref(best.r.table, best.c) : null;
  };

  // ---------- time column ----------
  const dateCol = mainDate(base) ?? reach.map((r) => mainDate(r.table)).find(Boolean);
  const dateTable = dateCol ? (base.columns.includes(dateCol) ? base : reach.find((r) => r.table.columns.includes(dateCol))!.table) : null;
  const dateRef = () => (dateCol && dateTable ? ref(dateTable, dateCol) : null);

  // ---------- metrics ----------
  const metrics: Metric[] = [];
  const mcol = (words: string) => findCol(words, (c) => c.category === "number" && !c.pk && !c.fk);
  const addMetric = (fn: AggFn, r?: ColRef | null, as?: string) => {
    const nm = as ?? (fn === "count" ? `${singular(tableStem(base))}_count` : fn === "count_distinct" ? `unique_${r!.col.name.replace(/_id$/, "")}s` : `${fn === "sum" ? "total" : fn}_${fn === "sum" ? r!.col.name.replace(/^total_/i, "") : r!.col.name}`);
    if (!metrics.some((m) => m.as === nm)) metrics.push({ fn, ref: r ?? undefined, as: nm });
  };
  const after = (re: RegExp) => p.match(re)?.[1] ?? "";
  if (/average|avg|mean|aov/.test(p)) {
    const r = (/aov|order value|basket/.test(p) && moneyCol(base) ? ref(base, moneyCol(base)!) : null) ?? mcol(after(/(?:average|avg|mean)\s+([\w ]+?)(?:\s+(?:by|per|for|in|over|across|of)\b|$)/)) ?? (moneyCol(base) ? ref(base, moneyCol(base)!) : null);
    if (r) addMetric("avg", r, /aov|order value/.test(p) ? "avg_order_value" : undefined);
  }
  if (/(total|sum|revenue|sales|spend|gmv|mrr|volume)/.test(p) && !metrics.length) {
    const phrase = after(/(?:total|sum of|sum)\s+([\w ]+?)(?:\s+(?:by|per|for|in|over|across)\b|$)/) || (p.match(/revenue|sales|spend|gmv|mrr|volume|balance/)?.[0] ?? "");
    // "total amount" should find total_amount before any other amount
    const r = (/\btotal\b/.test(p) && phrase ? mcol(`total ${phrase}`) : null) ?? mcol(phrase) ?? (moneyCol(base) ? ref(base, moneyCol(base)!) : null);
    if (r) addMetric("sum", r, /revenue/.test(p) ? "total_revenue" : undefined);
  }
  if (/\b(max|maximum|largest|biggest)\b/.test(p)) {
    const r = mcol(after(/(?:max|maximum|largest|biggest)\s+([\w ]+?)(?:\s+(?:by|per|for|in)\b|$)/)) ?? (moneyCol(base) ? ref(base, moneyCol(base)!) : null);
    if (r) addMetric("max", r);
  }
  const uniq = p.match(/(?:unique|distinct|active)\s+(\w+)/);
  if (uniq && !/active\s+(subscription|account)s?\s+(by|per)/.test(p)) {
    const ent = singular(uniq[1]);
    const r = findCol(ent + " id", (c) => !!(c.fk || c.pk) && c.name.toLowerCase().includes(ent));
    if (r && (r.table === base || r.col.pk === false)) addMetric("count_distinct", r.table === base ? r : ref(base, base.columns.find((c) => c.fk?.table === r.table.name) ?? r.col), `unique_${ent}s`);
  }
  if (/(how many|number of|count|# of|volume of)/.test(p)) {
    if (!metrics.some((m) => m.fn === "count_distinct") || /how many|number of|count/.test(p.replace(/unique|distinct/, ""))) {
      const ent = p.match(/(?:how many|number of|count of|count)\s+(\w+)/)?.[1];
      if (!ent || !/unique|distinct/.test(p)) addMetric("count", null, `${singular(ent && !STOP.has(ent) ? ent.replace(/[^a-z_]/g, "") : tableStem(base))}_count`);
    }
  }

  // ---------- dimensions ----------
  const dims: Dim[] = [];
  let pDims = p;
  if (topBy && !/\b(per|for each|in each|within)\b/.test(p)) {
    const [, , ent, by] = topBy;
    const entTable = reach.find((r) => singular(tableStem(r.table)) === singular(ent));
    let er: ColRef | null = null;
    if (entTable) er = ref(entTable.table, entTable.table.columns.find(isLabel) ?? entTable.table.columns.find((c) => c.pk) ?? entTable.table.columns[0]);
    er = er ?? findCol(ent, (c) => c.category === "string");
    if (er) {
      dims.push({ kind: "col", ref: er, as: er.col.name });
      if (/count|number|orders|events|transactions|volume of/.test(by) && !/amount|revenue|value|spend/.test(by)) addMetric("count", null, `${singular(tableStem(base))}_count`);
      else if (!metrics.length) {
        const r = mcol(by) ?? (moneyCol(base) ? ref(base, moneyCol(base)!) : null);
        if (r) addMetric(/average|avg/.test(by) ? "avg" : "sum", r);
      }
      pDims = p.replace(topBy[0], "");
    }
  }
  const grainHit = toks.find((t) => GRAIN_WORDS[t] && (p.includes(`by ${t}`) || p.includes(`per ${t}`) || /ly$/.test(t) || p.includes(`each ${t}`) || p.includes(`over ${t}`) || p.includes(`trend`)));
  const trend = /trend|over time|time series/.test(p);
  const dPhrases: string[] = [];
  const re = /\b(?:by|per|for each|each|across|grouped by|split by|broken down by)\s+([a-z_ ]+?)(?=\s+(?:and then|with|where|in|for|over|during|last|top|this|since|from|between|who|that|having|order|sorted|,)\b|[,.;]|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(pDims))) for (const part of m[1].split(/\s+and\s+|,\s*/)) dPhrases.push(part.trim());
  if (grainHit || trend) {
    const r = dateRef();
    if (r) {
      const grain = GRAIN_WORDS[grainHit ?? "month"] ?? "month";
      dims.push({ kind: "time", ref: r, grain, as: `${grain}` });
      if (!grainHit) assumptions.push("Trend grouped by month");
    }
  }
  for (const phrase of dPhrases) {
    const w = singular(phrase.split(" ")[0]);
    if (GRAIN_WORDS[w] || GRAIN_WORDS[phrase]) {
      const r = dateRef();
      if (r && !dims.some((d) => d.kind === "time")) dims.push({ kind: "time", ref: r, grain: GRAIN_WORDS[w] ?? GRAIN_WORDS[phrase], as: GRAIN_WORDS[w] ?? GRAIN_WORDS[phrase] });
      continue;
    }
    // prefer a label column on a matching table
    const tableMatch = reach.find((r) => r.table !== base && (singular(tableStem(r.table)) === singular(phrase.replace(/\s+/g, "_")) || (singular(tableStem(r.table)) === w && !phrase.includes(" "))));
    let r: ColRef | null = null;
    if (tableMatch) {
      const label = tableMatch.table.columns.find(isLabel) ?? tableMatch.table.columns.find((c) => c.pk);
      if (label) r = ref(tableMatch.table, label);
    }
    r = r ?? findCol(phrase, (c) => c.category !== "number" || /year|month|score|quantity/.test(c.name));
    if (r && !dims.some((d) => d.kind === "col" && d.ref.col === r!.col)) dims.push({ kind: "col", ref: r, as: r.col.name });
  }

  // ---------- filters ----------
  const filters: Filter[] = [];
  const since = p.match(/(?:last|past|previous|trailing)\s+(\d+|\w+)?\s*(day|week|month|quarter|year)s?/);
  if (since && dateRef()) {
    const n = since[1] ? (/^\d+$/.test(since[1]) ? parseInt(since[1], 10) : NUM_WORDS[since[1]] ?? 1) : 1;
    filters.push({ kind: "since", ref: dateRef()!, n, unit: since[2] as Grain });
  } else if (/(this|current)\s+(year|month|quarter|week)/.test(p) && dateRef()) {
    filters.push({ kind: "this", ref: dateRef()!, unit: p.match(/(this|current)\s+(year|month|quarter|week)/)![2] as Grain });
  } else if (p.match(/\b(20\d\d)\b/) && dateRef()) {
    filters.push({ kind: "year", ref: dateRef()!, year: parseInt(p.match(/\b(20\d\d)\b/)![1], 10) });
  }
  for (const r of reach) {
    for (const c of r.table.columns) {
      if (c.category !== "string" || c.pk || c.fk) continue;
      if (/country/.test(c.name)) {
        const hit = toks.map((t) => COUNTRY[t]).filter(Boolean);
        if (hit.length && !dims.some((d) => d.kind === "col" && d.ref.col === c)) {
          filters.push(hit.length > 1 ? { kind: "in", ref: ref(r.table, c), values: [...new Set(hit)] } : { kind: "eq", ref: ref(r.table, c), value: hit[0] });
          continue;
        }
      }
      const vals = knownValues(r.table, c).filter((v) => v.length > 2 && /^[\w-]+$/.test(v));
      const hit = vals.filter((v) => new RegExp(`\\b${v.toLowerCase().replace(/_/g, "[_ ]")}(s|es)?\\b`).test(p) && !new RegExp(`(by|per) ${v.toLowerCase()}`).test(p));
      if (hit.length && !dims.some((d) => d.kind === "col" && d.ref.col === c) && !filters.some((f) => "ref" in f && f.ref.col === c)) {
        // don't treat a word that names this very column/table as a value
        filters.push(hit.length > 1 ? { kind: "in", ref: ref(r.table, c), values: hit } : { kind: "eq", ref: ref(r.table, c), value: hit[0] });
      }
    }
  }

  // ---------- patterns ----------
  let pattern: Pattern = "basic";
  const extra: QueryIR["extra"] = {};
  if (/running total|cumulative|running sum/.test(p)) pattern = "running_total";
  else if (/month over month|mom\b|week over week|growth|change vs|compared to previous/.test(p)) pattern = "mom_growth";
  else if (/cohort|retention|retained/.test(p)) pattern = "cohort";
  else if (/duplicate|dupes|dedup/.test(p)) pattern = "duplicates";
  else if (/(never|without|with no|have no|haven't|have not|didn't|did not|zero)\s+\w+/.test(p)) pattern = "anti_join";
  else if (/top\s+\d*\s*\w*\s+(per|for each|in each|by each|within)/.test(p) || /(best|highest|top)[\w ]+ (per|in each|for each) /.test(p)) pattern = "top_per_group";

  if ((pattern === "running_total" || pattern === "mom_growth") && !dims.some((d) => d.kind === "time")) {
    const r = dateRef();
    if (r) dims.unshift({ kind: "time", ref: r, grain: pattern === "mom_growth" && /week/.test(p) ? "week" : "month", as: /week/.test(p) ? "week" : "month" });
  }
  if ((pattern === "running_total" || pattern === "mom_growth") && !metrics.length) {
    const mc = moneyCol(base);
    if (mc) addMetric("sum", ref(base, mc));
    else addMetric("count");
  }

  if (pattern === "anti_join") {
    // entity (parent) = table named in prompt that is referenced by an activity table (child)
    const negAt = p.search(/\b(never|without|with no|have no|haven't|have not|didn't|did not|zero)\b/);
    const before = new Set(tokens(p.slice(0, negAt)).map(singular));
    const isParent = (t: Table) => tables.some((o) => o !== t && o.columns.some((c) => c.fk?.table === t.name));
    const stemHit = (t: Table, ws: Set<string>) => ws.has(singular(tableStem(t))) || tableStem(t).split("_").map(singular).every((x) => ws.has(x));
    const entityTable = tables.find((t) => isParent(t) && stemHit(t, before)) ?? ranked.find(isParent) ?? base;
    const childWord = p.match(/(?:never|without|with no|have no|haven't|have not|didn't|did not|zero)\s+(?:placed|made|had|any|an?|made any|placed any|logged)?\s*(\w+)/)?.[1] ?? "";
    const children = tables.filter((o) => o !== entityTable && o.columns.some((c) => c.fk?.table === entityTable.name));
    const afterWs = new Set(tokens(p.slice(negAt)).map(singular));
    const child = children.find((c) => stemHit(c, afterWs)) ?? children.find((c) => tableStem(c).includes(singular(childWord))) ?? children[0];
    if (child) {
      extra.parent = entityTable;
      extra.child = child;
      extra.childFk = child.columns.find((c) => c.fk?.table === entityTable.name);
      used.clear();
      const pa = mkAlias(entityTable);
      return finalize({ base: entityTable, baseAlias: pa, joins: [], dims: [], metrics: [], filters: filters.filter((f) => f.ref.table === child), order: null, limit: null, pattern, assumptions: [`"${tableStem(entityTable)}" rows with no matching row in ${child.name}`], name: "", extra });
    }
    pattern = "basic";
  }

  if (pattern === "cohort") {
    const r = dateRef();
    const entityFk = base.columns.find((c) => c.fk && /user|customer|account/.test(c.name)) ?? base.columns.find((c) => c.fk);
    if (r && entityFk) {
      extra.entityCol = { alias: baseAlias, table: base, col: entityFk };
      assumptions.push(`Cohort = month of the first ${singular(tableStem(base))} row per ${entityFk.name.replace(/_id$/, "")}; activity measured monthly`);
      return finalize({ base, baseAlias, joins: [], dims: [{ kind: "time", ref: { ...r, alias: baseAlias }, grain: "month", as: "month" }], metrics: [], filters: [], order: null, limit: null, pattern, assumptions, name: "", extra });
    }
    pattern = "basic";
  }

  if (pattern === "duplicates") {
    const key = base.columns.find((c) => c.pk) ?? base.columns[0];
    return finalize({ base, baseAlias, joins: [], dims: [{ kind: "col", ref: { alias: baseAlias, table: base, col: key }, as: key.name }], metrics: [{ fn: "count", as: "copies" }], filters: [], order: { expr: "copies", desc: true }, limit: null, pattern, assumptions: [`Duplicates checked on ${base.name}.${key.name}`], name: "", extra });
  }

  if (pattern === "top_per_group") {
    const grp = p.match(/(?:per|for each|in each|by each|within)\s+([a-z_ ]+?)(?:\s+(?:by|in|for|over|last|this)\b|$)/)?.[1];
    const gr = grp ? findCol(grp, (c) => c.category !== "number") : null;
    const n = parseInt(p.match(/top\s+(\d+)/)?.[1] ?? "3", 10);
    const itemPhrase = p.match(/top\s+\d*\s*([a-z_]+)/)?.[1] ?? "";
    let item: ColRef | null = null;
    const itemTable = reach.find((r) => r.table !== base && singular(tableStem(r.table)) === singular(itemPhrase));
    if (itemTable) item = ref(itemTable.table, itemTable.table.columns.find(isLabel) ?? itemTable.table.columns[0]);
    item = item ?? findCol(itemPhrase, (c) => c.category === "string");
    if (gr && item) {
      dims.length = 0;
      dims.push({ kind: "col", ref: gr, as: gr.col.name }, { kind: "col", ref: item, as: item.col.name });
      if (!metrics.length) {
        const mc = moneyCol(base);
        if (mc) addMetric("sum", ref(base, mc));
        else addMetric("count");
      }
      extra.groupDim = dims[0];
      extra.perN = n;
    } else pattern = "basic";
  }

  // ---------- order / limit ----------
  let order: QueryIR["order"] = null;
  let limit: number | null = null;
  const topN = p.match(/\b(?:top|first|best|bottom|worst|lowest|highest)\s+(\d+|\w+)/);
  if (pattern === "basic") {
    if (topN || /\b(top|highest|most|best|largest|biggest)\b/.test(p)) {
      limit = topN ? (/^\d+$/.test(topN[1]) ? parseInt(topN[1], 10) : NUM_WORDS[topN[1]] ?? 10) : 10;
      if (!metrics.length) addMetric("count");
      order = { expr: metrics[0].as, desc: !/bottom|worst|lowest|least/.test(p) };
    } else if (/\b(bottom|lowest|least|worst)\b/.test(p)) {
      limit = 10;
      if (!metrics.length) addMetric("count");
      order = { expr: metrics[0].as, desc: false };
    }
  }

  // listing when nothing aggregated
  if (!metrics.length && !dims.length && pattern === "basic") {
    pattern = "listing";
    limit = limit ?? (topN ? parseInt(topN[1], 10) || 100 : 100);
    const dr = dateRef();
    if (dr) order = { expr: `${dr.alias}.${dr.col.name}`, desc: true };
  } else if (!metrics.length && pattern === "basic") {
    addMetric("count");
  }
  if (pattern === "basic" && dims.length && !order) {
    const td = dims.find((d) => d.kind === "time");
    order = td ? { expr: td.as, desc: false } : { expr: metrics[0]?.as ?? dims[0].as, desc: !!metrics.length };
  }
  for (const mm of metrics) if (mm.ref && mm.fn !== "count_distinct") assumptions.push(`${mm.as} = ${mm.fn.toUpperCase()}(${mm.ref.table.name}.${mm.ref.col.name})`);
  return finalize({ base, baseAlias, joins, dims, metrics, filters, order, limit, pattern, assumptions, name: "", extra });

  function finalize(ir: QueryIR): QueryIR {
    ir.joins = ir.base === base ? joins : [];
    ir.name = modelName(ir);
    return ir;
  }
}

function modelName(ir: QueryIR): string {
  const stem = tableStem(ir.base);
  if (ir.pattern === "anti_join") return `${stem}_without_${tableStem(ir.extra!.child!)}`;
  if (ir.pattern === "cohort") return `${singular(stem)}_monthly_cohorts`;
  if (ir.pattern === "duplicates") return `${stem}_duplicate_keys`;
  if (ir.pattern === "listing") return `stg_${stem}`;
  const time = ir.dims.find((d) => d.kind === "time") as Extract<Dim, { kind: "time" }> | undefined;
  const parts = [time ? (time.grain === "day" ? "daily" : time.grain + "ly") : "", ir.metrics[0]?.as.replace(/^(total|sum|avg)_/, "") ?? stem];
  const cd = ir.dims.filter((d) => d.kind === "col").map((d) => d.as.replace(/_name$|_id$/, ""));
  if (cd.length) parts.push("by", cd.join("_"));
  if (ir.pattern === "running_total") parts.push("running");
  if (ir.pattern === "mom_growth") parts.push("growth");
  return "fct_" + parts.filter(Boolean).join("_").replace(/_+/g, "_").slice(0, 60);
}
