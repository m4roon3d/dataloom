"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Mapping } from "@/lib/mapping";
import type { Table } from "@/lib/types";
import { useResolvedTheme } from "./theme";
import { cx } from "./ui";

/**
 * The workspace drawn as cloth. Every table is a band of warp threads, as wide as it has columns.
 * Every relationship is a gold weft that shows on the two tables it joins, and every mapping a pale one.
 */

type Band = { name: string; x0: number; x1: number; tone: number };
type Weft = { a: string; b: string; kind: "key" | "map" };

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

function layout(tables: Table[], threads: number): Band[] {
  if (!tables.length) return [];
  const w = tables.map((t) => 2 + Math.sqrt(Math.max(1, t.columns.length)) * 2);
  const sum = w.reduce((a, b) => a + b, 0);
  let x = 0;
  let acc = 0;
  let prev = -1;
  return tables.map((t, i) => {
    acc += w[i];
    const end = i === tables.length - 1 ? threads : Math.round((acc / sum) * threads);
    let tone = hash(t.name) % 4;
    if (tone === prev) tone = (tone + 1) % 4; // neighbours never share a shade
    prev = tone;
    const b = { name: t.name, x0: x, x1: Math.max(x + 1, end), tone };
    x = b.x1;
    return b;
  });
}

function wefts(tables: Table[], mappings: Mapping[]): Weft[] {
  const names = new Set(tables.map((t) => t.name));
  const out: Weft[] = [];
  const add = (w: Weft) => !out.some((o) => o.kind === w.kind && ((o.a === w.a && o.b === w.b) || (o.a === w.b && o.b === w.a))) && out.push(w);
  for (const t of tables) for (const c of t.columns) if (c.fk && c.fk.table !== t.name && names.has(c.fk.table)) add({ a: t.name, b: c.fk.table, kind: "key" });
  for (const m of mappings) if (m.driver !== m.target && names.has(m.driver) && names.has(m.target)) add({ a: m.driver, b: m.target, kind: "map" });
  return out;
}

function paint(cv: HTMLCanvasElement, w: number, h: number, pitch: number, tables: Table[], ws: Weft[], hot: string | null) {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  const g = cv.getContext("2d");
  if (!g) return [];
  const css = getComputedStyle(document.documentElement);
  const v = (n: string) => css.getPropertyValue(n).trim();
  const tones = ["--weave-1", "--weave-2", "--weave-3", "--weave-4"].map(v);
  const weft = v("--weft");
  const gold = v("--zari");
  const pale = v("--map-thread");
  g.scale(dpr, dpr);
  const cols = Math.ceil(w / pitch);
  const rows = Math.ceil(h / pitch);
  const bands = layout(tables, cols);

  const thread = (x: number, y: number, vertical: boolean, color: string, alpha = 1) => {
    g.globalAlpha = alpha;
    g.fillStyle = color;
    g.fillRect(x, y, pitch, pitch);
    // light falls from the upper left: one lit edge, one shaded edge
    const e = pitch >= 4 ? 1 : 0.6;
    g.fillStyle = "#fff";
    g.globalAlpha = alpha * 0.1;
    if (vertical) g.fillRect(x + e, y, e, pitch);
    else g.fillRect(x, y + e, pitch, e);
    g.fillStyle = "#000";
    g.globalAlpha = alpha * 0.26;
    if (vertical) g.fillRect(x + pitch - e, y, e, pitch);
    else g.fillRect(x, y + pitch - e, pitch, e);
    g.globalAlpha = 1;
  };

  bands.forEach((b, bi) => {
    const dim = hot && hot !== b.name ? 0.55 : 1;
    for (let i = b.x0; i < b.x1; i++)
      for (let j = 0; j < rows; j++) {
        // a 2/2 twill that turns at every table, as a herringbone does
        const over = (((bi % 2 ? i + j : i - j) % 4) + 4) % 4 < 2;
        thread(i * pitch, j * pitch, over, over ? tones[b.tone] : weft, dim);
      }
  });
  if (!bands.length) for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) thread(i * pitch, j * pitch, (i + j) % 2 === 0, (i + j) % 2 === 0 ? tones[2] : weft, 0.6);

  const at = new Map(bands.map((b) => [b.name, b]));
  const n = ws.length;
  ws.forEach((x, k) => {
    const A = at.get(x.a);
    const B = at.get(x.b);
    if (!A || !B) return;
    const j = Math.min(rows - 2, Math.max(1, Math.round(((k + 1) * rows) / (n + 1))));
    const [L, R] = A.x0 < B.x0 ? [A, B] : [B, A];
    const on = !hot || hot === x.a || hot === x.b;
    const color = x.kind === "key" ? gold : pale;
    for (let i = L.x0; i < R.x1; i++) {
      const inside = i < L.x1 || i >= R.x0;
      const y = j * pitch;
      if (!inside) {
        // between the two tables it runs under the cloth and only surfaces now and then
        if (i % 6 === 0) thread(i * pitch, y, false, color, 0.8 * (on ? 1 : 0.25));
        continue;
      }
      // on the two tables it floats, tied down by every ninth warp
      thread(i * pitch, y, false, color, on ? 1 : 0.25);
      if (i % 9 === 8) {
        g.globalAlpha = 0.55;
        g.fillStyle = tones[(i < L.x1 ? L : R).tone];
        g.fillRect(i * pitch + pitch * 0.35, y, pitch * 0.65, pitch);
        g.globalAlpha = 1;
      }
    }
  });
  return bands;
}

export function Cloth({ tables, mappings = [], height = 176, className, onPick }: { tables: Table[]; mappings?: Mapping[]; height?: number; className?: string; onPick?: (table: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [w, setW] = useState(0);
  const [hot, setHot] = useState<string | null>(null);
  const [bands, setBands] = useState<Band[]>([]);
  const theme = useResolvedTheme();
  const ws = useMemo(() => wefts(tables, mappings), [tables, mappings]);
  const pitch = 3;
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!cv.current || !w) return;
    const id = requestAnimationFrame(() => cv.current && setBands(paint(cv.current, w, height, pitch, tables, ws, hot)));
    return () => cancelAnimationFrame(id);
  }, [w, height, tables, ws, hot, theme]);
  const find = (x: number) => bands.find((b) => x >= b.x0 * pitch && x < b.x1 * pitch)?.name ?? null;
  const t = tables.find((x) => x.name === hot);
  const keys = ws.filter((x) => x.kind === "key").length;
  return (
    <figure className={cx("min-w-0", className)}>
      <div ref={box} className="relative overflow-hidden rounded-md">
        <canvas
          ref={cv}
          role="img"
          aria-label={`The workspace as cloth: ${tables.length} tables as bands, ${keys} relationships and ${ws.length - keys} mappings as threads between them`}
          className={cx("block w-full", onPick && tables.length > 0 && "cursor-pointer")}
          style={{ height }}
          onPointerMove={(e) => e.pointerType === "mouse" && setHot(find(e.nativeEvent.offsetX))}
          onPointerLeave={() => setHot(null)}
          onClick={(e) => {
            const n = find(e.nativeEvent.offsetX);
            if (n) onPick?.(n);
          }}
        />
      </div>
      <figcaption className="mt-2.5 flex h-5 items-center gap-x-5 overflow-hidden text-xs text-silk-500">
        {t ? (
          <span className="truncate">
            <span className="font-mono text-silk-100">{t.name}</span> has {t.columns.length} columns{t.rowCount !== undefined && ` and ${t.rowCount.toLocaleString()} rows`}
          </span>
        ) : (
          <>
            <span className="flex items-center gap-2 whitespace-nowrap">
              <i className="h-2.5 w-4 rounded-[2px]" style={{ background: "var(--weave-2)" }} /> Table
            </span>
            <span className="flex items-center gap-2 whitespace-nowrap">
              <i className="flex h-2.5 w-4 items-center rounded-[2px]" style={{ background: "var(--weave-1)" }}>
                <b className="h-[3px] w-full" style={{ background: "var(--zari)" }} />
              </i>{" "}
              Relationship
            </span>
            <span className="flex items-center gap-2 whitespace-nowrap">
              <i className="flex h-2.5 w-4 items-center rounded-[2px]" style={{ background: "var(--weave-1)" }}>
                <b className="h-[3px] w-full" style={{ background: "var(--map-thread)" }} />
              </i>{" "}
              Mapping
            </span>
          </>
        )}
      </figcaption>
    </figure>
  );
}

/** The same cloth, cut small: a workspace's own mark. */
export function Swatch({ tables, mappings = [], size = 28, className }: { tables: Table[]; mappings?: Mapping[]; size?: number; className?: string }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const theme = useResolvedTheme();
  const sig = tables.map((t) => `${t.name}:${t.columns.length}`).join() + mappings.length;
  useEffect(() => {
    if (!cv.current) return;
    const few = [...tables].sort((a, b) => b.columns.length - a.columns.length).slice(0, 3);
    const ws = wefts(few, mappings).slice(0, 3);
    paint(cv.current, size, size, size / 12, few, ws.length ? ws : few.length > 1 ? [{ a: few[0].name, b: few[few.length - 1].name, kind: "key" }] : [], null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, size, theme]);
  return <canvas ref={cv} aria-hidden className={cx("shrink-0 rounded-[5px]", className)} style={{ width: size, height: size }} />;
}
