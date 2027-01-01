"use client";
import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { pickFiles } from "@/components/Intake";
import ResultTable from "@/components/ResultTable";
import { Button, cx, Empty, fieldClass, Menu, Notice, Page, Tabs } from "@/components/ui";
import { codeText, ediTables, elementName, parseX12, sampleEdi, segmentName, SET_NAMES, type EdiFile, type EdiTable, type TxnSet } from "@/lib/edi";
import { registerEdiTables } from "@/lib/intake";
import { useRuntime, useWorkspace } from "@/lib/store";

const SAMPLES = [
  { id: "204", label: "204 load tenders", hint: "12 tenders with pickup and delivery stops" },
  { id: "990", label: "990 responses", hint: "The carriers' answers, two of them declined" },
  { id: "214", label: "214 status messages", hint: "240 messages with the usual carrier mistakes" },
  { id: "210", label: "210 invoices", hint: "10 freight invoices, one that doesn't add up" },
] as const;

type Open = { name: string; file: EdiFile; tables: EdiTable[] };
// kept between visits, so switching pages doesn't lose the open file
let last: Open | null = null;

export default function EdiModule() {
  const router = useRouter();
  const handed = useRuntime((s) => s.ediText);
  const ready = useRuntime((s) => s.dbStatus === "ready");
  const inWs = useWorkspace((s) => s.activeTables);
  const toast = useRuntime((s) => s.toast);
  const [open, setOpenState] = useState<Open | null>(last);
  const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<"tables" | "messages" | "checks">("tables");
  const [table, setTable] = useState(0);
  const [txn, setTxn] = useState(0);
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);

  const read = (name: string, text: string) => {
    try {
      const file = parseX12(text);
      const o = { name, file, tables: ediTables([file]) };
      last = o;
      setOpenState(o);
      setErr(null);
      setTable(0);
      setTxn(0);
      setView("tables");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    if (!handed) return;
    useRuntime.getState().set({ ediText: null });
    read(handed.name, handed.text);
  }, [handed]);

  const samples = (trigger: React.ReactNode, cls: string) => <Menu label="Open a sample" align="right" width="w-72" items={SAMPLES.map((s) => ({ id: s.id, label: s.label, hint: s.hint, run: () => read(`Sample ${s.id}`, sampleEdi(s.id)) }))} trigger={trigger} buttonClass={cls} />;

  if (!open)
    return (
      <Page className="max-w-3xl">
        <div className="pt-4 md:pt-10">
          <h2 className="display text-lg text-silk-100">Read an X12 file</h2>
          <p className="mt-2 max-w-[62ch] text-sm leading-relaxed text-silk-400">Load tenders (204), responses (990), status messages (214) and freight invoices (210) become flat tables with readable columns. The envelope is checked on the way in, and nothing leaves your browser.</p>
          {err && <Notice tone="rose" className="mt-5">{err}</Notice>}
          <div className="mt-6 flex flex-wrap gap-2">
            <Button variant="primary" onClick={pickFiles}>
              Choose a file
            </Button>
            {samples(<>Open a sample <ChevronDown className="size-4" /></>, "inline-flex h-9 items-center gap-2 rounded-md border border-ink-600 px-3.5 text-sm font-medium text-silk-200 transition-colors hover:border-silk-600 hover:bg-ink-800 pointer-coarse:h-11")}
          </div>
          <label className="mt-8 block">
            <span className="mb-1.5 block text-xs font-medium text-silk-300">Or paste the message</span>
            <textarea rows={7} spellCheck={false} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="ISA*00*          *00*          *02*SWFT           *ZZ*…" className={cx(fieldClass, "h-auto py-2.5 font-mono text-xs leading-relaxed pointer-coarse:h-auto")} />
          </label>
          <Button className="mt-3" disabled={!paste.trim()} onClick={() => read("Pasted message", paste)}>
            Read it
          </Button>
        </div>
      </Page>
    );

  const { file, tables } = open;
  const t = tables[Math.min(table, tables.length - 1)];
  const errors = file.issues.filter((i) => i.level === "error").length;
  const main = tables.filter((x) => x.name !== "edi_segments");
  const added = main.length > 0 && main.every((x) => inWs.some((w) => w.name === x.name && w.origin === "edi"));
  const types = [...new Set(file.sets.map((s) => s.type))];
  const senders = [...new Set(file.interchanges.map((i) => i.sender))];
  const add = async (ts: EdiTable[]) => {
    setBusy(true);
    try {
      const names = await registerEdiTables(ts);
      toast(`Added ${names.join(" and ")} to the workspace`, "ok", { label: "Map it", run: () => router.push("/mapping/") });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-3 border-b border-ink-700 px-4 py-3 md:px-6">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="display truncate text-lg text-silk-100">{open.name}</h2>
          <p className="truncate text-xs text-silk-500">
            {types.map((x) => `${file.sets.filter((s) => s.type === x).length.toLocaleString()} × ${x} ${(SET_NAMES[x] ?? "transaction").toLowerCase()}`).join(", ")}
            {senders.length > 0 && `, from ${senders[0]}${senders.length > 1 ? ` and ${senders.length - 1} more` : ""}`}
            {file.interchanges.some((i) => i.test) && ", marked as test"}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={() => ((last = null), setOpenState(null), setPaste(""))}>
            Close
          </Button>
          {samples(<>Samples <ChevronDown className="size-4" /></>, "inline-flex h-9 items-center gap-2 rounded-md border border-ink-600 px-3.5 text-sm font-medium text-silk-200 transition-colors hover:border-silk-600 hover:bg-ink-800 pointer-coarse:h-11")}
          <Button variant="primary" loading={busy} disabled={!ready || !main.length} onClick={() => add(main)}>
            {added ? "Replace in workspace" : main.length > 1 ? `Add ${main.length} tables` : "Add the table"}
          </Button>
        </div>
      </header>
      <div className="flex shrink-0 items-center border-b border-ink-700 px-2 md:px-4">
        <Tabs label="EDI view" value={view} onChange={setView} items={[{ id: "tables", label: "Tables" }, { id: "messages", label: "Messages" }, { id: "checks", label: file.issues.length ? `Checks, ${file.issues.length}` : "Checks" }]} />
      </div>
      {view === "tables" && t && (
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <nav aria-label="Tables in this file" className="flex shrink-0 gap-1 overflow-x-auto border-b border-ink-700 p-2 md:w-60 md:flex-col md:overflow-auto md:border-r md:border-b-0 md:p-3">
            {tables.map((x, i) => (
              <button key={x.name} type="button" aria-pressed={i === table} onClick={() => setTable(i)} className={cx("shrink-0 rounded-md px-3 py-2 text-left transition-colors", i === table ? "bg-ink-800" : "hover:bg-ink-800/60")}>
                <span className={cx("block font-mono text-xs", i === table ? "text-silk-100" : "text-silk-300")}>{x.name}</span>
                <span className="block text-2xs text-silk-500">{x.rows.length.toLocaleString()} rows</span>
              </button>
            ))}
          </nav>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <p className="flex shrink-0 flex-wrap items-center gap-x-3 px-4 py-2.5 text-sm text-silk-400 md:px-5">
              {t.description}.
              {t.name === "edi_segments" && (
                <button type="button" onClick={() => add([t])} className="rounded-sm text-thread-300 hover:text-thread-200">
                  Add this one too
                </button>
              )}
            </p>
            <ResultTable columns={t.columns.map((c) => c.name)} rows={t.rows} maxRows={200} className="min-h-0 flex-1 border-t border-ink-700" />
          </div>
        </div>
      )}
      {view === "messages" && <Messages sets={file.sets} at={txn} pick={setTxn} sep={file.separators.element} />}
      {view === "checks" && (
        <div className="min-h-0 flex-1 overflow-auto px-4 py-5 md:px-6">
          <p className={cx("display text-base", errors ? "text-bad-300" : file.issues.length ? "text-warn-300" : "text-good-300")}>{errors ? `${errors} problem${errors === 1 ? "" : "s"} in the envelope` : file.issues.length ? "The envelope is sound, with points to review" : "The envelope is sound"}</p>
          <p className="mt-1.5 max-w-[64ch] text-sm leading-relaxed text-silk-400">
            {file.segments.length.toLocaleString()} segments in {file.interchanges.length.toLocaleString()} interchange{file.interchanges.length === 1 ? "" : "s"}. Segment counts, control numbers and group totals were compared with what the file says about itself.
          </p>
          {file.issues.length > 0 && (
            <ul className="mt-5 max-w-3xl border-t border-ink-700">
              {file.issues.map((i, k) => (
                <li key={k} className="flex items-baseline gap-3 border-b border-ink-700 py-2.5 text-sm text-silk-300">
                  <span aria-hidden className={cx("size-1.5 shrink-0 -translate-y-px rounded-full", i.level === "error" ? "bg-bad-400" : "bg-warn-400")} />
                  <span className="min-w-0">{i.text}</span>
                  {i.line && <span className="ml-auto shrink-0 text-xs text-silk-500">segment {i.line}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function Messages({ sets, at, pick, sep }: { sets: TxnSet[]; at: number; pick: (i: number) => void; sep: string }) {
  const [q, setQ] = useState("");
  const [seg, setSeg] = useState<number | null>(null);
  const cur = sets[at];
  const idOf = (s: TxnSet) => {
    const b = s.segments.find((x) => ["B2", "B10", "B1", "B3"].includes(x.id));
    return b ? (b.id === "B2" ? b.el[3] : b.id === "B3" ? b.el[1] : b.el[1]) : "";
  };
  const shown = useMemo(() => sets.map((s, i) => ({ s, i })).filter(({ s }) => !q || s.segments.some((x) => x.el.some((e) => e.toLowerCase().includes(q.toLowerCase())))), [sets, q]);
  useEffect(() => setSeg(null), [at]);
  if (!cur) return <Empty title="No transactions in this file" />;
  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <div className="flex shrink-0 flex-col border-b border-ink-700 md:w-64 md:border-r md:border-b-0">
        <div className="p-3">
          <input aria-label="Find a message" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an ID, city, reference…" className={fieldClass} />
        </div>
        <div className="flex min-h-0 flex-1 gap-1 overflow-auto px-2 pb-2 md:flex-col">
          {shown.slice(0, 300).map(({ s, i }) => (
            <button key={i} type="button" aria-pressed={i === at} onClick={() => pick(i)} className={cx("flex shrink-0 items-baseline gap-3 rounded-md px-3 py-1.5 text-left text-xs transition-colors", i === at ? "bg-ink-800 text-silk-100" : "text-silk-400 hover:bg-ink-800/60")}>
              <span className="text-silk-500">{s.type}</span>
              <span className="truncate font-mono">{idOf(s) || s.control}</span>
            </button>
          ))}
          {!shown.length && <p className="px-3 py-2 text-sm text-silk-500">No message has “{q}”.</p>}
        </div>
      </div>
      <ol className="min-h-0 min-w-0 flex-1 overflow-auto py-2">
        {cur.segments.map((s, i) => (
          <li key={i}>
            <button type="button" aria-expanded={seg === i} onClick={() => setSeg(seg === i ? null : i)} className={cx("flex w-full flex-wrap items-baseline gap-x-4 gap-y-0.5 px-4 py-1.5 text-left transition-colors hover:bg-ink-800/60 md:px-5", seg === i && "bg-ink-800/60")}>
              <span className="w-10 shrink-0 font-mono text-[13px] text-thread-300">{s.id}</span>
              <span className="w-44 shrink-0 truncate text-xs text-silk-500 max-sm:hidden">{segmentName(s.id)}</span>
              <span className="min-w-0 flex-1 basis-60 font-mono text-xs break-all text-silk-300">
                {s.el.map((e, k) => (
                  <span key={k}>
                    <span className="text-silk-600">{sep}</span>
                    {e}
                  </span>
                ))}
              </span>
            </button>
            {seg === i && (
              <dl className="grid gap-x-8 border-y border-ink-700 bg-ink-900 px-4 py-2 sm:grid-cols-2 md:px-5 xl:grid-cols-3">
                {s.el.map((e, k) =>
                  e.trim() ? (
                    <div key={k} className="flex items-baseline gap-3 py-1.5 text-sm">
                      <dt className="min-w-0 flex-1 text-silk-500">{elementName(s.id, k)}</dt>
                      <dd className="text-right text-silk-100">
                        <span className="font-mono text-xs">{e.trim()}</span>
                        {codeText(s.id, k, e.trim().toUpperCase()) && <span className="block text-xs text-silk-400">{codeText(s.id, k, e.trim().toUpperCase())}</span>}
                      </dd>
                    </div>
                  ) : null,
                )}
              </dl>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
