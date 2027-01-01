export type ThemeId = "system" | "bottle" | "indigo" | "mulberry" | "onyx" | "porcelain" | "mist";
export type ThemeName = Exclude<ThemeId, "system">;

/** Each theme is one dyed field with one thread running through it. */
export const THEMES: { id: ThemeName; label: string; mode: "dark" | "light"; blurb: string; swatch: [string, string, string] }[] = [
  { id: "bottle", label: "Bottle", mode: "dark", blurb: "Deep green, zari gold", swatch: ["#101c18", "#20332b", "#cfab62"] },
  { id: "indigo", label: "Indigo", mode: "dark", blurb: "Dyed indigo, white thread", swatch: ["#12162b", "#242b4d", "#cfd8ee"] },
  { id: "mulberry", label: "Mulberry", mode: "dark", blurb: "Wine dark, rose gold", swatch: ["#1e131a", "#3a2632", "#dfa993"] },
  { id: "onyx", label: "Onyx", mode: "dark", blurb: "True black, platinum", swatch: ["#000000", "#1d1d1c", "#d8d6d0"] },
  { id: "porcelain", label: "Porcelain", mode: "light", blurb: "Cool white, green ink", swatch: ["#eef1ee", "#fbfcfb", "#8a6a22"] },
  { id: "mist", label: "Mist", mode: "light", blurb: "Blue white, indigo ink", swatch: ["#ebeff4", "#fbfcfd", "#3d5496"] },
];

const NAMES = THEMES.map((t) => t.id);
/** Themes from before the redesign map to their nearest relative. */
const LEGACY: Record<string, ThemeName> = { midnight: "bottle", graphite: "onyx", nightfall: "indigo", paper: "porcelain", sandstone: "porcelain", arctic: "mist" };

export function normalizeTheme(t: unknown): ThemeId {
  if (t === "system") return "system";
  if (typeof t === "string") {
    if ((NAMES as string[]).includes(t)) return t as ThemeName;
    if (LEGACY[t]) return LEGACY[t];
  }
  return "bottle";
}

export function resolveTheme(t: ThemeId, prefersDark: boolean): ThemeName {
  const n = normalizeTheme(t);
  if (n === "system") return prefersDark ? "bottle" : "porcelain";
  return n;
}

export const isLightTheme = (t: string) => THEMES.find((x) => x.id === t)?.mode === "light";

/** Runs before first paint (inlined in <head>) so the saved theme shows without a flash. */
export const THEME_BOOT = `(function(){try{var s=JSON.parse(localStorage.getItem('dataloom-settings')||'{}').state||{};var t=s.theme||'bottle';var m=${JSON.stringify(LEGACY)};t=m[t]||t;if(t==='system'){t=matchMedia('(prefers-color-scheme: dark)').matches?'bottle':'porcelain'}if(${JSON.stringify(NAMES)}.indexOf(t)<0)t='bottle';document.documentElement.dataset.theme=t;document.documentElement.style.colorScheme=(t==='porcelain'||t==='mist')?'light':'dark';}catch(e){}})();`;
