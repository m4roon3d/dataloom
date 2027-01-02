"use client";
import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import ResultTable from "@/components/ResultTable";
import { Button, cx, Empty, fieldClass, Notice, Page, Select, Stat, Stats, Tabs } from "@/components/ui";
import { ACCEPT, readUpload, registerFileTable, registerUpload } from "@/lib/files";
import { profileTable, type Anomaly, type ColumnProfile, type Profile } from "@/lib/profile";
import { dirtyOrdersCSV } from "@/lib/samples";
import { useRuntime, useWorkspace } from "@/lib/store";
import TestsPanel from "./TestsPanel";

const SEV = {
  high: { dot: "bg-bad-400", label: "Fix" },
  medium: { dot: "bg-warn-400", label: "Review" },
  low: { dot: "bg-silk-500", label: "Note" },
};

function Finding({ a, onInspect }: { a: Anomaly; onInspect: () => void }) {
  return (
    <li className="flex items-start gap-3.5 border-b border-ink-700 py-4">
      <span aria-label={SEV[a.severity].label} className={cx("mt-[7px] size-2 shrink-0 rounded-full", SEV[a.severity].dot)} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-silk-100">
          {a.title}
          {a.column && <span className="ml-2 font-mono text-xs font-normal text-silk-400">{a.column}</span>}
        </p>
        <p className="mt-1 max-w-[72ch] text-sm leading-relaxed text-silk-400">{a.detail}</p>
        {a.examples && a.examples.length > 0 && (
          <p className="mt-2 flex flex-wrap gap-1.5">
            {a.examples.map((e) => (
              <code key={e} className="rounded bg-ink-800 px-1.5 py-px font-mono text-xs text-silk-300">
                {e}
              </code>
            ))}
          </p>
        )}
      </div>
      <Button size="sm" variant="ghost" onClick={onInspect} title="Open the query that finds these rows">
        See rows
      </Button>
    </li>
  );
}

function ColumnCard({ c, rows }: { c: ColumnProfile; rows: number }) {
  const maxH = Math.max(1, ...c.hist.map((h) => h.n));
  const maxTop = Math.max(1, ...c.top.map((t) => t.n));
  const fmt = (v: number | string | null) => (v === null ? "none" : typeof v === "number" ? (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString() : Number(v.toFixed(2)).toString()) : v.length > 18 ? v.slice(0, 18) + "…" : v);
  return (
    <section className="border-t border-ink-600 pt-3">
      <div className="flex items-baseline gap-2">
        <h3 className="truncate font-mono text-[13px] text-silk-100" title={c.name}>
          {c.name}
        </h3>
        {c.keyCandidate && <span className="text-2xs text-thread-300">key</span>}
        <span className={cx("ml-auto shrink-0 text-xs", /mixed/.test(c.inferred) ? "text-bad-300" : "text-silk-500")}>{c.inferred}</span>
      </div>
      <p className="mt-0.5 text-xs text-silk-500">
        {c.nullPct ? `${c.nullPct.toFixed(1)}% empty, ` : ""}
        {c.distinct === rows - c.nulls && rows > 1 ? "every value different" : `${c.distinct.toLocaleString()} different values`}
      </p>
      {c.hist.length > 0 ? (
        <div className="mt-3 flex h-[66px] items-end gap-px">
          {c.hist.map((h) => (
            <div key={h.bin} className="flex-1 bg-thread-500/70" style={{ height: `${Math.max(2, (h.n / maxH) * 100)}%` }} title={`${fmt(h.lo)} to ${fmt(h.hi)}: ${h.n}`} />
          ))}
        </div>
      ) : (
        <div className="mt-3 h-[66px] space-y-1 overflow-hidden">
          {c.top.slice(0, 3).map((t) => (
            <div key={t.value} className="flex items-center gap-2.5 text-xs">
              <span className="w-28 truncate font-mono text-silk-300" title={t.value}>
                {t.value}
              </span>
              <div className="h-1.5 flex-1 bg-ink-800">
                <div className="h-full bg-thread-500/70" style={{ width: `${(t.n / maxTop) * 100}%` }} />
              </div>
              <span className="w-9 text-right text-silk-500 tabular-nums">{t.n}</span>
            </div>
          ))}
        </div>
      )}
      <dl className="mt-3 flex justify-between gap-3 text-xs">
        {[["Lowest", fmt(c.min)], ...(c.mean !== null ? [["Average", fmt(c.mean)]] : []), ["Highest", fmt(c.max)]].map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-silk-500">{k}</dt>
            <dd className="truncate text-silk-200 tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export default function ProfilerModule() {
  const router = useRouter();
  const tables = useWorkspace((s) => s.activeTables);
  const ready = useRuntime((s) => s.dbStatus === "ready");
  const toast = useRuntime((s) => s.toast);
  const [name, setName] = useState("");
  const [profile, setProfile] = useState<Profile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"findings" | "columns" | "preview" | "tests">("findings");
  const [filter, setFilter] = useState("");
  const pick = useRef<HTMLInputElement>(null);
  const intent = useRuntime((s) => s.intent);

  const run = useCallback(async (table: string) => {
    setName(table);
    setBusy(true);
    setError(null);
    setProfile(null);
    try {
      const t = useWorkspace.getState().activeTables.find((x) => x.name === table);
      // files keep an untyped copy, which is where mixed types and odd dates show
      setProfile(await profileTable(table, t?.source === "file" ? `${table}__raw` : null));
      setView("findings");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const onFile = async (f: File) => {
    try {
      const u = await readUpload(f);
      if (!u) return;
      const t = await registerUpload(u);
      toast(`Added ${t.name} to the workspace`);
      run(t.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const dirty = useCallback(async () => {
    const t = await registerFileTable("raw_orders_dirty", "csv", dirtyOrdersCSV(), "Sample: an orders file with typical problems");
    run(t.name);
  }, [run]);

  // hand-offs from the schema page, the command palette and added files
  useEffect(() => {
    if (!ready || !intent?.startsWith("profiler:")) return;
    useRuntime.getState().set({ intent: null });
    if (intent === "profiler:dirty") dirty();
    else if (intent.startsWith("profiler:table:")) run(intent.slice("profiler:table:".length));
  }, [ready, intent, dirty, run]);

  const inspect = (sql: string) => {
    useWorkspace.getState().sendToSqlLab({ prompt: "", target: "sql", sql });
    router.push("/sql/");
  };
  const high = profile?.anomalies.filter((a) => a.severity === "high").length ?? 0;
  const cols = profile?.columns.filter((c) => c.name.toLowerCase().includes(filter.toLowerCase())) ?? [];
  const flagged = new Set(profile?.anomalies.filter((a) => a.column).map((a) => a.column!) ?? []);
  const known = tables.some((t) => t.name === name);

  return (
    <Page className="gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <Select label="Table to profile" mono value={known ? name : ""} onChange={(v) => v && run(v)} options={[{ id: "", label: "Pick a table" }, ...tables.map((t) => ({ id: t.name, label: t.name }))]} className="min-w-0 flex-1 basis-56 sm:max-w-xs" />
        <input ref={pick} type="file" accept={ACCEPT} className="hidden" onChange={(e) => (e.target.files?.[0] && onFile(e.target.files[0]), (e.target.value = ""))} />
        <Button variant={profile || busy ? "secondary" : "primary"} onClick={() => pick.current?.click()} disabled={!ready}>
          Choose a file
        </Button>
        {!profile && (
          <Button variant="ghost" onClick={dirty} disabled={!ready}>
            Try a messy sample
          </Button>
        )}
        {profile && (
          <Button variant="ghost" className="sm:ml-auto" onClick={() => inspect(`SELECT *\nFROM ${profile.table}\nLIMIT 100`)}>
            Query it
          </Button>
        )}
      </div>
      {error && <Notice tone="rose">{error}</Notice>}
      {busy && <p className="py-10 text-center text-sm text-silk-500">Reading every value in {name}</p>}
      {!busy && !profile && !error && <Empty title="What is in this data, and what is wrong with it" body="Pick a table or drop in a CSV, JSON, Parquet or Excel file. Repeated keys, mixed types, date gaps, odd casing and outliers are found for you, then turned into dbt tests." />}
      {profile && !busy && (
        <>
          <Stats>
            <Stat label="Rows" value={profile.rows.toLocaleString()} />
            <Stat label="Columns" value={profile.columns.length} />
            <Stat label="Empty cells" value={`${profile.nullCellPct.toFixed(1)}%`} tone={profile.nullCellPct > 5 ? "amber" : "zinc"} />
            <Stat label="Repeated rows" value={profile.duplicateRows} tone={profile.duplicateRows ? "amber" : "zinc"} />
            <Stat label="Looks like the key" value={<span className="font-mono text-sm font-normal">{profile.keyColumn ?? "none"}</span>} />
            <Stat label="Findings" value={profile.anomalies.length} tone={high ? "rose" : profile.anomalies.length ? "amber" : "emerald"} sub={high ? `${high} to fix first` : undefined} />
          </Stats>
          <div className="flex flex-wrap items-center gap-3 border-b border-ink-700">
            <Tabs label="Profile" value={view} onChange={setView} className="-mb-px" items={[{ id: "findings", label: "Findings" }, { id: "columns", label: "Columns" }, { id: "preview", label: "Rows" }, { id: "tests", label: "Tests" }]} />
            {view === "columns" && (
              <label className="relative mb-2 ml-auto max-sm:w-full">
                <Search className="absolute top-2.5 left-2.5 size-4 text-silk-500 pointer-coarse:top-3.5" />
                <input aria-label="Filter columns" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter columns" className={cx(fieldClass, "pl-9 sm:w-56")} />
              </label>
            )}
          </div>
          {view === "findings" && (profile.anomalies.length ? <ul className="-mt-5">{profile.anomalies.map((a) => <Finding key={a.id} a={a} onInspect={() => inspect(a.sql)} />)}</ul> : <Empty title="Nothing to report" body="Keys are unique, types are consistent, and there are no gaps or outliers." />)}
          {view === "columns" && (
            <div className="grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
              {cols.map((c) => (
                <ColumnCard key={c.name} c={c} rows={profile.rows} />
              ))}
            </div>
          )}
          {view === "tests" && <TestsPanel profile={profile} />}
          {view === "preview" && <ResultTable columns={profile.preview.columns} rows={profile.preview.rows} className="-mt-5 max-h-[65vh]" highlight={(_r, c) => flagged.has(c)} />}
        </>
      )}
    </Page>
  );
}
