"use client";
import { ArrowRight, CheckCircle2, Copy, Download, FileDiff, KeyRound, Loader2, Play, Scale, Sparkles, UploadCloud, XCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import CodeEditor from "@/components/CodeEditor";
import ResultTable, { download, toCSV } from "@/components/ResultTable";
import { Badge, Button, cx, Empty, Panel, Stat, Tabs } from "@/components/ui";
import { ACCEPT, readUpload, registerFileTable } from "@/lib/files";
import { demoPair, matchColumns, reconcile, reportMarkdown, suggestKeys, warehouseSQL, type Pair, type ReconOptions, type ReconResult } from "@/lib/recon";
import { useRuntime, useWorkspace } from "@/lib/store";
import { DIALECTS } from "@/lib/types";

type View = "changed" | "missing" | "extra" | "schema" | "sql";

function TablePick({ label, value, onChange, exclude }: { label: string; value: string; onChange: (v: string) => void; exclude?: string }) {
  const tables = useWorkspace((s) => s.activeTables);
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const onFile = async (f: File) => {
    setBusy(true);
    try {
      const u = await readUpload(f);
      const t = await registerFileTable(u.name, u.format, u.content);
      onChange(t.name);
      useRuntime.getState().toast(`Loaded ${t.name} (${t.rowCount?.toLocaleString()} rows) into the workspace`);
    } catch (e) {
      useRuntime.getState().toast(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="min-w-0 flex-1">
      <div className="mb-1 text-[10.5px] font-semibold tracking-wider text-zinc-500 uppercase">{label}</div>
      <div className="flex gap-1.5">
        <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="h-9 min-w-0 flex-1 rounded-lg border border-ink-600 bg-ink-800 px-2.5 font-mono text-[12.5px] text-zinc-200 outline-none focus:border-cyan-400/60">
          <option value="">Pick a table…</option>
          {tables
            .filter((t) => t.name !== exclude)
            .map((t) => (
              <option key={t.name} value={t.name}>
                {t.name} {t.source === "file" ? "(file)" : ""}
              </option>
            ))}
        </select>
        <input ref={ref} type="file" accept={ACCEPT} className="hidden" onChange={(e) => (e.target.files?.[0] && onFile(e.target.files[0]), (e.target.value = ""))} />
        <Button size="md" onClick={() => ref.current?.click()} loading={busy} title="Upload a CSV, JSON or Parquet file for this side">
          {!busy && <UploadCloud className="size-4" />}
          <span className="hidden sm:inline">Upload</span>
        </Button>
      </div>
    </div>
  );
}

function Chips({ items, on, toggle, tone }: { items: Pair[]; on: string[]; toggle: (p: Pair) => void; tone: "amber" | "cyan" }) {
  if (!items.length) return <span className="text-[11px] text-zinc-600">No columns with the same name on both sides.</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {items.map((p) => {
        const active = on.includes(p.s);
        return (
          <button
            key={p.s}
            onClick={() => toggle(p)}
            aria-pressed={active}
            className={cx(
              "rounded-md border px-1.5 py-0.5 font-mono text-[11px] transition-colors",
              active ? (tone === "amber" ? "border-amber-400/40 bg-amber-400/10 text-amber-200" : "border-cyan-400/40 bg-cyan-400/10 text-cyan-200") : "border-ink-600 text-zinc-500 hover:text-zinc-300",
            )}
          >
            {p.s}
          </button>
        );
      })}
    </div>
  );
}

export default function ReconcileModule() {
  const tables = useWorkspace((s) => s.activeTables);
  const dialect = useWorkspace((s) => s.activeDialect);
  const dbStatus = useRuntime((s) => s.dbStatus);
  const loadedVersion = useRuntime((s) => s.loadedVersion);
  const dataVersion = useWorkspace((s) => s.dataVersion);
  const [srcName, setSrc] = useState("");
  const [tgtName, setTgt] = useState("");
  const src = tables.find((t) => t.name === srcName);
  const tgt = tables.find((t) => t.name === tgtName);
  const common = useMemo(() => (src && tgt ? matchColumns(src, tgt) : []), [src, tgt]);
  const [keys, setKeys] = useState<string[]>([]);
  const [cols, setCols] = useState<string[]>([]);
  const [opts, setOpts] = useState<ReconOptions>({ trim: false, ignoreCase: false, tolerance: 0 });
  const [res, setRes] = useState<ReconResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<View>("changed");
  const [demoBusy, setDemoBusy] = useState(false);
  const pendingRun = useRef(false);

  useEffect(() => {
    if (!src || !tgt) return;
    const k = suggestKeys(src, tgt).map((p) => p.s);
    setKeys(k);
    setCols(matchColumns(src, tgt).map((p) => p.s).filter((c) => !k.includes(c)));
    setRes(null);
  }, [src?.name, tgt?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const pairs = (names: string[]) => common.filter((p) => names.includes(p.s));
  const ready = !!src && !!tgt && keys.length > 0 && dbStatus === "ready" && loadedVersion === dataVersion;

  const run = async () => {
    if (!src || !tgt) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await reconcile(src, tgt, pairs(keys), pairs(cols), opts);
      setRes(r);
      setView(r.changed ? "changed" : r.sourceOnly ? "missing" : r.targetOnly ? "extra" : "changed");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // run once the demo tables have loaded
  useEffect(() => {
    if (pendingRun.current && ready && keys.length) {
      pendingRun.current = false;
      run();
    }
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const loadDemo = async () => {
    setDemoBusy(true);
    try {
      const { source, target } = demoPair();
      await registerFileTable("orders_extract", "csv", source, "Demo: orders extracted from the source system");
      await registerFileTable("orders_warehouse", "csv", target, "Demo: the same orders after the warehouse load");
      setSrc("orders_extract");
      setTgt("orders_warehouse");
      setOpts({ trim: false, ignoreCase: false, tolerance: 0 });
      pendingRun.current = true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDemoBusy(false);
    }
  };

  const pass = res && !res.sourceOnly && !res.targetOnly && !res.changed && !res.sourceDupKeys && !res.targetDupKeys;
  const maxMis = Math.max(1, ...(res?.byColumn.map((c) => c.mismatches) ?? [1]));
  const sql = useMemo(() => (src && tgt && keys.length ? warehouseSQL(src, tgt, pairs(keys), pairs(cols), opts, dialect) : ""), [src, tgt, keys, cols, opts, dialect]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-3 p-3 md:p-4">
      <Panel title="Compare a source and a target" icon={<Scale className="size-4" />} actions={
        <Button size="sm" onClick={loadDemo} loading={demoBusy} disabled={dbStatus !== "ready"} title="Load an orders extract and a warehouse load with typical differences">
          {!demoBusy && <Sparkles className="size-3.5 text-amber-400" />} Load demo pair
        </Button>
      }>
        <div className="space-y-3 p-3">
          <div className="flex flex-col gap-2 md:flex-row md:items-end">
            <TablePick label="Source (expected)" value={srcName} onChange={setSrc} exclude={tgtName} />
            <ArrowRight className="mx-auto hidden size-4 shrink-0 text-zinc-600 md:mb-2.5 md:block" />
            <TablePick label="Target (loaded)" value={tgtName} onChange={setTgt} exclude={srcName} />
          </div>
          {src && tgt && (
            <>
              <div>
                <div className="mb-1 flex items-center gap-1.5 text-[11px] text-zinc-400">
                  <KeyRound className="size-3.5 text-amber-400" /> Match rows on
                </div>
                <Chips items={common} on={keys} tone="amber" toggle={(p) => (setKeys(keys.includes(p.s) ? keys.filter((k) => k !== p.s) : [...keys, p.s]), setCols(cols.filter((c) => c !== p.s)))} />
              </div>
              <div>
                <div className="mb-1 flex items-center gap-2 text-[11px] text-zinc-400">
                  <FileDiff className="size-3.5 text-cyan-400" /> Compare values in
                  <button className="text-cyan-300 hover:underline" onClick={() => setCols(common.map((p) => p.s).filter((c) => !keys.includes(c)))}>
                    all
                  </button>
                  <button className="text-zinc-500 hover:underline" onClick={() => setCols([])}>
                    none
                  </button>
                </div>
                <Chips items={common.filter((p) => !keys.includes(p.s))} on={cols} tone="cyan" toggle={(p) => setCols(cols.includes(p.s) ? cols.filter((c) => c !== p.s) : [...cols, p.s])} />
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-ink-700 pt-3 text-xs text-zinc-300">
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={opts.trim} onChange={(e) => setOpts({ ...opts, trim: e.target.checked })} className="accent-cyan-400" /> Trim spaces
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={opts.ignoreCase} onChange={(e) => setOpts({ ...opts, ignoreCase: e.target.checked })} className="accent-cyan-400" /> Ignore case
                </label>
                <label className="flex items-center gap-1.5">
                  Number tolerance
                  <input type="number" min={0} step="0.01" value={opts.tolerance} onChange={(e) => setOpts({ ...opts, tolerance: Math.max(0, Number(e.target.value) || 0) })} className="h-8 w-20 rounded-md border border-ink-600 bg-ink-850 px-2 font-mono text-xs outline-none focus:border-cyan-400/50" />
                </label>
                <Button variant="primary" className="ml-auto" onClick={run} loading={busy} disabled={!ready}>
                  {!busy && <Play className="size-4" />} Reconcile
                </Button>
              </div>
            </>
          )}
          {(!src || !tgt) && <p className="text-xs text-zinc-500">Pick two workspace tables or upload two files. Rows are matched on a key, then every shared column is compared, with control totals for the numbers.</p>}
        </div>
      </Panel>

      {err && <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">{err}</div>}
      {busy && (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-ink-700 bg-ink-900/60 p-6 text-sm text-zinc-400">
          <Loader2 className="size-4 animate-spin text-cyan-400" /> Comparing in DuckDB…
        </div>
      )}
      {!res && !busy && !err && (
        <Panel>
          <Empty icon={<Scale className="size-5" />} title="No reconciliation yet" body="Try the demo pair: an orders extract and the warehouse load of the same orders, with dropped rows, late arrivals, duplicates, changed amounts and casing drift." />
        </Panel>
      )}

      {res && !busy && (
        <>
          <div className={cx("flex flex-wrap items-center gap-3 rounded-xl border p-3", pass ? "border-emerald-500/30 bg-emerald-500/5" : "border-rose-500/30 bg-rose-500/5")}>
            {pass ? <CheckCircle2 className="size-6 text-emerald-400" /> : <XCircle className="size-6 text-rose-400" />}
            <div className="min-w-0">
              <div className={cx("text-sm font-semibold", pass ? "text-emerald-200" : "text-rose-200")}>{pass ? "Pass: the target matches the source" : "Fail: the target differs from the source"}</div>
              <div className="text-[11px] text-zinc-400">
                {res.source} → {res.target} on {res.keys.map((k) => k.s).join(", ")} · {Math.round(res.ms)} ms
              </div>
            </div>
            <div className="ml-auto flex gap-1.5">
              <Button size="sm" onClick={() => download(`recon_${res.source}_${res.target}.md`, reportMarkdown(res, opts), "text/markdown")}>
                <Download className="size-3.5" /> Report
              </Button>
              <Button size="sm" onClick={() => res.samples.changed.length && download(`recon_changed_${res.target}.csv`, toCSV(Object.keys(res.samples.changed[0]), res.samples.changed), "text/csv")} disabled={!res.samples.changed.length}>
                <Download className="size-3.5" /> Changes CSV
              </Button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
            <Stat label="Source rows" value={res.sourceRows.toLocaleString()} />
            <Stat label="Target rows" value={res.targetRows.toLocaleString()} tone={res.targetRows === res.sourceRows ? "zinc" : "amber"} />
            <Stat label="Matched keys" value={res.matched.toLocaleString()} tone="cyan" />
            <Stat label="Missing in target" value={res.sourceOnly} tone={res.sourceOnly ? "rose" : "emerald"} />
            <Stat label="Extra in target" value={res.targetOnly} tone={res.targetOnly ? "amber" : "emerald"} />
            <Stat label="Changed rows" value={res.changed} tone={res.changed ? "rose" : "emerald"} />
            <Stat label="Duplicate keys" value={`${res.sourceDupKeys} / ${res.targetDupKeys}`} tone={res.sourceDupKeys || res.targetDupKeys ? "amber" : "emerald"} sub="source / target" />
          </div>
          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <Panel title="Where values differ" bodyClass="space-y-3 p-3">
              {res.byColumn.length === 0 && <p className="text-xs text-zinc-500">No columns were compared.</p>}
              {res.byColumn.map((c) => (
                <div key={c.col.s} className="text-[11.5px]">
                  <div className="flex justify-between">
                    <span className="font-mono text-zinc-300">{c.col.s}</span>
                    <span className={cx("font-mono", c.mismatches ? "text-rose-300" : "text-emerald-300")}>{c.mismatches}</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-ink-700">
                    <div className="h-full bg-rose-400/70" style={{ width: `${(c.mismatches / maxMis) * 100}%` }} />
                  </div>
                </div>
              ))}
              {res.totals.length > 0 && (
                <div className="border-t border-ink-700 pt-3">
                  <div className="mb-1.5 text-[10.5px] font-semibold tracking-wider text-zinc-500 uppercase">Control totals</div>
                  {res.totals.map((t) => {
                    const diff = (t.target ?? 0) - (t.source ?? 0);
                    const ok = Math.abs(diff) <= Math.max(opts.tolerance, 0.005);
                    return (
                      <div key={t.col.s} className="flex flex-wrap items-baseline gap-x-2 py-0.5 font-mono text-[11px]">
                        <span className="text-zinc-400">SUM({t.col.s})</span>
                        <span className="ml-auto text-zinc-300">{t.source?.toLocaleString(undefined, { maximumFractionDigits: 2 }) ?? "∅"}</span>
                        <span className="text-zinc-600">vs</span>
                        <span className="text-zinc-300">{t.target?.toLocaleString(undefined, { maximumFractionDigits: 2 }) ?? "∅"}</span>
                        <Badge tone={ok ? "emerald" : "rose"}>{ok ? "match" : `${diff > 0 ? "+" : ""}${diff.toLocaleString(undefined, { maximumFractionDigits: 2 })}`}</Badge>
                      </div>
                    );
                  })}
                </div>
              )}
            </Panel>
            <Panel
              bodyClass="flex flex-col"
              title={
                <div className="max-w-full overflow-x-auto">
                  <Tabs
                    size="sm"
                    value={view}
                    onChange={setView}
                    items={[
                      { id: "changed", label: `Changed (${res.samples.changed.length >= 500 ? "500+" : res.samples.changed.length})` },
                      { id: "missing", label: `Missing (${res.sourceOnly})` },
                      { id: "extra", label: `Extra (${res.targetOnly})` },
                      { id: "schema", label: "Schema" },
                      { id: "sql", label: "SQL" },
                    ]}
                  />
                </div>
              }
            >
              {view === "changed" && (res.samples.changed.length ? <ResultTable columns={Object.keys(res.samples.changed[0])} rows={res.samples.changed} className="max-h-[52vh]" highlight={(_r, c) => c === "source_value" || c === "target_value"} /> : <Empty icon={<CheckCircle2 className="size-5 text-emerald-400" />} title="No changed values" body="Every matched key has the same values in the compared columns." />)}
              {view === "missing" && (res.samples.sourceOnly.length ? <ResultTable columns={Object.keys(res.samples.sourceOnly[0])} rows={res.samples.sourceOnly} className="max-h-[52vh]" /> : <Empty icon={<CheckCircle2 className="size-5 text-emerald-400" />} title="Nothing missing" body="Every source key reached the target." />)}
              {view === "extra" && (res.samples.targetOnly.length ? <ResultTable columns={Object.keys(res.samples.targetOnly[0])} rows={res.samples.targetOnly} className="max-h-[52vh]" /> : <Empty icon={<CheckCircle2 className="size-5 text-emerald-400" />} title="No extra rows" body="The target has no keys that the source lacks." />)}
              {view === "schema" && (
                <div className="space-y-2 p-3 text-xs">
                  <div>
                    <span className="text-zinc-500">Only in source: </span>
                    <span className="font-mono text-zinc-300">{res.schema.onlySource.join(", ") || "none"}</span>
                  </div>
                  <div>
                    <span className="text-zinc-500">Only in target: </span>
                    <span className="font-mono text-zinc-300">{res.schema.onlyTarget.join(", ") || "none"}</span>
                  </div>
                  <div>
                    <span className="text-zinc-500">Type family differs: </span>
                    {res.schema.typeDiffs.length ? res.schema.typeDiffs.map((t) => <span key={t.col.s} className="mr-2 font-mono text-amber-200">{`${t.col.s} (${t.s} → ${t.t})`}</span>) : <span className="font-mono text-zinc-300">none</span>}
                  </div>
                </div>
              )}
              {view === "sql" && (
                <div className="flex min-h-0 flex-1 flex-col">
                  <div className="flex items-center gap-2 border-b border-ink-700 px-3 py-1.5 text-[11px] text-zinc-500">
                    The same check as one query for {DIALECTS.find((x) => x.id === dialect)?.label}. Change the dialect in the top bar.
                    <button className="ml-auto inline-flex items-center gap-1 text-cyan-300" onClick={() => (navigator.clipboard.writeText(sql), useRuntime.getState().toast("Copied"))}>
                      <Copy className="size-3.5" /> Copy
                    </button>
                  </div>
                  <div className="max-h-[52vh] min-h-[260px] overflow-auto">
                    <CodeEditor value={sql} readOnly dialect={dialect} />
                  </div>
                </div>
              )}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
