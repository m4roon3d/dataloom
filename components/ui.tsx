"use client";
import { Loader2 } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

type Variant = "primary" | "secondary" | "ghost" | "danger" | "emerald";

export function Button({ variant = "secondary", size = "md", loading, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md"; loading?: boolean }) {
  const v = {
    primary: "bg-cyan-400 text-ink-950 hover:bg-cyan-300 font-semibold shadow-[0_0_0_1px_rgba(34,211,238,.4),0_8px_24px_-8px_rgba(34,211,238,.5)]",
    emerald: "bg-emerald-400 text-ink-950 hover:bg-emerald-300 font-semibold",
    secondary: "bg-ink-800 text-zinc-200 hover:bg-ink-700 border border-ink-600",
    ghost: "text-zinc-400 hover:text-zinc-100 hover:bg-ink-800",
    danger: "text-rose-300 hover:bg-rose-500/10 border border-rose-500/30",
  }[variant];
  const s = size === "sm" ? "h-7 px-2.5 text-xs gap-1.5" : "h-9 px-3.5 text-sm gap-2";
  return (
    <button {...rest} disabled={rest.disabled || loading} className={cx("inline-flex items-center justify-center rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap select-none", v, s, className)}>
      {loading ? <Loader2 className="size-3.5 animate-spin" /> : null}
      {children}
    </button>
  );
}

export function Badge({ children, tone = "zinc", className }: { children: ReactNode; tone?: "zinc" | "cyan" | "emerald" | "amber" | "rose" | "violet"; className?: string }) {
  const t = {
    zinc: "bg-ink-700 text-zinc-300 border-ink-600",
    cyan: "bg-cyan-400/10 text-cyan-300 border-cyan-400/25",
    emerald: "bg-emerald-400/10 text-emerald-300 border-emerald-400/25",
    amber: "bg-amber-400/10 text-amber-300 border-amber-400/25",
    rose: "bg-rose-400/10 text-rose-300 border-rose-400/25",
    violet: "bg-violet-400/10 text-violet-300 border-violet-400/25",
  }[tone];
  return <span className={cx("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium leading-none tracking-wide", t, className)}>{children}</span>;
}

export function Panel({ title, icon, actions, children, className, bodyClass }: { title?: ReactNode; icon?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string }) {
  return (
    <section className={cx("flex min-h-0 flex-col rounded-xl border border-ink-700 bg-ink-900/80", className)}>
      {(title || actions) && (
        <header className="flex min-h-11 items-center gap-2 border-b border-ink-700 px-3 py-1.5">
          {icon && <span className="text-cyan-400">{icon}</span>}
          <h2 className="truncate text-[13px] font-semibold text-zinc-100">{title}</h2>
          <div className="ml-auto flex items-center gap-1.5">{actions}</div>
        </header>
      )}
      <div className={cx("min-h-0 flex-1", bodyClass)}>{children}</div>
    </section>
  );
}

export function Tabs<T extends string>({ value, onChange, items, size = "md", className }: { value: T; onChange: (v: T) => void; items: { id: T; label: ReactNode; icon?: ReactNode }[]; size?: "sm" | "md"; className?: string }) {
  return (
    <div className={cx("inline-flex rounded-lg border border-ink-600 bg-ink-850 p-0.5", className)} role="tablist">
      {items.map((it) => (
        <button
          key={it.id}
          role="tab"
          aria-selected={value === it.id}
          onClick={() => onChange(it.id)}
          className={cx("inline-flex items-center gap-1.5 rounded-md font-medium transition-colors whitespace-nowrap", size === "sm" ? "px-2 py-1 text-[11px]" : "px-2.5 py-1.5 text-xs", value === it.id ? "bg-ink-700 text-cyan-300 shadow-sm" : "text-zinc-400 hover:text-zinc-200")}
        >
          {it.icon}
          {it.label}
        </button>
      ))}
    </div>
  );
}

export function Select<T extends string>({ value, onChange, options, className, label }: { value: T; onChange: (v: T) => void; options: { id: T; label: string }[]; className?: string; label?: string }) {
  return (
    <label className={cx("relative inline-flex items-center", className)}>
      {label && <span className="sr-only">{label}</span>}
      <select value={value} onChange={(e) => onChange(e.target.value as T)} className="h-9 w-full appearance-none rounded-lg border border-ink-600 bg-ink-800 pl-3 pr-8 text-sm text-zinc-200 outline-none focus:border-cyan-400/60">
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <svg className="pointer-events-none absolute right-2.5 size-3.5 text-zinc-500" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M4 6l4 4 4-4" />
      </svg>
    </label>
  );
}

export function Empty({ icon, title, body, action }: { icon: ReactNode; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 p-6 text-center">
      <div className="mb-1 grid size-11 place-items-center rounded-xl border border-ink-600 bg-ink-800 text-zinc-400">{icon}</div>
      <p className="text-sm font-medium text-zinc-200">{title}</p>
      {body && <p className="max-w-sm text-xs leading-relaxed text-zinc-500">{body}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-ink-600 bg-ink-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">{children}</kbd>;
}

export function Stat({ label, value, tone = "zinc", sub }: { label: string; value: ReactNode; tone?: "zinc" | "cyan" | "emerald" | "amber" | "rose"; sub?: ReactNode }) {
  const c = { zinc: "text-zinc-100", cyan: "text-cyan-300", emerald: "text-emerald-300", amber: "text-amber-300", rose: "text-rose-300" }[tone];
  return (
    <div className="rounded-xl border border-ink-700 bg-ink-850 px-3 py-2.5">
      <div className="text-[10.5px] font-medium uppercase tracking-wider text-zinc-500">{label}</div>
      <div className={cx("mt-0.5 font-mono text-lg font-semibold tabular-nums", c)}>{value}</div>
      {sub && <div className="text-[11px] text-zinc-500">{sub}</div>}
    </div>
  );
}
