"use client";
import { ChevronDown, Copy, Download, MoreHorizontal, Plus, Trash2, Wand2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pickFiles } from "@/components/Intake";
import { download } from "@/components/ResultTable";
import { Button, cx, Empty, fieldClass, Menu, Page, Segmented, Select, Tabs, type MenuItem } from "@/components/ui";
import { runQuery } from "@/lib/duckdb";
import { loadLogisticsDemo } from "@/lib/intake";
import { dbtFiles, LOAD_MODES, loadEffect, loadOf, loadProblems, loadSQL, managedColumns, missingHistory } from "@/lib/load";
import { autoMap, checkQueries, context, inDialect, previewSQL, rowExpr, RULES, STTM_HEADERS, sttmCSV, sttmRows, type Check, type Ctx, type LoadConfig, type Mapping, type MapRow, type Rule } from "@/lib/mapping";
import { draftPipeline, zipFiles } from "@/lib/pipeline";
import { uid, useRuntime, useWorkspace } from "@/lib/store";
import { DIALECTS, type Column, type Dialect, type Table } from "@/lib/types";
import { writeXlsx } from "@/lib/xlsx";
import Joins from "./Joins";
import Result, { type ResultData, type View } from "./Result";

const saveBytes = (name: string, bytes: Uint8Array, type: string) => {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

function newMapping(tables: Table[]): Mapping {
  const target = tables.find((t) => t.source !== "file") ?? tables[0];
  const driver = tables.find((t) => t.source === "file" && t.name !== target?.name) ?? tables.find((t) => t.name !== target?.name) ?? target;
  return { id: uid(), name: `${driver?.name ?? "source"} to ${target?.name ?? "target"}`, target: target?.name ?? "", driver: driver?.name ?? "", rows: [], updatedAt: Date.now() };
}

const isMapped = (r: MapRow | undefined) => !!r && (!!r.source || ((r.rule === "constant" || r.rule === "custom") && !!r.arg.trim()));

export default function MappingModule() {
  const router = useRouter();
  const tables = useWorkspace((s) => s.activeTables);
  const dialect = useWorkspace((s) => s.activeDialect);
  const saved = useWorkspace((s) => s.savedMappings);
  const activeId = useWorkspace((s) => s.activeMappingId);
  const pipelines = useWorkspace((s) => s.savedPipelines);
  const dataVersion = useWorkspace((s) => s.dataVersion);
  const dbStatus = useRuntime((s) => s.dbStatus);
  const loadedVersion = useRuntime((s) => s.loadedVersion);
  const toast = useRuntime((s) => s.toast);
  const m = saved.find((x) => x.id === activeId) ?? saved[0] ?? null;
  const ctx = useMemo(() => (m ? context(m, tables, dialect) : null), [m, tables, dialect]);
  const cfg = useMemo(() => (m && ctx ? loadOf(m, ctx.target.columns) : null), [m, ctx]);
  const [view, setView] = useState<View>("checks");
  const [pane, setPane] = useState<"edit" | "result">("edit");
  const [show, setShow] = useState<"all" | "open" | "flagged">("all");
  const [res, setRes] = useState<ResultData>({ busy: false });
  const [demoBusy, setDemoBusy] = useState(false);
  const runId = useRef(0);
  const ready = dbStatus === "ready" && loadedVersion === dataVersion;

  const save = useCallback((next: Mapping) => useWorkspace.getState().saveMapping(next), []);
  const setRow = (target: string, patch: Partial<MapRow>) => m && save({ ...m, rows: m.rows.map((r) => (r.target === target ? { ...r, ...patch, auto: undefined } : r)) });
  const setLoad = (patch: Partial<LoadConfig>) => m && cfg && save({ ...m, load: { ...cfg, ...patch } });

  // every target column has a row; new ones are matched by name
  useEffect(() => {
    if (!m || !ctx) return;
    const missing = ctx.target.columns.some((c) => !m.rows.some((r) => r.target === c.name)) || m.rows.some((r) => !ctx.target.columns.some((c) => c.name === r.target));
    if (!missing) return;
    const skip = managedColumns(loadOf(m, ctx.target.columns));
    save({ ...m, rows: autoMap(ctx.target, ctx.options, m.rows).map((r) => m.rows.find((x) => x.target === r.target && x.auto === undefined) ?? (skip.includes(r.target) ? { target: r.target, source: "", rule: "direct", arg: "", note: "" } : r)) });
  }, [m, ctx, save]);

  // the mapping is checked on the sandbox data shortly after every change
  const sig = m && ctx ? JSON.stringify([m.driver, m.target, m.rows, m.load, m.joins, m.filter, dialect, dataVersion]) : "";
  useEffect(() => {
    if (!m || !ctx || !cfg || !ready || m.rows.length < ctx.target.columns.length) return;
    const id = ++runId.current;
    setRes((r) => ({ ...r, busy: true }));
    const t = setTimeout(async () => {
      const skip = managedColumns(cfg);
      const next: ResultData = { busy: false };
      try {
        const q = checkQueries(m, ctx, tables, skip);
        next.checks = q.describe((await runQuery(q.sql)).rows[0]);
        const p = await runQuery(`${previewSQL(m, ctx)}\nLIMIT 100`);
        next.preview = { columns: p.columns.filter((c) => !skip.includes(c)), rows: p.rows };
      } catch (e) {
        next.error = e instanceof Error ? e.message : String(e);
      }
      next.problems = loadProblems(ctx, cfg, m);
      if (!next.error && !next.problems.length) {
        try {
          next.effect = await loadEffect(m, ctx, (s) => runQuery(s, 400));
        } catch (e) {
          next.effectError = e instanceof Error ? e.message : String(e);
        }
      }
      if (id === runId.current) setRes(next);
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, ready]);
  useEffect(() => setRes({ busy: false }), [m?.id]);

  const demo = async () => {
    setDemoBusy(true);
    try {
      await loadLogisticsDemo();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setDemoBusy(false);
    }
  };

  if (!m)
    return (
      <Page>
        <Empty
          title="Map a source to a target"
          body="Columns are matched by name, every rule is checked on the rows in your browser, and you get the load script, a dbt model and the mapping sheet."
          action={
            <>
              <Button variant="primary" onClick={() => save(newMapping(tables))} disabled={tables.length < 2}>
                New mapping
              </Button>
              <Button onClick={pickFiles}>Import a sheet or PowerCenter XML</Button>
              <Button variant="ghost" onClick={demo} loading={demoBusy} disabled={dbStatus !== "ready"}>
                Open the logistics demo
              </Button>
            </>
          }
        />
      </Page>
    );

  const skip = cfg ? managedColumns(cfg) : [];
  const cols = ctx?.target.columns.filter((c) => !skip.includes(c.name)) ?? [];
  const mapped = cols.filter((c) => isMapped(m.rows.find((r) => r.target === c.name))).length;
  const flags = res.checks?.filter((c) => c.level !== "ok") ?? [];
  const errors = flags.filter((c) => c.level === "error").length + (res.error ? 1 : 0) + (res.problems?.length ?? 0);
  const warns = flags.length - flags.filter((c) => c.level === "error").length;
  const listed = cols.filter((c) => (show === "all" ? true : show === "open" ? !isMapped(m.rows.find((r) => r.target === c.name)) : flags.some((f) => f.column === c.name)));

  const sql = ctx ? loadSQL(m, ctx, dialect) : "";
  const inPipe = pipelines.find((p) => p.steps.some((s) => s.kind === "load" && s.mappingId === m.id));
  const exports: MenuItem[] = ctx
    ? [
        { id: "copy", label: "Copy the load script", hint: DIALECTS.find((d) => d.id === dialect)!.label, run: () => (navigator.clipboard.writeText(sql), toast("Copied the load script")) },
        { id: "sql", label: "Load script, .sql", run: () => download(`load_${m.target}.sql`, sql + "\n", "text/sql") },
        { id: "dbt", label: "dbt model and tests, .zip", run: () => saveBytes(`${m.target}_dbt.zip`, zipFiles(`${m.target}_dbt`, dbtFiles(m, ctx, dialect)), "application/zip") },
        { id: "xlsx", label: "Mapping sheet, Excel", run: () => saveBytes(`${m.target}_mapping.xlsx`, writeXlsx([{ name: m.target, header: STTM_HEADERS, rows: sttmRows(m, ctx, dialect) }]), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") },
        { id: "csv", label: "Mapping sheet, CSV", run: () => download(`${m.target}_mapping.csv`, sttmCSV(m, ctx, dialect), "text/csv") },
      ]
    : [];
  const menu: (MenuItem | "line")[] = [
    ...saved.map((x) => ({ id: x.id, label: x.name, hint: x.origin, selected: x.id === m.id, run: () => useWorkspace.getState().setActiveMapping(x.id) })),
    "line" as const,
    { id: "new", label: "New mapping", icon: <Plus className="size-4" />, run: () => save(newMapping(tables)) },
    { id: "import", label: "Import a sheet or PowerCenter XML", icon: <Download className="size-4 rotate-180" />, run: pickFiles },
    { id: "dup", label: "Duplicate this mapping", icon: <Copy className="size-4" />, run: () => save({ ...structuredClone(m), id: uid(), name: `${m.name} copy` }) },
    {
      id: "del", label: "Delete this mapping", danger: true, icon: <Trash2 className="size-4" />,
      run: () => {
        useWorkspace.getState().deleteMapping(m.id);
        toast(`Deleted ${m.name}`, "info", { label: "Undo", run: () => save(m) });
      },
    },
  ];
  const addToPipeline = () => {
    const ws = useWorkspace.getState();
    if (inPipe) ws.setActivePipeline(inPipe.id);
    else if (pipelines.length) {
      const p = pipelines.find((x) => x.id === ws.activePipelineId) ?? pipelines[0];
      ws.savePipeline({ ...p, steps: [...p.steps, ...draftPipeline("", [m], tables, dialect, uid).steps] });
      toast(`Added to ${p.name}`);
    } else ws.savePipeline(draftPipeline("My pipeline", saved, tables, dialect, uid));
    router.push("/pipelines/");
  };
  const swap = (patch: Partial<Mapping>) => save({ ...m, ...patch, name: m.name === `${m.driver} to ${m.target}` ? `${patch.driver ?? m.driver} to ${patch.target ?? m.target}` : m.name });

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-ink-700 px-4 py-3 md:px-6">
        <div className="flex min-w-0 flex-1 basis-72 items-center gap-1">
          <input aria-label="Mapping name" value={m.name} onChange={(e) => save({ ...m, name: e.target.value })} className="display w-full min-w-0 truncate rounded-sm bg-transparent text-lg text-silk-100" />
          <Menu label="All mappings" items={menu} align="right" width="w-80" trigger={saved.length > 1 ? <><span className="text-xs">{saved.length} mappings</span><ChevronDown className="size-3.5" /></> : <MoreHorizontal className="size-4" />} className="shrink-0" buttonClass="inline-flex h-8 items-center gap-1.5 rounded-md px-2 whitespace-nowrap text-silk-400 transition-colors hover:bg-ink-800 hover:text-silk-100 pointer-coarse:h-10" />
        </div>
        <button type="button" onClick={() => (setView("checks"), setPane("result"))} className="text-xs max-sm:order-last max-sm:w-full max-sm:text-left">
          <Status busy={res.busy || !ready} errors={errors} warns={warns} done={!!res.checks || !!res.error} />
        </button>
        <div className="flex items-center gap-2">
          <Button onClick={addToPipeline} disabled={!ctx}>
            {inPipe ? "View pipeline" : "Add to pipeline"}
          </Button>
          <Menu label="Get the code" items={exports} align="right" width="w-64" trigger={<>Get the code <ChevronDown className="size-4" /></>} buttonClass="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-3.5 text-sm font-medium text-primary-ink transition-colors hover:bg-primary-hover pointer-coarse:h-11" />
        </div>
      </header>

      <div className="shrink-0 border-b border-ink-700 px-2 xl:hidden">
        <Tabs label="Mapping view" value={pane} onChange={setPane} items={[{ id: "edit", label: "Mapping" }, { id: "result", label: errors ? `Result, ${errors} to fix` : "Result" }]} />
      </div>

      <div className="grid min-h-0 flex-1 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <div className={cx("min-h-0 overflow-auto xl:block xl:border-r xl:border-ink-700", pane !== "edit" && "max-xl:hidden")}>
          {/* source → target */}
          <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-3 px-4 pt-5 md:px-6">
            <label className="min-w-0">
              <span className="mb-1.5 block text-xs font-medium text-silk-300">Source</span>
              <Select label="Source table" mono value={m.driver} onChange={(v) => swap({ driver: v, rows: m.rows.filter((r) => r.rule === "constant"), joins: undefined, filter: undefined })} options={tables.map((t) => ({ id: t.name, label: t.name }))} className="w-full" />
            </label>
            <span aria-hidden className="mb-4 h-px w-6 bg-thread-500 md:w-12" />
            <label className="min-w-0">
              <span className="mb-1.5 block text-xs font-medium text-silk-300">Target</span>
              <Select label="Target table" mono value={m.target} onChange={(v) => swap({ target: v, rows: [], load: undefined })} options={tables.map((t) => ({ id: t.name, label: t.name }))} className="w-full" />
            </label>
          </div>
          {!ctx || !cfg ? (
            <p className="px-4 py-6 text-sm text-warn-300 md:px-6">{[m.driver, m.target].filter((n) => !tables.some((t) => t.name === n)).join(" and ")} isn&apos;t in this workspace any more. Pick the tables again, or add the missing one back.</p>
          ) : (
            <>
              <LoadSettings m={m} ctx={ctx} cfg={cfg} set={setLoad} dialect={dialect} />
              <Joins m={m} ctx={ctx} tables={tables} dialect={dialect} save={save} />
              <section className="pb-10">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-6 pb-2 md:px-6">
                  <h2 className="display text-base text-silk-100">
                    Columns <span className={cx("ml-1 text-sm font-normal", mapped === cols.length ? "text-silk-500" : "text-warn-300")}>{mapped === cols.length ? `all ${cols.length} mapped` : `${mapped} of ${cols.length} mapped`}</span>
                  </h2>
                  <div className="ml-auto flex items-center gap-2">
                    <Segmented label="Show columns" value={show} onChange={setShow} items={[{ id: "all", label: "All" }, { id: "open", label: "Unmapped" }, { id: "flagged", label: "Flagged" }]} />
                    <Button size="sm" variant="ghost" onClick={() => save({ ...m, rows: autoMap(ctx.target, ctx.options, m.rows) })} title="Match unmapped columns by name. Your own choices are kept.">
                      <Wand2 className="size-3.5" /> <span className="max-sm:sr-only">Match by name</span>
                    </Button>
                  </div>
                </div>
                <div className="border-t border-ink-700">
                  {listed.map((tc) => (
                    <ColumnRow key={tc.name} tc={tc} ctx={ctx} row={m.rows.find((x) => x.target === tc.name) ?? { target: tc.name, source: "", rule: "direct", arg: "", note: "" }} flags={flags.filter((f) => f.column === tc.name)} dialect={dialect} set={(p) => setRow(tc.name, p)} />
                  ))}
                  {!listed.length && <p className="px-4 py-8 text-sm text-silk-500 md:px-6">{show === "open" ? "Every column has a source." : "Nothing is flagged."}</p>}
                </div>
              </section>
            </>
          )}
        </div>
        <div className={cx("min-h-0 min-w-0 flex-col xl:flex", pane === "result" ? "flex" : "max-xl:hidden")}>{ctx && cfg && <Result m={m} ctx={ctx} dialect={dialect} data={res} view={view} setView={setView} sql={sql} />}</div>
      </div>
    </div>
  );
}

function Status({ busy, errors, warns, done }: { busy: boolean; errors: number; warns: number; done: boolean }) {
  const [c, t] = busy && !done ? ["bg-silk-600 animate-pulse", "Checking"] : errors ? ["bg-bad-400", `${errors} to fix${warns ? `, ${warns} to review` : ""}`] : warns ? ["bg-warn-400", `${warns} to review`] : done ? ["bg-good-400", "All checks pass"] : ["bg-silk-600", "Not checked yet"];
  return (
    <span className="inline-flex items-center gap-2 rounded-md px-1 py-1 whitespace-nowrap text-silk-300 hover:text-silk-100">
      <span className={cx("size-2 rounded-full", c)} /> {t}
    </span>
  );
}

// ---------------- load settings ----------------

function LoadSettings({ m, ctx, cfg, set, dialect }: { m: Mapping; ctx: Ctx; cfg: LoadConfig; set: (p: Partial<LoadConfig>) => void; dialect: Dialect }) {
  const cols = ctx.target.columns.filter((c) => !managedColumns(cfg).includes(c.name));
  const keyed = cfg.mode === "merge" || cfg.mode === "scd2";
  const miss = cfg.mode === "scd2" ? missingHistory(ctx, cfg) : [];
  const orderable = cols.filter((c) => c.category === "timestamp" || c.category === "date" || c.category === "number");
  const [open, setOpen] = useState(!m.load);
  const summary = [LOAD_MODES.find((x) => x.id === cfg.mode)!.label, keyed && (cfg.keys.length ? `on ${cfg.keys.join(" and ")}` : "with no key yet"), cfg.incremental && cfg.order && cfg.mode !== "full" && "newer rows only"].filter(Boolean).join(" ").replace(" newer", ", newer");
  const addHistory = () => {
    const ws = useWorkspace.getState();
    const mk = (name: string, type: string, category: Column["category"], comment: string): Column => ({ name, type, category, nullable: true, comment });
    const extra = [mk(cfg.from, "TIMESTAMP", "timestamp", "When this version became current"), mk(cfg.to, "TIMESTAMP", "timestamp", "When this version was replaced; empty while it is current"), mk(cfg.current, "BOOLEAN", "boolean", "True for the version in force now")].filter((c) => miss.includes(c.name));
    ws.addTables([{ ...ctx.target, columns: [...ctx.target.columns, ...extra] }]);
    useRuntime.getState().toast(`Added ${miss.join(", ")} to ${ctx.target.name}`);
  };
  return (
    <section className="px-4 pt-6 md:px-6">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex max-w-full flex-wrap items-baseline gap-x-2 rounded-sm text-left">
        <h2 className="display text-base text-silk-100">Load</h2>
        <span className={cx("text-sm", miss.length || (keyed && !cfg.keys.length) ? "text-warn-300" : "text-silk-500")}>{miss.length ? `${summary}, needs ${miss.join(", ")}` : summary}</span>
        <span className="text-sm text-thread-300">{open ? "Hide" : "Edit"}</span>
      </button>
      {open && (
        <div>
      <Segmented className="mt-3" label="Load pattern" value={cfg.mode} onChange={(mode) => set({ mode })} items={LOAD_MODES.map((x) => ({ id: x.id, label: x.label }))} />
      <p className="mt-2.5 max-w-[70ch] text-sm leading-relaxed text-silk-400">{LOAD_MODES.find((x) => x.id === cfg.mode)!.hint}</p>
      {(keyed || cfg.mode === "append") && (
        <div className="mt-4 flex flex-wrap gap-x-8 gap-y-4">
          {keyed && (
            <fieldset className="min-w-0">
              <legend className="mb-1.5 text-xs font-medium text-silk-300">A row is identified by</legend>
              <div className="flex flex-wrap gap-1.5">
                {cols.map((c) => {
                  const on = cfg.keys.includes(c.name);
                  // keys first, then likely keys, so the list stays short
                  if (!on && !c.pk && !/(_id|_key|_no|_code|^id|number|_ref)$/i.test(c.name)) return null;
                  return (
                    <button key={c.name} type="button" aria-pressed={on} onClick={() => set({ keys: on ? cfg.keys.filter((k) => k !== c.name) : [...cfg.keys, c.name] })} className={cx("rounded border px-2 py-1 font-mono text-xs transition-colors pointer-coarse:py-2", on ? "border-thread-500 bg-thread-400/10 text-thread-200" : "border-ink-600 text-silk-500 hover:text-silk-200")}>
                      {c.name}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}
          <label className="min-w-52">
            <span className="mb-1.5 block text-xs font-medium text-silk-300">Newest row is decided by</span>
            <Select label="Newest row column" mono value={cfg.order ?? ""} onChange={(v) => set({ order: v || undefined, ...(v ? {} : { incremental: false }) })} options={[{ id: "", label: "Not set" }, ...orderable.map((c) => ({ id: c.name, label: c.name }))]} className="w-full" />
          </label>
        </div>
      )}
      {cfg.mode !== "full" && (
        <label className={cx("mt-4 flex items-start gap-2.5 text-sm", cfg.order ? "text-silk-200" : "text-silk-500")}>
          <input type="checkbox" className="mt-[3px] size-4" disabled={!cfg.order} checked={!!cfg.incremental && !!cfg.order} onChange={(e) => set({ incremental: e.target.checked })} />
          <span>
            Read only rows newer than the last load
            <span className="block text-xs text-silk-500">{cfg.order ? `Compares ${cfg.order} with the newest value already in ${m.target}. Rows that arrive late are missed.` : "Set the newest-row column first."}</span>
          </span>
        </label>
      )}
      {miss.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-3 border-l-2 border-warn-400 bg-ink-850 py-2.5 pr-3 pl-3.5 text-sm text-silk-200">
          <span className="min-w-0 flex-1 basis-64">
            {m.target} has no {miss.join(", ")} yet. History needs {miss.length === 1 ? "it" : "them"}.
          </span>
          <Button size="sm" onClick={addHistory}>
            Add to the schema
          </Button>
        </div>
      )}
      {cfg.mode === "scd2" && dialect === "databricks" && <p className="mt-3 text-xs text-silk-500">Databricks commits one statement at a time, so this load is a single MERGE.</p>}
        </div>
      )}
    </section>
  );
}

// ---------------- one target column ----------------

function ColumnRow({ tc, ctx, row: r, flags, dialect, set }: { tc: Column; ctx: Ctx; row: MapRow; flags: Check[]; dialect: Dialect; set: (p: Partial<MapRow>) => void }) {
  const [open, setOpen] = useState(false);
  const rule = RULES.find((x) => x.id === r.rule)!;
  const required = tc.pk || tc.nullable === false;
  const opt = ctx.options.find((o) => o.value === r.source);
  const mapped = isMapped(r);
  const worst = flags.some((f) => f.level === "error") ? "bad" : flags.length ? "warn" : null;
  const expr = rowExpr(r, ctx, dialect);
  const arg = r.rule === "custom" && r.lang && r.lang !== dialect ? inDialect(r.arg, r.lang, dialect) : r.arg;
  const setArg = (v: string) => set({ arg: v, ...(r.rule === "custom" ? { lang: dialect } : {}) });
  const sourceSelect = (
    <Select label={`Source for ${tc.name}`} mono value={r.source} onChange={(v) => set({ source: v })} className={cx("w-full [&_select]:transition-colors", !open && "md:[&_select]:border-transparent md:[&_select]:bg-transparent md:[&_select:hover]:border-ink-600", !mapped && "[&_select]:text-silk-500")}>
      <option value="">{r.rule === "constant" || r.rule === "custom" ? "No single source" : "Not mapped"}</option>
      {ctx.nodes.map((n) => (
        <optgroup key={n.key} label={n.key === "d" ? `${n.table} (source)` : n.label}>
          {ctx.options
            .filter((o) => o.node.key === n.key)
            .map((o) => (
              <option key={o.value} value={o.value}>
                {n.key === "d" ? "" : `${n.table}.`}
                {o.column.name}
              </option>
            ))}
        </optgroup>
      ))}
    </Select>
  );
  const ruleSelect = <Select label={`Rule for ${tc.name}`} value={r.rule} onChange={(v) => set({ rule: v as Rule, arg: v === "parse_date" && !r.arg ? "%Y-%m-%d" : v === "custom" || r.rule !== "custom" ? r.arg : "", ...(v === "custom" ? { lang: dialect } : {}) })} options={RULES.map((x) => ({ id: x.id, label: x.label }))} className={cx("w-full", !open && "md:[&_select]:border-transparent md:[&_select]:bg-transparent md:[&_select:hover]:border-ink-600")} />;
  return (
    <div className={cx("border-b border-ink-700", open && "bg-ink-900")}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-4 md:grid-cols-[minmax(0,1.05fr)_minmax(0,1.2fr)_minmax(0,0.95fr)_auto] md:px-6">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-w-0 items-center gap-2.5 py-3 text-left">
          <span aria-hidden className={cx("size-2 shrink-0 rounded-full", worst === "bad" ? "bg-bad-400" : worst === "warn" ? "bg-warn-400" : mapped ? "bg-good-400" : "border border-silk-600")} />
          <span className="min-w-0">
            <span className="flex items-baseline gap-2">
              <span className="truncate font-mono text-[13px] text-silk-100" title={tc.name}>{tc.name}</span>
              {tc.pk ? <span className="text-2xs text-thread-300">key</span> : required ? <span className="text-2xs text-silk-500">required</span> : null}
            </span>
            <span className="block truncate text-2xs text-silk-500 md:hidden">{mapped ? `${opt ? `${opt.node.key === "d" ? "" : opt.node.table + "."}${opt.column.name}` : r.rule === "constant" ? `'${r.arg}'` : "custom SQL"}${r.rule !== "direct" && opt ? `, ${rule.label.toLowerCase()}` : ""}` : "Not mapped"}</span>
          </span>
        </button>
        <div className="max-md:hidden">{sourceSelect}</div>
        <div className="flex min-w-0 items-center gap-1 max-md:hidden">{ruleSelect}</div>
        <button type="button" aria-label={open ? `Close ${tc.name}` : `Edit ${tc.name}`} onClick={() => setOpen(!open)} className="grid size-8 place-items-center rounded-md text-silk-500 hover:bg-ink-800 hover:text-silk-100 pointer-coarse:size-10">
          <ChevronDown className={cx("size-4 transition-transform", open && "rotate-180")} />
        </button>
      </div>
      {!open && r.auto !== undefined && r.auto > 0 && r.auto < 90 && <p className="px-4 pb-2.5 pl-[34px] text-2xs text-silk-500 md:pl-[42px]">Matched by name, {r.auto}% sure</p>}
      {!open && rule.needsArg && mapped && r.rule !== "constant" && <p className="truncate px-4 pb-2.5 pl-[34px] text-2xs text-silk-500 max-md:hidden md:pl-[42px]">{r.rule !== "custom" && `${rule.needsArg.split(",")[0]} `}<span className="font-mono">{arg}</span></p>}
      {flags.map((f, i) => (
        <p key={i} className={cx("px-4 pb-2.5 pl-[34px] text-xs md:pl-[42px]", f.level === "error" ? "text-bad-300" : "text-warn-300")}>
          {f.text}
        </p>
      ))}
      {open && (
        <div className="space-y-4 px-4 pt-1 pb-5 md:pr-6 md:pl-[42px]">
          <div className="grid gap-3 md:hidden">
            {sourceSelect}
            {ruleSelect}
          </div>
          <p className="text-sm text-silk-400">{rule.hint} The target type is {tc.type.toLowerCase()}.</p>
          {rule.needsArg &&
            (r.rule === "custom" ? (
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-silk-300">Expression</span>
                <textarea rows={Math.min(6, Math.max(2, Math.ceil(arg.length / 70)))} spellCheck={false} value={arg} onChange={(e) => setArg(e.target.value)} placeholder="CASE WHEN {src} = 'Y' THEN TRUE ELSE FALSE END" className={cx(fieldClass, "h-auto py-2 font-mono text-xs leading-relaxed pointer-coarse:h-auto")} />
                <span className="mt-1.5 block text-xs text-silk-500">{"{src}"} stands for the source column. Other tables go by their alias: {ctx.nodes.map((n) => `${n.alias} is ${n.table}`).join(", ")}.</span>
              </label>
            ) : (
              <label className="block max-w-md">
                <span className="mb-1.5 block text-xs font-medium text-silk-300">{rule.needsArg}</span>
                <input spellCheck={false} value={arg} onChange={(e) => setArg(e.target.value)} className={cx(fieldClass, "font-mono text-xs")} />
              </label>
            ))}
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-silk-300">Business rule or note</span>
            <input value={r.note} onChange={(e) => set({ note: e.target.value })} placeholder="Goes into the mapping sheet and the dbt docs" className={fieldClass} />
          </label>
          {expr && (
            <div>
              <div className="mb-1.5 text-xs font-medium text-silk-300">In {DIALECTS.find((d) => d.id === dialect)!.label}</div>
              <code className="block overflow-x-auto rounded-md bg-ink-950 px-3 py-2 font-mono text-xs whitespace-pre-wrap text-silk-300">{expr}</code>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

