"use client";
import { Bot, CheckCircle2, KeyRound, Monitor, Palette, Server, Trash2, X, XCircle } from "lucide-react";
import { THEMES } from "@/lib/themes";
import { useState } from "react";
import { AiError, chat, listModels } from "@/lib/ai/client";
import { useRuntime, useSettings, useWorkspace } from "@/lib/store";
import { Button, cx } from "./ui";

const PRESETS = [
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  { label: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
  { label: "Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.8-flash" },
  { label: "Ollama (local)", baseUrl: "http://localhost:11434/v1", model: "llama3.1" },
];

const IS_STATIC = process.env.NEXT_PUBLIC_STATIC_EXPORT === "1";

export default function SettingsModal() {
  const s = useSettings();
  const [test, setTest] = useState<{ state: "idle" | "running" | "ok" | "err"; msg?: string }>({ state: "idle" });
  const [models, setModels] = useState<{ state: "idle" | "loading" | "ok" | "err"; list: string[]; msg?: string }>({ state: "idle", list: [] });
  if (!s.settingsOpen) return null;
  const close = () => s.set({ settingsOpen: false });
  const loadModels = async (): Promise<string[]> => {
    setModels({ state: "loading", list: [] });
    try {
      const list = await listModels();
      setModels({ state: "ok", list });
      return list;
    } catch (e) {
      setModels({ state: "err", list: [], msg: e instanceof Error ? e.message : String(e) });
      return [];
    }
  };
  const runTest = async () => {
    setTest({ state: "running" });
    try {
      const out = await chat([{ role: "user", content: "Reply with the single word: ready" }], { temperature: 0 });
      setTest({ state: "ok", msg: out.trim().slice(0, 80) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (e instanceof AiError && (e.status === 404 || /model/i.test(msg))) {
        const list = await loadModels();
        setTest({ state: "err", msg: list.length ? `The model "${useSettings.getState().model}" isn't available for this key. Pick one of the models below, then test again.` : msg });
      } else setTest({ state: "err", msg });
    }
  };
  const field = "h-9 w-full rounded-lg border border-ink-600 bg-ink-850 px-3 text-sm text-zinc-100 outline-none focus:border-cyan-400/60 font-mono";
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4" onClick={close}>
      <div className="animate-rise max-h-[92dvh] w-full max-w-lg overflow-auto rounded-t-2xl border border-ink-600 bg-ink-900 shadow-2xl sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-ink-700 px-4 py-3">
          <Bot className="size-4 text-cyan-400" />
          <h2 className="text-sm font-semibold">Settings</h2>
          <button onClick={close} className="ml-auto rounded-md p-1 text-zinc-500 hover:bg-ink-800 hover:text-zinc-200" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        <div className="space-y-5 p-4">
          <div>
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
              <Palette className="size-3" /> Theme
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {THEMES.map((t) => (
                <button key={t.id} onClick={() => s.set({ theme: t.id })} className={cx("rounded-xl border p-2 text-left transition-colors", s.theme === t.id ? "border-cyan-400/60 ring-1 ring-cyan-400/30" : "border-ink-600 hover:border-zinc-600")}>
                  <div className="mb-1.5 flex h-8 overflow-hidden rounded-md border border-black/10" style={{ background: t.swatch[0] }}>
                    <div className="m-1 w-1/2 rounded" style={{ background: t.swatch[1] }} />
                    <div className="m-1 ml-auto w-3 rounded-full" style={{ background: t.swatch[2] }} />
                  </div>
                  <div className="text-xs font-semibold text-zinc-100">{t.label}</div>
                  <div className="text-[10px] leading-tight text-zinc-500">{t.blurb}</div>
                </button>
              ))}
            </div>
            <button onClick={() => s.set({ theme: "system" })} className={cx("mt-2 flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-xs", s.theme === "system" ? "border-cyan-400/60 text-cyan-300" : "border-ink-600 text-zinc-400 hover:text-zinc-200")}>
              <Monitor className="size-3.5" /> Match my device (Midnight when dark, Paper when light)
            </button>
          </div>

          <div className="mb-1 flex items-center gap-1.5 border-t border-ink-700 pt-4 text-[11px] font-medium text-zinc-400">
            <Bot className="size-3" /> AI
          </div>
          <div className="grid grid-cols-2 gap-2">
            {(["demo", "live"] as const).map((m) => (
              <button key={m} onClick={() => s.set({ aiMode: m })} className={cx("rounded-xl border p-3 text-left transition-colors", s.aiMode === m ? (m === "demo" ? "border-amber-400/50 bg-amber-400/10" : "border-emerald-400/50 bg-emerald-400/10") : "border-ink-600 bg-ink-850 hover:border-ink-600/80")}>
                <div className={cx("text-sm font-semibold", m === "demo" ? "text-amber-300" : "text-emerald-300")}>{m === "demo" ? "Demo / Mock" : "Live AI"}</div>
                <div className="mt-0.5 text-[11px] leading-snug text-zinc-400">{m === "demo" ? "No key needed. Schema-aware generator built into the app." : "Any OpenAI-compatible endpoint, using your key."}</div>
              </button>
            ))}
          </div>

          <div className={cx("space-y-3", s.aiMode === "demo" && "opacity-60")}>
            <div>
              <div className="mb-1.5 text-[11px] font-medium text-zinc-400">Presets</div>
              <div className="flex flex-wrap gap-1.5">
                {PRESETS.map((p) => (
                  <button key={p.label} onClick={() => s.set({ baseUrl: p.baseUrl, model: p.model })} className={cx("rounded-md border px-2 py-1 text-[11px]", s.baseUrl === p.baseUrl ? "border-cyan-400/40 bg-cyan-400/10 text-cyan-300" : "border-ink-600 text-zinc-400 hover:text-zinc-200")}>
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-zinc-400">Base URL</span>
              <input className={field} value={s.baseUrl} onChange={(e) => s.set({ baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
            </label>
            <label className="block">
              <span className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                <KeyRound className="size-3" /> API key
              </span>
              <input className={field} type="password" autoComplete="off" value={s.apiKey} onChange={(e) => s.set({ apiKey: e.target.value })} placeholder="sk-…" />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-zinc-400">Model</span>
              <div className="flex gap-2">
                <input className={field} value={s.model} onChange={(e) => s.set({ model: e.target.value })} placeholder="gpt-4o-mini" />
                <Button size="sm" className="h-9 shrink-0" onClick={loadModels} loading={models.state === "loading"} disabled={s.aiMode === "demo"} title="List the models your key can use">
                  Load models
                </Button>
              </div>
            </label>
            {models.state === "ok" && (
              <div className="max-h-36 overflow-auto rounded-lg border border-ink-700 bg-ink-850 p-1.5">
                {models.list.length === 0 && <div className="p-1 text-[11px] text-zinc-500">The endpoint listed no chat models.</div>}
                <div className="flex flex-wrap gap-1">
                  {models.list.map((m) => (
                    <button key={m} onClick={() => (s.set({ model: m }), setTest({ state: "idle" }))} className={cx("rounded-md border px-2 py-1 font-mono text-[11px]", s.model === m ? "border-cyan-400/50 bg-cyan-400/10 text-cyan-300" : "border-ink-600 text-zinc-400 hover:text-zinc-200")}>
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {models.state === "err" && <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-[11px] break-words text-rose-300">Could not list models: {models.msg}</div>}
            {!IS_STATIC && (
              <label className="flex items-start gap-2 rounded-lg border border-ink-700 bg-ink-850 p-2.5 text-xs text-zinc-300">
                <input type="checkbox" checked={s.useServerRoute} onChange={(e) => s.set({ useServerRoute: e.target.checked })} className="mt-0.5 accent-cyan-400" />
                <span>
                  <span className="flex items-center gap-1 font-medium">
                    <Server className="size-3" /> Send through this server&apos;s /api/ai route
                  </span>
                  <span className="text-zinc-500">Avoids browser CORS limits. The server can also hold the key in AI_API_KEY.</span>
                </span>
              </label>
            )}
            <p className="text-[11px] leading-relaxed text-zinc-500">
              Your key stays in this browser&apos;s local storage and is sent only to the endpoint above.
              {IS_STATIC ? " This copy is a static site, so requests go straight from your browser; the endpoint must allow CORS (OpenAI, OpenRouter, Groq and Gemini do)." : ""}
            </p>
            <div className="flex flex-wrap items-start gap-2">
              <Button size="sm" onClick={runTest} loading={test.state === "running"} disabled={s.aiMode === "demo"}>
                Test connection
              </Button>
              {test.state === "ok" && (
                <span className="flex items-center gap-1 pt-1 text-xs text-emerald-300">
                  <CheckCircle2 className="size-3.5" /> Connected: {test.msg}
                </span>
              )}
              {test.state === "err" && (
                <span className="flex min-w-0 flex-1 basis-56 items-start gap-1 pt-1 text-xs break-words text-rose-300">
                  <XCircle className="mt-0.5 size-3.5 shrink-0" /> <span>{test.msg}</span>
                </span>
              )}
            </div>
          </div>

          <div className="border-t border-ink-700 pt-4">
            <div className="mb-2 text-[11px] font-medium text-zinc-400">Workspace data</div>
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                if (!confirm("Reset the workspace? Saved snippets, uploaded tables, history and arena progress will be cleared from this browser.")) return;
                localStorage.removeItem("dataloom-workspace");
                indexedDB.deleteDatabase("keyval-store");
                useRuntime.getState().toast("Workspace reset", "info");
                setTimeout(() => location.reload(), 300);
              }}
            >
              <Trash2 className="size-3.5" /> Reset workspace
            </Button>
            <span className="ml-2 text-[11px] text-zinc-500">{useWorkspace.getState().savedSnippets.length} saved snippets</span>
          </div>
        </div>
      </div>
    </div>
  );
}
