"use client";
import { Background, BackgroundVariant, Controls, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow, type NodeMouseHandler } from "@xyflow/react";
import { ArrowDownRight, ArrowUpLeft, BookOpenText, Check, GitCompareArrows, Copy, FileCode2, GitBranch, Layers, Network, Play, ScanSearch, Sparkles, Trash2, Workflow, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import CodeEditor from "@/components/CodeEditor";
import ResultTable from "@/components/ResultTable";
import { Badge, Button, cx, Panel, Tabs } from "@/components/ui";
import { del as idbDel } from "idb-keyval";
import { generateDDL, parseDDL } from "@/lib/ddl";
import { SAMPLE_SCHEMAS } from "@/lib/samples";
import { useRuntime, useWorkspace } from "@/lib/store";
import { DIALECTS, type Dialect } from "@/lib/types";
import { buildGraph, lineageSets } from "./graph";
import { DictionaryModal, DiffModal } from "./StudioTools";
import { SnippetNode, TableNode } from "./TableNode";

const nodeTypes = { table: TableNode, snippet: SnippetNode };

function Canvas({ mode }: { mode: "er" | "lineage" }) {
  const tables = useWorkspace((s) => s.activeTables);
  const snippets = useWorkspace((s) => s.savedSnippets);
  const selected = useWorkspace((s) => s.selectedTable);
  const setSelected = useWorkspace((s) => s.setSelectedTable);
  const { fitView } = useReactFlow();
  const { nodes, edges } = useMemo(() => buildGraph(tables, snippets, selected, mode), [tables, snippets, selected, mode]);
  const sig = tables.map((t) => t.name + t.columns.length).join("|") + mode;
  useEffect(() => {
    const id = setTimeout(() => fitView({ padding: 0.15, duration: 400 }), 60);
    return () => clearTimeout(id);
  }, [sig, fitView]);
  const onNodeClick: NodeMouseHandler = (_e, n) => {
    if (n.type === "table") setSelected(n.id === selected ? null : n.id);
  };
  return (
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodeClick={onNodeClick} onPaneClick={() => setSelected(null)} fitView minZoom={0.15} maxZoom={1.6} nodesConnectable={false} proOptions={{ hideAttribution: true }}>
      <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--dot)" />
      <Controls showInteractive={false} position="bottom-left" />
      <MiniMap pannable zoomable className="!hidden lg:!block" nodeColor={(n) => (n.type === "snippet" ? "var(--snippet)" : (n.data as { role?: string }).role === "selected" ? "var(--color-cyan-400)" : "var(--color-ink-600)")} maskColor="color-mix(in srgb, var(--color-ink-950) 70%, transparent)" />
    </ReactFlow>
  );
}

function TableDetails() {
  const router = useRouter();
  const tables = useWorkspace((s) => s.activeTables);
  const name = useWorkspace((s) => s.selectedTable);
  const ws = useWorkspace.getState;
  const t = tables.find((x) => x.name === name);
  if (!t) return null;
  const { up, down } = lineageSets(tables, t.name);
  const pk = t.columns.filter((c) => c.pk).map((c) => c.name);
  return (
    <div className="animate-rise absolute top-3 right-3 z-10 flex max-h-[calc(100%-1.5rem)] w-[min(360px,calc(100%-1.5rem))] flex-col overflow-hidden rounded-xl border border-cyan-400/30 bg-ink-900/95 shadow-2xl backdrop-blur">
      <div className="flex items-center gap-2 border-b border-ink-700 px-3 py-2.5">
        <span className="font-mono text-sm font-semibold text-cyan-200">{t.name}</span>
        <Badge tone={t.source === "file" ? "emerald" : t.source === "sample" ? "violet" : "zinc"}>{t.source}</Badge>
        <button onClick={() => ws().setSelectedTable(null)} className="ml-auto rounded p-1 text-zinc-500 hover:text-zinc-200" aria-label="Close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-3 overflow-auto p-3 text-xs">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-lg bg-ink-850 py-1.5">
            <div className="font-mono text-sm text-zinc-100">{t.columns.length}</div>
            <div className="text-[10px] text-zinc-500">columns</div>
          </div>
          <div className="rounded-lg bg-ink-850 py-1.5">
            <div className="font-mono text-sm text-zinc-100">{t.rowCount?.toLocaleString() ?? "…"}</div>
            <div className="text-[10px] text-zinc-500">rows</div>
          </div>
          <div className="rounded-lg bg-ink-850 py-1.5">
            <div className="truncate px-1 font-mono text-sm text-amber-200">{pk.join(", ") || "none"}</div>
            <div className="text-[10px] text-zinc-500">primary key</div>
          </div>
        </div>
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <ArrowUpLeft className="size-3.5 text-cyan-400" />
            <span className="text-zinc-400">Upstream</span>
            {up.size ? [...up].map((u) => <button key={u} onClick={() => ws().setSelectedTable(u)} className="rounded bg-cyan-400/10 px-1.5 py-0.5 font-mono text-[10.5px] text-cyan-300 hover:bg-cyan-400/20">{u}</button>) : <span className="text-zinc-600">none (source table)</span>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <ArrowDownRight className="size-3.5 text-emerald-400" />
            <span className="text-zinc-400">Downstream</span>
            {down.size ? [...down].map((u) => <button key={u} onClick={() => ws().setSelectedTable(u)} className="rounded bg-emerald-400/10 px-1.5 py-0.5 font-mono text-[10.5px] text-emerald-300 hover:bg-emerald-400/20">{u}</button>) : <span className="text-zinc-600">none</span>}
          </div>
        </div>
        {t.sampleRows.length > 0 && (
          <div className="overflow-hidden rounded-lg border border-ink-700">
            <ResultTable columns={t.columns.map((c) => c.name).slice(0, 8)} rows={t.sampleRows.slice(0, 4)} dense className="max-h-36" />
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Button variant="primary" size="sm" onClick={() => (ws().sendToSqlLab({ prompt: `Show the latest rows from ${t.name}`, target: "sql", sql: `SELECT *\nFROM ${t.name}\nLIMIT 100` }), router.push("/sql/"))}>
            <Sparkles className="size-3.5" /> Send to SQL Lab
          </Button>
          <Button variant="emerald" size="sm" onClick={() => (ws().sendToSqlLab({ prompt: `Build an incremental ETL pipeline that loads ${t.name}${down.size ? "" : up.size ? ` joined to ${[...up][0]}` : ""}`, target: "pyspark" }), router.push("/sql/"))}>
            <Workflow className="size-3.5" /> Generate Pipeline
          </Button>
          <Button size="sm" onClick={() => (useRuntime.getState().set({ intent: `profiler:table:${t.name}` }), router.push("/profiler/"))}>
            <ScanSearch className="size-3.5" /> Profile table
          </Button>
          {t.source === "file" ? (
            <Button size="sm" variant="danger" onClick={() => (t.fileKey && idbDel(t.fileKey), ws().removeTable(t.name))}>
              <Trash2 className="size-3.5" /> Remove
            </Button>
          ) : (
            <Button size="sm" onClick={() => (ws().sendToSqlLab({ prompt: `Create a dbt model for ${t.name} with tests`, target: "dbt" }), router.push("/sql/"))}>
              <FileCode2 className="size-3.5" /> dbt model
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function ExportModal({ onClose }: { onClose: () => void }) {
  const tables = useWorkspace((s) => s.activeTables);
  const active = useWorkspace((s) => s.activeDialect);
  const [d, setD] = useState<Dialect>(active);
  const [copied, setCopied] = useState(false);
  const ddl = useMemo(() => generateDDL(tables, d, { warehouseHints: true }), [tables, d]);
  return (
    <div className="fixed inset-0 z-[55] flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4" onClick={onClose}>
      <div className="animate-rise flex h-[85dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl border border-ink-600 bg-ink-900 sm:h-[80vh] sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 px-4 py-3">
          <FileCode2 className="size-4 text-cyan-400" />
          <h2 className="text-sm font-semibold">Export DDL</h2>
          <div className="order-last w-full overflow-x-auto sm:order-none sm:ml-3 sm:w-auto">
            <Tabs size="sm" value={d} onChange={setD} items={DIALECTS.map((x) => ({ id: x.id, label: x.label }))} />
          </div>
          <div className="ml-auto flex gap-1.5">
            <Button size="sm" onClick={() => (navigator.clipboard.writeText(ddl), setCopied(true), setTimeout(() => setCopied(false), 1500))}>
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy"}
            </Button>
            <button onClick={onClose} className="rounded p-1 text-zinc-500 hover:text-zinc-200" aria-label="Close">
              <X className="size-4" />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <CodeEditor value={ddl} readOnly dialect={d} />
        </div>
      </div>
    </div>
  );
}

function SchemaEditor() {
  const ddlText = useWorkspace((s) => s.ddlText);
  const activeSample = useWorkspace((s) => s.activeSampleId);
  const tables = useWorkspace((s) => s.activeTables);
  const [draft, setDraft] = useState(ddlText);
  const [exportOpen, setExportOpen] = useState(false);
  const [tool, setTool] = useState<"dict" | "diff" | null>(null);
  useEffect(() => setDraft(ddlText), [ddlText]);
  const parsed = useMemo(() => parseDDL(draft), [draft]);
  const dirty = draft !== ddlText;
  const apply = () => {
    const r = useWorkspace.getState().applyDDL(draft, null);
    const toast = useRuntime.getState().toast;
    if (!r.count) toast(r.errors[0] ?? "No tables found", "err");
    else toast(`Applied ${r.count} table${r.count > 1 ? "s" : ""}${r.errors.length ? `, ${r.errors.length} warning(s)` : ""}`);
  };
  const fks = parsed.tables.reduce((n, t) => n + t.columns.filter((c) => c.fk).length, 0);
  return (
    <Panel
      title="Schema"
      icon={<Layers className="size-4" />}
      className="h-full"
      bodyClass="flex flex-col"
      actions={
        <>
          <Button size="sm" variant="ghost" onClick={() => setTool("diff")} aria-label="Compare schema versions" title="Compare two versions of the schema and get the migration script">
            <GitCompareArrows className="size-3.5" /> <span className="hidden sm:inline">Compare</span>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setTool("dict")} aria-label="Data dictionary" title="Data dictionary: tables, columns, descriptions and stats">
            <BookOpenText className="size-3.5" /> <span className="hidden sm:inline">Dictionary</span>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setExportOpen(true)} aria-label="Export DDL" title="Export DDL for any dialect">
            <FileCode2 className="size-3.5" /> <span className="hidden sm:inline">Export</span>
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-1.5 border-b border-ink-700 p-2 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
        {SAMPLE_SCHEMAS.map((s) => (
          <button key={s.id} onClick={() => useWorkspace.getState().loadSample(s.id)} title={s.description} className={cx("rounded-lg border px-2 py-1.5 text-left transition-colors", activeSample === s.id && !dirty ? "border-cyan-400/50 bg-cyan-400/10" : "border-ink-600 bg-ink-850 hover:border-zinc-600")}>
            <div className={cx("truncate text-[11.5px] font-semibold", activeSample === s.id && !dirty ? "text-cyan-200" : "text-zinc-200")}>{s.name.replace(" Star Schema", "")}</div>
            <div className="truncate text-[10px] text-zinc-500">{s.short}</div>
          </button>
        ))}
      </div>
      <div className="relative min-h-0 flex-1 overflow-auto">
        <CodeEditor value={draft} onChange={setDraft} onRun={apply} />
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-ink-700 px-3 py-2 text-[11px]">
        <span className="text-zinc-500">
          {parsed.tables.length} tables · {fks} relationships
        </span>
        {parsed.errors.length > 0 && <Badge tone="amber">{parsed.errors.length} warning{parsed.errors.length > 1 ? "s" : ""}</Badge>}
        <span className="text-zinc-600">{tables.filter((t) => t.source === "file").length ? `+ ${tables.filter((t) => t.source === "file").length} file table(s)` : ""}</span>
        <Button size="sm" variant="primary" className="ml-auto" onClick={apply} disabled={!dirty && parsed.tables.length === tables.filter((t) => t.source !== "file").length}>
          <Play className="size-3.5" /> Apply DDL
        </Button>
      </div>
      {parsed.errors.length > 0 && <div className="max-h-16 overflow-auto border-t border-ink-700 px-3 py-1.5 text-[11px] text-amber-300/80">{parsed.errors.slice(0, 3).join(" · ")}</div>}
      {exportOpen && <ExportModal onClose={() => setExportOpen(false)} />}
      {tool === "dict" && <DictionaryModal onClose={() => setTool(null)} />}
      {tool === "diff" && <DiffModal onClose={() => setTool(null)} initialAfter={dirty ? draft : undefined} />}
    </Panel>
  );
}

export default function StudioModule() {
  const [mode, setMode] = useState<"er" | "lineage">("er");
  const [mobileTab, setMobileTab] = useState<"diagram" | "ddl">("diagram");
  const snippets = useWorkspace((s) => s.savedSnippets.length);
  return (
    <div className="flex h-full flex-col gap-3 p-3 md:p-4">
      <div className="lg:hidden">
        <Tabs value={mobileTab} onChange={setMobileTab} items={[{ id: "diagram", label: "Diagram", icon: <Network className="size-3.5" /> }, { id: "ddl", label: "DDL editor", icon: <FileCode2 className="size-3.5" /> }]} />
      </div>
      <div className="flex min-h-0 flex-1 gap-3">
        <div className={cx("min-h-[520px] w-full shrink-0 lg:block lg:w-[400px] xl:w-[440px]", mobileTab === "ddl" ? "block" : "hidden")}>
          <SchemaEditor />
        </div>
        <div className={cx("min-h-[520px] min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-ink-700 bg-ink-900/40 lg:flex", mobileTab === "diagram" ? "flex" : "hidden")}>
          <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 bg-ink-900/70 px-3 py-2">
            <Tabs size="sm" value={mode} onChange={setMode} items={[{ id: "er", label: "ER diagram", icon: <Network className="size-3" /> }, { id: "lineage", label: `Lineage${snippets ? ` · ${snippets}` : ""}`, icon: <GitBranch className="size-3" /> }]} />
            <span className="hidden text-[11px] text-zinc-500 md:inline">Tap a table to trace its lineage</span>
            <div className="ml-auto hidden items-center gap-3 text-[10px] text-zinc-400 sm:flex">
              <span className="flex items-center gap-1"><span className="h-0.5 w-4 bg-cyan-400" /> upstream</span>
              <span className="flex items-center gap-1"><span className="h-0.5 w-4 bg-emerald-400" /> downstream</span>
              <span className="flex items-center gap-1"><span className="h-0.5 w-4 border-t border-dashed border-cyan-600" /> inferred FK</span>
            </div>
          </div>
          <div className="relative min-h-0 flex-1">
            <ReactFlowProvider>
              <Canvas mode={mode} />
            </ReactFlowProvider>
            <TableDetails />
            {mode === "lineage" && snippets === 0 && (
              <div className="pointer-events-none absolute inset-x-0 bottom-4 mx-auto w-fit max-w-[90%] rounded-lg border border-violet-400/30 bg-ink-900/95 px-3 py-2 text-center text-[11px] text-violet-200">Save generated SQL, dbt or PySpark in the SQL Lab and it appears here as a downstream node.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
