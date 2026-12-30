export type ThemeId = "system" | "midnight" | "graphite" | "nightfall" | "paper" | "sandstone" | "arctic";

export const THEMES: { id: Exclude<ThemeId, "system">; label: string; mode: "dark" | "light"; blurb: string; swatch: [string, string, string] }[] = [
  { id: "midnight", label: "Midnight", mode: "dark", blurb: "Blue-black, the default", swatch: ["#07090c", "#151a21", "#22d3ee"] },
  { id: "graphite", label: "Graphite", mode: "dark", blurb: "Neutral charcoal grey", swatch: ["#0e0e10", "#222226", "#22d3ee"] },
  { id: "nightfall", label: "Nightfall", mode: "dark", blurb: "Deep indigo", swatch: ["#0b0a1a", "#1d1b3d", "#a78bfa"] },
  { id: "paper", label: "Paper", mode: "light", blurb: "Clean white", swatch: ["#f4f5f7", "#ffffff", "#0891b2"] },
  { id: "sandstone", label: "Sandstone", mode: "light", blurb: "Warm cream, easy on the eyes", swatch: ["#f5efe4", "#fffcf6", "#0f766e"] },
  { id: "arctic", label: "Arctic", mode: "light", blurb: "Cool blue-white", swatch: ["#eef3f8", "#ffffff", "#2563eb"] },
];

export function resolveTheme(t: ThemeId, prefersDark: boolean): Exclude<ThemeId, "system"> {
  if (t === "system") return prefersDark ? "midnight" : "paper";
  return t;
}

export const isLightTheme = (t: string) => THEMES.find((x) => x.id === t)?.mode === "light";

/** Runs before first paint (inlined in <head>) so the saved theme shows without a flash. */
export const THEME_BOOT = `(function(){try{var s=JSON.parse(localStorage.getItem('dataloom-settings')||'{}').state||{};var t=s.theme||'midnight';if(t==='system'){t=matchMedia('(prefers-color-scheme: dark)').matches?'midnight':'paper'}document.documentElement.dataset.theme=t;var l=['paper','sandstone','arctic'].indexOf(t)>=0;document.documentElement.style.colorScheme=l?'light':'dark';}catch(e){}})();`;
