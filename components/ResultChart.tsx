"use client";
import { BarChart3, Download, LineChart } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { download } from "./ResultTable";
import { cx, Empty } from "./ui";

type Kind = "bar" | "line";

const SERIES = ["var(--color-cyan-400)", "var(--color-emerald-400)", "var(--color-violet-400)", "var(--color-amber-400)"];
const MAX_BARS = 40;
const MAX_POINTS = 400;

const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isDateLike = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}(-\d{2})?([ T]\d{2}:\d{2}(:\d{2})?)?$/.test(v);

function fmt(n: number) {
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
  if (a >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (a >= 1e4) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "k";
  return Number(n.toFixed(2)).toLocaleString();
}

function niceTicks(max: number, min: number, count = 4): number[] {
  const span = max - min || Math.abs(max) || 1;
  const raw = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? raw;
  const lo = Math.floor(min / step) * step;
  const out: number[] = [];
  for (let v = lo; v <= max + step * 0.001; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/** Pick sensible defaults: label column first, then up to three numeric series. */
export function chartDefaults(columns: string[], rows: Record<string, unknown>[]) {
  const sample = rows.slice(0, 50);
  const numeric = columns.filter((c) => sample.some((r) => isNum(r[c])) && sample.every((r) => r[c] === null || isNum(r[c])));
  const labels = columns.filter((c) => !numeric.includes(c));
  const x = labels.find((c) => sample.some((r) => isDateLike(r[c]))) ?? labels[0] ?? "";
  const ys = numeric.filter((c) => c !== x && !/(^id$|_id$|_key$|^year$|^month$|^quarter$)/i.test(c)).slice(0, 3);
  const dateX = !!x && sample.filter((r) => r[x] !== null).every((r) => isDateLike(r[x]));
  return { numeric, x, ys: ys.length ? ys : numeric.filter((c) => c !== x).slice(0, 1), kind: (dateX ? "line" : "bar") as Kind };
}

export default function ResultChart({ columns, rows }: { columns: string[]; rows: Record<string, unknown>[] }) {
  const d = useMemo(() => chartDefaults(columns, rows), [columns, rows]);
  const [kind, setKind] = useState<Kind>(d.kind);
  const [x, setX] = useState(d.x);
  const [ys, setYs] = useState<string[]>(d.ys);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    setKind(d.kind);
    setX(d.x);
    setYs(d.ys);
  }, [d]);

  const data = useMemo(() => {
    let pts = rows.filter((r) => ys.some((y) => isNum(r[y])));
    if (kind === "line" && x && pts.every((r) => isDateLike(r[x]) || r[x] === null)) pts = [...pts].sort((a, b) => String(a[x]).localeCompare(String(b[x])));
    const cap = kind === "bar" ? MAX_BARS : MAX_POINTS;
    return { pts: pts.slice(0, cap), cut: pts.length > cap ? pts.length : 0 };
  }, [rows, x, ys, kind]);

  if (!d.numeric.length) return <Empty icon={<BarChart3 className="size-5" />} title="Nothing to chart" body="A chart needs at least one numeric column. Try a query with a COUNT, SUM or AVG." />;

  const W = 720;
  const H = 300;
  const padL = 52;
  const padR = 14;
  const padT = 14;
  const padB = 58;
  const vals = data.pts.flatMap((r) => ys.map((y) => r[y]).filter(isNum)) as number[];
  const maxV = Math.max(0, ...vals);
  const minV = Math.min(0, ...vals);
  const ticks = niceTicks(maxV, minV);
  const top = Math.max(maxV, ticks[ticks.length - 1] ?? 1);
  const bottom = Math.min(minV, ticks[0] ?? 0);
  const sy = (v: number) => padT + (H - padT - padB) * (1 - (v - bottom) / (top - bottom || 1));
  const n = data.pts.length;
  const band = (W - padL - padR) / Math.max(1, n);
  const cx0 = (i: number) => padL + band * i + band / 2;
  const label = (r: Record<string, unknown>, i: number) => (x ? String(r[x] ?? "∅") : `#${i + 1}`);
  const every = Math.max(1, Math.ceil(n / (kind === "bar" ? 14 : 8)));
  const barW = Math.max(2, (band * 0.78) / Math.max(1, ys.length));

  const svgText = () => {
    const html = document.getElementById("dl-result-chart")?.outerHTML ?? "";
    const cs = getComputedStyle(document.documentElement);
    return html.replace(/var\((--[\w-]+)\)/g, (_m, v: string) => cs.getPropertyValue(v).trim() || "#888");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 px-3 py-2 text-[11px]">
        <div className="inline-flex rounded-lg border border-ink-600 bg-ink-850 p-0.5">
          {(["bar", "line"] as Kind[]).map((k) => (
            <button key={k} onClick={() => setKind(k)} aria-pressed={kind === k} className={cx("inline-flex items-center gap-1 rounded-md px-2 py-1", kind === k ? "bg-ink-700 text-cyan-300" : "text-zinc-400")}>
              {k === "bar" ? <BarChart3 className="size-3.5" /> : <LineChart className="size-3.5" />} {k === "bar" ? "Bar" : "Line"}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1 text-zinc-500">
          X
          <select aria-label="X axis" value={x} onChange={(e) => setX(e.target.value)} className="h-7 max-w-36 rounded-md border border-ink-600 bg-ink-800 px-1.5 text-zinc-200">
            <option value="">row number</option>
            {columns.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-zinc-500">Y</span>
          {d.numeric
            .filter((c) => c !== x)
            .map((c) => {
              const on = ys.includes(c);
              const color = SERIES[ys.indexOf(c)] ?? undefined;
              return (
                <button key={c} onClick={() => setYs(on ? ys.filter((y) => y !== c) : [...ys, c].slice(-4))} aria-pressed={on} className={cx("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono", on ? "border-ink-600 bg-ink-800 text-zinc-100" : "border-ink-700 text-zinc-500")}>
                  {on && <span className="size-2 rounded-full" style={{ background: color }} />}
                  {c}
                </button>
              );
            })}
        </div>
        <button onClick={() => download("chart.svg", svgText(), "image/svg+xml")} className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-zinc-400 hover:bg-ink-800 hover:text-zinc-200" title="Download the chart as SVG">
          <Download className="size-3.5" /> SVG
        </button>
      </div>
      {ys.length === 0 ? (
        <p className="p-4 text-xs text-zinc-500">Pick at least one Y column.</p>
      ) : (
        <div className="relative min-h-0 flex-1 overflow-auto p-2">
          <svg id="dl-result-chart" xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${W} ${H}`} className="h-auto w-full max-h-[420px]" role="img" aria-label={`${kind} chart of ${ys.join(", ")}${x ? ` by ${x}` : ""}`} onMouseLeave={() => setHover(null)}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={padL} x2={W - padR} y1={sy(t)} y2={sy(t)} stroke="var(--color-ink-700)" strokeDasharray={t === 0 ? undefined : "3 4"} />
                <text x={padL - 6} y={sy(t) + 3.5} textAnchor="end" fontSize="10.5" fill="var(--color-zinc-500)">
                  {fmt(t)}
                </text>
              </g>
            ))}
            {data.pts.map((r, i) =>
              i % every === 0 ? (
                <text key={i} x={cx0(i)} y={H - padB + 14} fontSize="10" fill="var(--color-zinc-500)" textAnchor="end" transform={`rotate(-35 ${cx0(i)} ${H - padB + 14})`}>
                  {label(r, i).length > 14 ? label(r, i).slice(0, 13) + "…" : label(r, i)}
                </text>
              ) : null,
            )}
            {kind === "bar" &&
              data.pts.map((r, i) =>
                ys.map((y, k) => {
                  const v = r[y];
                  if (!isNum(v)) return null;
                  const y0 = sy(Math.max(0, bottom));
                  const y1 = sy(v as number);
                  const left = cx0(i) - (barW * ys.length) / 2 + k * barW;
                  return <rect key={`${i}-${y}`} x={left} y={Math.min(y0, y1)} width={barW - 1} height={Math.max(1, Math.abs(y1 - y0))} rx={1.5} fill={SERIES[k]} opacity={hover === null || hover === i ? 0.9 : 0.45} />;
                }),
              )}
            {kind === "line" &&
              ys.map((y, k) => {
                const pts = data.pts.map((r, i) => (isNum(r[y]) ? `${cx0(i)},${sy(r[y] as number)}` : null)).filter(Boolean);
                return (
                  <g key={y}>
                    <polyline points={pts.join(" ")} fill="none" stroke={SERIES[k]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                    {n <= 60 && data.pts.map((r, i) => (isNum(r[y]) ? <circle key={i} cx={cx0(i)} cy={sy(r[y] as number)} r={hover === i ? 4 : 2.5} fill={SERIES[k]} /> : null))}
                  </g>
                );
              })}
            {hover !== null && kind === "line" && <line x1={cx0(hover)} x2={cx0(hover)} y1={padT} y2={H - padB} stroke="var(--color-zinc-500)" strokeDasharray="2 3" />}
            {data.pts.map((_r, i) => (
              <rect key={`h${i}`} x={padL + band * i} y={padT} width={band} height={H - padT - padB} fill="transparent" onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} />
            ))}
          </svg>
          {hover !== null && data.pts[hover] && (
            <div className="pointer-events-none absolute top-3 right-3 rounded-lg border border-ink-600 bg-ink-900/95 px-2.5 py-1.5 text-[11px] shadow-xl">
              <div className="mb-0.5 font-mono text-zinc-300">{label(data.pts[hover], hover)}</div>
              {ys.map((y, k) => (
                <div key={y} className="flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ background: SERIES[k] }} />
                  <span className="text-zinc-500">{y}</span>
                  <span className="ml-auto pl-3 font-mono text-zinc-100">{isNum(data.pts[hover][y]) ? fmt(data.pts[hover][y] as number) : "∅"}</span>
                </div>
              ))}
            </div>
          )}
          {data.cut > 0 && <p className="px-2 text-[10.5px] text-zinc-500">Showing the first {kind === "bar" ? MAX_BARS : MAX_POINTS} of {data.cut.toLocaleString()} rows. Aggregate or add a LIMIT to chart everything.</p>}
        </div>
      )}
    </div>
  );
}
