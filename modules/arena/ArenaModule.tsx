"use client";
import { Check, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import CodeEditor from "@/components/CodeEditor";
import ResultTable from "@/components/ResultTable";
import { Button, cx, Empty, Notice, Page, Stat, Stats, Tabs } from "@/components/ui";
import { buildChallenges, FLASH, grade, type Challenge, type Flash, type GradeResult } from "@/lib/arena";
import { fromDuck, toDuck } from "@/lib/dialect";
import { runQuery } from "@/lib/duckdb";
import { useRuntime, useWorkspace } from "@/lib/store";
import type { QueryResult } from "@/lib/types";

function md(s: string) {
  return s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith("**") ? <strong key={i} className="font-semibold text-silk-100">{p.slice(2, -2)}</strong> : <span key={i}>{p}</span>));
}

const LEVEL = { easy: "text-good-300", medium: "text-warn-300", hard: "text-bad-300" } as const;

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

  if (!tables.length) return <Empty title="Load a schema first" body="The challenges are built from the tables in this workspace." />;
  const solution = cur ? fromDuck(cur.expected.replace(/\s+(FROM|JOIN|WHERE|GROUP BY|ORDER BY|QUALIFY|LIMIT|SELECT|WITH)\s/g, "\n$1 "), dialect).sql : "";
  const next = () => {
    const i = challenges.findIndex((c) => c.id === cur?.id);
    const n = challenges.slice(i + 1).find((c) => !solved.includes(c.id)) ?? challenges.find((c) => !solved.includes(c.id) && c.id !== cur?.id);
    if (n) pick(n);
  };
  const done = challenges.filter((c) => solved.includes(c.id)).length;

  return (
    <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[280px_minmax(0,1fr)]">
      <section>
        <div className="flex items-baseline justify-between">
          <h2 className="text-sm font-semibold text-silk-100">
            {done} of {challenges.length} solved
          </h2>
          <button type="button" className="rounded-sm text-sm text-thread-300 lg:hidden" onClick={() => setListOpen((v) => !v)}>
            {listOpen ? "Hide the list" : "All challenges"}
          </button>
        </div>
        <ul className={cx("mt-3 border-t border-ink-700 lg:block", listOpen ? "block" : "hidden")}>
          {challenges.map((c) => (
            <li key={c.id} className="border-b border-ink-700">
              <button type="button" aria-pressed={cur?.id === c.id} onClick={() => pick(c)} className={cx("flex w-full items-baseline gap-3 py-2.5 text-left text-sm transition-colors", cur?.id === c.id ? "text-thread-200" : "text-silk-300 hover:text-silk-100")}>
                <span className="min-w-0 flex-1">{c.title}</span>
                {solved.includes(c.id) ? <Check aria-label="Solved" className="size-4 shrink-0 translate-y-0.5 text-good-400" /> : <span className={cx("shrink-0 text-xs", LEVEL[c.difficulty])}>{c.difficulty}</span>}
              </button>
            </li>
          ))}
        </ul>
      </section>
      {cur && (
        <div className="min-w-0 space-y-5">
          <div>
            <h2 className="display text-lg text-silk-100">{cur.title}</h2>
            <p className="mt-2 max-w-[70ch] text-base leading-relaxed text-silk-300">{md(cur.prompt)}</p>
            <div className="mt-4 space-y-1.5">
              {cur.tables.map((tn) => {
                const t = tables.find((x) => x.name === tn);
                return t ? (
                  <p key={tn} className="text-xs leading-relaxed text-silk-500">
                    <span className="font-mono text-silk-200">{tn}</span> <span className="font-mono">{t.columns.map((c) => c.name).join(", ")}</span>
                  </p>
                ) : null;
              })}
            </div>
            {hint && <Notice tone="cyan" className="mt-4">{cur.hint}</Notice>}
          </div>
          <div className="overflow-hidden rounded-lg border border-ink-700 bg-ink-900">
            <div className="h-52 overflow-auto">
              <CodeEditor value={sql} onChange={setSql} dialect={dialect} onRun={() => exec(true)} schema={Object.fromEntries(tables.map((t) => [t.name, t.columns.map((c) => c.name)]))} />
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-ink-700 px-3 py-2">
              <Button size="sm" variant="primary" onClick={() => exec(true)} loading={busy} disabled={dbStatus !== "ready" || loadedVersion < 0}>
                Check my answer
              </Button>
              <Button size="sm" onClick={() => exec(false)} disabled={busy || dbStatus !== "ready"}>
                Just run it
              </Button>
              <span className="ml-auto flex gap-1">
                <Button size="sm" variant="ghost" onClick={() => setHint(true)}>
                  Hint
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setReveal((v) => !v)}>
                  {reveal ? "Hide the solution" : "Solution"}
                </Button>
              </span>
            </div>
          </div>
          {verdict && (
            <Notice tone={verdict.pass ? "emerald" : "rose"}>
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1 basis-60">
                  <p className={cx("font-semibold", verdict.pass ? "text-good-300" : "text-bad-300")}>{verdict.pass ? `Solved, ${cur.xp} points` : "Not quite"}</p>
                  <p className="text-silk-300">{verdict.message}</p>
                </div>
                {verdict.pass && (
                  <Button size="sm" onClick={next}>
                    Next <ChevronRight className="size-3.5" />
                  </Button>
                )}
              </div>
              {verdict.diffRow && (
                <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
                  <dt className="text-silk-500">Yours</dt>
                  <dd className="truncate font-mono text-silk-300">{verdict.diffRow.yours.join(", ")}</dd>
                  <dt className="text-silk-500">Expected</dt>
                  <dd className="truncate font-mono text-silk-300">{verdict.diffRow.expected.join(", ")}</dd>
                </dl>
              )}
            </Notice>
          )}
          {err && (
            <Notice tone="rose">
              <pre className="font-mono text-xs whitespace-pre-wrap">{err}</pre>
            </Notice>
          )}
          {reveal && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-silk-100">One way to do it</h3>
              <div className="overflow-hidden rounded-lg border border-ink-700 bg-ink-900">
                <CodeEditor value={solution} readOnly dialect={dialect} />
              </div>
            </div>
          )}
          {mine && !err && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-silk-100">
                Your result <span className="font-normal text-silk-500">{mine.rows.length} rows</span>
              </h3>
              <ResultTable columns={mine.columns} rows={mine.rows} className="max-h-80 rounded-lg border border-ink-700" dense />
            </div>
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
    <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[200px_minmax(0,1fr)]">
      <div className="flex gap-x-5 gap-y-1 overflow-x-auto lg:flex-col lg:items-start">
        {topics.map((t) => (
          <button key={t} type="button" aria-pressed={topic === t} onClick={() => setTopic(t)} className={cx("shrink-0 rounded-sm py-1 text-sm transition-colors", topic === t ? "text-thread-200" : "text-silk-400 hover:text-silk-100")}>
            {t}
          </button>
        ))}
      </div>
      <div key={card.id + i} className="max-w-3xl">
        <p className="text-xs text-silk-500">
          {card.topic}, {card.level} level, {(i % deck.length) + 1} of {deck.length}
        </p>
        <p className="mt-2 text-lg leading-snug font-medium text-silk-100">{card.q}</p>
        <div className="mt-6 border-t border-ink-700">
          {card.options.map((o, k) => {
            const state = picked === null ? "idle" : k === card.answer ? "right" : k === picked ? "wrong" : "muted";
            return (
              <button key={k} type="button" onClick={() => answer(k)} disabled={picked !== null} className={cx("flex w-full items-baseline gap-4 border-b border-ink-700 px-1 py-3.5 text-left text-base transition-colors", state === "idle" && "text-silk-200 hover:bg-ink-900", state === "right" && "text-good-300", state === "wrong" && "text-bad-300", state === "muted" && "text-silk-500")}>
                <span className="w-4 shrink-0 text-sm text-silk-500">{String.fromCharCode(65 + k)}</span>
                <span className="flex-1">{o}</span>
                {state === "right" && <span className="shrink-0 text-xs">correct</span>}
                {state === "wrong" && <span className="shrink-0 text-xs">your answer</span>}
              </button>
            );
          })}
        </div>
        {picked !== null && (
          <div className="mt-5">
            <p className="max-w-[70ch] text-base leading-relaxed text-silk-300">{card.why}</p>
            <Button variant="primary" className="mt-5" onClick={() => (setI((x) => x + 1), setPicked(null))}>
              Next question
            </Button>
          </div>
        )}
      </div>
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
  const reset = () => {
    const before = arena;
    useWorkspace.getState().updateArena(() => ({ solved: [], attempts: 0, streak: 0, bestStreak: 0, answered: 0, correct: 0, xp: 0 }));
    useRuntime.getState().toast("Progress reset", "info", { label: "Undo", run: () => useWorkspace.getState().updateArena(() => before) });
  };
  return (
    <Page className="gap-6">
      <div className="flex flex-wrap items-center gap-3 border-b border-ink-700">
        <Tabs label="Kind of practice" value={mode} onChange={setMode} className="-mb-px" items={[{ id: "sql", label: "SQL on your tables" }, { id: "design", label: "System design" }]} />
        {arena.xp + arena.attempts + arena.answered > 0 && (
          <Button size="sm" variant="ghost" className="ml-auto" onClick={reset}>
            Reset progress
          </Button>
        )}
      </div>
      {arena.xp + arena.attempts + arena.answered > 0 && (
        <Stats>
          <Stat label="Points" value={arena.xp.toLocaleString()} />
          <Stat label="SQL solved" value={arena.solved.length} sub={`in ${arena.attempts} tries`} />
          <Stat label="Design answers right" value={`${acc}%`} sub={`${arena.correct} of ${arena.answered}`} />
          <Stat label="In a row" value={arena.streak} sub={`best ${arena.bestStreak}`} />
        </Stats>
      )}
      {mode === "sql" ? <SqlChallenge /> : <DesignFlash />}
    </Page>
  );
}
