"use client";
import { ArrowRight, Bot, Brain, Code2, Database, FileWarning, Layers, Palette, Search, Settings, Sparkles, Swords, Table2 } from "lucide-react";
import { THEMES } from "@/lib/themes";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SAMPLE_SCHEMAS } from "@/lib/samples";
import { useRuntime, useSettings, useWorkspace } from "@/lib/store";
import { DIALECTS } from "@/lib/types";
import { NAV } from "./AppShell";
import { cx, Kbd } from "./ui";

interface Cmd {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  run: () => void;
}

function score(q: string, text: string): number {
  if (!q) return 1;
  const t = text.toLowerCase();
  const s = q.toLowerCase();
  if (t.includes(s)) return 100 - t.indexOf(s);
  let i = 0;
  let pts = 0;
  for (const ch of t) {
    if (ch === s[i]) {
      i++;
      pts++;
    }
    if (i === s.length) return pts;
  }
  return 0;
}

export default function CommandPalette() {
  const open = useSettings((s) => s.paletteOpen);
  const set = useSettings((s) => s.set);
  const router = useRouter();
  const tables = useWorkspace((s) => s.activeTables);
  const snippets = useWorkspace((s) => s.savedSnippets);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const close = () => set({ paletteOpen: false });
  const go = (href: string) => router.push(href);

  const cmds = useMemo<Cmd[]>(() => {
    const ws = useWorkspace.getState;
    const rt = useRuntime.getState;
    const list: Cmd[] = [
      ...NAV.map((n) => ({ id: "nav-" + n.id, group: "Go to", label: n.label, hint: n.blurb, icon: <n.icon className="size-4" />, run: () => go(n.href) })),
      ...DIALECTS.map((d) => ({ id: "dia-" + d.id, group: "Dialect", label: `Switch dialect to ${d.label}`, icon: <Code2 className="size-4" />, run: () => (ws().setDialect(d.id), rt().toast(`Dialect: ${d.label}`, "info")) })),
      ...SAMPLE_SCHEMAS.map((s) => ({ id: "sample-" + s.id, group: "Sample schemas", label: `Load ${s.name}`, hint: s.description, icon: <Layers className="size-4" />, run: () => (ws().loadSample(s.id), rt().toast(`Loaded ${s.name}`), go("/")) })),
      { id: "dirty", group: "Profiler", label: "Load sample dirty dataset", hint: "Messy orders CSV with duplicates, gaps and mixed types", icon: <FileWarning className="size-4" />, run: () => (rt().set({ intent: "profiler:dirty" }), go("/profiler/")) },
      { id: "gen", group: "AI", label: "Generate SQL from a question", icon: <Sparkles className="size-4" />, run: () => (rt().set({ intent: "sql:focus" }), go("/sql/")) },
      { id: "gen-dbt", group: "AI", label: "Generate a dbt model", icon: <Bot className="size-4" />, run: () => (ws().sendToSqlLab({ prompt: "", target: "dbt" }), go("/sql/")) },
      { id: "gen-spark", group: "AI", label: "Generate a PySpark ETL job", icon: <Bot className="size-4" />, run: () => (ws().sendToSqlLab({ prompt: "", target: "pyspark" }), go("/sql/")) },
      { id: "challenge", group: "Arena", label: "Start a live SQL challenge", icon: <Swords className="size-4" />, run: () => (rt().set({ intent: "arena:sql" }), go("/arena/")) },
      { id: "flash", group: "Arena", label: "System design flash scenario", icon: <Brain className="size-4" />, run: () => (rt().set({ intent: "arena:design" }), go("/arena/")) },
      ...THEMES.map((t) => ({ id: "theme-" + t.id, group: "Theme", label: `Theme: ${t.label}`, hint: `${t.mode === "light" ? "Light" : "Dark"} · ${t.blurb}`, icon: <Palette className="size-4" />, run: () => set({ theme: t.id }) })),
      { id: "settings", group: "Settings", label: "Open settings (AI endpoint, API key)", icon: <Settings className="size-4" />, run: () => set({ settingsOpen: true }) },
      { id: "mode", group: "Settings", label: `Switch to ${useSettings.getState().aiMode === "demo" ? "Live AI" : "Demo"} mode`, icon: <Bot className="size-4" />, run: () => { const s = useSettings.getState(); if (s.aiMode === "demo" && !s.apiKey) set({ settingsOpen: true }); else set({ aiMode: s.aiMode === "demo" ? "live" : "demo" }); } },
      ...tables.map((t) => ({ id: "tbl-" + t.name, group: "Tables", label: `Send ${t.name} to SQL Lab`, hint: `${t.columns.length} columns`, icon: <Table2 className="size-4" />, run: () => (ws().sendToSqlLab({ prompt: `Show the latest rows from ${t.name}`, target: "sql", sql: `SELECT *\nFROM ${t.name}\nLIMIT 100` }), go("/sql/")) })),
      ...tables.map((t) => ({ id: "pipe-" + t.name, group: "Tables", label: `Generate pipeline for ${t.name}`, icon: <Database className="size-4" />, run: () => (ws().sendToSqlLab({ prompt: `Build an incremental ETL pipeline that loads ${t.name}`, target: "pyspark" }), go("/sql/")) })),
      ...snippets.slice(0, 20).map((s) => ({ id: "snip-" + s.id, group: "Saved snippets", label: `Open ${s.title}`, hint: s.kind, icon: <Code2 className="size-4" />, run: () => (ws().sendToSqlLab({ prompt: s.prompt ?? "", target: s.kind === "python" ? "pyspark" : (s.kind as "sql"), sql: s.files[0]?.content }), go("/sql/")) })),
    ];
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tables, snippets, open]);

  const filtered = useMemo(() => cmds.map((c) => ({ c, s: Math.max(score(q, c.label), score(q, c.group) * 0.5) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.c).slice(0, 40), [cmds, q]);

  useEffect(() => {
    if (open) {
      setQ("");
      setIdx(0);
      setTimeout(() => input.current?.focus(), 10);
    }
  }, [open]);
  useEffect(() => setIdx(0), [q]);

  if (!open) return null;
  const runIdx = (i: number) => {
    const c = filtered[i];
    if (!c) return;
    close();
    c.run();
  };
  let lastGroup = "";
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/60 p-3 pt-[10vh] backdrop-blur-sm" onClick={close}>
      <div className="animate-rise w-full max-w-xl overflow-hidden rounded-2xl border border-ink-600 bg-ink-900 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-ink-700 px-3">
          <Search className="size-4 text-zinc-500" />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") (e.preventDefault(), setIdx((i) => Math.min(filtered.length - 1, i + 1)));
              if (e.key === "ArrowUp") (e.preventDefault(), setIdx((i) => Math.max(0, i - 1)));
              if (e.key === "Enter") runIdx(idx);
              if (e.key === "Escape") close();
            }}
            placeholder="Type a command, table or dialect…"
            className="h-12 flex-1 bg-transparent text-sm text-zinc-100 outline-none placeholder:text-zinc-600"
          />
          <Kbd>Esc</Kbd>
        </div>
        <div className="max-h-[60vh] overflow-auto p-1.5">
          {filtered.length === 0 && <div className="p-6 text-center text-sm text-zinc-500">No matching commands</div>}
          {filtered.map((c, i) => {
            const header = c.group !== lastGroup ? c.group : null;
            lastGroup = c.group;
            return (
              <div key={c.id}>
                {header && <div className="px-2.5 pt-2 pb-1 text-[10px] font-semibold tracking-wider text-zinc-600 uppercase">{header}</div>}
                <button onMouseEnter={() => setIdx(i)} onClick={() => runIdx(i)} className={cx("flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm", i === idx ? "bg-cyan-400/10 text-cyan-200" : "text-zinc-300")}>
                  <span className={i === idx ? "text-cyan-300" : "text-zinc-500"}>{c.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{c.label}</span>
                    {c.hint && <span className="block truncate text-[11px] text-zinc-500">{c.hint}</span>}
                  </span>
                  {i === idx && <ArrowRight className="size-3.5" />}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
