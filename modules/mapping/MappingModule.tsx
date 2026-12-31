"use client";
import { AlertOctagon, AlertTriangle, ArrowRightLeft, CheckCircle2, Copy, Download, FileSpreadsheet, GitMerge, Loader2, Play, Plus, Sparkles, Trash2, Wand2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodeEditor from "@/components/CodeEditor";
import ResultTable, { download } from "@/components/ResultTable";
import { Badge, Button, cx, Empty, Panel, Tabs } from "@/components/ui";
import { runQuery } from "@/lib/duckdb";
import { registerFileTable } from "@/lib/files";
import { autoMap, checkQueries, context, dbtModel, demoEdi214, demoMapping, insertSQL, previewSQL, RULES, STTM_HEADERS, sttmCSV, sttmRows, type Check, type Mapping, type MapRow, type Rule } from "@/lib/mapping";
import { uid, useRuntime, useWorkspace } from "@/lib/store";
import { DIALECTS } from "@/lib/types";

type View = "preview" | "checks" | "sql" | "dbt" | "sttm";

const field = "h-8 w-full min-w-0 rounded-md border border-ink-600 bg-ink-850 px-2 text-xs text-zinc-200 outline-none focus:border-cyan-400/60";

function newMapping(tables: { name: string; source: string }[]): Mapping {
  const target = tables.find((t) => t.source !== "file") ?? tables[0];
  const driver = tables.find((t) => t.source === "file" && t.name !== target?.name) ?? tables.find((t) => t.name !== target?.name) ?? target;
  return { id: uid(), name: `${driver?.name ?? "source"} to ${target?.name ?? "target"}`, target: target?.name ?? "", driver: driver?.name ?? "", rows: [], updatedAt: Date.now() };
}

export default function MappingModule() {
  const tables = useWorkspace((s) => s.activeTables);
  const dialect = useWorkspace((s) => s.activeDialect);
  const saved = useWorkspace((s) => s.savedMappings);
  const activeId = useWorkspace((s) => s.activeMappingId);
  const dbStatus = useRuntime((s) => s.dbStatus);
  const loadedVersion = useRuntime((s) => s.loadedVersion);
  const dataVersion = useWorkspace((s) => s.dataVersion);
  const m = saved.find((x) => x.id === activeId) ?? null;
  const ctx = useMemo(() => (m ? context(m, tables, dialect) : null), [m, tables, dialect]);
  const [view, setView] = useState<View>("checks");
  const [preview, setPreview] = useState<{ columns: string[]; rows: Record<string, unknown>[] } | null>(null);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const pendingRun = useRef(false);
  const ready = dbStatus === "ready" && loadedVersion === dataVersion;

  const save = useCallback((next: Mapping) => useWorkspace.getState().saveMapping(next), []);
  const setRows = (rows: MapRow[]) => m && save({ ...m, rows });
  const setRow = (target: string, patch: Partial<MapRow>) => m && setRows(m.rows.map((r) => (r.target === target ? { ...r, ...patch, auto: undefined } : r)));

  // make sure every target column has a row, auto-mapping new ones
  useEffect(() => {
    if (!m || !ctx) return;
    const missing = ctx.target.columns.some((c) => !m.rows.some((r) => r.target === c.name)) || m.rows.some((r) => !ctx.target.columns.some((c) => c.name === r.target));
    if (missing) save({ ...m, rows: autoMap(ctx.target, ctx.options, m.rows).map((r) => m.rows.find((x) => x.target === r.target && x.auto === undefined) ?? r) });
  }, [m, ctx, save]);

  useEffect(() => {
    setPreview(null);
    setChecks(null);
    setErr(null);
  }, [activeId]);

  const validate = async () => {
    if (!m || !ctx) return;
    setBusy(true);
    setErr(null);
    try {
      const p = await runQuery(`${previewSQL(m, ctx)}\nLIMIT 100`);
      setPreview({ columns: p.columns, rows: p.rows });
      const q = checkQueries(m, ctx, tables);
      const r = await runQuery(q.sql);
      setChecks(q.describe(r.rows[0]));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setView("checks");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (pendingRun.current && ready && m && ctx && m.rows.length) {
      pendingRun.current = false;
      validate();
    }
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const loadDemo = async () => {
    setDemoBusy(true);
    try {
      const ws = useWorkspace.getState();
      if (!ws.activeTables.some((t) => t.name === "shipment_events")) ws.loadSample("logistics");
      await registerFileTable("raw_edi_214", "csv", demoEdi214(), "Demo: raw EDI 214 carrier status messages, one row per AT7 segment");
      const existing = useWorkspace.getState().savedMappings.find((x) => x.name === "EDI 214 to shipment_events");
      save(demoMapping(existing?.id ?? uid()));
      setView("checks");
      pendingRun.current = true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDemoBusy(false);
    }
  };

  const counts = m && ctx ? { mapped: ctx.target.columns.filter((c) => m.rows.some((r) => r.target === c.name && (r.source || ((r.rule === "constant" || r.rule === "custom") && r.arg.trim())))).length, total: ctx.target.columns.length } : null;
  const sql = m && ctx ? insertSQL(m, ctx, dialect) : "";
  const dbt = m && ctx ? dbtModel(m, ctx, dialect) : null;
  const sttm = m && ctx ? sttmRows(m, ctx, dialect) : [];
  const errors = checks?.filter((c) => c.level === "error").length ?? 0;
  const warns = checks?.filter((c) => c.level === "warn").length ?? 0;

  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Mapping" value={activeId ?? ""} onChange={(e) => useWorkspace.getState().setActiveMapping(e.target.value || null)} className="h-9 w-full min-w-0 rounded-lg border border-ink-600 bg-ink-800 px-2.5 text-[12.5px] text-zinc-200 outline-none sm:w-64">
        <option value="">{saved.length ? "Open a mapping…" : "No mappings yet"}</option>
        {saved.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </select>
      <Button onClick={() => save(newMapping(tables))} disabled={!tables.length}>
        <Plus className="size-4" /> New
      </Button>
      <Button onClick={loadDemo} loading={demoBusy} disabled={dbStatus !== "ready"} title="Load the logistics sample, a raw EDI 214 extract and a finished mapping to shipment_events">
        {!demoBusy && <Sparkles className="size-4 text-amber-400" />} EDI 214 demo
      </Button>
      {m && (
        <Button variant="danger" size="md" onClick={() => confirm(`Delete the mapping “${m.name}”?`) && useWorkspace.getState().deleteMapping(m.id)} title="Delete this mapping">
          <Trash2 className="size-4" />
        </Button>
      )}
    </div>
  );

  if (!m)
    return (
      <div className="mx-auto flex max-w-7xl flex-col gap-3 p-3 md:p-4">
        {header}
        <Panel>
          <Empty
            icon={<GitMerge className="size-5" />}
            title="Map a source to a target"
            body="Pick a target table and the source that feeds it. dataloom matches columns by name, lets you set a rule per column, checks the result on the data in your browser, and writes the INSERT, a dbt model and the source-to-target mapping sheet."
            action={
              <Button variant="primary" onClick={loadDemo} loading={demoBusy} disabled={dbStatus !== "ready"}>
                {!demoBusy && <Sparkles className="size-4" />} Try the EDI 214 demo
              </Button>
            }
          />
        </Panel>
      </div>
    );

  return (
    <div className="mx-auto flex max-w-[1500px] flex-col gap-3 p-3 md:p-4">
      {header}
      <Panel
        title={<input aria-label="Mapping name" value={m.name} onChange={(e) => save({ ...m, name: e.target.value })} className="w-full min-w-0 bg-transparent text-[13px] font-semibold text-zinc-100 outline-none" />}
        icon={<GitMerge className="size-4" />}
        actions={counts && <Badge tone={counts.mapped === counts.total ? "emerald" : "amber"}>{`${counts.mapped}/${counts.total} mapped`}</Badge>}
      >
        <div className="flex flex-col gap-2 border-b border-ink-700 p-3 md:flex-row md:items-end">
          <label className="min-w-0 flex-1">
            <span className="mb-1 block text-[10.5px] font-semibold tracking-wider text-zinc-500 uppercase">Source (drives the rows)</span>
            <select aria-label="Source table" value={m.driver} onChange={(e) => save({ ...m, driver: e.target.value, name: m.name === `${m.driver} to ${m.target}` ? `${e.target.value} to ${m.target}` : m.name, rows: m.rows.map((r) => ({ ...r, source: "", auto: 0 })) })} className={cx(field, "h-9 font-mono")}>
              {tables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <ArrowRightLeft className="mx-auto hidden size-4 shrink-0 text-zinc-600 md:mb-2.5 md:block" />
          <label className="min-w-0 flex-1">
            <span className="mb-1 block text-[10.5px] font-semibold tracking-wider text-zinc-500 uppercase">Target</span>
            <select aria-label="Target table" value={m.target} onChange={(e) => save({ ...m, target: e.target.value, name: m.name === `${m.driver} to ${m.target}` ? `${m.driver} to ${e.target.value}` : m.name, rows: [] })} className={cx(field, "h-9 font-mono")}>
              {tables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex gap-2">
            <Button onClick={() => ctx && save({ ...m, rows: autoMap(ctx.target, ctx.options, m.rows.map((r) => ({ ...r, auto: r.auto ?? undefined }))) })} disabled={!ctx} title="Match unmapped columns by name. Your own choices are kept.">
              <Wand2 className="size-4" /> Auto-map
            </Button>
            <Button variant="primary" onClick={validate} loading={busy} disabled={!ctx || !ready}>
              {!busy && <Play className="size-4" />} Check & preview
            </Button>
          </div>
        </div>
        {ctx && ctx.nodes.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-ink-700 px-3 py-2 text-[11px] text-zinc-500">
            Lookups through foreign keys:
            {ctx.nodes.slice(1).map((n) => (
              <span key={n.key} className="rounded bg-violet-400/10 px-1.5 py-0.5 font-mono text-violet-300">
                {n.label}
              </span>
            ))}
          </div>
        )}
        {!ctx && <p className="p-3 text-xs text-amber-300">One of these tables isn't in the workspace any more. Pick the source and target again.</p>}
        {ctx && (
          <div className="overflow-x-auto">
            <div className="hidden min-w-[900px] grid-cols-[minmax(200px,1.1fr)_minmax(200px,1.5fr)_minmax(150px,1fr)_minmax(130px,1fr)_minmax(160px,1.3fr)] gap-2 border-b border-ink-700 bg-ink-850/60 px-3 py-1.5 text-[10.5px] font-semibold tracking-wider text-zinc-500 uppercase md:grid">
              <span>Target column</span>
              <span>Source column</span>
              <span>Rule</span>
              <span>Value / format</span>
              <span>Business rule / notes</span>
            </div>
            <div className="divide-y divide-ink-800">
              {ctx.target.columns.map((tc) => {
                const r = m.rows.find((x) => x.target === tc.name) ?? { target: tc.name, source: "", rule: "direct" as Rule, arg: "", note: "" };
                const rule = RULES.find((x) => x.id === r.rule)!;
                const required = tc.pk || tc.nullable === false;
                const flagged = checks?.filter((c) => c.column === tc.name && c.level !== "ok") ?? [];
                const unmapped = !r.source && !((r.rule === "constant" || r.rule === "custom") && r.arg.trim());
                return (
                  <div key={tc.name} className={cx("grid grid-cols-1 gap-1.5 px-3 py-2 md:min-w-[900px] md:grid-cols-[minmax(200px,1.1fr)_minmax(200px,1.5fr)_minmax(150px,1fr)_minmax(130px,1fr)_minmax(160px,1.3fr)] md:items-center md:gap-2", flagged.some((f) => f.level === "error") && "bg-rose-500/5")}>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span className="font-mono text-[12.5px] break-all text-zinc-100" title={tc.name}>
                        {tc.name}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-500">{tc.type.toLowerCase()}</span>
                      {tc.pk ? <Badge tone="amber">PK</Badge> : required ? <Badge tone="zinc">req</Badge> : null}
                      {r.auto !== undefined && r.auto > 0 && <Badge tone={r.auto >= 90 ? "emerald" : "cyan"} className="whitespace-nowrap">{`auto ${r.auto}%`}</Badge>}
                    </div>
                    <select aria-label={`Source for ${tc.name}`} value={r.source} onChange={(e) => setRow(tc.name, { source: e.target.value })} className={cx(field, "font-mono", unmapped && required && "border-rose-500/50")}>
                      <option value="">{r.rule === "constant" || r.rule === "custom" ? "(none)" : "Not mapped"}</option>
                      {ctx.nodes.map((n) => (
                        <optgroup key={n.key} label={n.key === "d" ? `${n.table} (source)` : n.label}>
                          {ctx.options
                            .filter((o) => o.node.key === n.key)
                            .map((o) => (
                              <option key={o.value} value={o.value}>
                                {n.key === "d" ? "" : `${n.alias}.`}
                                {o.column.name} · {o.column.type.toLowerCase()}
                              </option>
                            ))}
                        </optgroup>
                      ))}
                    </select>
                    <select aria-label={`Rule for ${tc.name}`} value={r.rule} title={rule.hint} onChange={(e) => setRow(tc.name, { rule: e.target.value as Rule, arg: e.target.value === "parse_date" && !r.arg ? "%Y-%m-%d" : r.arg })} className={field}>
                      {RULES.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                    {rule.needsArg ? <input aria-label={`${rule.needsArg} for ${tc.name}`} value={r.arg} onChange={(e) => setRow(tc.name, { arg: e.target.value })} placeholder={rule.needsArg} className={cx(field, "font-mono")} /> : <span className="hidden text-[11px] text-zinc-600 md:block">{rule.hint}</span>}
                    <input aria-label={`Notes for ${tc.name}`} value={r.note} onChange={(e) => setRow(tc.name, { note: e.target.value })} placeholder="Business rule, source field, owner…" className={field} />
                    {flagged.length > 0 && (
                      <div className="col-span-full flex flex-wrap gap-x-3 text-[11px]">
                        {flagged.map((f, i) => (
                          <span key={i} className={f.level === "error" ? "text-rose-300" : "text-amber-300"}>
                            {f.text}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </Panel>

      {ctx && (
        <Panel
          bodyClass="flex flex-col"
          title={
            <div className="max-w-full overflow-x-auto">
              <Tabs
                size="sm"
                value={view}
                onChange={setView}
                items={[
                  { id: "checks", label: checks ? `Checks${errors ? ` (${errors})` : ""}` : "Checks" },
                  { id: "preview", label: "Preview" },
                  { id: "sql", label: "INSERT SQL" },
                  { id: "dbt", label: "dbt model" },
                  { id: "sttm", label: "Mapping sheet" },
                ]}
              />
            </div>
          }
          actions={
            view === "sttm" ? (
              <Button size="sm" onClick={() => download(`${m.target}_sttm.csv`, sttmCSV(m, ctx, dialect), "text/csv")}>
                <FileSpreadsheet className="size-3.5" /> CSV
              </Button>
            ) : view === "sql" || view === "dbt" ? (
              <>
                <Button size="sm" onClick={() => (navigator.clipboard.writeText(view === "sql" ? sql : dbt!.sql), useRuntime.getState().toast("Copied"))}>
                  <Copy className="size-3.5" />
                </Button>
                <Button size="sm" onClick={() => (view === "sql" ? download(`load_${m.target}.sql`, sql, "text/sql") : (download(`${m.target}.sql`, dbt!.sql, "text/sql"), download(`${m.target}.yml`, dbt!.yml, "text/yaml")))}>
                  <Download className="size-3.5" /> {view === "sql" ? ".sql" : ".sql + .yml"}
                </Button>
              </>
            ) : null
          }
        >
          {view === "checks" && (
            <div className="space-y-1.5 p-3">
              {err && <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 font-mono text-[11px] whitespace-pre-wrap text-rose-200">{err}</div>}
              {!checks && !err && <p className="text-xs text-zinc-500">{busy ? "Running…" : "Press Check & preview to run the mapping on the data in your browser. dataloom counts values that won't convert, required columns left empty, duplicate keys and lookups that find nothing."}</p>}
              {checks && (
                <div className="mb-1 flex gap-1.5">
                  {errors > 0 && <Badge tone="rose">{errors} to fix</Badge>}
                  {warns > 0 && <Badge tone="amber">{warns} to review</Badge>}
                </div>
              )}
              {checks?.map((c, i) => (
                <div key={i} className={cx("flex items-start gap-2 rounded-lg border p-2 text-xs", c.level === "error" ? "border-rose-500/30 bg-rose-500/5" : c.level === "warn" ? "border-amber-500/25 bg-amber-500/5" : "border-emerald-500/30 bg-emerald-500/5")}>
                  {c.level === "error" ? <AlertOctagon className="mt-0.5 size-3.5 shrink-0 text-rose-400" /> : c.level === "warn" ? <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-400" /> : <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-400" />}
                  {c.column && <span className="font-mono text-cyan-300">{c.column}</span>}
                  <span className="text-zinc-300">{c.text}</span>
                </div>
              ))}
            </div>
          )}
          {view === "preview" && (preview ? <ResultTable columns={preview.columns} rows={preview.rows} className="max-h-[55vh]" /> : <Empty icon={busy ? <Loader2 className="size-5 animate-spin" /> : <Play className="size-5" />} title="No preview yet" body="Press Check & preview to see the first 100 target rows." />)}
          {view === "sql" && (
            <div className="max-h-[60vh] min-h-[260px] overflow-auto">
              <CodeEditor value={sql} readOnly dialect={dialect} />
            </div>
          )}
          {view === "dbt" && dbt && (
            <div className="grid max-h-[60vh] min-h-[260px] overflow-auto lg:grid-cols-2">
              <CodeEditor value={dbt.sql} readOnly dialect={dialect} />
              <div className="border-t border-ink-700 lg:border-t-0 lg:border-l">
                <CodeEditor value={dbt.yml} readOnly language="yaml" />
              </div>
            </div>
          )}
          {view === "sttm" && (
            <div className="flex min-h-0 flex-col">
              <p className="border-b border-ink-700 px-3 py-2 text-[11px] text-zinc-500">The source-to-target mapping sheet, with types for {DIALECTS.find((x) => x.id === dialect)?.label}. The CSV opens in Excel.</p>
              <ResultTable columns={STTM_HEADERS} rows={sttm.map((r) => Object.fromEntries(STTM_HEADERS.map((h, i) => [h, r[i]])))} className="max-h-[55vh]" dense />
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}
