"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { AlertTriangle, Ban, CalendarClock, CalendarDays, Check, ChevronDown, CircleAlert, CircleCheck, Clock, Film, Flame, KeyRound, LayoutGrid, Link2, Loader2, Pencil, Plus, Send, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Icon3D } from "@/components/brand/Icon3D";
import { Pip } from "@/components/brand/Pip";
import { Sheet } from "@/components/shared/Sheet";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { DateTimePicker } from "@/components/shared/DateTimePicker";
import { NextSlotButton } from "@/components/shared/NextSlotButton";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { fmtHandle } from "@/lib/handle";
import { fmt, tzShort } from "@/components/shell/UserContext";
import { PLATFORM_META, PLATFORMS, type Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";
import { api } from "@/lib/client/api";
import { MIN_SAMPLES, type BestTimes } from "@/lib/schedule/best-time";
import { bookedByDay, busyDaysLine, sameDayLine, type Booked } from "@/lib/schedule/booked";
import { dayKey } from "@/lib/client/tz";
import type { AccountView, Draft, PostView } from "./types";
import { calendarHref } from "@/lib/client/post-words";
import { composedCopy } from "@/lib/client/checks";
import { accountHold, choicesOn, DEST_STATUS_LABEL, destinationLine, destinationName, diffRows, enabledPlatforms, FIX_LABEL, launchSummary, platformCounts, readinessLine, scheduleProblem, toggleAccount, type DestAccount, type Destination, type DestStatus, type Fix, type Picks, type RowKind } from "./publish";
import { MusicNote } from "./MusicNote";
import { CoverPicker } from "./CoverPicker";
import { OFFLINE_SEND } from "./ActionBar";
import { T } from "@/lib/motion/tokens";

interface Props {
  drafts: Record<Platform, Draft>;
  accounts: Partial<Record<Platform, AccountView>>;
  media: { duration?: number | null; width?: number | null; height?: number | null } | null;
  poster: string | null;
  hook: string;
  /** The draft's name, the same one Content lists it under. */
  title: string;
  /** The main caption from Your Story; the hook stands in while there is none. */
  caption?: string;
  /** The uploaded video, played in the preview card. */
  src?: string | null;
  /** The preview dialog is open: the page's player pauses so two never play at once. */
  hold?: boolean;
  /** R1484: the forecast card, placed after the destinations it is about. */
  forecast?: React.ReactNode;
  tz: string;
  when: Date;
  onWhen: (d: Date) => void;
  /** R1431: a time picked with Next queue slot, so the launch can ask the server to hold that slot. */
  onQueuePick?: (d: Date) => void;
  mode: "now" | "schedule";
  onMode: (m: "now" | "schedule") => void;
  busy: boolean;
  error: string | null;
  /** The one way back to Everywhere. */
  onEdit: () => void;
  /** Switches a held place off, so the rest can go. */
  onLeaveOut: (p: Platform) => void;
  /** R1206: connect or reconnect a held place's account, right from here. */
  onConnect: (p: Platform) => void;
  /** R1206: open that one platform on Everywhere, for a failing check, a waiting suggestion or a first look. */
  onFix: (p: Platform) => void;
  /** Back to step 1 to swap in a version of the video that has music on it. */
  onReplaceVideo: () => void;
  /** 1083: the post's own cover image, if any; it also stands in for the poster in the summary. */
  coverUrl: string | null;
  onCover: (url: string | null) => void;
  /** Saves the draft if needed and returns its id: a cover belongs to a saved post. */
  ensurePost: () => Promise<string | null>;
  /** The saved post, for the booking dry run while a time is picked. */
  postId: string | null;
  /** What stops this time from being booked, or null; the action bar reads it. */
  onScheduleIssue: (line: string | null) => void;
  /** Off while the device is offline: nothing can be sent or booked without a connection. */
  online?: boolean;
  /** Places with a Pip suggestion still waiting: held back until it is accepted or rejected. */
  proposed?: Platform[];
  /** R1492: every account this person may post to, each listed on its own under its platform. */
  pool: DestAccount[];
  /** R1492: the accounts each place goes to, and how many picked ones are gone. */
  picks: Picks;
  /** R1492: one row per account picked, each checked on its own (lib: publish.ts destinations). */
  dests: Destination[];
  /** The platforms the studio offers right now. */
  live: readonly Platform[];
  /** R1492: the accounts picked for one platform; none left switches it off. */
  onAccounts: (p: Platform, ids: string[]) => void;
}

/** /api/best-time: slots only ever come from the creator's own posts; "none" says how many more are needed. */
export type BestAnswer = Omit<BestTimes, "source"> & { source: string; samples?: number; needed?: number };

/** GET /api/posts/[id]/check: the booking checks for a time, run before anything is booked. */
export interface ScheduleCheck {
  ok: boolean;
  issues?: { code: string; message: string; platform?: string }[];
  conflicts?: { postId: string; title: string; scheduledAt: string; platform: string }[];
  /** R1589: the day is at the creator's posting limit: offer the next free day or "Schedule anyway". */
  room?: { message: string; next: string | null; limit: unknown } | null;
}

export const SCHEDULE_CHECKING = "Checking that time.";

/** What stops this booking, in one line for the launch error, or null when nothing does. */
export function scheduleCheckLine(r: ScheduleCheck | null): string | null {
  if (!r || r.ok) return null;
  const lines = (r.issues ?? []).map((i) => {
    const where = i.platform ? PLATFORM_META[i.platform as Platform]?.name : null;
    return where && !i.message.startsWith(where) ? `${where}: ${i.message}` : i.message;
  });
  const near = [...new Set((r.conflicts ?? []).map((c) => c.title).filter(Boolean))];
  if (near.length) lines.push(`Booked close to it: ${near.slice(0, 3).join(", ")}${near.length > 3 ? ` and ${near.length - 3} more` : ""}.`);
  return lines.length ? lines.join(" ") : "That time doesn't work for this post. Pick another one.";
}

/** The line shown instead of best times while there is not enough of the creator's own data. */
export function bestTimesWaitLine(b: Pick<BestAnswer, "samples" | "needed">) {
  const needed = b.needed ?? MIN_SAMPLES;
  return typeof b.samples === "number" ? `Best times appear after ${needed} posts with views (${b.samples} so far).` : `Best times appear after ${needed} posts with views.`;
}

export const realSlots = (b: BestAnswer | null) => (b && b.source === "yours" ? b.slots : []);

/** R1480: what each of Publish now and Schedule for later does, under its own choice (R1484: inside each card). */
export const MODE_NOTE = { now: "Publishes as soon as you confirm.", schedule: "Goes out at the time you pick, even if you close this tab." } as const;
export const MULTI_LINE = "One video, with each platform's own words. Each account posts on its own, so one that fails never stops the others.";

const ease = "ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none";
const BAD = "text-[hsl(0_72%_42%)] dark:text-destructive";

/** R1484: each destination's state, as an icon and words (never colour alone). */
const KIND_LOOK: Record<RowKind, { Icon: typeof Check; tone: string }> = {
  ready: { Icon: CircleCheck, tone: "bg-success/10 text-success-ink" },
  approval: { Icon: Clock, tone: "bg-warning/15 text-warning-ink" },
  missing: { Icon: CircleAlert, tone: `bg-destructive/10 ${BAD}` },
  connection: { Icon: Unplug, tone: `bg-destructive/10 ${BAD}` },
  restriction: { Icon: Ban, tone: `bg-destructive/10 ${BAD}` },
};

/** R1492: each account's state on Launch, as an icon and words (never colour alone). */
const STATUS_LOOK: Record<DestStatus, { Icon: typeof Check; tone: string }> = {
  ready: { Icon: CircleCheck, tone: "bg-success/10 text-success-ink" },
  attention: { Icon: CircleAlert, tone: "bg-warning/15 text-warning-ink" },
  expired: { Icon: KeyRound, tone: `bg-destructive/10 ${BAD}` },
  format: { Icon: Film, tone: `bg-destructive/10 ${BAD}` },
  unavailable: { Icon: Ban, tone: `bg-destructive/10 ${BAD}` },
};

/** R1492: what kind of account it is, where the platform has more than one kind. */
export function accountKind(p: Platform, a: Pick<DestAccount, "companyPage" | "mock">): string | null {
  const kind = p === "linkedin" ? (a.companyPage ? "Company page" : "Personal profile") : p === "facebook" ? "Page" : p === "youtube" ? "Channel" : null;
  return [kind, a.mock ? "Practice account" : null].filter(Boolean).join(" · ") || null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Every hashtag the selected places will send, once each, in the order they first appear. */
export function postHashtags(drafts: Record<Platform, Draft>, targets: readonly Platform[]): string[] {
  const seen = new Map<string, string>();
  for (const t of targets) for (const m of composedCopy(t, drafts[t]).match(/#[\p{L}\p{N}_]+/gu) ?? []) if (!seen.has(m.toLowerCase())) seen.set(m.toLowerCase(), m);
  return [...seen.values()];
}

/** The two choices on Launch, as a radio group that arrow keys move through. */
const MODES = ["now", "schedule"] as const;

/**
 * Step 4, as a bento: the final preview with the real video, the timing and the cover and music cards beside it,
 * then every destination with its own state. It has no send button of its own: the action bar below carries the
 * one Publish or Schedule button.
 */
export function LaunchPanel(p: Props) {
  const [picking, setPicking] = useState(false);
  // Only the destinations the user left switched on. Nothing else is ever listed, and held ones are never sent.
  const targets = enabledPlatforms(p.drafts);
  // R1492: one row per account picked, each checked on its own (lib: publish.ts destinations).
  const rows = p.dests;
  const sending = rows.filter((r) => r.sending);
  const places = [...new Set(rows.map((r) => r.platform))];
  const diffs = diffRows(p.drafts, places);
  const sum = launchSummary(rows);
  const picked = rows.filter((r) => r.account).length;
  // A platform's warnings are about its words and video, shared by every account there: counted once per platform.
  const warnings = places.reduce((n, pl) => n + (rows.find((r) => r.platform === pl)?.warnings.length ?? 0), 0);
  // R1492: "Choose where to publish": every platform with an account to pick, plus any switched on without one.
  const [shown, setShown] = useState<Partial<Record<Platform, boolean>>>({});
  const groups = PLATFORMS.filter((pl) => p.drafts[pl].enabled || (p.live.includes(pl) && choicesOn(pl, p.pool).length > 0));
  const idsOn = (pl: Platform) => (p.picks[pl]?.accounts ?? []).map((a) => a.id);
  const canPost = (pl: Platform, a: DestAccount) => !accountHold(pl, a, { live: p.live });
  const eligible = groups.flatMap((pl) => choicesOn(pl, p.pool).filter((a) => canPost(pl, a)));
  const everyoneOn = eligible.every((a) => idsOn(a.platform as Platform).includes(a.id));
  const counts = platformCounts(rows);
  const pickAll = (pl: Platform, ids: string[]) => {
    const on = idsOn(pl);
    p.onAccounts(pl, [...on, ...ids.filter((id) => !on.includes(id))]);
  };
  const selectEveryone = () => {
    for (const pl of groups) {
      const ids = choicesOn(pl, p.pool).filter((a) => canPost(pl, a)).map((a) => a.id);
      if (ids.length) pickAll(pl, ids);
    }
  };
  const leaveOut = (r: Destination) => (r.account ? p.onAccounts(r.platform, idsOn(r.platform).filter((id) => id !== r.account!.id)) : p.onLeaveOut(r.platform));
  const tags = postHashtags(p.drafts, targets);
  const [best, setBest] = useState<BestAnswer | null>(null);
  const slots = realSlots(best);
  const peaks = best?.source === "yours" ? best.peakHours : [];
  const online = p.online ?? true;
  const [check, setCheck] = useState<{ busy: boolean; line: string | null; ok: boolean }>({ busy: false, line: null, ok: false });
  const video = useRef<HTMLVideoElement>(null);
  const radios = useRef<Record<string, HTMLButtonElement | null>>({});
  // One player on this step: it stops while the preview dialog plays its own.
  useEffect(() => {
    if (p.hold) video.current?.pause();
  }, [p.hold]);
  // The device's own zone, read after mount (the server render has none): a phone abroad still books in the profile's zone.
  const [deviceTz, setDeviceTz] = useState<string | null>(null);
  useEffect(() => {
    try {
      setDeviceTz(Intl.DateTimeFormat().resolvedOptions().timeZone || null);
    } catch {
      setDeviceTz(null);
    }
  }, []);
  const key = targets.join(",");
  useEffect(() => {
    let live = true;
    api<BestAnswer>(`/api/best-time?platforms=${key}`)
      .then((b) => live && setBest(b))
      .catch(() => live && setBest(null));
    return () => {
      live = false;
    };
  }, [key]);

  // R1534: what already goes out in the next three weeks, read when Schedule for later is on and each time the
  // picker opens, so the busy days are said before a time is picked. A read that fails says nothing.
  const [booked, setBooked] = useState<Booked[] | null>(null);
  useEffect(() => {
    if (p.mode !== "schedule") return;
    let live = true;
    api<{ posts: Booked[] }>(`/api/queue/booked${p.postId ? `?exclude=${encodeURIComponent(p.postId)}` : ""}`)
      .then((r) => live && setBooked(Array.isArray(r.posts) ? r.posts : []))
      .catch(() => live && setBooked((b) => b));
    return () => {
      live = false;
    };
  }, [p.mode, p.postId, picking]);
  const byDay = bookedByDay(booked ?? [], p.tz);
  const sameDay = booked ? sameDayLine(byDay, p.when, p.tz) : null;
  const busyDays = booked ? busyDaysLine(byDay, dayKey(new Date(), p.tz), p.tz) : null;

  // A time is checked as it is picked: in the future first, then the server's dry run (clashes, platform limits).
  // A check that can't be reached says nothing: the launch route enforces the same rules when the post is booked.
  const at = p.when.getTime();
  const { onScheduleIssue } = p;
  useEffect(() => {
    if (p.mode !== "schedule") {
      setCheck({ busy: false, line: null, ok: false });
      onScheduleIssue(null);
      return;
    }
    const local = scheduleProblem(new Date(at));
    if (local || !p.postId || !online) {
      setCheck({ busy: false, line: local, ok: false });
      onScheduleIssue(local);
      return;
    }
    let live = true;
    setCheck((c) => ({ ...c, busy: true }));
    // Schedule post waits until the dry run has answered for this time.
    onScheduleIssue(SCHEDULE_CHECKING);
    const t = setTimeout(() => {
      api<ScheduleCheck>(`/api/posts/${p.postId}/check?at=${encodeURIComponent(new Date(at).toISOString())}`)
        .then((r) => {
          if (!live) return;
          const line = scheduleCheckLine(r);
          setCheck({ busy: false, line, ok: !line });
          onScheduleIssue(line);
        })
        .catch(() => {
          if (!live) return;
          setCheck({ busy: false, line: null, ok: false });
          onScheduleIssue(null);
        });
    }, 450);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [p.mode, at, p.postId, online, key, onScheduleIssue]);

  const thumb = p.coverUrl ?? p.poster;
  const lead = p.mode === "now" ? "Publishing to" : "Scheduling for";
  const w = p.media?.width || 9;
  const h = p.media?.height || 16;
  const ratio = w / h;
  const words = (p.caption || p.hook).trim();

  const pickMode = (m: "now" | "schedule", open: boolean) => {
    if (p.busy) return;
    p.onMode(m);
    if (m === "schedule" && open) setPicking(true);
  };
  const onRadioKey = (e: React.KeyboardEvent, m: "now" | "schedule") => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const next = m === "now" ? "schedule" : "now";
    pickMode(next, false);
    radios.current[next]?.focus();
  };

  return (
    <div className="bento w-full" data-testid="launch-bento">
      <header className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 lg:mb-5">
        <div className="min-w-0">
          <p className="eyebrow mb-2">04 · Launch</p>
          <h2 className="display text-[clamp(1.9rem,3.4vw,2.75rem)]">
            Ready when <span className="energy-text">you are.</span>
          </h2>
          <p className="mt-2 text-[15px] leading-snug text-muted-foreground">Review your content and choose when it goes live.</p>
        </div>
        <dl data-testid="bento-launch-summary" aria-label="Publishing summary" className="flex flex-wrap gap-2 text-[13px]">
          <div className="flex min-h-9 items-center gap-1.5 rounded-full bg-secondary/60 px-3 hairline">
            <dt className="text-muted-foreground">Accounts</dt>
            <dd className="font-semibold tabular-nums">{picked}</dd>
          </div>
          <div className="flex min-h-9 items-center gap-1.5 rounded-full bg-secondary/60 px-3 hairline">
            <dt className="text-muted-foreground">Platforms</dt>
            <dd className="font-semibold tabular-nums">{places.length}</dd>
          </div>
          <div className="flex min-h-9 items-center gap-1.5 rounded-full bg-secondary/60 px-3 hairline">
            <dt className="text-muted-foreground">Ready</dt>
            <dd className="font-semibold tabular-nums">
              {sum.ready} of {sum.platforms}
            </dd>
          </div>
          <div className="flex min-h-9 items-center gap-1.5 rounded-full bg-secondary/60 px-3 hairline">
            <dt className="text-muted-foreground">Warnings</dt>
            <dd className="font-semibold tabular-nums">{warnings}</dd>
          </div>
          <div className={cn("flex min-h-9 items-center gap-1.5 rounded-full px-3 font-semibold", sum.platforms && !sum.attention ? KIND_LOOK.ready.tone : "bg-warning/15 text-warning-ink")}>
            <dt className="sr-only">Overall</dt>
            <dd className="flex items-center gap-1.5" role="status" aria-live="polite">
              {sum.platforms && !sum.attention ? <CircleCheck className="h-4 w-4" aria-hidden="true" /> : <AlertTriangle className="h-4 w-4" aria-hidden="true" />}
              {sum.overall}
            </dd>
          </div>
        </dl>
      </header>

      <div className="bento-grid">
        <section data-testid="bento-launch-preview" aria-labelledby="launch-summary" className="glass bento-card lp-preview b-7">
          <div className="lp-preview-row grid gap-4" data-shape={ratio < 1 ? "tall" : "wide"}>
            <div className="mx-auto w-full overflow-hidden rounded-[18px] bg-black hairline" style={{ aspectRatio: `${w} / ${h}`, maxWidth: `calc(min(540px, 62dvh) * ${ratio})` }}>
              {p.src ? (
                <video ref={video} src={p.src} poster={thumb ?? undefined} controls playsInline preload="metadata" className="h-full w-full object-contain" aria-label="Your video" />
              ) : thumb ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={thumb} alt="" decoding="async" className="h-full w-full object-cover" />
              ) : null}
            </div>
            <div className="min-w-0">
              <div className="flex items-start gap-3">
                <h3 id="launch-summary" className="min-w-0 flex-1 text-lg font-semibold leading-snug">
                  {p.title}
                </h3>
                <Button variant="subtle" size="sm" onClick={p.onEdit} className="min-h-11 shrink-0" aria-label="Edit the post in Everywhere">
                  <Pencil className="h-4 w-4" aria-hidden="true" /> Edit
                </Button>
              </div>
              {words && words !== p.title && (
                <p className="mt-2 line-clamp-6 whitespace-pre-line text-[15px] leading-relaxed text-foreground/90" title={words}>
                  <span className="sr-only">Caption: </span>
                  {words}
                </p>
              )}
              {tags.length > 0 && (
                <ul aria-label="Hashtags" className="mt-3 flex flex-wrap gap-1.5">
                  {tags.slice(0, 10).map((t) => (
                    <li key={t} className="rounded-full bg-secondary/70 px-2.5 py-1 text-[13px] font-medium text-foreground/90">
                      {t}
                    </li>
                  ))}
                  {tags.length > 10 && <li className="px-1 py-1 text-[13px] text-muted-foreground tabular-nums">and {tags.length - 10} more</li>}
                </ul>
              )}
              {/* R1533: where it goes sits in the preview card, under the words: each platform, its accounts and whether each
                  one is ready, so the creator sees the destinations beside the video instead of in a card further down. */}
              <div data-testid="bento-launch-destinations" role="group" aria-labelledby="launch-confirm" className="mt-4 border-t border-border/60 pt-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <h4 id="launch-confirm" className="text-sm font-semibold">
                    {lead}
                  </h4>
                  {rows.length > 0 && (
                    <p className={cn("flex items-center gap-1.5 text-[13px] font-medium tabular-nums", sending.length === rows.length ? "text-success-ink" : "text-muted-foreground")} role="status" aria-live="polite">
                      {sending.length === rows.length && <CircleCheck className="h-3.5 w-3.5" aria-hidden="true" />}
                      {readinessLine(rows)}
                    </p>
                  )}
                </div>
                {rows.length === 0 ? (
                  <p className="mt-2 text-[13px] text-muted-foreground">No accounts are selected. Pick at least one below.</p>
                ) : (
                  <ul className="mt-2.5 space-y-2.5" aria-label="Destinations">
                    {places.map((pl) => {
                      const d = diffs.find((x) => x.platform === pl);
                      const mine = rows.filter((r) => r.platform === pl);
                      const n = mine.filter((r) => r.account).length;
                      const name = PLATFORM_META[pl].name;
                      return (
                        <li key={pl} data-testid="launch-place" data-platform={pl} className="rounded-[18px] bg-secondary/30 p-2.5 hairline">
                          <p className="flex min-w-0 items-center gap-2 text-sm">
                            <PlatformOrb platform={pl} size={22} />
                            <span className="shrink-0 font-semibold">{name}</span>
                            <span className="min-w-0 truncate text-[13px] tabular-nums text-muted-foreground">
                              {PLATFORM_META[pl].format}
                              {n > 1 && <> · {plural(n, "account")}</>}
                              {d && d.hashtags > 0 && <> · {plural(d.hashtags, "hashtag")}</>}
                            </span>
                          </p>
                          {mine[0]?.warnings.map((wn) => (
                            <p key={wn} className="mt-1.5 flex items-start gap-1.5 text-[13px] leading-snug text-warning-ink">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {wn}
                            </p>
                          ))}
                          <ul className="mt-1.5 space-y-1" aria-label={`${name} accounts`}>
                            {mine.map((r) => {
                              const look = STATUS_LOOK[r.status];
                              const who = destinationName(r, rows);
                              return (
                                <li key={r.key} data-testid="launch-row" data-kind={r.kind} data-status={r.status} className="min-w-0">
                                  <div className="flex min-w-0 items-center gap-2 py-0.5">
                                    {r.account ? (
                                      <AccountAvatar src={r.account.avatar} name={r.account.displayName || r.handle || name} className={cn("h-7 w-7", !r.sending && "opacity-70")} />
                                    ) : (
                                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-secondary text-muted-foreground" aria-hidden="true">
                                        <Unplug className="h-3.5 w-3.5" />
                                      </span>
                                    )}
                                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{r.handle ?? "Not connected"}</span>
                                    {r.practice && <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-muted-foreground">Practice</span>}
                                    <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold", look.tone)}>
                                      <look.Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                      {DEST_STATUS_LABEL[r.status]}
                                    </span>
                                  </div>
                                  {r.sending ? (
                                    <span className="sr-only">{p.mode === "now" ? "Approved. Goes out when you publish." : "Approved. Goes out at that time."}</span>
                                  ) : (
                                    <div className="pb-1 pl-9">
                                      <p className="text-[13px] leading-snug text-foreground/90">Not sending. {r.reason}</p>
                                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                                        {r.fix && <FixButton fix={r.fix} name={who} disabled={p.busy || ((r.fix === "connect" || r.fix === "reconnect") && !online)} onClick={() => (r.fix === "connect" || r.fix === "reconnect" ? p.onConnect(r.platform) : r.fix === "video" ? p.onReplaceVideo() : p.onFix(r.platform))} />}
                                        <Button variant="ghost" size="sm" className="min-h-11" onClick={() => leaveOut(r)} disabled={p.busy}>
                                          Leave it out <span className="sr-only">{who}</span>
                                        </Button>
                                      </div>
                                    </div>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {sending.length > 1 && <p className="mt-2.5 text-[13px] leading-relaxed text-muted-foreground">{MULTI_LINE}</p>}
                {!online && <p className="mt-2.5 text-[13px] leading-relaxed text-muted-foreground">{OFFLINE_SEND}</p>}
              </div>
            </div>
          </div>
        </section>

        <div className="b-5 flex min-w-0 flex-col gap-4 lg:gap-5">
          <section data-testid="bento-launch-when" aria-labelledby="launch-when-h" className="glass bento-card">
            <h3 id="launch-when-h" className="bento-title">
              When should this go live?
            </h3>
            <div role="radiogroup" aria-labelledby="launch-when-h" className="mt-3 grid grid-cols-2 gap-2">
              {MODES.map((m) => {
                const on = p.mode === m;
                return (
                  <button
                    key={m}
                    ref={(el) => {
                      radios.current[m] = el;
                    }}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    aria-describedby={`launch-mode-${m}-note`}
                    tabIndex={on ? 0 : -1}
                    disabled={p.busy}
                    onClick={() => pickMode(m, true)}
                    onKeyDown={(e) => onRadioKey(e, m)}
                    className={cn(
                      "flex min-h-11 min-w-0 flex-col items-start gap-1.5 rounded-2xl p-3 text-left outline-none transition-[background-color,box-shadow] duration-200 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-60 sm:p-3.5",
                      ease,
                      on ? "bg-[hsl(var(--lime)/0.12)] shadow-[inset_0_0_0_2px_hsl(var(--lime))]" : "bg-secondary/40 hairline [@media(hover:hover)]:hover:bg-secondary/70",
                    )}
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className={cn("grid h-8 w-8 place-items-center rounded-full", on ? "lime-bg" : "bg-secondary text-muted-foreground")} aria-hidden="true">
                        {m === "now" ? <Send className="h-4 w-4" /> : <CalendarClock className="h-4 w-4" />}
                      </span>
                      {on && <CircleCheck className="h-5 w-5 text-primary" aria-hidden="true" />}
                    </span>
                    <span className="text-[15px] font-semibold leading-tight">{m === "now" ? "Publish now" : "Schedule for later"}</span>
                    <span id={`launch-mode-${m}-note`} className="text-[13px] leading-snug text-muted-foreground">
                      {MODE_NOTE[m]}
                    </span>
                  </button>
                );
              })}
            </div>

            {p.mode === "schedule" && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={T.nav} role="group" aria-label="Pick a time" className="mt-4 space-y-3">
                <button
                  type="button"
                  onClick={() => setPicking(true)}
                  className={cn("flex min-h-11 w-full items-center gap-3 rounded-2xl bg-secondary/50 p-3 text-left outline-none transition-[background-color] duration-200 focus-visible:ring-2 focus-visible:ring-ring hairline [@media(hover:hover)]:hover:bg-secondary", ease)}
                >
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-warning/15 text-warning-ink">
                    <CalendarDays className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs text-muted-foreground">Goes live</span>
                    <span className="block text-base font-semibold tabular-nums">
                      {fmt(p.when, p.tz, { weekday: "long", month: "short", day: "numeric" })}, {fmt(p.when, p.tz, { hour: "numeric", minute: "2-digit" })}{" "}
                      <span className="text-sm font-normal text-muted-foreground">{tzShort(p.tz)}</span>
                    </span>
                  </span>
                  <span className="text-sm font-medium text-muted-foreground">Change</span>
                </button>

                {booked && (
                  <div data-testid="launch-booked" className="space-y-1 px-1 text-[13px] leading-snug">
                    {sameDay && (
                      <p data-testid="launch-day-booked" className="flex items-start gap-2 text-foreground/90">
                        <span className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" /> {sameDay}
                      </p>
                    )}
                    <p data-testid="launch-busy-days" className="text-pretty text-muted-foreground">
                      {busyDays ?? "Nothing else is booked in the next 3 weeks."}
                    </p>
                  </div>
                )}

                <NextSlotButton onPick={p.onQueuePick ?? p.onWhen} value={p.when} exclude={p.postId} />

                {deviceTz && deviceTz !== p.tz && tzShort(deviceTz) !== tzShort(p.tz) && (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Times are in {tzShort(p.tz)}, the time zone on your Outlly profile. This device is on {tzShort(deviceTz)}.
                  </p>
                )}

                <p className={cn("flex items-start gap-2 text-[13px] leading-snug", check.line ? BAD : "text-muted-foreground")} role="status" aria-live="polite">
                  {check.busy ? (
                    <>
                      <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Checking that time for {sending.length === 1 ? PLATFORM_META[sending[0].platform].name : "each place"}
                    </>
                  ) : check.line ? (
                    <>
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {check.line}
                    </>
                  ) : check.ok ? (
                    <>
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-success-ink" aria-hidden="true" /> That time works for every place it&apos;s going.
                    </>
                  ) : null}
                </p>

                {best && slots.length === 0 && (
                  <p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
                    <Flame className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="tabular-nums">{bestTimesWaitLine(best)}</span>
                  </p>
                )}

                {best && slots.length > 0 && (
                  <div role="group" aria-labelledby="best-times" className="border-t border-border/60 pt-3">
                    <h4 id="best-times" className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                      <Flame className="h-4 w-4 text-accent" aria-hidden="true" /> Best times to post
                      <span className="rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-muted-foreground">From your posts</span>
                    </h4>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {slots.map((s) => {
                        const on = Math.abs(new Date(s.at).getTime() - p.when.getTime()) < 60_000;
                        return (
                          <button key={s.at} type="button" aria-pressed={on} onClick={() => p.onWhen(new Date(s.at))} className={cn("h-11 rounded-full px-4 text-sm font-semibold tabular-nums outline-none transition-[background-color,color] duration-200 focus-visible:ring-2 focus-visible:ring-ring hairline", ease, on ? "bg-foreground text-background" : "[@media(hover:hover)]:hover:bg-secondary/70")}>
                            {s.label}
                          </button>
                        );
                      })}
                    </div>
                    <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground">{best.reason}</p>
                  </div>
                )}
              </motion.div>
            )}
          </section>
          <CoverPicker targets={targets} coverUrl={p.coverUrl} ensurePost={p.ensurePost} onChange={p.onCover} />
          <MusicNote platforms={targets} onReplace={p.onReplaceVideo} />
        </div>

        <section data-testid="bento-launch-accounts" aria-labelledby="launch-accounts-h" className="glass bento-card b-12">
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h3 id="launch-accounts-h" className="bento-title">
                Choose where to publish
              </h3>
              <p className="mt-1 text-[13px] leading-snug text-muted-foreground">Select the accounts that should receive this post.</p>
            </div>
            {eligible.length > 1 && !everyoneOn && (
              <Button variant="subtle" size="sm" className="min-h-11" onClick={selectEveryone} disabled={p.busy}>
                <Check className="h-4 w-4" aria-hidden="true" /> Select all connected
              </Button>
            )}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <p data-testid="launch-account-count" className="text-sm font-semibold tabular-nums" role="status" aria-live="polite">
              {destinationLine(rows, p.mode)}
            </p>
            {counts.length > 1 && (
              <ul aria-label="Accounts per platform" className="flex flex-wrap gap-1.5">
                {counts.map((c) => (
                  <li key={c.platform} className="flex min-h-8 items-center gap-1.5 rounded-full bg-secondary/60 py-1 pl-1 pr-2.5 text-[13px] font-medium tabular-nums hairline">
                    <PlatformOrb platform={c.platform} size={20} />
                    <span className="sr-only">{PLATFORM_META[c.platform].name}: </span>
                    {c.selected}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {groups.length === 0 ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[18px] bg-secondary/40 p-4 hairline">
              <p className="text-sm text-muted-foreground">No accounts are connected yet. Connect one to publish this post.</p>
              <Button asChild variant="subtle" size="sm" className="min-h-11">
                <Link href="/accounts">
                  <Link2 className="h-4 w-4" aria-hidden="true" /> Connect an account
                </Link>
              </Button>
            </div>
          ) : (
            // Cards are never narrower than ~22rem, so a name and its status always fit: one column on a phone, two in
            // the studio beside the assistant, three only where there is room.
            <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] items-start gap-3">
              {groups.map((pl) => {
                const name = PLATFORM_META[pl].name;
                const list = choicesOn(pl, p.pool);
                const on = idsOn(pl);
                const ok = list.filter((a) => canPost(pl, a));
                const every = ok.length ? ok : list;
                const allOn = every.length > 0 && every.every((a) => on.includes(a.id));
                const open = shown[pl] ?? (on.length > 0 || groups.length === 1);
                const gone = p.picks[pl]?.gone ?? 0;
                return (
                  <div key={pl} data-testid="launch-account-group" data-platform={pl} className={cn("min-w-0 rounded-[20px] hairline transition-[background-color] duration-200", ease, on.length ? "bg-[hsl(var(--lime)/0.05)]" : "bg-secondary/35")}>
                    <div className="flex items-center gap-2 p-2.5 pl-3">
                      <PlatformOrb platform={pl} size={32} />
                      <div className="min-w-0 flex-1">
                        <h4 className="truncate text-[15px] font-semibold leading-tight">{name}</h4>
                        {/* On a phone the two counts wrap onto two lines rather than lose the selected one. */}
                        <p className="text-[13px] tabular-nums text-muted-foreground">
                          <span className="whitespace-nowrap">{list.length} connected ·</span> <span className="whitespace-nowrap">{on.length} selected</span>
                        </p>
                      </div>
                      {list.length > 1 && (
                        <Button variant="ghost" size="sm" className="min-h-11 shrink-0 px-3" onClick={() => (allOn ? p.onAccounts(pl, []) : pickAll(pl, every.map((a) => a.id)))} disabled={p.busy}>
                          {allOn ? "Deselect all" : "Select all"}
                          <span className="sr-only"> {name} accounts</span>
                        </Button>
                      )}
                      {list.length > 0 && (
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-controls={`launch-accounts-${pl}`}
                          onClick={() => setShown((s) => ({ ...s, [pl]: !open }))}
                          className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-full outline-none transition-[background-color] duration-200 focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-secondary/70", ease)}
                        >
                          <ChevronDown className={cn("h-5 w-5 text-muted-foreground transition-transform duration-300", ease, open && "rotate-180")} aria-hidden="true" />
                          <span className="sr-only">{open ? `Hide ${name} accounts` : `Show ${name} accounts`}</span>
                        </button>
                      )}
                    </div>
                    {list.length === 0 ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-3">
                        <p className="text-[13px] text-muted-foreground">No {name} account is connected yet.</p>
                        <Button variant="subtle" size="sm" className="min-h-11" onClick={() => p.onConnect(pl)} disabled={p.busy || !online}>
                          <Link2 className="h-4 w-4" aria-hidden="true" /> Connect <span className="sr-only">{name}</span>
                        </Button>
                      </div>
                    ) : (
                      <div id={`launch-accounts-${pl}`} inert={!open} className={cn("grid transition-[grid-template-rows] duration-300", ease, open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
                        <div className="min-h-0 overflow-hidden">
                          {gone > 0 && (
                            <p className="mx-3 mb-2 flex items-start gap-1.5 text-[13px] leading-snug text-warning-ink">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              {gone === 1 ? `One ${name} account picked for this post isn't connected any more, so it's off the list.` : `${gone} ${name} accounts picked for this post aren't connected any more, so they're off the list.`}
                            </p>
                          )}
                          <ul aria-label={`${name} accounts`} className="space-y-1.5 px-2 pb-2">
                            {list.map((a) => {
                              const isOn = on.includes(a.id);
                              const dest = isOn ? rows.find((r) => r.key === `${pl}:${a.id}`) : undefined;
                              const own = accountHold(pl, a, { live: p.live });
                              const status: DestStatus | null = dest ? dest.status : own ? own.status : null;
                              const why = dest ? (dest.sending ? null : dest.reason) : (own?.reason ?? null);
                              const look = status ? STATUS_LOOK[status] : null;
                              const handle = fmtHandle(a.username);
                              const title = a.displayName || handle || name;
                              const sub = [a.displayName && handle !== a.displayName ? handle : null, accountKind(pl, a)].filter(Boolean).join(" · ");
                              return (
                                <li key={a.id} data-testid="launch-account" data-selected={isOn} data-status={status ?? "connected"}>
                                  <label
                                    className={cn(
                                      "flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl p-2.5 transition-[background-color,box-shadow] duration-200 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                                      ease,
                                      isOn ? "bg-[hsl(var(--lime)/0.12)] shadow-[inset_0_0_0_2px_hsl(var(--lime))]" : "bg-background/50 hairline [@media(hover:hover)]:hover:bg-secondary/60",
                                      p.busy && "cursor-not-allowed opacity-60",
                                    )}
                                  >
                                    <input type="checkbox" className="sr-only" checked={isOn} disabled={p.busy} onChange={() => p.onAccounts(pl, toggleAccount(on, a.id))} aria-describedby={why ? `launch-acct-${a.id}-why` : undefined} />
                                    <span aria-hidden="true" className={cn("grid h-6 w-6 shrink-0 place-items-center rounded-lg transition-[background-color,box-shadow] duration-200", ease, isOn ? "lime-bg" : "bg-background shadow-[inset_0_0_0_2px_hsl(var(--border))]")}>
                                      {isOn && <Check className="h-4 w-4" strokeWidth={3} />}
                                    </span>
                                    <span className="relative shrink-0">
                                      <AccountAvatar src={a.avatar} name={title} />
                                      <PlatformOrb platform={pl} size={16} className="absolute -bottom-0.5 -right-0.5" />
                                    </span>
                                    <span className="min-w-0 flex-1">
                                      <span className="block truncate text-sm font-semibold">{title}</span>
                                      {sub && <span className="block truncate text-[13px] text-muted-foreground">{sub}</span>}
                                    </span>
                                    {look && status ? (
                                      <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold", look.tone)}>
                                        <look.Icon className="h-3.5 w-3.5" aria-hidden="true" />
                                        {DEST_STATUS_LABEL[status]}
                                      </span>
                                    ) : (
                                      <span className="shrink-0 text-xs font-medium text-muted-foreground">Connected</span>
                                    )}
                                  </label>
                                  {why && (
                                    <p id={`launch-acct-${a.id}-why`} className="px-3 pt-1 text-[13px] leading-snug text-foreground/90">
                                      {why}
                                    </p>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {p.forecast}
      </div>

      <Sheet open={picking} onOpenChange={setPicking} title="When should this go live?" description={`Times are in ${tzShort(p.tz)}.${peaks.length ? " Blue dots mark your best times to post." : ""}`} side="center">
        <DateTimePicker value={p.when} onChange={p.onWhen} tz={p.tz} peakHours={peaks} booked={booked ?? undefined} />
        <Button variant="primary" size="lg" className="mt-6 w-full" onClick={() => setPicking(false)}>
          That works
        </Button>
      </Sheet>
    </div>
  );
}

/** R1206: the one action that clears a held place: connect where it isn't, a new video, or open it on Everywhere. */
function FixButton({ fix, name, disabled, onClick }: { fix: Fix; name: string; disabled: boolean; onClick: () => void }) {
  const link = fix === "connect" || fix === "reconnect";
  return (
    <Button variant="subtle" size="sm" className="min-h-11" onClick={onClick} disabled={disabled}>
      {link ? <Link2 className="h-4 w-4" aria-hidden="true" /> : fix === "video" ? <Film className="h-4 w-4" aria-hidden="true" /> : <Pencil className="h-4 w-4" aria-hidden="true" />}
      {FIX_LABEL[fix]} <span className="sr-only">{link ? name : fix === "video" ? `, too long for ${name}` : `for ${name}, in Everywhere`}</span>
    </Button>
  );
}

/**
 * P4: the booked screen after Schedule. It only says "on the calendar" when the server returned the post as
 * scheduled with a time. It shows the time in the creator's own time zone, where it is going, a link that opens
 * the calendar on that day with this post open, and the way back to Create for the next one.
 */
export function ScheduledView({ post, when, tz, poster, onAnother, accounts = [] }: { post?: PostView | null; when: string; tz: string; poster: string | null; onAnother: () => void; accounts?: readonly { id: string; username?: string | null }[] }) {
  // `when` alone is the pre-P4 call (the launch reply's time); pass `post` and only a confirmed booking counts.
  const at = post ? (post.status === "scheduled" ? post.scheduledAt : null) : when;
  // R1492: a platform booked for several accounts names each one: "Instagram (@outlly) and Instagram (@outlly.creators)".
  const booked = post?.targets ?? [];
  const where = booked.map((t) => {
    const a = t.accountId && booked.filter((x) => x.platform === t.platform).length > 1 ? accounts.find((x) => x.id === t.accountId) : undefined;
    return a ? `${PLATFORM_META[t.platform].name} (${fmtHandle(a.username)})` : PLATFORM_META[t.platform].name;
  });
  const whereText = where.length > 1 ? `${where.slice(0, -1).join(", ")} and ${where[where.length - 1]}` : (where[0] ?? "");
  if (!at)
    return (
      <div className="mx-auto flex max-w-xl flex-col items-center py-10 text-center">
        <Pip size={84} mood="sad" />
        <h2 className="display mt-6 text-[clamp(2rem,5vw,3rem)]">We couldn&apos;t confirm the booking.</h2>
        <p className="mt-4 text-lg text-muted-foreground">Nothing is booked until the calendar shows it. Open Content to see where this post stands.</p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Button asChild variant="primary" size="lg">
            <Link href="/content">
              <LayoutGrid className="h-5 w-5" aria-hidden="true" /> Open Content
            </Link>
          </Button>
          <Button variant="subtle" size="lg" onClick={onAnother}>
            <Plus className="h-5 w-5" aria-hidden="true" /> Create another
          </Button>
        </div>
      </div>
    );
  const zone = tzShort(tz);
  return (
    <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} transition={T.card} className="mx-auto flex max-w-xl flex-col items-center py-10 text-center">
      <motion.div initial={{ rotate: -8, y: 20 }} animate={{ rotate: -4, y: 0 }} transition={T.card} className="glass-strong relative mb-10 w-52 rounded-[28px] p-3 shadow-[0_40px_80px_-30px_hsl(var(--warning)/0.4)]" aria-hidden="true">
        <div className="rounded-t-2xl bg-warning px-4 py-2 text-left text-sm font-bold uppercase tracking-wider text-[hsl(var(--lime-foreground))]">{fmt(at, tz, { month: "long" })}</div>
        <div className="flex items-center gap-3 p-4">
          <span className="display text-6xl tabular-nums">{fmt(at, tz, { day: "numeric" })}</span>
          <span className="text-left text-sm text-muted-foreground tabular-nums">
            {fmt(at, tz, { weekday: "long" })}
            <br />
            {fmt(at, tz, { hour: "numeric", minute: "2-digit" })} {zone}
          </span>
        </div>
        {poster && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={poster} alt="" decoding="async" className="absolute -right-8 -top-6 aspect-[9/16] w-16 rotate-[10deg] rounded-xl object-cover shadow-xl hairline" />
        )}
      </motion.div>
      <Icon3D name="schedule" size={88} className="mb-6" />
      <h2 className="display text-[clamp(2.4rem,6vw,4rem)]">It&apos;s on the calendar.</h2>
      <StatusBadge status="scheduled" className="mt-4" />
      <p className="mt-4 text-lg text-muted-foreground">
        We&apos;ll send it{whereText ? ` to ${whereText}` : ""} on <span className="tabular-nums">{fmt(at, tz, { weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span> {zone}. Change it any time before then.
      </p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <Button asChild variant="primary" size="lg">
          <Link href={post ? calendarHref(post.id, at, tz) : "/calendar"}>
            <CalendarDays className="h-5 w-5" aria-hidden="true" /> Open in Calendar
          </Link>
        </Button>
        <Button variant="subtle" size="lg" onClick={onAnother}>
          <Plus className="h-5 w-5" aria-hidden="true" /> Create another
        </Button>
      </div>
    </motion.div>
  );
}
