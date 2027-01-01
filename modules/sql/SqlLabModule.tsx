"use client";
import { BookmarkPlus, ChevronDown, Copy, Download, Play, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodeEditor from "@/components/CodeEditor";
import ResultChart from "@/components/ResultChart";
import ResultTable, { CsvButton, download } from "@/components/ResultTable";
import { Button, cx, Empty, fieldClass, IconButton, Notice, Segmented, Select, Tabs } from "@/components/ui";
import { chat, generate, schemaContext } from "@/lib/ai/client";
import { explainQuery, type Explanation } from "@/lib/ai/explain";
import { toDuck, translate } from "@/lib/dialect";
import { runQuery } from "@/lib/duckdb";
import { uid, useRuntime, useSettings, useWorkspace, type AiTarget } from "@/lib/store";
import { activeWorkspaceId } from "@/lib/workspaces";
import { DIALECTS, type CodeFile, type Dialect, type QueryResult, type SnippetKind } from "@/lib/types";

const TARGETS: { id: AiTarget; label: string; short: string }[] = [
  { id: "sql", label: "A SQL query", short: "SQL" },
  { id: "dbt", label: "A dbt model with tests", short: "dbt" },
  { id: "pyspark", label: "A PySpark job", short: "PySpark" },
  { id: "ddl", label: "CREATE TABLE for the warehouse", short: "DDL" },
];

const EXAMPLES: Record<string, string[]> = {
  ecommerce: ["Monthly revenue by country for the last 12 months", "Top 10 customers by total amount", "Month over month revenue growth", "Top 3 products per category by revenue", "Customers who never placed an order", "Average order value by product category in 2026"],
  saas: ["Daily active users in the last 30 days", "Monthly retention cohorts", "Total MRR by plan", "Number of logins per account name this year", "Events by platform and month", "Accounts without subscriptions"],
  fintech: ["Total transaction amount by txn_type and month", "Top 5 merchants by amount in the last 90 days", "Count of failed transactions by currency", "Customers without ledger accounts", "Running total of deposits by month", "Average transaction amount by country"],
  logistics: ["Total freight charge by month", "Top 10 carriers by total amount", "Number of shipments per equipment type", "Average distance by carrier", "Shipments without events"],
};

function stripJinja(sql: string) {
  return sql
    .replace(/\{\{\s*config\([\s\S]*?\)\s*\}\}/g, "")
    .replace(/\{%\s*if\s+is_incremental\(\)\s*%\}[\s\S]*?\{%\s*endif\s*%\}/g, "")
    .replace(/\{\{\s*(?:source\(\s*'[^']*'\s*,\s*'([^']+)'\s*\)|ref\(\s*'([^']+)'\s*\))\s*\}\}/g, (_m, a, b) => a || b)
    .replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g, "");
}

// survives navigation between pages, one per workspace
const caches = new Map<string, Cache>();
interface Cache { prompt: string; target: AiTarget; files: CodeFile[]; active: number; notes: string[]; sources: string[]; result: (QueryResult & { total?: number }) | null }
const cacheFor = (id: string) => caches.get(id) ?? (caches.set(id, { prompt: "", target: "sql", files: [], active: 0, notes: [], sources: [], result: null }), caches.get(id)!);

export default function SqlLabModule() {
  const cache = cacheFor(activeWorkspaceId());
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
  const promptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    Object.assign(cache, { prompt, target, files, active, notes, sources, result });
  }, [cache, prompt, target, files, active, notes, sources, result]);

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
    toast(`Saved ${title}. Lineage now shows what it reads.`);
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

  const name = DIALECTS.find((d) => d.id === dialect)!.label;
  const dot = { cte: "bg-note-400", scan: "bg-silk-400", join: "bg-thread-400", filter: "bg-warn-400", aggregate: "bg-good-400", window: "bg-note-400", having: "bg-warn-400", sort: "bg-silk-400", limit: "bg-silk-400", project: "bg-silk-500" } as const;
  const openSnippet = (x: (typeof snippets)[number]) => {
    setFiles(x.files);
    setActive(0);
    setPrompt(x.prompt ?? "");
    setTarget(x.kind === "dbt" ? "dbt" : x.kind === "pyspark" || x.kind === "python" ? "pyspark" : x.kind === "ddl" ? "ddl" : "sql");
    if (x.dialect !== dialect) useWorkspace.getState().setDialect(x.dialect);
    setSide("explain");
  };

  return (
    <div className="flex min-h-full flex-col lg:h-full">
      {/* the question */}
      <div className="shrink-0 border-b border-ink-700 px-4 py-4 md:px-6">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
          <textarea
            ref={promptRef}
            aria-label="Your question"
            value={prompt}
            rows={1}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                doGenerate();
              }
            }}
            placeholder="Ask in plain English, such as monthly revenue by country for the last 12 months"
            className={cx(fieldClass, "field-sizing-content h-auto max-h-40 min-h-11 flex-1 resize-none py-2.5 text-base leading-snug pointer-coarse:h-auto")}
          />
          <div className="flex items-center gap-2 lg:h-11">
            <Segmented label="Write it as" value={target} onChange={setTarget} items={TARGETS.map((t) => ({ id: t.id, label: t.short, title: t.label }))} className="min-w-0 max-lg:flex-1" />
            <Button variant="primary" onClick={() => doGenerate()} loading={genBusy}>
              Write it
            </Button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1.5 text-xs">
          {examples.slice(0, 4).map((e) => (
            <button key={e} type="button" onClick={() => (setPrompt(e), doGenerate(e, target))} className="rounded-sm text-left text-silk-400 transition-colors hover:text-thread-200 max-sm:[&:nth-child(n+3)]:hidden">
              {e}
            </button>
          ))}
          <button type="button" aria-expanded={showCtx} onClick={() => setShowCtx((v) => !v)} className="ml-auto inline-flex items-center gap-1 rounded-sm text-silk-500 hover:text-silk-200">
            {aiMode === "demo" ? "Built-in writer" : "Live AI"} sees {tables.length} tables <ChevronDown className={cx("size-3 transition-transform", showCtx && "rotate-180")} />
          </button>
        </div>
        {showCtx && (
          <div className="mt-3">
            <pre className="max-h-56 overflow-auto rounded-md border border-ink-700 bg-ink-900 p-3 font-mono text-xs leading-relaxed text-silk-400">{ctxText || "No tables in this workspace yet."}</pre>
            <button type="button" onClick={() => useSettings.getState().set({ settingsOpen: true })} className="mt-2 rounded-sm text-xs text-thread-300 hover:text-thread-200">
              {aiMode === "demo" ? "Use your own AI model instead" : "Change the AI model"}
            </button>
          </div>
        )}
        {genErr && <Notice tone="rose" className="mt-3">{genErr}</Notice>}
      </div>

      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        {/* the code */}
        <section aria-label="Code" className="flex min-h-[360px] min-w-0 flex-col border-ink-700 max-lg:border-b lg:min-h-0 lg:border-r">
          <div className="flex h-11 shrink-0 items-center gap-1 border-b border-ink-700 pr-2 pl-2 md:pl-4">
            {files.length > 1 ? <Tabs size="sm" label="Files" value={String(active)} onChange={(v) => setActive(Number(v))} items={files.map((f, i) => ({ id: String(i), label: f.name.replace(/^.*\//, "") }))} /> : <span className="truncate px-2 font-mono text-xs text-silk-400">{file?.name ?? "query.sql"}</span>}
            {files.length > 0 && (
              <div className="ml-auto flex">
                <IconButton label="Copy" onClick={() => (navigator.clipboard.writeText(code), toast("Copied"))}>
                  <Copy className="size-4" />
                </IconButton>
                <IconButton label="Download" onClick={() => files.forEach((f) => download(f.name.replace(/^.*\//, ""), f.content))}>
                  <Download className="size-4" />
                </IconButton>
                <IconButton label="Save to this workspace" onClick={save}>
                  <BookmarkPlus className="size-4" />
                </IconButton>
              </div>
            )}
          </div>
          {files.length ? (
            <>
              <div className="min-h-0 flex-1 overflow-auto">
                <CodeEditor key={file.name} value={code} language={file.language === "text" ? "sql" : file.language} dialect={dialect} schema={schemaForEditor} onChange={(v) => setFiles((fs) => fs.map((f, i) => (i === active ? { ...f, content: v } : f)))} onRun={() => runnable && runCode()} />
              </div>
              {notes.length > 0 && <p className="shrink-0 border-t border-ink-700 px-4 py-2 text-xs leading-relaxed text-silk-500 md:px-6">{notes.join(". ")}.</p>}
              <div className="flex shrink-0 items-center gap-2 border-t border-ink-700 px-4 py-2 md:px-6">
                <Button size="sm" variant="accent" onClick={() => runCode()} loading={running} disabled={!runnable || dbStatus !== "ready"}>
                  {!running && <Play className="size-3.5" />} Run here
                </Button>
                <span className="text-xs text-silk-500">{runnable ? <span className="max-sm:hidden">Ctrl or ⌘ and Enter runs it on the rows in your browser</span> : file.language === "python" ? "PySpark runs on your cluster" : file.language === "yaml" ? "A dbt schema file" : "This one is for your warehouse"}</span>
              </div>
            </>
          ) : (
            <Empty title="Ask, or write your own" body="Your tables and the chosen warehouse are taken into account. You get SQL, a dbt model with tests, a PySpark job or warehouse DDL." action={<Button onClick={() => setFiles([{ name: "query.sql", language: "sql", content: tables[0] ? `SELECT *\nFROM ${tables[0].name}\nLIMIT 100\n` : "SELECT 1\n" }])}>Start with an empty query</Button>} />
          )}
        </section>

        {/* what it does */}
        <section aria-label="Output" className="flex min-h-[360px] min-w-0 flex-col lg:min-h-0">
          <div className="flex h-11 shrink-0 items-center border-b border-ink-700 px-2 md:px-4">
            <Tabs size="sm" label="Output" value={side} onChange={setSide} items={[{ id: "results", label: "Results" }, { id: "explain", label: "How it runs" }, { id: "translate", label: "Translate" }, { id: "library", label: "Saved" }]} />
          </div>
          {side === "results" && (
            <div className="flex min-h-0 flex-1 flex-col">
              {running && <p className="p-6 text-sm text-silk-500">Running</p>}
              {!running && runErr && (
                <Notice tone="rose" className="m-4 md:mx-6">
                  The query didn&apos;t run.
                  <pre className="mt-1.5 font-mono text-xs whitespace-pre-wrap text-silk-400">{runErr}</pre>
                </Notice>
              )}
              {!running && result && !runErr && (
                <>
                  <div className="flex shrink-0 items-center gap-3 px-4 py-2 text-xs text-silk-500 md:px-6">
                    <span>
                      <span className="text-silk-200">{(result.total ?? result.rows.length).toLocaleString()} rows</span> in {result.ms.toFixed(0)} ms
                    </span>
                    <span className="ml-auto flex items-center gap-2">
                      <Segmented label="Show as" value={resultView} onChange={setResultView} items={[{ id: "table", label: "Table" }, { id: "chart", label: "Chart" }]} />
                      <CsvButton columns={result.columns} rows={result.rows} />
                    </span>
                  </div>
                  {resultView === "chart" ? <ResultChart columns={result.columns} rows={result.rows} /> : <ResultTable columns={result.columns} rows={result.rows} className="min-h-0 flex-1 border-t border-ink-700" />}
                </>
              )}
              {!running && !result && !runErr && <Empty title="No results yet" body="Run the query to see its rows. It runs on the tables in this workspace, inside your browser." />}
              {result?.translated && (
                <details className="shrink-0 border-t border-ink-700 px-4 py-2 text-xs text-silk-500 md:px-6">
                  <summary>The SQL that ran here, translated from {name}</summary>
                  <pre className="mt-2 max-h-40 overflow-auto font-mono text-xs text-silk-400">{result.translated}</pre>
                </details>
              )}
            </div>
          )}

          {side === "explain" && (
            <div className="min-h-0 flex-1 overflow-auto px-4 py-5 md:px-6">
              {!explanation ? (
                <Empty title="Nothing to explain yet" body="Write or paste a query to see how it runs, step by step." />
              ) : (
                <>
                  <ol className="relative space-y-3.5 before:absolute before:top-2 before:bottom-2 before:left-[3px] before:w-px before:bg-ink-600">
                    {explanation.steps.map((x, i) => (
                      <li key={i} className="relative pl-6">
                        <span aria-hidden className={cx("absolute top-[7px] left-0 size-[7px] rounded-full ring-4 ring-ink-950", dot[x.kind])} />
                        <div className="text-sm font-medium text-silk-100">{x.title}</div>
                        <div className="text-sm text-silk-400">{x.detail}</div>
                      </li>
                    ))}
                  </ol>
                  {(explanation.warnings.length > 0 || explanation.tips.length > 0) && (
                    <div className="mt-6 space-y-2">
                      {explanation.warnings.map((w) => (
                        <Notice key={w} tone="amber">
                          {w}
                        </Notice>
                      ))}
                      {explanation.tips.map((w) => (
                        <Notice key={w}>{w}</Notice>
                      ))}
                    </div>
                  )}
                  {plan && (
                    <details className="mt-6 text-sm text-silk-400">
                      <summary>The engine&apos;s own plan</summary>
                      <pre className="mt-2 max-h-80 overflow-auto rounded-md border border-ink-700 bg-ink-900 p-3 font-mono text-[10px] leading-tight text-silk-400">{plan}</pre>
                    </details>
                  )}
                  {aiMode === "live" && (
                    <div className="mt-6">
                      <Button size="sm" onClick={askAi} loading={aiExplainBusy}>
                        Ask AI to explain it
                      </Button>
                      {aiExplain && <p className="mt-3 text-sm leading-relaxed whitespace-pre-wrap text-silk-300">{aiExplain}</p>}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {side === "translate" && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-ink-700 px-4 py-2.5 text-sm text-silk-400 md:px-6">
                From {name} to
                <Select label="Translate to" value={toDialect} onChange={setToDialect} options={DIALECTS.filter((d) => d.id !== dialect).map((d) => ({ id: d.id, label: d.label }))} className="w-44" />
                <Button
                  size="sm"
                  className="ml-auto"
                  disabled={!translated}
                  onClick={() => {
                    if (!translated) return;
                    useWorkspace.getState().setDialect(toDialect);
                    setFiles((fs) => fs.map((f, i) => (i === active ? { ...f, content: translated.sql } : f)));
                    setToDialect(dialect);
                    toast(`The workspace now writes ${DIALECTS.find((d) => d.id === toDialect)!.label}`, "info");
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
                  <div className="max-h-40 shrink-0 overflow-auto border-t border-ink-700 px-4 py-2.5 text-xs text-silk-500 md:px-6">
                    {translated.notes.length ? (
                      <ul className="space-y-1">
                        {translated.notes.map((n) => (
                          <li key={n} className={/not supported|no TRY_CAST/.test(n) ? "text-warn-300" : ""}>
                            {n}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      "Nothing had to change."
                    )}
                  </div>
                </>
              ) : (
                <Empty title="Nothing to translate" body="Write or open a SQL query first." />
              )}
            </div>
          )}

          {side === "library" && (
            <div className="min-h-0 flex-1 overflow-auto px-4 py-5 md:px-6">
              <h2 className="text-sm font-semibold text-silk-100">Saved code</h2>
              {snippets.length === 0 && <p className="mt-1.5 text-sm text-silk-500">Keep a query with the bookmark above the editor. Lineage then shows which columns it reads.</p>}
              <ul className={cx("mt-2", snippets.length > 0 && "border-t border-ink-700")}>
                {snippets.map((x) => (
                  <li key={x.id} className="flex items-center gap-2 border-b border-ink-700">
                    <button type="button" className="flex min-w-0 flex-1 items-baseline gap-3 py-2.5 text-left" onClick={() => openSnippet(x)}>
                      <span className="truncate font-mono text-xs text-silk-100">{x.title}</span>
                      <span className="ml-auto shrink-0 text-xs text-silk-500">
                        {x.kind === "sql" ? "SQL" : x.kind === "pyspark" ? "PySpark" : x.kind === "ddl" ? "DDL" : x.kind}, {DIALECTS.find((d) => d.id === x.dialect)?.label}
                      </span>
                    </button>
                    <IconButton label={`Delete ${x.title}`} onClick={() => (useWorkspace.getState().deleteSnippet(x.id), toast(`Deleted ${x.title}`, "info", { label: "Undo", run: () => useWorkspace.getState().saveSnippet(x) }))}>
                      <Trash2 className="size-4" />
                    </IconButton>
                  </li>
                ))}
              </ul>
              <h2 className="mt-7 text-sm font-semibold text-silk-100">Recent queries</h2>
              {history.length === 0 && <p className="mt-1.5 text-sm text-silk-500">Queries you run appear here.</p>}
              <ul className={cx("mt-2", history.length > 0 && "border-t border-ink-700")}>
                {history.slice(0, 25).map((h) => (
                  <li key={h.id} className="border-b border-ink-700">
                    <button type="button" onClick={() => (setFiles([{ name: "query.sql", language: "sql", content: h.sql }]), setActive(0), setTarget("sql"))} className="flex w-full items-baseline gap-3 py-2.5 text-left">
                      <span aria-hidden className={cx("size-1.5 shrink-0 -translate-y-px rounded-full", h.ok ? "bg-good-400" : "bg-bad-400")} />
                      <span className="truncate font-mono text-xs text-silk-300">{h.sql.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim().slice(0, 90)}</span>
                      <span className="ml-auto shrink-0 text-xs text-silk-500">{new Date(h.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
