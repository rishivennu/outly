"use client";
import { useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";

/** R1563: the small controls the Editor's panels are made of. Each one is labelled and works with the keyboard. */

export function Section({ title, children, action, testid }: { title: string; children: React.ReactNode; action?: React.ReactNode; testid?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-testid={testid} className="rounded-2xl bg-card p-3 hairline">
      <div className="mb-2 flex min-h-8 items-center justify-between gap-2">
        <h3 id={id} className="text-[13px] font-semibold">
          {title}
        </h3>
        {action}
      </div>
      <div className="space-y-2.5">{children}</div>
    </section>
  );
}

/** A small text button for a panel header ("Reset"). */
export function Mini({ children, onClick, disabled, testid, label }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; testid?: string; label?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} data-testid={testid} aria-label={label} className="inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12px] font-semibold text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 touch:h-11 touch:px-3">
      {children}
    </button>
  );
}

/**
 * A slider with its value written beside it. `onDone` is called when the hand lets go, so a whole drag is one undo
 * step. Double-click puts it back to `reset`.
 */
export function Slider({ label, value, min, max, step, show, onChange, onDone, reset, disabled, testid }: { label: string; value: number; min: number; max: number; step: number; show: string; onChange: (v: number) => void; onDone?: () => void; reset?: number; disabled?: boolean; testid?: string }) {
  const id = useId();
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2">
      <label htmlFor={id} className="text-[12.5px] text-muted-foreground">
        {label}
      </label>
      <output htmlFor={id} className="text-[12.5px] tabular-nums">
        {show}
      </output>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, value))}
        disabled={disabled}
        data-testid={testid}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onDone}
        onKeyUp={onDone}
        onBlur={onDone}
        onDoubleClick={() => {
          if (reset === undefined) return;
          onChange(reset);
          onDone?.();
        }}
        className="col-span-2 h-8 w-full accent-[hsl(var(--lime))] disabled:opacity-40 touch:h-11"
      />
    </div>
  );
}

/** A number you can type. It keeps what is being typed ("-", "1.") until it is a number, and tidies up on leaving. */
export function Num({ label, value, onChange, onDone, min, max, step = 1, suffix, testid }: { label: string; value: number; onChange: (v: number) => void; onDone?: () => void; min?: number; max?: number; step?: number; suffix?: string; testid?: string }) {
  const id = useId();
  const [text, setText] = useState(String(value));
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!typing) setText(String(value));
  }, [value, typing]);
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-0.5 block text-[12px] text-muted-foreground">
        {label}
      </label>
      <div className="flex h-9 items-center rounded-lg bg-secondary/60 px-2 hairline focus-within:ring-2 focus-within:ring-ring touch:h-11">
        <input
          id={id}
          type="number"
          inputMode="decimal"
          value={text}
          min={min}
          max={max}
          step={step}
          data-testid={testid}
          onFocus={() => setTyping(true)}
          onChange={(e) => {
            setText(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value.trim() === "" || !Number.isFinite(n)) return;
            onChange(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n)));
          }}
          onBlur={() => {
            setTyping(false);
            onDone?.();
          }}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className="w-full min-w-0 bg-transparent text-[13px] tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
        />
        {suffix && <span className="pl-1 text-[12px] text-muted-foreground">{suffix}</span>}
      </div>
    </div>
  );
}

/** One of a few, as a row of pills. */
export function Seg<T extends string | number>({ label, value, options, onChange, testid, wrap }: { label: string; value: T | null; options: readonly { value: T; label: string; title?: string }[]; onChange: (v: T) => void; testid?: string; wrap?: boolean }) {
  return (
    <div role="radiogroup" aria-label={label} data-testid={testid} className={cn("flex gap-1 rounded-2xl bg-secondary/60 p-1", wrap && "flex-wrap")}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={value === o.value} title={o.title} onClick={() => value !== o.value && onChange(o.value)} className={cn("min-h-8 flex-1 rounded-xl px-2 text-[12.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11", value === o.value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** On or off. */
export function Toggle({ label, on, onChange, testid, hint }: { label: string; on: boolean; onChange: (v: boolean) => void; testid?: string; hint?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} data-testid={testid} onClick={() => onChange(!on)} className="flex min-h-9 w-full items-center justify-between gap-3 rounded-xl px-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11">
      <span className="min-w-0">
        <span className="block text-[12.5px]">{label}</span>
        {hint && <span className="block text-[11.5px] text-muted-foreground">{hint}</span>}
      </span>
      <span aria-hidden className={cn("relative h-5 w-9 shrink-0 rounded-full transition-colors", on ? "bg-lime" : "bg-[hsl(var(--foreground)/0.18)]")}>
        <span className={cn("absolute top-0.5 h-4 w-4 rounded-full bg-background shadow transition-[left]", on ? "left-[18px]" : "left-0.5")} />
      </span>
    </button>
  );
}

/** A colour: the system picker, with the #rrggbb beside it. */
export function Color({ label, value, onChange, onDone, testid }: { label: string; value: string; onChange: (hex: string) => void; onDone?: () => void; testid?: string }) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-2">
      <label htmlFor={id} className="text-[12.5px] text-muted-foreground">
        {label}
      </label>
      <span className="flex items-center gap-2">
        <span className="text-[12px] uppercase tabular-nums text-muted-foreground">{value}</span>
        <input id={id} type="color" value={value} data-testid={testid} onChange={(e) => /^#[0-9a-fA-F]{6}$/.test(e.target.value) && onChange(e.target.value)} onBlur={onDone} className="h-9 w-11 cursor-pointer rounded-lg bg-transparent p-0.5 hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11" />
      </span>
    </div>
  );
}

/** A labelled drop-down. */
export function Pick<T extends string | number>({ label, value, options, onChange, testid }: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (v: T) => void; testid?: string }) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-2">
      <label htmlFor={id} className="text-[12.5px] text-muted-foreground">
        {label}
      </label>
      <select
        id={id}
        value={String(value)}
        data-testid={testid}
        onChange={(e) => {
          const o = options.find((x) => String(x.value) === e.target.value);
          if (o) onChange(o.value);
        }}
        className="h-9 max-w-[62%] rounded-lg bg-secondary/60 px-2 text-[13px] hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11"
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}
