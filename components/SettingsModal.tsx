"use client";
import { THEMES } from "@/lib/themes";
import { useState } from "react";
import { AiError, chat, listModels } from "@/lib/ai/client";
import { useSettings } from "@/lib/store";
import { installApp, usePwa } from "./Pwa";
import { Button, cx, Dialog, fieldClass, Notice, Segmented } from "./ui";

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
  const pwa = usePwa();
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
  const ios = typeof navigator !== "undefined" && /iPhone|iPad/.test(navigator.userAgent);
  const label = "mb-1.5 block text-xs font-medium text-silk-300";
  return (
    <Dialog size="lg" title="Settings" onClose={close}>
      <div className="divide-y divide-ink-700">
        <section className="px-5 py-5">
          <h3 className="text-sm font-semibold text-silk-100">Theme</h3>
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3">
            {THEMES.map((t) => {
              const on = s.theme === t.id;
              return (
                <button key={t.id} type="button" aria-pressed={on} onClick={() => s.set({ theme: t.id })} className="group rounded-md text-left">
                  <span className={cx("relative block h-16 overflow-hidden rounded-md border transition-colors", on ? "border-thread-400" : "border-ink-600 group-hover:border-silk-600")} style={{ background: t.swatch[0] }}>
                    <span className="absolute inset-y-0 left-0 w-1/3" style={{ background: t.swatch[1] }} />
                    <span className="absolute top-1/2 left-0 h-[2px] w-full" style={{ background: t.swatch[2] }} />
                  </span>
                  <span className={cx("mt-2 block text-sm font-medium", on ? "text-thread-200" : "text-silk-100")}>{t.label}</span>
                  <span className="block text-xs text-silk-500">{t.blurb}</span>
                </button>
              );
            })}
          </div>
          <label className="mt-5 flex items-center gap-2.5 text-sm text-silk-200">
            <input type="checkbox" checked={s.theme === "system"} onChange={(e) => s.set({ theme: e.target.checked ? "system" : "bottle" })} />
            Follow this device: Bottle when it is dark, Porcelain when it is light
          </label>
        </section>

        <section className="px-5 py-5">
          <h3 className="text-sm font-semibold text-silk-100">On this device</h3>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 basis-64 text-sm leading-relaxed text-silk-400">
              {pwa.installed ? "dataloom is installed and opens in its own window." : pwa.install ? "Install dataloom to open it from your home screen or dock, in its own window." : ios ? "To install, open the Share menu in Safari and choose Add to Home Screen." : "To install, use your browser's menu and choose Install or Add to home screen."}{" "}
              {pwa.offline === "ready" ? "Everything is saved for offline use." : pwa.offline === "preparing" ? "Saving the app for offline use. That is about 40 MB, once." : ""}
            </p>
            {pwa.install && (
              <Button variant="primary" onClick={installApp}>
                Install
              </Button>
            )}
          </div>
        </section>

        <section className="px-5 py-5">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-sm font-semibold text-silk-100">Writing SQL from a question</h3>
            <Segmented label="Who writes the SQL" className="sm:ml-auto" value={s.aiMode} onChange={(m) => s.set({ aiMode: m })} items={[{ id: "demo", label: "Built-in writer" }, { id: "live", label: "My AI model" }]} />
          </div>
          <p className="mt-2 max-w-[66ch] text-sm leading-relaxed text-silk-400">{s.aiMode === "demo" ? "The built-in writer works offline, needs no key and costs nothing. It understands common questions about totals, trends, top lists, cohorts and missing records." : "Questions and your table definitions are sent to the endpoint below, using your key. Rows are only sent as a two-row sample."}</p>
          {s.aiMode === "live" && (
            <div className="mt-4 space-y-4">
              <div>
                <span className={label}>Provider</span>
                <div className="flex flex-wrap gap-1.5">
                  {PRESETS.map((p) => (
                    <button key={p.label} type="button" aria-pressed={s.baseUrl === p.baseUrl} onClick={() => s.set({ baseUrl: p.baseUrl, model: p.model })} className={cx("rounded border px-2.5 py-1 text-xs transition-colors pointer-coarse:py-2", s.baseUrl === p.baseUrl ? "border-thread-500 bg-thread-400/10 text-thread-200" : "border-ink-600 text-silk-400 hover:text-silk-100")}>
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <label className="block">
                <span className={label}>Address</span>
                <input className={cx(fieldClass, "font-mono text-xs")} value={s.baseUrl} onChange={(e) => s.set({ baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
              </label>
              <label className="block">
                <span className={label}>API key</span>
                <input className={cx(fieldClass, "font-mono text-xs")} type="password" autoComplete="off" value={s.apiKey} onChange={(e) => s.set({ apiKey: e.target.value })} />
              </label>
              <div>
                <label htmlFor="ai-model" className={label}>
                  Model
                </label>
                <div className="flex gap-2">
                  <input id="ai-model" className={cx(fieldClass, "font-mono text-xs")} value={s.model} onChange={(e) => s.set({ model: e.target.value })} />
                  <Button onClick={loadModels} loading={models.state === "loading"}>
                    List models
                  </Button>
                </div>
              </div>
              {models.state === "ok" && (
                <div className="max-h-40 overflow-auto rounded-md border border-ink-700 p-2">
                  {models.list.length === 0 && <p className="p-1 text-sm text-silk-500">The endpoint listed no chat models.</p>}
                  <div className="flex flex-wrap gap-1.5">
                    {models.list.map((m) => (
                      <button key={m} type="button" aria-pressed={s.model === m} onClick={() => (s.set({ model: m }), setTest({ state: "idle" }))} className={cx("rounded border px-2 py-1 font-mono text-2xs", s.model === m ? "border-thread-500 bg-thread-400/10 text-thread-200" : "border-ink-600 text-silk-400 hover:text-silk-100")}>
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {models.state === "err" && <Notice tone="rose">The models couldn&apos;t be listed: {models.msg}</Notice>}
              {!IS_STATIC && (
                <label className="flex items-start gap-2.5 text-sm text-silk-200">
                  <input type="checkbox" checked={s.useServerRoute} onChange={(e) => s.set({ useServerRoute: e.target.checked })} className="mt-0.5" />
                  <span>
                    Send through this server
                    <span className="block text-xs text-silk-500">Helps when the provider blocks requests from browsers. The server can also hold the key in AI_API_KEY.</span>
                  </span>
                </label>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <Button onClick={runTest} loading={test.state === "running"}>
                  Test it
                </Button>
                <span className="min-w-0 flex-1 text-xs break-words text-silk-500">
                  {test.state === "ok" ? <span className="text-good-300">It works. The model said: {test.msg}</span> : test.state === "err" ? <span className="text-bad-300">{test.msg}</span> : "Your key stays in this browser and goes only to the address above."}
                </span>
              </div>
            </div>
          )}
        </section>

        <section className="flex flex-wrap items-center gap-3 px-5 py-5">
          <p className="min-w-0 flex-1 basis-64 text-sm leading-relaxed text-silk-400">Tables, files and mappings live in this browser. Back them up, move them to another device or delete them under Workspaces.</p>
          <Button onClick={() => s.set({ settingsOpen: false, workspacesOpen: true })}>Workspaces and backup</Button>
        </section>
      </div>
    </Dialog>
  );
}
