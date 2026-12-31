"use client";
import { AlertTriangle, ArrowRightLeft, BarChart3, BookmarkPlus, Bot, Check, ChevronDown, Clock, Copy, Download, FileCode2, Lightbulb, ListTree, Loader2, Play, Sparkles, Table2, Trash2, Wand2, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodeEditor from "@/components/CodeEditor";
import ResultChart from "@/components/ResultChart";
import ResultTable, { CsvButton, download } from "@/components/ResultTable";
import { Badge, Button, cx, Empty, Kbd, Panel, Select, Tabs } from "@/components/ui";
import { chat, generate, schemaContext } from "@/lib/ai/client";
import { explainQuery, type Explanation } from "@/lib/ai/explain";
import { toDuck, translate } from "@/lib/dialect";
import { runQuery } from "@/lib/duckdb";
import { uid, useRuntime, useSettings, useWorkspace, type AiTarget } from "@/lib/store";
import { DIALECTS, type CodeFile, type Dialect, type QueryResult, type SnippetKind } from "@/lib/types";

const TARGETS: { id: AiTarget; label: string; short: string }[] = [
  { id: "sql", label: "SQL Query", short: "SQL" },
  { id: "dbt", label: "dbt Model + schema.yml", short: "dbt" },
  { id: "pyspark", label: "PySpark ETL", short: "PySpark" },
  { id: "ddl", label: "Snowflake/BigQuery DDL", short: "DDL" },
];

const EXAMPLES: Record<string, string[]> = {
  ecommerce: ["Monthly revenue by country for the last 12 months", "Top 10 customers by total amount", "Month over month revenue growth", "Top 3 products per category by revenue", "Customers who never placed an order", "Average order value by product category in 2026"],
  saas: ["Daily active users in the last 30 days", "Monthly retention cohorts", "Total MRR by plan", "Number of logins per account name this year", "Events by platform and month", "Accounts without subscriptions"],
  fintech: ["Total transaction amount by txn_type and month", "Top 5 merchants by amount in the last 90 days", "Count of failed transactions by currency", "Customers without ledger accounts", "Running total of deposits by month", "Average transaction amount by country"],
};

function stripJinja(sql: string) {
  return sql
    .replace(/\{\{\s*config\([\s\S]*?\)\s*\}\}/g, "")
    .replace(/\{%\s*if\s+is_incremental\(\)\s*%\}[\s\S]*?\{%\s*endif\s*%\}/g, "")
    .replace(/\{\{\s*(?:source\(\s*'[^']*'\s*,\s*'([^']+)'\s*\)|ref\(\s*'([^']+)'\s*\))\s*\}\}/g, (_m, a, b) => a || b)
    .replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g, "");
}

// survive navigation between modules
const cache: { prompt: string; target: AiTarget; files: CodeFile[]; active: number; notes: string[]; sources: string[]; result: (QueryResult & { total?: number }) | null } = { prompt: "", target: "sql", files: [], active: 0, notes: [], sources: [], result: null };

export default function SqlLabModule() {
  const tables = useWorkspace((s) => s.activeTables);
  const dialect = useWorkspace((s) => s.activeDialect);
  const sampleId = useWorkspace((s) => s.activeSampleId);
  const draft = useWorkspace((s) => s.sqlDraft);
  const snippets = useWorkspace((s) => s.savedSnippets);
  const history = useWorkspace((s) => s.queryHistory);
  const aiMode = useSettings((s) => s.aiMode);
  const dbStatus = useRuntime((s) => s.dbStatus);
  const toast = useRuntime((s) => s.toast);

  const [prompt, setPrompt] = useState(cache.prompt);
  const [target, setTarget] = useState<AiTarget>(cache.target);
  const [files, setFiles] = useState<CodeFile[]>(cache.files);
  const [active, setActive] = useState(cache.active);
  const [notes, setNotes] = useState<string[]>(cache.notes);
  const [sources, setSources] = useState<string[]>(cache.sources);
  const [genBusy, setGenBusy] = useState(false);
  const [genErr, setGenErr] = useState<string | null>(null);
  const [result, setResult] = useState<(QueryResult & { total?: number }) | null>(cache.result);
  const [runErr, setRunErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [side, setSide] = useState<"results" | "explain" | "translate" | "library">(cache.result ? "results" : "explain");
  const [resultView, setResultView] = useState<"table" | "chart">("table");
  const [toDialect, setToDialect] = useState<Dialect>(dialect === "bigquery" ? "snowflake" : "bigquery");
  const [plan, setPlan] = useState<string | null>(null);
  const [aiExplain, setAiExplain] = useState<string | null>(null);
  const [aiExplainBusy, setAiExplainBusy] = useState(false);
  const [showCtx, setShowCtx] = useState(false);
  const [copied, setCopied] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    Object.assign(cache, { prompt, target, files, active, notes, sources, result });
  }, [prompt, target, files, active, notes, sources, result]);

  const file = files[active];
  const isSql = file?.language === "sql";
  const runnable = isSql && !/^ddl_|^\s*CREATE\s/i.test(file.name + "\n" + file.content.replace(/^--.*$/gm, "").trim());
  const code = file?.content ?? "";

  const schemaForEditor = useMemo(() => Object.fromEntries(tables.map((t) => [t.name, t.columns.map((c) => c.name)])), [tables]);

  const doGenerate = useCallback(
    async (p = prompt, t = target) => {
      if (!p.trim()) {
        promptRef.current?.focus();
        return;
      }
      setGenBusy(true);
      setGenErr(null);
      setAiExplain(null);
      try {
        const d = useWorkspace.getState().activeDialect;
        const out = await generate(p, t, d, useWorkspace.getState().activeTables);
        setFiles(out.files);
        setActive(0);
        setNotes(out.notes);
        setSources(out.sources);
        setResult(null);
        setRunErr(null);
        setSide("explain");
        if (t === "sql" && out.files[0]) setTimeout(() => runCode(out.files[0].content), 50);
      } catch (e) {
        setGenErr(e instanceof Error ? e.message : String(e));
      } finally {
        setGenBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [prompt, target],
  );

  const runCode = useCallback(
    async (src?: string) => {
      const text = src ?? useCode.current;
      if (!text.trim()) return;
      setRunning(true);
      setRunErr(null);
      setSide("results");
      const d = useWorkspace.getState().activeDialect;
      const names = useWorkspace.getState().activeTables.map((t) => t.name);
      const { sql } = toDuck(stripJinja(text), d, names);
      const clean = sql.replace(/;\s*$/, "");
      try {
        const r = await runQuery(clean, 1000);
        setResult({ ...r, translated: clean });
        useWorkspace.getState().addHistory({ id: uid(), sql: text, at: Date.now(), ok: true, rows: (r as { total?: number }).total ?? r.rows.length, ms: r.ms });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setRunErr(msg);
        setResult({ columns: [], rows: [], ms: 0, translated: clean });
        useWorkspace.getState().addHistory({ id: uid(), sql: text, at: Date.now(), ok: false });
      } finally {
        setRunning(false);
      }
    },
    [],
  );
  const useCode = useRef(code);
  useCode.current = code;

  // hand-offs from other modules
  useEffect(() => {
    if (!draft) return;
    useWorkspace.getState().consumeDraft();
    setPrompt(draft.prompt);
    setTarget(draft.target);
    if (draft.sql) {
      setFiles([{ name: "query.sql", language: "sql", content: draft.sql + "\n" }]);
      setActive(0);
      setNotes([]);
      if (useRuntime.getState().dbStatus === "ready") setTimeout(() => runCode(draft.sql), 30);
      else setSide("explain");
    } else if (draft.prompt) {
      doGenerate(draft.prompt, draft.target);
    } else setTimeout(() => promptRef.current?.focus(), 30);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  useEffect(() => {
    if (useRuntime.getState().intent === "sql:focus") {
      useRuntime.getState().set({ intent: null });
      setTimeout(() => promptRef.current?.focus(), 30);
    }
  }, []);

  const explanation: Explanation | null = useMemo(() => (runnable && code.trim() ? explainQuery(stripJinja(code), dialect, tables) : null), [runnable, code, dialect, tables]);
  const translated = useMemo(() => (isSql && code.trim() ? translate(stripJinja(code).replace(/^\s*\n/, ""), dialect, toDialect, tables.map((t) => t.name)) : null), [isSql, code, dialect, toDialect, tables]);

  useEffect(() => {
    setPlan(null);
    if (!runnable || dbStatus !== "ready" || side !== "explain" || !code.trim()) return;
    const id = setTimeout(async () => {
      try {
        const { sql } = toDuck(stripJinja(code), dialect, tables.map((t) => t.name));
        const r = await runQuery(`EXPLAIN ${sql.replace(/;\s*$/, "")}`);
        setPlan(r.rows.map((x) => String(x.explain_value ?? Object.values(x).pop())).join("\n"));
      } catch (e) {
        setPlan(`Could not build a plan: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
      }
    }, 400);
    return () => clearTimeout(id);
  }, [code, runnable, dbStatus, side, dialect, tables]);

  const save = () => {
    if (!files.length) return;
    const kind: SnippetKind = target === "dbt" ? "dbt" : target === "pyspark" ? "pyspark" : target === "ddl" ? "ddl" : "sql";
    const title = files[0].name.replace(/^.*\//, "").replace(/\.\w+$/, "");
    const used = sources.length ? sources : tables.filter((t) => new RegExp(`\\b${t.name}\\b`, "i").test(files.map((f) => f.content).join("\n"))).map((t) => t.name);
    useWorkspace.getState().saveSnippet({ id: uid(), title, kind, dialect, prompt, files, createdAt: Date.now(), sources: used });
    toast(`Saved "${title}". It now shows in the lineage view.`);
  };

  const askAi = async () => {
    setAiExplainBusy(true);
    try {
      const out = await chat([
        { role: "system", content: `You are a senior data engineer. Explain this ${DIALECTS.find((d) => d.id === dialect)!.label} query's execution plan step by step in plain English (under 180 words), then give two concrete optimisation tips. Schema:\n${schemaContext(tables, 0)}` },
        { role: "user", content: code },
      ]);
      setAiExplain(out);
    } catch (e) {
      setAiExplain(`Could not reach the AI endpoint: ${e instanceof Error ? e.message : e}`);
    } finally {
      setAiExplainBusy(false);
    }
  };

  const examples = EXAMPLES[sampleId ?? ""] ?? (tables.length ? [`How many rows are in ${tables[0].name} by month`, `Top 10 ${tables[0].name} by ${tables[0].columns.find((c) => c.category === "number" && !c.pk)?.name ?? "count"}`, `Find duplicate ${tables[0].columns[0].name} values in ${tables[0].name}`] : []);
  const ctxText = useMemo(() => schemaContext(tables), [tables]);

  return (
    <div className="flex h-full flex-col gap-3 p-3 md:p-4">
      {/* prompt bar */}
      <div className="rounded-2xl border border-ink-600 bg-ink-900/80 p-2 shadow-[0_0_0_1px_rgba(34,211,238,.05)]">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-start">
          <div className="flex min-w-0 flex-1 items-start gap-2 rounded-xl bg-ink-850 px-3 py-2 ring-1 ring-ink-700 focus-within:ring-cyan-400/40">
            <Wand2 className="mt-1 size-4 shrink-0 text-cyan-400" />
            <textarea
              ref={promptRef}
              value={prompt}
              rows={2}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  doGenerate();
                }
              }}
              placeholder="Ask in plain English, e.g. monthly revenue by country for the last 12 months"
              className="min-h-[44px] w-full resize-none bg-transparent text-sm leading-relaxed text-zinc-100 outline-none placeholder:text-zinc-600"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="hidden sm:block">
              <Tabs value={target} onChange={setTarget} items={TARGETS.map((t) => ({ id: t.id, label: t.short }))} />
            </div>
            <Select className="sm:hidden" value={target} onChange={setTarget} options={TARGETS.map((t) => ({ id: t.id, label: t.label }))} />
            <Button variant="primary" onClick={() => doGenerate()} loading={genBusy} className="flex-1 sm:flex-none">
              {!genBusy && <Sparkles className="size-4" />} Generate
            </Button>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 px-1">
          <button onClick={() => setShowCtx((v) => !v)} className="inline-flex items-center gap-1 rounded-md border border-ink-600 bg-ink-850 px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-200">
            <Table2 className="size-3" /> Context: {tables.length} tables · {DIALECTS.find((d) => d.id === dialect)!.label} · {aiMode === "demo" ? "Demo AI" : "Live AI"}
            <ChevronDown className={cx("size-3 transition-transform", showCtx && "rotate-180")} />
          </button>
          {examples.slice(0, 6).map((e) => (
            <button key={e} onClick={() => (setPrompt(e), doGenerate(e, target))} className="rounded-full border border-ink-600 px-2.5 py-1 text-[11px] text-zinc-400 hover:border-cyan-400/40 hover:text-cyan-200">
              {e}
            </button>
          ))}
        </div>
        {showCtx && <pre className="mt-2 max-h-56 overflow-auto rounded-lg border border-ink-700 bg-ink-950 p-3 font-mono text-[10.5px] leading-relaxed text-zinc-400">{`-- Injected into every prompt (dialect: ${dialect})\n${ctxText}`}</pre>}
        {genErr && <div className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{genErr}</div>}
      </div>

      {/* split view */}
      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <Panel
          className="min-h-[380px]"
          bodyClass="flex flex-col"
          title={
            files.length > 1 ? (
              <div className="flex gap-1 overflow-x-auto">
                {files.map((f, i) => (
                  <button key={f.name} onClick={() => setActive(i)} className={cx("rounded-md px-2 py-1 font-mono text-[11px] whitespace-nowrap", i === active ? "bg-ink-700 text-cyan-300" : "text-zinc-500 hover:text-zinc-300")}>
                    {f.name.replace(/^.*\//, "")}
                  </button>
                ))}
              </div>
            ) : (
              <span className="font-mono text-xs">{file?.name ?? "Editor"}</span>
            )
          }
          icon={<FileCode2 className="size-4" />}
          actions={
            files.length > 0 && (
              <>
                <button onClick={() => (navigator.clipboard.writeText(code), setCopied(true), setTimeout(() => setCopied(false), 1200))} className="rounded-md p-1.5 text-zinc-400 hover:bg-ink-800 hover:text-zinc-200" title="Copy">
                  {copied ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
                </button>
                <button onClick={() => files.forEach((f) => download(f.name.replace(/^.*\//, ""), f.content))} className="rounded-md p-1.5 text-zinc-400 hover:bg-ink-800 hover:text-zinc-200" title="Download">
                  <Download className="size-3.5" />
                </button>
                <button onClick={save} className="rounded-md p-1.5 text-zinc-400 hover:bg-ink-800 hover:text-zinc-200" title="Save to workspace snippets">
                  <BookmarkPlus className="size-3.5" />
                </button>
              </>
            )
          }
        >
          {files.length ? (
            <>
              <div className="min-h-0 flex-1 overflow-auto">
                <CodeEditor key={file.name} value={code} language={file.language === "text" ? "sql" : file.language} dialect={dialect} schema={schemaForEditor} onChange={(v) => setFiles((fs) => fs.map((f, i) => (i === active ? { ...f, content: v } : f)))} onRun={() => runnable && runCode()} />
              </div>
              {notes.length > 0 && (
                <div className="flex flex-wrap gap-1.5 border-t border-ink-700 px-3 py-2">
                  {notes.map((n) => (
                    <Badge key={n} tone="violet" className="max-w-full truncate">
                      {n}
                    </Badge>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 border-t border-ink-700 px-3 py-2">
                <Button variant="emerald" size="sm" onClick={() => runCode()} loading={running} disabled={!runnable || dbStatus !== "ready"} title={runnable ? "Run in the in-browser DuckDB sandbox" : "Only SQL queries run in the sandbox"}>
                  {!running && <Play className="size-3.5" />} Run in Browser Sandbox
                </Button>
                <span className="hidden text-[11px] text-zinc-500 sm:inline">
                  <Kbd>⌘</Kbd> <Kbd>↵</Kbd>
                </span>
                <Button size="sm" variant="ghost" onClick={() => setSide("translate")} disabled={!isSql}>
                  <ArrowRightLeft className="size-3.5" /> Translate
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSide("explain")} disabled={!runnable}>
                  <ListTree className="size-3.5" /> Explain plan
                </Button>
                {!runnable && files.length > 0 && <span className="ml-auto text-[11px] text-zinc-500">{file.language === "python" ? "PySpark runs on your cluster" : file.language === "yaml" ? "dbt schema file" : "DDL is for your warehouse"}</span>}
              </div>
            </>
          ) : (
            <Empty icon={<Sparkles className="size-5" />} title="Describe what you need" body="dataloom reads your workspace schema and the selected dialect, then writes SQL, a dbt model with tests, a PySpark job or warehouse DDL. Demo mode works without any API key." />
          )}
        </Panel>

        <Panel
          className="min-h-[380px]"
          bodyClass="flex flex-col"
          title={
            <div className="overflow-x-auto">
              <Tabs size="sm" value={side} onChange={setSide} items={[{ id: "results", label: "Results" }, { id: "explain", label: "Explain" }, { id: "translate", label: "Translate" }, { id: "library", label: `Library` }]} />
            </div>
          }
        >
          {side === "results" && (
            <div className="flex min-h-0 flex-1 flex-col">
              {running && (
                <div className="flex items-center gap-2 p-4 text-xs text-zinc-400">
                  <Loader2 className="size-3.5 animate-spin text-cyan-400" /> Running in DuckDB-Wasm…
                </div>
              )}
              {!running && runErr && (
                <div className="m-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3">
                  <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-rose-300">
                    <AlertTriangle className="size-3.5" /> Query failed
                  </div>
                  <pre className="font-mono text-[11px] whitespace-pre-wrap text-rose-200/80">{runErr}</pre>
                </div>
              )}
              {!running && result && !runErr && (
                <>
                  <div className="flex items-center gap-3 border-b border-ink-700 px-3 py-1.5 text-[11px] text-zinc-500">
                    <span className="flex items-center gap-1 text-emerald-300">
                      <Zap className="size-3" /> {(result.total ?? result.rows.length).toLocaleString()} rows
                    </span>
                    <span>{result.ms.toFixed(0)} ms</span>
                    <span className="hidden sm:inline">DuckDB-Wasm sandbox</span>
                    <span className="ml-auto flex items-center gap-1">
                      <Tabs size="sm" value={resultView} onChange={setResultView} items={[{ id: "table", label: "Table", icon: <Table2 className="size-3" /> }, { id: "chart", label: "Chart", icon: <BarChart3 className="size-3" /> }]} />
                      <CsvButton columns={result.columns} rows={result.rows} />
                    </span>
                  </div>
                  {resultView === "chart" ? <ResultChart columns={result.columns} rows={result.rows} /> : <ResultTable columns={result.columns} rows={result.rows} className="min-h-0 flex-1" />}
                </>
              )}
              {!running && !result && !runErr && <Empty icon={<Play className="size-5" />} title="No results yet" body="Run the query to execute it against your workspace tables in the browser." />}
              {result?.translated && (
                <details className="border-t border-ink-700 px-3 py-2 text-[11px] text-zinc-500">
                  <summary className="cursor-pointer">SQL sent to DuckDB (translated from {DIALECTS.find((d) => d.id === dialect)!.label})</summary>
                  <pre className="mt-2 max-h-40 overflow-auto font-mono text-[10.5px] text-zinc-400">{result.translated}</pre>
                </details>
              )}
            </div>
          )}

          {side === "explain" && (
            <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
              {!explanation ? (
                <Empty icon={<ListTree className="size-5" />} title="Nothing to explain yet" body="Generate or paste a SQL query to see how it runs, step by step." />
              ) : (
                <>
                  <ol className="relative space-y-2 border-l border-ink-600 pl-4">
                    {explanation.steps.map((s, i) => (
                      <li key={i} className="relative">
                        <span className={cx("absolute top-1 -left-[21.5px] grid size-[11px] place-items-center rounded-full ring-2 ring-ink-900", { cte: "bg-violet-400", scan: "bg-zinc-400", join: "bg-cyan-400", filter: "bg-amber-400", aggregate: "bg-emerald-400", window: "bg-pink-400", having: "bg-amber-400", sort: "bg-sky-400", limit: "bg-sky-400", project: "bg-zinc-500" }[s.kind])} />
                        <div className="text-[12.5px] font-semibold text-zinc-100">
                          {i + 1}. {s.title}
                        </div>
                        <div className="text-[11.5px] leading-relaxed text-zinc-400">{s.detail}</div>
                      </li>
                    ))}
                  </ol>
                  {explanation.warnings.map((w) => (
                    <div key={w} className="flex gap-2 rounded-lg border border-amber-500/25 bg-amber-500/5 p-2.5 text-[11.5px] text-amber-200/90">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {w}
                    </div>
                  ))}
                  {explanation.tips.map((w) => (
                    <div key={w} className="flex gap-2 rounded-lg border border-ink-700 bg-ink-850 p-2.5 text-[11.5px] text-zinc-300">
                      <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-cyan-400" /> {w}
                    </div>
                  ))}
                  {plan && (
                    <details open className="rounded-lg border border-ink-700 bg-ink-950">
                      <summary className="cursor-pointer px-3 py-2 text-[11px] font-medium text-zinc-400">Physical plan from the DuckDB sandbox</summary>
                      <pre className="max-h-72 overflow-auto px-3 pb-3 font-mono text-[10px] leading-tight text-emerald-200/80">{plan}</pre>
                    </details>
                  )}
                  {aiMode === "live" && (
                    <div>
                      <Button size="sm" onClick={askAi} loading={aiExplainBusy}>
                        <Bot className="size-3.5" /> Ask AI to explain
                      </Button>
                      {aiExplain && <div className="mt-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-3 text-xs leading-relaxed whitespace-pre-wrap text-zinc-300">{aiExplain}</div>}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {side === "translate" && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 px-3 py-2 text-xs">
                <Badge tone="cyan">{DIALECTS.find((d) => d.id === dialect)!.label}</Badge>
                <ArrowRightLeft className="size-3.5 text-zinc-500" />
                <Select value={toDialect} onChange={setToDialect} options={DIALECTS.filter((d) => d.id !== dialect).map((d) => ({ id: d.id, label: d.label }))} className="w-44" />
                <Button
                  size="sm"
                  className="ml-auto"
                  disabled={!translated}
                  onClick={() => {
                    if (!translated) return;
                    useWorkspace.getState().setDialect(toDialect);
                    setFiles((fs) => fs.map((f, i) => (i === active ? { ...f, content: translated.sql } : f)));
                    setToDialect(dialect);
                    toast(`Switched the workspace to ${DIALECTS.find((d) => d.id === toDialect)!.label}`, "info");
                  }}
                >
                  Use this version
                </Button>
              </div>
              {translated ? (
                <>
                  <div className="min-h-0 flex-1 overflow-auto">
                    <CodeEditor value={translated.sql} readOnly dialect={toDialect} />
                  </div>
                  <div className="flex flex-wrap gap-1.5 border-t border-ink-700 px-3 py-2">
                    {translated.notes.length ? translated.notes.map((n) => <Badge key={n} tone={/not supported|no TRY_CAST/.test(n) ? "amber" : "zinc"}>{n}</Badge>) : <span className="text-[11px] text-zinc-500">No dialect-specific changes were needed.</span>}
                  </div>
                </>
              ) : (
                <Empty icon={<ArrowRightLeft className="size-5" />} title="Nothing to translate" body="Translation works on SQL files." />
              )}
            </div>
          )}

          {side === "library" && (
            <div className="min-h-0 flex-1 overflow-auto p-2">
              <div className="px-1 pb-1 text-[10.5px] font-semibold tracking-wider text-zinc-500 uppercase">Saved snippets</div>
              {snippets.length === 0 && <p className="px-1 pb-3 text-xs text-zinc-500">Save generated code with the bookmark button. Saved snippets also appear in the lineage view.</p>}
              {snippets.map((s) => (
                <div key={s.id} className="group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-ink-800">
                  <button
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    onClick={() => {
                      setFiles(s.files);
                      setActive(0);
                      setPrompt(s.prompt ?? "");
                      setTarget(s.kind === "dbt" ? "dbt" : s.kind === "pyspark" || s.kind === "python" ? "pyspark" : s.kind === "ddl" ? "ddl" : "sql");
                      if (s.dialect !== dialect) useWorkspace.getState().setDialect(s.dialect);
                      setSide("explain");
                    }}
                  >
                    <Badge tone={s.kind === "dbt" ? "amber" : s.kind === "pyspark" ? "emerald" : "cyan"}>{s.kind}</Badge>
                    <span className="truncate font-mono text-xs text-zinc-200">{s.title}</span>
                    <span className="ml-auto shrink-0 text-[10px] text-zinc-600">{DIALECTS.find((d) => d.id === s.dialect)?.short}</span>
                  </button>
                  <button onClick={() => useWorkspace.getState().deleteSnippet(s.id)} className="rounded p-1 text-zinc-600 opacity-0 group-hover:opacity-100 hover:text-rose-300" aria-label="Delete snippet">
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              ))}
              <div className="mt-3 px-1 pb-1 text-[10.5px] font-semibold tracking-wider text-zinc-500 uppercase">Query history</div>
              {history.length === 0 && <p className="px-1 text-xs text-zinc-500">Queries you run appear here.</p>}
              {history.slice(0, 25).map((h) => (
                <button key={h.id} onClick={() => (setFiles([{ name: "query.sql", language: "sql", content: h.sql }]), setActive(0), setTarget("sql"))} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-ink-800">
                  <span className={cx("size-1.5 shrink-0 rounded-full", h.ok ? "bg-emerald-400" : "bg-rose-400")} />
                  <span className="truncate font-mono text-[11px] text-zinc-300">{h.sql.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim().slice(0, 90)}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-1 text-[10px] text-zinc-600">
                    <Clock className="size-3" />
                    {new Date(h.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </span>
                </button>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
