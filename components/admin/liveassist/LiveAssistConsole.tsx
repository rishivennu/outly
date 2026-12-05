"use client";
import { fmtHandle } from "@/lib/handle";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowDown, ArrowLeft, BarChart3, BellRing, Check, CheckCheck, Clock, Flag, Headset, Loader2, MessageSquareText, PanelLeftClose, PanelLeftOpen, PanelRight, Plug, RefreshCw, RotateCcw, Send, SlidersHorizontal, StickyNote, UserRound, Volume2, VolumeX, X } from "lucide-react";
import { useToast } from "@/components/shared/Toast";
import { Card, LoadingState, Pill, STATUS_LABEL, StatusBadge, Tooltip, ago, fmtDate, type Tone } from "@/components/admin/ui";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { isPlatform } from "@/lib/domain";
import { chime, setSound, soundOn, SOUND_EVENT } from "@/lib/client/live-sound";
import { adminPushFlag, disableAdminPush, enableAdminPush, syncAdminPush } from "@/lib/client/admin-push";
import { permission, pushSupport } from "@/lib/client/push";
import type { AdminRole } from "@/lib/admin/perms";
import { CATEGORY_LABEL, HISTORY_WORD, LIVE_CATEGORIES, LIVE_MAX_TEXT, LIVE_PRIORITIES, NOTE_MAX, STATUS_WORD, fmtDuration, mergeLive, receipt, staffSysLine, type LiveCategory, type Receipt, type SessionStatus, type WireMsg } from "@/lib/support/live-core";
import type { analytics, detail, queue, QueueFilter, QueueRow, QueueSort } from "@/lib/support/live";
import { cn } from "@/lib/utils";
import { onlineLine, publishOnline } from "./online";
import { refreshPhotos, type WirePhoto } from "@/lib/support/attachments-core";
import { PhotoGrid, PhotoViewer, photoLinks } from "@/components/support/ChatPhotos";
import { fillTemplate, suggestGreeting } from "@/lib/support/quick-replies-core";
import { ClosingMessage, GreetingStrip, QuickRepliesButton, QuickReplyManager, insertAt, templateVars, useDesk, useMedia, useQuickReplies } from "./replies";
import { ChatMenu } from "./menu";

/**
 * R1184 Live Assist console: the queue, one chat, and who the customer is, side by side on a desk and one at a
 * time on a phone (details in a drawer). Everything comes from the admin API, which re-checks role, ownership
 * and state on every call; this screen only shows what the server answered.
 *
 * Checking in: the queue every 6 s and the open chat every 3 s while someone is at the screen, slower for a
 * finished chat, and the queue every 20 s while the tab is in the background (so a new request can still chime
 * and raise a desktop alert). Nothing at all once nobody has touched the console for 30 minutes.
 *
 * 1191 rebuilt the screen on top of that, without touching a route, a payload or a rule: the counts are an even
 * grid, every control on the bar is the same height, the chat header splits into what-this-is / what-I-can-do /
 * how-it-is-filed so nothing overflows, the message column keeps day markers and a Latest button, the composer
 * is one growing line pinned above the home bar, and the details drawer is a proper phone dialog (full width,
 * focus kept inside, system back closes it, the page behind it does not scroll, quiet scrollbars).
 *
 * R1380 split it into two screens. With no chat open it is the overview: compact counts, who is online, the
 * availability, sound and alert switches, Reports, and the queue with its filters. Opening a chat turns it into a
 * chat workspace: a slim status bar, the list (collapsible and resizable on a desk), and the conversation with a
 * short header (who, status, priority, End conversation, one menu for the rest), the messages, and a minimal
 * composer with quick replies. The customer's details are a side panel on a wide desk and a drawer elsewhere. On
 * a phone the chat is its own full screen with a Back to conversations arrow (system back works too).
 */

type QueueData = Awaited<ReturnType<typeof queue>> & { away: boolean; analytics: Awaited<ReturnType<typeof analytics>> | null; vapidPublicKey: string | null; pushDevices: number };
type Detail = Awaited<ReturnType<typeof detail>>;
type Msg = { key: string; sid?: string; seq?: number; cid?: string; pending?: boolean; failed?: boolean; role: WireMsg["role"]; text: string; author: string | null; at: string; photos?: WirePhoto[] };

const IDLE_STOP = 30 * 60_000;
/** R1381: the Refresh arrow turns at least this long, and its tick stays this long after. */
const RELOAD_MIN_MS = 450;
const RELOAD_NOTE_MS = 2_000;
const Q_FAST = 6_000;
const Q_HIDDEN = 20_000;
// With nobody waiting or in a chat the queue checks in less often (Vercel CPU is metered).
const Q_CALM = 15_000;
const Q_CALM_HIDDEN = 45_000;
const D_OPEN = 3_000;
const D_DONE = 15_000;

const FILTERS: { value: QueueFilter; label: string }[] = [
  { value: "open", label: "All open" },
  { value: "waiting", label: "Waiting" },
  { value: "active", label: "Active" },
  { value: "mine", label: "Assigned to me" },
  { value: "unassigned", label: "Unassigned" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "Last 30 days" },
];
const SORTS: { value: QueueSort; label: string }[] = [
  { value: "priority", label: "Priority, then longest wait" },
  { value: "oldest", label: "Oldest first" },
  { value: "newest", label: "Newest first" },
  { value: "activity", label: "Latest message" },
];
const PRIORITY_LABEL: Record<string, string> = { normal: "Normal", high: "High", urgent: "Urgent" };
const PRIORITY_TONE: Record<string, Tone> = { normal: "muted", high: "warn", urgent: "bad" };
const statusWord = (s: string) => STATUS_WORD[s as SessionStatus] ?? s;
const catWord = (c: string) => CATEGORY_LABEL[c as LiveCategory] ?? c;
const isOpen = (s: string) => s === "waiting" || s === "active";
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";
// R1271: colour and press come from the shared Button variant; this only keeps the console's 44px, 13px shape.
const btn = cn("inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full px-4 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-50", ring);
const field = cn("min-h-11 rounded-2xl border border-border/60 bg-background px-3 text-[13px]", ring);
// One shape for every control on the bar and in the chat header, so a row of them lines up at any width.
const btnChip = cn(btn, "px-3.5");
const iconBtn = "w-11 shrink-0 px-0";
const pickField = cn(field, "w-full min-w-0");
const pickLabel = "flex min-w-0 flex-col gap-1 text-[11px] font-medium text-muted-foreground";
const H3 = "mb-2 text-[12.5px] font-semibold text-muted-foreground";
const DL = "grid grid-cols-[minmax(5rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[12.5px]";
const wrapAny = "break-words [overflow-wrap:anywhere]";
const reduceMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

class CallError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** Admin API call. A finished admin session goes back to the admin sign-in, not the studio's. */
async function call<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    window.location.href = `/admin/login?next=${encodeURIComponent(location.pathname + location.search)}`;
  }
  if (!res.ok) throw new CallError(res.status, (data as { error?: string }).error ?? "That didn't go through. Try again.", (data as { code?: string }).code);
  return data as T;
}

const newCid = () => {
  try {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 24);
  } catch {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  }
};
const toMsg = (m: WireMsg): Msg => ({ key: m.id, sid: m.id, seq: m.seq ?? undefined, cid: m.cid ?? undefined, role: m.role, text: m.text, author: m.author, at: m.at, ...(m.photos?.length ? { photos: m.photos } : {}) });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("") || "?";

/** Last time someone used the console (pointer, keys, scroll, coming back to the tab). */
function useActivity() {
  const at = useRef(Date.now());
  useEffect(() => {
    const mark = () => {
      at.current = Date.now();
    };
    const evs = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "focus"];
    for (const e of evs) window.addEventListener(e, mark, { passive: true, capture: true });
    const vis = () => document.visibilityState === "visible" && mark();
    document.addEventListener("visibilitychange", vis);
    return () => {
      for (const e of evs) window.removeEventListener(e, mark, { capture: true });
      document.removeEventListener("visibilitychange", vis);
    };
  }, []);
  return at;
}

/** Re-renders every `ms` so wait times keep counting between checks. */
function useNow(ms = 5_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function Avatar({ name, src, size = 36 }: { name: string; src?: string | null; size?: number }) {
  const [broken, setBroken] = useState(false);
  const style = { width: size, height: size };
  if (src && !broken)
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="" width={size} height={size} loading="lazy" decoding="async" style={style} onError={() => setBroken(true)} className="shrink-0 rounded-full object-cover" />;
  return (
    <span aria-hidden style={style} className="grid shrink-0 place-items-center rounded-full bg-lime/20 text-[12px] font-semibold text-lime-ink">
      {initials(name)}
    </span>
  );
}

/**
 * R1378: under 640px the five counts are one summary block (.la-stats in globals.css), not five cards: no border or
 * fill of its own, the number first with a small label under it, and the picked one marked by a fill plus an inset
 * line. The label stays first in the markup, so a screen reader still hears "Waiting 1". From sm up each count is
 * the bordered card it was.
 */
/**
 * R1380: from sm up the five counts are the same single strip as on a phone, one row of five with hairlines between
 * (.la-stats), about 52px tall instead of five 72px cards: the overview stays a glance, not a dashboard.
 */
function Counter({ label, n, on, onClick, tone }: { label: string; n: number; on: boolean; onClick: () => void; tone?: "warn" }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "flex min-h-12 flex-col-reverse items-start justify-center gap-1 rounded-xl px-3 py-1.5 text-left transition-colors sm:h-full sm:min-h-[3.25rem] sm:gap-0.5 sm:px-3.5",
        on ? "bg-foreground/[0.08] shadow-[inset_0_0_0_1px_hsl(var(--foreground)/0.3)]" : "[@media(hover:hover)]:hover:bg-foreground/[0.05]",
        ring,
      )}
    >
      <span className="text-[11px] font-medium leading-tight text-muted-foreground sm:text-[11.5px]">{label}</span>
      <span className={cn("font-display text-[1.3rem] font-semibold leading-none tabular-nums sm:text-[1.2rem]", tone === "warn" && n > 0 && "pill-ink-warn")}>{n}</span>
    </button>
  );
}

/** R1381: the queue's Refresh. Turns while it reads, shows a tick when it is done, and says so to screen readers. */
type ReloadState = "idle" | "busy" | "done" | "failed";
const RELOAD_SAID: Record<ReloadState, string> = { idle: "", busy: "Refreshing", done: "Up to date", failed: "Couldn't refresh. Check the connection and try again." };
function RefreshButton({ state, onClick, label }: { state: ReloadState; onClick: () => void; label: string }) {
  return (
    <>
      <Tooltip text={state === "done" ? "Up to date" : state === "failed" ? "Couldn't refresh" : "Refresh"} side="bottom">
        <Button type="button" size="icon" variant="ghost" onClick={onClick} aria-label={label} aria-busy={state === "busy" || undefined} className={cn("shrink-0", ring)}>
          {state === "done" ? (
            <Check className="h-4 w-4 text-success-ink" aria-hidden />
          ) : state === "failed" ? (
            <AlertTriangle className="h-4 w-4 text-warning-ink" aria-hidden />
          ) : (
            <RefreshCw className={cn("h-4 w-4", state === "busy" && "animate-spin motion-reduce:animate-none")} aria-hidden />
          )}
        </Button>
      </Tooltip>
      <span role="status" className="sr-only">
        {RELOAD_SAID[state]}
      </span>
    </>
  );
}

/**
 * R1381: the queue's Filters. Beside an open chat the list can be 260px, so there it drops its word (still its
 * accessible name, and the tooltip says it) and the title keeps room to read.
 */
function FiltersButton({ open, narrowed, compact, onClick }: { open: boolean; narrowed: number; compact: boolean; onClick: () => void }) {
  const btn = (
    <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls="la-filters" onClick={onClick} className={cn("min-h-11 gap-1.5 text-[12.5px]", compact ? "min-w-11 px-2.5" : "px-3", narrowed > 0 && "text-foreground", ring)}>
      <SlidersHorizontal className="h-4 w-4" aria-hidden />
      <span className={cn(compact && "sr-only")}>Filters</span>
      {narrowed > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-foreground/10 px-1 text-[11px] tabular-nums">{narrowed}</span>}
    </Button>
  );
  return compact ? (
    <Tooltip text="Filters" side="bottom">
      {btn}
    </Tooltip>
  ) : (
    btn
  );
}

/** R1380: `compact` is the list beside an open chat: no email, one line of preview, status and priority only. */
function QueueList({ rows, sel, onPick, now, meId, loading, compact }: { rows: QueueRow[]; sel: string | null; onPick: (id: string) => void; now: number; meId: string; loading: boolean; compact?: boolean }) {
  if (loading) return <LoadingState label="Loading the queue" className="m-2 bg-transparent" />;
  if (!rows.length)
    return (
      <div className="px-5 py-10 text-center">
        <p className="font-display text-[15px] font-semibold">Nobody here</p>
        <p className="mt-1 text-[12.5px] text-muted-foreground">New requests from Pip show up here straight away, with a chime if sound is on.</p>
      </div>
    );
  return (
    <ul className="flex flex-col gap-1 p-2" aria-label="Chats">
      {rows.map((r) => {
        const name = r.customer?.name || "Customer";
        const wait = isOpen(r.status) && !r.acceptedAt ? now - new Date(r.requestedAt).getTime() : r.waitMs;
        const on = sel === r.id;
        return (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => onPick(r.id)}
              aria-current={on ? "true" : undefined}
              className={cn("flex w-full gap-3 rounded-2xl px-3 text-left transition-colors", compact ? "py-2.5" : "py-3", on ? "bg-foreground/[0.07]" : "hover:bg-secondary/60", ring)}
            >
              <span className="relative">
                <Avatar name={name} src={r.customer?.avatar} />
                {r.online && <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-background bg-success" aria-hidden />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate text-[13.5px] font-semibold">{name}</span>
                  {r.unread > 0 && (
                    <span className="grid h-5 min-w-5 place-items-center rounded-full bg-lime px-1.5 text-[10.5px] font-semibold text-[hsl(var(--lime-foreground))]" aria-label={`${r.unread} unread`}>
                      {r.unread > 99 ? "99+" : r.unread}
                    </span>
                  )}
                  <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">{isOpen(r.status) ? fmtDuration(wait) : ago(r.endedAt ?? r.lastMessageAt)}</span>
                </span>
                {!compact && <span className="block truncate text-[11.5px] text-muted-foreground">{r.customer?.email ?? "Account removed"}</span>}
                <span className={cn("mt-1 text-[12.5px] leading-snug text-foreground/80", compact ? "line-clamp-1" : "line-clamp-2")}>{r.typing ? "Typing a message" : r.preview || "No message yet"}</span>
                <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <StatusBadge status={r.status} label={statusWord(r.status)} size={compact ? "sm" : "md"} />
                  {r.priority !== "normal" && <Pill tone={PRIORITY_TONE[r.priority]}>{PRIORITY_LABEL[r.priority] ?? r.priority}</Pill>}
                  {!compact && <Pill>{catWord(r.category)}</Pill>}
                  <span className="text-[11px] text-muted-foreground">{r.agentName ? (r.agentId === meId ? "You" : r.agentName) : "Unassigned"}</span>
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex h-full flex-col gap-0.5 rounded-2xl bg-secondary/40 px-3.5 py-2.5">
      <p className="text-[11.5px] leading-tight text-muted-foreground">{label}</p>
      <p className="font-display text-[1.2rem] font-semibold leading-none tabular-nums">{value}</p>
      {hint && <p className="mt-auto text-[11px] leading-tight text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Reports({ data, days, setDays }: { data: QueueData["analytics"]; days: number; setDays: (d: number) => void }) {
  return (
    <Card aria-labelledby="la-reports" className="p-4 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="la-reports" className="font-display text-[15px] font-semibold">
          Reports
        </h2>
        <div className="flex gap-1" role="group" aria-label="Period">
          {[1, 7, 30, 90].map((d) => (
            <Button key={d} type="button" size="sm" variant={days === d ? "primary" : "subtle"} aria-pressed={days === d} onClick={() => setDays(d)} className={cn(btn, "px-3 text-[12px]")}>
              {d === 1 ? "Today" : `${d} days`}
            </Button>
          ))}
        </div>
      </div>
      {!data ? (
        <LoadingState lines={2} label="Loading the reports" className="p-0 bg-transparent shadow-none sm:p-0" />
      ) : (
        <>
          <div className="grid grid-cols-2 items-stretch gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
            <Stat label="Requests" value={String(data.totals.total)} hint={data.truncated ? "First 5,000 counted" : undefined} />
            <Stat label="Resolved" value={String(data.totals.resolved)} />
            <Stat label="Still open" value={String(data.totals.unresolved)} hint={`${data.totals.waiting} waiting`} />
            <Stat label="Median wait" value={fmtDuration(data.wait.median)} hint={`${data.wait.n} accepted`} />
            <Stat label="Median first reply" value={fmtDuration(data.firstResponse.median)} hint={`${data.firstResponse.n} answered`} />
            <Stat label="Median to resolve" value={fmtDuration(data.resolution.median)} />
            <Stat label="Helpful" value={data.csat.pct == null ? "No ratings" : `${data.csat.pct}%`} hint={`${data.csat.helpful} of ${data.csat.rated} rated`} />
          </div>
          <p className="mt-2 text-[11.5px] text-muted-foreground">
            Ended early: {data.totals.cancelled} cancelled, {data.totals.returned} handed back to Pip, {data.totals.ticket} left a message.
          </p>
          {data.agents.length > 0 && (
            <div className="la-scroll mt-3 overflow-x-auto">
              <table className="w-full min-w-[520px] text-left text-[12.5px]">
                <caption className="sr-only">By specialist</caption>
                <thead className="text-[11.5px] text-muted-foreground">
                  <tr>
                    <th scope="col" className="py-1.5 pr-3 font-medium">Specialist</th>
                    <th scope="col" className="py-1.5 pr-3 font-medium">Chats</th>
                    <th scope="col" className="py-1.5 pr-3 font-medium">Resolved</th>
                    <th scope="col" className="py-1.5 pr-3 font-medium">Median first reply</th>
                    <th scope="col" className="py-1.5 pr-3 font-medium">Median to resolve</th>
                    <th scope="col" className="py-1.5 font-medium">Helpful</th>
                  </tr>
                </thead>
                <tbody>
                  {data.agents.map((a) => (
                    <tr key={a.agentId} className="border-t border-border/60">
                      <th scope="row" className="py-2 pr-3 font-medium">{a.name}</th>
                      <td className="py-2 pr-3 tabular-nums">{a.handled}</td>
                      <td className="py-2 pr-3 tabular-nums">{a.resolved}</td>
                      <td className="py-2 pr-3 tabular-nums">{fmtDuration(a.firstResponse)}</td>
                      <td className="py-2 pr-3 tabular-nums">{fmtDuration(a.resolution)}</td>
                      <td className="py-2 tabular-nums">{a.rated ? `${a.helpful} of ${a.rated}` : "None"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

const RECEIPT: Record<Receipt, { word: string; Icon: typeof Check }> = {
  sending: { word: "Sending", Icon: Clock },
  failed: { word: "Not sent", Icon: AlertTriangle },
  sent: { word: "Sent", Icon: Check },
  delivered: { word: "Delivered", Icon: CheckCheck },
  read: { word: "Seen", Icon: CheckCheck },
};

/** The day a message belongs to, in the console's own clock, so a marker only appears when the date really turns. */
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
function dayWord(iso: string) {
  const d = dayOf(iso);
  if (d === dayOf(new Date().toISOString())) return "Today";
  if (d === dayOf(new Date(Date.now() - 86_400_000).toISOString())) return "Yesterday";
  return fmtDate(iso);
}

/** One message. Text is always rendered as text (React escapes it), never as HTML. */
const PHOTO_LABELS = { close: "Close photo", prev: "Previous photo", next: "Next photo", broken: "This photo could not be loaded" };
const photoAlt = (who: string) => (i: number, n: number) => `Photo from ${who}, ${i} of ${n}`;

/**
 * R1380: messages from one sender within a few minutes are one group, so the name shows once and the bubbles sit
 * close; each bubble keeps its own time, small, in its corner. A message that arrives while the chat is open
 * rises in (`fresh`, .la-in, off for reduced motion); the history already there on opening does not.
 */
const GROUP_MS = 5 * 60_000;
const sameGroup = (a: Msg | undefined, b: Msg) => !!a && a.role !== "system" && b.role !== "system" && a.role === b.role && (a.author ?? "") === (b.author ?? "") && dayOf(a.at) === dayOf(b.at) && Date.parse(b.at) - Date.parse(a.at) < GROUP_MS;

function Line({ m, r, customer, onRetry, onPhoto, onRefresh, first = true, fresh = false }: { m: Msg; r: Receipt | null; customer: string; onRetry: (m: Msg) => void; onPhoto: (i: number) => void; onRefresh: (ids: string[]) => Promise<void>; first?: boolean; fresh?: boolean }) {
  // Automated lines (joined, handed back, transferred) are the console talking, so they read as a quiet
  // centred note, never as anybody's message.
  if (m.role === "system")
    return (
      <li className={cn("my-1 flex justify-center", fresh && "la-in")}>
        <span className={cn("max-w-[90%] rounded-full bg-secondary/50 px-3 py-1 text-center text-[11.5px] text-muted-foreground", wrapAny)}>
          {staffSysLine(m.text) ?? m.text} <span aria-hidden>&middot;</span> <time dateTime={m.at}>{time(m.at)}</time>
        </span>
      </li>
    );
  const ours = m.role !== "user";
  const who = m.role === "user" ? customer : m.role === "pip" ? "Pip" : m.author || "Specialist";
  const R = r ? RECEIPT[r] : null;
  return (
    <li className={cn("flex flex-col gap-1", ours ? "items-end" : "items-start", !first && "-mt-2", fresh && "la-in")}>
      {first ? <span className="px-1 text-[11px] font-medium text-muted-foreground">{who}</span> : <span className="sr-only">{who}</span>}
      <div
        className={cn(
          "max-w-[min(85%,38rem)] whitespace-pre-wrap rounded-[18px] px-3.5 py-2 text-[13.5px] leading-relaxed",
          wrapAny,
          !first && (ours ? "rounded-tr-md" : "rounded-tl-md"),
          m.role === "agent" ? "bg-foreground text-background" : m.role === "pip" ? "border border-border/60 bg-lime/10" : "bg-secondary",
          (m.pending || m.failed) && "opacity-70",
        )}
      >
        {m.photos?.length ? <div className={cn(m.text && "mb-1.5")}><PhotoGrid photos={m.photos} alt={photoAlt(who)} broken={PHOTO_LABELS.broken} onOpen={onPhoto} onRefresh={onRefresh} /></div> : null}
        {m.text}
        <time dateTime={m.at} className="float-right ml-2.5 mt-1.5 text-[10.5px] leading-none tabular-nums opacity-60">
          {time(m.at)}
        </time>
      </div>
      {R &&
        (r === "failed" ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onRetry(m)} className={cn("min-h-11 gap-1 px-2 text-[11.5px] font-semibold text-destructive hover:underline", ring)}>
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Not sent. Try again
          </Button>
        ) : (
          <span className={cn("inline-flex items-center gap-1 px-1 text-[11px]", r === "read" ? "text-foreground" : "text-muted-foreground")}>
            <R.Icon className="h-3.5 w-3.5" aria-hidden /> {R.word}
          </span>
        ))}
    </li>
  );
}

type Info = NonNullable<Detail["customer"]>;

/** Each platform spelled the way it spells itself: a capitalised column value reads as "Youtube". */
const PLAT_LABEL: Record<string, string> = { instagram: "Instagram", youtube: "YouTube", tiktok: "TikTok", x: "X", threads: "Threads", facebook: "Facebook", linkedin: "LinkedIn", buffer: "Buffer", hootsuite: "Hootsuite" };

/**
 * A connected platform's state. The three the drawer has to be unmistakable about are spelled out here, because a
 * specialist reads them mid-chat: connected is green, waiting is neutral, a broken link is amber. Anything else
 * falls back to the panel's shared vocabulary (1163), so one stored word never reads two ways across admin screens.
 */
function accountState(status: string): { label: string; tone: Tone } {
  const s = status.toLowerCase();
  if (s === "connected" || s === "active") return { label: "Connected", tone: "ok" };
  if (s === "pending" || s === "pending_approval") return { label: "Waiting", tone: "muted" };
  if (s === "disconnected" || s === "revoked" || s === "expired") return { label: "Disconnected", tone: "warn" };
  if (s === "needs_reconnect" || s === "requires_reconnect") return { label: "Requires reconnect", tone: "warn" };
  return STATUS_LABEL[s] ?? { label: status, tone: "muted" };
}

/** One label and value in a details list. The value wraps; a long id or email never pushes the drawer sideways. */
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("min-w-0 font-medium", wrapAny)}>{children}</dd>
    </>
  );
}

/** Who the customer is, this chat's facts, staff notes and the assignment history. */
function Details({ d, info, onOpen, onNote }: { d: Detail; info: Info | null; onOpen: (id: string) => void; onNote: (body: string) => Promise<boolean> }) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const savedT = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(savedT.current), []);
  const s = d.session;
  const u = info?.user;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!note.trim() || saving) return;
    setSaving(true);
    if (await onNote(note)) {
      setNote("");
      setSaved(true);
      clearTimeout(savedT.current);
      savedT.current = setTimeout(() => setSaved(false), 3000);
    }
    setSaving(false);
  };
  const firstReply = s.firstResponseAt ? fmtDuration(new Date(s.firstResponseAt).getTime() - new Date(s.acceptedAt ?? s.requestedAt).getTime()) : "None yet";
  return (
    <div className="flex flex-col gap-5 px-4 pb-6 pt-4">
      <section aria-labelledby="la-who">
        <h3 id="la-who" className={H3}>Customer</h3>
        {u ? (
          <>
            <div className="flex items-center gap-3">
              <Avatar name={u.name || u.email} src={u.avatar} size={44} />
              <div className="min-w-0">
                <p className={cn("text-[14.5px] font-semibold leading-tight", wrapAny)}>{u.name || "No name"}</p>
                <p className={cn("text-[12.5px] leading-snug text-muted-foreground", wrapAny)}>{u.email}</p>
              </div>
            </div>
            <dl className={cn(DL, "mt-3")}>
              <Row label="Joined">{fmtDate(u.createdAt)}{u.country ? `, ${u.country}` : ""}</Row>
              <Row label="Last seen">{d.online ? "On the chat now" : ago(u.lastSeenAt)}</Row>
              <Row label="Time zone">{u.timezone}</Row>
            </dl>
            <Button asChild className={cn(btn, "mt-3 w-full")}>
              <Link href={`/admin/users?q=${encodeURIComponent(u.email)}`}>Open in Users</Link>
            </Button>
          </>
        ) : (
          info ? <p className="text-[12.5px] text-muted-foreground">This account was removed.</p> : <LoadingState lines={2} label="Loading the customer" className="p-0 bg-transparent shadow-none sm:p-0" />
        )}
      </section>

      {info && (
        <section aria-labelledby="la-plan">
          <h3 id="la-plan" className={H3}>Plan and platforms</h3>
          <p className={cn("text-[12.5px]", wrapAny)}>
            {info.plan ? (
              <>
                <span className="font-semibold">{info.plan.name}</span>, {info.plan.interval === "year" ? "yearly" : "monthly"}
                {info.plan.gift ? " (gifted)" : ""}. {info.plan.cancelling ? "Ends" : "Renews"} {fmtDate(info.plan.renews)}.
              </>
            ) : (
              "Free plan"
            )}
          </p>
          {info.accounts.length ? (
            <ul className="mt-2.5 flex flex-col gap-1.5">
              {info.accounts.map((a, i) => {
                const st = accountState(a.status);
                return (
                  <li key={`${a.platform}-${i}`} className="flex items-center gap-2.5">
                    {isPlatform(a.platform) ? (
                      <PlatformOrb platform={a.platform} size={32} />
                    ) : (
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-secondary text-foreground/70">
                        <Plug className="h-4 w-4" aria-hidden />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-medium">{PLAT_LABEL[a.platform] ?? a.platform}</span>
                      <span className="block truncate text-[11.5px] text-muted-foreground">{fmtHandle(a.username)}</span>
                    </span>
                    <Pill tone={st.tone} className="shrink-0">{st.label}</Pill>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mt-1.5 text-[12.5px] text-muted-foreground">No platforms connected</p>
          )}
        </section>
      )}

      <section aria-labelledby="la-this">
        <h3 id="la-this" className={H3}>This chat</h3>
        <dl className={DL}>
          <Row label="Asked">{fmtDate(s.requestedAt, true)}</Row>
          <Row label="Waited">{fmtDuration(s.waitMs)}</Row>
          <Row label="First reply">{firstReply}</Row>
          {s.endedAt && <Row label="Ended">{fmtDate(s.endedAt, true)}{s.endedBy ? ` by ${s.endedBy}` : ""}</Row>}
          <Row label="Rating">{s.csat == null ? "Not rated" : s.csat > 0 ? "Helpful" : "Not helpful"}</Row>
          <Row label="Conversation">{d.conversation.ref}</Row>
          {s.ticketId && (
            <Row label="Ticket">
              <Link href={`/admin/tickets/${s.ticketId}`} className={cn("font-semibold underline-offset-2 hover:underline", ring)}>
                Open the ticket
              </Link>
            </Row>
          )}
        </dl>
      </section>

      <section aria-labelledby="la-notes">
        <h3 id="la-notes" className={H3}>
          <StickyNote className="mr-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden />
          Notes, visible only to the team
        </h3>
        {d.notes.length > 0 && (
          <ul className="mb-2.5 flex flex-col gap-2">
            {d.notes.map((n) => (
              <li key={n.id} className="rounded-2xl bg-warning/10 px-3 py-2 text-[12.5px]">
                <p className={cn("whitespace-pre-wrap", wrapAny)}>{n.body}</p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {n.author}, {ago(n.at)}
                </p>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={save} className="flex flex-col gap-2">
          <label htmlFor="la-note" className="sr-only">
            New note, only your team can see it
          </label>
          <Textarea
            id="la-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={NOTE_MAX}
            rows={3}
            placeholder="What should the next person on this chat know? The customer never sees this."
            className="la-scroll min-h-[5rem] resize-y px-3 py-2 text-[13px]"
          />
          <div className="flex items-center gap-2">
            <span role="status" className="min-w-0 flex-1 text-[11.5px] text-muted-foreground">
              {saved ? "Note saved." : note.length > NOTE_MAX - 100 ? `${note.length} of ${NOTE_MAX}` : ""}
            </span>
            <Button type="submit" variant="lime" disabled={!note.trim() || saving} className={btn}>
              {saving && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
              {saving ? "Saving" : "Add note"}
            </Button>
          </div>
        </form>
      </section>

      {info && (info.tickets.length > 0 || info.past.length > 0) && (
        <section aria-labelledby="la-past">
          <h3 id="la-past" className={H3}>Before this</h3>
          <ul className="flex flex-col gap-1 border-l border-border/70 pl-3 text-[12.5px]">
            {info.tickets.map((t) => (
              <li key={t.id} className="relative">
                <span className="absolute -left-[1.03rem] top-[1.15rem] h-1.5 w-1.5 rounded-full bg-muted-foreground/50" aria-hidden />
                <Link href={`/admin/tickets/${t.id}`} className={cn("flex min-h-11 flex-col justify-center gap-0.5 rounded-xl px-2 py-1.5 hover:bg-secondary/60", ring)}>
                  <span className="flex items-center gap-2">
                    <span className={cn("min-w-0 flex-1 truncate font-medium", wrapAny)}>{t.subject}</span>
                    <StatusBadge status={t.status} className="shrink-0" />
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    Ticket {t.ref} <span aria-hidden>&middot;</span> {fmtDate(t.createdAt)}
                  </span>
                </Link>
              </li>
            ))}
            {info.past.map((p) => (
              <li key={p.id} className="relative">
                <span className="absolute -left-[1.03rem] top-[1.15rem] h-1.5 w-1.5 rounded-full bg-muted-foreground/50" aria-hidden />
                <button type="button" onClick={() => onOpen(p.id)} className={cn("flex min-h-11 w-full flex-col justify-center gap-0.5 rounded-xl px-2 py-1.5 text-left hover:bg-secondary/60", ring)}>
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium">Live chat, {catWord(p.category).toLowerCase()}</span>
                    <StatusBadge status={p.status} label={statusWord(p.status)} className="shrink-0" />
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {fmtDate(p.requestedAt)}
                    {p.agentName ? ` with ${p.agentName}` : ""}
                    {p.csat == null ? "" : p.csat > 0 ? ", rated helpful" : ", rated not helpful"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {d.history.length > 0 && (
        <section aria-labelledby="la-hist">
          <h3 id="la-hist" className={H3}>History</h3>
          <ol className="flex flex-col gap-1.5 text-[12px]">
            {d.history.map((h) => (
              <li key={h.id} className="flex gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/50" aria-hidden />
                <span className={wrapAny}>
                  {HISTORY_WORD[h.action] ?? h.action}
                  {h.by ? ` by ${h.by}` : ""}
                  {h.note ? `: ${h.note}` : ""} <span className="text-muted-foreground">{ago(h.at)}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

const notifySupported = () => typeof window !== "undefined" && "Notification" in window;
const SEL_ID = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * R1380: how this specialist likes the desk laid out, kept in this browser: the list's width (dragged or moved
 * with the arrow keys), whether the list is folded away beside a chat, and whether the details panel is open.
 */
const PREFS_KEY = "outlly:admin:live-layout";
const Q_MIN = 260;
const Q_MAX = 460;
const Q_DEF = 320;
/** The details panel's width and the least room the chat keeps beside it before the list folds away. */
const SIDE_W = 340;
const CHAT_MIN = 520;
const clampQ = (n: number) => (Number.isFinite(n) ? Math.round(Math.min(Q_MAX, Math.max(Q_MIN, n))) : Q_DEF);
type Prefs = { q: number; hideQ: boolean; side: boolean };
function usePrefs() {
  const [p, setP] = useState<Prefs>({ q: Q_DEF, hideQ: false, side: false });
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as Partial<Prefs> | null;
      if (v) setP({ q: clampQ(Number(v.q)), hideQ: !!v.hideQ, side: !!v.side });
    } catch {}
  }, []);
  const set = useCallback((patch: Partial<Prefs>, keep = true) => {
    setP((x) => {
      const n = { ...x, ...patch };
      if (keep)
        try {
          localStorage.setItem(PREFS_KEY, JSON.stringify(n));
        } catch {}
      return n;
    });
  }, []);
  return [p, set] as const;
}

export function LiveAssistConsole({ me, role }: { me: { id: string; name: string }; role: AdminRole }) {
  const toast = useToast();
  const activity = useActivity();
  const now = useNow();
  const params = useSearchParams();
  const urlSel = params.get("s");
  const isSuper = role === "super";

  const [filter, setFilter] = useState<QueueFilter>("open");
  const [sort, setSort] = useState<QueueSort>("priority");
  const [cat, setCat] = useState("");
  const [prio, setPrio] = useState("");
  const [q, setQ] = useState<QueueData | null>(null);
  const [qErr, setQErr] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reports, setReports] = useState(false);
  const [days, setDays] = useState(7);
  const [sound, setSoundUi] = useState(false);
  const [perm, setPerm] = useState("unsupported");
  // R1207: phone alerts (Web Push) for this browser. True only when this browser is really subscribed and allowed.
  const [pushHere, setPushHere] = useState(false);
  // Read after mount: the server always says "unsupported", so rendering it directly broke hydration (#418).
  const [canPush, setCanPush] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [d, setD] = useState<Detail | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [photoView, setPhotoView] = useState<{ key: string; index: number } | null>(null);
  // R1365: photo links last 15 minutes; one that fails to load asks for fresh ones once.
  const refreshLinks = useCallback(async (key: string, ids: string[]) => {
    const fresh = await photoLinks({ ids, admin: true });
    if (fresh.length) setMsgs((x) => x.map((m) => (m.key === key && m.photos ? { ...m, photos: refreshPhotos(m.photos, fresh) } : m)));
  }, []);
  const [dErr, setDErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [text, setText] = useState("");
  const [atEnd, setAtEnd] = useState(true);
  const [sending, setSending] = useState(false);
  const desk = useDesk();
  const wideDesk = useMedia("(min-width: 1280px)");
  const [prefs, setPrefs] = usePrefs();
  // The filters are open on the overview of a desk and folded beside an open chat or on a phone, until toggled.
  const [filtersOpen, setFiltersOpen] = useState<boolean | null>(null);
  // R1380 templates: the manager sheet, the closing message in the End conversation dialog, hidden greetings.
  const [manage, setManage] = useState(false);
  const [closeText, setCloseText] = useState("");
  const [closeFrom, setCloseFrom] = useState<string | null>(null);
  const [closeSent, setCloseSent] = useState<string | null>(null);
  const [greetOff, setGreetOff] = useState<Set<string>>(() => new Set());
  const lastGreet = useRef("");

  const selRef = useRef<string | null>(null);
  const cursor = useRef<number | null>(null);
  const qsRef = useRef("");
  const openRef = useRef(true);
  const seenWaiting = useRef<Set<string> | null>(null);
  const lastWaiting = useRef<number | null>(null);
  const busyQ = useRef(true);
  // Detail requests overlap (the poll, a refresh after an action); only the newest answer may paint the chat.
  const detailSeq = useRef(0);
  const detailShown = useRef(0);
  const startedAt = useRef(Date.now());
  const typedAt = useRef(0);
  const drafts = useRef(new Map<string, string>());
  const logRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const baseTitle = useRef<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const drawerBack = useRef(false);
  const painted = useRef(false);
  // Messages already on screen when the chat opened: they do not rise in, only the ones that arrive afterwards.
  const oldKeys = useRef<Set<string>>(new Set());
  const chatBack = useRef(false);
  const dragQ = useRef<{ x: number; w: number } | null>(null);

  const pick = useCallback((id: string | null) => {
    const from = selRef.current;
    setSel(id);
    const u = new URL(window.location.href);
    if (id) u.searchParams.set("s", id);
    else u.searchParams.delete("s");
    // R1380: on a phone a chat opened from the list is a screen of its own, so it gets its own history entry.
    if (id && !from && !window.matchMedia("(min-width: 1024px)").matches) {
      try {
        window.history.pushState({ ...window.history.state, laChat: true }, "", u.pathname + u.search);
        chatBack.current = true;
        return;
      } catch {}
    }
    window.history.replaceState(window.history.state, "", u.pathname + u.search);
  }, []);

  // A link to one chat (the bell, a desktop alert, a shared URL) opens it, also while already on this page.
  useEffect(() => {
    if (urlSel && SEL_ID.test(urlSel) && urlSel !== selRef.current) setSel(urlSel);
  }, [urlSel]);

  useEffect(() => {
    setSoundUi(soundOn());
    setPerm(notifySupported() ? Notification.permission : "unsupported");
    setCanPush(pushSupport() !== "unsupported");
    if (adminPushFlag() && permission() === "granted") setPushHere(true);
    const on = (e: Event) => setSoundUi(!!(e as CustomEvent<boolean>).detail);
    window.addEventListener(SOUND_EVENT, on);
    return () => window.removeEventListener(SOUND_EVENT, on);
  }, []);

  // R1207: this browser opted in before, so its subscription is re-saved when the console opens (it refreshes
  // "last seen" and brings it back after a reinstall). Never asks for permission on its own.
  const vapid = q?.vapidPublicKey ?? null;
  useEffect(() => {
    if (!vapid) return;
    void syncAdminPush(vapid).then((ok) => ok && setPushHere(true));
  }, [vapid]);

  const qs = useMemo(() => {
    const p = new URLSearchParams({ filter, sort });
    if (cat) p.set("category", cat);
    if (prio) p.set("priority", prio);
    // Reports only show on the overview, so a chat that is open never pays for them on every check-in.
    if (reports && !sel) p.set("analytics", String(days));
    return p.toString();
  }, [filter, sort, cat, prio, reports, days, sel]);
  qsRef.current = qs;

  /** New requests chime (deduped with the bell by session id) and, when the tab isn't in front, raise a desktop alert. */
  const alertNew = useCallback(
    (data: QueueData) => {
      const waiting = data.items.filter((r) => r.status === "waiting");
      const seen = seenWaiting.current;
      const fresh = seen ? waiting.filter((r) => !seen.has(r.id) && new Date(r.requestedAt).getTime() > startedAt.current - 10_000) : [];
      const grew = lastWaiting.current != null && data.counts.waiting > lastWaiting.current;
      seenWaiting.current = new Set([...(seen ?? []), ...waiting.map((r) => r.id)]);
      lastWaiting.current = data.counts.waiting;
      if (!fresh.length && !grew) return;
      const urgent = fresh.some((r) => r.priority === "urgent");
      chime(urgent, fresh.map((r) => r.id));
      if (notifySupported() && Notification.permission === "granted" && (document.visibilityState !== "visible" || !document.hasFocus())) {
        try {
          const r = fresh[0];
          const n = new Notification(urgent ? "Urgent live chat" : "New live chat", {
            body: r ? `${r.customer?.name || "A customer"}: ${r.preview || catWord(r.category)}` : `${data.counts.waiting} waiting in Live Support`,
            tag: r ? `live-${r.id}` : "live-queue",
          });
          n.onclick = () => {
            window.focus();
            if (r) pick(r.id);
            n.close();
          };
        } catch {}
      }
    },
    [pick],
  );

  /** Reads the queue; says whether the read worked (the Refresh button reports it). */
  const loadQueue = useCallback(async (): Promise<boolean> => {
    const key = qsRef.current;
    try {
      const data = await call<QueueData>(`/api/admin/live-assist?${key}`);
      if (key !== qsRef.current) return true;
      setQ(data);
      setQErr(false);
      busyQ.current = data.counts.waiting + data.counts.active > 0;
      alertNew(data);
      return true;
    } catch {
      setQErr(true);
      return false;
    }
  }, [alertNew]);

  const loadDetail = useCallback(async (id: string, full = false): Promise<boolean> => {
    const p = new URLSearchParams();
    const after = full ? null : cursor.current;
    if (after != null) p.set("after", String(after));
    if (document.visibilityState === "visible") p.set("read", "1");
    const n = ++detailSeq.current;
    try {
      const r = await call<Detail>(`/api/admin/live-assist/${encodeURIComponent(id)}?${p}`);
      if (selRef.current !== id) return true;
      // R1381: a newer poll already drew this chat. A late poll is dropped; a late full read (Refresh) still adds
      // the messages and customer details it found, but leaves the newer status and list in place.
      const late = n < detailShown.current;
      if (late && !full) return true;
      if (!late) {
        detailShown.current = n;
        setD(r);
        setDErr(null);
      }
      cursor.current = Math.max(cursor.current ?? 0, r.cursor);
      if (r.customer) setInfo(r.customer);
      setMsgs((m) => mergeLive(r.full && !late ? m.filter((x) => x.pending || x.failed) : m, r.messages, toMsg));
      return true;
    } catch (e) {
      if (selRef.current !== id) return true;
      if (n < detailShown.current) return !full;
      setDErr(e instanceof CallError && e.status === 404 ? "This chat isn't here any more." : e instanceof Error ? e.message : "Couldn't load this chat.");
      return false;
    }
  }, []);

  // The queue: every 6 s at the screen and 20 s in a background tab while anyone waits or chats, 15 s and 45 s
  // when it's empty, nothing after 30 idle minutes.
  useEffect(() => {
    let stop = false;
    let inflight = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      inflight = true;
      const idle = Date.now() - activity.current > IDLE_STOP;
      setPaused(idle);
      if (!idle) await loadQueue();
      inflight = false;
      const shown = document.visibilityState === "visible";
      if (!stop) t = setTimeout(tick, busyQ.current ? (shown ? Q_FAST : Q_HIDDEN) : shown ? Q_CALM : Q_CALM_HIDDEN);
    };
    void tick();
    const vis = () => {
      if (document.visibilityState === "visible" && !inflight) {
        clearTimeout(t);
        void tick();
      }
    };
    document.addEventListener("visibilitychange", vis);
    return () => {
      stop = true;
      clearTimeout(t);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [qs, loadQueue, activity]);

  // The open chat: every 3 s while open and on screen, every 15 s once it ended.
  useEffect(() => {
    selRef.current = sel;
    cursor.current = null;
    stick.current = true;
    painted.current = false;
    drawerBack.current = false;
    setAtEnd(true);
    setD(null);
    setInfo(null);
    setMsgs([]);
    setPhotoView(null);
    setDErr(null);
    setDrawer(false);
    setConfirm(false);
    setFiltersOpen(null);
    oldKeys.current = new Set();
    lastGreet.current = "";
    setText(sel ? (drafts.current.get(sel) ?? "") : "");
    if (!sel) return;
    let stop = false;
    let inflight = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const tick = async (full = false) => {
      inflight = true;
      const idle = Date.now() - activity.current > IDLE_STOP;
      if (full || (!idle && document.visibilityState === "visible")) await loadDetail(sel, full);
      inflight = false;
      if (!stop) t = setTimeout(() => void tick(), openRef.current ? D_OPEN : D_DONE);
    };
    void tick(true);
    const vis = () => {
      if (document.visibilityState === "visible" && !inflight) {
        clearTimeout(t);
        void tick();
      }
    };
    document.addEventListener("visibilitychange", vis);
    return () => {
      stop = true;
      clearTimeout(t);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [sel, loadDetail, activity]);

  const s = d?.session ?? null;
  const open = s ? isOpen(s.status) : true;
  openRef.current = open;
  const mine = !!s && s.agentId === me.id;
  const mineActive = !!s && s.status === "active" && mine;
  const canManage = !!s && open && (s.status === "waiting" || mine || isSuper);
  const name = info?.user?.name || q?.items.find((r) => r.id === sel)?.customer?.name || "Customer";
  // Folding the list only means anything with a chat open: the chat takes its width.
  const hideQ = prefs.hideQ && !!sel;
  const sideOn = prefs.side && !!sel && !!d;
  const vars = useMemo(
    () => templateVars({ customerName: info?.user?.name ?? (name === "Customer" ? null : name), customerEmail: info?.user?.email, planName: info ? (info.plan?.name ?? "Free") : null, agentName: me.name }),
    [info, name, me.name],
  );

  // Keep the newest message in view unless the specialist scrolled up to read: the chat lands at the bottom on
  // the first paint, glides for later messages, and jumps without animating for anyone who asked for less motion.
  useEffect(() => {
    const el = logRef.current;
    if (!el || !stick.current) return;
    const glide = painted.current && !reduceMotion();
    el.scrollTo({ top: el.scrollHeight, behavior: glide ? "smooth" : "auto" });
    if (!painted.current) oldKeys.current = new Set(msgs.map((m) => m.key));
    painted.current = true;
  }, [msgs, d?.typing]);
  const onLogScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const end = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stick.current = end;
    setAtEnd((x) => (x === end ? x : end));
  };
  const toLatest = () => {
    stick.current = true;
    setAtEnd(true);
    const el = logRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: reduceMotion() ? "auto" : "smooth" });
  };
  // The composer grows with the reply up to a few lines, so the box and the send button stay on one line.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text, sel]);

  // Waiting count in the tab title, so a background tab still shows the queue.
  useEffect(() => {
    if (baseTitle.current == null) baseTitle.current = document.title;
    const n = q?.counts.waiting ?? 0;
    document.title = n ? `(${n}) ${baseTitle.current}` : baseTitle.current;
  }, [q?.counts.waiting]);
  useEffect(
    () => () => {
      if (baseTitle.current != null) document.title = baseTitle.current;
    },
    [],
  );

  /**
   * The details drawer is a dialog on a phone: the close button, Escape, the backdrop and the system back button
   * all shut it, Tab stays inside it, and the console behind it does not scroll while it is open.
   */
  const closeDrawer = useCallback(() => {
    setDrawer(false);
    if (!drawerBack.current) return;
    drawerBack.current = false;
    try {
      window.history.back();
    } catch {}
  }, []);
  const openDrawer = () => {
    setDrawer(true);
    try {
      window.history.pushState({ ...window.history.state, laDrawer: true }, "", window.location.href);
      drawerBack.current = true;
    } catch {
      drawerBack.current = false;
    }
  };
  const trapTab = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const root = panelRef.current;
    if (!root) return;
    const able = Array.from(root.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), textarea, select, input, [tabindex]:not([tabindex="-1"])')).filter((el) => el.offsetParent !== null);
    if (!able.length) return;
    const first = able[0];
    const last = able[able.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === root)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  useEffect(() => {
    if (!drawer) return;
    panelRef.current?.focus();
    const root = document.documentElement;
    const was = root.style.overflow;
    root.style.overflow = "hidden";
    const k = (e: KeyboardEvent) => e.key === "Escape" && closeDrawer();
    const pop = () => {
      drawerBack.current = false;
      setDrawer(false);
    };
    document.addEventListener("keydown", k);
    window.addEventListener("popstate", pop);
    return () => {
      document.removeEventListener("keydown", k);
      window.removeEventListener("popstate", pop);
      root.style.overflow = was;
    };
  }, [drawer, closeDrawer]);

  const refresh = useCallback(async () => {
    const id = selRef.current;
    await Promise.all([loadQueue(), id ? loadDetail(id) : null]);
  }, [loadQueue, loadDetail]);

  // R1381: Refresh, for when a new chat or message hasn't shown up yet. It reads the queue now, wakes paused
  // updates, and reads the open chat in full (every message and the customer details, not only what's new since
  // the last check). The arrow turns while it works and a tick shows for a moment after; screen readers hear it.
  const [reload, setReload] = useState<"idle" | "busy" | "done" | "failed">("idle");
  const reloading = useRef(false);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(reloadTimer.current), []);
  const reloadNow = useCallback(async (from?: "menu") => {
    if (reloading.current) return;
    reloading.current = true;
    clearTimeout(reloadTimer.current);
    setReload("busy");
    activity.current = Date.now();
    setPaused(false);
    const id = selRef.current;
    const started = Date.now();
    const [okQ, okD] = await Promise.all([loadQueue(), id ? loadDetail(id, true) : Promise.resolve(true)]);
    // A read that comes back at once still turns the arrow long enough to be seen.
    const left = RELOAD_MIN_MS - (Date.now() - started);
    if (left > 0) await new Promise((r) => setTimeout(r, left));
    reloading.current = false;
    const ok = okQ && okD;
    setReload(ok ? "done" : "failed");
    reloadTimer.current = setTimeout(() => setReload("idle"), RELOAD_NOTE_MS);
    // The menu closes on the tap, and on a phone the queue header (with the tick) is hidden behind the chat.
    if (from === "menu") toast(ok ? "This chat is up to date." : RELOAD_SAID.failed, ok ? "ok" : "error");
  }, [activity, loadQueue, loadDetail, toast]);

  /** Every change goes to the server, which decides; the screen then shows what actually happened. */
  const act = async (body: Record<string, unknown>, done?: string) => {
    const id = sel;
    if (!id) return null;
    setBusy(String(body.action));
    try {
      const r = await call<{ ok: boolean; already?: boolean; sessionId?: string }>(`/api/admin/live-assist/${encodeURIComponent(id)}`, body);
      if (done && !r.already) toast(done, "ok");
      return r;
    } catch (e) {
      toast(e instanceof Error ? e.message : "That didn't go through. Try again.", "error");
      return null;
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  const accept = async () => {
    // The chat shows it (the "joined" line, the composer and the focus there), so no toast sits over the composer.
    const r = await act({ action: "accept" });
    if (r) setTimeout(() => inputRef.current?.focus(), 50);
  };
  const takeover = async () => {
    const r = await act({ action: "takeover" });
    if (r) setTimeout(() => inputRef.current?.focus(), 50);
  };
  const reopen = async () => {
    const r = await act({ action: "reopen" }, "Reopened. You have the new chat.");
    if (r?.sessionId) pick(r.sessionId);
  };
  const closeConfirm = useCallback(() => setConfirm(false), []);

  /** `own` is a text from elsewhere (the closing message): it goes out the same way and leaves the composer alone. */
  const send = async (retry?: Msg, own?: string): Promise<boolean> => {
    const id = sel;
    const body = (retry ? retry.text : (own ?? text)).trim();
    if (!id || !body || !mineActive) return false;
    const cid = retry?.cid ?? newCid();
    if (retry) setMsgs((m) => m.map((x) => (x.cid === cid ? { ...x, pending: true, failed: false } : x)));
    else {
      setMsgs((m) => [...m, { key: `c-${cid}`, cid, pending: true, role: "agent", text: body, author: me.name, at: new Date().toISOString() }]);
      if (own == null) {
        setText("");
        drafts.current.delete(id);
      }
      stick.current = true;
    }
    typedAt.current = 0;
    setSending(true);
    try {
      const r = await call<{ message: WireMsg; duplicate: boolean }>(`/api/admin/live-assist/${encodeURIComponent(id)}`, { action: "send", text: body, cid });
      if (selRef.current === id) setMsgs((m) => mergeLive(m, [r.message], toMsg));
      return true;
    } catch (e) {
      if (selRef.current === id) setMsgs((m) => m.map((x) => (x.cid === cid ? { ...x, pending: false, failed: true } : x)));
      toast(e instanceof Error ? e.message : "Not sent. Try again.", "error");
      if (e instanceof CallError && (e.status === 403 || e.status === 409)) void refresh();
      return false;
    } finally {
      setSending(false);
    }
  };

  const onText = (v: string) => {
    setText(v);
    if (sel) drafts.current.set(sel, v);
    if (sel && mineActive && v.trim() && Date.now() - typedAt.current > 3000) {
      typedAt.current = Date.now();
      void call(`/api/admin/live-assist/${encodeURIComponent(sel)}`, { action: "typing" }).catch(() => {});
    }
  };

  const setField = (key: "priority" | "category", v: string, done: string) => {
    setD((x) => (x ? { ...x, session: { ...x.session, [key]: v } } : x));
    void act({ action: key, [key]: v }, done);
  };

  const toggleAway = async () => {
    if (!q) return;
    setBusy("away");
    try {
      const r = await call<{ away: boolean }>("/api/admin/live-assist", { action: "away", away: !q.away });
      setQ((x) => (x ? { ...x, away: r.away } : x));
      toast(r.away ? "You're away. Customers won't count you as online." : "You're back. Customers can see someone is online.", "info");
    } catch (e) {
      toast(e instanceof Error ? e.message : "That didn't go through.", "error");
    } finally {
      setBusy(null);
    }
  };

  const toggleSound = () => {
    const on = !sound;
    setSound(on);
    setSoundUi(on);
    if (on) chime();
  };

  /**
   * R1207: "Phone alerts" on this device. Permission is asked inside this tap (never on load), the subscription is
   * stored as an admin alert device, and from then on a new support request reaches this phone even with Outlly
   * closed. Tapping again removes this device only.
   */
  const togglePush = async () => {
    setBusy("push");
    try {
      if (pushHere) {
        await disableAdminPush();
        setPushHere(false);
        toast("Phone alerts are off on this device.", "ok");
      } else {
        if (pushSupport() === "ios-needs-install") throw new Error("On iPhone and iPad, add Outlly to the Home Screen first, then turn phone alerts on from the installed app.");
        if (!vapid) throw new Error("Web Push is not configured on the server (VAPID keys).");
        await enableAdminPush(vapid);
        setPushHere(true);
        toast("Phone alerts are on for this device. A new support request will reach you even with Outlly closed.", "ok");
      }
      void loadQueue();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't change phone alerts here.", "error");
    } finally {
      setBusy(null);
    }
  };

  const askAlerts = async () => {
    try {
      const p = await Notification.requestPermission();
      setPerm(p);
      toast(p === "granted" ? "Desktop alerts are on for new chats." : "Desktop alerts are blocked. You can allow them in this site's browser settings.", p === "granted" ? "ok" : "info");
    } catch {}
  };

  let lastAgent = -1;
  for (let i = msgs.length - 1; i >= 0; i--)
    if (msgs[i].role === "agent" && !msgs[i].pending && !msgs[i].failed) {
      lastAgent = i;
      break;
    }
  const c = q?.counts;
  const online = q?.agents.filter((a) => a.online).length ?? 0;
  const total = q ? q.agents.length : -1;
  // R1378: the heading shows this on a phone (OnlineStatus in the page head); the pill below shows it from sm up.
  useEffect(() => {
    publishOnline(total < 0 ? null : { online, total });
  }, [online, total]);
  useEffect(() => () => publishOnline(null), []);
  const counter = (f: QueueFilter) => () => setFilter((x) => (x === f ? "open" : f));

  const addNote = async (body: string) => {
    const id = sel;
    if (!id) return false;
    try {
      await call(`/api/admin/live-assist/${encodeURIComponent(id)}`, { action: "note", body });
      toast("Note saved. Only your team can see it.", "ok");
      void loadDetail(id);
      return true;
    } catch (e) {
      toast(e instanceof Error ? e.message : "The note wasn't saved. Try again.", "error");
      return false;
    }
  };

  // R1380 phone: an open chat is its own screen over the page and its tab bar. Opening it from the list added a
  // history entry (pick), so the arrow in its header and the system back button both bring the list back.
  const phoneChat = !!sel && !desk;
  const backToList = () => {
    if (chatBack.current) {
      chatBack.current = false;
      try {
        window.history.back();
        return;
      } catch {}
    }
    pick(null);
  };
  useEffect(() => {
    const pop = () => {
      if (!selRef.current || new URL(window.location.href).searchParams.get("s")) return;
      chatBack.current = false;
      setSel(null);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  // While it is open the page under it stays still, and with the keyboard up the screen shrinks to the part that
  // is still visible, so the composer sits right above the keys instead of under them.
  const [vp, setVp] = useState<{ top: number; h: number } | null>(null);
  useEffect(() => {
    if (!phoneChat) return setVp(null);
    const root = document.documentElement;
    const was = root.style.overflow;
    root.style.overflow = "hidden";
    const vv = window.visualViewport;
    const f = () => {
      if (!vv) return;
      const keys = window.innerHeight - vv.height;
      setVp(keys > 80 ? { top: Math.round(vv.offsetTop), h: Math.round(vv.height) } : null);
    };
    f();
    vv?.addEventListener("resize", f);
    vv?.addEventListener("scroll", f);
    return () => {
      vv?.removeEventListener("resize", f);
      vv?.removeEventListener("scroll", f);
      root.style.overflow = was;
    };
  }, [phoneChat]);

  // R1380 desk: the list beside a chat is resized by dragging its edge or with the arrow keys on it (Home and End
  // jump to the limits, a double click puts it back), and the width is kept for next time.
  const onDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    dragQ.current = { x: e.clientX, w: prefs.q };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = dragQ.current;
    if (g) setPrefs({ q: clampQ(g.w + e.clientX - g.x) }, false);
  };
  const onDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = dragQ.current;
    if (!g) return;
    dragQ.current = null;
    setPrefs({ q: clampQ(g.w + e.clientX - g.x) });
  };
  const onDragKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 60 : 20;
    const n = e.key === "ArrowLeft" ? prefs.q - step : e.key === "ArrowRight" ? prefs.q + step : e.key === "Home" ? Q_MIN : e.key === "End" ? Q_MAX : null;
    if (n == null) return;
    e.preventDefault();
    setPrefs({ q: clampQ(n) });
  };
  const sidePanel = sideOn && wideDesk;
  // Three columns only while the chat keeps room to breathe: on a narrower desk the details panel folds the list
  // away for as long as it is open (the list button brings it back and closes the panel instead).
  const wsRef = useRef<HTMLDivElement>(null);
  const [wsW, setWsW] = useState(0);
  useEffect(() => {
    const el = wsRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setWsW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const crowded = sidePanel && wsW > 0 && wsW < Math.min(prefs.q, wsW * 0.38) + SIDE_W + CHAT_MIN + 24;
  const listOff = hideQ || crowded;
  const toggleDetails = () => {
    if (wideDesk) setPrefs({ side: !prefs.side });
    else if (drawer) closeDrawer();
    else openDrawer();
  };
  const showFilters = filtersOpen ?? (!sel && desk);
  const narrowed = (filter !== "open" ? 1 : 0) + (sort !== "priority" ? 1 : 0) + (cat ? 1 : 0) + (prio ? 1 : 0);

  // R1380 templates. A quick reply lands where the caret is (or replaces the selected words), a greeting fills an
  // empty composer (or swaps the greeting still sitting there untouched); nothing here ever sends.
  const { replies } = useQuickReplies();
  const focusAt = (caret: number) =>
    requestAnimationFrame(() => {
      const x = inputRef.current;
      if (!x) return;
      x.focus();
      x.setSelectionRange(caret, caret);
    });
  const insertQuick = (t: string) => {
    const el = inputRef.current;
    const r = insertAt(text, t, el?.selectionStart ?? text.length, el?.selectionEnd ?? text.length);
    const v = r.text.slice(0, LIVE_MAX_TEXT);
    onText(v);
    lastGreet.current = "";
    focusAt(Math.min(r.caret, v.length));
  };
  const pickGreeting = (t: string) => {
    if (text.trim() && text !== lastGreet.current) return insertQuick(t);
    const v = t.slice(0, LIVE_MAX_TEXT);
    onText(v);
    lastGreet.current = v;
    focusAt(v.length);
  };
  const since = s ? Date.parse(s.acceptedAt ?? s.requestedAt) : 0;
  const greetOn = !!s && mineActive && !greetOff.has(s.id) && !msgs.some((m) => m.role === "agent" && Date.parse(m.at) >= since);
  const suggested = greetOn ? suggestGreeting({ waitMs: s?.waitMs, customerWords: msgs.filter((m) => m.role === "user").map((m) => m.text) }) : "";

  // R1380 End conversation: a closing message is offered, edited and sent from the dialog, and only the dialog's
  // own confirm resolves. The server notes which closing message went out (or that none did) on the resolve.
  const openEnd = () => {
    setCloseText("");
    setCloseFrom(null);
    setCloseSent(null);
    setConfirm(true);
  };
  const sendClosing = async () => {
    const t = closeText.trim();
    if (!t) return;
    const tpl = closeFrom ? replies.find((r) => r.category === "closing" && r.title === closeFrom) : undefined;
    const label = tpl && fillTemplate(tpl.text, vars).trim() === t ? tpl.title : "Own message";
    if (await send(undefined, t)) {
      setCloseSent(label);
      setCloseText("");
      setCloseFrom(null);
    }
  };

  return (
    <div data-la-root="" data-open={sel ? "" : undefined} className="flex flex-col gap-3">
      {/* The overview: counts, who is online, the switches, Reports. Beside an open chat on a desk only the slim
          switch bar stays (with the way back to everything); on a phone the open chat covers it. */}
      <section aria-label="Queue overview" className={cn("flex flex-col gap-2.5", sel && "hidden lg:flex")}>
        {!sel && (
          <div className="la-stats grid grid-cols-2 items-stretch rounded-2xl bg-secondary/60 p-1 max-sm:bg-secondary/70 sm:grid-cols-5" role="group" aria-label="Queue counts, pick one to filter">
            <Counter label="Waiting" n={c?.waiting ?? 0} on={filter === "waiting"} onClick={counter("waiting")} tone="warn" />
            <Counter label="Active" n={c?.active ?? 0} on={filter === "active"} onClick={counter("active")} />
            <Counter label="Assigned to me" n={c?.mine ?? 0} on={filter === "mine"} onClick={counter("mine")} />
            <Counter label="Unassigned" n={c?.unassigned ?? 0} on={filter === "unassigned"} onClick={counter("unassigned")} />
            <Counter label="Resolved today" n={c?.resolvedToday ?? 0} on={filter === "resolved"} onClick={counter("resolved")} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {sel && (
            <Button type="button" variant="ghost" onClick={backToList} className={cn(btnChip, "text-foreground")}>
              <ArrowLeft className="h-4 w-4" aria-hidden />
              All conversations
            </Button>
          )}
          <p className="hidden min-h-11 min-w-0 items-center gap-2 rounded-full bg-secondary px-3.5 text-[12px] text-muted-foreground sm:inline-flex" aria-live="polite">
            <span className={cn("h-2 w-2 shrink-0 rounded-full", online > 0 ? "bg-success" : "bg-muted-foreground/50")} aria-hidden />
            <span className="truncate">{onlineLine(total < 0 ? null : { online, total })}</span>
          </p>
          <div data-la-controls="" className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-1 sm:flex-wrap sm:items-center sm:justify-end">
            <Button type="button" aria-pressed={!!q?.away} disabled={!q || busy === "away"} onClick={toggleAway} className={cn(btnChip, q?.away && "bg-warning/20 text-foreground hover:bg-warning/30")}>
              <UserRound className="h-4 w-4" aria-hidden />
              {q?.away ? "Away" : "Available"}
            </Button>
            <Button type="button" aria-pressed={sound} onClick={toggleSound} className={btnChip} aria-label={sound ? "Sound on for new chats, turn off" : "Sound off for new chats, turn on"}>
              {sound ? <Volume2 className="h-4 w-4" aria-hidden /> : <VolumeX className="h-4 w-4" aria-hidden />}
              {sound ? "Sound on" : "Sound off"}
            </Button>
            {!sel && (
              <>
                {perm === "default" && (
                  <Button type="button" onClick={askAlerts} className={btnChip}>
                    <BellRing className="h-4 w-4" aria-hidden />
                    Desktop alerts
                  </Button>
                )}
                {/* R1207: a real Web Push subscription for this device, so a request reaches the phone with Outlly closed. */}
                {canPush && (
                  <Button type="button" aria-pressed={pushHere} disabled={busy === "push" || (!pushHere && !vapid)} onClick={togglePush} className={cn(btnChip, pushHere && "bg-success/20 text-foreground hover:bg-success/30")} title={pushHere ? "This device gets a push notification for every new support request. Tap to turn off." : "Get a push notification on this device for every new support request, even with Outlly closed."}>
                    {busy === "push" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <BellRing className="h-4 w-4" aria-hidden />}
                    {pushHere ? "Phone alerts on" : "Phone alerts"}
                  </Button>
                )}
                <Button type="button" onClick={() => setManage(true)} className={btnChip}>
                  <MessageSquareText className="h-4 w-4" aria-hidden />
                  Quick replies
                </Button>
                <Button type="button" variant={reports ? "primary" : "subtle"} aria-pressed={reports} onClick={() => setReports((x) => !x)} className={btnChip}>
                  <BarChart3 className="h-4 w-4" aria-hidden />
                  Reports
                </Button>
              </>
            )}
          </div>
        </div>
      </section>

      {reports && !sel && <Reports data={q?.analytics ?? null} days={days} setDays={setDays} />}
      {paused && (
        <Card as="div" role="status" className={cn("rounded-2xl px-4 py-2.5 text-[12.5px] sm:px-4 sm:py-2.5", sel && "hidden lg:block")}>
          Updates paused while nobody was at the console. Move the mouse or press a key and they pick up again.
        </Card>
      )}

      {/* The workspace. A desk: the list (resizable and foldable beside a chat), the conversation, and the details
          panel when it is asked for. A phone: the list, or the conversation as its own screen, never both. */}
      <div ref={wsRef} className={cn("lg:flex lg:min-h-[28rem] lg:gap-3", sel ? "lg:h-[calc(100dvh-9rem)]" : "lg:h-[calc(100dvh-19.5rem)]")}>
        <Card
          aria-label="Queue"
          style={sel && desk && !listOff ? { width: prefs.q } : undefined}
          className={cn("flex min-h-[26rem] flex-col overflow-hidden p-0 sm:p-0 lg:min-h-0 lg:shrink-0", sel ? (listOff ? "hidden" : "hidden lg:flex lg:w-[320px] lg:max-w-[38%]") : "lg:w-[min(44%,28rem)]")}
        >
          <div className="flex min-h-14 shrink-0 items-center gap-1 border-b border-border/60 py-1.5 pl-4 pr-1.5">
            <h2 className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">
              {FILTERS.find((f) => f.value === filter)?.label ?? "Conversations"}
              {q && <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">{q.items.length}</span>}
            </h2>
            <RefreshButton state={reload} onClick={() => void reloadNow()} label="Refresh conversations" />
            <FiltersButton open={showFilters} narrowed={narrowed} compact={!!sel} onClick={() => setFiltersOpen(!showFilters)} />
            {sel && (
              <Tooltip text="Hide the list" side="bottom" className="hidden lg:inline-flex">
                <Button type="button" size="icon" variant="ghost" onClick={() => setPrefs({ hideQ: true })} aria-label="Hide the conversation list" className={ring}>
                  <PanelLeftClose className="h-4 w-4" aria-hidden />
                </Button>
              </Tooltip>
            )}
          </div>
          {showFilters && (
            <div id="la-filters" className="grid shrink-0 grid-cols-2 gap-2 border-b border-border/60 p-3">
              <label className={pickLabel}>
                Show
                <select value={filter} onChange={(e) => setFilter(e.target.value as QueueFilter)} className={pickField}>
                  {FILTERS.map((f) => (
                    <option key={f.value} value={f.value}>{f.label}</option>
                  ))}
                </select>
              </label>
              <label className={pickLabel}>
                Order
                <select value={sort} onChange={(e) => setSort(e.target.value as QueueSort)} className={pickField}>
                  {SORTS.map((f) => (
                    <option key={f.value} value={f.value}>{f.label}</option>
                  ))}
                </select>
              </label>
              <label className={pickLabel}>
                Category
                <select value={cat} onChange={(e) => setCat(e.target.value)} className={pickField}>
                  <option value="">Any</option>
                  {LIVE_CATEGORIES.map((k) => (
                    <option key={k} value={k}>{CATEGORY_LABEL[k]}</option>
                  ))}
                </select>
              </label>
              <label className={pickLabel}>
                Priority
                <select value={prio} onChange={(e) => setPrio(e.target.value)} className={pickField}>
                  <option value="">Any</option>
                  {LIVE_PRIORITIES.map((k) => (
                    <option key={k} value={k}>{PRIORITY_LABEL[k]}</option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {qErr && (
            <p role="status" className="flex items-center gap-2 border-b border-border/60 px-4 py-2 text-[12px] text-muted-foreground">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden /> Can&apos;t reach the queue right now. Trying again.
            </p>
          )}
          <div className="la-scroll min-h-0 flex-1 overflow-y-auto">
            <QueueList rows={q?.items ?? []} sel={sel} onPick={pick} now={now} meId={me.id} loading={!q && !qErr} compact={!!sel} />
          </div>
        </Card>

        {sel && !listOff && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the conversation list"
            aria-valuenow={prefs.q}
            aria-valuemin={Q_MIN}
            aria-valuemax={Q_MAX}
            tabIndex={0}
            onPointerDown={onDragStart}
            onPointerMove={onDragMove}
            onPointerUp={onDragEnd}
            onPointerCancel={onDragEnd}
            onDoubleClick={() => setPrefs({ q: Q_DEF })}
            onKeyDown={onDragKey}
            className={cn("group relative -mx-3 hidden w-3 shrink-0 cursor-col-resize touch-none items-center justify-center rounded-full lg:flex", ring)}
          >
            <span className="h-10 w-1 rounded-full bg-foreground/10 transition-colors duration-hover group-hover:bg-foreground/25 group-focus-visible:bg-foreground/25" aria-hidden />
          </div>
        )}

        <Card
          aria-label="Chat"
          style={phoneChat && vp ? { top: vp.top, height: vp.h, bottom: "auto" } : undefined}
          className={cn(
            "la-chat flex min-w-0 flex-col overflow-hidden p-0 sm:p-0 lg:h-auto lg:min-h-0 lg:flex-1",
            sel ? "max-lg:fixed max-lg:inset-0 max-lg:z-[var(--admin-z-drawer)] max-lg:rounded-none" : "hidden lg:flex",
          )}
        >
          {!sel ? (
            <div className="grid flex-1 place-items-center p-8 text-center">
              <div>
                <Headset className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden />
                <p className="mt-2 font-display text-[15px] font-semibold">Pick a chat from the queue</p>
                <p className="mt-1 text-[12.5px] text-muted-foreground">The conversation with Pip comes with it, so you can see what they already tried.</p>
              </div>
            </div>
          ) : !d || !s ? (
            <div className="grid flex-1 place-items-center p-8 pt-[max(2rem,var(--sa-t))] text-center">
              {dErr ? (
                <div>
                  <p className="text-[13.5px] font-semibold">{dErr}</p>
                  <Button type="button" onClick={backToList} className={cn(btn, "mt-3")}>
                    Back to conversations
                  </Button>
                </div>
              ) : (
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground motion-reduce:animate-none" aria-label="Loading the chat" />
              )}
            </div>
          ) : (
            <>
              {/* One row: who this is and where the chat stands, End conversation, and one menu for the rest. */}
              <header className="flex shrink-0 items-center gap-2 border-b border-border/60 px-2 pb-2 pt-[max(0.5rem,var(--sa-t))] sm:gap-2.5 sm:px-3 lg:pt-2">
                <Tooltip text="Back to conversations" side="bottom" className="lg:hidden">
                  <Button type="button" size="icon" variant="ghost" onClick={backToList} aria-label="Back to conversations" className={ring}>
                    <ArrowLeft className="h-[18px] w-[18px]" aria-hidden />
                  </Button>
                </Tooltip>
                {listOff && (
                  <Tooltip text="Show the list" side="bottom" className="hidden lg:inline-flex">
                    <Button type="button" size="icon" variant="ghost" onClick={() => setPrefs(crowded ? { hideQ: false, side: false } : { hideQ: false })} aria-label="Show the conversation list" className={ring}>
                      <PanelLeftOpen className="h-4 w-4" aria-hidden />
                    </Button>
                  </Tooltip>
                )}
                <span className="relative shrink-0">
                  <Avatar name={name} src={info?.user?.avatar} />
                  {d.online && <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-background bg-success" aria-hidden />}
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="truncate font-display text-[15px] font-semibold leading-tight">{name}</h2>
                  <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[11.5px] leading-none text-muted-foreground">
                    <StatusBadge status={s.status} label={statusWord(s.status)} size="sm" className="shrink-0" />
                    {s.priority !== "normal" && (
                      <Pill tone={PRIORITY_TONE[s.priority]} className="h-5 shrink-0 gap-1 px-2">
                        <Flag className="h-3 w-3" aria-hidden />
                        {PRIORITY_LABEL[s.priority] ?? s.priority}
                        <span className="sr-only"> priority</span>
                      </Pill>
                    )}
                    <span className={cn("truncate", d.online && "text-success-ink")}>{d.online ? "On the chat now" : "Not on the chat"}</span>
                  </p>
                </div>
                {canManage && (
                  <Button type="button" onClick={openEnd} disabled={!!busy} aria-label="End conversation" className={cn(btn, "w-11 shrink-0 px-0 sm:w-auto sm:px-4")}>
                    <CheckCheck className="h-4 w-4" aria-hidden />
                    <span className="hidden sm:inline">End conversation</span>
                  </Button>
                )}
                <Tooltip text={sidePanel ? "Hide details" : "Customer details"} side="bottom">
                  <Button type="button" size="icon" variant="ghost" onClick={toggleDetails} aria-label={sidePanel ? "Hide customer details" : "Customer details"} aria-expanded={sidePanel || drawer} className={cn(ring, sidePanel && "bg-secondary text-foreground")}>
                    <PanelRight className="h-4 w-4" aria-hidden />
                  </Button>
                </Tooltip>
                <ChatMenu
                  priority={s.priority}
                  category={s.category}
                  busy={!!busy}
                  onPriority={(v) => setField("priority", v, "Priority updated.")}
                  onCategory={(v) => setField("category", v, "Category updated.")}
                  transfer={
                    canManage && q
                      ? {
                          label: s.status === "active" ? "Transfer to" : "Assign to",
                          agents: q.agents.filter((a) => a.id !== s.agentId),
                          onPick: (to) => void act({ action: s.status === "active" ? "transfer" : "assign", to }, s.status === "active" ? "Transferred. The customer was told who joined." : "Assigned."),
                        }
                      : null
                  }
                  onReturn={canManage ? () => void act({ action: "return" }, "Handed back to Pip. The customer was told.") : null}
                  onManage={() => setManage(true)}
                  onRefresh={() => void reloadNow("menu")}
                  usersHref={info?.user?.email ? `/admin/users?q=${encodeURIComponent(info.user.email)}` : null}
                  openCurrent={!open && d.conversation.openSessionId && d.conversation.openSessionId !== s.id ? () => pick(d.conversation.openSessionId) : null}
                />
              </header>
              {dErr && (
                <p role="status" className="shrink-0 border-b border-border/60 px-4 py-1.5 text-[12px] text-muted-foreground">
                  {dErr}
                </p>
              )}

              {/* The messages. Day markers only appear when the date really turns, and scrolling up to read puts a
                  Latest button in reach instead of yanking the view down under the specialist's eyes. */}
              <div className="relative min-h-0 flex-1">
                {/* The live region is the scrolling box, not the list: a list that carries role="log" stops being
                    a list for a screen reader, and a box that scrolls has to be reachable by keyboard. */}
                <div ref={logRef} onScroll={onLogScroll} tabIndex={0} role="log" aria-live="polite" aria-relevant="additions" aria-label={`Messages with ${name}`} className="la-scroll h-full overflow-y-auto px-3 py-4 sm:px-5">
                  <ol className="flex flex-col gap-3">
                    {msgs.map((m, i) => (
                      <Fragment key={m.key}>
                        {(i === 0 || dayOf(m.at) !== dayOf(msgs[i - 1].at)) && (
                          <li className="my-1 flex items-center gap-3 text-[11px] font-medium text-muted-foreground">
                            <span className="h-px flex-1 bg-border/70" aria-hidden />
                            <time dateTime={m.at}>{dayWord(m.at)}</time>
                            <span className="h-px flex-1 bg-border/70" aria-hidden />
                          </li>
                        )}
                        <Line
                          m={m}
                          customer={name}
                          first={i === 0 || !sameGroup(msgs[i - 1], m) || dayOf(m.at) !== dayOf(msgs[i - 1].at)}
                          fresh={!oldKeys.current.has(m.key) && painted.current}
                          onRetry={(x) => void send(x)}
                          onPhoto={(k) => setPhotoView({ key: m.key, index: k })}
                          onRefresh={(ids) => refreshLinks(m.key, ids)}
                          r={m.role === "agent" && (m.pending || m.failed || i === lastAgent) ? receipt(m, d.receipts) : null}
                        />
                      </Fragment>
                    ))}
                  </ol>
                  {(() => {
                    const pm = photoView ? msgs.find((x) => x.key === photoView.key) : undefined;
                    if (!pm?.photos?.length || !photoView) return null;
                    const who = pm.role === "user" ? name : pm.author || "Specialist";
                    return <PhotoViewer photos={pm.photos} index={photoView.index} alt={photoAlt(who)} labels={PHOTO_LABELS} onClose={() => setPhotoView(null)} onRefresh={(ids) => refreshLinks(pm.key, ids)} />;
                  })()}
                  {d.typing && (
                    <p className="mt-3 flex items-center gap-2 px-1 text-[12px] text-muted-foreground" role="status">
                      <span className="flex items-center gap-1" aria-hidden>
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground motion-reduce:animate-none" />
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:120ms] motion-reduce:animate-none" />
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:240ms] motion-reduce:animate-none" />
                      </span>
                      {name} is typing
                    </p>
                  )}
                </div>
                {!atEnd && (
                  <div className="absolute bottom-3 left-1/2 -translate-x-1/2">
                    <Button type="button" variant="outline" onClick={toLatest} className={cn(btn, "bg-card shadow-xl")}>
                      <ArrowDown className="h-4 w-4" aria-hidden />
                      Latest
                    </Button>
                  </div>
                )}
              </div>

              {/* The composer: quick replies, one line that grows with the reply, Send. It stays at the foot of the
                  chat and clears the phone's home bar. Specialists send text only (no attachments). */}
              <footer className="shrink-0 border-t border-border/60 p-3 pb-[max(0.75rem,var(--sa-b))]" style={vp ? { paddingBottom: "0.75rem" } : undefined}>
                {mineActive && greetOn && (
                  <div className="mb-2">
                    <GreetingStrip vars={vars} suggested={suggested} onPick={pickGreeting} onHide={() => setGreetOff((x) => new Set(x).add(s.id))} />
                  </div>
                )}
                {mineActive ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void send();
                    }}
                    className="flex items-end gap-1.5"
                  >
                    <QuickRepliesButton vars={vars} onInsert={insertQuick} onManage={() => setManage(true)} />
                    <label htmlFor="la-reply" className="sr-only">
                      Reply to {name}
                    </label>
                    <textarea
                      id="la-reply"
                      ref={inputRef}
                      value={text}
                      onChange={(e) => onText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void send();
                        }
                      }}
                      maxLength={LIVE_MAX_TEXT}
                      rows={1}
                      placeholder="Write a reply"
                      aria-describedby="la-reply-hint"
                      className={cn(field, "max-h-40 min-h-11 flex-1 resize-none rounded-[22px] bg-secondary/40 py-3 leading-snug")}
                    />
                    <Tooltip text="Send">
                      <Button type="submit" variant="lime" size="icon" disabled={!text.trim() || sending} aria-label="Send the reply" className="shrink-0">
                        {sending ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
                      </Button>
                    </Tooltip>
                  </form>
                ) : (
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                    <p className="min-w-0 flex-1 text-[12.5px] text-muted-foreground">
                      {s.status === "waiting"
                        ? s.agentId && !mine
                          ? `Assigned to ${s.agentName}. They need to join it, or you can take it over.`
                          : "Join the conversation to reply. The customer sees that you joined."
                        : s.status === "active"
                          ? `${s.agentName || "Another specialist"} has this chat. Take it over to reply.`
                          : `This chat ended: ${statusWord(s.status).toLowerCase()}. Reopen it to write to the customer again.`}
                    </p>
                    {/* R1207: one primary action on a waiting chat. It assigns this chat to me, turns Waiting into
                        Active, and the customer's Pip chat says a specialist joined. */}
                    {s.status === "waiting" && (!s.agentId || mine) && (
                      <Button type="button" variant="lime" onClick={accept} disabled={!!busy} className={cn(btn, "shrink-0")}>
                        {busy === "accept" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
                        Join conversation
                      </Button>
                    )}
                    {open && s.agentId && !mine && (
                      <Button type="button" variant={s.status === "waiting" ? "lime" : "subtle"} onClick={takeover} disabled={!!busy} className={cn(btn, "shrink-0")}>
                        Take over
                      </Button>
                    )}
                    {!open && !d.conversation.openSessionId && (
                      <Button type="button" variant="lime" onClick={reopen} disabled={!!busy} className={cn(btn, "shrink-0")}>
                        <RotateCcw className="h-4 w-4" aria-hidden />
                        Reopen
                      </Button>
                    )}
                    {!open && d.conversation.openSessionId && d.conversation.openSessionId !== s.id && (
                      <Button type="button" onClick={() => pick(d.conversation.openSessionId)} className={cn(btn, "shrink-0")}>
                        Open the current chat
                      </Button>
                    )}
                  </div>
                )}
                {mineActive && (
                  <p id="la-reply-hint" className="mt-1 hidden pl-[50px] text-[11px] text-muted-foreground lg:block">
                    Enter sends. Shift and Enter adds a line.
                  </p>
                )}
                {mineActive && text.length > LIVE_MAX_TEXT - 200 && (
                  <p className="mt-1 text-right text-[11px] tabular-nums text-muted-foreground" aria-live="polite">
                    {text.length} of {LIVE_MAX_TEXT}
                  </p>
                )}
              </footer>
            </>
          )}
        </Card>

        {/* The customer's details as a panel beside the chat on a wide desk, only while it is asked for. */}
        {sidePanel && d && (
          <aside aria-labelledby="la-side-t" className="admin-card la-scroll hidden min-h-0 w-[340px] shrink-0 flex-col overflow-hidden rounded-[24px] bg-card xl:flex">
            <div className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-border/60 py-1.5 pl-4 pr-1.5">
              <h2 id="la-side-t" className="text-[13.5px] font-semibold">
                Customer details
              </h2>
              <Tooltip text="Hide details" side="bottom">
                <Button type="button" size="icon" variant="ghost" onClick={() => setPrefs({ side: false })} aria-label="Hide customer details" className={ring}>
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </Tooltip>
            </div>
            <div className="la-scroll min-h-0 flex-1 overflow-y-auto">
              <Details d={d} info={info} onOpen={pick} onNote={addNote} />
            </div>
          </aside>
        )}
      </div>

      {/* Anywhere else the same details are a dialog: full width on a phone, a card on a tablet, focus kept inside. */}
      {drawer && d && (
        <div className="fixed inset-0 z-[70]" role="dialog" aria-modal="true" aria-labelledby="la-drawer-t">
          <div className="absolute inset-0 bg-foreground/35 backdrop-blur-[2px]" onClick={closeDrawer} aria-hidden />
          <div ref={panelRef} tabIndex={-1} onKeyDown={trapTab} className="absolute inset-y-0 right-0 flex w-full flex-col border-l border-border/60 bg-card shadow-2xl outline-none sm:w-[min(94vw,26rem)] sm:rounded-l-[22px]">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 p-3 pt-[max(0.75rem,var(--sa-t))]">
              <h2 id="la-drawer-t" className="truncate font-display text-[15px] font-semibold">
                Customer details
              </h2>
              <Tooltip text="Close" side="bottom">
                <Button ref={closeRef} type="button" size="icon" onClick={closeDrawer} aria-label="Close details" className={cn(btn, iconBtn)}>
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </Tooltip>
            </div>
            <div className="la-scroll min-h-0 flex-1 overflow-y-auto pb-[var(--sa-b)]">
              <Details d={d} info={info} onOpen={pick} onNote={addNote} />
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirm && !!d}
        onOpenChange={(o) => !o && closeConfirm()}
        title="End this conversation?"
        body={mineActive ? "Send a closing message if you like, then resolve it. The customer can rate the chat. Nothing is deleted, and you can reopen it." : "The customer is told it's resolved and can rate it. Nothing is deleted, and you can reopen it."}
        confirmLabel="Resolve"
        cancelLabel="Cancel"
        tone="primary"
        size="wide"
        busy={busy === "resolve"}
        extra={<ClosingMessage vars={vars} text={closeText} setText={setCloseText} from={closeFrom} setFrom={setCloseFrom} sent={closeSent} canSend={mineActive} onSend={sendClosing} />}
        onConfirm={async () => {
          await act({ action: "resolve", confirm: true, closing: closeSent ?? "none" }, "Resolved. The customer can rate the chat.");
          setConfirm(false);
        }}
      />
      <QuickReplyManager open={manage} onOpenChange={setManage} />
    </div>
  );
}
