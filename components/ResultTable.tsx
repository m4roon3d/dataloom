"use client";
import { Download } from "lucide-react";
import { cx } from "./ui";

function fmt(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isInteger(v) ? v.toLocaleString("en-US", { useGrouping: false }) : (Math.round(v * 10000) / 10000).toString();
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function toCSV(columns: string[], rows: Record<string, unknown>[]) {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return [columns.join(","), ...rows.map((r) => columns.map((c) => (r[c] === null || r[c] === undefined ? "" : esc(fmt(r[c])))).join(","))].join("\n");
}

export function download(name: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ResultTable({ columns, rows, maxRows = 500, className, dense, highlight }: { columns: string[]; rows: Record<string, unknown>[]; maxRows?: number; className?: string; dense?: boolean; highlight?: (row: Record<string, unknown>, col: string) => boolean }) {
  const shown = rows.slice(0, maxRows);
  return (
    <div className={cx("relative min-h-0 overflow-auto", className)}>
      <table className="w-full border-separate border-spacing-0 font-mono text-[11.5px]">
        <thead className="sticky top-0 z-10">
          <tr>
            <th className="sticky left-0 z-20 border-b border-ink-700 bg-ink-850 px-2 py-1.5 text-right font-normal text-zinc-600">#</th>
            {columns.map((c) => (
              <th key={c} className="border-b border-ink-700 bg-ink-850 px-3 py-1.5 text-left font-semibold whitespace-nowrap text-zinc-300">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={i} className="hover:bg-ink-800/60">
              <td className="sticky left-0 border-b border-ink-800 bg-ink-900 px-2 py-1 text-right text-zinc-600 tabular-nums">{i + 1}</td>
              {columns.map((c) => {
                const v = r[c];
                const isNum = typeof v === "number";
                return (
                  <td key={c} className={cx("max-w-72 truncate border-b border-ink-800 px-3 whitespace-nowrap", dense ? "py-0.5" : "py-1", v === null || v === undefined ? "text-zinc-600 italic" : isNum ? "text-right text-cyan-200 tabular-nums" : "text-zinc-300", highlight?.(r, c) && "bg-amber-400/10 text-amber-200")} title={fmt(v)}>
                    {fmt(v)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > maxRows && <div className="px-3 py-2 text-xs text-zinc-500">Showing {maxRows} of {rows.length.toLocaleString()} rows</div>}
    </div>
  );
}

export function CsvButton({ columns, rows, name = "result.csv" }: { columns: string[]; rows: Record<string, unknown>[]; name?: string }) {
  return (
    <button onClick={() => download(name, toCSV(columns, rows), "text/csv")} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-zinc-400 hover:bg-ink-800 hover:text-zinc-200" title="Download CSV">
      <Download className="size-3.5" /> CSV
    </button>
  );
}
