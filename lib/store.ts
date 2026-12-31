"use client";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { parseDDL } from "./ddl";
import { SAMPLE_SCHEMAS } from "./samples";
import type { Mapping } from "./mapping";
import type { ThemeId } from "./themes";
import type { Dialect, QueryHistoryItem, Snippet, Table } from "./types";

export type ModuleId = "studio" | "sql" | "mapping" | "profiler" | "reconcile" | "arena";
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

  setDialect: (d: Dialect) => void;
  setDDLText: (s: string) => void;
  applyDDL: (ddl: string, sampleId?: string | null) => { errors: string[]; count: number };
  loadSample: (id: string) => void;
  registerTable: (t: Table) => void;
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
}

const defaultSample = SAMPLE_SCHEMAS[0];
const initialTables = parseDDL(defaultSample.ddl).tables.map((t) => ({ ...t, source: "sample" as const }));

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      activeTables: initialTables,
      activeDialect: "snowflake",
      savedSnippets: [],
      ddlText: defaultSample.ddl,
      activeSampleId: defaultSample.id,
      selectedTable: null,
      sqlDraft: null,
      queryHistory: [],
      arena: { solved: [], attempts: 0, streak: 0, bestStreak: 0, answered: 0, correct: 0, xp: 0 },
      dataVersion: 0,
      savedMappings: [],
      activeMappingId: null,

      setDialect: (d) => set({ activeDialect: d }),
      setDDLText: (s) => set({ ddlText: s }),
      applyDDL: (ddl, sampleId = null) => {
        const { tables, errors } = parseDDL(ddl);
        if (!tables.length) return { errors, count: 0 };
        const fileTables = get().activeTables.filter((t) => t.source === "file" && !tables.some((n) => n.name === t.name));
        const source = sampleId ? ("sample" as const) : ("ddl" as const);
        set({
          ddlText: ddl,
          activeSampleId: sampleId,
          activeTables: [...tables.map((t) => ({ ...t, source })), ...fileTables],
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
    }),
    {
      name: "dataloom-workspace",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      partialize: (s) => ({
        activeTables: s.activeTables,
        activeDialect: s.activeDialect,
        savedSnippets: s.savedSnippets,
        ddlText: s.ddlText,
        activeSampleId: s.activeSampleId,
        queryHistory: s.queryHistory,
        arena: s.arena,
        savedMappings: s.savedMappings,
        activeMappingId: s.activeMappingId,
      }),
    },
  ),
);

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
      theme: "midnight",
      settingsOpen: false,
      paletteOpen: false,
      set: (p) => set(p),
    }),
    {
      name: "dataloom-settings",
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      partialize: (s) => ({ aiMode: s.aiMode, baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.model, useServerRoute: s.useServerRoute, theme: s.theme }),
    },
  ),
);

// ---------------- runtime (not persisted) ----------------

interface RuntimeState {
  dbStatus: "idle" | "loading" | "ready" | "error";
  dbError: string | null;
  loadedVersion: number;
  /** one-shot cross-module requests from the command palette, e.g. "profiler:dirty" */
  intent: string | null;
  toasts: { id: number; text: string; tone: "ok" | "err" | "info" }[];
  set: (p: Partial<Omit<RuntimeState, "set" | "toast">>) => void;
  toast: (text: string, tone?: "ok" | "err" | "info") => void;
}

export const useRuntime = create<RuntimeState>()((set, get) => ({
  dbStatus: "idle",
  dbError: null,
  loadedVersion: -1,
  intent: null,
  toasts: [],
  set: (p) => set(p),
  toast: (text, tone = "ok") => {
    const id = Date.now() + Math.random();
    set({ toasts: [...get().toasts, { id, text, tone }] });
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), 3800);
  },
}));

export const uid = () => Math.random().toString(36).slice(2, 10);
