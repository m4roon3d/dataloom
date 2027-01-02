"use client";
import { get as idbGet } from "idb-keyval";
import { useEffect, useRef } from "react";
import { dropTable, listDuckTables, loadFileTable, loadRows, runQuery } from "@/lib/duckdb";
import { useRuntime, useWorkspace } from "@/lib/store";
import { synthesize } from "@/lib/synth";

/** Keeps the in-browser DuckDB in step with the workspace's active tables. */
export default function DuckSync() {
  const dataVersion = useWorkspace((s) => s.dataVersion);
  const running = useRef(false);
  const again = useRef(false);

  useEffect(() => {
    const sync = async () => {
      if (running.current) {
        again.current = true;
        return;
      }
      running.current = true;
      const rt = useRuntime.getState();
      rt.set({ dbStatus: "loading", dbError: null });
      try {
        do {
          again.current = false;
          const ws = useWorkspace.getState();
          const version = ws.dataVersion;
          const tables = ws.activeTables;
          const synthTables = tables.filter((t) => t.source !== "file");
          const data = synthesize(synthTables);
          const existing = await listDuckTables();
          const wanted = new Set(tables.map((t) => t.name));
          for (const name of existing) if (!wanted.has(name) && !name.endsWith("__raw")) await dropTable(name);
          // one table that won't load must not take the others with it
          const failed: string[] = [];
          const attempt = (name: string, run: () => Promise<void>) => run().catch((e) => (console.warn(`${name}:`, e), failed.push(name)));
          for (const t of synthTables)
            await attempt(t.name, async () => {
              const rows = data[t.name] ?? [];
              await loadRows(t, rows);
              useWorkspace.getState().setTableRowCount(t.name, rows.length, rows.slice(0, 5));
            });
          for (const t of tables.filter((x) => x.source === "file"))
            await attempt(t.name, async () => {
              const text = t.fileKey ? await idbGet<string | ArrayBuffer>(t.fileKey) : undefined;
              if (!text) return;
              await loadFileTable(t.name, text, t.fileFormat ?? "csv", t.fileTypes);
              const c = await runQuery(`SELECT COUNT(*) AS n FROM "${t.name}"`);
              const s = await runQuery(`SELECT * FROM "${t.name}" LIMIT 5`);
              useWorkspace.getState().setTableRowCount(t.name, Number(c.rows[0].n), s.rows);
            });
          if (failed.length) useRuntime.getState().toast(`${failed.join(", ")} could not be loaded. The other tables are ready.`, "err");
          useRuntime.getState().set({ loadedVersion: version });
        } while (again.current);
        useRuntime.getState().set({ dbStatus: "ready" });
      } catch (e) {
        console.error(e);
        useRuntime.getState().set({ dbStatus: "error", dbError: e instanceof Error ? e.message : String(e) });
      } finally {
        running.current = false;
      }
    };
    sync();
  }, [dataVersion]);
  return null;
}
