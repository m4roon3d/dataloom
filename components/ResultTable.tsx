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
      <table className="w-full border-separate border-spacing-0 font-mono text-xs">
        <thead className="sticky top-0 z-10">
          <tr>
            <th className="sticky left-0 z-20 border-b border-ink-700 bg-ink-850 py-2 pr-2 pl-4 text-right font-normal text-silk-500"><span className="sr-only">Row</span></th>
            {columns.map((c) => (
              <th key={c} className="border-b border-ink-700 bg-ink-850 px-3 py-2 text-left font-normal whitespace-nowrap text-silk-200">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={i} className="hover:bg-ink-800/60">
              <td className="sticky left-0 border-b border-ink-800 bg-ink-950 py-1.5 pr-2 pl-4 text-right text-silk-500 tabular-nums">{i + 1}</td>
              {columns.map((c) => {
                const v = r[c];
                const isNum = typeof v === "number";
                return (
                  <td key={c} className={cx("max-w-72 truncate border-b border-ink-800 px-3 whitespace-nowrap", dense ? "py-1" : "py-1.5", v === null || v === undefined ? "text-silk-600" : isNum ? "text-right text-silk-100 tabular-nums" : "text-silk-300", highlight?.(r, c) && "bg-thread-400/10 text-thread-200")} title={fmt(v)}>
                    {fmt(v)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > maxRows && <div className="px-3 py-2 text-xs text-silk-500">The first {maxRows} of {rows.length.toLocaleString()} rows</div>}
    </div>
  );
}

export function CsvButton({ columns, rows, name = "result.csv" }: { columns: string[]; rows: Record<string, unknown>[]; name?: string }) {
  return (
    <button onClick={() => download(name, toCSV(columns, rows), "text/csv")} className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-silk-400 transition-colors hover:bg-ink-800 hover:text-silk-100" title="Save as CSV">
      <Download className="size-4" /> CSV
    </button>
  );
}
