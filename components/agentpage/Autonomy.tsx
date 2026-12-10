"use client";
/**
 * R1450: "You decide how much your agent can do." Four levels as one radio group (arrow keys move between them); the
 * panel beside it says what the chosen level means, who does each kind of work, and how it maps to Outlly today.
 * The copy never promises more than the product does: publishing asks first at every level, and the notes under the
 * panel say that platforms and permissions set the ceiling.
 */
import { useRef, useState, type KeyboardEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Bot, Check, Info, ShieldCheck, SlidersHorizontal, UserRound, type LucideIcon } from "lucide-react";
import { Shell } from "@/components/marketing/bits";
import { AUTONOMY, AUTONOMY_NOTES, AUTONOMY_ROWS, WHO_LABEL, type Who } from "@/lib/marketing/agent-page";
import { T } from "@/lib/motion/tokens";
import { cn } from "@/lib/utils";
import { Head } from "./parts";
import s from "./agent.module.css";

const WHO_ICON: Record<Who, LucideIcon> = { agent: Bot, approval: ShieldCheck, you: UserRound, rules: SlidersHorizontal };

export function Autonomy() {
  const [at, setAt] = useState(0);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const reduce = useReducedMotion();
  const lv = AUTONOMY[at];
  const n = AUTONOMY.length;

  const onKey = (e: KeyboardEvent, i: number) => {
    const to = e.key === "ArrowDown" || e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowUp" || e.key === "ArrowLeft" ? (i + n - 1) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setAt(to);
    refs.current[to]?.focus();
  };

  return (
    <section id="control" className={cn(s.section, "scroll-mt-20")} aria-labelledby="control-title">
      <Shell>
        <Head
no="03"
          id="control-title"
          eyebrow="Autonomy and control"
          title="You decide how much your agent can do."
          body="Four levels, from suggestions only to routine work inside rules you set. Pick a level to see who does what."
        />
        <div data-fx="control" className="mx-auto mt-8 grid max-w-[1176px] gap-3.5 sm:mt-10 lg:grid-cols-[minmax(0,0.78fr)_minmax(0,1.22fr)] lg:gap-5">
          <div role="radiogroup" aria-label="Autonomy level" className="grid grid-cols-2 gap-2 lg:grid-cols-1 lg:content-start lg:gap-2.5">
            {AUTONOMY.map((a, i) => (
              <button
                key={a.id}
                ref={(el) => {
                  refs.current[i] = el;
                }}
                type="button"
                role="radio"
                aria-checked={i === at}
                tabIndex={i === at ? 0 : -1}
                onClick={() => setAt(i)}
                onKeyDown={(e) => onKey(e, i)}
                className={s.level}
              >
                <span className={s.levelNo} aria-hidden="true">
                  {a.level}
                </span>
                <span className="min-w-0">
                  <span className="block text-[11.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Level {a.level}</span>
                  <span className="block text-[14px] font-semibold leading-tight lg:text-[15.5px]">{a.name}</span>
                </span>
              </button>
            ))}
          </div>

          <div className={cn(s.card, "overflow-hidden p-4 sm:p-6")} aria-live="polite">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={lv.id} initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6 }} transition={T.menu}>
                <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
                  <div>
                    <p className="text-[12px] font-semibold uppercase tracking-[0.1em] text-lime">Level {lv.level} of {n}</p>
                    <h3 className="display mt-1 text-[1.5rem] leading-tight sm:text-[1.75rem]">{lv.name}</h3>
                  </div>
                  <div className={cn(s.meter, "w-[132px]")} role="img" aria-label={`Autonomy: ${lv.level} of ${n}`}>
                    {AUTONOMY.map((a) => (
                      <i key={a.id} data-on={a.level <= lv.level ? "" : undefined} />
                    ))}
                  </div>
                </div>
                <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">{lv.summary}</p>

                <ul className="mt-4 grid gap-2 sm:grid-cols-2">
                  {lv.points.map((p) => (
                    <li key={p} className="flex items-start gap-2 text-[14px] leading-snug">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-lime" aria-hidden="true" />
                      {p}
                    </li>
                  ))}
                </ul>

                <div className={cn(s.inset, "mt-5 p-3 sm:p-4")}>
                  <h4 className="text-[12px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Who does what</h4>
                  <dl className="mt-1 divide-y divide-white/[0.07]">
                    {AUTONOMY_ROWS.map((row, i) => {
                      const w = lv.who[i];
                      const Icon = WHO_ICON[w];
                      return (
                        <div key={row} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 py-2.5 last:pb-0">
                          <dt className="text-[14px]">{row}</dt>
                          <dd className={s.who} data-w={w}>
                            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                            {WHO_LABEL[w]}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </div>

                <p className="mt-4 flex items-start gap-2.5 text-[13.5px] leading-relaxed">
                  <span className={cn(s.tag, "mt-px shrink-0")}>In Outlly today</span>
                  <span className="text-muted-foreground">{lv.today}</span>
                </p>
              </motion.div>
            </AnimatePresence>
          </div>
        </div>

        <div data-fx="stack" className="mx-auto mt-4 grid max-w-[1176px] gap-2.5 sm:mt-5 md:grid-cols-3 md:gap-3.5">
          {AUTONOMY_NOTES.map((note) => (
            <p key={note} className={cn(s.inset, "flex items-start gap-2.5 p-3 text-[13.5px] leading-relaxed text-muted-foreground sm:p-3.5")}>
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-lime" aria-hidden="true" />
              {note}
            </p>
          ))}
        </div>
      </Shell>
    </section>
  );
}
