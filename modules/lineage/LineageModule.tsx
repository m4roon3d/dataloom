"use client";
import { Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import { Download, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { memo, useEffect, useMemo, useState } from "react";
import { download } from "@/components/ResultTable";
import { Button, cx, Empty, IconButton, Page, Select, Tabs } from "@/components/ui";
import { loadLogisticsDemo } from "@/lib/intake";
import { buildLineage, colKey, lineageCSV, trace, type ColRef, type LineageEdge, type Trace } from "@/lib/lineage";
import { useRuntime, useWorkspace } from "@/lib/store";

type ColState = "on" | "up" | "down" | "plain" | "dim";
type NodeData = { table: string; cols: { name: string; state: ColState }[]; hidden: number; pick: (c: ColRef) => void };

const ColsNode = memo(function ColsNode({ data }: NodeProps<Node<NodeData>>) {
  const live = data.cols.some((c) => c.state !== "dim");
  return (
    <div className={cx("w-[236px] overflow-hidden rounded-md border bg-ink-900 transition-opacity", live ? "border-ink-600" : "border-ink-700 opacity-45")}>
      <div className="flex h-9 items-center border-b border-ink-700 px-3 font-mono text-[13px] text-silk-100">
        <span className="truncate">{data.table}</span>
      </div>
      <div className="py-1">
        {data.cols.map((c) => (
          <button key={c.name} type="button" onClick={(e) => (e.stopPropagation(), data.pick({ table: data.table, column: c.name }))} className={cx("nodrag relative flex h-7 w-full items-center px-3 text-left font-mono text-xs transition-colors hover:bg-ink-800", c.state === "on" ? "bg-thread-400/15 text-thread-200" : c.state === "up" || c.state === "down" ? "text-silk-100" : c.state === "dim" ? "text-silk-600" : "text-silk-300")}>
            <Handle type="target" position={Position.Left} id={`t-${c.name}`} style={{ top: 14 }} />
            <span className="truncate">{c.name}</span>
            <Handle type="source" position={Position.Right} id={`s-${c.name}`} style={{ top: 14 }} />
          </button>
        ))}
        {data.hidden > 0 && <div className="h-6 px-3 text-2xs leading-6 text-silk-500">{data.hidden} more, not mapped</div>}
      </div>
    </div>
  );
});
const nodeTypes = { cols: ColsNode };

function Graph({ nodes, edges, sig }: { nodes: Node[]; edges: Edge[]; sig: string }) {
  const { fitView } = useReactFlow();
  useEffect(() => {
    const id = setTimeout(() => fitView({ padding: "6%", duration: 250, maxZoom: 1 }), 60);
    return () => clearTimeout(id);
  }, [sig, fitView]);
  return (
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: "6%", maxZoom: 1 }} minZoom={0.1} maxZoom={1.5} nodesConnectable={false} proOptions={{ hideAttribution: true }}>
      <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--dot)" />
      <Controls showInteractive={false} position="bottom-left" />
    </ReactFlow>
  );
}

export default function LineageModule() {
  const router = useRouter();
  const tables = useWorkspace((s) => s.activeTables);
  const mappings = useWorkspace((s) => s.savedMappings);
  const snippets = useWorkspace((s) => s.savedSnippets);
  const dialect = useWorkspace((s) => s.activeDialect);
  const ready = useRuntime((s) => s.dbStatus === "ready");
  const [at, setAt] = useState<ColRef | null>(null);
  const [mobile, setMobile] = useState<"map" | "trace">("map");
  const [busy, setBusy] = useState(false);
  const lin = useMemo(() => buildLineage(mappings, tables, dialect), [mappings, tables, dialect]);
  const t = useMemo(() => (at ? trace(lin, at, snippets) : null), [lin, at, snippets]);
  const names = useMemo(() => [...lin.levels.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(([n]) => n), [lin]);

  const { nodes, edges } = useMemo(() => {
    const used = new Map<string, Set<string>>();
    for (const e of lin.edges) for (const c of [e.from, e.to]) used.set(c.table, (used.get(c.table) ?? new Set()).add(c.column));
    const y = new Map<number, number>();
    const nodes: Node[] = [];
    for (const n of names) {
      const tb = tables.find((x) => x.name === n);
      const cols = (tb?.columns ?? []).filter((c) => used.get(n)?.has(c.name));
      const l = lin.levels.get(n) ?? 0;
      const hidden = (tb?.columns.length ?? 0) - cols.length;
      const h = 46 + cols.length * 28 + (hidden ? 24 : 0);
      const top = y.get(l) ?? 0;
      y.set(l, top + h + 28);
      nodes.push({
        id: n, type: "cols", position: { x: l * 400, y: top },
        data: { table: n, hidden, pick: (c: ColRef) => (setAt((p) => (p && colKey(p) === colKey(c) ? null : c)), setMobile("trace")), cols: cols.map((c) => ({ name: c.name, state: !t ? "plain" : colKey(t.start) === colKey({ table: n, column: c.name }) ? "on" : t.upCols.has(colKey({ table: n, column: c.name })) ? "up" : t.downCols.has(colKey({ table: n, column: c.name })) ? "down" : "dim" })) } satisfies NodeData,
      });
    }
    const tall = Math.max(0, ...y.values());
    for (const n of nodes) n.position.y += (tall - (y.get(lin.levels.get(n.id) ?? 0) ?? 0)) / 2;
    const edges: Edge[] = lin.edges
      .filter((e) => e.from.table !== e.to.table && (e.kind === "value" || t?.edgeIds.has(e.id)))
      .map((e) => {
        const on = t?.edgeIds.has(e.id);
        const color = on ? "var(--color-thread-400)" : t ? "var(--edge-dim)" : "var(--edge)";
        return { id: e.id, source: e.from.table, sourceHandle: `s-${e.from.column}`, target: e.to.table, targetHandle: `t-${e.to.column}`, type: "default", zIndex: on ? 1 : 0, style: { stroke: color, strokeWidth: on ? 1.8 : 1.2, strokeDasharray: e.kind === "join" ? "4 4" : undefined }, markerEnd: on ? { type: MarkerType.ArrowClosed, color, width: 14, height: 14 } : undefined };
      });
    return { nodes, edges };
  }, [lin, names, tables, t]);

  if (!lin.edges.length)
    return (
      <Page>
        <Empty
          title="Lineage comes from your mappings"
          body="Map a source to a target and every column shows where its value comes from, which rule shaped it and what depends on it."
          action={
            <>
              <Button variant="primary" onClick={() => router.push("/mapping/")}>
                Go to mappings
              </Button>
              <Button loading={busy} disabled={!ready} onClick={() => (setBusy(true), loadLogisticsDemo().finally(() => setBusy(false)))}>
                Open the logistics demo
              </Button>
            </>
          }
        />
      </Page>
    );

  const cols = at ? (nodes.find((n) => n.id === at.table)?.data as NodeData | undefined)?.cols ?? [] : [];
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-ink-700 px-4 py-2 md:px-6">
        <Select label="Table" mono value={at?.table ?? ""} onChange={(v) => setAt(v ? { table: v, column: (nodes.find((n) => n.id === v)?.data as NodeData).cols[0].name } : null)} options={[{ id: "", label: "Pick a table" }, ...names.map((n) => ({ id: n, label: n }))]} className="min-w-0 flex-1 basis-28 sm:max-w-60" />
        <Select label="Column" mono value={at?.column ?? ""} onChange={(v) => at && setAt({ ...at, column: v })} options={at ? cols.map((c) => ({ id: c.name, label: c.name })) : [{ id: "", label: "and a column" }]} className="min-w-0 flex-1 basis-28 sm:max-w-60" />
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => download("column-lineage.csv", lineageCSV(lin), "text/csv")} title="Every link between columns, as CSV">
          <Download className="size-4" /> <span className="max-sm:sr-only">Save as CSV</span>
        </Button>
      </div>
      <div className="shrink-0 border-b border-ink-700 px-2 lg:hidden">
        <Tabs label="Lineage view" value={mobile} onChange={setMobile} items={[{ id: "map", label: "Map" }, { id: "trace", label: at ? at.column : "Details" }]} />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className={cx("min-h-0 min-w-0 flex-1 lg:block", mobile !== "map" && "max-lg:hidden")}>
          <ReactFlowProvider>
            <Graph nodes={nodes} edges={edges} sig={names.join()} />
          </ReactFlowProvider>
        </div>
        <aside className={cx("min-h-0 w-full shrink-0 overflow-auto border-ink-700 lg:block lg:w-[400px] lg:border-l", mobile !== "trace" && "max-lg:hidden")}>{t ? <Details t={t} go={setAt} close={() => setAt(null)} /> : <p className="max-w-[44ch] px-5 py-6 text-sm leading-relaxed text-silk-400 md:px-6">Pick any column to see everything behind it and everything that depends on it. Solid lines carry the value. Dashed lines are the keys that look it up.</p>}</aside>
      </div>
    </div>
  );
}

function Details({ t, go, close }: { t: Trace; go: (c: ColRef) => void; close: () => void }) {
  const router = useRouter();
  const tabs = new Set([...t.downCols].map((k) => k.split("\u0000")[0]));
  const n = t.downCols.size;
  const s = (x: number, w: string) => `${x} ${w}${x === 1 ? "" : "s"}`;
  const item = (e: LineageEdge, far: ColRef, depth: number) => (
    <li key={e.id} className="border-b border-ink-700 py-3" style={{ paddingLeft: (depth - 1) * 16 }}>
      <button type="button" onClick={() => go(far)} className="block max-w-full truncate rounded-sm font-mono text-[13px] text-silk-100 hover:text-thread-200">
        <span className="text-silk-500">{far.table}.</span>
        {far.column}
      </button>
      <p className="mt-1 text-xs text-silk-400">
        {e.kind === "join" ? "Finds the row for " : e.rule === "Direct" ? "Copied into " : `${e.rule} into `}
        <span className="font-mono">{e.to.column}</span> by{" "}
        <button type="button" onClick={() => (useWorkspace.getState().setActiveMapping(e.mappingId), router.push("/mapping/"))} className="rounded-sm text-silk-200 underline decoration-ink-600 underline-offset-2 hover:decoration-thread-400">
          {e.mapping}
        </button>
      </p>
      {e.kind === "value" && e.rule !== "Direct" && <code className="mt-1.5 block overflow-x-auto font-mono text-2xs whitespace-pre-wrap text-silk-500">{e.sql}</code>}
      {e.note && e.kind === "value" && <p className="mt-1 text-xs text-silk-500">{e.note}</p>}
    </li>
  );
  const group = (title: string, none: string, rows: { edge: LineageEdge; depth: number }[], side: "from" | "to") => (
    <section className="mt-6">
      <h3 className="text-sm font-semibold text-silk-100">{title}</h3>
      {rows.length ? <ul className="mt-2 border-t border-ink-700">{[...rows].sort((a, b) => a.depth - b.depth || (a.edge.kind === "value" ? -1 : 1)).map((r) => item(r.edge, r.edge[side], r.depth))}</ul> : <p className="mt-1.5 text-sm text-silk-500">{none}</p>}
    </section>
  );
  return (
    <div className="px-5 py-5 md:px-6">
      <div className="flex items-start gap-3">
        <div className="min-w-0">
          <p className="truncate font-mono text-xs text-silk-500">{t.start.table}</p>
          <h2 className="truncate font-mono text-lg text-thread-200">{t.start.column}</h2>
        </div>
        <IconButton label="Clear the selection" className="ml-auto" onClick={close}>
          <X className="size-4" />
        </IconButton>
      </div>
      <p className="mt-2 text-sm leading-relaxed text-silk-300">{n ? `A change here reaches ${s(n, "column")} in ${s(tabs.size, "table")}.` : "Nothing in this workspace depends on this column."}</p>
      {group("Comes from", "Nothing. This is where the value starts.", t.up, "from")}
      {group("Feeds", "Nothing yet.", t.down, "to")}
      {t.filters.length > 0 && (
        <section className="mt-6">
          <h3 className="text-sm font-semibold text-silk-100">Decides which rows load</h3>
          <ul className="mt-2 border-t border-ink-700">
            {t.filters.map((f) => (
              <li key={f.mappingId} className="border-b border-ink-700 py-3 text-sm text-silk-300">
                {f.mapping} into <span className="font-mono text-xs">{f.target}</span>
                <code className="mt-1 block font-mono text-2xs text-silk-500">{f.sql}</code>
              </li>
            ))}
          </ul>
        </section>
      )}
      {t.snippets.length > 0 && (
        <section className="mt-6">
          <h3 className="text-sm font-semibold text-silk-100">Read by saved code</h3>
          <ul className="mt-2 border-t border-ink-700">
            {t.snippets.map(({ snippet, via }) => (
              <li key={snippet.id} className="flex items-baseline justify-between gap-3 border-b border-ink-700 py-2.5 text-sm text-silk-300">
                <span className="truncate">{snippet.title}</span>
                <span className="shrink-0 font-mono text-2xs text-silk-500">{via.column}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
