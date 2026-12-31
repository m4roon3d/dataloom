"use client";
import { BookOpenText, Check, Copy, Download, GitCompareArrows, Loader2, Play, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import CodeEditor from "@/components/CodeEditor";
import { download } from "@/components/ResultTable";
import { Badge, Button, cx, Tabs } from "@/components/ui";
import { parseDDL } from "@/lib/ddl";
import { collectStats, dictionaryCSV, dictionaryHTML, dictionaryMarkdown, dictionaryRows, type DictStats } from "@/lib/dictionary";
import { diffSchemas, migrationSQL, type Risk } from "@/lib/schemadiff";
import { useRuntime, useWorkspace } from "@/lib/store";
import { DIALECTS, type Dialect } from "@/lib/types";

function Modal({ title, icon, onClose, actions, children }: { title: string; icon: ReactNode; onClose: () => void; actions?: ReactNode; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[55] flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4" onClick={onClose}>
      <div role="dialog" aria-label={title} className="animate-rise flex h-[90dvh] w-full max-w-5xl flex-col overflow-hidden rounded-t-2xl border border-ink-600 bg-ink-900 sm:h-[86vh] sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 px-4 py-3">
          <span className="text-cyan-400">{icon}</span>
          <h2 className="text-sm font-semibold">{title}</h2>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {actions}
            <button onClick={onClose} className="rounded p-1 text-zinc-500 hover:text-zinc-200" aria-label="Close">
              <X className="size-4" />
            </button>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

// ---------------- data dictionary ----------------

export function DictionaryModal({ onClose }: { onClose: () => void }) {
  const tables = useWorkspace((s) => s.activeTables);
  const dialect = useWorkspace((s) => s.activeDialect);
  const dbStatus = useRuntime((s) => s.dbStatus);
  const [d, setD] = useState<Dialect>(dialect);
  const [stats, setStats] = useState<DictStats>({});
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  useEffect(() => {
    if (dbStatus !== "ready") return;
    let live = true;
    setBusy(true);
    collectStats(tables)
      .then((s) => live && setStats(s))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [tables, dbStatus]);
  const rows = useMemo(() => dictionaryRows(tables, d, stats).filter((r) => !filter || `${r.table} ${r.column} ${r.description}`.toLowerCase().includes(filter.toLowerCase())), [tables, d, stats, filter]);
  const title = "Data dictionary";
  return (
    <Modal
      title={title}
      icon={<BookOpenText className="size-4" />}
      onClose={onClose}
      actions={
        <>
          <Button size="sm" onClick={() => download("data-dictionary.md", dictionaryMarkdown(tables, d, stats, title), "text/markdown")}>
            <Download className="size-3.5" /> Markdown
          </Button>
          <Button size="sm" onClick={() => download("data-dictionary.csv", dictionaryCSV(tables, d, stats), "text/csv")}>
            <Download className="size-3.5" /> CSV
          </Button>
          <Button size="sm" variant="primary" onClick={() => download("data-dictionary.html", dictionaryHTML(tables, d, stats, title), "text/html")} title="A printable page. Open it and use Print → Save as PDF.">
            <Download className="size-3.5" /> HTML
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 px-4 py-2">
        <div className="max-w-full overflow-x-auto">
          <Tabs size="sm" value={d} onChange={setD} items={DIALECTS.map((x) => ({ id: x.id, label: x.label }))} />
        </div>
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter tables and columns" className="h-8 w-48 rounded-lg border border-ink-600 bg-ink-850 px-2.5 text-xs outline-none focus:border-cyan-400/50" />
        <span className="ml-auto flex items-center gap-1.5 text-[11px] text-zinc-500">
          {busy ? (
            <>
              <Loader2 className="size-3 animate-spin" /> reading column stats…
            </>
          ) : (
            `${tables.length} tables · ${tables.reduce((n, t) => n + t.columns.length, 0)} columns${Object.keys(stats).length ? " · stats from the sandbox data" : ""}`
          )}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-[11.5px]">
          <thead className="sticky top-0 z-10 bg-ink-850 text-[10.5px] tracking-wide text-zinc-400 uppercase">
            <tr>
              {["Table", "Column", "Type", "Null?", "Key", "Description", "Null %", "Distinct", "Min → max", "Example"].map((h) => (
                <th key={h} className="border-b border-ink-700 px-2.5 py-2 font-medium whitespace-nowrap">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.table}.${r.column}`} className={cx("border-b border-ink-800 align-top", i > 0 && rows[i - 1].table !== r.table && "border-t-2 border-t-ink-600")}>
                <td className="px-2.5 py-1.5 font-mono text-cyan-300">{i === 0 || rows[i - 1].table !== r.table ? r.table : ""}</td>
                <td className="px-2.5 py-1.5 font-mono text-zinc-100">{r.column}</td>
                <td className="px-2.5 py-1.5 font-mono whitespace-nowrap text-zinc-400">{r.warehouseType}</td>
                <td className="px-2.5 py-1.5 text-zinc-400">{r.nullable}</td>
                <td className="px-2.5 py-1.5 text-amber-200/90">{r.key}</td>
                <td className="min-w-48 px-2.5 py-1.5 text-zinc-300">{r.description}</td>
                <td className="px-2.5 py-1.5 font-mono text-zinc-400">{r.nullPct}</td>
                <td className="px-2.5 py-1.5 font-mono text-zinc-400">{r.distinct}</td>
                <td className="px-2.5 py-1.5 font-mono whitespace-nowrap text-zinc-400">{r.range}</td>
                <td className="px-2.5 py-1.5 font-mono text-zinc-500">{r.example}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

// ---------------- schema diff ----------------

const riskTone: Record<Risk, "rose" | "amber" | "emerald"> = { breaking: "rose", check: "amber", safe: "emerald" };
const kindLabel: Record<string, string> = {
  add_table: "New table",
  drop_table: "Dropped table",
  add_column: "New column",
  drop_column: "Dropped column",
  type_change: "Type change",
  set_not_null: "Now NOT NULL",
  drop_not_null: "Now nullable",
  pk_change: "Primary key",
  add_fk: "New foreign key",
  drop_fk: "Foreign key removed",
  possible_rename: "Possible rename",
  comment: "Description",
};

export function DiffModal({ onClose, initialAfter }: { onClose: () => void; initialAfter?: string }) {
  const dialect = useWorkspace((s) => s.activeDialect);
  const current = useWorkspace((s) => s.ddlText);
  const [before, setBefore] = useState(current);
  const [after, setAfter] = useState(initialAfter ?? current);
  const [d, setD] = useState<Dialect>(dialect);
  const [pane, setPane] = useState<"before" | "after" | "changes" | "sql">(initialAfter ? "changes" : "after");
  const [copied, setCopied] = useState(false);
  const b = useMemo(() => parseDDL(before), [before]);
  const a = useMemo(() => parseDDL(after), [after]);
  const changes = useMemo(() => diffSchemas(b.tables, a.tables), [a, b]);
  const sql = useMemo(() => migrationSQL(changes, b.tables, a.tables, d), [changes, a, b, d]);
  const counts = { breaking: changes.filter((c) => c.risk === "breaking").length, check: changes.filter((c) => c.risk === "check").length, safe: changes.filter((c) => c.risk === "safe").length };
  const apply = () => {
    const r = useWorkspace.getState().applyDDL(after, null);
    useRuntime.getState().toast(r.count ? `Applied the new version: ${r.count} tables` : r.errors[0] ?? "No tables found", r.count ? "ok" : "err");
    if (r.count) onClose();
  };

  const editors = (
    <>
      <div className={cx("min-h-0 flex-1 flex-col border-ink-700 lg:flex lg:border-r", pane === "before" ? "flex" : "hidden")}>
        <div className="flex items-center gap-2 border-b border-ink-700 px-3 py-1.5 text-[11px] text-zinc-400">
          Before <span className="text-zinc-600">({b.tables.length} tables, starts as the current workspace)</span>
          <button className="ml-auto text-cyan-300 hover:underline" onClick={() => setBefore(current)}>
            Reset
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <CodeEditor value={before} onChange={setBefore} />
        </div>
      </div>
      <div className={cx("min-h-0 flex-1 flex-col lg:flex", pane === "after" ? "flex" : "hidden")}>
        <div className="flex items-center gap-2 border-b border-ink-700 px-3 py-1.5 text-[11px] text-zinc-400">
          After <span className="text-zinc-600">({a.tables.length} tables, paste or edit the new version)</span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <CodeEditor value={after} onChange={setAfter} />
        </div>
      </div>
    </>
  );

  return (
    <Modal
      title="Compare schema versions"
      icon={<GitCompareArrows className="size-4" />}
      onClose={onClose}
      actions={
        <Button size="sm" variant="primary" onClick={apply} disabled={!changes.length || !a.tables.length} title="Make the After version the workspace schema">
          <Play className="size-3.5" /> Apply After
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 px-4 py-2">
        <div className="max-w-full overflow-x-auto">
          <Tabs
            size="sm"
            value={pane}
            onChange={setPane}
            items={[
              { id: "before", label: "Before" },
              { id: "after", label: "After" },
              { id: "changes", label: `Changes (${changes.length})` },
              { id: "sql", label: "Migration SQL" },
            ]}
          />
        </div>
        <div className="flex gap-1.5 text-[11px]">
          {counts.breaking > 0 && <Badge tone="rose">{counts.breaking} breaking</Badge>}
          {counts.check > 0 && <Badge tone="amber">{counts.check} to check</Badge>}
          {counts.safe > 0 && <Badge tone="emerald">{counts.safe} safe</Badge>}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {(pane === "before" || pane === "after") && editors}
        {pane === "changes" && (
          <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3">
            {!changes.length && <p className="p-6 text-center text-xs text-zinc-500">No differences yet. Edit the After version (add a column, change a type, drop a table) to see the changes and the migration script.</p>}
            {changes.map((c, i) => (
              <div key={i} className="flex flex-wrap items-start gap-2 rounded-lg border border-ink-700 bg-ink-850 p-2.5 text-xs">
                <Badge tone={riskTone[c.risk]}>{c.risk}</Badge>
                <span className="font-semibold text-zinc-200">{kindLabel[c.kind]}</span>
                <span className="font-mono text-cyan-300">
                  {c.table}
                  {c.column ? `.${c.column}` : ""}
                </span>
                {(c.from || c.to) && (
                  <span className="font-mono text-zinc-400">
                    {c.from ?? "∅"} → {c.to ?? "∅"}
                  </span>
                )}
                <p className="w-full text-[11.5px] leading-relaxed text-zinc-400">{c.note}</p>
              </div>
            ))}
          </div>
        )}
        {pane === "sql" && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 px-3 py-2">
              <div className="max-w-full overflow-x-auto">
                <Tabs size="sm" value={d} onChange={setD} items={DIALECTS.map((x) => ({ id: x.id, label: x.label }))} />
              </div>
              <div className="ml-auto flex gap-1.5">
                <Button size="sm" onClick={() => (navigator.clipboard.writeText(sql), setCopied(true), setTimeout(() => setCopied(false), 1500))}>
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy"}
                </Button>
                <Button size="sm" onClick={() => download(`migration_${d}.sql`, sql, "text/sql")}>
                  <Download className="size-3.5" /> .sql
                </Button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              <CodeEditor value={sql} readOnly dialect={d} />
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
