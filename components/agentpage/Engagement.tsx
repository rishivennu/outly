"use client";
/**
 * R1450: "Your audience is talking. Your agent is listening." Three tabs over sample comments and messages: the
 * replies the agent would suggest (each with its tone, and Approve / Edit / Ignore), the inbox sorted by what each
 * conversation is, and the short list it will not answer for the creator. Every control here changes this component's
 * own state and nothing else: there is no request in this file, so nothing can be sent.
 */
import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, CheckCheck, CircleHelp, EyeOff, Flag, Handshake, Inbox as InboxIcon, MessageCircle, PencilLine, ShieldCheck, ShoppingBag, Sparkles, TriangleAlert, Undo2, Zap, type LucideIcon } from "lucide-react";
import { Shell } from "@/components/marketing/bits";
import { AnimatedList } from "@/components/ui/animated-list";
import { AnimatedTabs } from "@/components/ui/easy/AnimatedTabs";
import { COMMENTS, ENGAGEMENT, INBOX, PRIORITY, type InboxKind } from "@/lib/marketing/agent-page";
import { cn } from "@/lib/utils";
import { glideTo } from "./demo-store";
import { Avatar, Head, Tag, Thumb } from "./parts";
import s from "./agent.module.css";

/** What the visitor did with one suggested reply. `text` is their edit, when they made one. */
type Act = { state: "open" | "editing" | "approved" | "ignored"; text?: string };
type Acts = Record<string, Act>;
const OPEN: Act = { state: "open" };

const KIND_ICON: Record<InboxKind, LucideIcon> = { "Sales enquiry": ShoppingBag, Collaboration: Handshake, "General question": CircleHelp, Complaint: TriangleAlert, "Urgent question": Zap };

/** One reply the agent wrote, and the three things a creator can do with it. */
function ReplyBox({ label, to, tone, original, act, set }: { label: string; to: string; tone?: string; original: string; act: Act; set: (a: Act) => void }) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const text = act.text ?? original;
  const [draft, setDraft] = useState(text);

  // The button just pressed is gone after each change, so the keyboard is handed the next sensible control.
  const prev = useRef(act.state);
  useEffect(() => {
    if (prev.current === act.state) return;
    prev.current = act.state;
    root.current?.querySelector<HTMLElement>("[data-focus]")?.focus({ preventScroll: true });
  }, [act.state]);

  const small = cn(s.btn, s.btnSm);
  return (
    <div ref={root} className="mt-2.5">
      {act.state === "ignored" ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <p role="status" className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
            <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Ignored. No reply is prepared.
          </p>
          <button type="button" data-focus="" className={cn(small, s.btnGhost)} onClick={() => set({ ...act, state: "open" })} aria-label={`Undo: bring back the reply to ${to}`}>
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            Undo
          </button>
        </div>
      ) : (
        <div className={cn(s.inset, "p-3")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.08em] text-lime">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {label}
            </p>
            {tone && (
              <span className={s.chip}>
                <span className="mr-1.5 text-muted-foreground">Tone</span>
                {tone}
              </span>
            )}
          </div>

          {act.state === "editing" ? (
            <>
              <label htmlFor={id} className="sr-only">
                Edit the reply to {to}
              </label>
              <textarea id={id} data-focus="" className={cn(s.editor, "mt-2 !min-h-[76px]")} value={draft} maxLength={280} onChange={(e) => setDraft(e.target.value)} />
            </>
          ) : (
            <p className="mt-2 text-[14px] leading-snug">{text}</p>
          )}

          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {act.state === "approved" ? (
              <>
                <p role="status" className="flex min-w-0 flex-1 basis-[190px] items-center gap-1.5 text-[13px] font-medium text-[#93e6a9]">
                  <CheckCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Approved in this demo. Nothing was sent.
                </p>
                <button type="button" data-focus="" className={cn(small, s.btnGhost)} onClick={() => set({ ...act, state: "open" })} aria-label={`Undo the approval of the reply to ${to}`}>
                  <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Undo
                </button>
              </>
            ) : act.state === "editing" ? (
              <>
                <button type="button" className={cn(small, s.btnLime)} disabled={!draft.trim()} onClick={() => set({ state: "open", text: draft.trim() })}>
                  Save edit
                </button>
                <button type="button" className={cn(small, s.btnGhost)} onClick={() => set({ ...act, state: "open" })}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                <button type="button" data-focus="" className={cn(small, s.btnLime)} onClick={() => set({ ...act, state: "approved" })} aria-label={`Approve the reply to ${to}`}>
                  Approve
                </button>
                <button
                  type="button"
                  className={cn(small, s.btnGhost)}
                  onClick={() => {
                    setDraft(text);
                    set({ ...act, state: "editing" });
                  }}
                  aria-label={`Edit the reply to ${to}`}
                >
                  <PencilLine className="h-3.5 w-3.5" aria-hidden="true" />
                  Edit
                </button>
                <button type="button" className={cn(small, s.btnGhost)} onClick={() => set({ ...act, state: "ignored" })} aria-label={`Ignore the reply to ${to}`}>
                  Ignore
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="mt-3.5 text-[13px] leading-relaxed text-muted-foreground">{children}</p>;
}

function CommentsTab({ acts, set }: { acts: Acts; set: (id: string, a: Act) => void }) {
  return (
    <div>
      <div className="flex items-center gap-3">
        <Thumb kind="desk" className="w-9 shrink-0 !rounded-lg" />
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] text-muted-foreground">Comments on your post</p>
          <p className="truncate text-[14.5px] font-medium">{ENGAGEMENT.post}</p>
        </div>
        <Tag>Sample data</Tag>
      </div>
      <AnimatedList items={COMMENTS} keyOf={(c) => c.id} className="mt-3 grid items-start gap-2.5 md:grid-cols-2" itemClassName={cn(s.inset, "p-3 sm:p-3.5")}>
        {(c) => (
          <>
            <div className="flex items-start gap-2.5">
              <Avatar name={c.author} />
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-muted-foreground">{c.author}</p>
                <p className="text-[14.5px] leading-snug">{c.text}</p>
              </div>
            </div>
            <ReplyBox label="Suggested reply" to={c.author} tone={c.tone} original={c.reply} act={acts[c.id] ?? OPEN} set={(a) => set(c.id, a)} />
          </>
        )}
      </AnimatedList>
      <Note>{ENGAGEMENT.commentsNote}</Note>
    </div>
  );
}

function InboxTab({ acts, set, spot }: { acts: Acts; set: (id: string, a: Act) => void; spot: string | null }) {
  const drafts = INBOX.filter((m) => m.draft).length;

  // Arriving from the Priority tab: put the message asked for in view and under the keyboard.
  useEffect(() => {
    if (!spot) return;
    const el = document.getElementById(`inbox-${spot}`);
    if (!el) return;
    el.focus({ preventScroll: true });
    const r = el.getBoundingClientRect();
    if (r.top < 96 || r.bottom > window.innerHeight - 72) glideTo(`inbox-${spot}`, 120);
  }, [spot]);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[14px] leading-snug">
          <span className="font-semibold">{INBOX.length} conversations sorted.</span>{" "}
          <span className="text-muted-foreground">
            {drafts} drafts ready, {INBOX.length - drafts} handed to you.
          </span>
        </p>
        <Tag>Sample data</Tag>
      </div>
      <ul className="mt-3 grid items-start gap-2.5 md:grid-cols-2">
        {INBOX.map((m) => {
          const Icon = KIND_ICON[m.kind];
          return (
            <li key={m.id} id={`inbox-${m.id}`} tabIndex={-1} className={cn(s.inset, "p-3 outline-none transition-shadow duration-300 sm:p-3.5", spot === m.id && "ring-1 ring-lime/60")}>
              <div className="flex items-start gap-2.5">
                <Avatar name={m.from} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                    <p className="text-[13px] font-semibold text-muted-foreground">{m.from}</p>
                    <span className={s.chip}>
                      <Icon className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                      {m.kind}
                    </span>
                    {m.priority && (
                      <span className={s.status} data-s="attention">
                        <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                        Needs you
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 text-[14.5px] leading-snug">{m.text}</p>
                </div>
              </div>
              {m.draft ? (
                <ReplyBox label="Draft reply" to={m.from} original={m.draft} act={acts[m.id] ?? OPEN} set={(a) => set(m.id, a)} />
              ) : (
                <p className="mt-2.5 flex gap-2 rounded-2xl border border-[rgba(255,170,40,0.28)] bg-[rgba(255,170,40,0.07)] p-3 text-[13.5px] leading-snug text-[#ffd596]">
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    <span className="font-semibold">No draft, on purpose. </span>
                    {m.flag}
                  </span>
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <Note>{ENGAGEMENT.inboxNote}</Note>
    </div>
  );
}

function PriorityTab({ open }: { open: (id: string) => void }) {
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[14px] leading-snug">
          <span className="font-semibold">{PRIORITY.length} messages need you.</span> <span className="text-muted-foreground">{ENGAGEMENT.priorityNote}</span>
        </p>
        <Tag>Sample data</Tag>
      </div>
      <ul className="mt-3 grid gap-2">
        {PRIORITY.map((m) => {
          const Icon = KIND_ICON[m.kind];
          return (
            <li key={m.id} className={cn(s.inset, "flex flex-wrap items-center gap-x-3 gap-y-2.5 p-3")}>
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[rgba(255,170,40,0.12)] text-[#ffc670]" aria-hidden="true">
                <Icon className="h-[18px] w-[18px]" />
              </span>
              <div className="min-w-0 flex-1 basis-[200px]">
                <p className="text-[14.5px] font-semibold leading-tight">{m.priority}</p>
                <p className="mt-1 text-[13px] leading-snug text-muted-foreground">
                  {m.from}: {m.flag}
                </p>
              </div>
              <button type="button" className={cn(s.btn, s.btnGhost, s.btnSm, "shrink-0")} onClick={() => open(m.id)} aria-label={`View the message from ${m.from} in the inbox`}>
                View in inbox
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function Engagement() {
  const [tab, setTab] = useState("comments");
  const [acts, setActs] = useState<Acts>({});
  const [spot, setSpot] = useState<string | null>(null);
  const set = (id: string, a: Act) => setActs((v) => ({ ...v, [id]: a }));
  const ico = "hidden h-4 w-4 sm:block";

  return (
    <section id="engagement" className={cn(s.section, "scroll-mt-20")} aria-labelledby="engagement-title">
      <Shell>
        <Head no="02" id="engagement-title" eyebrow="Comments and inbox" title={ENGAGEMENT.title} body={ENGAGEMENT.body} />
        <div data-fx="engage" className="mx-auto mt-8 max-w-[1176px] sm:mt-10">
          <div className={cn(s.card, "p-3 sm:p-5")}>
            <AnimatedTabs
              label="Engagement"
              activeTab={tab}
              onChange={(id) => {
                setTab(id);
                if (id !== "inbox") setSpot(null);
              }}
              tabsContainerClassName="max-w-full overflow-x-auto"
              tabs={[
                { id: "comments", label: "Comments", icon: <MessageCircle className={ico} aria-hidden="true" />, content: <CommentsTab acts={acts} set={set} /> },
                { id: "inbox", label: "Inbox", icon: <InboxIcon className={ico} aria-hidden="true" />, content: <InboxTab acts={acts} set={set} spot={spot} /> },
                {
                  id: "priority",
                  label: "Priority",
                  icon: <Flag className={ico} aria-hidden="true" />,
                  badge: PRIORITY.length,
                  content: (
                    <PriorityTab
                      open={(id) => {
                        setSpot(id);
                        setTab("inbox");
                      }}
                    />
                  ),
                },
              ]}
            />
          </div>
          <p className="mx-auto mt-4 flex max-w-[760px] items-start gap-2.5 text-[13.5px] leading-relaxed text-muted-foreground sm:items-center sm:justify-center sm:text-center">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-lime sm:mt-0" aria-hidden="true" />
            <span>Nothing is sent from this page. In Outlly a reply goes out after you approve it, unless you have allowed automatic replies to low-risk messages such as greetings and thanks.</span>
          </p>
        </div>
      </Shell>
    </section>
  );
}
