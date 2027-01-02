"use client";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { parseDDL, tablesToDDLText } from "./ddl";
import { SAMPLE_SCHEMAS } from "./samples";
import type { Mapping } from "./mapping";
import type { Pipeline } from "./pipeline";
import { normalizeTheme, type ThemeId } from "./themes";
import type { Sheet } from "./xlsx";
import { copyWorkspaceData, deleteWorkspaceData, activeWorkspaceId, newWorkspaceId, readRegistry, readWorkspaceState, setActiveWorkspaceId, workspaceStorage, writeRegistry, writeWorkspaceState, type WorkspaceMeta } from "./workspaces";
import type { Dialect, QueryHistoryItem, Snippet, Table } from "./types";

export type ModuleId = "home" | "studio" | "lineage" | "mapping" | "pipelines" | "sql" | "profiler" | "reconcile" | "edi" | "arena";
export type AiTarget = "sql" | "dbt" | "pyspark" | "ddl";

export interface ArenaStats {
  solved: string[];
  attempts: number;
  streak: number;
  bestStreak: number;
  answered: number;
  correct: number;
  xp: number;
}

interface WorkspaceState {
  // ---- shared schema context ----
  activeTables: Table[];
  activeDialect: Dialect;
  savedSnippets: Snippet[];
  // ---- studio ----
  ddlText: string;
  activeSampleId: string | null;
  selectedTable: string | null;
  // ---- sql lab hand-off ----
  sqlDraft: { prompt: string; target: AiTarget; sql?: string; nonce: number } | null;
  queryHistory: QueryHistoryItem[];
  arena: ArenaStats;
  dataVersion: number;
  // ---- mapping studio ----
  savedMappings: Mapping[];
  activeMappingId: string | null;
  // ---- pipelines ----
  savedPipelines: Pipeline[];
  activePipelineId: string | null;

  setDialect: (d: Dialect) => void;
  setDDLText: (s: string) => void;
  applyDDL: (ddl: string, sampleId?: string | null) => { errors: string[]; count: number };
  loadSample: (id: string) => void;
  registerTable: (t: Table) => void;
  /** swap a table for a new version of itself, where it stands */
  replaceTable: (t: Table) => void;
  removeTable: (name: string) => void;
  setSelectedTable: (name: string | null) => void;
  setTableRowCount: (name: string, n: number, sampleRows?: Record<string, unknown>[]) => void;
  saveSnippet: (s: Snippet) => void;
  deleteSnippet: (id: string) => void;
  sendToSqlLab: (draft: { prompt: string; target: AiTarget; sql?: string }) => void;
  consumeDraft: () => void;
  addHistory: (h: QueryHistoryItem) => void;
  updateArena: (fn: (a: ArenaStats) => ArenaStats) => void;
  bumpData: () => void;
  saveMapping: (m: Mapping) => void;
  deleteMapping: (id: string) => void;
  setActiveMapping: (id: string | null) => void;
  /** add several tables at once, replacing ones with the same name */
  addTables: (ts: Table[]) => void;
  savePipeline: (p: Pipeline) => void;
  deletePipeline: (id: string) => void;
  setActivePipeline: (id: string | null) => void;
}

const defaultSample = SAMPLE_SCHEMAS[0];
const initialTables = parseDDL(defaultSample.ddl).tables.map((t) => ({ ...t, source: "sample" as const }));

type Saved = Pick<WorkspaceState, "activeTables" | "activeDialect" | "savedSnippets" | "ddlText" | "activeSampleId" | "queryHistory" | "arena" | "savedMappings" | "activeMappingId" | "savedPipelines" | "activePipelineId">;

const blankState = (): Saved => ({
  activeTables: [],
  activeDialect: "snowflake",
  savedSnippets: [],
  ddlText: "",
  activeSampleId: null,
  queryHistory: [],
  arena: { solved: [], attempts: 0, streak: 0, bestStreak: 0, answered: 0, correct: 0, xp: 0 },
  savedMappings: [],
  activeMappingId: null,
  savedPipelines: [],
  activePipelineId: null,
});
const sampleState = (id: string): Saved => {
  const s = SAMPLE_SCHEMAS.find((x) => x.id === id) ?? defaultSample;
  return { ...blankState(), activeTables: s === defaultSample ? initialTables : parseDDL(s.ddl).tables.map((t) => ({ ...t, source: "sample" as const })), ddlText: s.ddl, activeSampleId: s.id };
};

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      ...sampleState(defaultSample.id),
      selectedTable: null,
      sqlDraft: null,
      dataVersion: 0,

      setDialect: (d) => set({ activeDialect: d }),
      setDDLText: (s) => set({ ddlText: s }),
      applyDDL: (ddl, sampleId = null) => {
        const { tables, errors } = parseDDL(ddl);
        if (!tables.length) return { errors, count: 0 };
        const before = new Map(get().activeTables.map((t) => [t.name.toLowerCase(), t]));
        const source = sampleId ? ("sample" as const) : ("ddl" as const);
        // A script describes columns, not rows: a table that holds a loaded file keeps its rows,
        // and rows made up to fit a mapping keep their shape.
        const next = tables.map((t): Table => {
          const was = before.get(t.name.toLowerCase());
          const col = new Map(t.columns.map((c) => [c.name.toLowerCase(), c]));
          if (was?.source === "file" && !sampleId)
            return { ...was, columns: was.columns.map((c) => { const d = col.get(c.name.toLowerCase()); return d ? { ...c, pk: d.pk, fk: d.fk, nullable: d.nullable, comment: d.comment ?? c.comment } : c; }) };
          const text = new Map((was?.columns ?? []).filter((c) => c.dateText).map((c) => [c.name.toLowerCase(), c.dateText]));
          return { ...t, source, columns: t.columns.map((c) => (text.has(c.name.toLowerCase()) ? { ...c, dateText: text.get(c.name.toLowerCase()) } : c)) };
        });
        const names = new Set(tables.map((t) => t.name.toLowerCase()));
        const fileTables = get().activeTables.filter((t) => t.source === "file" && !names.has(t.name.toLowerCase()));
        set({
          ddlText: ddl,
          activeSampleId: sampleId,
          activeTables: [...next, ...fileTables],
          selectedTable: null,
          dataVersion: get().dataVersion + 1,
        });
        return { errors, count: tables.length };
      },
      loadSample: (id) => {
        const s = SAMPLE_SCHEMAS.find((x) => x.id === id);
        if (s) get().applyDDL(s.ddl, s.id);
      },
      registerTable: (t) =>
        set((st) => ({
          activeTables: [...st.activeTables.filter((x) => x.name !== t.name), t],
          dataVersion: st.dataVersion + 1,
        })),
      replaceTable: (t) => set((st) => ({ activeTables: st.activeTables.map((x) => (x.name === t.name ? t : x)), dataVersion: st.dataVersion + 1 })),
      removeTable: (name) =>
        set((st) => ({ activeTables: st.activeTables.filter((t) => t.name !== name), dataVersion: st.dataVersion + 1, selectedTable: st.selectedTable === name ? null : st.selectedTable })),
      setSelectedTable: (name) => set({ selectedTable: name }),
      setTableRowCount: (name, n, sampleRows) =>
        set((st) => ({
          activeTables: st.activeTables.map((t) => (t.name === name ? { ...t, rowCount: n, sampleRows: sampleRows ?? t.sampleRows } : t)),
        })),
      saveSnippet: (s) => set((st) => ({ savedSnippets: [s, ...st.savedSnippets.filter((x) => x.id !== s.id)].slice(0, 100) })),
      deleteSnippet: (id) => set((st) => ({ savedSnippets: st.savedSnippets.filter((x) => x.id !== id) })),
      sendToSqlLab: (draft) => set({ sqlDraft: { ...draft, nonce: Date.now() } }),
      consumeDraft: () => set({ sqlDraft: null }),
      addHistory: (h) => set((st) => ({ queryHistory: [h, ...st.queryHistory].slice(0, 50) })),
      updateArena: (fn) => set((st) => ({ arena: fn(st.arena) })),
      bumpData: () => set((st) => ({ dataVersion: st.dataVersion + 1 })),
      saveMapping: (m) => set((st) => ({ savedMappings: [{ ...m, updatedAt: Date.now() }, ...st.savedMappings.filter((x) => x.id !== m.id)].slice(0, 50), activeMappingId: m.id })),
      deleteMapping: (id) => set((st) => ({ savedMappings: st.savedMappings.filter((x) => x.id !== id), activeMappingId: st.activeMappingId === id ? null : st.activeMappingId })),
      setActiveMapping: (id) => set({ activeMappingId: id }),
      addTables: (ts) => {
        const st = get();
        const names = new Set(ts.map((t) => t.name.toLowerCase()));
        const kept = parseDDL(st.ddlText).tables.filter((t) => !names.has(t.name.toLowerCase()));
        // keep the person's own DDL text when nothing in it is being replaced
        const replaced = kept.length !== parseDDL(st.ddlText).tables.length;
        const head = replaced ? tablesToDDLText(kept) : st.ddlText.trimEnd();
        get().applyDDL([head, tablesToDDLText(ts)].filter(Boolean).join("\n\n"), null);
        // what a script cannot say: which text columns hold dates
        const shaped = new Map(ts.map((t) => [t.name, new Map(t.columns.map((c) => [c.name, c.dateText]))]));
        set((s) => ({ activeTables: s.activeTables.map((t) => (t.source !== "file" && shaped.has(t.name) ? { ...t, columns: t.columns.map((c) => ({ ...c, dateText: shaped.get(t.name)!.get(c.name) ?? c.dateText })) } : t)) }));
      },
      savePipeline: (p) => set((st) => ({ savedPipelines: [{ ...p, updatedAt: Date.now() }, ...st.savedPipelines.filter((x) => x.id !== p.id)].slice(0, 50), activePipelineId: p.id })),
      deletePipeline: (id) => set((st) => ({ savedPipelines: st.savedPipelines.filter((x) => x.id !== id), activePipelineId: st.activePipelineId === id ? null : st.activePipelineId })),
      setActivePipeline: (id) => set({ activePipelineId: id }),
    }),
    {
      name: "dataloom-workspace",
      version: 1,
      storage: workspaceStorage<Saved>(),
      skipHydration: true,
      partialize: (s): Saved => ({
        activeTables: s.activeTables,
        activeDialect: s.activeDialect,
        savedSnippets: s.savedSnippets,
        ddlText: s.ddlText,
        activeSampleId: s.activeSampleId,
        queryHistory: s.queryHistory,
        arena: s.arena,
        savedMappings: s.savedMappings,
        activeMappingId: s.activeMappingId,
        savedPipelines: s.savedPipelines,
        activePipelineId: s.activePipelineId,
      }),
    },
  ),
);

// ---------------- workspaces ----------------

interface WorkspacesState {
  list: WorkspaceMeta[];
  activeId: string;
  /** re-read the list, for example after an import or a change in another tab */
  refresh: () => void;
  open: (id: string) => void;
  create: (name: string, sampleId?: string | null) => string;
  rename: (id: string, name: string) => void;
  duplicate: (id: string) => Promise<string>;
  remove: (id: string) => Promise<void>;
}

/** Show a workspace's saved state in the store. The write this triggers goes to the same workspace. */
function showState(saved: Partial<Saved>) {
  const v = useWorkspace.getState().dataVersion;
  useWorkspace.setState({ ...blankState(), ...saved, selectedTable: null, sqlDraft: null, dataVersion: v + 1 });
}

export const uniqueName = (name: string, list: WorkspaceMeta[]) => {
  let n = name;
  for (let k = 2; list.some((w) => w.name === n); k++) n = `${name} ${k}`;
  return n;
};

export const useWorkspaces = create<WorkspacesState>()((set, get) => ({
  list: [],
  activeId: "",
  refresh: () => set({ list: readRegistry().list, activeId: activeWorkspaceId() }),
  open: (id) => {
    if (id === activeWorkspaceId()) return;
    const saved = readWorkspaceState(id)?.state as Partial<Saved> | undefined;
    setActiveWorkspaceId(id);
    showState(saved ?? {});
    get().refresh();
  },
  create: (name, sampleId = null) => {
    const reg = readRegistry();
    const id = newWorkspaceId();
    const now = Date.now();
    writeRegistry({ ...reg, list: [...reg.list, { id, name: uniqueName(name.trim() || "Workspace", reg.list), createdAt: now, updatedAt: now }] });
    writeWorkspaceState(id, { state: { ...(sampleId ? sampleState(sampleId) : blankState()), activeDialect: useWorkspace.getState().activeDialect }, version: 1 });
    get().open(id);
    return id;
  },
  rename: (id, name) => {
    const reg = readRegistry();
    writeRegistry({ ...reg, list: reg.list.map((w) => (w.id === id ? { ...w, name: name.slice(0, 80), updatedAt: Date.now() } : w)) });
    get().refresh();
  },
  duplicate: async (id) => {
    const reg = readRegistry();
    const from = reg.list.find((w) => w.id === id);
    const to = newWorkspaceId();
    await copyWorkspaceData(id, to);
    const now = Date.now();
    const now2 = readRegistry();
    writeRegistry({ ...now2, list: [...now2.list, { id: to, name: uniqueName(`${from?.name ?? "Workspace"} copy`, now2.list), createdAt: now, updatedAt: now }] });
    get().open(to);
    return to;
  },
  remove: async (id) => {
    const reg = readRegistry();
    let rest = reg.list.filter((w) => w.id !== id);
    if (!rest.length) {
      // there is always one workspace to land on
      const nid = newWorkspaceId();
      writeWorkspaceState(nid, { state: blankState(), version: 1 });
      rest = [{ id: nid, name: "My workspace", createdAt: Date.now(), updatedAt: Date.now() }];
    }
    const next = id === activeWorkspaceId() ? rest[0].id : activeWorkspaceId();
    writeRegistry({ active: next, list: rest });
    if (next !== activeWorkspaceId()) get().open(next);
    await deleteWorkspaceData(id);
    get().refresh();
  },
}));

/** Does this workspace hold work of the person's own, beyond an untouched sample? */
export function hasOwnWork(s = useWorkspace.getState()) {
  return s.activeTables.some((t) => t.source !== "sample") || s.savedMappings.length > 0 || s.savedSnippets.length > 0 || s.savedPipelines.length > 0;
}

/** Load a sample: into this workspace when it only holds a sample, otherwise into a new one so nothing is replaced. */
export function openSample(id: string): string {
  const s = SAMPLE_SCHEMAS.find((x) => x.id === id);
  if (!s) return "";
  if (!hasOwnWork()) {
    useWorkspace.getState().loadSample(id);
    return `Loaded ${s.name}`;
  }
  useWorkspaces.getState().create(s.name, id);
  return `Opened ${s.name} in its own workspace, so your work stays as it is`;
}

// ---------------- settings (AI) ----------------

export type AiMode = "demo" | "live";

interface SettingsState {
  aiMode: AiMode;
  baseUrl: string;
  apiKey: string;
  model: string;
  useServerRoute: boolean;
  theme: ThemeId;
  settingsOpen: boolean;
  paletteOpen: boolean;
  workspacesOpen: boolean;
  set: (p: Partial<Omit<SettingsState, "set">>) => void;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      aiMode: "demo",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      model: "gpt-4o-mini",
      useServerRoute: false,
      theme: "bottle",
      settingsOpen: false,
      paletteOpen: false,
      workspacesOpen: false,
      set: (p) => set(p),
    }),
    {
      name: "dataloom-settings",
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      merge: (saved, cur) => {
        const s = { ...cur, ...(saved as Partial<SettingsState>) };
        return { ...s, theme: normalizeTheme(s.theme) };
      },
      partialize: (s) => ({ aiMode: s.aiMode, baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.model, useServerRoute: s.useServerRoute, theme: s.theme }),
    },
  ),
);

// ---------------- runtime (not persisted) ----------------

export interface SheetAsk {
  fileName: string;
  sheets: Sheet[];
  /** offer to read the sheet as a mapping as well as data */
  allowMapping: boolean;
  done: (a: { sheet: number; header: number; as: "data" | "mapping" } | null) => void;
}
export interface ImportReport {
  title: string;
  intro: string;
  items: { title: string; mapped: number; total: number; mappingId?: string; notes: { column?: string; text: string; level: "review" | "skip" }[] }[];
}
export interface Toast {
  id: number;
  text: string;
  tone: "ok" | "err" | "info";
  action?: { label: string; run: () => void };
}

interface RuntimeState {
  dbStatus: "idle" | "loading" | "ready" | "error";
  dbError: string | null;
  loadedVersion: number;
  /** one-shot cross-module requests from the command palette, e.g. "profiler:dirty" */
  intent: string | null;
  toasts: Toast[];
  /** the sheet picker waiting for an answer */
  sheetAsk: SheetAsk | null;
  /** what an import did, shown once */
  report: ImportReport | null;
  /** EDI text handed to the reader */
  ediText: { name: string; text: string } | null;
  set: (p: Partial<Omit<RuntimeState, "set" | "toast">>) => void;
  toast: (text: string, tone?: "ok" | "err" | "info", action?: Toast["action"]) => void;
  dismiss: (id: number) => void;
}

export const useRuntime = create<RuntimeState>()((set, get) => ({
  dbStatus: "idle",
  dbError: null,
  loadedVersion: -1,
  intent: null,
  toasts: [],
  sheetAsk: null,
  report: null,
  ediText: null,
  set: (p) => set(p),
  toast: (text, tone = "ok", action) => {
    const id = Date.now() + Math.random();
    set({ toasts: [...get().toasts.slice(-3), { id, text, tone, action }] });
    // long enough to read, and a message with a button waits longer
    setTimeout(() => get().dismiss(id), (action ? 12000 : 2600) + text.length * 45);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

export const uid = () => Math.random().toString(36).slice(2, 10);
