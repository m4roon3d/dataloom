"use client";
import { Background, BackgroundVariant, Controls, ReactFlow, ReactFlowProvider, useReactFlow, type NodeMouseHandler } from "@xyflow/react";
import { del as idbDel } from "idb-keyval";
import { BookOpenText, ChevronDown, Copy, FileCode2, GitCompareArrows, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Trash2, Upload, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import CodeEditor from "@/components/CodeEditor";
import { chooseFile, pickFiles } from "@/components/Intake";
import ResultTable from "@/components/ResultTable";
import { Button, cx, Dialog, Empty, IconButton, Menu, Tabs, type MenuItem } from "@/components/ui";
import { generateDDL, parseDDL } from "@/lib/ddl";
import { ACCEPT, readUpload } from "@/lib/files";
import { fill } from "@/lib/intake";
import { SAMPLE_SCHEMAS } from "@/lib/samples";
import { openSample, useRuntime, useWorkspace } from "@/lib/store";
import { DIALECTS, type Dialect } from "@/lib/types";
import { buildGraph, lineageSets } from "./graph";
import { DictionaryModal, DiffModal } from "./StudioTools";
import { TableNode } from "./TableNode";

const nodeTypes = { table: TableNode };

function Canvas() {
  const tables = useWorkspace((s) => s.activeTables);
  const selected = useWorkspace((s) => s.selectedTable);
  const setSelected = useWorkspace((s) => s.setSelectedTable);
  const { fitView, setCenter, getZoom } = useReactFlow();
  const { nodes, edges } = useMemo(() => buildGraph(tables, selected), [tables, selected]);
  // bring a picked table into view beside its details
  useEffect(() => {
    const n = selected && nodes.find((x) => x.id === selected);
    const t = tables.find((x) => x.name === selected);
    if (!n || !t) return;
    const id = setTimeout(() => setCenter(n.position.x + 125, n.position.y + 24 + t.columns.length * 11, { zoom: Math.max(0.75, getZoom()), duration: 300 }), 90);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  const sig = tables.map((t) => t.name + t.columns.length).join("|");
  useEffect(() => {
    const id = setTimeout(() => fitView({ padding: "7%", duration: 300, maxZoom: 1 }), 60);
    return () => clearTimeout(id);
  }, [sig, fitView]);
  const onNodeClick: NodeMouseHandler = (_e, n) => setSelected(n.id === selected ? null : n.id);
  return (
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodeClick={onNodeClick} onPaneClick={() => setSelected(null)} fitView fitViewOptions={{ padding: "7%", maxZoom: 1 }} minZoom={0.12} maxZoom={1.6} nodesConnectable={false} proOptions={{ hideAttribution: true }}>
      <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--dot)" />
      <Controls showInteractive={false} position="bottom-left" />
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
  const go = (href: string, before: () => void) => () => (before(), router.push(href));
  const refs = (label: string, set: Set<string>, none: string) => (
    <div className="flex gap-4 border-b border-ink-700 py-2.5 text-sm">
      <span className="w-24 shrink-0 text-silk-500">{label}</span>
      <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
        {set.size
          ? [...set].map((u) => (
              <button key={u} type="button" onClick={() => ws().setSelectedTable(u)} className="rounded-sm font-mono text-xs leading-5 text-silk-200 hover:text-thread-200">
                {u}
              </button>
            ))
          : <span className="text-silk-500">{none}</span>}
      </span>
    </div>
  );
  const remove = async () => {
    const snapshot = t;
    ws().removeTable(t.name);
    useRuntime.getState().toast(`Removed ${t.name}`, "info", { label: "Undo", run: () => ws().registerTable(snapshot) });
    // the file itself goes once undo is no longer on offer
    setTimeout(() => !ws().activeTables.some((x) => x.fileKey === snapshot.fileKey) && snapshot.fileKey && idbDel(snapshot.fileKey), 14000);
  };
  const load = async () => {
    const f = await chooseFile(ACCEPT);
    if (!f) return;
    try {
      const u = await readUpload(f);
      if (u) await fill(t.name, u);
    } catch (e) {
      useRuntime.getState().toast(e instanceof Error ? e.message : String(e), "err");
    }
  };
  const more: MenuItem[] = [
    { id: "fill", label: t.source === "file" ? "Replace its rows from a file" : "Load its rows from a file", icon: <Upload className="size-4" />, run: () => void load() },
    { id: "dbt", label: "Write a dbt model", run: go("/sql/", () => ws().sendToSqlLab({ prompt: `Create a dbt model for ${t.name} with tests`, target: "dbt" })) },
    { id: "spark", label: "Write a PySpark job", run: go("/sql/", () => ws().sendToSqlLab({ prompt: `Build an incremental ETL pipeline that loads ${t.name}${down.size ? "" : up.size ? ` joined to ${[...up][0]}` : ""}`, target: "pyspark" })) },
    ...(t.source === "file" ? [{ id: "rm", label: "Remove from the workspace", danger: true, icon: <Trash2 className="size-4" />, run: remove }] : []),
  ];
  return (
    <aside className="animate-sheet absolute inset-x-0 bottom-0 z-10 flex max-h-[72%] flex-col border-t border-ink-600 bg-ink-900 md:static md:max-h-none md:w-[380px] md:shrink-0 md:border-t-0 md:border-l">
      <div className="flex items-center gap-2 py-3 pr-3 pl-5">
        <h2 className="min-w-0 truncate font-mono text-[15px] text-silk-100">{t.name}</h2>
        <IconButton label="Close" className="ml-auto" onClick={() => ws().setSelectedTable(null)}>
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-5 pb-5">
        {t.description && <p className="pb-3 text-sm leading-relaxed text-silk-400">{t.description}</p>}
        <div className="border-t border-ink-700">
          <div className="flex gap-4 border-b border-ink-700 py-2.5 text-sm">
            <span className="w-24 shrink-0 text-silk-500">Size</span>
            <span className="text-silk-200">
              {t.rowCount?.toLocaleString() ?? "…"} rows, {t.columns.length} columns
            </span>
          </div>
          <div className="flex gap-4 border-b border-ink-700 py-2.5 text-sm">
            <span className="w-24 shrink-0 text-silk-500">Key</span>
            <span className={cx("min-w-0 truncate", pk.length ? "font-mono text-xs leading-5 text-thread-200" : "text-silk-500")}>{pk.join(", ") || "none declared"}</span>
          </div>
          {refs("Refers to", up, "nothing")}
          {refs("Used by", down, "nothing yet")}
        </div>
        <p className="pt-4 pb-2 text-xs text-silk-500">{t.source === "file" ? "First rows" : "Sample rows, invented to fit the types"}</p>
        {t.sampleRows.length > 0 && <ResultTable columns={t.columns.map((c) => c.name)} rows={t.sampleRows.slice(0, 5)} dense className="rounded-md border border-ink-700" />}
      </div>
      <div className="flex gap-2 border-t border-ink-700 p-3 pl-5">
        <Button variant="primary" className="flex-1" onClick={go("/sql/", () => ws().sendToSqlLab({ prompt: `Show the latest rows from ${t.name}`, target: "sql", sql: `SELECT *\nFROM ${t.name}\nLIMIT 100` }))}>
          Query it
        </Button>
        <Button className="flex-1" onClick={go("/profiler/", () => useRuntime.getState().set({ intent: `profiler:table:${t.name}` }))}>
          Profile it
        </Button>
        <Menu label={`More for ${t.name}`} align="right" items={more} trigger={<MoreHorizontal className="size-4" />} className="[&>[role=menu]]:top-auto [&>[role=menu]]:bottom-full [&>[role=menu]]:mb-1.5" buttonClass="grid size-9 place-items-center rounded-md border border-ink-600 text-silk-400 transition-colors hover:bg-ink-800 hover:text-silk-100 pointer-coarse:size-11" />
      </div>
    </aside>
  );
}

function ExportModal({ onClose }: { onClose: () => void }) {
  const tables = useWorkspace((s) => s.activeTables);
  const [d, setD] = useState<Dialect>(useWorkspace.getState().activeDialect);
  const ddl = useMemo(() => generateDDL(tables, d, { warehouseHints: true }), [tables, d]);
  return (
    <Dialog
      size="xl"
      title="CREATE TABLE script"
      subtitle="With partitioning and clustering that suit each warehouse."
      onClose={onClose}
      actions={
        <Button size="sm" onClick={() => (navigator.clipboard.writeText(ddl), useRuntime.getState().toast("Copied"))}>
          <Copy className="size-3.5" /> Copy
        </Button>
      }
      bodyClass="flex flex-col overflow-hidden"
    >
      <div className="shrink-0 border-b border-ink-700 px-3">
        <Tabs size="sm" label="Warehouse" value={d} onChange={setD} items={DIALECTS.map((x) => ({ id: x.id, label: x.label }))} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <CodeEditor value={ddl} readOnly dialect={d} />
      </div>
    </Dialog>
  );
}

function Script({ draft, setDraft }: { draft: string; setDraft: (s: string) => void }) {
  const ddlText = useWorkspace((s) => s.ddlText);
  const parsed = useMemo(() => parseDDL(draft), [draft]);
  const dirty = draft !== ddlText;
  const fks = parsed.tables.reduce((n, t) => n + t.columns.filter((c) => c.fk).length, 0);
  const apply = () => {
    const r = useWorkspace.getState().applyDDL(draft, null);
    const toast = useRuntime.getState().toast;
    if (!r.count) toast(r.errors[0] ?? "No tables found", "err");
    else toast(`Applied ${r.count} table${r.count > 1 ? "s" : ""}${r.errors.length ? `, with ${r.errors.length} warning${r.errors.length > 1 ? "s" : ""}` : ""}`);
  };
  const warnings = draft.trim() ? parsed.errors : [];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="relative min-h-0 flex-1 overflow-auto">
        <CodeEditor value={draft} onChange={setDraft} onRun={apply} />
      </div>
      {warnings.length > 0 && (
        <ul className="max-h-24 shrink-0 overflow-auto border-t border-ink-700 px-4 py-2 text-xs text-warn-300">
          {warnings.slice(0, 5).map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      <div className="flex shrink-0 items-center gap-3 border-t border-ink-700 px-4 py-2">
        <span className="min-w-0 truncate text-xs text-silk-500">
          {parsed.tables.length} tables, {fks} relationships
        </span>
        {dirty && (
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setDraft(ddlText)}>
            Undo edits
          </Button>
        )}
        <Button size="sm" variant={dirty ? "primary" : "secondary"} className={cx(!dirty && "ml-auto")} onClick={apply} disabled={!dirty}>
          Apply
        </Button>
      </div>
    </div>
  );
}

export default function StudioModule() {
  const ddlText = useWorkspace((s) => s.ddlText);
  const tables = useWorkspace((s) => s.activeTables);
  const sample = useWorkspace((s) => s.activeSampleId);
  const [draft, setDraft] = useState(ddlText);
  const [mobile, setMobile] = useState<"diagram" | "ddl">("diagram");
  const [script, setScript] = useState(true);
  const [tool, setTool] = useState<"dict" | "diff" | "export" | null>(null);
  useEffect(() => setDraft(ddlText), [ddlText]);
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-ink-700 px-2 md:h-12 md:px-4">
        <Tabs className="lg:hidden" label="Schema view" value={mobile} onChange={setMobile} items={[{ id: "diagram", label: "Diagram" }, { id: "ddl", label: "Script" }]} />
        <IconButton label={script ? "Hide the script" : "Show the script"} className="max-lg:hidden" onClick={() => setScript(!script)}>
          {script ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
        </IconButton>
        <div className="ml-auto flex items-center">
          <Menu
            label="Open a sample schema"
            align="right"
            width="w-80"
            items={SAMPLE_SCHEMAS.map((s) => ({ id: s.id, label: s.name, hint: s.description, selected: sample === s.id, run: () => useRuntime.getState().toast(openSample(s.id), "info") }))}
            trigger={<>Samples <ChevronDown className="size-3.5" /></>}
            buttonClass="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-silk-400 transition-colors hover:bg-ink-800 hover:text-silk-100 pointer-coarse:h-10"
          />
          <Button size="sm" variant="ghost" onClick={() => setTool("diff")} title="Compare two versions of the schema and get the migration script">
            <GitCompareArrows className="size-4" /> <span className="max-sm:sr-only">Compare</span>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setTool("dict")} title="Every table and column with live stats">
            <BookOpenText className="size-4" /> <span className="max-sm:sr-only">Dictionary</span>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setTool("export")} title="CREATE TABLE script for any warehouse">
            <FileCode2 className="size-4" /> <span className="max-sm:sr-only">Export</span>
          </Button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className={cx("min-h-0 w-full shrink-0 lg:w-[400px] lg:border-r lg:border-ink-700 xl:w-[440px]", mobile === "ddl" ? "block" : "hidden", script ? "lg:block" : "lg:hidden")}>
          <Script draft={draft} setDraft={setDraft} />
        </div>
        <div className={cx("relative min-h-0 min-w-0 flex-1 lg:flex", mobile === "diagram" ? "flex" : "hidden")}>
          {tables.length ? (
            <div className="min-h-0 min-w-0 flex-1">
              <ReactFlowProvider>
                <Canvas />
              </ReactFlowProvider>
            </div>
          ) : (
            <div className="flex-1"><Empty title="No tables yet" body="Paste CREATE TABLE statements into the script and apply them, or add a file. Keys and relationships are drawn for you." action={<><Button variant="primary" onClick={pickFiles}>Add a file</Button><Button className="lg:hidden" onClick={() => setMobile("ddl")}>Write a script</Button></>} /></div>
          )}
          <TableDetails />
        </div>
      </div>
      {tool === "export" && <ExportModal onClose={() => setTool(null)} />}
      {tool === "dict" && <DictionaryModal onClose={() => setTool(null)} />}
      {tool === "diff" && <DiffModal onClose={() => setTool(null)} initialAfter={draft !== ddlText ? draft : undefined} />}
    </div>
  );
}
