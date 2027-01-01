"use client";
import { del as idbDel, get as idbGet, set as idbSet } from "idb-keyval";
import type { PersistStorage, StorageValue } from "zustand/middleware";
import type { Table } from "./types";

/** Named workspaces, each in its own browser-storage entry, and one-file backup of any of them. */

export interface WorkspaceMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}
interface Registry {
  active: string;
  list: WorkspaceMeta[];
}

const REG = "dataloom-workspaces";
const LEGACY = "dataloom-workspace";
const keyOf = (id: string) => `dataloom-ws:${id}`;
export const newWorkspaceId = () => Math.random().toString(36).slice(2, 10);

/** This tab's workspace. Other tabs can have another one open. */
let active = "";
let onFull: (() => void) | null = null;
export const onStorageFull = (fn: () => void) => void (onFull = fn);

export function readRegistry(): Registry {
  try {
    const r = JSON.parse(localStorage.getItem(REG) ?? "") as Registry;
    if (Array.isArray(r.list) && r.list.length) return r;
  } catch {
    /* first run */
  }
  // the single workspace from before this feature becomes the first one
  const id = newWorkspaceId();
  const now = Date.now();
  const old = localStorage.getItem(LEGACY);
  if (old) {
    localStorage.setItem(keyOf(id), old);
    localStorage.removeItem(LEGACY);
  }
  const reg: Registry = { active: id, list: [{ id, name: "My workspace", createdAt: now, updatedAt: now }] };
  localStorage.setItem(REG, JSON.stringify(reg));
  return reg;
}
export const writeRegistry = (r: Registry) => localStorage.setItem(REG, JSON.stringify(r));

export function activeWorkspaceId(): string {
  if (!active) {
    const r = readRegistry();
    active = r.list.some((w) => w.id === r.active) ? r.active : r.list[0].id;
  }
  return active;
}
export function setActiveWorkspaceId(id: string) {
  active = id;
  const r = readRegistry();
  writeRegistry({ ...r, active: id });
}

/** Persist adapter for the workspace store: reads and writes whichever workspace is active in this tab. */
export function workspaceStorage<S>(): PersistStorage<S> {
  let last = "";
  return {
    getItem: () => {
      const raw = localStorage.getItem(keyOf(activeWorkspaceId()));
      try {
        return raw ? (JSON.parse(raw) as StorageValue<S>) : null;
      } catch {
        return null;
      }
    },
    setItem: (_n, v) => {
      const id = activeWorkspaceId();
      const text = JSON.stringify(v);
      if (text === last) return;
      try {
        localStorage.setItem(keyOf(id), text);
        last = text;
      } catch {
        onFull?.();
      }
    },
    removeItem: () => localStorage.removeItem(keyOf(activeWorkspaceId())),
  };
}

export const readWorkspaceState = (id: string): StorageValue<Record<string, unknown>> | null => {
  try {
    return JSON.parse(localStorage.getItem(keyOf(id)) ?? "null");
  } catch {
    return null;
  }
};
export const writeWorkspaceState = (id: string, v: StorageValue<unknown>) => localStorage.setItem(keyOf(id), JSON.stringify(v));

/** IndexedDB key for an uploaded file, kept apart per workspace. */
export const fileKeyFor = (table: string, ws = activeWorkspaceId()) => `ws:${ws}:file:${table}`;

const fileTables = (state: Record<string, unknown> | undefined): Table[] => ((state?.activeTables as Table[] | undefined) ?? []).filter((t) => t.fileKey);

export async function deleteWorkspaceData(id: string) {
  const s = readWorkspaceState(id);
  for (const t of fileTables(s?.state)) await idbDel(t.fileKey!).catch(() => undefined);
  localStorage.removeItem(keyOf(id));
}

export async function copyWorkspaceData(from: string, to: string) {
  const s = readWorkspaceState(from);
  if (!s) return;
  const state = structuredClone(s.state);
  for (const t of fileTables(state)) {
    const body = await idbGet(t.fileKey!);
    const key = fileKeyFor(t.name, to);
    if (body !== undefined) await idbSet(key, body);
    t.fileKey = key;
  }
  writeWorkspaceState(to, { ...s, state });
}

// ---------------- backup ----------------

const FORMAT = "dataloom-backup";
interface Backup {
  format: typeof FORMAT;
  version: 1;
  exportedAt: string;
  workspaces: { name: string; state: Record<string, unknown>; files: { table: string; encoding: "text" | "base64"; content: string }[] }[];
}

const toB64 = (b: ArrayBuffer) => {
  const u = new Uint8Array(b);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer;

/** Everything in the chosen workspaces, uploaded files included. Settings and API keys are never part of it. */
export async function exportBackup(ids: string[]): Promise<string> {
  const reg = readRegistry();
  const out: Backup = { format: FORMAT, version: 1, exportedAt: new Date().toISOString(), workspaces: [] };
  for (const w of reg.list.filter((x) => ids.includes(x.id))) {
    const s = readWorkspaceState(w.id);
    const state = s?.state ?? {};
    const files: Backup["workspaces"][number]["files"] = [];
    for (const t of fileTables(state)) {
      const body = await idbGet<string | ArrayBuffer>(t.fileKey!);
      if (body === undefined) continue;
      files.push(typeof body === "string" ? { table: t.name, encoding: "text", content: body } : { table: t.name, encoding: "base64", content: toB64(body) });
    }
    out.workspaces.push({ name: w.name, state, files });
  }
  return JSON.stringify(out);
}

export const looksLikeBackup = (text: string) => text.slice(0, 200).replace(/\s/g, "").startsWith(`{"format":"${FORMAT}"`);

/** Adds the backup's workspaces next to the existing ones. Nothing is overwritten. Returns the new entries. */
export async function importBackup(text: string): Promise<WorkspaceMeta[]> {
  let b: Backup;
  try {
    b = JSON.parse(text);
  } catch {
    throw new Error("This backup file is damaged: it isn't valid JSON.");
  }
  if (b.format !== FORMAT || !Array.isArray(b.workspaces)) throw new Error("This isn't a dataloom backup file.");
  if (b.version !== 1) throw new Error("This backup was made by a newer version of dataloom. Reload the app and try again.");
  const added: WorkspaceMeta[] = [];
  for (const w of b.workspaces) {
    const id = newWorkspaceId();
    const state = structuredClone(w.state ?? {});
    const tables = (Array.isArray(state.activeTables) ? state.activeTables : []) as Table[];
    for (const t of tables) if (t.fileKey) t.fileKey = fileKeyFor(t.name, id);
    try {
      for (const f of w.files ?? []) await idbSet(fileKeyFor(f.table, id), f.encoding === "base64" ? fromB64(f.content) : f.content);
      writeWorkspaceState(id, { state: { ...state, activeTables: tables }, version: 1 });
    } catch {
      await deleteWorkspaceData(id);
      throw new Error("The browser has no room left for this backup. Delete a workspace you don't need and try again.");
    }
    const reg = readRegistry();
    const names = new Set(reg.list.map((x) => x.name));
    let name = String(w.name || "Imported workspace").slice(0, 80);
    for (let k = 2; names.has(name); k++) name = `${String(w.name || "Imported workspace").slice(0, 76)} ${k}`;
    const meta = { id, name, createdAt: Date.now(), updatedAt: Date.now() };
    writeRegistry({ ...reg, list: [...reg.list, meta] });
    added.push(meta);
  }
  if (!added.length) throw new Error("This backup has no workspaces in it.");
  return added;
}
