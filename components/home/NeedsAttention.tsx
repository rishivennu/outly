"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CalendarClock, ChevronDown, ImageIcon, Link2, PenLine, RefreshCw, X } from "lucide-react";
import { PLATFORM_META, isPlatform } from "@/lib/domain";
import { fmtHandle } from "@/lib/handle";
import { api, ApiError } from "@/lib/client/api";
import { onSendingWake, pingSending } from "@/lib/client/sending";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { useUser } from "@/components/shell/UserContext";
import type { FixAction } from "@/lib/posts/failure-core";
import type { Issue, IssueAction } from "@/lib/posts/issues-core";
import { cn } from "@/lib/utils";

/**
 * R1619: Home's Needs attention list (spec 19). Every failed or stopped destination and every account that can't
 * post, with the fixes that exist (lib/posts/issues-core.ts). It reads /api/issues when Home opens and when a send
 * wakes the page (the same wake SendingNow uses); there is no timer of its own. Hidden while the list is empty.
 * R1624 (user, 12-30: "there was no option to dismiss the reconnect"): one compact line per problem instead of a tall
 * card, each with a dismiss button, and "Dismiss all" when there are several. It is remembered on the person's account
 * (/api/issues/dismiss), and an item that gets into new trouble shows again.
 */
type Attempt = { createdAt: string; outcome: string; step: string; code: string | null; failClass: string | null; message: string | null; waitMs: number | null };

const ICON: Record<FixAction, typeof RefreshCw> = { reconnect: Link2, fix_media: ImageIcon, edit_caption: PenLine, retry: RefreshCw, reschedule: CalendarClock, details: ChevronDown };
const OUTCOME: Record<string, string> = { retry: "Tried again", retry_scheduled: "Retry scheduled", failed: "Failed", published: "Published", restarted: "Picked up again after a restart", late: "Held back, it missed its time" };
const btn = "inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-[13.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";
const nameOf = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);

function when(iso: string, tz: string) {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}
const waitWords = (ms: number | null) => (ms == null || ms <= 0 ? null : ms < 90_000 ? `Next try after ${Math.max(1, Math.round(ms / 1000))} sec` : `Next try after ${Math.round(ms / 60_000)} min`);
/** Rows shown before "Show all": the list sits above the numbers, so a bad day must not push them off the screen. */
const FIRST = 2;

export function NeedsAttention() {
  const toast = useToast();
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [all, setAll] = useState(false);
  const asked = useRef(0);
  const load = useCallback(async () => {
    if (document.hidden) return;
    const at = asked.current;
    try {
      const r = await api<{ issues: Issue[] }>("/api/issues");
      if (at === asked.current) setIssues(r.issues ?? []); // something was put away meanwhile: that answer is newer
    } catch {
      /* signed out or offline: the next wake tries again */
    }
  }, []);
  useEffect(() => {
    void load();
    return onSendingWake(() => void load());
  }, [load]);

  // One at a time, and only the newest answer is drawn: two quick taps never bring the first item back.
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const send = useCallback(
    async (keys: string[], undo = false) => {
      const mine = ++asked.current;
      const turn = line.current.then(() => api<{ issues: Issue[] }>("/api/issues/dismiss", { method: "POST", json: { keys, undo } }));
      line.current = turn.catch(() => null);
      try {
        const r = await turn;
        if (mine === asked.current) setIssues(r.issues ?? []);
        return true;
      } catch {
        void load();
        toast(undo ? "That didn't come back. Try again in a moment." : "That didn't save. Try again in a moment.", "error");
        return false;
      }
    },
    [load, toast],
  );
  // Gone at once; the server's answer (or a failure) puts the list right.
  const dismiss = async (gone: Issue[]) => {
    const keys = gone.map((i) => i.key);
    setIssues((was) => was?.filter((i) => !keys.includes(i.key)) ?? was);
    if (await send(keys)) toast("Dismissed. New problems still show.", "ok", { action: { label: "Undo", onClick: () => void send(keys, true) } });
  };

  if (!issues?.length) return null;
  const todo = issues.filter((i) => !i.info).length;
  // What needs a hand first, then what Outlly is already retrying; each keeps its newest-first order.
  const sorted = [...issues.filter((i) => !i.info), ...issues.filter((i) => i.info)];
  const shown = all ? sorted : sorted.slice(0, FIRST);
  return (
    <section aria-labelledby="attn-h" className="glass min-w-0 rounded-[24px] px-2 py-1.5 sm:px-3">
      {/* One problem speaks for itself; the heading shows only when there is a list to sum up. */}
      <div className={cn(sorted.length > 1 ? "flex items-center justify-between gap-x-3 pl-2" : "sr-only")}>
        <h2 id="attn-h" className="text-[13.5px] font-semibold">
          Needs attention
          <span className="ml-2 font-normal text-muted-foreground tabular">{todo === 0 ? "Nothing to fix" : todo === 1 ? "1 to fix" : `${todo} to fix`}</span>
        </h2>
        {sorted.length > 1 && (
          <button type="button" onClick={() => void dismiss(sorted)} className={cn(btn, "px-3 text-muted-foreground [@media(hover:hover)]:hover:text-foreground")}>
            Dismiss all
          </button>
        )}
      </div>
      <ul id="attn-list" className="divide-y divide-border/50">
        {shown.map((i) => (
          <IssueRow key={i.key} issue={i} onChanged={load} onDismiss={() => void dismiss([i])} />
        ))}
      </ul>
      {sorted.length > FIRST && (
        <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} aria-controls="attn-list" className={cn(btn, "text-foreground hover:bg-secondary")}>
          {all ? "Show fewer" : `Show all ${sorted.length}`}
          <ChevronDown className={cn("h-4 w-4 transition-transform motion-reduce:transition-none", all && "rotate-180")} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

function IssueRow({ issue: i, onChanged, onDismiss }: { issue: Issue; onChanged: () => Promise<void>; onDismiss: () => void }) {
  const u = useUser();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // Retry publishes, so an editor seat can't (the route refuses them): the button is not offered.
  const canRetry = u.workspace?.role !== "editor";
  const acts = i.actions.filter((a) => a.kind !== "retry" || canRetry);
  const platform = nameOf(i.platform);
  const handle = i.handle ? fmtHandle(i.handle) : null;
  // An account with one thing to do is one line on a phone: logo, name, status, the fix, dismiss. Under 375 px the fix drops below.
  const line = i.kind === "account" && !i.info && acts.length === 1;

  const retry = async (a: IssueAction) => {
    setBusy(true);
    setErr(null);
    try {
      await api(a.post!, { method: "POST" });
      pingSending();
      toast(`Sending it to ${platform} again.`);
      await onChanged();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Something got in the way. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };
  const details = () => setOpen((o) => !o);

  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-2 px-2 py-2 sm:gap-x-3">
      <span className={cn("order-1 grid h-9 w-9 shrink-0 place-items-center rounded-full", !line && "self-start sm:self-center", i.info ? "bg-secondary" : "bg-warning/[0.14]")} aria-hidden="true">
        {isPlatform(i.platform) && <PlatformOrb platform={i.platform} size={20} />}
      </span>
      <div className="order-2 min-w-0 flex-1 basis-0 py-0.5 sm:basis-[12rem]">
        <p className="text-sm font-semibold leading-snug sm:[overflow-wrap:anywhere]">
          <span className={cn("sm:inline", i.kind === "account" ? "block truncate" : "[overflow-wrap:anywhere]")}>
            {i.kind === "destination" ? i.title : handle ? <><span className="sr-only sm:not-sr-only">{platform} </span>{handle}</> : platform}
          </span>
          <span className={cn("block text-[13px] font-medium sm:ml-2 sm:inline sm:whitespace-nowrap", i.info ? "text-muted-foreground" : "text-warning-ink")}>{i.status}</span>
        </p>
        <p className={cn("text-[13px] leading-snug text-muted-foreground", line && "sr-only sm:not-sr-only")}>
          {i.kind === "destination" && <span className="font-medium text-foreground/80">{`${platform}${handle ? ` ${handle}` : ""}: `}</span>}
          {i.reason}
        </p>
        {i.retryAt && <p className="text-[13px] font-medium">{nextTryWords(i.retryAt, u.timezone)}</p>}
        {err && (
          <p role="alert" className="text-[13px] text-destructive">
            {err}
          </p>
        )}
      </div>
      <button type="button" onClick={onDismiss} aria-label={`Dismiss: ${i.kind === "account" ? `${platform}${handle ? ` ${handle}` : ""}` : `${i.title} on ${platform}`}`} title="Dismiss" className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:order-4 sm:self-center [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground", line ? "order-4 -ml-2 [@media(max-width:374px)]:order-3 [@media(max-width:374px)]:ml-0" : "order-3 self-start")}>
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
      {acts.length > 0 && (
        <div className={cn("flex flex-wrap gap-2 sm:order-3 sm:mt-0 sm:w-auto sm:pl-0", line ? "order-3 [@media(max-width:374px)]:order-4 [@media(max-width:374px)]:mt-1 [@media(max-width:374px)]:w-full [@media(max-width:374px)]:pl-11" : "order-4 mt-1.5 w-full pl-11")}>
          {acts.map((a, n) => {
            const Icon = ICON[a.kind];
            const main = n === 0 && a.kind !== "details";
            const look = cn(btn, main ? "bg-foreground text-background hover:bg-foreground/90" : "bg-secondary text-foreground hover:bg-secondary/80");
            const label = `${a.label}: ${i.kind === "account" ? `${platform}${handle ? ` ${handle}` : ""}` : `${i.title} on ${platform}`}`;
            if (a.kind === "details")
              return (
                <button key={a.kind} type="button" onClick={details} aria-expanded={open} aria-controls={`${i.key}-history`} className={look}>
                  {a.label} <Icon className={cn("h-4 w-4 transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />
                </button>
              );
            if (a.post)
              return (
                <button key={a.kind} type="button" onClick={() => void retry(a)} disabled={busy} aria-label={label} className={look}>
                  <Icon className={cn("h-4 w-4", busy && "animate-spin motion-reduce:animate-none")} aria-hidden="true" /> {busy ? "Sending" : a.label}
                </button>
              );
            return (
              <Link key={a.kind} href={a.href!} aria-label={label} className={look} prefetch={false}>
                <Icon className={cn("h-4 w-4", line && "hidden sm:block")} aria-hidden="true" /> {a.label}
              </Link>
            );
          })}
        </div>
      )}
      {open && (
        <div id={`${i.key}-history`} className="order-5 mt-2 w-full rounded-xl bg-secondary/50 p-3 text-[13px]">
          {i.targetId ? <AttemptHistory targetId={i.targetId} /> : <p className="text-muted-foreground">No send history was recorded for this one yet.</p>}
        </div>
      )}
    </li>
  );
}

/** R1619: one destination's send history, newest first, from /api/targets/<id>/attempts. Home and the publishing screen share it. */
export function AttemptHistory({ targetId, dark = false }: { targetId: string; dark?: boolean }) {
  const u = useUser();
  const [history, setHistory] = useState<Attempt[] | null>(null);
  useEffect(() => {
    let live = true;
    api<{ attempts: Attempt[] }>(`/api/targets/${encodeURIComponent(targetId)}/attempts`)
      .then((r) => live && setHistory(r.attempts ?? []))
      .catch(() => live && setHistory([]));
    return () => {
      live = false;
    };
  }, [targetId]);
  const muted = dark ? "text-white/60" : "text-muted-foreground";
  return (
    <div aria-live="polite">
      {history === null ? (
        <p className={muted}>Loading the history...</p>
      ) : history.length === 0 ? (
        <p className={muted}>No send history was recorded for this one yet.</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {history.map((h, n) => {
            const wait = waitWords(h.waitMs);
            return (
              <li key={`${h.createdAt}-${n}`} className="min-w-0">
                <p className="flex flex-wrap gap-x-2">
                  <span className="font-semibold">{OUTCOME[h.outcome] ?? h.outcome}</span>
                  <span className={cn(muted, "tabular")}>{when(h.createdAt, u.timezone)}</span>
                  {h.code && <span className={cn(muted, "font-mono text-xs")}>{h.code}</span>}
                </p>
                {(h.message || wait) && <p className={cn(muted, "[overflow-wrap:anywhere]")}>{[h.message?.replace(/\.$/, ""), wait].filter(Boolean).join(". ")}</p>}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** R1619: the "Retry scheduled" line, shared so Home and the publishing screen say it the same way. */
export const nextTryWords = (iso: string, tz: string) => `Retry scheduled. Next try ${when(iso, tz)}`;
