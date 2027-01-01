"use client";
import { Code2, FileUp, Layers, Palette, Search, Settings, Spline, SwatchBook, Table2, Waypoints, Wrench } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { loadLogisticsDemo } from "@/lib/intake";
import { SAMPLE_SCHEMAS } from "@/lib/samples";
import { openSample, useRuntime, useSettings, useWorkspace, useWorkspaces } from "@/lib/store";
import { THEMES } from "@/lib/themes";
import { DIALECTS } from "@/lib/types";
import { NAV } from "./AppShell";
import { pickFiles } from "./Intake";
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
  const mappings = useWorkspace((s) => s.savedMappings);
  const pipelines = useWorkspace((s) => s.savedPipelines);
  const spaces = useWorkspaces((s) => s.list);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const close = () => set({ paletteOpen: false });
  const go = (href: string) => router.push(href);

  const cmds = useMemo<Cmd[]>(() => {
    const ws = useWorkspace.getState;
    const rt = useRuntime.getState;
    const ic = "size-4";
    const say = (t: string) => rt().toast(t, "info");
    const list: Cmd[] = [
      ...NAV.map((n) => ({ id: "nav-" + n.id, group: "Go to", label: n.label, hint: n.blurb, icon: <n.icon className={ic} />, run: () => go(n.href) })),
      { id: "add", group: "Do", label: "Add a file", hint: "Data, Excel, EDI, PowerCenter XML, mapping sheet, DDL or backup", icon: <FileUp className={ic} />, run: pickFiles },
      { id: "demo", group: "Do", label: "Open the logistics demo", hint: "Raw EDI, two mappings and a pipeline", icon: <Wrench className={ic} />, run: () => void loadLogisticsDemo().then(() => go("/mapping/")) },
      { id: "dirty", group: "Do", label: "Profile a messy sample file", icon: <Wrench className={ic} />, run: () => (rt().set({ intent: "profiler:dirty" }), go("/profiler/")) },
      { id: "gen", group: "Do", label: "Write SQL from a question", icon: <Wrench className={ic} />, run: () => (rt().set({ intent: "sql:focus" }), go("/sql/")) },
      { id: "challenge", group: "Do", label: "Practise SQL on your tables", icon: <Wrench className={ic} />, run: () => (rt().set({ intent: "arena:sql" }), go("/arena/")) },
      { id: "flash", group: "Do", label: "Answer a system design question", icon: <Wrench className={ic} />, run: () => (rt().set({ intent: "arena:design" }), go("/arena/")) },
      ...mappings.map((m) => ({ id: "map-" + m.id, group: "Mappings", label: m.name, hint: `${m.driver} to ${m.target}`, icon: <Spline className={ic} />, run: () => (ws().setActiveMapping(m.id), go("/mapping/")) })),
      ...pipelines.map((p) => ({ id: "pipe-" + p.id, group: "Pipelines", label: p.name, hint: `${p.steps.length} steps`, icon: <Waypoints className={ic} />, run: () => (ws().setActivePipeline(p.id), go("/pipelines/")) })),
      ...tables.map((t) => ({ id: "tbl-" + t.name, group: "Tables", label: t.name, hint: `${t.columns.length} columns. Open in the schema`, icon: <Table2 className={ic} />, run: () => (ws().setSelectedTable(t.name), go("/schema/")) })),
      ...tables.map((t) => ({ id: "qry-" + t.name, group: "Tables", label: `Query ${t.name}`, icon: <Table2 className={ic} />, run: () => (ws().sendToSqlLab({ prompt: "", target: "sql", sql: `SELECT *\nFROM ${t.name}\nLIMIT 100` }), go("/sql/")) })),
      ...tables.map((t) => ({ id: "prof-" + t.name, group: "Tables", label: `Profile ${t.name}`, icon: <Table2 className={ic} />, run: () => (rt().set({ intent: `profiler:table:${t.name}` }), go("/profiler/")) })),
      ...snippets.slice(0, 20).map((s) => ({ id: "snip-" + s.id, group: "Saved code", label: s.title, hint: s.kind, icon: <Code2 className={ic} />, run: () => (ws().sendToSqlLab({ prompt: s.prompt ?? "", target: s.kind === "python" ? "pyspark" : (s.kind as "sql"), sql: s.files[0]?.content }), go("/sql/")) })),
      ...spaces.map((w) => ({ id: "ws-" + w.id, group: "Workspaces", label: `Open ${w.name}`, icon: <SwatchBook className={ic} />, run: () => useWorkspaces.getState().open(w.id) })),
      { id: "ws-manage", group: "Workspaces", label: "Back up or restore workspaces", icon: <SwatchBook className={ic} />, run: () => set({ workspacesOpen: true }) },
      ...SAMPLE_SCHEMAS.map((s) => ({ id: "sample-" + s.id, group: "Samples", label: `Load ${s.name}`, hint: s.description, icon: <Layers className={ic} />, run: () => (say(openSample(s.id)), go("/schema/")) })),
      ...DIALECTS.map((d) => ({ id: "dia-" + d.id, group: "Warehouse", label: `Write ${d.label}`, icon: <Code2 className={ic} />, run: () => (ws().setDialect(d.id), say(`The workspace now writes ${d.label}`)) })),
      ...THEMES.map((t) => ({ id: "theme-" + t.id, group: "Theme", label: t.label, hint: t.blurb, icon: <Palette className={ic} />, run: () => set({ theme: t.id }) })),
      { id: "settings", group: "Settings", label: "Settings, themes and AI", icon: <Settings className={ic} />, run: () => set({ settingsOpen: true }) },
    ];
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tables, snippets, mappings, pipelines, spaces, open]);

  const filtered = useMemo(() => cmds.map((c) => ({ c, s: Math.max(score(q, c.label), score(q, c.group) * 0.5) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.c).slice(0, 40).reduce<Cmd[][]>((g, c) => {
    const hit = g.find((x) => x[0].group === c.group);
    if (hit) hit.push(c);
    else g.push([c]);
    return g;
  }, []).flat(), [cmds, q]);

  useEffect(() => {
    if (open) {
      setQ("");
      setIdx(0);
      setTimeout(() => input.current?.focus(), 10);
    }
  }, [open]);
  useEffect(() => setIdx(0), [q]);
  useEffect(() => listRef.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" }), [idx]);

  if (!open) return null;
  const runIdx = (i: number) => {
    const c = filtered[i];
    if (!c) return;
    close();
    c.run();
  };
  let lastGroup = "";
  return (
    <div className="fixed inset-0 z-[65] flex items-start justify-center bg-[rgb(var(--shade)/0.55)] p-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:pt-[11vh]" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div role="dialog" aria-modal="true" aria-label="Search and commands" className="animate-rise flex max-h-[min(640px,80dvh)] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-ink-600 bg-ink-900 shadow-[0_24px_80px_-12px_rgb(var(--shade)/0.6)]">
        <div className="flex shrink-0 items-center gap-3 border-b border-ink-700 px-4">
          <Search className="size-[18px] text-silk-500" />
          <input
            ref={input}
            value={q}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={filtered[idx] ? `cmd-${filtered[idx].id}` : undefined}
            aria-label="Search tables, mappings and commands"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") (e.preventDefault(), setIdx((i) => Math.min(filtered.length - 1, i + 1)));
              if (e.key === "ArrowUp") (e.preventDefault(), setIdx((i) => Math.max(0, i - 1)));
              if (e.key === "Enter") runIdx(idx);
              if (e.key === "Escape") close();
            }}
            placeholder="Find a table, mapping, page or command"
            className="h-14 min-w-0 flex-1 bg-transparent text-base text-silk-100 placeholder:text-silk-600 focus-visible:outline-none"
          />
          <Kbd>Esc</Kbd>
        </div>
        <div id="palette-list" role="listbox" ref={listRef} className="min-h-0 overflow-auto p-2">
          {filtered.length === 0 && <p className="px-3 py-8 text-center text-sm text-silk-500">Nothing matches “{q}”.</p>}
          {filtered.map((c, i) => {
            const header = c.group !== lastGroup ? c.group : null;
            lastGroup = c.group;
            return (
              <div key={c.id}>
                {header && <div className="px-3 pt-3 pb-1 text-xs text-silk-500">{header}</div>}
                <button id={`cmd-${c.id}`} type="button" role="option" aria-selected={i === idx} tabIndex={-1} onMouseMove={() => i !== idx && setIdx(i)} onClick={() => runIdx(i)} className={cx("flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm", i === idx ? "bg-ink-700/70 text-silk-100" : "text-silk-300")}>
                  <span className={i === idx ? "text-thread-300" : "text-silk-500"}>{c.icon}</span>
                  <span className="min-w-0 truncate">{c.label}</span>
                  {c.hint && <span className="ml-auto max-w-[55%] shrink-0 truncate pl-4 text-xs text-silk-500 max-sm:hidden">{c.hint}</span>}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
