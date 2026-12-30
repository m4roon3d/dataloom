"use client";
import { Brain, CheckCircle2, ChevronRight, Eye, Flame, Lightbulb, Loader2, Play, RotateCcw, Send, Swords, Target, Trophy, XCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import CodeEditor from "@/components/CodeEditor";
import ResultTable from "@/components/ResultTable";
import { Badge, Button, cx, Empty, Panel, Stat, Tabs } from "@/components/ui";
import { buildChallenges, FLASH, grade, type Challenge, type Flash, type GradeResult } from "@/lib/arena";
import { fromDuck, toDuck } from "@/lib/dialect";
import { runQuery } from "@/lib/duckdb";
import { useRuntime, useWorkspace } from "@/lib/store";
import type { QueryResult } from "@/lib/types";

function md(s: string) {
  return s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith("**") ? <strong key={i} className="font-semibold text-cyan-200">{p.slice(2, -2)}</strong> : <span key={i}>{p}</span>));
}

const diffTone = { easy: "emerald", medium: "amber", hard: "rose" } as const;

function SqlChallenge() {
  const tables = useWorkspace((s) => s.activeTables);
  const dialect = useWorkspace((s) => s.activeDialect);
  const solved = useWorkspace((s) => s.arena.solved);
  const dbStatus = useRuntime((s) => s.dbStatus);
  const loadedVersion = useRuntime((s) => s.loadedVersion);
  const challenges = useMemo(() => buildChallenges(tables), [tables]);
  const [cur, setCur] = useState<Challenge | null>(null);
  const [sql, setSql] = useState("");
  const [busy, setBusy] = useState(false);
  const [mine, setMine] = useState<QueryResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<GradeResult | null>(null);
  const [reveal, setReveal] = useState(false);
  const [hint, setHint] = useState(false);
  const [listOpen, setListOpen] = useState(true);

  const pick = useCallback((c: Challenge) => {
    setCur(c);
    setSql(`-- ${c.title}\n-- Write ${dialect === "tsql" ? "T-SQL" : "SQL"} for the active dialect; it is translated to DuckDB to grade.\nSELECT\n  \nFROM ${c.tables[0]}\n`);
    setMine(null);
    setErr(null);
    setVerdict(null);
    setReveal(false);
    setHint(false);
    setListOpen(false);
  }, [dialect]);

  useEffect(() => {
    if (!cur && challenges.length) {
      const next = challenges.find((c) => !solved.includes(c.id)) ?? challenges[0];
      setCur(next);
      setSql(`-- ${next.title}\nSELECT\n  \nFROM ${next.tables[0]}\n`);
    } else if (cur && !challenges.some((c) => c.id === cur.id)) setCur(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challenges]);

  const exec = async (submit: boolean) => {
    if (!cur) return;
    setBusy(true);
    setErr(null);
    setVerdict(null);
    try {
      const translated = toDuck(sql, dialect, tables.map((t) => t.name)).sql.replace(/;\s*$/, "");
      const r = await runQuery(translated, 5000);
      setMine(r);
      if (submit) {
        const exp = await runQuery(cur.expected, 5000);
        const g = grade(r, exp, cur.checkOrder);
        setVerdict(g);
        useWorkspace.getState().updateArena((a) => {
          const first = g.pass && !a.solved.includes(cur.id);
          return { ...a, attempts: a.attempts + 1, solved: first ? [...a.solved, cur.id] : a.solved, xp: a.xp + (first ? cur.xp : 0) };
        });
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message.split("\n").slice(0, 3).join("\n") : String(e));
      setMine(null);
    } finally {
      setBusy(false);
    }
  };

  if (!tables.length) return <Empty icon={<Swords className="size-5" />} title="Load a schema first" body="Challenges are built from your workspace tables." />;
  const solution = cur ? fromDuck(cur.expected.replace(/\s+(FROM|JOIN|WHERE|GROUP BY|ORDER BY|QUALIFY|LIMIT|SELECT|WITH)\s/g, "\n$1 "), dialect).sql : "";

  return (
    <div className="grid min-h-0 gap-3 lg:grid-cols-[300px_minmax(0,1fr)]">
      <Panel title={`Challenges · ${challenges.filter((c) => solved.includes(c.id)).length}/${challenges.length}`} icon={<Target className="size-4" />} actions={<button className="text-[11px] text-zinc-500 lg:hidden" onClick={() => setListOpen((v) => !v)}>{listOpen ? "Hide" : "Show"}</button>} bodyClass={cx("overflow-auto p-2 lg:block", listOpen ? "block" : "hidden")}>
        <p className="px-1 pb-2 text-[11px] text-zinc-500">Built from your {tables.length} workspace tables{dbStatus === "ready" && loadedVersion >= 0 ? "" : " (loading data…)"}.</p>
        <div className="space-y-1">
          {challenges.map((c) => (
            <button key={c.id} onClick={() => pick(c)} className={cx("flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors", cur?.id === c.id ? "border-cyan-400/40 bg-cyan-400/5" : "border-transparent hover:bg-ink-800")}>
              {solved.includes(c.id) ? <CheckCircle2 className="size-4 shrink-0 text-emerald-400" /> : <span className="size-4 shrink-0 rounded-full border border-ink-600" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs text-zinc-200">{c.title}</span>
                <span className="text-[10px] text-zinc-500">+{c.xp} XP</span>
              </span>
              <Badge tone={diffTone[c.difficulty]}>{c.difficulty}</Badge>
            </button>
          ))}
        </div>
      </Panel>
      {cur && (
        <div className="flex min-w-0 flex-col gap-3">
          <Panel title={cur.title} icon={<Swords className="size-4" />} actions={<Badge tone={diffTone[cur.difficulty]}>{cur.difficulty} · {cur.xp} XP</Badge>} bodyClass="p-3 space-y-2">
            <p className="text-[13px] leading-relaxed text-zinc-300">{md(cur.prompt)}</p>
            <div className="flex flex-wrap gap-1.5">
              {cur.tables.map((tn) => {
                const t = tables.find((x) => x.name === tn);
                return t ? (
                  <details key={tn} className="rounded-lg border border-ink-700 bg-ink-850 px-2 py-1 text-[11px]">
                    <summary className="cursor-pointer font-mono text-cyan-300">{tn}</summary>
                    <div className="mt-1 font-mono text-[10.5px] leading-relaxed text-zinc-400">{t.columns.map((c) => `${c.name}${c.pk ? " (PK)" : c.fk ? ` → ${c.fk.table}` : ""}`).join(", ")}</div>
                  </details>
                ) : null;
              })}
            </div>
            {hint && <div className="flex gap-2 rounded-lg border border-cyan-400/20 bg-cyan-400/5 p-2 text-xs text-cyan-100/90"><Lightbulb className="mt-0.5 size-3.5 shrink-0 text-cyan-400" />{cur.hint}</div>}
          </Panel>
          <Panel className="min-h-[260px]" bodyClass="flex flex-col" title={<span className="text-xs">Your query</span>} actions={<span className="text-[11px] text-zinc-500">{dialect}</span>}>
            <div className="min-h-[180px] flex-1 overflow-auto">
              <CodeEditor value={sql} onChange={setSql} dialect={dialect} onRun={() => exec(true)} schema={Object.fromEntries(tables.map((t) => [t.name, t.columns.map((c) => c.name)]))} />
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-ink-700 px-3 py-2">
              <Button size="sm" variant="primary" onClick={() => exec(true)} loading={busy} disabled={dbStatus !== "ready"}>
                {!busy && <Send className="size-3.5" />} Submit
              </Button>
              <Button size="sm" onClick={() => exec(false)} disabled={busy || dbStatus !== "ready"}>
                <Play className="size-3.5" /> Run only
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setHint(true)}>
                <Lightbulb className="size-3.5" /> Hint
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setReveal((v) => !v)}>
                <Eye className="size-3.5" /> {reveal ? "Hide" : "Reveal"} solution
              </Button>
            </div>
          </Panel>
          {verdict && (
            <div className={cx("animate-rise flex items-start gap-3 rounded-xl border p-3", verdict.pass ? "border-emerald-400/40 bg-emerald-400/10" : "border-rose-400/40 bg-rose-400/10")}>
              {verdict.pass ? <Trophy className="size-5 shrink-0 text-emerald-300" /> : <XCircle className="size-5 shrink-0 text-rose-300" />}
              <div className="min-w-0 flex-1 text-xs">
                <div className={cx("text-sm font-semibold", verdict.pass ? "text-emerald-200" : "text-rose-200")}>{verdict.pass ? `Solved! +${cur.xp} XP` : "Not quite"}</div>
                <div className="text-zinc-300">{verdict.message}</div>
                {verdict.diffRow && (
                  <div className="mt-1.5 grid gap-1 font-mono text-[10.5px]">
                    <div className="truncate text-rose-200/80">yours:    {verdict.diffRow.yours.join(" | ")}</div>
                    <div className="truncate text-emerald-200/80">expected: {verdict.diffRow.expected.join(" | ")}</div>
                  </div>
                )}
              </div>
              {verdict.pass && (
                <Button size="sm" variant="emerald" onClick={() => { const i = challenges.findIndex((c) => c.id === cur.id); const next = challenges.slice(i + 1).find((c) => !solved.includes(c.id)) ?? challenges.find((c) => !solved.includes(c.id) && c.id !== cur.id); if (next) pick(next); }}>
                  Next <ChevronRight className="size-3.5" />
                </Button>
              )}
            </div>
          )}
          {err && <pre className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 font-mono text-[11px] whitespace-pre-wrap text-rose-200">{err}</pre>}
          {reveal && (
            <Panel title={<span className="text-xs">Reference solution ({dialect})</span>} bodyClass="max-h-64 overflow-auto">
              <CodeEditor value={solution} readOnly dialect={dialect} />
            </Panel>
          )}
          {mine && !err && (
            <Panel title={<span className="text-xs">Your result · {mine.rows.length} rows</span>} bodyClass="overflow-hidden">
              <ResultTable columns={mine.columns} rows={mine.rows} className="max-h-72" dense />
            </Panel>
          )}
        </div>
      )}
    </div>
  );
}

function shuffle<T>(a: T[]) {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

function DesignFlash() {
  const arena = useWorkspace((s) => s.arena);
  const topics = useMemo(() => ["All", ...new Set(FLASH.map((f) => f.topic))], []);
  const [topic, setTopic] = useState("All");
  const deck = useMemo(() => shuffle(FLASH.filter((f) => topic === "All" || f.topic === topic)), [topic]);
  const [i, setI] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const card: Flash | undefined = deck[i % Math.max(1, deck.length)];
  useEffect(() => {
    setI(0);
    setPicked(null);
  }, [topic]);
  if (!card) return null;
  const answer = (k: number) => {
    if (picked !== null) return;
    setPicked(k);
    const ok = k === card.answer;
    useWorkspace.getState().updateArena((a) => {
      const streak = ok ? a.streak + 1 : 0;
      return { ...a, answered: a.answered + 1, correct: a.correct + (ok ? 1 : 0), streak, bestStreak: Math.max(a.bestStreak, streak), xp: a.xp + (ok ? (card.level === "senior" ? 15 : 10) : 0) };
    });
  };
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {topics.map((t) => (
          <button key={t} onClick={() => setTopic(t)} className={cx("shrink-0 rounded-full border px-2.5 py-1 text-[11px]", topic === t ? "border-cyan-400/50 bg-cyan-400/10 text-cyan-200" : "border-ink-600 text-zinc-400 hover:text-zinc-200")}>
            {t}
          </button>
        ))}
      </div>
      <div key={card.id + i} className="animate-rise rounded-2xl border border-ink-600 bg-ink-900/90 p-4 md:p-5">
        <div className="mb-3 flex items-center gap-2">
          <Badge tone="violet">{card.topic}</Badge>
          <Badge tone={card.level === "senior" ? "rose" : "zinc"}>{card.level}</Badge>
          <span className="ml-auto flex items-center gap-1 text-xs text-amber-300">
            <Flame className="size-3.5" /> streak {arena.streak}
          </span>
        </div>
        <p className="text-[15px] leading-relaxed font-medium text-zinc-100">{card.q}</p>
        <div className="mt-4 grid gap-2">
          {card.options.map((o, k) => {
            const state = picked === null ? "idle" : k === card.answer ? "right" : k === picked ? "wrong" : "muted";
            return (
              <button key={k} onClick={() => answer(k)} disabled={picked !== null} className={cx("flex items-start gap-3 rounded-xl border px-3 py-2.5 text-left text-[13px] transition-colors", state === "idle" && "border-ink-600 bg-ink-850 hover:border-cyan-400/40 hover:bg-ink-800", state === "right" && "border-emerald-400/60 bg-emerald-400/10 text-emerald-100", state === "wrong" && "border-rose-400/60 bg-rose-400/10 text-rose-100", state === "muted" && "border-ink-700 opacity-50")}>
                <span className="mt-px grid size-5 shrink-0 place-items-center rounded-md border border-ink-600 font-mono text-[10px] text-zinc-400">{String.fromCharCode(65 + k)}</span>
                <span className="flex-1">{o}</span>
                {state === "right" && <CheckCircle2 className="size-4 shrink-0 text-emerald-300" />}
                {state === "wrong" && <XCircle className="size-4 shrink-0 text-rose-300" />}
              </button>
            );
          })}
        </div>
        {picked !== null && (
          <div className="animate-rise mt-4 rounded-xl border border-ink-700 bg-ink-850 p-3">
            <div className={cx("mb-1 text-sm font-semibold", picked === card.answer ? "text-emerald-300" : "text-rose-300")}>{picked === card.answer ? "Correct" : `The answer is ${String.fromCharCode(65 + card.answer)}`}</div>
            <p className="text-[12.5px] leading-relaxed text-zinc-300">{card.why}</p>
            <div className="mt-3 flex justify-end">
              <Button variant="primary" size="sm" onClick={() => (setI((x) => x + 1), setPicked(null))}>
                Next scenario <ChevronRight className="size-3.5" />
              </Button>
            </div>
          </div>
        )}
      </div>
      <p className="text-center text-[11px] text-zinc-500">
        Card {(i % deck.length) + 1} of {deck.length} · {FLASH.length} scenarios in total
      </p>
    </div>
  );
}

export default function ArenaModule() {
  const arena = useWorkspace((s) => s.arena);
  const [mode, setMode] = useState<"sql" | "design">("sql");
  useEffect(() => {
    const intent = useRuntime.getState().intent;
    if (intent === "arena:sql" || intent === "arena:design") {
      setMode(intent === "arena:sql" ? "sql" : "design");
      useRuntime.getState().set({ intent: null });
    }
  }, []);
  const acc = arena.answered ? Math.round((arena.correct / arena.answered) * 100) : 0;
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-3 p-3 md:p-4">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label="XP" value={arena.xp.toLocaleString()} tone="cyan" />
        <Stat label="SQL solved" value={arena.solved.length} tone="emerald" sub={`${arena.attempts} submissions`} />
        <Stat label="Design streak" value={<span className="flex items-center gap-1"><Flame className="size-4 text-amber-400" />{arena.streak}</span>} tone="amber" sub={`best ${arena.bestStreak}`} />
        <Stat label="Design accuracy" value={`${acc}%`} sub={`${arena.correct}/${arena.answered} answered`} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={mode} onChange={setMode} items={[{ id: "sql", label: "Live SQL Challenge", icon: <Swords className="size-3.5" /> }, { id: "design", label: "System Design Flash", icon: <Brain className="size-3.5" /> }]} />
        <button onClick={() => confirm("Reset XP, streaks and solved challenges?") && useWorkspace.getState().updateArena(() => ({ solved: [], attempts: 0, streak: 0, bestStreak: 0, answered: 0, correct: 0, xp: 0 }))} className="ml-auto inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-300">
          <RotateCcw className="size-3" /> Reset progress
        </button>
      </div>
      {mode === "sql" ? <SqlChallenge /> : <DesignFlash />}
      {mode === "sql" && useRuntime.getState().dbStatus === "loading" && (
        <div className="flex items-center gap-2 text-xs text-zinc-500">
          <Loader2 className="size-3 animate-spin" /> Loading tables into DuckDB…
        </div>
      )}
    </div>
  );
}
