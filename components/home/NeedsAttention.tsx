"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CalendarClock, ChevronDown, ImageIcon, Info, Link2, PenLine, RefreshCw } from "lucide-react";
import { PLATFORM_META, isPlatform } from "@/lib/domain";
import { fmtHandle } from "@/lib/handle";
import { api, ApiError } from "@/lib/client/api";
import { onSendingWake, pingSending } from "@/lib/client/sending";
import { useToast } from "@/components/shared/Toast";
import { useUser } from "@/components/shell/UserContext";
import type { FixAction } from "@/lib/posts/failure-core";
import type { Issue, IssueAction } from "@/lib/posts/issues-core";
import { cn } from "@/lib/utils";

/**
 * R1619: Home's Needs attention list (spec 19). Every failed or stopped destination and every account that can't
 * post, with the fixes that exist (lib/posts/issues-core.ts). It reads /api/issues when Home opens and when a send
 * wakes the page (the same wake SendingNow uses); there is no timer of its own. Hidden while the list is empty.
 */
type Attempt = { createdAt: string; outcome: string; step: string; code: string | null; failClass: string | null; message: string | null; waitMs: number | null };

const ICON: Record<FixAction, typeof RefreshCw> = { reconnect: Link2, fix_media: ImageIcon, edit_caption: PenLine, retry: RefreshCw, reschedule: CalendarClock, details: ChevronDown };
const OUTCOME: Record<string, string> = { retry: "Tried again", retry_scheduled: "Retry scheduled", failed: "Failed", published: "Published", restarted: "Picked up again after a restart", late: "Held back, it missed its time" };
const btn = "inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";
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
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [all, setAll] = useState(false);
  const load = useCallback(async () => {
    if (document.hidden) return;
    try {
      const r = await api<{ issues: Issue[] }>("/api/issues");
      setIssues(r.issues ?? []);
    } catch {
      /* signed out or offline: the next wake tries again */
    }
  }, []);
  useEffect(() => {
    void load();
    return onSendingWake(() => void load());
  }, [load]);

  if (!issues?.length) return null;
  const todo = issues.filter((i) => !i.info).length;
  // What needs a hand first, then what Outlly is already retrying; each keeps its newest-first order.
  const sorted = [...issues.filter((i) => !i.info), ...issues.filter((i) => i.info)];
  const shown = all ? sorted : sorted.slice(0, FIRST);
  return (
    <section aria-labelledby="attn-h" className="glass min-w-0 rounded-[32px] p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 id="attn-h" className="eyebrow flex items-center gap-2">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> Needs attention
        </h2>
        <span className="text-[13px] text-muted-foreground tabular">{todo === 0 ? "Nothing to fix" : todo === 1 ? "1 to fix" : `${todo} to fix`}</span>
      </div>
      <ul id="attn-list" className="flex flex-col gap-2">
        {shown.map((i) => (
          <IssueRow key={i.key} issue={i} onChanged={load} />
        ))}
      </ul>
      {sorted.length > FIRST && (
        <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} aria-controls="attn-list" className={cn(btn, "mt-2 text-foreground hover:bg-secondary")}>
          {all ? "Show fewer" : `Show all ${sorted.length}`}
          <ChevronDown className={cn("h-4 w-4 transition-transform motion-reduce:transition-none", all && "rotate-180")} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

function IssueRow({ issue: i, onChanged }: { issue: Issue; onChanged: () => Promise<void> }) {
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
    <li className="min-w-0 rounded-2xl p-3 hairline sm:p-4">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
        <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-semibold", i.info ? "bg-secondary text-foreground" : "bg-warning/15 text-warning-ink")}>
          {i.info ? <Info className="h-3 w-3" aria-hidden="true" /> : <AlertTriangle className="h-3 w-3" aria-hidden="true" />}
          {i.status}
        </span>
        <span className="font-semibold">{platform}</span>
        {handle && <span className="min-w-0 truncate text-muted-foreground">{handle}</span>}
      </p>
      <p className="mt-1.5 font-semibold leading-snug [overflow-wrap:anywhere]">{i.title}</p>
      <p className="mt-0.5 text-sm leading-snug text-muted-foreground">{i.reason}</p>
      {i.retryAt && <p className="mt-0.5 text-sm font-medium">{nextTryWords(i.retryAt, u.timezone)}</p>}
      {err && (
        <p role="alert" className="mt-1 text-sm text-destructive">
          {err}
        </p>
      )}
      {acts.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {acts.map((a, n) => {
            const Icon = ICON[a.kind];
            const main = n === 0 && a.kind !== "details";
            const look = cn(btn, main ? "bg-foreground text-background hover:bg-foreground/90" : "bg-secondary text-foreground hover:bg-secondary/80");
            const label = `${a.label}: ${i.title} on ${platform}`;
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
                <Icon className="h-4 w-4" aria-hidden="true" /> {a.label}
              </Link>
            );
          })}
        </div>
      )}
      {open && (
        <div id={`${i.key}-history`} className="mt-3 rounded-xl bg-secondary/50 p-3 text-[13px]">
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
