"use client";
import { Copy, Download, Trash2, Upload } from "lucide-react";
import { useState } from "react";
import { useRuntime, useSettings, useWorkspace, useWorkspaces } from "@/lib/store";
import type { Mapping } from "@/lib/mapping";
import type { Table } from "@/lib/types";
import { exportBackup, readWorkspaceState } from "@/lib/workspaces";
import { Swatch } from "./Cloth";
import { pickFiles } from "./Intake";
import { download } from "./ResultTable";
import { Button, cx, Dialog, IconButton } from "./ui";

const stamp = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};

export default function WorkspacesDialog() {
  const open = useSettings((s) => s.workspacesOpen);
  const set = useSettings((s) => s.set);
  const { list, activeId } = useWorkspaces();
  const live = useWorkspace((s) => s.activeTables);
  const liveMaps = useWorkspace((s) => s.savedMappings);
  const [busy, setBusy] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const toast = useRuntime((s) => s.toast);
  const close = () => (set({ workspacesOpen: false }), setAsking(null));
  const backup = async (ids: string[], name: string) => {
    setBusy(name);
    try {
      const text = await exportBackup(ids);
      download(`${name.replace(/[^\w -]+/g, "").trim().replace(/\s+/g, "-") || "dataloom"}-${stamp()}.dataloom`, text, "application/json");
      toast("Backup saved to your downloads");
    } catch (e) {
      toast(`The backup failed: ${e instanceof Error ? e.message : e}`, "err");
    } finally {
      setBusy("");
    }
  };
  if (!open) return null;
  return (
    <Dialog
      size="lg"
      title="Workspaces"
      subtitle="Each one keeps its own tables, files, mappings, pipelines and saved code in this browser."
      onClose={close}
      footer={
        <>
          <Button onClick={() => (close(), pickFiles())}>
            <Upload className="size-4" /> Restore a backup
          </Button>
          <Button variant="primary" loading={busy === "All workspaces"} onClick={() => backup(list.map((w) => w.id), "All workspaces")}>
            Back up {list.length === 1 ? "to a file" : `all ${list.length}`}
          </Button>
        </>
      }
    >
      <ul className="divide-y divide-ink-700">
        {list.map((w) => {
          const st = w.id === activeId ? null : readWorkspaceState(w.id)?.state;
          const tables = w.id === activeId ? live : ((st?.activeTables as Table[]) ?? []);
          const maps = w.id === activeId ? liveMaps : ((st?.savedMappings as Mapping[]) ?? []);
          return (
            <li key={w.id} className="px-5 py-3.5">
              <div className="flex items-center gap-3.5">
                <Swatch tables={tables} mappings={maps} size={40} />
                <div className="min-w-0 flex-1">
                  <input
                    aria-label="Workspace name"
                    defaultValue={w.name}
                    onBlur={(e) => e.target.value.trim() && e.target.value !== w.name && useWorkspaces.getState().rename(w.id, e.target.value.trim())}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    className="w-full truncate rounded-sm bg-transparent text-sm font-semibold text-silk-100"
                  />
                  <p className="truncate text-xs text-silk-500">
                    {tables.length} {tables.length === 1 ? "table" : "tables"}, {maps.length} {maps.length === 1 ? "mapping" : "mappings"}{w.id === activeId && ". Open now."}
                  </p>
                </div>
                {w.id !== activeId && (
                  <Button size="sm" onClick={() => (useWorkspaces.getState().open(w.id), close())}>
                    Open
                  </Button>
                )}
                <div className="flex">
                  <IconButton label={`Back up ${w.name}`} disabled={!!busy} onClick={() => backup([w.id], w.name)}>
                    <Download className="size-4" />
                  </IconButton>
                  <IconButton label={`Duplicate ${w.name}`} className="max-sm:hidden" onClick={() => useWorkspaces.getState().duplicate(w.id).then(() => (toast("Duplicated. You're in the copy."), close()))}>
                    <Copy className="size-4" />
                  </IconButton>
                  <IconButton label={`Delete ${w.name}`} onClick={() => setAsking(asking === w.id ? null : w.id)}>
                    <Trash2 className="size-4" />
                  </IconButton>
                </div>
              </div>
              {asking === w.id && (
                <div className={cx("mt-3 flex flex-wrap items-center gap-2 border-l-2 border-bad-400 bg-ink-850 py-2 pr-2 pl-3.5 text-sm text-silk-200")}>
                  <span className="min-w-0 flex-1 basis-60">Delete {w.name} with its tables, files and mappings? This can&apos;t be undone.</span>
                  <Button size="sm" variant="ghost" onClick={() => setAsking(null)}>
                    Keep it
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => useWorkspaces.getState().remove(w.id).then(() => (setAsking(null), toast(`Deleted ${w.name}`, "info")))}>
                    Delete
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="border-t border-ink-700 px-5 py-4 text-sm leading-relaxed text-silk-400">A backup is one file with everything in it, uploaded data included. Restoring adds its workspaces next to the ones you have and never replaces any. Your AI key is not part of a backup.</p>
    </Dialog>
  );
}
