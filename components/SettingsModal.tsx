"use client";
import { Bot, CheckCircle2, KeyRound, Server, Trash2, X, XCircle } from "lucide-react";
import { useState } from "react";
import { chat } from "@/lib/ai/client";
import { useRuntime, useSettings, useWorkspace } from "@/lib/store";
import { Button, cx } from "./ui";

const PRESETS = [
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  { label: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
  { label: "Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
  { label: "Ollama (local)", baseUrl: "http://localhost:11434/v1", model: "llama3.1" },
];

const IS_STATIC = process.env.NEXT_PUBLIC_STATIC_EXPORT === "1";

export default function SettingsModal() {
  const s = useSettings();
  const [test, setTest] = useState<{ state: "idle" | "running" | "ok" | "err"; msg?: string }>({ state: "idle" });
  if (!s.settingsOpen) return null;
  const close = () => s.set({ settingsOpen: false });
  const runTest = async () => {
    setTest({ state: "running" });
    try {
      const out = await chat([{ role: "user", content: "Reply with the single word: ready" }], { temperature: 0 });
      setTest({ state: "ok", msg: out.trim().slice(0, 80) });
    } catch (e) {
      setTest({ state: "err", msg: e instanceof Error ? e.message : String(e) });
    }
  };
  const field = "h-9 w-full rounded-lg border border-ink-600 bg-ink-850 px-3 text-sm text-zinc-100 outline-none focus:border-cyan-400/60 font-mono";
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4" onClick={close}>
      <div className="animate-rise max-h-[92dvh] w-full max-w-lg overflow-auto rounded-t-2xl border border-ink-600 bg-ink-900 shadow-2xl sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-ink-700 px-4 py-3">
          <Bot className="size-4 text-cyan-400" />
          <h2 className="text-sm font-semibold">AI settings</h2>
          <button onClick={close} className="ml-auto rounded-md p-1 text-zinc-500 hover:bg-ink-800 hover:text-zinc-200" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        <div className="space-y-5 p-4">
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
              <input className={field} value={s.model} onChange={(e) => s.set({ model: e.target.value })} placeholder="gpt-4o-mini" />
            </label>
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
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={runTest} loading={test.state === "running"} disabled={s.aiMode === "demo"}>
                Test connection
              </Button>
              {test.state === "ok" && (
                <span className="flex items-center gap-1 text-xs text-emerald-300">
                  <CheckCircle2 className="size-3.5" /> Connected: {test.msg}
                </span>
              )}
              {test.state === "err" && (
                <span className="flex min-w-0 items-center gap-1 text-xs text-rose-300">
                  <XCircle className="size-3.5 shrink-0" /> <span className="truncate">{test.msg}</span>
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
                localStorage.removeItem("dataforge-workspace");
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
