"use client";
import { set as idbSet } from "idb-keyval";
import { AlertOctagon, AlertTriangle, CheckCircle2, Database, FileJson, FileWarning, Info, KeyRound, Loader2, ScanSearch, Search, Table2, UploadCloud } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import ResultTable from "@/components/ResultTable";
import { Badge, Button, cx, Empty, Panel, Select, Stat, Tabs } from "@/components/ui";
import { categorize, resolveKeys } from "@/lib/ddl";
import { loadFileTable } from "@/lib/duckdb";
import { profileTable, type Anomaly, type ColumnProfile, type Profile } from "@/lib/profile";
import { dirtyOrdersCSV } from "@/lib/samples";
import { useRuntime, useWorkspace } from "@/lib/store";
import type { Table } from "@/lib/types";

const MAX_BYTES = 30 * 1024 * 1024;

function sanitize(name: string) {
  const s = name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[a-z_]/.test(s) ? s || "uploaded" : `t_${s}`;
}

interface Staged {
  name: string;
  text: string;
  format: "csv" | "json";
  bytes: number;
  fromWorkspace?: boolean;
}

const sevStyle = {
  high: { icon: AlertOctagon, cls: "border-rose-500/30 bg-rose-500/5", tone: "rose" as const, label: "High" },
  medium: { icon: AlertTriangle, cls: "border-amber-500/30 bg-amber-500/5", tone: "amber" as const, label: "Medium" },
  low: { icon: Info, cls: "border-ink-600 bg-ink-850", tone: "zinc" as const, label: "Low" },
};

function AnomalyCard({ a, onInspect }: { a: Anomaly; onInspect: () => void }) {
  const s = sevStyle[a.severity];
  return (
    <div className={cx("rounded-xl border p-3", s.cls)}>
      <div className="flex items-start gap-2">
        <s.icon className={cx("mt-0.5 size-4 shrink-0", a.severity === "high" ? "text-rose-400" : a.severity === "medium" ? "text-amber-400" : "text-zinc-400")} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[13px] font-semibold text-zinc-100">{a.title}</span>
            {a.column && <span className="font-mono text-[11px] text-cyan-300">{a.column}</span>}
            <Badge tone={s.tone}>{s.label}</Badge>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-zinc-400">{a.detail}</p>
          {a.examples && a.examples.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {a.examples.map((e) => (
                <code key={e} className="rounded bg-ink-800 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-300">
                  {e}
                </code>
              ))}
            </div>
          )}
        </div>
        <button onClick={onInspect} className="shrink-0 rounded-md px-2 py-1 text-[11px] text-cyan-300 hover:bg-cyan-400/10" title="Open the query that finds these rows">
          Inspect
        </button>
      </div>
    </div>
  );
}

function ColumnCard({ c, rows }: { c: ColumnProfile; rows: number }) {
  const maxH = Math.max(1, ...c.hist.map((h) => h.n));
  const maxTop = Math.max(1, ...c.top.map((t) => t.n));
  const fmt = (v: number | string | null) => (v === null ? "–" : typeof v === "number" ? (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString() : Number(v.toFixed(2)).toString()) : v.length > 18 ? v.slice(0, 18) + "…" : v);
  return (
    <div className="rounded-xl border border-ink-700 bg-ink-900/80 p-3">
      <div className="flex items-center gap-1.5">
        {c.keyCandidate && <KeyRound className="size-3.5 text-amber-400" />}
        <span className="truncate font-mono text-[12.5px] font-semibold text-zinc-100">{c.name}</span>
        <Badge tone={/mixed/.test(c.inferred) ? "rose" : c.category === "number" ? "cyan" : c.category === "string" ? "zinc" : "violet"} className="ml-auto">
          {c.inferred}
        </Badge>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-700" title={`${c.nullPct.toFixed(1)}% null`}>
        <div className="h-full bg-emerald-400/70" style={{ width: `${100 - c.nullPct}%` }} />
      </div>
      <div className="mt-1 flex justify-between text-[10.5px] text-zinc-500">
        <span>{(100 - c.nullPct).toFixed(1)}% filled</span>
        <span>
          {c.distinct.toLocaleString()} distinct{c.distinct === rows - c.nulls && rows > 1 ? " · unique" : ""}
        </span>
      </div>
      {c.hist.length > 0 ? (
        <div className="mt-2 flex h-10 items-end gap-px">
          {c.hist.map((h) => (
            <div key={h.bin} className="flex-1 rounded-t-sm bg-cyan-400/60" style={{ height: `${Math.max(2, (h.n / maxH) * 100)}%` }} title={`${fmt(h.lo)} – ${fmt(h.hi)}: ${h.n}`} />
          ))}
        </div>
      ) : (
        <div className="mt-2 space-y-1">
          {c.top.slice(0, 4).map((t) => (
            <div key={t.value} className="flex items-center gap-2 text-[10.5px]">
              <span className="w-24 truncate font-mono text-zinc-300" title={t.value}>
                {t.value}
              </span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink-700">
                <div className="h-full bg-violet-400/60" style={{ width: `${(t.n / maxTop) * 100}%` }} />
              </div>
              <span className="w-8 text-right font-mono text-zinc-500">{t.n}</span>
            </div>
          ))}
        </div>
      )}
      <div className="mt-2 grid grid-cols-3 gap-1 border-t border-ink-700 pt-2 text-[10.5px]">
        <div>
          <div className="text-zinc-600">min</div>
          <div className="truncate font-mono text-zinc-300">{fmt(c.min)}</div>
        </div>
        <div>
          <div className="text-zinc-600">{c.mean !== null ? "mean" : "max"}</div>
          <div className="truncate font-mono text-zinc-300">{c.mean !== null ? fmt(c.mean) : fmt(c.max)}</div>
        </div>
        <div>
          <div className="text-zinc-600">{c.mean !== null ? "max" : "nulls"}</div>
          <div className="truncate font-mono text-zinc-300">{c.mean !== null ? fmt(c.max) : c.nulls.toLocaleString()}</div>
        </div>
      </div>
    </div>
  );
}

export default function ProfilerModule() {
  const router = useRouter();
  const tables = useWorkspace((s) => s.activeTables);
  const dbStatus = useRuntime((s) => s.dbStatus);
  const [staged, setStaged] = useState<Staged | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [view, setView] = useState<"columns" | "anomalies" | "preview">("anomalies");
  const [colFilter, setColFilter] = useState("");
  const [pickTable, setPickTable] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const toast = useRuntime((s) => s.toast);

  const runProfile = useCallback(async (s: Staged) => {
    setBusy(true);
    setError(null);
    setProfile(null);
    setStaged(s);
    try {
      if (s.fromWorkspace) {
        setProfile(await profileTable(s.name, null));
      } else {
        const stage = `stage_${s.name}`;
        await loadFileTable(stage, s.text, s.format);
        const p = await profileTable(stage, `${stage}__raw`);
        setProfile({ ...p, table: s.name });
      }
      setView("anomalies");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const onFile = async (f: File) => {
    if (f.size > MAX_BYTES) return setError(`That file is ${(f.size / 1e6).toFixed(1)} MB. The in-browser profiler takes files up to 30 MB.`);
    const format = /\.json(l|lines)?$|\.ndjson$/i.test(f.name) ? "json" : "csv";
    const text = await f.text();
    runProfile({ name: sanitize(f.name), text, format, bytes: f.size });
  };

  const loadDirty = useCallback(() => {
    const text = dirtyOrdersCSV();
    runProfile({ name: "raw_orders_dirty", text, format: "csv", bytes: text.length });
  }, [runProfile]);

  // one-shot intents from the command palette / studio
  useEffect(() => {
    if (dbStatus !== "ready") return;
    const intent = useRuntime.getState().intent;
    if (!intent?.startsWith("profiler:")) return;
    useRuntime.getState().set({ intent: null });
    if (intent === "profiler:dirty") loadDirty();
    else if (intent.startsWith("profiler:table:")) {
      const name = intent.slice("profiler:table:".length);
      runProfile({ name, text: "", format: "csv", bytes: 0, fromWorkspace: true });
    }
  }, [dbStatus, loadDirty, runProfile]);

  const register = async () => {
    if (!staged || !profile || staged.fromWorkspace) return;
    let name = staged.name;
    const existing = useWorkspace.getState().activeTables;
    if (existing.some((t) => t.name === name && t.source !== "file")) name = `${name}_file`;
    const key = `file:${name}`;
    await idbSet(key, staged.text);
    const table: Table = {
      name,
      source: "file",
      fileKey: key,
      fileFormat: staged.format,
      rowCount: profile.rows,
      sampleRows: profile.preview.rows.slice(0, 5),
      columns: profile.columns.map((c) => ({ name: c.name, type: c.duckType, category: categorize(c.duckType), pk: c.keyCandidate && c.distinct === c.count && c.nulls === 0, nullable: c.nulls > 0 })),
      description: `Uploaded ${staged.format.toUpperCase()} file`,
    };
    const all = [...existing.filter((t) => t.name !== name), table];
    resolveKeys(all);
    useWorkspace.getState().registerTable(all.find((t) => t.name === name)!);
    const fks = table.columns.filter((c) => c.fk).length;
    toast(`Registered ${name} in the workspace${fks ? ` with ${fks} inferred relationship${fks > 1 ? "s" : ""}` : ""}`);
  };

  const inspect = (sql: string) => {
    if (!profile) return;
    const realName = staged?.fromWorkspace ? profile.table : profile.table;
    const registered = useWorkspace.getState().activeTables.some((t) => t.name === realName);
    const fixed = registered ? sql.replaceAll(`"stage_${realName}"`, realName) : sql;
    useWorkspace.getState().sendToSqlLab({ prompt: `Inspect anomalies in ${realName}`, target: "sql", sql: fixed });
    router.push("/sql/");
    if (!registered) useRuntime.getState().toast("Tip: register the file as a workspace table to keep querying it after a reload.", "info");
  };

  const registered = !!staged && !staged.fromWorkspace && tables.some((t) => t.name === staged.name && t.source === "file");
  const highs = profile?.anomalies.filter((a) => a.severity === "high").length ?? 0;
  const cols = profile?.columns.filter((c) => c.name.toLowerCase().includes(colFilter.toLowerCase())) ?? [];
  const anomalyCells = new Set(profile?.anomalies.filter((a) => a.column).map((a) => a.column!) ?? []);

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-3 p-3 md:p-4">
      <div
        onDragOver={(e) => (e.preventDefault(), setDrag(true))}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          const f = e.dataTransfer.files?.[0];
          if (f) onFile(f);
        }}
        className={cx("relative overflow-hidden rounded-2xl border-2 border-dashed p-5 transition-colors", drag ? "border-cyan-400 bg-cyan-400/5" : "border-ink-600 bg-ink-900/60")}
      >
        <div className="flex flex-col items-center gap-4 md:flex-row">
          <div className="grid size-12 shrink-0 place-items-center rounded-xl bg-cyan-400/10 text-cyan-300 ring-1 ring-cyan-400/25">
            <UploadCloud className="size-6" />
          </div>
          <div className="text-center md:text-left">
            <div className="text-sm font-semibold text-zinc-100">Drop a CSV or JSON file to profile it</div>
            <div className="text-xs text-zinc-500">Runs in DuckDB inside your browser. Nothing is uploaded anywhere. Up to 30 MB.</div>
          </div>
          <div className="flex flex-wrap justify-center gap-2 md:ml-auto">
            <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,.json,.jsonl,.ndjson" className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
            <Button variant="primary" onClick={() => fileRef.current?.click()} disabled={dbStatus !== "ready"}>
              <FileJson className="size-4" /> Choose file
            </Button>
            <Button variant="secondary" onClick={loadDirty} disabled={dbStatus !== "ready"}>
              <FileWarning className="size-4 text-amber-400" /> Load Sample Dirty Dataset
            </Button>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2 border-t border-ink-700 pt-3 text-xs text-zinc-500 md:justify-start">
          <Table2 className="size-3.5" /> Or profile a workspace table:
          <Select value={pickTable} onChange={(v) => (setPickTable(v), v && runProfile({ name: v, text: "", format: "csv", bytes: 0, fromWorkspace: true }))} options={[{ id: "", label: "Pick a table…" }, ...tables.map((t) => ({ id: t.name, label: t.name }))]} className="w-56" />
          {dbStatus !== "ready" && (
            <span className="flex items-center gap-1 text-amber-300">
              <Loader2 className="size-3 animate-spin" /> starting DuckDB…
            </span>
          )}
        </div>
      </div>

      {error && <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">{error}</div>}
      {busy && (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-ink-700 bg-ink-900/60 p-8 text-sm text-zinc-400">
          <Loader2 className="size-4 animate-spin text-cyan-400" /> Profiling {staged?.name}…
        </div>
      )}

      {!busy && !profile && !error && (
        <Panel>
          <Empty icon={<ScanSearch className="size-5" />} title="No dataset profiled yet" body="Load the sample dirty dataset to see duplicate keys, a date gap, mixed types, casing problems and outliers flagged automatically." />
        </Panel>
      )}

      {profile && !busy && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Database className="size-4 text-cyan-400" />
              <span className="truncate font-mono text-sm font-semibold">{profile.table}</span>
              <Badge tone={staged?.fromWorkspace ? "violet" : "emerald"}>{staged?.fromWorkspace ? "workspace table" : staged?.format.toUpperCase()}</Badge>
              <span className="text-[11px] text-zinc-500">profiled in {Math.round(profile.ms)} ms</span>
            </div>
            <div className="ml-auto flex gap-2">
              {!staged?.fromWorkspace &&
                (registered ? (
                  <Button size="sm" variant="secondary" onClick={() => router.push("/")}>
                    <CheckCircle2 className="size-3.5 text-emerald-400" /> In workspace · view schema
                  </Button>
                ) : (
                  <Button size="sm" variant="emerald" onClick={register}>
                    <Database className="size-3.5" /> Register as Workspace Table
                  </Button>
                ))}
              <Button size="sm" variant="secondary" onClick={() => inspect(`SELECT *\nFROM "${staged?.fromWorkspace ? profile.table : `stage_${profile.table}`}"\nLIMIT 100`)}>
                Query in SQL Lab
              </Button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Rows" value={profile.rows.toLocaleString()} />
            <Stat label="Columns" value={profile.columns.length} />
            <Stat label="Empty cells" value={`${profile.nullCellPct.toFixed(1)}%`} tone={profile.nullCellPct > 5 ? "amber" : "zinc"} />
            <Stat label="Duplicate rows" value={profile.duplicateRows} tone={profile.duplicateRows ? "amber" : "emerald"} />
            <Stat label="Key column" value={<span className="text-sm">{profile.keyColumn ?? "none"}</span>} tone="cyan" />
            <Stat label="Anomalies" value={profile.anomalies.length} tone={highs ? "rose" : profile.anomalies.length ? "amber" : "emerald"} sub={highs ? `${highs} high severity` : undefined} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Tabs value={view} onChange={setView} items={[{ id: "anomalies", label: `Anomalies (${profile.anomalies.length})` }, { id: "columns", label: `Columns (${profile.columns.length})` }, { id: "preview", label: "Preview" }]} />
            {view === "columns" && (
              <label className="relative ml-auto">
                <Search className="absolute top-2.5 left-2.5 size-3.5 text-zinc-500" />
                <input value={colFilter} onChange={(e) => setColFilter(e.target.value)} placeholder="Filter columns" className="h-9 w-44 rounded-lg border border-ink-600 bg-ink-850 pl-8 text-xs outline-none focus:border-cyan-400/50" />
              </label>
            )}
          </div>
          {view === "anomalies" &&
            (profile.anomalies.length ? (
              <div className="grid gap-2 lg:grid-cols-2">
                {profile.anomalies.map((a) => (
                  <AnomalyCard key={a.id} a={a} onInspect={() => inspect(a.sql)} />
                ))}
              </div>
            ) : (
              <Panel>
                <Empty icon={<CheckCircle2 className="size-5 text-emerald-400" />} title="No anomalies found" body="Keys are unique, types are consistent and no gaps or outliers were detected." />
              </Panel>
            ))}
          {view === "columns" && (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {cols.map((c) => (
                <ColumnCard key={c.name} c={c} rows={profile.rows} />
              ))}
            </div>
          )}
          {view === "preview" && (
            <Panel bodyClass="overflow-hidden" title={`First ${profile.preview.rows.length} rows`} actions={<span className="text-[11px] text-zinc-500">columns with anomalies are tinted</span>}>
              <ResultTable columns={profile.preview.columns} rows={profile.preview.rows} className="max-h-[60vh]" highlight={(_r, c) => anomalyCells.has(c)} />
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
