"use client";
import { ArrowUpRight, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Cloth } from "@/components/Cloth";
import { pickFiles } from "@/components/Intake";
import { Button, cx, Page } from "@/components/ui";
import { context } from "@/lib/mapping";
import { loadLogisticsDemo } from "@/lib/intake";
import { LOAD_LABEL, SCHEDULES } from "@/lib/pipeline";
import { SAMPLE_SCHEMAS } from "@/lib/samples";
import { hasOwnWork, openSample, useRuntime, useSettings, useWorkspace, useWorkspaces } from "@/lib/store";
import { DIALECTS } from "@/lib/types";

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const count = (n: number, one: string, many = `${one}s`) => `${WORDS[n] ?? n.toLocaleString()} ${n === 1 ? one : many}`;
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

const ACCEPTS: [string, string][] = [
  ["CSV, JSON, Parquet, Excel", "Added as a table and profiled"],
  ["X12 EDI", "204, 210, 214 and 990 become tables"],
  ["PowerCenter XML", "Mappings rebuilt with their logic in SQL"],
  ["Mapping sheet", "Excel or CSV, turned into a working mapping"],
  ["CREATE TABLE script", "Drawn as a schema"],
  ["dataloom backup", "Workspaces restored next to yours"],
];

export default function HomeModule() {
  const router = useRouter();
  const ws = useWorkspaces((s) => s.list.find((w) => w.id === s.activeId));
  const s = useWorkspace();
  const ready = useRuntime((r) => r.dbStatus === "ready");
  const [busy, setBusy] = useState(false);
  const own = hasOwnWork(s);
  const rels = s.activeTables.reduce((n, t) => n + t.columns.filter((c) => c.fk).length, 0);
  const dialect = DIALECTS.find((d) => d.id === s.activeDialect)!.label;
  const parts = [s.activeTables.length && count(s.activeTables.length, "table"), rels && count(rels, "relationship"), s.savedMappings.length && count(s.savedMappings.length, "mapping"), s.savedPipelines.length && count(s.savedPipelines.length, "pipeline")].filter(Boolean) as string[];
  const line = parts.length ? list(parts) : "";

  const demo = async () => {
    setBusy(true);
    try {
      await loadLogisticsDemo();
      useRuntime.getState().toast("The logistics demo is loaded: 240 carrier messages, two mappings and a pipeline");
      router.push("/mapping/");
    } catch (e) {
      useRuntime.getState().toast(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setBusy(false);
    }
  };
  const open = (href: string, before: () => void) => () => (before(), router.push(href));

  return (
    <Page className="gap-0 md:py-8">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <button type="button" title="Rename or back up" onClick={() => useSettings.getState().set({ workspacesOpen: true })} className="display block max-w-full truncate rounded-sm text-left text-xl text-silk-100 md:text-2xl">
            {ws?.name}
          </button>
          <p className="mt-1.5 max-w-[90ch] text-sm text-pretty text-silk-400">{line ? `${line[0].toUpperCase()}${line.slice(1)}, written for ${dialect}.` : "An empty workspace. Add a file to start, or open one of the samples below."}</p>
        </div>
        <Button variant="primary" onClick={pickFiles} className="md:hidden">
          <Plus className="size-4" /> Add a file
        </Button>
      </div>

      <Cloth tables={s.activeTables} mappings={s.savedMappings} height={188} className="mt-6" onPick={(t) => (s.setSelectedTable(t), router.push("/schema/"))} />

      <div className="mt-10 grid gap-x-14 gap-y-12 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <section>
          {s.savedMappings.length + s.savedPipelines.length > 0 ? (
            <>
              <h2 className="display text-base text-silk-100">Carry on</h2>
              <ul className="mt-3 border-t border-ink-700">
                {s.savedPipelines.slice(0, 3).map((p) => (
                  <Row key={p.id} onClick={open("/pipelines/", () => s.setActivePipeline(p.id))} title={p.name} detail={`Pipeline with ${count(p.steps.length, "step")}. ${SCHEDULES.find((x) => x.id === p.schedule)?.label ?? p.schedule}.`} />
                ))}
                {s.savedMappings.slice(0, 5).map((m) => {
                  const ctx = context(m, s.activeTables, s.activeDialect);
                  const done = ctx ? ctx.target.columns.filter((c) => m.rows.some((r) => r.target === c.name && (r.source || r.arg))).length : 0;
                  return <Row key={m.id} onClick={open("/mapping/", () => s.setActiveMapping(m.id))} title={m.name} detail={ctx ? `${done} of ${ctx.target.columns.length} columns mapped. ${LOAD_LABEL(m, ctx.target.columns)}.` : `Waiting for ${m.driver} and ${m.target}`} warn={!ctx || done < ctx.target.columns.length} />;
                })}
              </ul>
            </>
          ) : (
            <>
              <h2 className="display text-base text-silk-100">See it work</h2>
              <p className="mt-2 max-w-[58ch] text-sm leading-relaxed text-silk-400">The logistics demo reads 240 raw carrier status messages, maps them into a TMS schema in two linked loads, and sets up a pipeline that runs and checks both. All of it is invented data.</p>
              <div className="mt-5">
                <Button variant="primary" onClick={demo} loading={busy} disabled={!ready && !busy}>
                  Open the logistics demo
                </Button>
              </div>
            </>
          )}
          <h2 className="display mt-10 text-base text-silk-100">{own ? "Other schemas to explore" : "Or start from a schema"}</h2>
          <ul className="mt-3 border-t border-ink-700">
            {SAMPLE_SCHEMAS.map((x) => (
              <Row
                key={x.id}
                onClick={() => {
                  useRuntime.getState().toast(openSample(x.id), "info");
                  router.push("/schema/");
                }}
                title={x.name}
                detail={x.description}
                current={!own && s.activeSampleId === x.id}
              />
            ))}
          </ul>
        </section>
        <section>
          <h2 className="display text-base text-silk-100">What you can add</h2>
          <p className="mt-2 max-w-[52ch] text-sm leading-relaxed text-silk-400">Drop a file anywhere in the app. dataloom works out what it is and puts it in the right place. Files stay in this browser.</p>
          <dl className="mt-3 border-t border-ink-700">
            {ACCEPTS.map(([k, v]) => (
              <div key={k} className="flex flex-col gap-x-6 border-b border-ink-700 py-3 sm:flex-row sm:items-baseline">
                <dt className="shrink-0 text-sm font-medium text-silk-100 sm:w-48">{k}</dt>
                <dd className="text-sm text-silk-400">{v}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Button onClick={pickFiles}>
              <Plus className="size-4" /> Choose a file
            </Button>
            <Link href="/edi/" className="rounded-sm text-sm text-silk-400 hover:text-silk-100">
              No EDI to hand? Try the samples in the EDI reader
            </Link>
          </div>
        </section>
      </div>
    </Page>
  );
}

function Row({ title, detail, onClick, warn, current }: { title: string; detail: string; onClick: () => void; warn?: boolean; current?: boolean }) {
  return (
    <li className="border-b border-ink-700">
      <button type="button" onClick={onClick} className="group flex w-full items-start gap-4 py-3 text-left">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-silk-100 group-hover:text-thread-200">{title}</span>
          <span className={cx("mt-0.5 block text-sm", warn ? "text-warn-300" : "text-silk-500")}>{detail}</span>
        </span>
        {current ? <span className="mt-0.5 shrink-0 text-xs text-silk-500">Open now</span> : <ArrowUpRight className="mt-1 size-4 shrink-0 text-silk-600 transition-colors group-hover:text-thread-300" />}
      </button>
    </li>
  );
}
