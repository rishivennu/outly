"use client";
/**
 * R1450: one agent, eight parts of Outlly. The agent sits in the middle and a line runs to each module; the line to
 * the module in hand carries a moving dash (the only loop in this section, and it stops when the section leaves the
 * screen or the visitor asked for reduced motion). The picture walks round the modules by itself until the visitor
 * picks one. Each module says how far it goes today: "Works today", "With your approval" or "Partly available".
 * The lines are this page's own SVG, two drawings of the same hub: a tall one for phones, a wide one from 768px.
 */
import { useEffect, useRef, useState } from "react";
import { BrainCircuit, Captions, ChartNoAxesColumn, Inbox, Layers, MessageCircle, ScanSearch, SendHorizontal, type LucideIcon } from "lucide-react";
import { OutlyMark } from "@/components/brand/Logo";
import { Shell } from "@/components/marketing/bits";
import { ShinyText } from "@/components/ui/lightswind/ShinyText";
import { HERO, MODULES, MODULE_STATE_LABEL, ORCHESTRATION, type ModuleState } from "@/lib/marketing/agent-page";
import { reduced } from "@/lib/motion/prefs";
import { cn } from "@/lib/utils";
import { Head } from "./parts";
import s from "./agent.module.css";

const ICON: Record<string, LucideIcon> = { analysis: ScanSearch, captions: Captions, adapt: Layers, publishing: SendHorizontal, comments: MessageCircle, inbox: Inbox, analytics: ChartNoAxesColumn, intelligence: BrainCircuit };

/** Where each module sits, as a percentage of the hub: [x, y] from 768px (two columns either side of the agent) and
 *  [mx, my] on a phone (four above the agent, four below). Same order as MODULES. */
const WIDE: readonly [number, number][] = [[15, 12], [12, 37.5], [12, 62.5], [15, 88], [85, 12], [88, 37.5], [88, 62.5], [85, 88]];
const NARROW: readonly [number, number][] = [[25, 7], [75, 7], [25, 23], [75, 23], [25, 77], [75, 77], [25, 93], [75, 93]];

/** Lines from the middle of the agent to the middle of a module. Both ends sit under a solid box, so no trimming. */
const wide = ([x, y]: readonly [number, number]) => {
  const X = x * 10;
  const Y = y * 4.6;
  const mid = (500 + X) / 2;
  return `M500 230C${mid} 230 ${mid} ${Y} ${X} ${Y}`;
};
const narrow = ([x, y]: readonly [number, number]) => {
  const X = x * 3.6;
  const Y = y * 4.7;
  const mid = (235 + Y) / 2;
  return `M180 235C180 ${mid} ${X} ${mid} ${X} ${Y}`;
};

const STATE_STYLE: Record<ModuleState, string> = { today: "done", approval: "progress", partial: "attention" };

function Lines({ at, paths, viewBox, className }: { at: number; paths: readonly string[]; viewBox: string; className: string }) {
  return (
    <svg className={cn(s.hubLines, className)} viewBox={viewBox} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {paths.map((d, i) => (
        <path key={`w${i}`} d={d} className={s.wire} data-on={i === at ? "" : undefined} />
      ))}
      {paths.map((d, i) => (
        <path key={`f${i}`} d={d} className={s.flow} data-on={i === at ? "" : undefined} />
      ))}
    </svg>
  );
}

const WIDE_PATHS = WIDE.map(wide);
const NARROW_PATHS = NARROW.map(narrow);

export function Orchestration() {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState(false);
  const [live, setLive] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setLive(e.isIntersecting), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Walk round the modules while the hub is on screen, until the visitor picks one.
  useEffect(() => {
    if (!live || picked || reduced()) return;
    const id = window.setInterval(() => setAt((v) => (v + 1) % MODULES.length), 2600);
    return () => window.clearInterval(id);
  }, [live, picked]);

  const pick = (i: number) => {
    setPicked(true);
    setAt(i);
  };
  const m = MODULES[at];
  const Icon = ICON[m.id];

  return (
    <section id="workflow" className={cn(s.section, "scroll-mt-20")} aria-labelledby="workflow-title">
      <Shell>
        <Head no="05" id="workflow-title" eyebrow="Workflow orchestration" title={ORCHESTRATION.title} body={ORCHESTRATION.body} />

        <div data-fx="hub" className="mt-8 sm:mt-12">
          <div ref={ref} className={s.hub} data-live={live ? "1" : "0"} role="group" aria-label="The parts of Outlly the agent coordinates">
            <Lines at={at} paths={NARROW_PATHS} viewBox="0 0 360 470" className={s.hubNarrow} />
            <Lines at={at} paths={WIDE_PATHS} viewBox="0 0 1000 460" className={s.hubWide} />
            <div className={s.core}>
              <span className="grid justify-items-center gap-1.5">
                <OutlyMark size={40} tone="dark" />
                <span className="text-[11.5px] font-semibold uppercase tracking-[0.1em] text-[#dcff85]">Agent</span>
              </span>
            </div>
            {MODULES.map((mod, i) => {
              const I = ICON[mod.id];
              return (
                <button
                  key={mod.id}
                  type="button"
                  className={s.mod}
                  aria-pressed={i === at}
                  onClick={() => pick(i)}
                  style={{ ["--x" as string]: WIDE[i][0], ["--y" as string]: WIDE[i][1], ["--mx" as string]: NARROW[i][0], ["--my" as string]: NARROW[i][1] }}
                >
                  <span className={s.modIco} aria-hidden="true">
                    <I className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">{mod.name}</span>
                </button>
              );
            })}
          </div>

          <div className={cn(s.card, "mx-auto mt-6 flex max-w-[680px] items-start gap-3.5 p-4 sm:mt-8 sm:p-5")} aria-live={picked ? "polite" : "off"}>
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-lime text-black" aria-hidden="true">
              <Icon className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <h3 className="text-[16px] font-semibold leading-tight">{m.name}</h3>
                <span className={s.status} data-s={STATE_STYLE[m.state]}>
                  {MODULE_STATE_LABEL[m.state]}
                </span>
              </div>
              <p className="mt-1.5 min-h-[2.9em] text-[14.5px] leading-snug text-muted-foreground">{m.text}</p>
            </div>
          </div>
        </div>

        <div data-fx="stack" className="mx-auto mt-8 max-w-[760px] text-center sm:mt-10">
          <p className="display text-balance text-[clamp(1.25rem,1.6vw+0.9rem,1.75rem)] leading-tight">
            <ShinyText active={live} base="#eef2e6" highlight="#b5ff00" speed={5}>
              {HERO.message}
            </ShinyText>
          </p>
          <p className="mt-3 text-[13.5px] leading-relaxed text-muted-foreground">{ORCHESTRATION.note}</p>
        </div>
      </Shell>
    </section>
  );
}
