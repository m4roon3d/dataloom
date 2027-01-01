"use client";
import { useEffect } from "react";
import { create } from "zustand";
import { engineFiles, getDuck } from "@/lib/duckdb";
import { useRuntime } from "@/lib/store";

interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}
type Offline = "unsupported" | "preparing" | "ready";

export const usePwa = create<{ install: InstallEvent | null; installed: boolean; offline: Offline }>()(() => ({ install: null, installed: false, offline: "unsupported" }));

export async function installApp() {
  const e = usePwa.getState().install;
  if (!e) return;
  await e.prompt();
  const { outcome } = await e.userChoice;
  usePwa.setState({ install: null, installed: outcome === "accepted" });
}

/** Registers the service worker that keeps the whole app, engine included, on this device. */
export default function Pwa() {
  useEffect(() => {
    usePwa.setState({ installed: window.matchMedia("(display-mode: standalone)").matches });
    const before = (e: Event) => (e.preventDefault(), usePwa.setState({ install: e as InstallEvent }));
    const done = () => usePwa.setState({ install: null, installed: true });
    window.addEventListener("beforeinstallprompt", before);
    window.addEventListener("appinstalled", done);
    const off = () => useRuntime.getState().toast("You're offline. Everything except live AI keeps working.", "info");
    window.addEventListener("offline", off);

    let reloading = false;
    const sw = navigator.serviceWorker;
    const changed = () => {
      if (reloading) location.reload();
    };
    const said = (e: MessageEvent) => {
      if (typeof e.data?.offline === "boolean") usePwa.setState({ offline: e.data.offline ? "ready" : "unsupported" });
    };
    if (sw && process.env.NODE_ENV === "production") {
      const base = process.env.NEXT_PUBLIC_BASE_PATH || "";
      sw.addEventListener("controllerchange", changed);
      sw.addEventListener("message", said);

      /** Switch to a new build: silently when this page already runs it, otherwise by asking. */
      const offer = async (w: ServiceWorker) => {
        const scripts = [...document.scripts].map((s) => s.src).filter((s) => s.includes("/_next/static/"));
        const same = await new Promise<boolean>((done) => {
          const ch = new MessageChannel();
          ch.port1.onmessage = (e) => done(!!e.data);
          setTimeout(() => done(false), 3000);
          w.postMessage({ scripts }, [ch.port2]);
        });
        if (same) return w.postMessage("activate");
        useRuntime.getState().toast("A new version of dataloom is ready.", "info", {
          label: "Reload",
          run: () => {
            reloading = true;
            w.postMessage("activate");
          },
        });
      };

      sw.register(`${base}/sw.js`, { scope: `${base}/`, updateViaCache: "none" })
        .then(async (reg) => {
          usePwa.setState({ offline: "preparing" });
          if (reg.waiting && reg.active) void offer(reg.waiting);
          reg.addEventListener("updatefound", () => {
            const w = reg.installing;
            const update = !!reg.active;
            w?.addEventListener("statechange", () => {
              if (w.state === "installed" && update) void offer(w);
              if (w.state === "redundant" && !reg.active) usePwa.setState({ offline: "unsupported" });
            });
          });
          // Once the app itself is saved, save the engine build this browser uses.
          const active = (await sw.ready).active;
          await getDuck(); // the page's own download comes first, so the worker can reuse it
          active?.postMessage({ engine: await engineFiles() });
        })
        .catch(() => usePwa.setState({ offline: "unsupported" }));
    }
    return () => {
      window.removeEventListener("beforeinstallprompt", before);
      window.removeEventListener("appinstalled", done);
      window.removeEventListener("offline", off);
      sw?.removeEventListener("controllerchange", changed);
      sw?.removeEventListener("message", said);
    };
  }, []);
  return null;
}
