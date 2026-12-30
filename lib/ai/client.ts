"use client";
import { useSettings, type AiTarget } from "../store";
import type { CodeFile, Dialect, Table } from "../types";
import { DIALECTS } from "../types";
import { buildIR } from "./ir";
import { neededJoins, renderDbt, renderDDL, renderPySpark, renderSQL } from "./render";

export interface GenerateResult {
  files: CodeFile[];
  notes: string[];
  sources: string[];
  mode: "demo" | "live";
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

const IS_STATIC = process.env.NEXT_PUBLIC_STATIC_EXPORT === "1";

export class AiError extends Error {
  constructor(public status: number, detail: string) {
    super(`AI endpoint returned ${status}: ${detail}`);
  }
}

/** Pull the human-readable message out of OpenAI- or Gemini-style error bodies. */
function readError(text: string): string {
  try {
    let j = JSON.parse(text);
    if (Array.isArray(j)) j = j[0];
    const m = j?.error?.message ?? j?.message ?? j?.error;
    if (typeof m === "string") return m;
  } catch {
    /* not JSON */
  }
  return text.slice(0, 300);
}

/** Models the configured endpoint offers (OpenAI-compatible GET /models), chat models first. */
export async function listModels(): Promise<string[]> {
  const s = useSettings.getState();
  const res = await fetch(`${s.baseUrl.replace(/\/+$/, "")}/models`, { headers: s.apiKey ? { authorization: `Bearer ${s.apiKey}` } : {} });
  const text = await res.text();
  if (!res.ok) throw new AiError(res.status, readError(text));
  const json = JSON.parse(text);
  const ids: string[] = (json.data ?? json.models ?? []).map((m: { id?: string; name?: string }) => String(m.id ?? m.name ?? "").replace(/^models\//, "")).filter(Boolean);
  const skip = /embed|tts|image|imagen|veo|audio|aqa|learnlm|robotics|live|computer-use|transcribe|whisper|dall-e|moderation|search|realtime|guard|lyria|native/i;
  const chatIds = ids.filter((id) => !skip.test(id));
  const rank = (id: string) => (/flash/.test(id) && !/lite|preview|exp/.test(id) ? 0 : /mini|flash|haiku|small/.test(id) ? 1 : 2);
  return [...new Set(chatIds)].sort((a, b) => rank(a) - rank(b) || b.localeCompare(a, undefined, { numeric: true }));
}

export function schemaContext(tables: Table[], maxRows = 2): string {
  return tables
    .map((t) => {
      const cols = t.columns.map((c) => `  ${c.name} ${c.type}${c.pk ? " PK" : ""}${c.fk ? ` FK→${c.fk.table}.${c.fk.column}` : ""}${c.comment ? ` -- ${c.comment}` : ""}`).join("\n");
      const rows = t.sampleRows.slice(0, maxRows).map((r) => "  " + JSON.stringify(r)).join("\n");
      return `TABLE ${t.name}${t.rowCount ? ` (${t.rowCount} rows)` : ""}\n${cols}${rows ? `\n  sample rows:\n${rows}` : ""}`;
    })
    .join("\n\n");
}

/** Send a chat completion to the user's OpenAI-compatible endpoint (directly, or via /api/ai when self-hosted). */
export async function chat(messages: ChatMessage[], opts: { temperature?: number } = {}): Promise<string> {
  const s = useSettings.getState();
  const body = { model: s.model, messages, temperature: opts.temperature ?? 0.2 };
  let res: Response;
  if (s.useServerRoute && !IS_STATIC) {
    res = await fetch(`${process.env.NEXT_PUBLIC_BASE_PATH || ""}/api/ai`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, baseUrl: s.baseUrl, apiKey: s.apiKey }),
    });
  } else {
    if (!s.apiKey && !/localhost|127\.0\.0\.1/.test(s.baseUrl)) throw new Error("Add an API key in Settings, or switch back to Demo mode.");
    res = await fetch(`${s.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(s.apiKey ? { authorization: `Bearer ${s.apiKey}` } : {}) },
      body: JSON.stringify(body),
    });
  }
  const text = await res.text();
  if (!res.ok) throw new AiError(res.status, readError(text));
  const json = JSON.parse(text);
  const content = json.choices?.[0]?.message?.content ?? json.content ?? "";
  if (!content) throw new Error("The AI endpoint returned an empty answer.");
  return content;
}

function extractBlocks(text: string): { lang: string; code: string }[] {
  const out: { lang: string; code: string }[] = [];
  for (const m of text.matchAll(/```([\w-]*)[^\n]*\n([\s\S]*?)```/g)) out.push({ lang: m[1].toLowerCase(), code: m[2].trimEnd() + "\n" });
  if (!out.length && text.trim()) out.push({ lang: "", code: text.trim() + "\n" });
  return out;
}

const TARGET_SPEC: Record<AiTarget, string> = {
  sql: "a single SQL query. Return one ```sql block.",
  dbt: "a dbt model. Return a ```sql block for models/marts/<name>.sql (with a config() block, using source()/ref()) and a ```yaml block for schema.yml with sources, column descriptions and tests (unique, not_null, relationships, accepted_values).",
  pyspark: "a PySpark ETL job (extract with spark.table, deduplicate, transform, data-quality asserts, MERGE into a Delta table). Return one ```python block.",
  ddl: "warehouse DDL (CREATE TABLE statements with keys, partitioning/clustering where the dialect supports it). Return one ```sql block.",
};

export async function generate(prompt: string, target: AiTarget, dialect: Dialect, tables: Table[]): Promise<GenerateResult> {
  const mode = useSettings.getState().aiMode;
  if (mode === "live") {
    const label = DIALECTS.find((d) => d.id === dialect)!.label;
    const sys = `You are dataloom, a senior data engineer. Write production-quality ${label} code. Use only the tables and columns in the schema. Prefer CTEs, explicit column lists and clear aliases. After the code, add at most three short bullet notes on assumptions.\n\nSCHEMA:\n${schemaContext(tables)}`;
    const answer = await chat([
      { role: "system", content: sys },
      { role: "user", content: `Target: ${TARGET_SPEC[target]}\nDialect: ${label}\nRequest: ${prompt}` },
    ]);
    const blocks = extractBlocks(answer);
    const name = prompt.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "model";
    const files: CodeFile[] = blocks.map((b, i) => {
      const lang = b.lang.startsWith("py") ? "python" : b.lang.startsWith("y") ? "yaml" : b.lang === "" && target === "pyspark" ? "python" : "sql";
      const fname = target === "dbt" ? (lang === "yaml" ? "models/marts/schema.yml" : `models/marts/${name}.sql`) : target === "pyspark" ? `jobs/${name}.py` : `${name}${i ? "_" + i : ""}.sql`;
      return { name: fname, language: lang as CodeFile["language"], content: b.code };
    });
    const notes = answer.replace(/```[\s\S]*?```/g, "").split("\n").map((l) => l.replace(/^[-*•]\s*/, "").trim()).filter((l) => l.length > 3).slice(0, 4);
    const sources = tables.filter((t) => new RegExp(`\\b${t.name}\\b`, "i").test(answer)).map((t) => t.name);
    return { files, notes, sources, mode };
  }
  // Demo mode: deterministic, schema-aware generation.
  await new Promise((r) => setTimeout(r, 350));
  if (!tables.length) throw new Error("No tables in the workspace yet. Load a sample schema or register a file first.");
  const ir = target === "ddl" && !/by |per |summary|aggregate|mart/.test(prompt.toLowerCase()) ? null : buildIR(prompt, tables);
  let files: CodeFile[];
  if (target === "sql") files = renderSQL(ir!, dialect);
  else if (target === "dbt") files = renderDbt(ir!, dialect, tables);
  else if (target === "pyspark") files = renderPySpark(ir!, dialect);
  else files = renderDDL(ir, prompt, tables, dialect);
  const sources = ir ? [...new Set([ir.base.name, ...neededJoins(ir).map((j) => j.table.name), ...(ir.extra?.child ? [ir.extra.child.name] : [])])] : tables.map((t) => t.name);
  return { files, notes: ir?.assumptions ?? [], sources, mode };
}
