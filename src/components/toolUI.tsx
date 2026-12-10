/**
 * Shared furniture for the converter tools: the dark settings panel, the
 * segmented option buttons, sliders, the drop zone and the page/image card.
 *
 * Kept deliberately presentational so every tool can be re-skinned from one
 * place — the visual language is the same paper/ink/press system as the PDF
 * tool.
 */

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Loader2, RotateCw, Trash2, ChevronLeft, ChevronRight } from "lucide-react";

const EASE = [0.22, 1, 0.36, 1] as const;

/* ------------------------------------------------------------- settings */

export function SettingsPanel({
  label,
  children,
  footer,
}: {
  label: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <motion.aside
      initial={{ opacity: 0, x: -24 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.8, ease: EASE, delay: 0.1 }}
      className="rounded-3xl border border-ink bg-ink p-6 text-paper shadow-[0_30px_60px_-30px_rgba(27,24,19,0.5)] sm:p-7 lg:sticky lg:top-24"
      aria-label={label}
    >
      <div className="mb-7 flex items-center justify-between">
        <span className="font-mono text-[11px] font-medium tracking-[0.28em] text-paper/85">{label}</span>
        <span className="size-1.5 animate-pulse rounded-full bg-accent" />
      </div>
      {children}
      {footer && <div className="mt-7 border-t border-white/15 pt-5">{footer}</div>}
    </motion.aside>
  );
}

export function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-6 last:mb-0">
      <p className="mb-3 font-mono text-[10px] font-medium tracking-[0.25em] text-paper/70">{label}</p>
      {children}
    </div>
  );
}

export function Option({
  active,
  disabled,
  onClick,
  title,
  children,
  className = "",
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  title?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-pressed={active}
      className={`rounded-xl border px-3 py-2.5 text-left transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-40 ${
        active
          ? "border-accent bg-accent text-ink"
          : "border-white/25 bg-white/[0.05] text-paper hover:border-white/45 hover:bg-white/10"
      } ${className}`}
    >
      {children}
    </button>
  );
}

export function OptionRow({ children, cols = 3 }: { children: React.ReactNode; cols?: 2 | 3 | 4 }) {
  const grid = cols === 2 ? "grid-cols-2" : cols === 4 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3";
  return <div className={`grid ${grid} gap-2`}>{children}</div>;
}

export function Slider({
  label,
  value,
  min,
  max,
  step,
  suffix,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className="rounded-2xl border border-white/20 bg-white/[0.04] px-4 py-3.5">
      <div className="mb-2.5 flex items-baseline justify-between">
        <span className="font-mono text-[10px] tracking-[0.22em] text-paper/70">{label}</span>
        <span className="font-mono text-[11px] tabular-nums text-paper">
          {value}
          {suffix}
        </span>
      </div>
      <input
        type="range"
        className="press-range w-full"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ background: `linear-gradient(to right, #ff4a1c ${pct}%, rgba(252,250,244,0.22) ${pct}%)` }}
      />
    </div>
  );
}

export function TextField({
  label,
  value,
  onChange,
  placeholder,
  disabled,
  mono,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  disabled?: boolean;
  mono?: boolean;
}) {
  return (
    <label className="block">
      <span className="mb-2 block font-mono text-[10px] tracking-[0.25em] text-paper/70">{label}</span>
      <input
        type="text"
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full rounded-xl border border-white/25 bg-white/[0.06] px-3.5 py-2.5 text-sm text-paper outline-none transition-colors placeholder:text-paper/40 focus:border-accent ${
          mono ? "font-mono text-[12.5px]" : ""
        }`}
      />
    </label>
  );
}

/* -------------------------------------------------------------- buttons */

export function PrimaryButton({
  children,
  onClick,
  disabled,
  busy,
  className = "",
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  className?: string;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled || busy}
      className={`flex h-11 items-center justify-center gap-2 rounded-full bg-accent px-6 text-sm font-bold tracking-tight text-cream shadow-[0_12px_30px_-10px_rgba(255,74,28,0.7)] transition-all hover:-translate-y-0.5 hover:bg-ember active:translate-y-0 disabled:translate-y-0 disabled:opacity-45 disabled:shadow-none ${className}`}
    >
      {busy ? <Loader2 size={16} className="animate-spin" /> : null}
      {children}
    </button>
  );
}

export function GhostButton({
  children,
  onClick,
  disabled,
  title,
  className = "",
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`flex h-11 items-center justify-center gap-2 rounded-full border border-ink/15 bg-cream px-5 text-sm font-semibold text-ink2 transition-all hover:border-ink/40 hover:text-ink disabled:opacity-40 ${className}`}
    >
      {children}
    </button>
  );
}

/* -------------------------------------------------------------- dropzone */

export function Dropzone({
  onFiles,
  accept,
  multiple,
  title,
  hint,
  note,
  icon,
  big = true,
}: {
  onFiles: (files: File[]) => void;
  accept: string;
  multiple?: boolean;
  title: string;
  hint: string;
  note?: string;
  icon: React.ReactNode;
  big?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const depth = useRef(0);
  const [dragging, setDragging] = useState(false);

  const open = () => inputRef.current?.click();

  return (
    <div className="flex flex-col items-center gap-4">
      <div
        role="button"
        tabIndex={0}
        aria-label={title}
        onClick={open}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && open()}
        onDragEnter={(e) => {
          e.preventDefault();
          depth.current += 1;
          setDragging(true);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={(e) => {
          e.preventDefault();
          depth.current -= 1;
          if (depth.current <= 0) {
            depth.current = 0;
            setDragging(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          depth.current = 0;
          setDragging(false);
          onFiles(Array.from(e.dataTransfer.files ?? []));
        }}
        className={`flex w-full cursor-pointer flex-col items-center justify-center gap-4 rounded-[22px] border-2 border-dashed p-8 text-center transition-all duration-300 ${
          big ? "min-h-[280px]" : "min-h-[180px]"
        } ${dragging ? "border-accent bg-accent/[0.06]" : "border-ink/20 bg-cream hover:border-ink/45 hover:bg-ink/[0.02]"}`}
      >
        <motion.div
          animate={dragging ? { scale: 1.12, rotate: -4 } : { scale: 1 }}
          transition={{ type: "spring", stiffness: 300, damping: 18 }}
          className={`grid size-14 place-items-center rounded-2xl transition-colors ${
            dragging ? "bg-accent text-cream" : "bg-ink text-paper"
          }`}
        >
          {icon}
        </motion.div>
        <div>
          <p className="text-lg font-semibold tracking-tight">{dragging ? "Release to drop it in" : title}</p>
          <p className="mt-1 text-sm text-stone">
            or <span className="font-semibold text-accent underline underline-offset-4">browse your files</span>
          </p>
        </div>
        {note && <p className="max-w-md text-[13px] leading-relaxed text-ink2">{note}</p>}
      </div>
      <p className="font-mono text-[10px] tracking-[0.22em] text-stone">{hint}</p>
      <input
        ref={inputRef}
        type="file"
        className="hidden"
        accept={accept}
        multiple={multiple}
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
    </div>
  );
}

/* ----------------------------------------------------------------- cards */

export interface CardAction {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}

/**
 * A lazily-rendered, selectable card backed by a promise of a data URL.
 * Shared by the image picker and the PDF page list.
 */
export function MediaCard({
  index,
  label,
  selected,
  busy,
  ratio,
  getThumb,
  onToggle,
  actions = [],
  badge,
  disabled,
}: {
  index: number;
  label: string;
  selected: boolean;
  busy?: boolean;
  ratio: number;
  getThumb: (i: number) => Promise<string>;
  onToggle?: (i: number) => void;
  actions?: CardAction[];
  badge?: string;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [thumb, setThumb] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "700px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || thumb || failed) return;
    let alive = true;
    getThumb(index)
      .then((url) => alive && setThumb(url))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [visible, thumb, failed, index, getThumb]);

  return (
    <div
      ref={ref}
      style={{ aspectRatio: `${ratio}` }}
      className={`group relative overflow-hidden rounded-2xl border-2 bg-cream transition-all duration-200 ${
        selected ? "border-accent shadow-[0_18px_40px_-24px_rgba(27,24,19,0.55)]" : "border-line opacity-75 hover:opacity-100"
      }`}
    >
      <button
        type="button"
        disabled={disabled || !onToggle}
        onClick={() => onToggle?.(index)}
        aria-pressed={selected}
        aria-label={label}
        className="checker absolute inset-0 grid place-items-center"
      >
        {thumb ? (
          <img src={thumb} alt="" className="size-full object-contain" />
        ) : failed ? (
          <span className="px-3 text-center font-mono text-[9.5px] tracking-[0.16em] text-stone">CANNOT PREVIEW</span>
        ) : visible ? (
          <Loader2 size={18} className="animate-spin text-stone" />
        ) : (
          <span className="font-mono text-[10px] tracking-[0.2em] text-stone">{index + 1}</span>
        )}
      </button>

      <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-ink/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-paper">
        {String(index + 1).padStart(2, "0")}
      </span>
      {badge && (
        <span className="pointer-events-none absolute right-2 bottom-2 rounded-md bg-ink/80 px-1.5 py-0.5 font-mono text-[9.5px] tracking-[0.12em] text-paper">
          {badge}
        </span>
      )}

      {onToggle && (
        <span
          className={`pointer-events-none absolute right-2 top-2 grid size-6 place-items-center rounded-full border transition-all ${
            selected ? "border-accent bg-accent text-cream" : "border-line bg-cream/90 text-transparent group-hover:border-ink/40"
          }`}
        >
          <Check size={13} strokeWidth={3} />
        </span>
      )}

      {actions.length > 0 && (
        <div className="absolute inset-x-2 bottom-2 flex justify-end gap-1 opacity-0 transition-opacity group-hover:opacity-100">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              title={a.label}
              aria-label={a.label}
              onClick={a.onClick}
              className="grid size-7 place-items-center rounded-lg bg-ink/85 text-paper transition-colors hover:bg-accent hover:text-ink"
            >
              {a.icon}
            </button>
          ))}
        </div>
      )}

      {busy && (
        <span className="absolute inset-0 grid place-items-center bg-cream/70">
          <Loader2 size={20} className="animate-spin text-accent" />
        </span>
      )}
    </div>
  );
}

export const CardIcons = { RotateCw, Trash2, ChevronLeft, ChevronRight };

/* -------------------------------------------------------------- feedback */

export function ProgressStrip({ done, total, label }: { done: number; total: number; label: string }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="w-full">
      <div className="flex items-baseline justify-between font-mono text-[10.5px] tracking-[0.16em] text-ink2">
        <span>{label}</span>
        <span className="tabular-nums text-ink">
          {done}/{total}
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink/10">
        <motion.div className="h-full rounded-full bg-accent" animate={{ width: `${pct}%` }} transition={{ duration: 0.3 }} />
      </div>
    </div>
  );
}

export function Note({ tone = "info", children }: { tone?: "info" | "warn"; children: React.ReactNode }) {
  return (
    <AnimatePresence>
      <motion.p
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        className={`flex items-start gap-2 text-[12.5px] leading-relaxed ${
          tone === "warn" ? "text-ember" : "text-ink2"
        }`}
      >
        <span className="mt-[3px] block size-1.5 shrink-0 rounded-full bg-current" />
        <span>{children}</span>
      </motion.p>
    </AnimatePresence>
  );
}

export function ErrorBox({ message, onDismiss }: { message: string; onDismiss?: () => void }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      className="flex items-start justify-between gap-4 rounded-2xl border border-ember/35 bg-ember/[0.07] px-4 py-3 text-sm text-ember"
    >
      <span>{message}</span>
      {onDismiss && (
        <button onClick={onDismiss} className="font-mono text-[10px] tracking-[0.2em] hover:underline">
          DISMISS
        </button>
      )}
    </motion.div>
  );
}

export function StatRow({ items }: { items: Array<[string, string]> }) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 font-mono text-[10.5px] tracking-[0.14em] text-stone">
      {items.map(([k, v]) => (
        <span key={k}>
          {k} <span className="text-ink">{v}</span>
        </span>
      ))}
    </div>
  );
}
