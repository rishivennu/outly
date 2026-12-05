"use client";
/**
 * R1396 (user 12-05, from the Lightswind tag input): a list typed as chips. The old comma-separated boxes re-split the
 * text on every keystroke, so the comma just typed vanished, and the space before a second word went with it: "launch
 * week" could not be typed at all. Here a chip is made by Enter, a comma or leaving the field; pasting "a, b, c" makes
 * three; Backspace in an empty field takes the last chip back to edit; every chip has its own remove button. Repeats
 * (any case) are skipped. The list is announced politely as it changes. Reduced motion: chips appear without growing.
 */
import { useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { X } from "lucide-react";
import { T } from "@/lib/motion/tokens";
import { cn } from "@/lib/utils";

const SEP = /[,\n]/;

/** `list` plus every new item in `raw` (split on commas and new lines), normalised, without repeats, at most `max`. */
export function addChips(list: string[], raw: string, norm: (s: string) => string = (s) => s.trim(), max = Infinity): string[] {
  const out = [...list];
  for (const part of raw.split(SEP)) {
    const v = norm(part);
    if (!v || out.some((x) => x.toLowerCase() === v.toLowerCase())) continue;
    if (out.length >= max) break;
    out.push(v);
  }
  return out;
}

type Props = {
  id?: string;
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  /** Applied to each new chip (e.g. lower-case slugs). Empty after it means "skip". */
  normalize?: (s: string) => string;
  max?: number;
  /** Longest a single chip may be; a longer one is cut there (the box itself is not capped, so a pasted list fits). */
  maxLength?: number;
  className?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
};

export function ChipInput({ id, value, onChange, placeholder, normalize, max = 30, maxLength, className, ...aria }: Props) {
  const [draft, setDraft] = useState("");
  const [said, setSaid] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const reduce = useReducedMotion();
  const full = value.length >= max;

  const commit = (raw: string) => {
    const cut = (v: string) => (normalize ? normalize(v) : v.trim()).slice(0, maxLength ?? Infinity);
    const next = addChips(value, raw, cut, max);
    if (next.length > value.length) {
      onChange(next);
      setSaid(`Added ${next.slice(value.length).join(", ")}.`);
    } else if (raw.split(SEP).some((p) => cut(p))) {
      // nothing new: say why rather than dropping the text silently (a repeat of the same reason is still read)
      const why = full ? `No room: up to ${max}.` : "Already in the list.";
      setSaid((s) => (s === why ? `${why}\u00a0` : why));
    }
    setDraft("");
  };
  const remove = (i: number) => {
    const gone = value[i];
    onChange(value.filter((_, j) => j !== i));
    setSaid(`Removed ${gone}.`);
    input.current?.focus();
  };

  const fx = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1, transition: T.fade }, exit: { opacity: 0, transition: T.fade } }
    : { initial: { opacity: 0, scale: 0.85 }, animate: { opacity: 1, scale: 1, transition: T.menu }, exit: { opacity: 0, scale: 0.85, transition: T.menuExit } };

  return (
    <div
      className={cn(
        "relative flex min-h-12 w-full cursor-text flex-wrap items-center gap-1.5 rounded-2xl bg-secondary/60 px-2 py-1.5 field-edge transition focus-within:bg-secondary",
        // the ring sits on the whole field (chips and all) while its text box has keyboard focus
        "[&:has(input:focus-visible)]:outline [&:has(input:focus-visible)]:outline-2 [&:has(input:focus-visible)]:outline-offset-[3px] [&:has(input:focus-visible)]:outline-[hsl(var(--ring))]",
        className,
      )}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          input.current?.focus();
        }
      }}
    >
      {value.length > 0 && (
        <ul className="contents">
          <AnimatePresence initial={false} mode="popLayout">
            {value.map((v, i) => (
              <motion.li key={value.indexOf(v) === i ? v : `${v}#${i}`} {...fx} className="inline-flex max-w-full items-center gap-0.5 rounded-full bg-background py-1 pl-3 pr-1 text-[13px] font-medium shadow-[inset_0_0_0_1px_hsl(var(--border))]">
                <span className="truncate [overflow-wrap:anywhere]">{v}</span>
                <button
                  type="button"
                  aria-label={`Remove ${v}`}
                  onClick={() => remove(i)}
                  className="relative grid h-6 w-6 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground after:absolute after:-inset-2.5 after:content-[''] focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      )}
      <input
        ref={input}
        id={id}
        value={draft}
        placeholder={full ? `Up to ${max}` : value.length ? "" : placeholder}
        enterKeyHint="done"
        autoComplete="off"
        dir="auto"
        onChange={(e) => {
          const s = e.target.value;
          if (SEP.test(s)) commit(s);
          else setDraft(s);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault(); // never submits the form it sits in
            commit(draft);
          } else if (e.key === "Backspace" && !draft && value.length && !e.nativeEvent.isComposing) {
            e.preventDefault();
            const last = value[value.length - 1];
            onChange(value.slice(0, -1));
            setDraft(last);
            setSaid(`Editing ${last}.`);
          }
        }}
        onBlur={() => draft && commit(draft)}
        className="h-9 min-w-[7rem] flex-1 bg-transparent px-2 text-base text-foreground placeholder:text-muted-foreground/80 focus-visible:outline-none sm:text-[15px]"
        {...aria}
      />
      <span role="status" className="sr-only">{said}</span>
    </div>
  );
}
