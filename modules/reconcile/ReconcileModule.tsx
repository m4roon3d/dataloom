"use client";
import { Copy, Download, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import CodeEditor from "@/components/CodeEditor";
import ResultTable, { download, toCSV } from "@/components/ResultTable";
import { Badge, Button, cx, Empty, fieldClass, Notice, Page, Select, Stat, Stats, Tabs } from "@/components/ui";
import { ACCEPT, readUpload, registerFileTable, registerUpload } from "@/lib/files";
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
      if (!u) return;
      const t = await registerUpload(u);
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
      <div className="mb-1.5 text-xs font-medium text-silk-300">{label}</div>
      <div className="flex gap-2">
        <Select label={label} mono value={value} onChange={onChange} options={[{ id: "", label: "Pick a table" }, ...tables.filter((t) => t.name !== exclude).map((t) => ({ id: t.name, label: t.name }))]} className="min-w-0 flex-1" />
        <input ref={ref} type="file" accept={ACCEPT} className="hidden" onChange={(e) => (e.target.files?.[0] && onFile(e.target.files[0]), (e.target.value = ""))} />
        <Button onClick={() => ref.current?.click()} loading={busy} title="Use a file for this side">
          {!busy && <Upload className="size-4" />}
          <span className="max-sm:sr-only">File</span>
        </Button>
      </div>
    </div>
  );
}

function Chips({ items, on, toggle }: { items: Pair[]; on: string[]; toggle: (p: Pair) => void }) {
  if (!items.length) return <span className="text-sm text-silk-500">The two tables share no column names.</span>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((p) => {
        const active = on.includes(p.s);
        return (
          <button key={p.s} type="button" onClick={() => toggle(p)} aria-pressed={active} className={cx("rounded border px-2 py-1 font-mono text-xs transition-colors pointer-coarse:py-2", active ? "border-thread-500 bg-thread-400/10 text-thread-200" : "border-ink-600 text-silk-500 hover:text-silk-200")}>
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

  const empty = (title: string, body: string) => <Empty title={title} body={body} />;
  const num = (v: number | null) => v?.toLocaleString(undefined, { maximumFractionDigits: 2 }) ?? "none";

  return (
    <Page className="gap-6">
      <section>
        <div className="flex flex-col gap-4 md:flex-row md:items-end">
          <TablePick label="Source, what you expect" value={srcName} onChange={setSrc} exclude={tgtName} />
          <span aria-hidden className="mb-4 hidden h-px w-10 shrink-0 bg-thread-500 md:block" />
          <TablePick label="Target, what was loaded" value={tgtName} onChange={setTgt} exclude={srcName} />
        </div>
        {src && tgt && (
          <div className="mt-6 space-y-5">
            <div>
              <div className="mb-1.5 text-xs font-medium text-silk-300">Match rows on</div>
              <Chips items={common} on={keys} toggle={(p) => (setKeys(keys.includes(p.s) ? keys.filter((k) => k !== p.s) : [...keys, p.s]), setCols(cols.filter((c) => c !== p.s)))} />
            </div>
            <div>
              <div className="mb-1.5 flex items-baseline gap-3 text-xs font-medium text-silk-300">
                Compare
                <button type="button" className="rounded-sm font-normal text-thread-300 hover:text-thread-200" onClick={() => setCols(common.map((p) => p.s).filter((c) => !keys.includes(c)))}>
                  all columns
                </button>
                <button type="button" className="rounded-sm font-normal text-silk-500 hover:text-silk-200" onClick={() => setCols([])}>
                  none
                </button>
              </div>
              <Chips items={common.filter((p) => !keys.includes(p.s))} on={cols} toggle={(p) => setCols(cols.includes(p.s) ? cols.filter((c) => c !== p.s) : [...cols, p.s])} />
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm text-silk-200">
              <label className="flex items-center gap-2.5">
                <input type="checkbox" checked={opts.trim} onChange={(e) => setOpts({ ...opts, trim: e.target.checked })} /> Ignore extra spaces
              </label>
              <label className="flex items-center gap-2.5">
                <input type="checkbox" checked={opts.ignoreCase} onChange={(e) => setOpts({ ...opts, ignoreCase: e.target.checked })} /> Ignore case
              </label>
              <label className="flex items-center gap-2.5">
                Numbers may differ by
                <input type="number" min={0} step="0.01" value={opts.tolerance} onChange={(e) => setOpts({ ...opts, tolerance: Math.max(0, Number(e.target.value) || 0) })} className={cx(fieldClass, "!w-20")} />
              </label>
              <Button variant="primary" className="sm:ml-auto" onClick={run} loading={busy} disabled={!ready}>
                Compare
              </Button>
            </div>
          </div>
        )}
      </section>

      {err && <Notice tone="rose">{err}</Notice>}
      {!res && !busy && !err && !(src && tgt) && (
        <div className="border-t border-ink-700">
          <Empty
            title="Did everything arrive, and arrive unchanged?"
            body="Rows are matched on a key, then every shared column is compared and the totals are added up on both sides. You get a report you can sign off."
            action={
              <Button onClick={loadDemo} loading={demoBusy} disabled={dbStatus !== "ready"}>
                Try a pair with typical differences
              </Button>
            }
          />
        </div>
      )}

      {res && !busy && (
        <section className="border-t border-ink-700 pt-6">
          <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
            <div className="min-w-0 flex-1 basis-72">
              <h2 className={cx("display text-lg", pass ? "text-good-300" : "text-bad-300")}>{pass ? "The target matches the source" : "The target differs from the source"}</h2>
              <p className="mt-1 text-sm text-silk-400">
                {res.source} against {res.target}, matched on {res.keys.map((k) => k.s).join(" and ")}
              </p>
            </div>
            <div className="flex gap-2">
              <Button onClick={() => download(`recon_${res.source}_${res.target}.md`, reportMarkdown(res, opts), "text/markdown")}>
                <Download className="size-4" /> Report
              </Button>
              <Button onClick={() => res.samples.changed.length && download(`recon_changed_${res.target}.csv`, toCSV(Object.keys(res.samples.changed[0]), res.samples.changed), "text/csv")} disabled={!res.samples.changed.length}>
                <Download className="size-4" /> Changes
              </Button>
            </div>
          </div>
          <Stats className="mt-5">
            <Stat label="Source rows" value={res.sourceRows.toLocaleString()} />
            <Stat label="Target rows" value={res.targetRows.toLocaleString()} tone={res.targetRows === res.sourceRows ? "zinc" : "amber"} />
            <Stat label="Matched" value={res.matched.toLocaleString()} />
            <Stat label="Missing" value={res.sourceOnly} tone={res.sourceOnly ? "rose" : "zinc"} />
            <Stat label="Extra" value={res.targetOnly} tone={res.targetOnly ? "amber" : "zinc"} />
            <Stat label="Changed" value={res.changed} tone={res.changed ? "rose" : "zinc"} />
            <Stat label="Repeated keys" value={`${res.sourceDupKeys} and ${res.targetDupKeys}`} tone={res.sourceDupKeys || res.targetDupKeys ? "amber" : "zinc"} sub="source and target" />
          </Stats>
          <div className="mt-8 grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.2fr)]">
            <div className="space-y-8">
              <div>
                <h3 className="text-sm font-semibold text-silk-100">Changed values by column</h3>
                {res.byColumn.length === 0 && <p className="mt-2 text-sm text-silk-500">No columns were compared.</p>}
                <ul className="mt-3 space-y-3">
                  {res.byColumn.map((c) => (
                    <li key={c.col.s} className="text-xs">
                      <div className="flex justify-between">
                        <span className="font-mono text-silk-300">{c.col.s}</span>
                        <span className={cx("tabular-nums", c.mismatches ? "text-bad-300" : "text-silk-500")}>{c.mismatches}</span>
                      </div>
                      <div className="mt-1.5 h-[3px] bg-ink-800">
                        <div className="h-full bg-bad-400" style={{ width: `${(c.mismatches / maxMis) * 100}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
              {res.totals.length > 0 && (
                <div>
                  <h3 className="text-sm font-semibold text-silk-100">Totals</h3>
                  <ul className="mt-3 border-t border-ink-700">
                    {res.totals.map((t) => {
                      const diff = (t.target ?? 0) - (t.source ?? 0);
                      const ok = Math.abs(diff) <= Math.max(opts.tolerance, 0.005);
                      return (
                        <li key={t.col.s} className="border-b border-ink-700 py-2.5 text-xs">
                          <div className="flex items-baseline justify-between gap-3">
                            <span className="font-mono text-silk-300">{t.col.s}</span>
                            <Badge tone={ok ? "emerald" : "rose"}>{ok ? "equal" : `${diff > 0 ? "+" : ""}${num(diff)}`}</Badge>
                          </div>
                          <div className="mt-1 text-silk-500 tabular-nums">
                            {num(t.source)} in source, {num(t.target)} in target
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
            <div className="min-w-0">
              <div className="border-b border-ink-700">
                <Tabs
                  size="sm"
                  label="Differences"
                  value={view}
                  onChange={setView}
                  className="-mb-px"
                  items={[
                    { id: "changed", label: `Changed, ${res.samples.changed.length >= 500 ? "500+" : res.samples.changed.length}` },
                    { id: "missing", label: `Missing, ${res.sourceOnly}` },
                    { id: "extra", label: `Extra, ${res.targetOnly}` },
                    { id: "schema", label: "Schema" },
                    { id: "sql", label: "SQL" },
                  ]}
                />
              </div>
              {view === "changed" && (res.samples.changed.length ? <ResultTable columns={Object.keys(res.samples.changed[0])} rows={res.samples.changed} className="max-h-[56vh]" highlight={(_r, c) => c === "source_value" || c === "target_value"} /> : empty("No changed values", "Every matched key has the same values in the compared columns."))}
              {view === "missing" && (res.samples.sourceOnly.length ? <ResultTable columns={Object.keys(res.samples.sourceOnly[0])} rows={res.samples.sourceOnly} className="max-h-[56vh]" /> : empty("Nothing is missing", "Every source key reached the target."))}
              {view === "extra" && (res.samples.targetOnly.length ? <ResultTable columns={Object.keys(res.samples.targetOnly[0])} rows={res.samples.targetOnly} className="max-h-[56vh]" /> : empty("No extra rows", "The target has no keys that the source lacks."))}
              {view === "schema" && (
                <dl className="text-sm">
                  {[
                    ["Only in the source", res.schema.onlySource.join(", ")],
                    ["Only in the target", res.schema.onlyTarget.join(", ")],
                    ["Different kind of type", res.schema.typeDiffs.map((t) => `${t.col.s} (${t.s}, then ${t.t})`).join(", ")],
                  ].map(([k, v]) => (
                    <div key={k} className="flex flex-col gap-x-6 border-b border-ink-700 py-3 sm:flex-row">
                      <dt className="w-44 shrink-0 text-silk-500">{k}</dt>
                      <dd className={cx("min-w-0", v ? "font-mono text-xs leading-5 text-silk-200" : "text-silk-500")}>{v || "nothing"}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {view === "sql" && (
                <>
                  <div className="flex items-center gap-3 py-2.5 text-sm text-silk-400">
                    The same check as one query for {DIALECTS.find((x) => x.id === dialect)?.label}.
                    <Button size="sm" variant="ghost" className="ml-auto" onClick={() => (navigator.clipboard.writeText(sql), useRuntime.getState().toast("Copied"))}>
                      <Copy className="size-3.5" /> Copy
                    </Button>
                  </div>
                  <div className="h-[52vh] overflow-auto rounded-md border border-ink-700 bg-ink-900">
                    <CodeEditor value={sql} readOnly dialect={dialect} />
                  </div>
                </>
              )}
            </div>
          </div>
        </section>
      )}
    </Page>
  );
}
