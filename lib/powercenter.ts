import { categorize } from "./ddl";
import type { ExtraJoin, Mapping, MapRow } from "./mapping";
import type { Column, Table } from "./types";

/**
 * Reads an Informatica PowerCenter XML export (POWERMART) and rebuilds its mappings as dataloom mappings.
 * Each target column is traced back through the connectors, and the expressions on the way are translated to SQL.
 * Understood: Source Qualifier, Expression, Filter, Lookup, Sorter and Update Strategy. Anything else is reported, not guessed.
 */

// ---------------- a small XML reader ----------------

interface Node {
  tag: string;
  at: Record<string, string>;
  kids: Node[];
}
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unesc = (s: string) => s.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e] ?? m)));

function parseXml(xml: string): Node {
  const root: Node = { tag: "", at: {}, kids: [] };
  const stack = [root];
  const src = xml.replace(/<!--[\s\S]*?-->/g, "").replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/, "");
  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m[1]) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const at: Record<string, string> = {};
    for (const a of m[3].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) at[a[1].toUpperCase()] = unesc(a[2] ?? a[3] ?? "");
    const n: Node = { tag: m[2].toUpperCase(), at, kids: [] };
    stack[stack.length - 1].kids.push(n);
    if (!m[4]) stack.push(n);
  }
  return root;
}
const all = (n: Node, tag: string): Node[] => n.kids.flatMap((k) => (k.tag === tag ? [k, ...all(k, tag)] : all(k, tag)));
const kids = (n: Node, tag: string) => n.kids.filter((k) => k.tag === tag);

export const looksLikePowerCenter = (text: string) => /<POWERMART\b|powrmart\.dtd/i.test(text.slice(0, 4000));

// ---------------- expressions ----------------

type Ast =
  | { k: "num"; v: string }
  | { k: "str"; v: string }
  | { k: "id"; v: string }
  | { k: "call"; fn: string; a: Ast[] }
  | { k: "bin"; op: string; l: Ast; r: Ast }
  | { k: "un"; op: string; x: Ast };

export function parseExpr(src: string): Ast {
  const toks: { t: "num" | "str" | "id" | "op"; v: string }[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) i++;
    else if (src.startsWith("--", i) || src.startsWith("//", i)) while (i < src.length && src[i] !== "\n") i++;
    else if (src.startsWith("/*", i)) i = (src.indexOf("*/", i) + 2 || src.length + 2) as number;
    else if (c === "'") {
      let j = i + 1;
      let v = "";
      while (j < src.length && (src[j] !== "'" || src[j + 1] === "'")) {
        v += src[j];
        j += src[j] === "'" ? 2 : 1;
      }
      if (j >= src.length) throw new Error("a text value has no closing quote");
      toks.push({ t: "str", v });
      i = j + 1;
    } else {
      const m = /^(?:\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+|:?[A-Za-z_$][\w$]*(?:\.[\w$]+)?|\|\||<=|>=|<>|!=|\^=|[-+*/%=<>(),])/.exec(src.slice(i));
      if (!m) throw new Error(`unexpected character ${c}`);
      toks.push({ t: /^[\d.]/.test(m[0]) && m[0] !== "." ? "num" : /^[:A-Za-z_$]/.test(m[0]) ? "id" : "op", v: m[0] });
      i += m[0].length;
    }
  }
  let p = 0;
  const peek = () => toks[p];
  const isOp = (...v: string[]) => peek()?.t === "op" && v.includes(peek().v);
  const isWord = (w: string) => peek()?.t === "id" && peek().v.toUpperCase() === w;
  const bin = (next: () => Ast, test: () => string | null) => () => {
    let l = next();
    for (let op = test(); op; op = test()) {
      p++;
      l = { k: "bin", op, l, r: next() };
    }
    return l;
  };
  const ops = (...v: string[]) => () => (isOp(...v) ? peek().v : null);
  const primary = (): Ast => {
    const t = toks[p++];
    if (!t) throw new Error("the expression ends too early");
    if (t.t === "num") return { k: "num", v: t.v };
    if (t.t === "str") return { k: "str", v: t.v };
    if (t.t === "op" && t.v === "(") {
      const e = or();
      if (!isOp(")")) throw new Error("a bracket isn't closed");
      p++;
      return e;
    }
    if (t.t === "id") {
      if (!isOp("(")) return { k: "id", v: t.v };
      p++;
      const a: Ast[] = [];
      while (!isOp(")")) {
        if (!peek()) throw new Error("a bracket isn't closed");
        a.push(or());
        if (isOp(",")) p++;
        else if (!isOp(")")) throw new Error(`unexpected ${peek()?.v ?? "end"}`);
      }
      p++;
      return { k: "call", fn: t.v.toUpperCase(), a };
    }
    throw new Error(`unexpected ${t.v}`);
  };
  const unary = (): Ast => (isOp("-", "+") ? { k: "un", op: toks[p++].v, x: unary() } : primary());
  const mul = bin(unary, ops("*", "/", "%"));
  const add = bin(mul, ops("+", "-"));
  const cat = bin(add, ops("||"));
  const cmp = bin(cat, ops("=", "<>", "!=", "^=", "<", ">", "<=", ">="));
  const not = (): Ast => (isWord("NOT") ? (p++, { k: "un", op: "NOT", x: not() }) : cmp());
  const and = bin(not, () => (isWord("AND") ? "AND" : null));
  const or: () => Ast = bin(and, () => (isWord("OR") ? "OR" : null));
  const e = or();
  if (p < toks.length) throw new Error(`unexpected ${toks[p].v}`);
  return e;
}

const DATE_FMT: [RegExp, string][] = [[/YYYY|RRRR/, "%Y"], [/YY|RR/, "%y"], [/MONTH/, "%B"], [/MON/, "%b"], [/HH24/, "%H"], [/HH12|HH/, "%I"], [/MI/, "%M"], [/MM/, "%m"], [/DD/, "%d"], [/SS/, "%S"], [/AM|PM/, "%p"], [/US|MS|NS/, "%f"]];
/** Informatica date format → strptime, or null when a part isn't known. */
export function pcDateFormat(f: string): string | null {
  let out = "";
  let rest = f;
  while (rest) {
    const hit = DATE_FMT.map(([re, v]) => ({ m: new RegExp(`^(?:${re.source})`, "i").exec(rest), v })).find((x) => x.m);
    if (hit) {
      out += hit.v;
      rest = rest.slice(hit.m![0].length);
    } else if (/^[A-Za-z]/.test(rest) && !/^T/.test(rest)) return null;
    else {
      out += rest[0];
      rest = rest.slice(1);
    }
  }
  return out;
}

const UNIT: Record<string, string> = { Y: "year", YY: "year", YYY: "year", YYYY: "year", MM: "month", MON: "month", MONTH: "month", D: "day", DD: "day", DDD: "day", DY: "day", DAY: "day", HH: "hour", HH12: "hour", HH24: "hour", MI: "minute", SS: "second" };
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
export const IDENT = (c: string) => (/^[a-z_][a-z0-9_]*$/i.test(c) ? c : `"${c.replace(/"/g, '""')}"`);

interface Render {
  /** SQL for a port, or throws Untraceable */
  port: (name: string) => string;
  lookup?: (name: string, args: string[]) => string;
  note: (text: string) => void;
}

const SAME = new Set(["UPPER", "LOWER", "LTRIM", "RTRIM", "ABS", "FLOOR", "CEIL", "ROUND", "LENGTH", "SUBSTR", "LPAD", "RPAD", "POWER", "SQRT", "SIGN", "EXP", "LN", "MOD", "CHR", "GREATEST", "LEAST", "LAST_DAY", "REVERSE", "ASCII", "INSTR"]);
const AGG = new Set(["SUM", "AVG", "COUNT", "MAX", "MIN", "FIRST", "LAST", "MEDIAN", "PERCENTILE", "STDDEV", "VARIANCE"]);

export function renderExpr(e: Ast, r: Render): string {
  const go = (x: Ast) => renderExpr(x, r);
  const wrap = (x: Ast) => (x.k === "bin" ? `(${go(x)})` : go(x));
  const lit = (x?: Ast) => (x?.k === "str" ? x.v : null);
  switch (e.k) {
    case "num":
      return e.v;
    case "str":
      return q(e.v);
    case "un":
      return e.op === "NOT" ? `NOT (${go(e.x)})` : `${e.op}${wrap(e.x)}`;
    case "id": {
      const u = e.v.toUpperCase();
      if (u === "NULL" || u === "TRUE" || u === "FALSE") return u;
      if (u === "SYSDATE" || u === "SESSSTARTTIME" || u === "WORKFLOWSTARTTIME") return "CURRENT_TIMESTAMP";
      if (e.v.startsWith("$")) {
        r.note(`Uses the parameter ${e.v}. Replace '${e.v}' with its value.`);
        return q(e.v);
      }
      return r.port(e.v);
    }
    case "bin": {
      if (e.op === "||") {
        // Informatica joins text and ignores NULL parts
        const parts: Ast[] = [];
        const flat = (x: Ast): void => (x.k === "bin" && x.op === "||" ? (flat(x.l), flat(x.r)) : void parts.push(x));
        flat(e);
        return `CONCAT(${parts.map((x) => (x.k === "str" ? go(x) : `COALESCE(CAST(${go(x)} AS VARCHAR), '')`)).join(", ")})`;
      }
      const op = e.op === "!=" || e.op === "^=" ? "<>" : e.op;
      if (op === "AND" || op === "OR") {
        const side = (x: Ast) => (x.k === "bin" && x.op !== op && (x.op === "AND" || x.op === "OR") ? `(${go(x)})` : go(x));
        return `${side(e.l)} ${op} ${side(e.r)}`;
      }
      if (op === "%") return `MOD(${go(e.l)}, ${go(e.r)})`;
      return `${wrap(e.l)} ${op} ${wrap(e.r)}`;
    }
  }
  const { fn, a } = e;
  const args = () => a.map(go);
  if (fn.startsWith(":LKP.")) {
    if (!r.lookup) throw new Untraceable(`calls the lookup ${fn.slice(5)}`);
    return r.lookup(fn.slice(5), args());
  }
  if (fn.startsWith(":")) throw new Untraceable(`calls ${fn.slice(1)}, which isn't SQL`);
  if (AGG.has(fn) && a.length <= 2 && !(["MAX", "MIN"].includes(fn) && a.length > 1)) throw new Untraceable(`uses the aggregate ${fn}`);
  switch (fn) {
    case "IIF":
    {
      // nested IIFs read better as one CASE
      const when: string[] = [];
      let x: Ast | undefined = e;
      while (x?.k === "call" && x.fn === "IIF") {
        when.push(`WHEN ${go(x.a[0])} THEN ${go(x.a[1])}`);
        x = x.a[2];
      }
      return `CASE ${when.join(" ")} ELSE ${x ? go(x) : "NULL"} END`;
    }
    case "DECODE": {
      const truth = a[0]?.k === "id" && a[0].v.toUpperCase() === "TRUE";
      const base = truth ? "" : go(a[0]);
      const out: string[] = [];
      let i = 1;
      for (; i + 1 < a.length; i += 2) {
        const isNull = a[i].k === "id" && (a[i] as { v: string }).v.toUpperCase() === "NULL";
        out.push(`WHEN ${truth ? go(a[i]) : isNull ? `${base} IS NULL` : `${base} = ${go(a[i])}`} THEN ${go(a[i + 1])}`);
      }
      return `CASE ${out.join(" ")} ELSE ${i < a.length ? go(a[i]) : "NULL"} END`;
    }
    case "ISNULL":
      return `${wrap(a[0])} IS NULL`;
    case "IS_SPACES":
      return `(TRIM(${go(a[0])}) = '')`;
    case "IS_NUMBER":
      return `(TRY_CAST(${go(a[0])} AS DOUBLE) IS NOT NULL)`;
    case "IN": {
      // the last argument can be a case flag
      const list = a.slice(1);
      return `${wrap(a[0])} IN (${list.map(go).join(", ")})`;
    }
    case "CONCAT":
      return `CONCAT(${a.map((x) => (x.k === "str" ? go(x) : `COALESCE(CAST(${go(x)} AS VARCHAR), '')`)).join(", ")})`;
    case "TO_INTEGER":
    case "TO_BIGINT":
      r.note(`${fn} gives 0 for text that isn't a number. The SQL gives NULL.`);
      return `TRY_CAST(${go(a[0])} AS BIGINT)`;
    case "TO_DECIMAL":
    case "TO_FLOAT": {
      r.note(`${fn} gives 0 for text that isn't a number. The SQL gives NULL.`);
      const scale = a[1]?.k === "num" ? a[1].v : null;
      return scale && fn === "TO_DECIMAL" ? `TRY_CAST(${go(a[0])} AS DECIMAL(28,${scale}))` : `TRY_CAST(${go(a[0])} AS DOUBLE)`;
    }
    case "TO_DATE":
    case "IS_DATE": {
      const raw = lit(a[1]) ?? "MM/DD/YYYY HH24:MI:SS";
      const f = pcDateFormat(raw);
      if (!f) r.note(`The date format ${raw} needs a check.`);
      const s = `TRY_STRPTIME(${go(a[0])}, ${q(f ?? raw)})`;
      return fn === "IS_DATE" ? `(${s} IS NOT NULL)` : s;
    }
    case "TO_CHAR": {
      const raw = lit(a[1]);
      if (!raw) return `CAST(${go(a[0])} AS VARCHAR)`;
      const f = pcDateFormat(raw);
      if (!f) r.note(`The date format ${raw} needs a check.`);
      return `STRFTIME(${go(a[0])}, ${q(f ?? raw)})`;
    }
    case "ADD_TO_DATE": {
      const unit = UNIT[(lit(a[1]) ?? "").toUpperCase()];
      if (!unit) break;
      const n = a[2];
      if (n?.k === "num") return `(${wrap(a[0])} + INTERVAL ${n.v} ${unit.toUpperCase()})`;
      if (n?.k === "un" && n.op === "-" && n.x.k === "num") return `(${wrap(a[0])} - INTERVAL ${n.x.v} ${unit.toUpperCase()})`;
      r.note("Adds a calculated number of days or months. Check the interval in your warehouse.");
      return `(${wrap(a[0])} + to_${unit}s(CAST(${go(n)} AS INTEGER)))`;
    }
    case "DATE_DIFF": {
      const unit = UNIT[(lit(a[2]) ?? "").toUpperCase()];
      if (!unit) break;
      return `DATE_DIFF('${unit}', ${go(a[1])}, ${go(a[0])})`;
    }
    case "GET_DATE_PART": {
      const unit = UNIT[(lit(a[1]) ?? "").toUpperCase()];
      if (!unit) break;
      return `DATE_PART('${unit}', ${go(a[0])})`;
    }
    case "TRUNC": {
      const unit = lit(a[1]) !== null ? UNIT[lit(a[1])!.toUpperCase()] : undefined;
      return unit ? `DATE_TRUNC('${unit}', ${go(a[0])})` : `TRUNC(${args().join(", ")})`;
    }
    case "SYSTIMESTAMP":
      return "CURRENT_TIMESTAMP";
    case "REPLACESTR": {
      const to = a[a.length - 1];
      const t = to.k === "id" && to.v.toUpperCase() === "NULL" ? "''" : go(to);
      return a.slice(2, -1).reduce((s, x) => `REPLACE(${s}, ${go(x)}, ${t})`, go(a[1]));
    }
    case "REPLACECHR": {
      const set = lit(a[2]);
      const to = a[3];
      if (set === null || set.length > 8) break;
      const t = to.k === "id" && to.v.toUpperCase() === "NULL" ? "''" : go(to);
      return [...set].reduce((s, ch) => `REPLACE(${s}, ${q(ch)}, ${t})`, go(a[1]));
    }
    case "ERROR":
    case "ABORT":
      r.note(`${fn}() rejects the row in PowerCenter. The SQL gives NULL instead.`);
      return "NULL";
    case "SETVARIABLE":
    case "SETMAXVARIABLE":
      throw new Untraceable(`keeps a mapping variable with ${fn}`);
  }
  if (!SAME.has(fn)) r.note(`The function ${fn} was copied as it is. Check that your warehouse has it.`);
  return `${fn}(${args().join(", ")})`;
}

class Untraceable extends Error {}

// ---------------- mappings ----------------

export interface PcNote {
  level: "review" | "skip";
  column?: string;
  text: string;
}
export interface PcResult {
  tables: Table[];
  mappings: Mapping[];
  reports: { mapping: string; target: string; folder: string; mapped: number; total: number; notes: PcNote[] }[];
}

const TYPES: [RegExp, (p: number, s: number) => string][] = [
  [/^(number\(p,s\)|decimal|numeric|number|money)/i, (p, s) => (s > 0 ? `DECIMAL(${p || 18},${s})` : p && p <= 9 ? "INTEGER" : "BIGINT")],
  [/^(integer|int|small integer|smallint|bigint|tinyint)/i, () => "BIGINT"],
  [/^(double|float|real)/i, () => "DOUBLE"],
  [/^(date\/time|datetime|timestamp|date)/i, () => "TIMESTAMP"],
  [/^(bit|boolean)/i, () => "BOOLEAN"],
];
function toType(dt: string, p: number, s: number): string {
  for (const [re, f] of TYPES) if (re.test(dt)) return f(p, s);
  return `VARCHAR(${p || 255})`;
}

function readTable(n: Node, field: string): Table {
  const columns: Column[] = kids(n, field)
    .sort((a, b) => Number(a.at.FIELDNUMBER ?? 0) - Number(b.at.FIELDNUMBER ?? 0))
    .map((f) => {
      const type = toType(f.at.DATATYPE ?? "", Number(f.at.PRECISION ?? 0), Number(f.at.SCALE ?? 0));
      const key = (f.at.KEYTYPE ?? "").toUpperCase();
      const c: Column = { name: f.at.NAME, type, category: categorize(type), nullable: !/NOTNULL/i.test(f.at.NULLABLE ?? "") };
      if (/PRIMARY/.test(key)) (c.pk = true), (c.nullable = false);
      if (/FOREIGN/.test(key) && f.at.REFERENCEDTABLE) c.fk = { table: f.at.REFERENCEDTABLE, column: f.at.REFERENCEDFIELD ?? "" };
      if (f.at.DESCRIPTION) c.comment = f.at.DESCRIPTION;
      return c;
    });
  return { name: n.at.NAME, columns, sampleRows: [], source: "ddl", description: n.at.DESCRIPTION || undefined };
}

const attrOf = (t: Node | undefined, name: string) => (t ? kids(t, "TABLEATTRIBUTE").find((a) => a.at.NAME?.toLowerCase() === name.toLowerCase())?.at.VALUE?.trim() ?? "" : "");
const base = (type: string) => type.toLowerCase().replace(/ procedure$/, "");

export function importPowerCenter(xml: string, newId: () => string, now = Date.now()): PcResult {
  const root = parseXml(xml);
  const folders = all(root, "FOLDER");
  if (!folders.length) throw new Error("No folder found. Export the mapping from Repository Manager or Designer as XML and try that file.");
  const out: PcResult = { tables: [], mappings: [], reports: [] };
  const addTable = (t: Table) => {
    if (t.columns.length && !out.tables.some((x) => x.name.toLowerCase() === t.name.toLowerCase())) out.tables.push(t);
  };

  for (const folder of folders) {
    const sources = new Map(kids(folder, "SOURCE").map((n) => [n.at.NAME, readTable(n, "SOURCEFIELD")]));
    const targets = new Map(kids(folder, "TARGET").map((n) => [n.at.NAME, readTable(n, "TARGETFIELD")]));
    const reusable = new Map(kids(folder, "TRANSFORMATION").map((n) => [n.at.NAME, n]));

    for (const mp of kids(folder, "MAPPING")) {
      const local = new Map(kids(mp, "TRANSFORMATION").map((n) => [n.at.NAME, n]));
      const instances = new Map(kids(mp, "INSTANCE").map((n) => [n.at.NAME, n]));
      const trans = (inst: string) => {
        const n = instances.get(inst);
        const name = n?.at.TRANSFORMATION_NAME ?? inst;
        return local.get(name) ?? reusable.get(name);
      };
      const typeOf = (inst: string) => base(instances.get(inst)?.at.TRANSFORMATION_TYPE ?? trans(inst)?.at.TYPE ?? "");
      const conns = kids(mp, "CONNECTOR").map((c) => c.at);
      const into = (inst: string, field: string) => conns.find((c) => c.TOINSTANCE === inst && c.TOFIELD === field);
      const targetInst = [...instances.values()].filter((n) => /TARGET/i.test(n.at.TYPE ?? "") || /target definition/i.test(n.at.TRANSFORMATION_TYPE ?? ""));

      for (const ti of targetInst) {
        const tgt = targets.get(ti.at.TRANSFORMATION_NAME ?? ti.at.NAME);
        if (!tgt) continue;
        const notes: PcNote[] = [];
        const note = (level: PcNote["level"], text: string, column?: string) => {
          if (!notes.some((n) => n.text === text && n.column === column)) notes.push({ level, text, column });
        };

        // instances upstream of this target
        const up = new Set<string>();
        const walk = (inst: string) => {
          for (const c of conns) if (c.TOINSTANCE === inst && !up.has(c.FROMINSTANCE)) up.add(c.FROMINSTANCE), walk(c.FROMINSTANCE);
        };
        walk(ti.at.NAME);
        const srcInst = [...up].filter((i) => typeOf(i) === "source definition");
        if (!srcInst.length) {
          out.reports.push({ mapping: mp.at.NAME, target: tgt.name, folder: folder.at.NAME, mapped: 0, total: tgt.columns.length, notes: [{ level: "skip", text: "No source reaches this target through the connectors." }] });
          continue;
        }
        const srcTable = (i: string) => sources.get(instances.get(i)?.at.TRANSFORMATION_NAME ?? i);
        // the driving source is the one that holds foreign keys to the others
        const fkScore = (i: string) => (srcTable(i)?.columns.filter((c) => c.fk && srcInst.some((o) => o !== i && srcTable(o)?.name === c.fk!.table)).length ?? 0) * 100 + conns.filter((c) => c.FROMINSTANCE === i).length;
        const ordered = [...srcInst].sort((a, b) => fkScore(b) - fkScore(a));
        const driver = srcTable(ordered[0]);
        if (!driver) continue;

        const joins: ExtraJoin[] = [];
        const filters: string[] = [];
        const aliasOf = new Map<string, string>([[ordered[0], "d"]]);
        const keyOf = new Map<string, string>([["d", "d"]]);
        const addJoin = (j: Omit<ExtraJoin, "id">): string => {
          const same = joins.findIndex((x) => x.table === j.table && x.kind === j.kind && JSON.stringify(x.on) === JSON.stringify(j.on));
          if (same >= 0) return `x${same + 1}`;
          const id = `pc${joins.length + 1}`;
          joins.push({ id, ...j });
          keyOf.set(`x${joins.length}`, `x:${id}`);
          return `x${joins.length}`;
        };
        /** "x1.COL" → the join's left side; anything else becomes an expression key */
        const leftOf = (sql: string) => {
          const m = sql.match(/^(d|x\d+)\.("?)([^"]+)\2$/);
          return m ? `${keyOf.get(m[1])}::${m[3]}` : `expr:${sql}`;
        };
        const col = (alias: string, c: string) => `${alias}.${IDENT(c)}`;

        // Source Qualifier: joins and filters written with table names
        const quals = [...up].filter((i) => typeOf(i) === "source qualifier");
        const byName = (name: string) => ordered.find((i) => i.toLowerCase() === name.toLowerCase() || srcTable(i)?.name.toLowerCase() === name.toLowerCase());
        const known = (sqlText: string) => sqlText.replace(/\b([A-Za-z_][\w$#]*)\.([A-Za-z_][\w$#]*)\b/g, (m, t: string, c: string) => {
          const i = byName(t);
          return i && aliasOf.has(i) ? col(aliasOf.get(i)!, c) : m;
        });
        const userJoin = quals.map((i) => attrOf(trans(i), "User Defined Join")).filter(Boolean).join(" AND ");
        for (const i of ordered.slice(1)) {
          const t = srcTable(i);
          if (!t) continue;
          const on: ExtraJoin["on"] = [];
          for (const m of userJoin.matchAll(/([A-Za-z_][\w$#]*)\.([A-Za-z_][\w$#]*)\s*=\s*([A-Za-z_][\w$#]*)\.([A-Za-z_][\w$#]*)/g)) {
            const [, lt, lc, rt, rc] = m;
            const li = byName(lt);
            const ri = byName(rt);
            if (li === i && ri && aliasOf.has(ri)) on.push({ left: leftOf(col(aliasOf.get(ri)!, rc)), right: lc });
            else if (ri === i && li && aliasOf.has(li)) on.push({ left: leftOf(col(aliasOf.get(li)!, lc)), right: rc });
          }
          if (!on.length)
            for (const [oi, al] of aliasOf) {
              const o = srcTable(oi);
              for (const c of o?.columns ?? []) if (c.fk?.table === t.name) on.push({ left: leftOf(col(al, c.name)), right: c.fk.column || t.columns.find((x) => x.pk)?.name || c.name });
              if (!on.length) for (const c of t.columns) if (c.fk && c.fk.table === o?.name) on.push({ left: leftOf(col(al, c.fk.column || o.columns.find((x) => x.pk)?.name || c.name)), right: c.name });
              if (on.length) break;
            }
          if (!on.length) note("review", `No join was found between ${driver.name} and ${t.name}. Add it under Joins, or every row is paired with every row.`);
          aliasOf.set(i, addJoin({ table: t.name, kind: /\bLEFT\b|\{/i.test(userJoin) ? "left" : "inner", on }));
        }
        for (const i of quals) {
          const t = trans(i);
          const f = attrOf(t, "Source Filter");
          if (f) filters.push(known(f));
          if (attrOf(t, "Sql Query")) note("review", `${i} replaces its query with hand-written SQL. Only the connected columns were followed, so compare its joins and filters with the original.`);
          if (/^yes$/i.test(attrOf(t, "Select Distinct"))) note("review", `${i} selects distinct rows. Use Merge or remove duplicates in the source.`);
        }

        // trace a port back to SQL
        const busy = new Set<string>();
        const trace = (inst: string, field: string, column?: string): string => {
          const key = `${inst}.${field}`;
          if (busy.has(key)) throw new Untraceable(`${inst} keeps a running value in ${field}`);
          busy.add(key);
          try {
            const type = typeOf(inst);
            const from = () => {
              const c = into(inst, field);
              if (!c) throw new Untraceable(`${field} on ${inst} isn't connected`);
              return trace(c.FROMINSTANCE, c.FROMFIELD, column);
            };
            if (type === "source definition") {
              const al = aliasOf.get(inst);
              if (!al) throw new Untraceable(`the source ${inst} isn't joined`);
              return col(al, field);
            }
            if (["source qualifier", "filter", "sorter", "update strategy"].includes(type)) return from();
            const t = trans(inst);
            const port = t && kids(t, "TRANSFORMFIELD").find((p) => p.at.NAME === field);
            if (type === "expression") {
              const e = port?.at.EXPRESSION?.trim();
              const pt = (port?.at.PORTTYPE ?? "").toUpperCase();
              if (!port) throw new Untraceable(`${field} is missing on ${inst}`);
              if (/INPUT/.test(pt) && (!e || e === field)) return from();
              if (!e) return "NULL";
              return sqlOf(e, inst, column);
            }
            if (type === "lookup") {
              const pt = (port?.at.PORTTYPE ?? "").toUpperCase();
              if (/^INPUT/.test(pt) && !/LOOKUP/.test(pt)) return from();
              return col(lookup(inst, t!, column, (p) => {
                const c = into(inst, p);
                if (!c) throw new Untraceable(`${p} on ${inst} isn't connected`);
                return trace(c.FROMINSTANCE, c.FROMFIELD, column);
              }), field);
            }
            if (type === "sequence" || type === "sequence generator") throw new Untraceable(`is numbered by ${inst}. Use an identity column or sequence in the warehouse`);
            throw new Untraceable(`comes through ${inst} (${instances.get(inst)?.at.TRANSFORMATION_TYPE ?? type}), which isn't read yet`);
          } finally {
            busy.delete(key);
          }
        };
        const lookup = (inst: string, t: Node, column: string | undefined, input: (port: string) => string): string => {
          const table = attrOf(t, "Lookup table name").replace(/^.*\./, "") || inst;
          const cond = attrOf(t, "Lookup condition");
          const on: ExtraJoin["on"] = [];
          for (const part of cond.split(/\s+AND\s+/i)) {
            const m = part.match(/^\s*([\w$#]+)\s*(=|<=|>=|<>|!=|<|>)\s*([\w$#]+)\s*$/);
            if (!m || m[2] !== "=") {
              note("review", `${inst} has the condition “${part.trim()}”, which isn't a simple match. Add it to the filter or a custom rule.`);
              continue;
            }
            on.push({ left: leftOf(input(m[3])), right: m[1] });
          }
          if (attrOf(t, "Lookup Sql Override")) note("review", `${inst} replaces the lookup query with hand-written SQL. The plain table ${table} is used here.`);
          // the looked-up table may only be known from the transformation's own ports
          if (!sources.has(table) && !targets.has(table))
            addTable({
              name: table, sampleRows: [], source: "ddl", description: `Lookup table from ${inst}`,
              columns: kids(t, "TRANSFORMFIELD").filter((p) => /LOOKUP/i.test(p.at.PORTTYPE ?? "")).map((p) => {
                const ty = toType(p.at.DATATYPE ?? "", Number(p.at.PRECISION ?? 0), Number(p.at.SCALE ?? 0));
                return { name: p.at.NAME, type: ty, category: categorize(ty), nullable: !on.some((o) => o.right === p.at.NAME), pk: on.length === 1 && on[0].right === p.at.NAME ? true : undefined } as Column;
              }),
            });
          else addTable((sources.get(table) ?? targets.get(table))!);
          const def = sources.get(table) ?? targets.get(table);
          const keys = def?.columns.filter((c) => c.pk).map((c) => c.name) ?? [];
          if (def && !(keys.length && keys.every((k) => on.some((o) => o.right === k)))) note("review", `${inst} returns one row per match in PowerCenter. Make sure ${on.map((o) => o.right).join(" + ") || "the lookup column"} is unique in ${table}, or the join can repeat rows.`);
          void column;
          return addJoin({ table, kind: "left", on });
        };
        const sqlOf = (e: string, inst: string, column?: string): string => {
          let ast: Ast;
          try {
            ast = parseExpr(e);
          } catch (x) {
            throw new Untraceable(`has an expression that couldn't be read (${x instanceof Error ? x.message : x}): ${e}`);
          }
          const paren = (s: string) => (/^[\w."']+$|^\w+\([^()]*\)$|^CASE\b[\s\S]*\bEND$/.test(s) ? s : `(${s})`);
          return renderExpr(ast, {
            port: (name) => {
              const t = trans(inst);
              const p = t && kids(t, "TRANSFORMFIELD").find((x) => x.at.NAME.toLowerCase() === name.toLowerCase());
              if (!p) throw new Untraceable(`uses ${name}, which isn't a port on ${inst}`);
              return paren(trace(inst, p.at.NAME, column));
            },
            lookup: (name, args) => {
              const t = [...local.values(), ...reusable.values()].find((x) => x.at.NAME.toLowerCase() === name.toLowerCase());
              if (!t) throw new Untraceable(`calls the lookup ${name}, which isn't in this file`);
              const ports = kids(t, "TRANSFORMFIELD");
              const ins = ports.filter((p) => /^INPUT/i.test(p.at.PORTTYPE ?? "") && !/LOOKUP/i.test(p.at.PORTTYPE ?? ""));
              const ret = ports.find((p) => /RETURN/i.test(p.at.PORTTYPE ?? "")) ?? ports.find((p) => /LOOKUP.*OUTPUT/i.test(p.at.PORTTYPE ?? ""));
              if (!ret) throw new Untraceable(`calls ${name}, which has no return port`);
              return col(lookup(name, t, column, (port) => args[ins.findIndex((p) => p.at.NAME === port)] ?? "NULL"), ret.at.NAME);
            },
            note: (text) => note("review", text, column),
          });
        };

        // filters between source and target
        let merge = false;
        for (const i of up) {
          const t = trans(i);
          if (typeOf(i) === "filter") {
            const cond = attrOf(t, "Filter Condition");
            if (cond && !/^true$/i.test(cond)) {
              try {
                filters.push(sqlOf(cond, i));
              } catch (x) {
                note("review", `The filter ${i} couldn't be read: ${x instanceof Error ? x.message : x}. Original: ${cond}`);
              }
            }
          }
          if (typeOf(i) === "update strategy") {
            const e = attrOf(t, "Update Strategy Expression");
            if (/DD_UPDATE|\b1\b/i.test(e)) merge = true;
            if (/DD_DELETE|DD_REJECT|\b[23]\b/i.test(e)) note("review", `${i} deletes or rejects some rows (${e}). The load here only inserts and updates.`);
          }
        }
        const odd = [...new Set([...up].map(typeOf).filter((t) => !["source definition", "source qualifier", "expression", "filter", "lookup", "sorter", "update strategy", "sequence", "sequence generator"].includes(t)))];
        for (const o of odd) note("skip", `This mapping also uses ${/^[aeiou]/.test(o) ? "an" : "a"} ${o.replace(/\b\w/g, (c) => c.toUpperCase())} transformation, which isn't read yet. Columns that pass through it are left unmapped.`);

        const rows: MapRow[] = tgt.columns.map((tc) => {
          const empty: MapRow = { target: tc.name, source: "", rule: "direct", arg: "", note: "" };
          const c = into(ti.at.NAME, tc.name);
          if (!c) {
            if (tc.pk || tc.nullable === false) note("review", "Required, but nothing is connected to it.", tc.name);
            return empty;
          }
          try {
            return simplify(trace(c.FROMINSTANCE, c.FROMFIELD, tc.name), tc, c, leftOf);
          } catch (x) {
            if (!(x instanceof Untraceable)) throw x;
            note("skip", x.message.replace(/^\w/, (l) => l.toUpperCase()) + ".", tc.name);
            return { ...empty, note: `From ${c.FROMINSTANCE}.${c.FROMFIELD} in PowerCenter` };
          }
        });

        for (const i of ordered) addTable(srcTable(i)!);
        addTable(tgt);
        const mapped = rows.filter((r) => r.source || r.arg).length;
        const keys = tgt.columns.filter((c) => c.pk).map((c) => c.name);
        out.mappings.push({
          id: newId(), name: targetInst.length > 1 ? `${mp.at.NAME} (${ti.at.NAME})` : mp.at.NAME, target: tgt.name, driver: driver.name, rows, updatedAt: now, origin: `PowerCenter ${folder.at.NAME}/${mp.at.NAME}`,
          ...(joins.length ? { joins } : {}),
          ...(filters.length ? { filter: filters.map((f) => (filters.length > 1 && /\bOR\b/i.test(f) ? `(${f})` : f)).join("\n  AND "), filterLang: "duckdb" as const } : {}),
          ...(merge && keys.length ? { load: { mode: "merge" as const, keys, from: "valid_from", to: "valid_to", current: "is_current" } } : {}),
        });
        if (merge) note("review", keys.length ? `The Update Strategy became a Merge on ${keys.join(", ")}.` : "The Update Strategy needs a key. Pick one under Load.");
        out.reports.push({ mapping: mp.at.NAME, target: tgt.name, folder: folder.at.NAME, mapped, total: tgt.columns.length, notes });
      }
    }
    // a file with only sources and targets is still useful
    if (!kids(folder, "MAPPING").length) for (const t of [...sources.values(), ...targets.values()]) addTable(t);
  }
  if (!out.tables.length) throw new Error("The file has no sources, targets or mappings that dataloom can read.");
  // foreign keys to tables that aren't here would dangle
  for (const t of out.tables) for (const c of t.columns) if (c.fk && !out.tables.some((x) => x.name === c.fk!.table)) delete c.fk;
  return out;
}

/** Recognise the shapes that have their own rule, so the mapping stays easy to read and edit. */
function simplify(sql: string, tc: Column, c: Record<string, string>, leftOf: (s: string) => string): MapRow {
  const ref = String.raw`((?:d|x\d+)\.(?:"[^"]+"|[\w$#]+))`;
  const note = `From ${c.FROMINSTANCE}.${c.FROMFIELD} in PowerCenter`;
  const row = (rule: MapRow["rule"], source = "", arg = ""): MapRow => ({ target: tc.name, source, rule, arg, note });
  const is = (re: string) => sql.match(new RegExp(`^${re}$`, "i"));
  let m: RegExpMatchArray | null;
  if ((m = is(ref))) return row("direct", leftOf(m[1]));
  if ((m = is(String.raw`(?:LTRIM\(RTRIM|RTRIM\(LTRIM)\(${ref}\)\)`))) return row("trim", leftOf(m[1]));
  if ((m = is(String.raw`UPPER\((?:LTRIM\(RTRIM|RTRIM\(LTRIM)\(${ref}\)\)\)`))) return row("upper", leftOf(m[1]));
  if ((m = is(String.raw`LOWER\((?:LTRIM\(RTRIM|RTRIM\(LTRIM)\(${ref}\)\)\)`))) return row("lower", leftOf(m[1]));
  if ((m = is(String.raw`TRY_STRPTIME\(${ref}, '([^']*)'\)`))) return row("parse_date", leftOf(m[1]), m[2]);
  if ((m = is(String.raw`'((?:[^']|'')*)'`))) return row("constant", "", m[1].replace(/''/g, "'"));
  if ((m = is(String.raw`-?\d+(?:\.\d+)?`))) return row("constant", "", m[0]);
  return { ...row("custom", "", sql), lang: "duckdb" };
}
