"use client";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { memo } from "react";
import { cx } from "@/components/ui";
import type { Table } from "@/lib/types";

export type TableNodeData = { table: Table; role: "selected" | "upstream" | "downstream" | "dim" | "normal" };

const shortType = (t: string) => t.replace(/\s*\(.*\)/, "").replace("TIMESTAMP", "timestamp").toLowerCase();

export const TableNode = memo(function TableNode({ data }: NodeProps<Node<TableNodeData>>) {
  const { table, role } = data;
  const edge = { selected: "border-thread-400", upstream: "border-thread-600", downstream: "border-good-500/70", dim: "border-ink-700 opacity-40", normal: "border-ink-600" }[role];
  return (
    <div className={cx("w-[250px] overflow-hidden rounded-md border bg-ink-900 text-left transition-[opacity,border-color]", edge)}>
      <div className="relative flex h-9 items-center gap-2 border-b border-ink-700 px-3">
        <span className={cx("truncate font-mono text-[13px]", role === "selected" ? "text-thread-200" : "text-silk-100")}>{table.name}</span>
        <span className="ml-auto shrink-0 text-2xs text-silk-500 tabular-nums">{table.rowCount?.toLocaleString() ?? ""}</span>
      </div>
      <div className="py-1">
        {table.columns.map((c) => (
          <div key={c.name} className="relative flex h-[22px] items-center gap-2 px-3 text-xs">
            <Handle type="source" position={Position.Left} id={`l-${c.name}`} style={{ top: 11 }} />
            <Handle type="target" position={Position.Right} id={`r-${c.name}`} style={{ top: 11 }} />
            <span className={cx("truncate font-mono", c.pk ? "text-thread-300" : c.fk ? "text-silk-100" : "text-silk-400")}>{c.name}</span>
            <span className="ml-auto shrink-0 text-2xs text-silk-500" title={c.fk ? `${c.fk.inferred ? "Looks like it refers" : "Refers"} to ${c.fk.table}.${c.fk.column}` : undefined}>
              {c.pk ? "key" : c.fk ? `→ ${c.fk.table.length > 14 ? c.fk.table.slice(0, 13) + "…" : c.fk.table}` : shortType(c.type)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
});
