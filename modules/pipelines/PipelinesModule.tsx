"use client";
import { ArrowDown, ArrowUp, ChevronDown, Copy, Download, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import CodeEditor from "@/components/CodeEditor";
import ResultTable from "@/components/ResultTable";
import { Button, cx, Dialog, Empty, Field, fieldClass, IconButton, Menu, Notice, Page, Segmented, Select, Tabs, type MenuItem } from "@/components/ui";
import { runQuery } from "@/lib/duckdb";
import { loadLogisticsDemo } from "@/lib/intake";
import { airflowFiles, dbtProject, dependencies, draftPipeline, LOAD_LABEL, runPipeline, SCHEDULES, stepProblems, stepTables, TESTS, waves, zipFiles, type Pipeline, type Step, type StepRun, type TestKind } from "@/lib/pipeline";
import { matchColumns, suggestKeys } from "@/lib/recon";
import { uid, useRuntime, useWorkspace } from "@/lib/store";
import { DIALECTS } from "@/lib/types";

const DOT: Record<StepRun["state"] | "idle" | "blocked", string> = { idle: "border border-silk-500 bg-ink-950", waiting: "border border-silk-500 bg-ink-950", running: "bg-thread-400 animate-pulse", passed: "bg-good-400", warned: "bg-warn-400", failed: "bg-bad-400", skipped: "bg-silk-600", blocked: "border-2 border-warn-400 bg-ink-950" };

function useWide() {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const on = () => setWide(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return wide;
}

export default function PipelinesModule() {
  const router = useRouter();
  const tables = useWorkspace((s) => s.activeTables);
  const mappings = useWorkspace((s) => s.savedMappings);
  const dialect = useWorkspace((s) => s.activeDialect);
  const saved = useWorkspace((s) => s.savedPipelines);
  const activeId = useWorkspace((s) => s.activePipelineId);
  const ready = useRuntime((s) => s.dbStatus === "ready");
  const toast = useRuntime((s) => s.toast);
  const wide = useWide();
  const p = saved.find((x) => x.id === activeId) ?? saved[0] ?? null;
  const [sel, setSel] = useState<string | null>(null);
  const [runs, setRuns] = useState<Record<string, StepRun>>({});
  const [running, setRunning] = useState(false);
  const [code, setCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = (x: Pipeline) => useWorkspace.getState().savePipeline(x);
  useEffect(() => (setSel(null), setRuns({})), [p?.id]);

  const deps = useMemo(() => (p ? dependencies(p, mappings, tables, dialect) : new Map<string, string[]>()), [p, mappings, tables, dialect]);
  const flow = useMemo(() => (p ? waves(p, deps) : []), [p, deps]);
  const problems = useMemo(() => new Map(p?.steps.map((s) => [s.id, stepProblems(s, mappings, tables, dialect)]) ?? []), [p, mappings, tables, dialect]);

  if (!p)
    return (
      <Page>
        <Empty
          title="Run your loads in order"
          body="A pipeline chains mappings with checks between them. Try it on copies of your tables here, then take it away as an Airflow DAG or a dbt project."
          action={
            mappings.length ? (
              <Button variant="primary" onClick={() => save(draftPipeline("My pipeline", mappings, tables, dialect, uid))}>
                Build one from {mappings.length === 1 ? "your mapping" : `your ${mappings.length} mappings`}
              </Button>
            ) : (
              <>
                <Button variant="primary" onClick={() => router.push("/mapping/")}>
                  Make a mapping first
                </Button>
                <Button loading={busy} disabled={!ready} onClick={() => (setBusy(true), loadLogisticsDemo().finally(() => setBusy(false)))}>
                  Open the logistics demo
                </Button>
              </>
            )
          }
        />
      </Page>
    );

  const step = p.steps.find((s) => s.id === sel) ?? null;
  const change = (s: Step) => {
    save({ ...p, steps: p.steps.map((x) => (x.id === s.id ? s : x)) });
    setRuns({});
  };
  const addStep = (s: Step) => (save({ ...p, steps: [...p.steps, s] }), setSel(s.id), setRuns({}));
  const removeStep = (s: Step) => {
    const before = p;
    save({ ...p, steps: p.steps.filter((x) => x.id !== s.id) });
    setSel(null);
    setRuns({});
    toast(`Removed ${s.name}`, "info", { label: "Undo", run: () => save(before) });
  };
  const move = (s: Step, by: -1 | 1) => {
    const i = p.steps.findIndex((x) => x.id === s.id);
    const j = i + by;
    if (j < 0 || j >= p.steps.length) return;
    const steps = [...p.steps];
    [steps[i], steps[j]] = [steps[j], steps[i]];
    save({ ...p, steps });
    setRuns({});
  };
  const run = async () => {
    setRunning(true);
    setRuns(Object.fromEntries(p.steps.map((s) => [s.id, { state: "waiting", text: "Waiting" } as StepRun])));
    try {
      const out = await runPipeline(p, { mappings, tables, dialect, run: (q) => runQuery(q, 200) }, (id, r) => setRuns((x) => ({ ...x, [id]: r })));
      const bad = p.steps.find((s) => out.get(s.id)?.state === "failed");
      if (bad) setSel(bad.id);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "err");
      setRuns({});
    } finally {
      setRunning(false);
    }
  };
  const left = mappings.filter((m) => !p.steps.some((s) => s.kind === "load" && s.mappingId === m.id));
  const first = p.steps.find((s) => s.kind === "load");
  const firstTable = (first?.kind === "load" && mappings.find((m) => m.id === first.mappingId)?.target) || tables[0]?.name || "";
  const addItems: (MenuItem | "line")[] = [
    ...left.map((m) => ({ id: m.id, label: `Load ${m.target}`, hint: m.name, run: () => addStep({ id: uid(), kind: "load", mappingId: m.id, name: `Load ${m.target}`, onFail: "stop" }) })),
    ...(left.length ? (["line"] as const) : []),
    { id: "test", label: "Check a table", hint: "Keys, empty columns, references or your own query", run: () => addStep({ id: uid(), kind: "test", table: firstTable, test: "rows", columns: [], name: `${firstTable} has rows`, onFail: "stop" }) },
    { id: "recon", label: "Compare two tables", hint: "Missing, extra and changed rows by key", run: () => addStep({ id: uid(), kind: "reconcile", source: tables[0]?.name ?? "", target: firstTable, keys: [], options: { trim: true, ignoreCase: false, tolerance: 0 }, name: "Compare source and target", onFail: "warn" }) },
  ];
  const menu: (MenuItem | "line")[] = [
    ...saved.map((x) => ({ id: x.id, label: x.name, selected: x.id === p.id, run: () => useWorkspace.getState().setActivePipeline(x.id) })),
    "line" as const,
    { id: "new", label: "New pipeline", icon: <Plus className="size-4" />, run: () => save({ id: uid(), name: "New pipeline", schedule: "", steps: [], updatedAt: Date.now() }) },
    { id: "dup", label: "Duplicate this one", icon: <Copy className="size-4" />, run: () => save({ ...structuredClone(p), id: uid(), name: `${p.name} copy` }) },
    { id: "del", label: "Delete this pipeline", danger: true, icon: <Trash2 className="size-4" />, run: () => (useWorkspace.getState().deletePipeline(p.id), toast(`Deleted ${p.name}`, "info", { label: "Undo", run: () => save(p) })) },
  ];
  const states = Object.values(runs).map((r) => r.state);
  const blocked = [...problems.values()].filter((x) => x.length).length;
  const verdict = running ? "Running on copies of your tables" : states.length ? (states.includes("failed") ? "Stopped at a failed step" : states.includes("warned") ? "Finished, with warnings" : "Every step passed") : blocked ? `${blocked} step${blocked === 1 ? " needs" : "s need"} attention` : "";
  const detail = step && <StepPanel key={step.id} step={step} run={runs[step.id]} problems={problems.get(step.id) ?? []} change={change} remove={() => removeStep(step)} move={(by) => move(step, by)} />;
  const schedules = SCHEDULES.some((x) => x.id === p.schedule) ? SCHEDULES : [...SCHEDULES, { id: p.schedule, label: p.schedule }];

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-ink-700 px-4 py-3 md:px-6">
        <div className="flex min-w-0 flex-1 basis-64 items-center gap-1">
          <input aria-label="Pipeline name" value={p.name} onChange={(e) => save({ ...p, name: e.target.value })} className="display w-full min-w-0 truncate rounded-sm bg-transparent text-lg text-silk-100" />
          <Menu label="All pipelines" items={menu} align="right" width="w-72" className="shrink-0" trigger={saved.length > 1 ? <><span className="text-xs">{saved.length} pipelines</span><ChevronDown className="size-3.5" /></> : <MoreHorizontal className="size-4" />} buttonClass="inline-flex h-8 items-center gap-1.5 rounded-md px-2 whitespace-nowrap text-silk-400 transition-colors hover:bg-ink-800 hover:text-silk-100 pointer-coarse:h-10" />
        </div>
        <Select label="Schedule" value={p.schedule} onChange={(v) => save({ ...p, schedule: v })} options={schedules} className="w-52 max-sm:w-full" />
        <div className="flex gap-2">
          <Button onClick={() => setCode(true)} disabled={!p.steps.length}>
            Get the code
          </Button>
          <Button variant="primary" onClick={run} loading={running} disabled={!ready || !p.steps.length}>
            Run it here
          </Button>
        </div>
      </header>
      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-h-0 overflow-auto px-4 pt-5 pb-10 md:px-6 lg:border-r lg:border-ink-700">
          <p role="status" className={cx("min-h-5 text-sm", states.includes("failed") ? "text-bad-300" : states.includes("warned") || (blocked && !states.length) ? "text-warn-300" : states.length && !running ? "text-good-300" : "text-silk-500")}>
            {verdict || "Steps that don't wait for each other run at the same time."}
          </p>
          <ol className="relative mt-4">
            {flow.length > 0 && <span aria-hidden className="absolute top-5 bottom-5 left-[9px] w-px bg-thread-600" />}
            {flow.map((w, i) => (
              <li key={i} className="relative pb-3">
                <ul className={cx("grid gap-x-2", w.length > 1 && "xl:grid-cols-2")}>
                  {w.map((s) => {
                    const r = runs[s.id];
                    const bad = problems.get(s.id) ?? [];
                    const m = s.kind === "load" ? mappings.find((x) => x.id === s.mappingId) : null;
                    const t = m && tables.find((x) => x.name === m.target);
                    const about = s.kind === "load" ? (m && t ? `${LOAD_LABEL(m, t.columns)} from ${m.driver}` : "Mapping not found") : s.kind === "test" ? TESTS.find((x) => x.id === s.test)!.label : `${s.source} against ${s.target}`;
                    return (
                      <li key={s.id} className="relative">
                        <button type="button" aria-pressed={sel === s.id} onClick={() => setSel(sel === s.id && wide ? null : s.id)} className={cx("flex w-full items-start gap-4 rounded-md py-2.5 pr-3 text-left transition-colors", sel === s.id ? "bg-ink-800" : "hover:bg-ink-900")}>
                          <span aria-hidden className={cx("relative z-[1] mt-1 ml-1 size-[11px] shrink-0 rounded-full ring-4", sel === s.id ? "ring-ink-800" : "ring-ink-950", DOT[r?.state ?? (bad.length ? "blocked" : "idle")])} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-silk-100">{s.name}</span>
                            <span className={cx("mt-0.5 block text-xs", r?.state === "failed" ? "text-bad-300" : r?.state === "warned" || (!r && bad.length) ? "text-warn-300" : "text-silk-500")}>{r && r.state !== "waiting" ? r.text : bad[0] ?? about}</span>
                          </span>
                          {s.kind !== "load" && s.onFail === "warn" && !r && <span className="shrink-0 pt-0.5 text-2xs text-silk-500">warns only</span>}
                          {r?.ms !== undefined && <span className="shrink-0 pt-0.5 text-2xs text-silk-500 tabular-nums">{r.ms < 1000 ? `${Math.round(r.ms)} ms` : `${(r.ms / 1000).toFixed(1)} s`}</span>}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ol>
          <Menu label="Add a step" width="w-80" items={addItems} trigger={<><Plus className="size-4" /> Add a step</>} buttonClass="mt-1 inline-flex h-9 items-center gap-2 rounded-md border border-ink-600 px-3.5 text-sm font-medium text-silk-200 transition-colors hover:border-silk-600 hover:bg-ink-800 pointer-coarse:h-11" />
        </div>
        {wide && <div className="min-h-0 overflow-auto">{detail ?? <p className="max-w-[46ch] px-6 py-5 text-sm leading-relaxed text-silk-400">Pick a step to change it, or to see the rows it produced in the last run. Running here never touches the tables in your workspace.</p>}</div>}
      </div>
      {!wide && step && (
        <Dialog title={step.name} onClose={() => setSel(null)}>
          {detail}
        </Dialog>
      )}
      {code && <CodeDialog p={p} onClose={() => setCode(false)} />}
    </div>
  );
}

function Chips({ all, on, set, label }: { all: string[]; on: string[]; set: (x: string[]) => void; label: string }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs font-medium text-silk-300">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {all.map((c) => {
          const a = on.includes(c);
          return (
            <button key={c} type="button" aria-pressed={a} onClick={() => set(a ? on.filter((x) => x !== c) : [...on, c])} className={cx("rounded border px-2 py-1 font-mono text-xs transition-colors pointer-coarse:py-2", a ? "border-thread-500 bg-thread-400/10 text-thread-200" : "border-ink-600 text-silk-500 hover:text-silk-200")}>
              {c}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

function StepPanel({ step: s, run, problems, change, remove, move }: { step: Step; run?: StepRun; problems: string[]; change: (s: Step) => void; remove: () => void; move: (by: -1 | 1) => void }) {
  const router = useRouter();
  const tables = useWorkspace((x) => x.activeTables);
  const mappings = useWorkspace((x) => x.savedMappings);
  const dialect = useWorkspace((x) => x.activeDialect);
  const names = tables.map((t) => ({ id: t.name, label: t.name }));
  const io = stepTables(s, mappings, tables, dialect);
  const t = s.kind === "test" ? tables.find((x) => x.name === s.table) : undefined;
  const src = s.kind === "reconcile" ? tables.find((x) => x.name === s.source) : undefined;
  const tgt = s.kind === "reconcile" ? tables.find((x) => x.name === s.target) : undefined;
  const auto = (x: Extract<Step, { kind: "test" }>) => `${x.table} ${{ key: "key", rows: "has rows", not_null: "filled", fk: "references", sql: "custom check" }[x.test]}`;
  const setTest = (patch: Partial<Extract<Step, { kind: "test" }>>) => {
    if (s.kind !== "test") return;
    const next = { ...s, ...patch };
    change({ ...next, name: s.name === auto(s) ? auto(next) : s.name });
  };
  return (
    <div className="space-y-6 px-5 py-5 md:px-6">
      <div className="flex items-center gap-1">
        <input aria-label="Step name" value={s.name} onChange={(e) => change({ ...s, name: e.target.value })} className="display w-full min-w-0 truncate rounded-sm bg-transparent text-base text-silk-100 max-lg:hidden" />
        <IconButton label="Move earlier" onClick={() => move(-1)}>
          <ArrowUp className="size-4" />
        </IconButton>
        <IconButton label="Move later" onClick={() => move(1)}>
          <ArrowDown className="size-4" />
        </IconButton>
        <IconButton label="Remove this step" onClick={remove}>
          <Trash2 className="size-4" />
        </IconButton>
      </div>
      {problems.map((x) => (
        <Notice key={x} tone="amber">
          {x}
        </Notice>
      ))}
      {s.kind === "load" && (
        <>
          <Field label="Mapping">
            <Select label="Mapping" value={s.mappingId} onChange={(v) => change({ ...s, mappingId: v, name: `Load ${mappings.find((m) => m.id === v)?.target ?? ""}` })} options={[...(mappings.some((m) => m.id === s.mappingId) ? [] : [{ id: s.mappingId, label: "Deleted mapping" }]), ...mappings.map((m) => ({ id: m.id, label: m.name }))]} className="w-full" />
          </Field>
          <p className="text-sm leading-relaxed text-silk-400">
            Reads {io.reads.map((r, i) => <span key={r}>{i > 0 && (i === io.reads.length - 1 ? " and " : ", ")}<span className="font-mono text-xs text-silk-200">{r}</span></span>)} and writes <span className="font-mono text-xs text-silk-200">{io.writes[0]}</span>.{" "}
            <button type="button" onClick={() => (useWorkspace.getState().setActiveMapping(s.mappingId), router.push("/mapping/"))} className="rounded-sm text-thread-300 hover:text-thread-200">
              Open the mapping
            </button>
          </p>
        </>
      )}
      {s.kind === "test" && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Table">
              <Select label="Table" mono value={s.table} onChange={(v) => setTest({ table: v, columns: [] })} options={names} className="w-full" />
            </Field>
            <Field label="Check">
              <Select label="Check" value={s.test} onChange={(v) => setTest({ test: v as TestKind, columns: v === "key" ? (t?.columns.filter((c) => c.pk).map((c) => c.name) ?? []) : [] })} options={TESTS.map((x) => ({ id: x.id, label: x.label }))} className="w-full" />
            </Field>
          </div>
          <p className="text-sm text-silk-400">{TESTS.find((x) => x.id === s.test)!.hint}</p>
          {(s.test === "key" || s.test === "not_null" || s.test === "fk") && t && <Chips label={s.test === "key" ? "Key columns" : s.test === "fk" ? "Foreign keys, or none for all" : "Columns that must be filled"} all={t.columns.filter((c) => s.test !== "fk" || c.fk).map((c) => c.name)} on={s.columns} set={(columns) => setTest({ columns })} />}
          {s.test === "sql" && (
            <div className="h-44 overflow-hidden rounded-md border border-ink-600">
              <CodeEditor value={s.sql ?? ""} onChange={(sql) => setTest({ sql })} dialect={dialect} />
            </div>
          )}
        </>
      )}
      {s.kind === "reconcile" && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Source">
              <Select label="Source" mono value={s.source} onChange={(v) => change({ ...s, source: v, keys: [] })} options={names} className="w-full" />
            </Field>
            <Field label="Target">
              <Select label="Target" mono value={s.target} onChange={(v) => change({ ...s, target: v, keys: [] })} options={names} className="w-full" />
            </Field>
          </div>
          {src && tgt && <Chips label="Match rows on" all={matchColumns(src, tgt).map((x) => x.s)} on={s.keys.length ? s.keys : suggestKeys(src, tgt).map((x) => x.s)} set={(keys) => change({ ...s, keys })} />}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm text-silk-200">
            <label className="flex items-center gap-2.5">
              <input type="checkbox" checked={s.options.trim} onChange={(e) => change({ ...s, options: { ...s.options, trim: e.target.checked } })} /> Ignore extra spaces
            </label>
            <label className="flex items-center gap-2.5">
              <input type="checkbox" checked={s.options.ignoreCase} onChange={(e) => change({ ...s, options: { ...s.options, ignoreCase: e.target.checked } })} /> Ignore case
            </label>
            <label className="flex items-center gap-2.5">
              Numbers may differ by
              <input type="number" min={0} step="0.01" value={s.options.tolerance} onChange={(e) => change({ ...s, options: { ...s.options, tolerance: Math.max(0, Number(e.target.value) || 0) } })} className={cx(fieldClass, "!w-20")} />
            </label>
          </div>
        </>
      )}
      {s.kind !== "load" && (
        <Field label="If it fails">
          <Segmented label="If it fails" value={s.onFail} onChange={(onFail) => change({ ...s, onFail })} items={[{ id: "stop", label: "Stop what depends on it" }, { id: "warn", label: "Warn and carry on" }]} />
        </Field>
      )}
      {run && run.state !== "waiting" && (
        <section className="border-t border-ink-700 pt-5">
          <h3 className="text-sm font-semibold text-silk-100">Last run</h3>
          <p className={cx("mt-1.5 text-sm", run.state === "failed" ? "text-bad-300" : run.state === "warned" ? "text-warn-300" : run.state === "passed" ? "text-good-300" : "text-silk-400")}>{run.text}</p>
          {run.rows && run.columns && run.rows.length > 0 && (
            <>
              <p className="mt-4 mb-2 text-xs text-silk-500">{s.kind === "load" ? `${io.writes[0]} after this step, first ${run.rows.length} rows` : "Failing rows"}</p>
              <ResultTable columns={run.columns} rows={run.rows} dense className="max-h-96 rounded-md border border-ink-700" />
            </>
          )}
        </section>
      )}
    </div>
  );
}

function CodeDialog({ p, onClose }: { p: Pipeline; onClose: () => void }) {
  const tables = useWorkspace((x) => x.activeTables);
  const mappings = useWorkspace((x) => x.savedMappings);
  const dialect = useWorkspace((x) => x.activeDialect);
  const [kind, setKind] = useState<"airflow" | "dbt">("airflow");
  const [at, setAt] = useState(0);
  const files = useMemo(() => (kind === "airflow" ? airflowFiles(p, mappings, tables, dialect, (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC").replace("Asia/Calcutta", "Asia/Kolkata")) : dbtProject(p, mappings, tables, dialect)), [kind, p, mappings, tables, dialect]);
  const f = files[Math.min(at, files.length - 1)];
  const save = () => {
    const root = `${p.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "pipeline"}_${kind}`;
    const url = URL.createObjectURL(new Blob([zipFiles(root, files) as BlobPart], { type: "application/zip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${root}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <Dialog
      size="xl"
      title={kind === "airflow" ? "Airflow DAG" : "dbt project"}
      subtitle={`Written for ${DIALECTS.find((d) => d.id === dialect)!.label}. ${kind === "airflow" ? "Works with Airflow 2 and 3. Set the connection name at the top of the DAG." : "Copy profiles.example.yml to your dbt profile and fill in the connection."}`}
      onClose={onClose}
      bodyClass="flex flex-col overflow-hidden"
      footer={
        <>
          <Button onClick={() => (navigator.clipboard.writeText(f.content), useRuntime.getState().toast(`Copied ${f.name.split("/").pop()}`))}>
            <Copy className="size-4" /> Copy this file
          </Button>
          <Button variant="primary" onClick={save}>
            <Download className="size-4" /> Save all {files.length} as .zip
          </Button>
        </>
      }
    >
      <div className="shrink-0 border-b border-ink-700 px-3">
        <Tabs label="Kind of project" value={kind} onChange={(k) => (setKind(k), setAt(0))} items={[{ id: "airflow", label: "Airflow" }, { id: "dbt", label: "dbt" }]} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav aria-label="Files" className="flex shrink-0 gap-1 overflow-auto border-b border-ink-700 p-2 md:w-72 md:flex-col md:border-r md:border-b-0">
          {files.map((x, i) => (
            <button key={x.name} type="button" aria-pressed={i === at} onClick={() => setAt(i)} className={cx("shrink-0 truncate rounded-md px-3 py-1.5 text-left font-mono text-xs transition-colors", i === at ? "bg-ink-800 text-silk-100" : "text-silk-400 hover:bg-ink-800/60")}>
              {x.name}
            </button>
          ))}
        </nav>
        <div className="min-h-0 min-w-0 flex-1 overflow-auto">
          <CodeEditor key={f.name} value={f.content} readOnly language={f.language === "text" ? "sql" : f.language} dialect={dialect} />
        </div>
      </div>
    </Dialog>
  );
}
