"use client";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, cx, fieldClass, IconButton, Select } from "@/components/ui";
import { inDialect, type Ctx, type ExtraJoin, type Mapping } from "@/lib/mapping";
import { uid } from "@/lib/store";
import type { Dialect, Table } from "@/lib/types";

/** Row filter and joins. Foreign keys are followed on their own; anything else is added here. */
export default function Joins({ m, ctx, tables, dialect, save }: { m: Mapping; ctx: Ctx; tables: Table[]; dialect: Dialect; save: (m: Mapping) => void }) {
  const joins = m.joins ?? [];
  const auto = ctx.nodes.filter((n) => n.key !== "d" && !n.extra);
  const [open, setOpen] = useState(false);
  const filter = m.filter ? (m.filterLang && m.filterLang !== dialect ? inDialect(m.filter, m.filterLang, dialect) : m.filter) : "";
  const setJoin = (id: string, p: Partial<ExtraJoin>) => save({ ...m, joins: joins.map((j) => (j.id === id ? { ...j, ...p } : j)) });
  const remove = (j: ExtraJoin) => {
    const gone = `x:${j.id}`;
    save({ ...m, joins: joins.filter((x) => x.id !== j.id), rows: m.rows.map((r) => (r.source.startsWith(`${gone}::`) ? { ...r, source: "" } : r)) });
  };
  const add = () => {
    const t = tables.find((x) => x.name !== m.driver && x.name !== m.target) ?? tables[0];
    save({ ...m, joins: [...joins, { id: uid(), table: t.name, kind: "left", on: [{ left: `d::${ctx.driver.columns[0].name}`, right: t.columns.find((c) => c.pk)?.name ?? t.columns[0].name }] }] });
  };
  const used = ctx.nodes.filter((n) => n.extra || (n.key !== "d" && m.rows.some((r) => r.source.startsWith(n.key) && (r.source.startsWith(`${n.key}::`) || r.source.startsWith(`${n.key}>`))))).length;
  const summary = [m.filter ? "Filtered" : "Every row", used ? `${used} joined table${used === 1 ? "" : "s"}` : "no joins"].join(", ");
  return (
    <section className="px-4 pt-4 md:px-6">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex max-w-full flex-wrap items-baseline gap-x-2 rounded-sm text-left">
        <h2 className="display text-base text-silk-100">Rows and joins</h2>
        <span className="text-sm text-silk-500">{summary}</span>
        <span className="text-sm text-thread-300">{open ? "Hide" : "Edit"}</span>
      </button>
      {open && (
        <div className="mt-3 space-y-5">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-silk-300">Only load rows where</span>
            <textarea rows={Math.max(1, filter.split("\n").length)} spellCheck={false} value={filter} onChange={(e) => save({ ...m, filter: e.target.value, filterLang: dialect })} placeholder="d.status <> 'cancelled'" className={cx(fieldClass, "h-auto min-h-9 resize-y py-2 font-mono text-xs pointer-coarse:h-auto")} />
          </label>
          <div>
            <div className="mb-1.5 text-xs font-medium text-silk-300">Joined tables</div>
            <ul className="border-t border-ink-700 text-sm">
              <li className="flex items-baseline gap-3 border-b border-ink-700 py-2">
                <code className="w-7 shrink-0 font-mono text-xs text-thread-300">d</code>
                <span className="font-mono text-xs text-silk-100">{m.driver}</span>
                <span className="ml-auto text-xs text-silk-500">source</span>
              </li>
              {auto.map((n) => (
                <li key={n.key} className="flex items-baseline gap-3 border-b border-ink-700 py-2">
                  <code className="w-7 shrink-0 font-mono text-xs text-thread-300">{n.alias}</code>
                  <span className="min-w-0 truncate font-mono text-xs text-silk-100">{n.table}</span>
                  <span className="ml-auto truncate text-xs text-silk-500">follows {n.fkColumn}</span>
                </li>
              ))}
              {ctx.nodes
                .filter((n) => n.extra)
                .map((n) => {
                  const j = n.extra!;
                  const t = tables.find((x) => x.name === j.table);
                  const lefts = ctx.options.filter((o) => o.node.key !== n.key && ctx.nodes.indexOf(o.node) < ctx.nodes.indexOf(n));
                  return (
                    <li key={n.key} className="border-b border-ink-700 py-3">
                      <div className="flex items-center gap-3">
                        <code className="w-7 shrink-0 font-mono text-xs text-thread-300">{n.alias}</code>
                        <Select label="Joined table" mono value={j.table} onChange={(v) => setJoin(j.id, { table: v, on: j.on.map((o) => ({ ...o, right: tables.find((x) => x.name === v)?.columns.find((c) => c.pk)?.name ?? tables.find((x) => x.name === v)?.columns[0].name ?? "" })) })} options={tables.map((x) => ({ id: x.name, label: x.name }))} className="min-w-0 flex-1" />
                        <Select label="Kind of join" value={j.kind} onChange={(v) => setJoin(j.id, { kind: v as ExtraJoin["kind"] })} options={[{ id: "left", label: "Keep all rows" }, { id: "inner", label: "Matches only" }]} className="w-36" />
                        <IconButton label={`Remove the join to ${j.table}`} onClick={() => remove(j)}>
                          <Trash2 className="size-4" />
                        </IconButton>
                      </div>
                      {j.on.map((o, i) => (
                        <div key={i} className="mt-2 flex items-center gap-2 pl-10">
                          <Select label="Column on the joined table" mono value={o.right} onChange={(v) => setJoin(j.id, { on: j.on.map((x, k) => (k === i ? { ...x, right: v } : x)) })} options={(t?.columns ?? []).map((c) => ({ id: c.name, label: c.name }))} className="min-w-0 flex-1" />
                          <span className="text-silk-500">=</span>
                          {o.left.startsWith("expr:") ? (
                            <code className="min-w-0 flex-1 truncate font-mono text-xs text-silk-400" title={o.left.slice(5)}>
                              {o.left.slice(5)}
                            </code>
                          ) : (
                            <Select label="Column it matches" mono value={o.left} onChange={(v) => setJoin(j.id, { on: j.on.map((x, k) => (k === i ? { ...x, left: v } : x)) })} options={lefts.map((l) => ({ id: l.value, label: `${l.node.alias}.${l.column.name}` }))} className="min-w-0 flex-1" />
                          )}
                          <IconButton label="Remove this condition" disabled={j.on.length < 2} onClick={() => setJoin(j.id, { on: j.on.filter((_, k) => k !== i) })}>
                            <Trash2 className="size-3.5" />
                          </IconButton>
                        </div>
                      ))}
                      <button type="button" onClick={() => setJoin(j.id, { on: [...j.on, { left: lefts[0]?.value ?? "d::", right: t?.columns[0].name ?? "" }] })} className="mt-2 ml-10 rounded-sm text-xs text-thread-300 hover:text-thread-200">
                        Add a condition
                      </button>
                    </li>
                  );
                })}
            </ul>
            <Button size="sm" variant="ghost" className="mt-2 -ml-2" onClick={add} disabled={tables.length < 2}>
              <Plus className="size-3.5" /> Join another table
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
