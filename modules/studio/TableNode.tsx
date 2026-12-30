"use client";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { FileSpreadsheet, KeyRound, Link2, Sparkles, Table2 } from "lucide-react";
import { memo } from "react";
import { cx } from "@/components/ui";
import type { Table } from "@/lib/types";

export type TableNodeData = { table: Table; role: "selected" | "upstream" | "downstream" | "dim" | "normal" };
export type SnippetNodeData = { title: string; kind: string; role: "normal" | "dim" | "downstream" };

const shortType = (t: string) => t.replace(/\s*\(.*\)/, "").replace("TIMESTAMP", "TS").replace("VARCHAR", "VARCHAR").toLowerCase();

export const TableNode = memo(function TableNode({ data }: NodeProps<Node<TableNodeData>>) {
  const { table, role } = data;
  const ring = { selected: "border-cyan-400 shadow-[0_0_0_3px_rgba(34,211,238,.18),0_10px_40px_-10px_rgba(34,211,238,.45)]", upstream: "border-cyan-400/50", downstream: "border-emerald-400/60", dim: "border-ink-700 opacity-35", normal: "border-ink-600" }[role];
  const isFact = table.columns.some((c) => c.fk) && !/^dim_/.test(table.name);
  return (
    <div className={cx("w-[250px] overflow-hidden rounded-xl border bg-ink-900/95 text-left backdrop-blur transition-all", ring)}>
      <div className={cx("relative flex items-center gap-2 border-b border-ink-700 px-3 py-2", isFact ? "bg-gradient-to-r from-cyan-500/15 to-transparent" : "bg-ink-850")}>
        {table.source === "file" ? <FileSpreadsheet className="size-3.5 text-emerald-400" /> : <Table2 className={cx("size-3.5", isFact ? "text-cyan-300" : "text-zinc-400")} />}
        <span className="truncate font-mono text-[12.5px] font-semibold text-zinc-100">{table.name}</span>
        <span className="ml-auto font-mono text-[10px] text-zinc-500">{table.rowCount !== undefined ? `${table.rowCount.toLocaleString()} rows` : ""}</span>
        <Handle type="source" position={Position.Right} id="out" style={{ top: 18 }} />
      </div>
      <div className="py-1">
        {table.columns.map((c) => (
          <div key={c.name} className="relative flex h-[22px] items-center gap-1.5 px-3 text-[11px]">
            <Handle type="source" position={Position.Left} id={`l-${c.name}`} style={{ top: 11 }} />
            <Handle type="target" position={Position.Right} id={`r-${c.name}`} style={{ top: 11 }} />
            {c.pk ? <KeyRound className="size-3 shrink-0 text-amber-400" /> : c.fk ? <Link2 className={cx("size-3 shrink-0", c.fk.inferred ? "text-cyan-600" : "text-cyan-400")} /> : <span className="size-3 shrink-0" />}
            <span className={cx("truncate font-mono", c.pk ? "font-semibold text-amber-100" : c.fk ? "text-cyan-100" : "text-zinc-300")}>{c.name}</span>
            <span className="ml-auto shrink-0 font-mono text-[10px] text-zinc-500">{shortType(c.type)}</span>
            {c.pk && <span className="rounded bg-amber-400/15 px-1 text-[9px] font-bold text-amber-300">PK</span>}
            {c.fk && <span className={cx("rounded px-1 text-[9px] font-bold", c.fk.inferred ? "bg-cyan-400/5 text-cyan-500" : "bg-cyan-400/15 text-cyan-300")} title={`${c.fk.inferred ? "Inferred " : ""}FK → ${c.fk.table}.${c.fk.column}`}>FK</span>}
          </div>
        ))}
      </div>
    </div>
  );
});

export const SnippetNode = memo(function SnippetNode({ data }: NodeProps<Node<SnippetNodeData>>) {
  return (
    <div className={cx("w-[210px] rounded-xl border border-dashed bg-ink-900/95 px-3 py-2.5 transition-opacity", data.role === "dim" ? "border-ink-600 opacity-35" : data.role === "downstream" ? "border-emerald-400/70" : "border-violet-400/50")}>
      <Handle type="target" position={Position.Left} id="in" />
      <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-violet-300 uppercase">
        <Sparkles className="size-3" /> {data.kind}
      </div>
      <div className="mt-1 truncate font-mono text-[12px] text-zinc-100" title={data.title}>
        {data.title}
      </div>
    </div>
  );
});
