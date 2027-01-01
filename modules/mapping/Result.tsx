"use client";
import { Copy } from "lucide-react";
import CodeEditor from "@/components/CodeEditor";
import ResultTable from "@/components/ResultTable";
import { cx, Empty, IconButton, Notice, Stat, Tabs } from "@/components/ui";
import { dbtFiles, type LoadEffect } from "@/lib/load";
import { STTM_HEADERS, sttmRows, type Check, type Ctx, type Mapping } from "@/lib/mapping";
import { useRuntime } from "@/lib/store";
import { DIALECTS, type Dialect } from "@/lib/types";

export type View = "checks" | "effect" | "preview" | "sql" | "dbt" | "sheet";
export interface ResultData {
  busy: boolean;
  checks?: Check[];
  preview?: { columns: string[]; rows: Record<string, unknown>[] };
  error?: string;
  problems?: string[];
  effect?: LoadEffect;
  effectError?: string;
}

const LABEL: Record<string, string> = { insert: "New", update: "Update", "new version": "New version", same: "Unchanged", repeat: "Repeated key", "no key": "No key", older: "Older" };
const n = (x: number) => x.toLocaleString();

export default function Result({ m, ctx, dialect, data, view, setView, sql }: { m: Mapping; ctx: Ctx; dialect: Dialect; data: ResultData; view: View; setView: (v: View) => void; sql: string }) {
  const errors = data.checks?.filter((c) => c.level === "error") ?? [];
  const warns = data.checks?.filter((c) => c.level === "warn") ?? [];
  const name = DIALECTS.find((x) => x.id === dialect)!.label;
  const copy = (t: string) => (navigator.clipboard.writeText(t), useRuntime.getState().toast("Copied"));
  const dbt = view === "dbt" ? dbtFiles(m, ctx, dialect) : [];
  const e = data.effect;
  return (
    <>
      <div className="flex shrink-0 items-center border-b border-ink-700 px-2 md:px-4">
        <Tabs size="sm" label="Result" value={view} onChange={setView} items={[{ id: "checks", label: "Checks" }, { id: "effect", label: "What changes" }, { id: "preview", label: "Rows" }, { id: "sql", label: "SQL" }, { id: "dbt", label: "dbt" }, { id: "sheet", label: "Sheet" }]} />
        {view === "sql" && (
          <IconButton label="Copy the load script" className="ml-auto" onClick={() => copy(sql)}>
            <Copy className="size-4" />
          </IconButton>
        )}
      </div>
      <div className={cx("min-h-0 flex-1 overflow-auto transition-opacity", data.busy && view !== "sql" && "opacity-60")}>
        {view === "checks" && (
          <div className="space-y-5 px-4 py-5 md:px-6">
            {data.error && (
              <Notice tone="rose">
                The mapping can&apos;t run yet.
                <pre className="mt-1.5 font-mono text-xs whitespace-pre-wrap text-silk-400">{data.error}</pre>
              </Notice>
            )}
            {data.problems?.map((p) => (
              <Notice key={p} tone="rose">
                {p}
              </Notice>
            ))}
            {!data.checks && !data.error && <p className="text-sm text-silk-500">Checking the mapping on the rows in your browser.</p>}
            {data.checks && !errors.length && !warns.length && !data.problems?.length && (
              <div>
                <p className="display text-base text-good-300">{data.checks.find((c) => c.level === "ok")?.text}</p>
                <p className="mt-1.5 max-w-[60ch] text-sm leading-relaxed text-silk-400">Every value converts to its target type, required columns are filled, and every reference points at a row that exists.</p>
              </div>
            )}
            {[
              { list: errors, title: "To fix", dot: "bg-bad-400" },
              { list: warns, title: "To review", dot: "bg-warn-400" },
            ].map(
              (g) =>
                g.list.length > 0 && (
                  <section key={g.title}>
                    <h3 className="text-sm font-semibold text-silk-100">
                      {g.title} <span className="font-normal text-silk-500">{g.list.length}</span>
                    </h3>
                    <ul className="mt-2 border-t border-ink-700">
                      {g.list.map((c, i) => (
                        <li key={i} className="flex items-baseline gap-3 border-b border-ink-700 py-2.5 text-sm">
                          <span aria-hidden className={cx("size-1.5 shrink-0 -translate-y-px rounded-full", g.dot)} />
                          <span className="min-w-0 text-silk-300">
                            {c.column && <span className="mr-2 font-mono text-xs text-silk-100">{c.column}</span>}
                            {c.text}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ),
            )}
          </div>
        )}
        {view === "effect" && (
          <div className="flex min-h-full flex-col">
            {data.effectError && <Notice tone="rose" className="m-5">{data.effectError}</Notice>}
            {!e && !data.effectError && <Empty title={data.problems?.length || data.error ? "Nothing to show yet" : "Working it out"} body={data.problems?.[0] ?? (data.error ? "Fix the mapping first. The reason is under Checks." : "Comparing the mapped rows with the target.")} />}
            {e && (
              <>
                <div className="px-4 pt-5 md:px-6">
                  <p className="max-w-[64ch] text-sm leading-relaxed text-silk-300">{sentence(e, m.target)}</p>
                  <dl className="mt-5 flex flex-wrap gap-x-8 gap-y-4 pb-5">
                    <Stat label="Rows read" value={n(e.read)} />
                    {e.mode === "full" && <Stat label="Removed first" value={n(e.remove)} tone={e.remove ? "amber" : "zinc"} />}
                    <Stat label="New" value={n(e.insert)} tone={e.insert ? "emerald" : "zinc"} />
                    {(e.mode === "merge" || e.mode === "scd2") && <Stat label={e.mode === "merge" ? "Updated" : "New versions"} value={n(e.update)} tone={e.update ? "cyan" : "zinc"} />}
                    {(e.mode === "merge" || e.mode === "scd2") && <Stat label="Unchanged" value={n(e.same)} />}
                    {e.repeats > 0 && <Stat label="Repeated keys" value={n(e.repeats)} tone="amber" />}
                    {e.older > 0 && <Stat label="Older, left out" value={n(e.older)} />}
                    {e.noKey > 0 && <Stat label="Without a key" value={n(e.noKey)} tone="rose" />}
                  </dl>
                  {e.already > 0 && <Notice tone="amber" className="mb-5">{n(e.already)} of these rows have a key that is already in {m.target}. Append would store them twice. Merge would not.</Notice>}
                </div>
                <ResultTable columns={e.columns.filter((c) => c !== "changes" || e.rows.some((r) => r.changes))} rows={e.rows.map((r) => ({ ...r, action: LABEL[String(r.action)] ?? r.action, ...("changes" in r ? { changes: r.changes || "" } : {}) }))} className="min-h-64 flex-1 border-t border-ink-700" highlight={(r, c) => c === "action" && (r.action === "Update" || r.action === "New version")} />
              </>
            )}
          </div>
        )}
        {view === "preview" && (data.preview ? <ResultTable columns={data.preview.columns} rows={data.preview.rows} className="h-full" /> : <Empty title="No rows yet" body={data.error ? "Fix the mapping first. The reason is under Checks." : "The first 100 mapped rows appear here."} />)}
        {view === "sql" && <CodeEditor value={sql} readOnly dialect={dialect} />}
        {view === "dbt" &&
          dbt.map((f) => (
            <section key={f.name} className="border-b border-ink-700">
              <div className="flex items-center justify-between px-4 pt-3 md:px-6">
                <h3 className="font-mono text-xs text-silk-300">{f.name}</h3>
                <IconButton label={`Copy ${f.name}`} onClick={() => copy(f.content)}>
                  <Copy className="size-4" />
                </IconButton>
              </div>
              <CodeEditor value={f.content} readOnly language={f.language === "yaml" ? "yaml" : "sql"} dialect={dialect} />
            </section>
          ))}
        {view === "sheet" && (
          <div className="flex h-full flex-col">
            <p className="px-4 py-3 text-sm text-silk-400 md:px-6">The source-to-target sheet, with {name} types. Under Get the code you can save it as Excel, edit it there and bring it back in.</p>
            <ResultTable columns={STTM_HEADERS} rows={sttmRows(m, ctx, dialect).map((r) => Object.fromEntries(STTM_HEADERS.map((h, i) => [h, r[i]])))} className="min-h-0 flex-1 border-t border-ink-700" />
          </div>
        )}
      </div>
      {view === "checks" && data.checks && (
        <p className="shrink-0 border-t border-ink-700 px-4 py-2.5 text-xs text-silk-500 md:px-6">
          Checked on {n(Number(data.effect?.read ?? data.preview?.rows.length ?? 0))} rows of {ctx.driver.name} in this browser{ctx.driver.source !== "file" ? ". They are sample rows, so add a real extract to test your own data" : ""}.
        </p>
      )}
    </>
  );
}

function sentence(e: LoadEffect, target: string): string {
  const s = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;
  if (e.mode === "full") return `This load would empty ${target} (${s(e.remove, "row")}) and fill it with ${s(e.insert, "row")}.`;
  if (e.mode === "append") return `This load would add ${s(e.insert, "row")} to ${target}.`;
  const nothing = !e.insert && !e.update;
  if (nothing) return `Nothing would change. Every row is already in ${target} as it should be.`;
  const add = e.insert ? `add ${s(e.insert, "new key")} to ${target}` : "";
  const change = !e.update ? "" : e.mode === "merge" ? `update ${s(e.update, "row")} already in ${e.insert ? "it" : target}` : `start ${s(e.update, "new version")}, closing the ${e.update === 1 ? "one it replaces" : "ones they replace"}`;
  return `This load would ${[add, change].filter(Boolean).join(" and ")}.${!e.update && e.same ? " Nothing already there would change." : ""}`;
}
