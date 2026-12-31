"use client";
import { BookmarkPlus, Check, Copy, Download, FlaskConical } from "lucide-react";
import { useMemo, useState } from "react";
import CodeEditor from "@/components/CodeEditor";
import { download } from "@/components/ResultTable";
import { Badge, Button, Panel, Tabs } from "@/components/ui";
import { buildTestPack } from "@/lib/contracts";
import type { Profile } from "@/lib/profile";
import { uid, useRuntime, useWorkspace } from "@/lib/store";

type View = "schema" | "contract" | "singular";

export default function TestsPanel({ profile }: { profile: Profile }) {
  const tables = useWorkspace((s) => s.activeTables);
  const dialect = useWorkspace((s) => s.activeDialect);
  const table = tables.find((t) => t.name === profile.table);
  const pack = useMemo(() => buildTestPack(profile, table), [profile, table]);
  const [view, setView] = useState<View>("schema");
  const [single, setSingle] = useState(0);
  const [copied, setCopied] = useState(false);
  const file =
    view === "schema"
      ? { name: `models/${profile.table}.yml`, content: pack.schemaYml, lang: "yaml" as const }
      : view === "contract"
        ? { name: `${profile.table}.datacontract.yaml`, content: pack.contractYml, lang: "yaml" as const }
        : pack.singular[single]
          ? { name: pack.singular[single].name, content: pack.singular[single].content, lang: "sql" as const }
          : null;

  const save = () => {
    useWorkspace.getState().saveSnippet({
      id: uid(),
      title: `Tests for ${profile.table}`,
      kind: "dbt",
      dialect,
      files: [
        { name: `models/${profile.table}.yml`, language: "yaml", content: pack.schemaYml },
        { name: `${profile.table}.datacontract.yaml`, language: "yaml", content: pack.contractYml },
        ...pack.singular,
      ],
      createdAt: Date.now(),
      sources: [profile.table],
    });
    useRuntime.getState().toast("Saved to the SQL Lab library");
  };

  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          dbt tests<span className="-ml-1.5 hidden sm:inline"> and data contract</span>
          <Badge tone="cyan">{pack.counts.tests} tests</Badge>
          {pack.counts.failing > 0 && <Badge tone="amber">{pack.counts.failing} would fail today</Badge>}
        </span>
      }
      icon={<FlaskConical className="size-4" />}
      bodyClass="flex flex-col"
      actions={
        <Button size="sm" variant="ghost" onClick={save} title="Save all files to the SQL Lab library">
          <BookmarkPlus className="size-3.5" /> <span className="hidden sm:inline">Save</span>
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 px-3 py-2">
        <div className="overflow-x-auto">
          <Tabs
            size="sm"
            value={view}
            onChange={setView}
            items={[
              { id: "schema", label: "schema.yml" },
              { id: "contract", label: "Data contract" },
              { id: "singular", label: `Singular tests (${pack.counts.singular})` },
            ]}
          />
        </div>
        {file && (
          <div className="ml-auto flex gap-1.5">
            <Button size="sm" onClick={() => (navigator.clipboard.writeText(file.content), setCopied(true), setTimeout(() => setCopied(false), 1500))}>
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy"}
            </Button>
            <Button size="sm" onClick={() => download(file.name.split("/").pop()!, file.content, "text/yaml")}>
              <Download className="size-3.5" /> Download
            </Button>
          </div>
        )}
      </div>
      {view === "singular" && pack.singular.length > 1 && (
        <div className="flex flex-wrap gap-1.5 border-b border-ink-700 px-3 py-2">
          {pack.singular.map((f, i) => (
            <button key={f.name} onClick={() => setSingle(i)} className={i === single ? "rounded-md bg-cyan-400/10 px-2 py-1 font-mono text-[10.5px] text-cyan-300" : "rounded-md px-2 py-1 font-mono text-[10.5px] text-zinc-400 hover:text-zinc-200"}>
              {f.name.replace(/^tests\//, "")}
            </button>
          ))}
        </div>
      )}
      <p className="border-b border-ink-700 px-3 py-2 text-[11px] leading-relaxed text-zinc-500">
        {view === "schema" && "Column tests from what the data shows: keys, required columns, code lists, ranges and foreign keys. Lines marked “currently failing” point at today's anomalies. Range and duplicate-row tests use the dbt_utils package."}
        {view === "contract" && "A draft contract in the datacontract.com format: types, required fields, keys, allowed values and a volume check. Fill in the owner and terms before you share it."}
        {view === "singular" && "Each finding's query as a dbt singular test. dbt fails the test when the query returns rows."}
      </p>
      <div className="min-h-[320px] flex-1 overflow-auto">
        {file ? <CodeEditor value={file.content} readOnly language={file.lang} /> : <p className="p-4 text-xs text-zinc-500">No findings need a singular test. The column tests in schema.yml cover this dataset.</p>}
      </div>
    </Panel>
  );
}
