"use client";
import { Command, Database, GitMerge, Moon, Network, Scale, ScanSearch, Settings, Sparkles, Sun, Swords, Table2 } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useRuntime, useSettings, useWorkspace } from "@/lib/store";
import { isLightTheme, resolveTheme, THEMES } from "@/lib/themes";
import { DIALECTS, type Dialect } from "@/lib/types";
import CommandPalette from "./CommandPalette";
import DuckSync from "./DuckSync";
import SettingsModal from "./SettingsModal";
import { cx, Kbd } from "./ui";

export const NAV = [
  { href: "/", id: "studio", label: "Schema & Lineage", short: "Schema", icon: Network, blurb: "DDL editor, ER diagram and lineage" },
  { href: "/sql/", id: "sql", label: "Text-to-SQL Lab", short: "SQL Lab", icon: Sparkles, blurb: "Generate SQL, dbt, PySpark and DDL" },
  { href: "/mapping/", id: "mapping", label: "Mapping Studio", short: "Mapping", icon: GitMerge, blurb: "Source-to-target mapping, checks and generated loads" },
  { href: "/profiler/", id: "profiler", label: "Data Profiler", short: "Profiler", icon: ScanSearch, blurb: "Profile CSV, JSON or Parquet, then generate tests" },
  { href: "/reconcile/", id: "reconcile", label: "Reconcile", short: "Recon", icon: Scale, blurb: "Compare a source and a target by key" },
  { href: "/arena/", id: "arena", label: "Skill Arena", short: "Arena", icon: Swords, blurb: "SQL challenges and system design drills" },
] as const;

function useActive() {
  const path = usePathname() || "/";
  const p = path.replace(/\/+$/, "") || "/";
  return NAV.find((n) => (n.href === "/" ? p === "/" : p.startsWith(n.href.replace(/\/$/, ""))))?.id ?? "studio";
}

function DbDot() {
  const status = useRuntime((s) => s.dbStatus);
  const err = useRuntime((s) => s.dbError);
  const map = { idle: ["bg-zinc-500", "DuckDB idle"], loading: ["bg-amber-400 animate-pulse", "Loading DuckDB…"], ready: ["bg-emerald-400", "DuckDB ready"], error: ["bg-rose-500", `DuckDB error: ${err}`] } as const;
  const [c, t] = map[status];
  return <span title={t} className={cx("inline-block size-2 rounded-full", c)} />;
}

function Sidebar() {
  const active = useActive();
  const tables = useWorkspace((s) => s.activeTables);
  const dbStatus = useRuntime((s) => s.dbStatus);
  const set = useSettings((s) => s.set);
  return (
    <aside className="hidden h-full shrink-0 flex-col border-r border-ink-700 bg-ink-900/70 md:flex md:w-16 lg:w-60">
      <Link href="/" className="flex h-14 items-center gap-2.5 border-b border-ink-700 px-4 md:justify-center lg:justify-start">
        <Logo />
        <div className="hidden leading-tight lg:block">
          <div className="text-sm font-bold tracking-tight text-zinc-100">
            data<span className="text-cyan-400">loom</span>
          </div>
          <div className="text-[10px] text-zinc-500">Data engineer workbench</div>
        </div>
      </Link>
      <nav className="flex flex-col gap-1 p-2">
        {NAV.map((n) => (
          <Link key={n.id} href={n.href} title={n.label} className={cx("group flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors md:justify-center lg:justify-start", active === n.id ? "bg-cyan-400/10 text-cyan-300 ring-1 ring-cyan-400/20" : "text-zinc-400 hover:bg-ink-800 hover:text-zinc-100")}>
            <n.icon className="size-[18px] shrink-0" />
            <span className="hidden lg:inline">{n.label}</span>
          </Link>
        ))}
      </nav>
      <div className="mt-2 hidden min-h-0 flex-1 flex-col px-3 lg:flex">
        <div className="mb-1.5 flex items-center gap-2 px-1 text-[10.5px] font-semibold tracking-wider text-zinc-500 uppercase">
          <Database className="size-3" /> Workspace
          <span className="ml-auto flex items-center gap-1.5 font-normal normal-case">
            <DbDot /> {dbStatus === "ready" ? "DuckDB" : dbStatus === "loading" ? "loading" : dbStatus}
          </span>
        </div>
        <div className="min-h-0 flex-1 space-y-0.5 overflow-auto pb-2">
          {tables.map((t) => (
            <Link key={t.name} href="/" onClick={() => useWorkspace.getState().setSelectedTable(t.name)} className="flex items-center gap-2 rounded-md px-1.5 py-1 text-xs text-zinc-400 hover:bg-ink-800 hover:text-zinc-200">
              <Table2 className={cx("size-3.5 shrink-0", t.source === "file" ? "text-emerald-400" : "text-zinc-500")} />
              <span className="truncate font-mono">{t.name}</span>
              <span className="ml-auto font-mono text-[10px] text-zinc-600">{t.rowCount?.toLocaleString() ?? "…"}</span>
            </Link>
          ))}
        </div>
      </div>
      <div className="mt-auto border-t border-ink-700 p-2">
        <button onClick={() => set({ settingsOpen: true })} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-zinc-400 hover:bg-ink-800 hover:text-zinc-100 md:justify-center lg:justify-start" title="Settings">
          <Settings className="size-[18px]" />
          <span className="hidden lg:inline">Settings</span>
        </button>
      </div>
    </aside>
  );
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <rect width="64" height="64" rx="14" style={{ fill: "var(--color-ink-850)", stroke: "var(--color-ink-700)" }} />
      <path d="M16 22h32M16 32h32M16 42h32" style={{ stroke: "var(--color-cyan-400)" }} strokeWidth="5" strokeLinecap="round" />
      <path d="M26 15v4.5M26 24.5v5M26 34.5v5M26 44.5v4.5M38 15v14.5M38 34.5v14.5" style={{ stroke: "var(--color-emerald-400)" }} strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}

export function DialectPicker({ compact }: { compact?: boolean }) {
  const dialect = useWorkspace((s) => s.activeDialect);
  const setDialect = useWorkspace((s) => s.setDialect);
  if (compact)
    return (
      <select aria-label="SQL dialect" value={dialect} onChange={(e) => setDialect(e.target.value as Dialect)} className="h-8 rounded-lg border border-ink-600 bg-ink-800 px-2 text-xs text-cyan-300 outline-none">
        {DIALECTS.map((d) => (
          <option key={d.id} value={d.id}>
            {d.label}
          </option>
        ))}
      </select>
    );
  return (
    <div className="inline-flex rounded-lg border border-ink-600 bg-ink-850 p-0.5" role="radiogroup" aria-label="SQL dialect">
      {DIALECTS.map((d) => (
        <button key={d.id} role="radio" aria-checked={dialect === d.id} onClick={() => setDialect(d.id)} className={cx("rounded-md px-2.5 py-1 text-xs font-medium transition-colors", dialect === d.id ? "bg-cyan-400/15 text-cyan-300 ring-1 ring-cyan-400/30" : "text-zinc-400 hover:text-zinc-200")}>
          {d.label}
        </button>
      ))}
    </div>
  );
}

function TopBar() {
  const active = useActive();
  const nav = NAV.find((n) => n.id === active)!;
  const aiMode = useSettings((s) => s.aiMode);
  const set = useSettings((s) => s.set);
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-ink-700 bg-ink-900/60 px-3 backdrop-blur md:px-4">
      <Link href="/" className="md:hidden">
        <Logo size={26} />
      </Link>
      <div className="min-w-0">
        <h1 className="truncate text-sm font-semibold text-zinc-100">{nav.label}</h1>
        <p className="hidden truncate text-[11px] text-zinc-500 sm:block">{nav.blurb}</p>
      </div>
      <div className="ml-auto flex items-center gap-2">
        <div className="hidden xl:block">
          <DialectPicker />
        </div>
        <div className="xl:hidden">
          <DialectPicker compact />
        </div>
        <button onClick={() => set({ settingsOpen: true })} className={cx("hidden h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium sm:inline-flex", aiMode === "demo" ? "border-amber-400/30 bg-amber-400/10 text-amber-300" : "border-emerald-400/30 bg-emerald-400/10 text-emerald-300")} title="AI mode">
          <span className={cx("size-1.5 rounded-full", aiMode === "demo" ? "bg-amber-400" : "bg-emerald-400")} />
          {aiMode === "demo" ? "Demo AI" : "Live AI"}
        </button>
        <ThemeToggle />
        <button onClick={() => set({ paletteOpen: true })} className="inline-flex h-8 items-center gap-2 rounded-lg border border-ink-600 bg-ink-800 px-2.5 text-xs text-zinc-400 hover:text-zinc-200" aria-label="Open command palette">
          <Command className="size-3.5" />
          <span className="hidden lg:inline">Commands</span>
          <span className="hidden lg:inline">
            <Kbd>⌘K</Kbd>
          </span>
        </button>
        <button onClick={() => set({ settingsOpen: true })} className="inline-flex size-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-ink-800 md:hidden" aria-label="Settings">
          <Settings className="size-4" />
        </button>
      </div>
    </header>
  );
}

export function useResolvedTheme() {
  const theme = useSettings((s) => s.theme);
  const [prefersDark, setPrefersDark] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setPrefersDark(mq.matches);
    const on = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return resolveTheme(theme, prefersDark);
}

function ThemeToggle() {
  const resolved = useResolvedTheme();
  const light = isLightTheme(resolved);
  return (
    <button
      onClick={() => useSettings.getState().set({ theme: light ? "midnight" : "paper" })}
      className="inline-flex size-8 items-center justify-center rounded-lg border border-ink-600 bg-ink-800 text-zinc-400 hover:text-zinc-200"
      aria-label={light ? "Switch to dark mode" : "Switch to light mode"}
      title={light ? "Dark mode" : "Light mode"}
    >
      {light ? <Moon className="size-4" /> : <Sun className="size-4" />}
    </button>
  );
}

function ThemeApplier() {
  const resolved = useResolvedTheme();
  useEffect(() => {
    const el = document.documentElement;
    el.dataset.theme = resolved;
    el.style.colorScheme = isLightTheme(resolved) ? "light" : "dark";
    const bg = THEMES.find((t) => t.id === resolved)?.swatch[0];
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg ?? "#07090c");
  }, [resolved]);
  return null;
}

function BottomNav() {
  const active = useActive();
  return (
    <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-6 border-t border-ink-700 bg-ink-900/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
      {NAV.map((n) => (
        <Link key={n.id} href={n.href} className={cx("flex min-w-0 flex-col items-center gap-0.5 py-2 text-[10px]", active === n.id ? "text-cyan-300" : "text-zinc-500")}>
          <n.icon className="size-5" />
          {n.short}
        </Link>
      ))}
    </nav>
  );
}

function Toasts() {
  const toasts = useRuntime((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed right-3 bottom-20 z-[70] flex flex-col items-end gap-2 md:bottom-4">
      {toasts.map((t) => (
        <div key={t.id} className={cx("animate-rise pointer-events-auto max-w-sm rounded-lg border px-3 py-2 text-xs shadow-xl", t.tone === "err" ? "border-rose-500/40 bg-rose-950/90 text-rose-200" : t.tone === "info" ? "border-ink-600 bg-ink-800 text-zinc-200" : "border-emerald-500/30 bg-emerald-950/90 text-emerald-200")}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

export default function AppShell({ children }: { children: ReactNode }) {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    Promise.all([useWorkspace.persist.rehydrate(), useSettings.persist.rehydrate()]).finally(() => setHydrated(true));
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        const s = useSettings.getState();
        s.set({ paletteOpen: !s.paletteOpen });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!hydrated)
    return (
      <div className="grid h-dvh place-items-center">
        <div className="flex items-center gap-3 text-sm text-zinc-500">
          <Logo /> Loading workspace…
        </div>
      </div>
    );

  return (
    <div className="flex h-dvh overflow-hidden">
      <DuckSync />
      <ThemeApplier />
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="grid-bg min-h-0 flex-1 overflow-auto pb-16 md:pb-0">{children}</main>
      </div>
      <BottomNav />
      <CommandPalette />
      <SettingsModal />
      <Toasts />
    </div>
  );
}
