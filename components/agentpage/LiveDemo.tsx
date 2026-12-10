"use client";
/**
 * R1450: the guided demo, the main part of the Outlly Agent page. Four panels: the creator's instruction (A), the
 * agent's activity as a timeline of twelve steps (B), the content it prepared for three platforms (C) and the
 * approval that everything waits for (D). The state is lib/marketing/agent-page.ts demoReducer, held in the
 * visitor's tab (demo-store.tsx). There is no request anywhere in this file: "Approve content" moves the timeline
 * on and changes a label to "Scheduled ... (demo)", and that is all it can do.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowDown, CalendarClock, Check, ChevronDown, Clock3, Eye, Info, LoaderCircle, Minus, PencilLine, RotateCcw, SendHorizontal, ShieldCheck, SkipForward, X } from "lucide-react";
import { Shell } from "@/components/marketing/bits";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { PlanStatusIcon, PlanStatusPop } from "@/components/ui/agent-plan";
import { AnimatedTabIndicator } from "@/components/ui/easy/AnimatedTabs";
import { Stepper } from "@/components/ui/easy/Stepper";
import { BorderBeam } from "@/components/ui/lightswind/BorderBeam";
import { NumberTicker } from "@/components/ui/number-ticker";
import {
  DEMO_PLATFORMS,
  DEMO_STEPS,
  PREVIEWS,
  PUBLISH_LABEL,
  SCENARIOS,
  atGate,
  detailOf,
  finished,
  gateOf,
  progressOf,
  publishOf,
  running,
  statusOf,
  stepsOf,
  type DemoPlatform,
  type PublishState,
  type ScenarioId,
  type StepStatus,
} from "@/lib/marketing/agent-page";
import { T } from "@/lib/motion/tokens";
import { cn } from "@/lib/utils";
import { glideTo, useDemo } from "./demo-store";
import { Head, StatusChip, Tag, Thumb } from "./parts";
import s from "./agent.module.css";

const PICK: readonly [ScenarioId, string][] = [["main", "Full workflow"], ["creator", "Creator"], ["business", "Small business"], ["agency", "Agency"]];
const PHASES = [{ label: "Instruct" }, { label: "Agent prepares" }, { label: "You approve" }, { label: "Agent follows through" }];
const LABEL = Object.fromEntries(DEMO_STEPS.map((d) => [d.id, d.label])) as Record<string, string>;
const PUBLISH_STYLE: Record<PublishState, StepStatus> = { none: "waiting", preparing: "progress", ready: "approval", scheduled: "done", rejected: "skipped", draft: "waiting" };
const PUBLISH_ICON = { none: Clock3, preparing: LoaderCircle, ready: Eye, scheduled: CalendarClock, rejected: Minus, draft: Clock3 } as const;

/** A: what the creator gave the agent. */
function InstructionPanel() {
  const { state, send } = useDemo();
  const id = useId();
  const sc = SCENARIOS[state.scenario];
  return (
    <section className={cn(s.card, s.pa, "p-4 sm:p-5")} aria-labelledby={id}>
      <header className="flex items-center justify-between gap-3">
        <h3 id={id} className="text-[15px] font-semibold">
          Creator instruction
        </h3>
        <Tag>Sample data</Tag>
      </header>

      <div role="group" aria-label="Choose a sample instruction" className="mt-3 flex flex-wrap gap-1.5">
        {PICK.map(([sid, label]) => (
          <button
            key={sid}
            type="button"
            aria-pressed={state.scenario === sid}
            onClick={() => send({ type: "scenario", id: sid })}
            className={cn(
              "inline-flex min-h-8 items-center rounded-full border px-3 text-[12.5px] font-medium transition-colors touch:min-h-11",
              state.scenario === sid ? "border-lime/60 bg-lime/[0.12] text-foreground" : "border-white/10 bg-white/[0.03] text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div className={cn(s.inset, "mt-3 flex items-center gap-3 p-2.5")}>
        <Thumb kind={sc.thumb} length={sc.length} className="w-14 shrink-0 !rounded-xl" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium">{sc.file}</p>
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[12.5px] text-muted-foreground">
            <span className="inline-flex items-center gap-1 font-medium text-[#93e6a9]">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              Uploaded
            </span>
            <span>Vertical video, sample file</span>
          </p>
        </div>
      </div>

      <figure className="mt-3">
        <figcaption className="text-[12px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">{sc.who} says</figcaption>
        <blockquote className="mt-1.5 rounded-2xl rounded-bl-md bg-lime/[0.09] px-3.5 py-3 text-[14.5px] leading-relaxed text-[#eef7d8]">{sc.instruction}</blockquote>
      </figure>

      {sc.limit && (
        <p className="mt-3 flex gap-2 rounded-xl border border-[#ffb547]/25 bg-[#ffb547]/[0.06] px-3 py-2.5 text-[13px] leading-snug text-[#ffd699]">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {sc.limit}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {state.started ? (
          <>
            <span className={cn(s.btn, s.btnGhost, "pointer-events-none flex-1")}>
              <Check className="h-4 w-4 text-lime" aria-hidden="true" />
              Instruction sent
            </span>
            <button type="button" className={cn(s.btn, s.btnGhost)} onClick={() => send({ type: "reset" })}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Reset
            </button>
          </>
        ) : (
          <button type="button" className={cn(s.btn, s.btnLime, "flex-1")} onClick={() => send({ type: "send" })}>
            <SendHorizontal className="h-4 w-4" aria-hidden="true" />
            Send instruction
          </button>
        )}
      </div>
    </section>
  );
}

/** B: the agent's work, one step after another. */
function ActivityPanel() {
  const { state } = useDemo();
  const id = useId();
  const [all, setAll] = useState(false);
  const steps = stepsOf(state);
  const n = steps.length;
  const gate = gateOf(state);
  const live = running(state);
  const focus = Math.min(state.cursor, n - 1);
  const from = Math.max(0, Math.min(focus - 1, n - 4));
  const summary = !state.started
    ? "Waiting for your instruction"
    : finished(state)
      ? "Finished"
      : state.decision === "rejected"
        ? "Stopped: you rejected the content"
        : state.decision === "later"
          ? "Paused: saved as drafts"
          : atGate(state)
            ? "Waiting for your approval"
            : `Step ${focus + 1} of ${n}`;
  const sc = SCENARIOS[state.scenario];
  const endsWithEngage = steps[n - 1] === "engage";

  return (
    <section className={cn(s.card, s.pb, (live || atGate(state)) && s.live, "p-4 sm:p-5")} aria-labelledby={id}>
      {live && <BorderBeam />}
      <header className="flex items-start justify-between gap-3">
        <div>
          <h3 id={id} className="text-[15px] font-semibold">
            Agent activity
          </h3>
          <p className="mt-0.5 text-[13px] text-muted-foreground" aria-live="polite">
            {summary}
          </p>
        </div>
        <p className="text-right text-[22px] font-semibold leading-none tabular-nums">
          <NumberTicker value={`${progressOf(state)}%`} />
          <span className="mt-1 block text-[11.5px] font-medium uppercase tracking-[0.08em] text-muted-foreground">Progress</span>
        </p>
      </header>

      <div className={cn(s.stepsWrap, "mt-3")} data-short={all ? undefined : ""} style={{ ["--p" as string]: n > 1 ? Math.min(state.started ? focus : 0, n - 1) / (n - 1) : 0 }}>
        <span className={s.rail} aria-hidden="true">
          <span className={s.railFill} />
        </span>
        <ol className={s.steps}>
          {steps.map((sid, i) => {
            const st = statusOf(state, i);
            return (
              <li key={sid} className={s.step} data-s={st} data-near={i >= from && i <= from + 3 ? "" : undefined} aria-current={st === "progress" || st === "approval" ? "step" : undefined}>
                <span className={s.node}>
                  <span className={s.dot}>
                    <PlanStatusIcon status={st} idle={<span aria-hidden="true">{i + 1}</span>} className="grid place-items-center" />
                  </span>
                </span>
                <span className="min-w-0">
                  <span className={cn("block text-[14px] font-medium leading-snug transition-colors duration-300", st === "waiting" || st === "skipped" ? "text-muted-foreground" : "text-foreground")}>{LABEL[sid]}</span>
                  <span className="block text-[12.5px] leading-snug text-muted-foreground">{detailOf(state, i)}</span>
                </span>
                <PlanStatusPop status={st} className="inline-flex">
                  <StatusChip status={st} quiet={st === "waiting" || st === "done" || st === "skipped"} />
                </PlanStatusPop>
                {st === "approval" && (
                  <button type="button" className={cn(s.btn, s.btnLime, s.btnSm, "col-start-2 col-end-4 mt-2 justify-self-start")} onClick={() => glideTo("demo-approval", 120)}>
                    Review and decide
                    <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      </div>

      <button
        type="button"
        aria-expanded={all}
        onClick={() => setAll((v) => !v)}
        className="mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-[13px] font-medium text-muted-foreground md:hidden"
      >
        <ChevronDown className={cn("h-4 w-4 transition-transform duration-200", all && "rotate-180")} aria-hidden="true" />
        {all ? "Show fewer steps" : `Show all ${n} steps`}
      </button>

      {finished(state) && (
        <div className={cn(s.inset, "mt-3 p-3.5")}>
          <p className="text-[12px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">How this run ended</p>
          <p className="mt-1.5 text-[13.5px] leading-relaxed">{sc.outcome}</p>
          {endsWithEngage && (
            <button type="button" className={cn(s.btn, s.btnGhost, s.btnSm, "mt-3")} onClick={() => glideTo("engagement")}>
              See how the agent handles engagement
              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </section>
  );
}

type Edits = Partial<Record<DemoPlatform, string>>;

/** C: what the agent prepared, one platform at a time. */
function ContentPanel({ tab, setTab, edits, setEdits, reviewed, setReviewed, editing, setEditing }: {
  tab: DemoPlatform;
  setTab: (p: DemoPlatform) => void;
  edits: Edits;
  setEdits: (e: Edits) => void;
  reviewed: readonly DemoPlatform[];
  setReviewed: (r: DemoPlatform[]) => void;
  editing: boolean;
  setEditing: (v: boolean) => void;
}) {
  const { state } = useDemo();
  const id = useId();
  const reduce = useReducedMotion();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const area = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState("");
  const sc = SCENARIOS[state.scenario];
  const meta = DEMO_PLATFORMS.find((p) => p.id === tab)!;
  const preview = PREVIEWS[sc.thumb][tab];
  const publish = publishOf(state, tab);
  const ready = publish !== "none" && publish !== "preparing";
  const caption = edits[tab] ?? preview.caption;
  const PubIcon = PUBLISH_ICON[publish];
  const locked = publish === "scheduled";

  useEffect(() => {
    if (!editing) return;
    setDraft(caption);
    area.current?.focus();
    // Only when editing starts: typing must not reset the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, tab]);

  const onKey = (e: KeyboardEvent, i: number) => {
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? DEMO_PLATFORMS.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const j = (to + DEMO_PLATFORMS.length) % DEMO_PLATFORMS.length;
    setTab(DEMO_PLATFORMS[j].id);
    refs.current[j]?.focus();
  };

  return (
    <section className={cn(s.card, s.pc, "p-4 sm:p-5")} aria-labelledby={id} id="demo-content">
      <header className="flex items-center justify-between gap-3">
        <h3 id={id} className="text-[15px] font-semibold">
          Generated content
        </h3>
        <Tag>Example output</Tag>
      </header>

      <div role="tablist" aria-label="Platform preview" className="mt-3 flex gap-1 rounded-full border border-white/[0.08] bg-white/[0.04] p-1">
        {DEMO_PLATFORMS.map((p, i) => {
          const on = p.id === tab;
          return (
            <button
              key={p.id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${p.id}`}
              aria-selected={on}
              aria-controls={`${id}-panel`}
              tabIndex={on ? 0 : -1}
              onClick={() => setTab(p.id)}
              onKeyDown={(e) => onKey(e, i)}
              className={cn("relative flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full px-2 text-[13px] font-medium transition-colors", on ? "text-foreground" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground")}
            >
              {on && <AnimatedTabIndicator layoutId={`${id}-pill`} className="bg-white/[0.11] shadow-none ring-1 ring-inset ring-white/[0.14]" />}
              <span className="relative flex min-w-0 items-center gap-1.5">
                <PlatformGlyph platform={p.id} surface="dark" className="h-4 w-4 shrink-0" />
                <span className="truncate">{p.label}</span>
              </span>
            </button>
          );
        })}
      </div>

      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${tab}`} className="mt-3">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={`${tab}-${ready ? "ready" : "empty"}`} initial={reduce ? { opacity: 0 } : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6 }} transition={T.menu}>
            <div className="grid grid-cols-[104px_minmax(0,1fr)] gap-3.5">
              <Thumb kind={sc.thumb} length={sc.length} />
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-[14px] font-semibold">
                  <PlatformGlyph platform={tab} surface="dark" className="h-5 w-5 shrink-0" />
                  {meta.format}
                </p>
                <p className="mt-2 text-[11.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Publishing status</p>
                <p className={cn(s.status, "mt-1 h-auto min-h-6 whitespace-normal py-0.5 text-left")} data-s={PUBLISH_STYLE[publish]}>
                  <PubIcon className={cn("h-3.5 w-3.5 shrink-0", publish === "preparing" && s.spin)} aria-hidden="true" />
                  {PUBLISH_LABEL[publish]}
                </p>
                {ready && (reviewed.includes(tab) || edits[tab] !== undefined) && (
                  <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[12.5px] text-[#93e6a9]">
                    {reviewed.includes(tab) && (
                      <span className="inline-flex items-center gap-1">
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        Reviewed by you
                      </span>
                    )}
                    {edits[tab] !== undefined && (
                      <span className="inline-flex items-center gap-1">
                        <PencilLine className="h-3.5 w-3.5" aria-hidden="true" />
                        Edited by you
                      </span>
                    )}
                  </p>
                )}
              </div>
            </div>

            {ready ? (
              <div className="mt-3.5">
                {preview.title && (
                  <p className="text-[14.5px] font-semibold leading-snug">
                    <span className="sr-only">Title: </span>
                    {preview.title}
                  </p>
                )}
                {editing ? (
                  <div className="mt-2">
                    <label htmlFor={`${id}-edit`} className="text-[12.5px] font-medium text-muted-foreground">
                      Edit the {meta.label} caption
                    </label>
                    <textarea id={`${id}-edit`} ref={area} className={cn(s.editor, "mt-1.5")} value={draft} maxLength={400} onChange={(e) => setDraft(e.target.value)} />
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        className={cn(s.btn, s.btnLime, s.btnSm)}
                        disabled={!draft.trim()}
                        onClick={() => {
                          const text = draft.trim();
                          setEdits(text === preview.caption ? Object.fromEntries(Object.entries(edits).filter(([k]) => k !== tab)) : { ...edits, [tab]: text });
                          setEditing(false);
                        }}
                      >
                        Save caption
                      </button>
                      <button type="button" className={cn(s.btn, s.btnGhost, s.btnSm)} onClick={() => setEditing(false)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="mt-2 text-pretty text-[14.5px] leading-relaxed text-[#e9eddf]">{caption}</p>
                )}
                <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Hashtags">
                  {preview.hashtags.map((h) => (
                    <li key={h} className={s.chip}>
                      {h}
                    </li>
                  ))}
                </ul>
                {!editing && (
                  <div className="mt-3.5 flex flex-wrap gap-2">
                    <button type="button" className={cn(s.btn, s.btnGhost, s.btnSm)} disabled={locked} onClick={() => setEditing(true)}>
                      <PencilLine className="h-3.5 w-3.5" aria-hidden="true" />
                      Edit
                    </button>
                    <button
                      type="button"
                      className={cn(s.btn, s.btnGhost, s.btnSm)}
                      aria-pressed={reviewed.includes(tab)}
                      onClick={() => setReviewed(reviewed.includes(tab) ? reviewed.filter((r) => r !== tab) : [...reviewed, tab])}
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      {reviewed.includes(tab) ? "Reviewed" : "Mark as reviewed"}
                    </button>
                  </div>
                )}
                {locked && <p className="mt-2 text-[12.5px] text-muted-foreground">Scheduled in this demo. In Outlly, changing a scheduled post asks for a new approval.</p>}
              </div>
            ) : (
              <div className="mt-3.5" aria-live="polite">
                <div className="grid gap-2" aria-hidden="true">
                  <span className="h-3.5 w-11/12 rounded-full bg-white/[0.07]" />
                  <span className="h-3.5 w-9/12 rounded-full bg-white/[0.07]" />
                  <span className="h-3.5 w-7/12 rounded-full bg-white/[0.07]" />
                </div>
                <p className="mt-3 text-[13px] leading-snug text-muted-foreground">
                  {publish === "preparing" ? `The agent is preparing the ${meta.format} now.` : state.started ? `The agent has not reached the ${meta.format} yet.` : "Send the instruction and the agent prepares this preview."}
                </p>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </section>
  );
}

/** D: the decision. Every button here changes the demo and nothing else. */
function ApprovalPanel({ reviewed, onEdit }: { reviewed: number; onEdit: () => void }) {
  const { state, send } = useDemo();
  const id = useId();
  const gate = atGate(state);
  const d = state.decision;
  const message = !state.started
    ? "The agent prepares everything, then stops and asks you. Send the instruction to see it happen."
    : !gate && d !== "approved"
      ? "The agent is preparing your content. It will stop here before anything is scheduled."
      : d === "approved"
        ? "Approved in this demo and scheduled for tomorrow, 9:00 AM (demo). Nothing was published."
        : d === "rejected"
          ? "Rejected. Nothing was scheduled. In Outlly you would tell the agent what to change and it would prepare a new version."
          : d === "later"
            ? "Saved as drafts with no time set. Nothing is scheduled until you approve."
            : "Three posts are ready. Nothing is scheduled until you decide.";

  return (
    <section className={cn(s.card, s.pd, gate && d === null && s.live, "scroll-mt-28 p-4 sm:p-5")} aria-labelledby={id} id="demo-approval">
      <header className="flex items-center gap-2.5">
        <ShieldCheck className="h-5 w-5 shrink-0 text-lime" aria-hidden="true" />
        <h3 id={id} className="text-[15px] font-semibold">
          You stay in control
        </h3>
      </header>
      <p className="mt-2 text-[13.5px] leading-relaxed text-muted-foreground" aria-live="polite">
        {message}
      </p>

      {gate && d === null && (
        <>
          <p className="mt-2 text-[12.5px] text-muted-foreground">{reviewed} of 3 previews marked as reviewed</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" className={cn(s.btn, s.btnLime, "col-span-2")} onClick={() => send({ type: "approve" })}>
              <Check className="h-4 w-4" aria-hidden="true" />
              Approve content
            </button>
            <button type="button" className={cn(s.btn, s.btnGhost)} onClick={onEdit}>
              <PencilLine className="h-4 w-4" aria-hidden="true" />
              Edit content
            </button>
            <button type="button" className={cn(s.btn, s.btnGhost)} onClick={() => send({ type: "later" })}>
              <Clock3 className="h-4 w-4" aria-hidden="true" />
              Schedule later
            </button>
            <button type="button" className={cn(s.btn, s.btnDanger, "col-span-2")} onClick={() => send({ type: "reject" })}>
              <X className="h-4 w-4" aria-hidden="true" />
              Reject content
            </button>
          </div>
        </>
      )}

      {!gate && d !== "approved" && (
        <button type="button" className={cn(s.btn, s.btnGhost, "mt-3 w-full")} onClick={() => send({ type: "skip" })}>
          <SkipForward className="h-4 w-4" aria-hidden="true" />
          Skip to the approval step
        </button>
      )}

      {gate && (d === "rejected" || d === "later") && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" className={cn(s.btn, s.btnLime)} onClick={() => send({ type: "approve" })}>
            <Check className="h-4 w-4" aria-hidden="true" />
            {d === "later" ? "Approve and schedule" : "Approve instead"}
          </button>
          <button type="button" className={cn(s.btn, s.btnGhost)} onClick={() => send({ type: "reset" })}>
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Start over
          </button>
        </div>
      )}

      {d === "approved" && (
        <button type="button" className={cn(s.btn, s.btnGhost, "mt-3 w-full")} onClick={() => send({ type: "reset" })}>
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          Run the demo again
        </button>
      )}
    </section>
  );
}

export function LiveDemo() {
  const { state } = useDemo();
  const [tab, setTab] = useState<DemoPlatform>("instagram");
  const [edits, setEdits] = useState<Edits>({});
  const [reviewed, setReviewed] = useState<DemoPlatform[]>([]);
  const [editing, setEditing] = useState(false);

  // A new instruction or a reset starts from a clean sheet.
  useEffect(() => {
    if (state.started) return;
    setEdits({});
    setReviewed([]);
    setEditing(false);
  }, [state.started, state.scenario]);

  // The preview follows the agent while it prepares each platform, so the visitor sees each one arrive.
  const cursorStep = stepsOf(state)[state.cursor];
  useEffect(() => {
    if (running(state) && (cursorStep === "instagram" || cursorStep === "youtube" || cursorStep === "facebook")) {
      setEditing(false);
      setTab(cursorStep);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursorStep]);

  const phase = !state.started ? 0 : state.cursor < gateOf(state) ? 1 : state.decision !== "approved" ? 2 : finished(state) ? 4 : 3;

  return (
    <section id="demo" className={cn(s.section, "scroll-mt-20")} aria-labelledby="demo-title">
      <Shell>
        <Head
          no="01"
          id="demo-title"
          eyebrow="Guided demo"
          title="Give one instruction. Watch the work get organised."
          body="A guided demonstration with sample data. It runs in your browser only: it is not connected to any social account, and nothing is published or sent."
        />
        <div data-fx="rail" className="mx-auto mt-8 max-w-3xl sm:mt-10">
          <div id="demo-run" className="scroll-mt-28">
            <Stepper steps={PHASES} current={phase} compact aria-label="Where the demo is" />
          </div>
          <p className="mt-2 text-center text-[13px] text-muted-foreground md:hidden">{phase >= PHASES.length ? "All four stages done" : `Stage ${phase + 1} of ${PHASES.length}: ${PHASES[phase].label}`}</p>
        </div>
        <div data-fx="demo" className={cn(s.demo, "mt-6 sm:mt-8")}>
          <InstructionPanel />
          <ActivityPanel />
          <ContentPanel tab={tab} setTab={(p) => { setEditing(false); setTab(p); }} edits={edits} setEdits={setEdits} reviewed={reviewed} setReviewed={setReviewed} editing={editing} setEditing={setEditing} />
          <ApprovalPanel
            reviewed={reviewed.length}
            onEdit={() => {
              setEditing(true);
              glideTo("demo-content", 110);
            }}
          />
        </div>
      </Shell>
    </section>
  );
}
