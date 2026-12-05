"use client";
import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ArrowLeft, Check, Loader2, MessageSquareText, Pencil, Plus, RotateCcw, Search, Send, Settings2, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/field";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { cn } from "@/lib/utils";
import { LIVE_MAX_TEXT } from "@/lib/support/live-core";
import {
  EMPTY_STORE,
  QR_CATEGORIES,
  QR_CATEGORY_LABEL,
  QR_TEXT_MAX,
  QR_TITLE_MAX,
  QR_VARIABLES,
  fillTemplate,
  findReplies,
  insertAt,
  mergeReplies,
  templateVars,
  type QrCategory,
  type QrOp,
  type QrVars,
  type QuickReply,
} from "@/lib/support/quick-replies-core";

/**
 * R1380 quick replies in the Live Support console. Everything here only ever fills the composer (or the closing
 * message box): the specialist reads, edits and sends it themselves, and resolving stays its own confirmed step.
 * The list is the team's, from /api/admin/live-assist/replies; until it answers, Outlly's own templates show.
 */

const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";
const chip = cn("min-h-11 rounded-full px-3.5 text-[12.5px] font-medium", ring);
const URL_ = "/api/admin/live-assist/replies";
const DEFAULTS = mergeReplies(EMPTY_STORE);

let cache: QuickReply[] | null = null;
let loading: Promise<void> | null = null;
let failed = false;
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());

async function api<T>(body?: unknown): Promise<T> {
  const res = await fetch(URL_, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
    cache: "no-store",
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401) window.location.href = `/admin/login?next=${encodeURIComponent(location.pathname + location.search)}`;
  if (!res.ok) throw new Error(data.error ?? "That didn't go through. Try again.");
  return data;
}

function load(force = false) {
  if (loading || (cache && !force)) return loading ?? Promise.resolve();
  loading = api<{ replies: QuickReply[] }>()
    .then((r) => {
      cache = r.replies;
      failed = false;
    })
    .catch(() => {
      failed = true;
    })
    .finally(() => {
      loading = null;
      notify();
    });
  return loading;
}

/** The team's templates, shared by every part of the console (one request per page visit). */
export function useQuickReplies() {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    subs.add(bump);
    void load();
    return () => {
      subs.delete(bump);
    };
  }, []);
  const change = useCallback(async (op: QrOp) => {
    const r = await api<{ id: string; replies: QuickReply[] }>(op);
    cache = r.replies;
    notify();
    return r.id;
  }, []);
  return { replies: cache ?? DEFAULTS, ready: !!cache, failed, change, reload: () => load(true) };
}

/** A media query, read after mount so the server and the first client render agree (false until then). */
export function useMedia(query: string) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const f = () => setOn(mq.matches);
    f();
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, [query]);
  return on;
}
/** Phone and tablet get bottom sheets and a full-screen chat; a desk gets popovers and side panels. */
export const useDesk = () => useMedia("(min-width: 1024px)");

export { insertAt, templateVars, type QrVars };

/** Search, a category row and the templates, already filled in for this customer. */
function Picker({ replies, vars, onPick, onManage }: { replies: QuickReply[]; vars: QrVars; onPick: (text: string, r: QuickReply) => void; onManage: () => void }) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<QrCategory | "all">("all");
  const list = useMemo(() => findReplies(replies, q, cat), [replies, q, cat]);
  const id = useId();
  return (
    <div className="flex min-h-0 flex-col">
      <div className="relative px-3 pt-3">
        <Search className="pointer-events-none absolute left-6 top-1/2 mt-[6px] h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input data-qr-search value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search templates" aria-label="Search quick replies" className="h-11 rounded-full pl-9 text-[13px]" />
      </div>
      <div className="la-scroll flex shrink-0 gap-1.5 overflow-x-auto px-3 py-2" role="group" aria-label="Category">
        {(["all", ...QR_CATEGORIES] as const).map((c) => (
          <Button key={c} type="button" size="sm" variant={cat === c ? "primary" : "ghost"} aria-pressed={cat === c} onClick={() => setCat(c)} className={cn(chip, "shrink-0")}>
            {c === "all" ? "All" : QR_CATEGORY_LABEL[c]}
          </Button>
        ))}
      </div>
      <div className="la-scroll min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5" aria-labelledby={`${id}-list`}>
        <span id={`${id}-list`} className="sr-only">
          Templates
        </span>
        {!list.length ? (
          <p className="px-3 py-6 text-center text-[12.5px] text-muted-foreground">No template matches that.</p>
        ) : (
          QR_CATEGORIES.filter((c) => list.some((r) => r.category === c)).map((c) => (
            <section key={c} aria-label={QR_CATEGORY_LABEL[c]} className="pb-1">
              {cat === "all" && <h3 className="px-2.5 pb-1 pt-2 text-[11px] font-semibold text-muted-foreground">{QR_CATEGORY_LABEL[c]}</h3>}
              <ul className="flex flex-col">
                {list
                  .filter((r) => r.category === c)
                  .map((r) => (
                    <li key={r.id}>
                      <button type="button" data-qr-item onClick={() => onPick(fillTemplate(r.text, vars), r)} className={cn("flex min-h-11 w-full flex-col gap-0.5 rounded-2xl px-2.5 py-2 text-left transition-colors duration-hover hover:bg-secondary/70", ring)}>
                        <span className="text-[13px] font-semibold leading-tight">{r.title}</span>
                        <span className="line-clamp-2 text-[12px] leading-snug text-muted-foreground">{fillTemplate(r.text, vars)}</span>
                      </button>
                    </li>
                  ))}
              </ul>
            </section>
          ))
        )}
      </div>
      <div className="shrink-0 border-t border-border/50 p-1.5">
        <Button type="button" variant="ghost" onClick={onManage} className={cn("min-h-11 w-full justify-start gap-2 rounded-2xl px-3 text-[12.5px]", ring)}>
          <Settings2 className="h-4 w-4" aria-hidden />
          Manage templates
        </Button>
      </div>
    </div>
  );
}

/**
 * The Quick replies button beside the composer: a popover above it on a desk, a bottom sheet on a phone. Picking a
 * template puts it in the composer (never sends it) and hands focus back to the composer.
 */
export function QuickRepliesButton({ vars, onInsert, onManage, disabled }: { vars: QrVars; onInsert: (text: string) => void; onManage: () => void; disabled?: boolean }) {
  const { replies } = useQuickReplies();
  const desk = useDesk();
  const [open, setOpen] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  // After a pick the composer takes the focus (onInsert), so closing must not hand it back to this button.
  const picked = useRef(false);
  const keepFocus = (e: Event) => {
    if (!picked.current) return;
    picked.current = false;
    e.preventDefault();
  };
  const pick = (text: string) => {
    picked.current = true;
    setOpen(false);
    onInsert(text);
  };
  const manage = () => {
    setOpen(false);
    onManage();
  };
  const trigger = (
    <Button type="button" size="icon" variant="ghost" disabled={disabled} aria-label="Quick replies" aria-haspopup="dialog" aria-expanded={open} onClick={desk ? undefined : () => setOpen(true)} className={cn("shrink-0", ring)}>
      <MessageSquareText className="h-[18px] w-[18px]" aria-hidden />
    </Button>
  );
  if (!desk)
    return (
      <>
        {trigger}
        <Sheet open={open} onOpenChange={setOpen} title="Quick replies" className="h-[78dvh]" onCloseAutoFocus={keepFocus}>
          <div className="-mx-6 -mb-6 flex h-full min-h-0 flex-col">
            <Picker replies={replies} vars={vars} onPick={pick} onManage={manage} />
          </div>
        </Sheet>
      </>
    );
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={content}
          side="top"
          align="start"
          sideOffset={10}
          collisionPadding={12}
          aria-label="Quick replies"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            content.current?.querySelector<HTMLElement>("[data-qr-search]")?.focus();
          }}
          onCloseAutoFocus={keepFocus}
          data-lenis-prevent
          className="admin-layer la-pop z-[var(--admin-z-popover)] flex h-[min(30rem,var(--radix-popover-content-available-height))] w-[min(92vw,24rem)] flex-col overflow-hidden rounded-[22px] border border-border/60 bg-card shadow-xl outline-none"
        >
          <Picker replies={replies} vars={vars} onPick={pick} onManage={manage} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * The greetings offered on a chat the specialist just joined and has not written in yet. One tap fills the
 * composer; tapping another swaps it while the words are still untouched. The suggested one comes first.
 */
export function GreetingStrip({ vars, suggested, onPick, onHide }: { vars: QrVars; suggested: string; onPick: (text: string) => void; onHide: () => void }) {
  const { replies } = useQuickReplies();
  const greetings = useMemo(() => {
    const g = replies.filter((r) => r.category === "greetings");
    const i = g.findIndex((r) => r.id === suggested);
    return i > 0 ? [g[i], ...g.slice(0, i), ...g.slice(i + 1)] : g;
  }, [replies, suggested]);
  if (!greetings.length) return null;
  return (
    <div className="flex items-center gap-1.5" role="group" aria-label="Greeting templates">
      <span className="shrink-0 pl-1 text-[11.5px] font-medium text-muted-foreground">Greet</span>
      <div className="la-scroll flex min-w-0 flex-1 gap-1.5 overflow-x-auto py-0.5">
        {greetings.map((r) => (
          <Button key={r.id} type="button" size="sm" variant="subtle" title={fillTemplate(r.text, vars)} onClick={() => onPick(fillTemplate(r.text, vars))} className={cn(chip, "shrink-0", r.id === suggested && "ring-1 ring-inset ring-lime/50")}>
            {r.title}
          </Button>
        ))}
      </div>
      <Button type="button" size="icon" variant="ghost" onClick={onHide} aria-label="Hide greetings" className={cn("shrink-0", ring)}>
        <X className="h-4 w-4" aria-hidden />
      </Button>
    </div>
  );
}

/**
 * Inside the End conversation dialog: the closing templates, a box to edit the words, and Send. Sending only
 * sends; the dialog's own Resolve button is the one that ends the chat.
 */
export function ClosingMessage({ vars, text, setText, from, setFrom, sent, canSend, onSend }: { vars: QrVars; text: string; setText: (v: string) => void; from: string | null; setFrom: (v: string | null) => void; sent: string | null; canSend: boolean; onSend: () => Promise<void> }) {
  const { replies } = useQuickReplies();
  const closings = replies.filter((r) => r.category === "closing");
  const [sending, setSending] = useState(false);
  const id = useId();
  const send = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await onSend();
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="mt-4 flex flex-col gap-2.5">
      {canSend ? (
        <>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Closing messages">
            {closings.map((r) => (
              <Button
                key={r.id}
                type="button"
                size="sm"
                variant={from === r.title ? "primary" : "subtle"}
                aria-pressed={from === r.title}
                onClick={() => {
                  setFrom(r.title);
                  setText(fillTemplate(r.text, vars));
                }}
                className={chip}
              >
                {r.title}
              </Button>
            ))}
          </div>
          <label htmlFor={`${id}-msg`} className="sr-only">
            Closing message
          </label>
          <Textarea id={`${id}-msg`} value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={LIVE_MAX_TEXT} placeholder="Pick a closing message or write your own" className="la-scroll min-h-[5.5rem] resize-y px-3 py-2 text-[13px]" />
          <div className="flex items-center gap-2">
            <p role="status" className="min-w-0 flex-1 text-[12px] text-muted-foreground">
              {sent ? (
                <span className="inline-flex items-center gap-1 text-foreground">
                  <Check className="h-3.5 w-3.5" aria-hidden /> Closing message sent
                </span>
              ) : null}
            </p>
            <Button type="button" variant="lime" onClick={() => void send()} disabled={!text.trim() || sending} className={cn("min-h-11 gap-1.5 px-4 text-[13px]", ring)}>
              {sending ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
              Send message
            </Button>
          </div>
        </>
      ) : (
        <p className="rounded-2xl bg-secondary/50 px-3 py-2.5 text-[12.5px] text-muted-foreground">Only the specialist in the chat can send a closing message. You can still resolve it.</p>
      )}
    </div>
  );
}

const SAMPLE = templateVars({ customerName: "Priya Sharma", customerEmail: "priya@example.com", planName: "Creator", agentName: "Sam" });

type Draft = { id: string | null; builtin: boolean; category: QrCategory; title: string; text: string };

/**
 * Manage templates: Outlly's own (reword, put back) and the team's (add, edit, delete), by category. Every change
 * is saved on the server straight away, for the whole team.
 */
export function QuickReplyManager({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { replies, change, failed, ready } = useQuickReplies();
  const toast = useToast();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [cat, setCat] = useState<QrCategory | "all">("all");
  const [ask, setAsk] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) {
      setDraft(null);
      setAsk(null);
    }
  }, [open]);
  const run = async (key: string, op: QrOp, done: string) => {
    setBusy(key);
    try {
      await change(op);
      toast(done, "ok");
      return true;
    } catch (e) {
      toast(e instanceof Error ? e.message : "That didn't go through. Try again.", "error");
      return false;
    } finally {
      setBusy(null);
    }
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    if (await run("save", { op: "save", id: draft.id, category: draft.category, title: draft.title, text: draft.text }, draft.id ? "Template saved for the team." : "Template added for the team.")) setDraft(null);
  };
  const addVar = (key: string) => {
    if (!draft) return;
    const el = textRef.current;
    const r = insertAt(draft.text, `{{${key}}}`, el?.selectionStart ?? draft.text.length, el?.selectionEnd ?? draft.text.length);
    setDraft({ ...draft, text: r.text });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(r.caret, r.caret);
    });
  };
  const shown = cat === "all" ? replies : replies.filter((r) => r.category === cat);
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={draft ? (draft.id ? "Edit template" : "New template") : "Quick replies"}>
      {draft ? (
        <form onSubmit={save} noValidate className="flex flex-col gap-3 pt-1">
          <Button type="button" variant="ghost" onClick={() => setDraft(null)} className={cn("min-h-11 self-start gap-1.5 px-2 text-[12.5px]", ring)}>
            <ArrowLeft className="h-4 w-4" aria-hidden />
            All templates
          </Button>
          <label className="flex flex-col gap-1 text-[12px] font-medium text-muted-foreground">
            Category
            <select value={draft.category} disabled={draft.builtin} onChange={(e) => setDraft({ ...draft, category: e.target.value as QrCategory })} className={cn("min-h-11 rounded-2xl border border-border/60 bg-background px-3 text-[13px] text-foreground disabled:opacity-60", ring)}>
              {QR_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {QR_CATEGORY_LABEL[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[12px] font-medium text-muted-foreground">
            Name
            <Input value={draft.title} maxLength={QR_TITLE_MAX} onChange={(e) => setDraft({ ...draft, title: e.target.value })} required className="h-11 text-[13px] text-foreground" />
          </label>
          <label htmlFor={`${id}-text`} className="-mb-2 text-[12px] font-medium text-muted-foreground">
            Message
          </label>
          <Textarea id={`${id}-text`} ref={textRef} value={draft.text} maxLength={QR_TEXT_MAX} rows={5} onChange={(e) => setDraft({ ...draft, text: e.target.value })} required className="la-scroll min-h-[7.5rem] resize-y px-3 py-2 text-[13px]" />
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Insert a variable">
            {QR_VARIABLES.map((v) => (
              <Button key={v.key} type="button" size="sm" variant="subtle" onClick={() => addVar(v.key)} aria-label={`Insert ${v.label.toLowerCase()}`} title={v.label} className={cn(chip, "font-mono text-[11.5px]")}>
                {`{{${v.key}}}`}
              </Button>
            ))}
          </div>
          {draft.text.trim() && (
            <div className="rounded-2xl bg-secondary/50 px-3 py-2.5">
              <p className="text-[11px] font-semibold text-muted-foreground">Preview</p>
              <p className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed [overflow-wrap:anywhere]">{fillTemplate(draft.text, SAMPLE)}</p>
            </div>
          )}
          <div className="flex gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => setDraft(null)} className="min-h-11 flex-1">
              Cancel
            </Button>
            <Button type="submit" variant="lime" disabled={busy === "save" || !draft.title.trim() || !draft.text.trim()} className="min-h-11 flex-1">
              {busy === "save" && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
              Save
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-3 pt-1">
          <div className="flex items-center gap-2">
            <label className="min-w-0 flex-1">
              <span className="sr-only">Category</span>
              <select value={cat} onChange={(e) => setCat(e.target.value as QrCategory | "all")} className={cn("min-h-11 w-full rounded-2xl border border-border/60 bg-background px-3 text-[13px]", ring)}>
                <option value="all">All categories</option>
                {QR_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {QR_CATEGORY_LABEL[c]}
                  </option>
                ))}
              </select>
            </label>
            <Button type="button" variant="lime" onClick={() => setDraft({ id: null, builtin: false, category: cat === "all" ? "general" : cat, title: "", text: "" })} className="min-h-11 shrink-0 gap-1.5 px-4 text-[13px]">
              <Plus className="h-4 w-4" aria-hidden />
              New template
            </Button>
          </div>
          {failed && !ready && <p className="text-[12px] text-muted-foreground">Showing Outlly&apos;s templates. The team&apos;s own could not be loaded.</p>}
          {QR_CATEGORIES.filter((c) => shown.some((r) => r.category === c)).map((c) => (
            <section key={c} aria-labelledby={`${id}-${c}`}>
              <h3 id={`${id}-${c}`} className="mb-1 text-[11.5px] font-semibold text-muted-foreground">
                {QR_CATEGORY_LABEL[c]}
              </h3>
              <ul className="flex flex-col divide-y divide-border/50">
                {shown
                  .filter((r) => r.category === c)
                  .map((r) => (
                    <li key={r.id} className="flex items-start gap-2 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold leading-tight">
                          {r.title}
                          {r.builtin && <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground">{r.edited ? "Outlly, reworded" : "Outlly"}</span>}
                        </p>
                        <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-muted-foreground">{r.text}</p>
                        {ask === r.id && (
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <span className="text-[12px]">Delete this template for the whole team?</span>
                            <Button type="button" size="sm" variant="danger" disabled={busy === r.id} onClick={() => void run(r.id, { op: "delete", id: r.id }, "Template deleted.").then((ok) => ok && setAsk(null))} className={chip}>
                              Delete
                            </Button>
                            <Button type="button" size="sm" variant="ghost" onClick={() => setAsk(null)} className={chip}>
                              Keep it
                            </Button>
                          </div>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center">
                        <Button type="button" size="icon" variant="ghost" onClick={() => setDraft({ id: r.id, builtin: r.builtin, category: r.category, title: r.title, text: r.text })} aria-label={`Edit ${r.title}`} className={ring}>
                          <Pencil className="h-4 w-4" aria-hidden />
                        </Button>
                        {r.builtin ? (
                          r.edited && (
                            <Button type="button" size="icon" variant="ghost" disabled={busy === r.id} onClick={() => void run(r.id, { op: "reset", id: r.id }, "Outlly's wording is back.")} aria-label={`Put back Outlly's wording for ${r.title}`} className={ring}>
                              <RotateCcw className="h-4 w-4" aria-hidden />
                            </Button>
                          )
                        ) : (
                          <Button type="button" size="icon" variant="ghost" onClick={() => setAsk(r.id)} aria-label={`Delete ${r.title}`} className={ring}>
                            <Trash2 className="h-4 w-4" aria-hidden />
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </Sheet>
  );
}
