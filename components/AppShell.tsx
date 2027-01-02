"use client";
import { Blocks, ChevronsUpDown, Copy, FileStack, GitFork, Home, Layers3, Moon, MoreHorizontal, Pencil, Plus, Scale, ScanSearch, Search, Settings, Spline, Sun, Swords, TerminalSquare, Waypoints } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { hasOwnWork, useRuntime, useSettings, useWorkspace, useWorkspaces } from "@/lib/store";
import { isLightTheme } from "@/lib/themes";
import { DIALECTS, type Dialect } from "@/lib/types";
import { onStorageFull } from "@/lib/workspaces";
import { Swatch } from "./Cloth";
import CommandPalette from "./CommandPalette";
import DuckSync from "./DuckSync";
import Intake, { pickFiles } from "./Intake";
import Pwa from "./Pwa";
import SettingsModal from "./SettingsModal";
import { ThemeApplier, useResolvedTheme } from "./theme";
import { Button, cx, Dialog, IconButton, Kbd, Menu, type MenuItem } from "./ui";
import WorkspacesDialog from "./WorkspacesDialog";

export const NAV = [
  { href: "/", id: "home", label: "Home", short: "Home", icon: Home, group: 0, blurb: "This workspace at a glance" },
  { href: "/schema/", id: "studio", label: "Schema", short: "Schema", icon: Layers3, group: 1, blurb: "Tables, keys and the diagram" },
  { href: "/mapping/", id: "mapping", label: "Mappings", short: "Mappings", icon: Spline, group: 1, blurb: "Source to target, checked on real rows" },
  { href: "/pipelines/", id: "pipelines", label: "Pipelines", short: "Pipelines", icon: Waypoints, group: 1, blurb: "Loads and checks in order, exported to Airflow or dbt" },
  { href: "/lineage/", id: "lineage", label: "Lineage", short: "Lineage", icon: GitFork, group: 1, blurb: "Where every column comes from and goes" },
  { href: "/sql/", id: "sql", label: "SQL lab", short: "SQL lab", icon: TerminalSquare, group: 2, blurb: "Ask in English, run in the browser" },
  { href: "/profiler/", id: "profiler", label: "Profiler", short: "Profiler", icon: ScanSearch, group: 2, blurb: "What is in a dataset and what is wrong with it" },
  { href: "/reconcile/", id: "reconcile", label: "Reconcile", short: "Reconcile", icon: Scale, group: 2, blurb: "Compare a source and a target by key" },
  { href: "/edi/", id: "edi", label: "EDI reader", short: "EDI", icon: FileStack, group: 2, blurb: "X12 204, 210, 214 and 990 as tables" },
  { href: "/arena/", id: "arena", label: "Practice", short: "Practice", icon: Swords, group: 3, blurb: "SQL challenges and design questions" },
] as const;

function useActive() {
  const path = usePathname() || "/";
  const p = path.replace(/\/+$/, "") || "/";
  return NAV.find((n) => n.href !== "/" && p.startsWith(n.href.replace(/\/$/, "")))?.id ?? "home";
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <path d="M16 22h32M16 32h32M16 42h32" style={{ stroke: "var(--color-thread-400)" }} strokeWidth="5" strokeLinecap="round" />
      <path d="M26 15v4.5M26 24.5v5M26 34.5v5M26 44.5v4.5M38 15v14.5M38 34.5v14.5" style={{ stroke: "var(--color-silk-300)" }} strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}

// ---------------- workspace switcher ----------------

export function WorkspaceMenu({ compact }: { compact?: boolean }) {
  const { list, activeId } = useWorkspaces();
  const tables = useWorkspace((s) => s.activeTables);
  const mappings = useWorkspace((s) => s.savedMappings);
  const cur = list.find((w) => w.id === activeId);
  const items: (MenuItem | "line")[] = [
    ...[...list].sort((a, b) => a.name.localeCompare(b.name)).map((w) => ({ id: w.id, label: w.name, selected: w.id === activeId, run: () => useWorkspaces.getState().open(w.id) })),
    "line",
    { id: "new", label: "New workspace", icon: <Plus className="size-4" />, run: () => (useWorkspaces.getState().create("New workspace"), useRuntime.getState().toast("Started an empty workspace", "info")) },
    { id: "dup", label: "Duplicate this one", icon: <Copy className="size-4" />, run: () => void useWorkspaces.getState().duplicate(activeId).then(() => useRuntime.getState().toast("Duplicated. You're in the copy.")) },
    { id: "manage", label: "Rename, back up, restore", icon: <Pencil className="size-4" />, run: () => useSettings.getState().set({ workspacesOpen: true }) },
  ];
  return (
    <Menu
      label="Switch workspace"
      items={items}
      width="w-72"
      className="min-w-0"
      buttonClass={cx("flex min-w-0 max-w-full items-center gap-2.5 rounded-md text-left transition-colors hover:bg-ink-800", compact ? "h-11 pr-2 pl-1.5" : "h-12 w-full px-2")}
      trigger={
        <>
          <Swatch tables={tables} mappings={mappings} size={compact ? 26 : 30} />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-silk-100">{cur?.name ?? "Workspace"}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-silk-500" />
        </>
      }
    />
  );
}

// ---------------- navigation ----------------

function Engine() {
  const status = useRuntime((s) => s.dbStatus);
  const err = useRuntime((s) => s.dbError);
  const [c, t] = { idle: ["bg-silk-600", "Sandbox idle"], loading: ["bg-warn-400 animate-pulse", "Loading data"], ready: ["bg-good-400", "Sandbox ready"], error: ["bg-bad-400", "Sandbox stopped"] }[status];
  return (
    <span className="flex items-center gap-2 text-sm font-medium text-silk-300" title={err ?? `${t}. DuckDB runs in this browser, so your data stays here.`}>
      <Logo size={22} /> dataloom
      <span className={cx("size-1.5 rounded-full", c)} />
      <span className="sr-only">{t}</span>
    </span>
  );
}

function Sidebar() {
  const active = useActive();
  const nav = useRef<HTMLElement>(null);
  const [mark, setMark] = useState<{ top: number; height: number } | null>(null);
  const tables = useWorkspace((s) => s.activeTables);
  const set = useSettings((s) => s.set);
  // the thread slides to the page you are on
  useLayoutEffect(() => {
    const place = () => {
      const el = nav.current?.querySelector<HTMLElement>(`[data-nav="${active}"]`);
      if (el) setMark({ top: el.offsetTop + 9, height: el.offsetHeight - 18 });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [active]);
  return (
    <aside className="hidden h-full shrink-0 flex-col border-r border-ink-700 bg-ink-950 md:flex md:w-16 lg:w-60">
      <div className="hidden p-2 lg:block">
        <WorkspaceMenu />
      </div>
      <div className="grid h-16 place-items-center lg:hidden">
        <Link href="/" aria-label="Home">
          <Logo size={30} />
        </Link>
      </div>
      <div className="px-3 pt-1 pb-4 md:max-lg:px-2.5">
        <Button variant="secondary" onClick={pickFiles} className="w-full md:max-lg:px-0" title="Data files, Excel, EDI, PowerCenter XML, mapping sheets, DDL or a backup">
          <Plus className="size-4" /> <span className="hidden lg:inline">Add a file</span>
        </Button>
      </div>
      <nav ref={nav} aria-label="Main" className="relative flex flex-col">
        <span aria-hidden className="absolute inset-y-0 left-0 w-px bg-transparent" />
        {mark && <span aria-hidden className="absolute left-0 w-[2px] rounded-r-full bg-thread-400 transition-[top] duration-200 ease-out" style={{ top: mark.top, height: mark.height }} />}
        {NAV.map((n, i) => (
          <Link
            key={n.id}
            data-nav={n.id}
            href={n.href}
            title={n.blurb}
            aria-current={active === n.id ? "page" : undefined}
            className={cx("mx-2 flex h-9 items-center gap-3 rounded-md px-3 text-sm font-medium transition-colors md:max-lg:justify-center md:max-lg:px-0", i > 0 && NAV[i - 1].group !== n.group && "mt-4", active === n.id ? "text-silk-100" : "text-silk-400 hover:bg-ink-800 hover:text-silk-100")}
          >
            <n.icon className={cx("size-[17px] shrink-0", active === n.id ? "text-thread-300" : "text-silk-500")} />
            <span className="sr-only lg:not-sr-only">{n.label}</span>
          </Link>
        ))}
      </nav>
      <div className="mt-6 hidden min-h-0 flex-1 flex-col lg:flex">
        {tables.length > 0 && (
          <>
            <div className="flex items-baseline justify-between px-5 pb-1.5 text-xs text-silk-500">
              <span>Tables</span>
              <span className="tabular-nums">rows</span>
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-2 pb-2">
              {tables.map((t) => (
                <Link key={t.name} href="/schema/" onClick={() => useWorkspace.getState().setSelectedTable(t.name)} className="flex items-baseline gap-2 rounded-md px-3 py-1 text-xs text-silk-400 transition-colors hover:bg-ink-800 hover:text-silk-100">
                  <span className="truncate font-mono">{t.name}</span>
                  <span className="ml-auto shrink-0 text-2xs text-silk-500 tabular-nums">{t.rowCount?.toLocaleString() ?? ""}</span>
                </Link>
              ))}
            </div>
          </>
        )}
      </div>
      <div className="mt-auto flex items-center gap-1 border-t border-ink-700 p-2 md:max-lg:flex-col lg:pl-3.5">
        <span className="mr-auto hidden lg:block">
          <Engine />
        </span>
        <ThemeToggle />
        <IconButton label="Settings" onClick={() => set({ settingsOpen: true })}>
          <Settings className="size-4" />
        </IconButton>
      </div>
    </aside>
  );
}

export function DialectPicker() {
  const dialect = useWorkspace((s) => s.activeDialect);
  const setDialect = useWorkspace((s) => s.setDialect);
  const cur = DIALECTS.find((d) => d.id === dialect)!;
  return (
    <Menu
      label="Warehouse to write SQL for"
      align="right"
      width="w-52"
      items={DIALECTS.map((d) => ({ id: d.id, label: d.label, selected: d.id === dialect, run: () => setDialect(d.id as Dialect) }))}
      buttonClass="inline-flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium text-silk-200 transition-colors hover:bg-ink-800 pointer-coarse:h-11"
      trigger={
        <>
          <span className="hidden sm:inline">{cur.label}</span>
          <span className="sm:hidden">{cur.label.replace(" SQL", "").replace("PostgreSQL", "Postgres")}</span>
          <ChevronsUpDown className="size-3.5 text-silk-500" />
        </>
      }
    />
  );
}

function TopBar() {
  const active = useActive();
  const nav = NAV.find((n) => n.id === active)!;
  const set = useSettings((s) => s.set);
  const [mac, setMac] = useState(true);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform)), []);
  return (
    <header className="flex h-14 shrink-0 items-center gap-1 border-b border-ink-700 bg-ink-950 px-2 md:gap-3 md:px-6">
      <div className="min-w-0 md:hidden">
        <WorkspaceMenu compact />
      </div>
      <h1 className="display hidden truncate text-[17px] text-silk-100 md:block">{nav.label}</h1>
      <h1 className="sr-only md:hidden">{nav.label}</h1>
      <div className="ml-auto flex shrink-0 items-center md:gap-1">
        <button type="button" onClick={() => set({ paletteOpen: true })} className="hidden h-9 w-60 items-center gap-2.5 rounded-md border border-ink-700 px-3 text-sm text-silk-500 transition-colors hover:border-ink-600 hover:text-silk-300 lg:flex xl:w-72">
          <Search className="size-4" /> Search or run
          <span className="ml-auto">
            <Kbd>{mac ? "⌘K" : "Ctrl K"}</Kbd>
          </span>
        </button>
        <IconButton label="Search or run a command" onClick={() => set({ paletteOpen: true })} className="lg:hidden">
          <Search className="size-[18px]" />
        </IconButton>
        <DialectPicker />
      </div>
    </header>
  );
}

function ThemeToggle() {
  const light = isLightTheme(useResolvedTheme());
  return (
    <IconButton label={light ? "Switch to dark" : "Switch to light"} onClick={() => useSettings.getState().set({ theme: light ? "bottle" : "porcelain" })}>
      {light ? <Moon className="size-4" /> : <Sun className="size-4" />}
    </IconButton>
  );
}

const MOBILE = ["home", "studio", "mapping", "pipelines"] as const;

function BottomNav() {
  const active = useActive();
  const [more, setMore] = useState(false);
  const path = usePathname();
  useEffect(() => setMore(false), [path]);
  const set = useSettings((s) => s.set);
  const inMore = !(MOBILE as readonly string[]).includes(active);
  const item = "flex h-14 min-w-0 flex-col items-center justify-center gap-1 text-2xs font-medium";
  return (
    <>
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-ink-700 bg-ink-950 pb-[env(safe-area-inset-bottom)] md:hidden">
        {MOBILE.map((id) => {
          const n = NAV.find((x) => x.id === id)!;
          const on = active === id;
          return (
            <Link key={id} href={n.href} aria-current={on ? "page" : undefined} className={cx(item, "relative", on ? "text-silk-100" : "text-silk-500")}>
              {on && <span aria-hidden className="absolute top-0 h-[2px] w-8 rounded-b-full bg-thread-400" />}
              <n.icon className={cx("size-5", on && "text-thread-300")} />
              {n.short}
            </Link>
          );
        })}
        <button type="button" onClick={() => setMore(true)} className={cx(item, "relative", inMore ? "text-silk-100" : "text-silk-500")}>
          {inMore && <span aria-hidden className="absolute top-0 h-[2px] w-8 rounded-b-full bg-thread-400" />}
          <MoreHorizontal className={cx("size-5", inMore && "text-thread-300")} />
          {inMore ? NAV.find((n) => n.id === active)!.short : "More"}
        </button>
      </nav>
      <Dialog open={more} onClose={() => setMore(false)} title="Everything else" size="sm">
        <div className="p-2">
          {NAV.filter((n) => !(MOBILE as readonly string[]).includes(n.id)).map((n) => (
            <Link key={n.id} href={n.href} onClick={() => setMore(false)} className={cx("flex items-center gap-4 rounded-md px-3 py-3 hover:bg-ink-800", active === n.id && "bg-ink-800")}>
              <n.icon className="size-5 shrink-0 text-silk-500" />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-silk-100">{n.label}</span>
                <span className="block text-xs text-silk-500">{n.blurb}</span>
              </span>
            </Link>
          ))}
          <div className="mx-3 my-2 h-px bg-ink-700" />
          <button type="button" onClick={() => (setMore(false), pickFiles())} className="flex w-full items-center gap-4 rounded-md px-3 py-3 text-left text-sm font-medium text-silk-100 hover:bg-ink-800">
            <Plus className="size-5 text-silk-500" /> Add a file
          </button>
          <button type="button" onClick={() => (setMore(false), set({ workspacesOpen: true }))} className="flex w-full items-center gap-4 rounded-md px-3 py-3 text-left text-sm font-medium text-silk-100 hover:bg-ink-800">
            <Blocks className="size-5 text-silk-500" /> Workspaces and backup
          </button>
          <button type="button" onClick={() => (setMore(false), set({ settingsOpen: true }))} className="flex w-full items-center gap-4 rounded-md px-3 py-3 text-left text-sm font-medium text-silk-100 hover:bg-ink-800">
            <Settings className="size-5 text-silk-500" /> Settings and themes
          </button>
        </div>
      </Dialog>
    </>
  );
}

function Toasts() {
  const toasts = useRuntime((s) => s.toasts);
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[75] flex flex-col items-center gap-2 md:inset-x-auto md:right-5 md:bottom-5 md:items-end">
      {toasts.map((t) => (
        <div key={t.id} role={t.tone === "err" ? "alert" : undefined} className={cx("animate-rise pointer-events-auto flex max-w-md items-center gap-3 rounded-md border border-l-2 border-ink-600 bg-ink-850 py-2.5 pr-3 pl-3.5 text-sm text-silk-100 shadow-[0_12px_36px_-10px_rgb(var(--shade)/0.5)]", t.tone === "err" ? "border-l-bad-400" : t.tone === "info" ? "border-l-silk-500" : "border-l-good-400")}>
          <span className="min-w-0 break-words">{t.text}</span>
          {t.action && (
            <Button size="sm" variant="accent" onClick={() => (t.action!.run(), useRuntime.getState().dismiss(t.id))}>
              {t.action.label}
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

export default function AppShell({ children }: { children: ReactNode }) {
  const [hydrated, setHydrated] = useState(false);
  const activeId = useWorkspaces((s) => s.activeId);
  useEffect(() => {
    onStorageFull(() => useRuntime.getState().toast("The browser's storage is full, so the last change wasn't saved. Back up and delete a workspace to make room.", "err"));
    Promise.all([useWorkspace.persist.rehydrate(), useSettings.persist.rehydrate()]).finally(() => {
      useWorkspaces.getState().refresh();
      setHydrated(true);
      // ask the browser not to clear this site's data when space runs low
      if (hasOwnWork()) navigator.storage?.persist?.().catch(() => undefined);
    });
    const other = (e: StorageEvent) => e.key === "dataloom-workspaces" && useWorkspaces.getState().refresh();
    window.addEventListener("storage", other);
    return () => window.removeEventListener("storage", other);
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
        <Logo size={44} />
        <span className="sr-only">Loading dataloom</span>
      </div>
    );

  return (
    <div className="flex h-dvh overflow-hidden">
      <ThemeApplier />
      <DuckSync />
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main key={activeId} className="min-h-0 flex-1 overflow-auto pb-[calc(3.5rem+env(safe-area-inset-bottom))] md:pb-0">
          {children}
        </main>
      </div>
      <BottomNav />
      <CommandPalette />
      <WorkspacesDialog />
      <SettingsModal />
      <Intake />
      <Pwa />
      <Toasts />
    </div>
  );
}
