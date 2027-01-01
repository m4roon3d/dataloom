"use client";
import { ChevronDown, Loader2, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

type Variant = "primary" | "secondary" | "accent" | "ghost" | "danger";

/** One primary button per view. Everything else is quieter. */
export function Button({ variant = "secondary", size = "md", loading, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md"; loading?: boolean }) {
  const v = {
    primary: "bg-primary text-primary-ink hover:bg-primary-hover",
    accent: "border border-thread-500/70 text-thread-200 hover:border-thread-400 hover:bg-thread-400/10",
    secondary: "border border-ink-600 text-silk-200 hover:border-silk-600 hover:bg-ink-800",
    ghost: "text-silk-400 hover:bg-ink-800 hover:text-silk-100",
    danger: "text-bad-300 hover:bg-bad-400/10",
  }[variant];
  const s = size === "sm" ? "h-8 px-2.5 text-xs gap-1.5 pointer-coarse:h-10 pointer-coarse:px-3" : "h-9 px-3.5 text-sm gap-2 pointer-coarse:h-11";
  return (
    <button type="button" {...rest} disabled={rest.disabled || loading} className={cx("inline-flex shrink-0 items-center justify-center rounded-md font-medium whitespace-nowrap transition-colors select-none disabled:opacity-45", v, s, className)}>
      {loading ? <Loader2 className="size-3.5 animate-spin" /> : null}
      {children}
    </button>
  );
}

/** Square button that only holds an icon. The label is required, for screen readers and the tooltip. */
export function IconButton({ label, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} {...rest} className={cx("grid size-8 shrink-0 place-items-center rounded-md text-silk-400 transition-colors hover:bg-ink-800 hover:text-silk-100 disabled:opacity-45 pointer-coarse:size-10", className)}>
      {children}
    </button>
  );
}

export type Tone = "zinc" | "cyan" | "emerald" | "amber" | "rose" | "violet";
const toneText: Record<Tone, string> = { zinc: "text-silk-400", cyan: "text-thread-300", emerald: "text-good-300", amber: "text-warn-300", rose: "text-bad-300", violet: "text-note-300" };
const toneBg: Record<Tone, string> = { zinc: "bg-ink-800", cyan: "bg-thread-400/12", emerald: "bg-good-400/12", amber: "bg-warn-400/12", rose: "bg-bad-400/12", violet: "bg-note-400/12" };

export function Badge({ children, tone = "zinc", className }: { children: ReactNode; tone?: Tone; className?: string }) {
  return <span className={cx("inline-flex items-center gap-1 rounded px-1.5 py-px text-2xs font-medium whitespace-nowrap", toneText[tone], toneBg[tone], className)}>{children}</span>;
}

/** A working surface with an optional title line. */
export function Panel({ title, actions, children, className, bodyClass }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string }) {
  return (
    <section className={cx("flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-ink-700 bg-ink-900", className)}>
      {(title || actions) && (
        <header className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b border-ink-700 px-4 py-1.5">
          <div className="min-w-0 truncate text-sm font-semibold text-silk-100">{title}</div>
          <div className="ml-auto flex items-center gap-1">{actions}</div>
        </header>
      )}
      <div className={cx("min-h-0 min-w-0 flex-1", bodyClass)}>{children}</div>
    </section>
  );
}

/** Tabs are words on a line; the active one carries the thread. */
export function Tabs<T extends string>({ value, onChange, items, size = "md", className, label }: { value: T; onChange: (v: T) => void; items: { id: T; label: ReactNode; icon?: ReactNode }[]; size?: "sm" | "md"; className?: string; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent) => {
    const i = items.findIndex((x) => x.id === value);
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const n = (to + items.length) % items.length;
    onChange(items[n].id);
    (ref.current?.children[n] as HTMLElement | undefined)?.focus();
  };
  return (
    <div ref={ref} role="tablist" aria-label={label} onKeyDown={onKey} className={cx("flex max-w-full gap-1 overflow-x-auto [scrollbar-width:none]", className)}>
      {items.map((it) => {
        const on = value === it.id;
        return (
          <button
            key={it.id}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(it.id)}
            className={cx(
              "relative inline-flex items-center gap-1.5 font-medium whitespace-nowrap transition-colors after:absolute after:inset-x-2 after:bottom-0 after:h-[1.5px] after:rounded-full after:transition-colors focus-visible:-outline-offset-2",
              size === "sm" ? "px-2 py-2 text-xs pointer-coarse:py-2.5" : "px-2.5 py-2.5 text-sm",
              on ? "text-silk-100 after:bg-thread-400" : "text-silk-500 after:bg-transparent hover:text-silk-200",
            )}
          >
            {it.label}
          </button>
        );
      })}
    </div>
  );
}

/** A small either/or control for how something is shown. */
export function Segmented<T extends string>({ value, onChange, items, className, label }: { value: T; onChange: (v: T) => void; items: { id: T; label: ReactNode; title?: string }[]; className?: string; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cx("inline-flex max-w-full overflow-x-auto rounded-md border border-ink-600 p-0.5 [scrollbar-width:none]", className)}>
      {items.map((it) => (
        <button key={it.id} type="button" role="radio" aria-checked={value === it.id} title={it.title} onClick={() => onChange(it.id)} className={cx("rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors focus-visible:-outline-offset-2 pointer-coarse:py-2", value === it.id ? "bg-ink-700 text-silk-100" : "text-silk-400 hover:text-silk-100")}>
          {it.label}
        </button>
      ))}
    </div>
  );
}

export const fieldClass = "h-9 w-full min-w-0 rounded-md border border-ink-600 bg-ink-850 px-2.5 text-sm text-silk-100 transition-colors placeholder:text-silk-600 hover:border-silk-600 focus:border-thread-500 pointer-coarse:h-11";

export function Select<T extends string>({ value, onChange, options, className, label, mono, children }: { value: T; onChange: (v: T) => void; options?: { id: T; label: string }[]; className?: string; label: string; mono?: boolean; children?: ReactNode }) {
  return (
    <span className={cx("relative inline-flex min-w-0 items-center", className)}>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)} className={cx(fieldClass, "appearance-none truncate pr-8", mono && "font-mono text-xs")}>
        {children ??
          options?.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 size-3.5 text-silk-500" />
    </span>
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cx("min-w-0", className)}>
      <div className="mb-1.5 text-xs font-medium text-silk-300">{label}</div>
      {children}
      {hint && <p className="mt-1.5 text-xs leading-relaxed text-silk-500">{hint}</p>}
    </div>
  );
}

export function Empty({ title, body, action }: { icon?: ReactNode; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-full min-h-48 flex-col items-center justify-center px-6 py-10 text-center">
      <p className="display text-base text-silk-100">{title}</p>
      {body && <p className="mt-1.5 max-w-[46ch] text-sm leading-relaxed text-silk-400">{body}</p>}
      {action && <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-ink-600 px-1.5 py-px font-sans text-2xs text-silk-500">{children}</kbd>;
}

/** Figures side by side, parted by hairlines instead of boxes. */
export function Stats({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cx("flex flex-wrap gap-x-8 gap-y-4 rounded-lg border border-ink-700 bg-ink-900 px-5 py-4", className)}>{children}</dl>;
}
export function Stat({ label, value, tone = "zinc", sub }: { label: string; value: ReactNode; tone?: Tone; sub?: ReactNode }) {
  return (
    <div className="flex min-w-20 flex-col-reverse justify-end">
      <dt className="text-xs text-silk-500">
        {label}
        {sub && <span className="block">{sub}</span>}
      </dt>
      <dd className={cx("display text-lg tabular-nums", tone === "zinc" ? "text-silk-100" : toneText[tone])}>{value}</dd>
    </div>
  );
}

export function Notice({ tone = "zinc", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  const bar = { zinc: "border-silk-600", cyan: "border-thread-400", emerald: "border-good-400", amber: "border-warn-400", rose: "border-bad-400", violet: "border-note-400" }[tone];
  return <div role={tone === "rose" ? "alert" : undefined} className={cx("border-l-2 bg-ink-850 px-3.5 py-2.5 text-sm leading-relaxed text-silk-200", bar, className)}>{children}</div>;
}

// ---------------- overlays ----------------

/** Keep keyboard focus inside an open layer, close it on Escape and give focus back afterwards. */
function useLayer(open: boolean, close: () => void, trap = true) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const items = () => [...(el?.querySelectorAll<HTMLElement>('button:not(:disabled), [href], input:not(:disabled), select, textarea, [tabindex]:not([tabindex="-1"])') ?? [])].filter((x) => x.offsetParent !== null);
    if (trap && !el?.contains(document.activeElement)) (el?.querySelector<HTMLElement>("[data-autofocus]") ?? el)?.focus({ preventScroll: true });
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
      } else if (trap && e.key === "Tab") {
        const f = items();
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === el)) e.preventDefault(), last.focus();
        else if (!e.shiftKey && document.activeElement === last) e.preventDefault(), first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (trap) before?.focus?.({ preventScroll: true });
    };
  }, [open, trap]);
  return ref;
}

/** A dialog on wide screens, a sheet from the bottom edge on phones. */
export function Dialog({ open = true, onClose, title, subtitle, actions, children, footer, size = "md", bodyClass }: { open?: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; footer?: ReactNode; size?: "sm" | "md" | "lg" | "xl"; bodyClass?: string }) {
  const ref = useLayer(open, onClose);
  const id = useId();
  if (!open) return null;
  const w = { sm: "sm:max-w-md", md: "sm:max-w-xl", lg: "sm:max-w-3xl", xl: "sm:max-w-6xl sm:h-[86vh]" }[size];
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-[rgb(var(--shade)/0.55)] sm:items-center sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} className={cx("animate-sheet flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-xl border border-ink-600 bg-ink-900 shadow-[0_24px_80px_-12px_rgb(var(--shade)/0.6)] outline-none sm:rounded-xl", size === "xl" && "h-[92dvh]", w)}>
        <header className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-ink-700 py-3.5 pr-3 pl-5">
          <div className="min-w-0 flex-1 basis-52">
            <h2 id={id} className="display text-base text-silk-100">
              {title}
            </h2>
            {subtitle && <p className="mt-0.5 text-xs text-silk-500">{subtitle}</p>}
          </div>
          <div className="flex items-center gap-1.5">
            {actions}
            <IconButton label="Close" onClick={onClose}>
              <X className="size-4" />
            </IconButton>
          </div>
        </header>
        <div className={cx("min-h-0 flex-1 overflow-auto", bodyClass)}>{children}</div>
        {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-ink-700 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</footer>}
      </div>
    </div>
  );
}

export interface MenuItem {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
}

/** A button that opens a short list of choices. */
export function Menu({ trigger, items, label, align = "left", width = "w-64", className, buttonClass }: { trigger: ReactNode; items: (MenuItem | "line")[]; label: string; align?: "left" | "right"; width?: string; className?: string; buttonClass?: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useLayer(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const out = (e: PointerEvent) => !root.current?.contains(e.target as globalThis.Node) && setOpen(false);
    document.addEventListener("pointerdown", out);
    return () => document.removeEventListener("pointerdown", out);
  }, [open]);
  const move = (e: KeyboardEvent) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const f = [...(list.current?.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)") ?? [])];
    const i = f.indexOf(document.activeElement as HTMLElement);
    f[e.key === "Home" ? 0 : e.key === "End" ? f.length - 1 : (i + (e.key === "ArrowDown" ? 1 : -1) + f.length) % f.length]?.focus();
  };
  return (
    <div ref={root} className={cx("relative", className)}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen((v) => !v)} className={buttonClass}>
        {trigger}
      </button>
      {open && (
        <div ref={list} role="menu" aria-label={label} tabIndex={-1} onKeyDown={move} className={cx("animate-rise absolute top-full z-50 mt-1.5 max-h-[70dvh] max-w-[calc(100vw-1.5rem)] overflow-auto rounded-lg border border-ink-600 bg-ink-850 p-1 shadow-[0_16px_48px_-12px_rgb(var(--shade)/0.55)] outline-none", width, align === "right" ? "right-0" : "left-0")}>
          {items.map((it, i) =>
            it === "line" ? (
              <div key={`line${i}`} className="mx-2 my-1 h-px bg-ink-700" />
            ) : (
              <button
                key={it.id}
                type="button"
                role={it.selected === undefined ? "menuitem" : "menuitemradio"}
                aria-checked={it.selected}
                disabled={it.disabled}
                onClick={() => {
                  setOpen(false);
                  it.run();
                }}
                className={cx("flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors hover:bg-ink-700/70 focus-visible:bg-ink-700/70 focus-visible:outline-none disabled:opacity-45", it.danger ? "text-bad-300" : "text-silk-200")}
              >
                {it.icon && <span className="mt-0.5 shrink-0 text-silk-500">{it.icon}</span>}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{it.label}</span>
                  {it.hint && <span className="mt-0.5 block text-xs leading-snug text-silk-500">{it.hint}</span>}
                </span>
                {it.selected && <span aria-hidden className="mt-2 h-[1.5px] w-3 shrink-0 rounded-full bg-thread-400" />}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** The frame most pages use: a readable measure with room around it. */
export function Page({ children, className, wide }: { children: ReactNode; className?: string; wide?: boolean }) {
  return <div className={cx("mx-auto flex w-full flex-col gap-4 px-4 py-4 md:px-6 md:py-5", wide ? "max-w-[1680px]" : "max-w-7xl", className)}>{children}</div>;
}
