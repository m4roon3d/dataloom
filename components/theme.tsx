"use client";
import { useEffect, useState } from "react";
import { useSettings } from "@/lib/store";
import { isLightTheme, resolveTheme, THEMES } from "@/lib/themes";

export function useResolvedTheme() {
  const theme = useSettings((s) => s.theme);
  const [prefersDark, setPrefersDark] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setPrefersDark(mq.matches);
    const on = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return resolveTheme(theme, prefersDark);
}

/** Writes the chosen theme to the page. Runs before children paint with it. */
export function ThemeApplier() {
  const resolved = useResolvedTheme();
  if (typeof document !== "undefined" && document.documentElement.dataset.theme !== resolved) {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = isLightTheme(resolved) ? "light" : "dark";
  }
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEMES.find((t) => t.id === resolved)?.swatch[0] ?? "#101c18");
  }, [resolved]);
  return null;
}
