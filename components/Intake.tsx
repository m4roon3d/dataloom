"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ANY_ACCEPT, bringIn } from "@/lib/intake";
import { readHeader } from "@/lib/sttm";
import { useRuntime, useWorkspace, useWorkspaces, type SheetAsk } from "@/lib/store";
import { guessHeader, sheetTable } from "@/lib/xlsx";
import { Badge, Button, cx, Dialog, Select, Segmented } from "./ui";

const INPUT = "dataloom-any-file";
/** Open the file picker that takes every kind of file dataloom reads. */
export const pickFiles = () => (document.getElementById(INPUT) as HTMLInputElement | null)?.click();

/** Ask for one file of a given kind. Resolves to null when the person changes their mind. */
export function chooseFile(accept: string): Promise<File | null> {
  return new Promise((done) => {
    const el = document.createElement("input");
    el.type = "file";
    el.accept = accept;
    el.className = "hidden";
    const end = (f: File | null) => (el.remove(), done(f));
    el.onchange = () => end(el.files?.[0] ?? null);
    el.oncancel = () => end(null);
    document.body.append(el);
    el.click();
  });
}

export default function Intake() {
  const router = useRouter();
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState("");
  const depth = useRef(0);
  const ws = useWorkspaces((s) => s.list.find((w) => w.id === s.activeId)?.name ?? "this workspace");

  const take = useCallback(
    async (files: File[]) => {
      for (const f of files) {
        setBusy(f.name);
        try {
          const to = await bringIn(f);
          if (to) router.push(to.href);
        } catch (e) {
          useRuntime.getState().toast(`${f.name}: ${e instanceof Error ? e.message : String(e)}`, "err");
        } finally {
          setBusy("");
        }
      }
    },
    [router],
  );

  useEffect(() => {
    const has = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    const enter = (e: DragEvent) => has(e) && (e.preventDefault(), depth.current++, setOver(true));
    const move = (e: DragEvent) => has(e) && e.preventDefault();
    const leave = (e: DragEvent) => has(e) && --depth.current <= 0 && ((depth.current = 0), setOver(false));
    const drop = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      depth.current = 0;
      setOver(false);
      take([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", move);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", move);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [take]);

  const ask = useRuntime((s) => s.sheetAsk);
  return (
    <>
      <input id={INPUT} type="file" multiple accept={ANY_ACCEPT} className="hidden" aria-hidden tabIndex={-1} onChange={(e) => (take([...(e.target.files ?? [])]), (e.target.value = ""))} />
      {over && (
        <div className="pointer-events-none fixed inset-3 z-[80] grid place-items-center rounded-xl border-2 border-dashed border-thread-400 bg-[rgb(var(--shade)/0.72)]">
          <div className="text-center">
            <p className="display text-xl text-[#f7f5ee]">Drop to add to {ws}</p>
            <p className="mt-2 text-sm text-[#f7f5ee]/75">Data files, Excel, EDI, PowerCenter XML, mapping sheets, DDL or a backup</p>
          </div>
        </div>
      )}
      {busy && !ask && (
        <div role="status" className="animate-rise fixed bottom-20 left-1/2 z-[70] max-w-[90vw] -translate-x-1/2 truncate rounded-md border border-ink-600 bg-ink-850 px-4 py-2.5 text-sm text-silk-200 md:bottom-6">
          Reading {busy}
        </div>
      )}
      {ask && <SheetDialog ask={ask} />}
      <ReportDialog />
    </>
  );
}

function SheetDialog({ ask }: { ask: SheetAsk }) {
  const usable = ask.sheets.map((s, i) => ({ s, i })).filter(({ s }) => s.rows.some((r) => r.some(Boolean)));
  const isMap = (i: number, h: number) => ask.allowMapping && !!readHeader((ask.sheets[i].rows[h] ?? []).map((c) => c?.v ?? ""));
  const first = usable.find(({ s, i }) => isMap(i, guessHeader(s.rows)))?.i ?? usable[0].i;
  const [sheet, setSheet] = useState(first);
  const [header, setHeader] = useState(() => guessHeader(ask.sheets[first].rows));
  const mapping = isMap(sheet, header);
  const [as, setAs] = useState<"data" | "mapping">(mapping ? "mapping" : "data");
  const rows = ask.sheets[sheet].rows;
  const t = sheetTable(ask.sheets[sheet], header);
  const pick = (i: number) => {
    const h = guessHeader(ask.sheets[i].rows);
    setSheet(i);
    setHeader(h);
    setAs(isMap(i, h) ? "mapping" : "data");
  };
  return (
    <Dialog
      size="lg"
      title="Choose what to read"
      subtitle={ask.fileName}
      onClose={() => ask.done(null)}
      footer={
        <>
          <Button onClick={() => ask.done(null)}>Cancel</Button>
          <Button variant="primary" disabled={!t.rows.length} onClick={() => ask.done({ sheet, header, as: mapping ? as : "data" })}>
            {mapping && as === "mapping" ? "Import mapping" : `Add ${t.rows.length.toLocaleString()} rows`}
          </Button>
        </>
      }
    >
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap gap-4">
          <label className="min-w-0 flex-1 basis-48">
            <span className="mb-1.5 block text-xs font-medium text-silk-300">Sheet</span>
            <Select label="Sheet" value={String(sheet)} onChange={(v) => pick(Number(v))} options={usable.map(({ s, i }) => ({ id: String(i), label: s.name }))} className="w-full" />
          </label>
          <label className="basis-40">
            <span className="mb-1.5 block text-xs font-medium text-silk-300">Headings are in row</span>
            <Select label="Heading row" value={String(header)} onChange={(v) => setHeader(Number(v))} options={rows.slice(0, 25).map((r, i) => ({ id: String(i), label: `${i + 1}${r.find(Boolean) ? `: ${r.find(Boolean)!.v.slice(0, 18)}` : ""}` }))} className="w-full" />
          </label>
        </div>
        {mapping && (
          <div>
            <Segmented label="Read the sheet as" value={as} onChange={setAs} items={[{ id: "mapping", label: "As a mapping" }, { id: "data", label: "As data" }]} />
            <p className="mt-2 text-sm text-silk-400">{as === "mapping" ? "This looks like a source-to-target sheet. It becomes a mapping you can check, edit and generate code from." : "The rows are added as a table, like any other data."}</p>
          </div>
        )}
        <div className="overflow-auto rounded-md border border-ink-700">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr>
                {t.columns.slice(0, 12).map((c) => (
                  <th key={c} className="border-b border-ink-700 bg-ink-850 px-3 py-2 font-medium whitespace-nowrap text-silk-200">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {t.rows.slice(0, 6).map((r, i) => (
                <tr key={i} className="border-b border-ink-800 last:border-0">
                  {r.slice(0, 12).map((v, k) => (
                    <td key={k} className="max-w-48 truncate px-3 py-1.5 whitespace-nowrap text-silk-400">
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {!t.rows.length && <p className="p-4 text-sm text-silk-500">There are no rows under this heading row. Pick another one.</p>}
        </div>
      </div>
    </Dialog>
  );
}

function ReportDialog() {
  const r = useRuntime((s) => s.report);
  const router = useRouter();
  const close = () => useRuntime.getState().set({ report: null });
  if (!r) return null;
  const first = r.items.find((x) => x.mappingId);
  const open = (id: string) => {
    useWorkspace.getState().setActiveMapping(id);
    close();
    router.push("/mapping/");
  };
  return (
    <Dialog
      size="lg"
      title={r.title}
      subtitle={r.intro}
      onClose={close}
      footer={
        first ? (
          <Button variant="primary" data-autofocus onClick={() => open(first.mappingId!)}>
            Open the mapping
          </Button>
        ) : (
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        )
      }
    >
      <div className="divide-y divide-ink-700">
        {r.items.length === 0 && <p className="p-5 text-sm text-silk-400">The tables are in the schema. This file held no mappings.</p>}
        {r.items.map((x, i) => (
          <section key={i} className="px-5 py-4">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <button disabled={!x.mappingId} onClick={() => x.mappingId && open(x.mappingId)} className="min-w-0 truncate font-mono text-sm text-silk-100 enabled:hover:text-thread-200">
                {x.title}
              </button>
              <span className={cx("text-xs", x.mapped === x.total ? "text-good-300" : "text-warn-300")}>
                {x.mapped} of {x.total} columns mapped
              </span>
            </div>
            {x.notes.length > 0 && (
              <ul className="mt-3 space-y-2">
                {x.notes.map((n, k) => (
                  <li key={k} className="flex gap-3 text-sm leading-relaxed">
                    <Badge tone={n.level === "skip" ? "rose" : "amber"} className="mt-0.5 h-fit">
                      {n.level === "skip" ? "Not mapped" : "Check"}
                    </Badge>
                    <span className="min-w-0 text-silk-300">
                      {n.column && <span className="font-mono text-xs text-silk-100">{n.column} </span>}
                      {n.text}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </Dialog>
  );
}
