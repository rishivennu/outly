"use client";
import { fmtHandle } from "@/lib/handle";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CalendarCheck2, CalendarClock, Check, ChevronLeft, ImagePlus, Loader2, Plus, RotateCcw, UploadCloud, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/field";
import { DateTimePicker } from "@/components/shared/DateTimePicker";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { beginTurn } from "@/components/glass/turn";
import { fmt, tzShort } from "@/components/shell/UserContext";
import { api, ApiError } from "@/lib/client/api";
import { looksLikePhoto, PHOTO_ACCEPT, uploadPhoto } from "@/lib/client/image";
import { fileKey } from "./UploadCard";
import { BulkKindTabs } from "./BulkKindTabs";
import { PLATFORM_META, PLATFORMS, type Platform } from "@/lib/domain";
import { supportsFormat } from "@/lib/formats";
import { BULK_ACCOUNTS_MAX, BULK_PHOTO_MAX as BULK_MAX, accountRounds, newBatchId, bulkCopyIssues, splitTextPosts, titleFromFilename, titleFromText } from "@/lib/posts/bulk";
import { firstTooSoon, joinAnd } from "@/lib/posts/csv";
import { bookingFailure, isBookingAnswer, keyForPayload, newIdempotencyKey } from "@/lib/posts/bulk-submit";
import { cn } from "@/lib/utils";
import { DOCK_BAR_LIFT } from "@/lib/nav-config";
import { BatchPreview } from "@/components/schedule/BatchPreview";
import { AccountSchedule } from "@/components/schedule/AccountSchedule";
import { moveRowTo } from "@/lib/schedule/availability-core";
import { ScheduleConflictDialog, type ConflictChoice } from "@/components/schedule/ScheduleConflictDialog";
import { itemId, suggestedTimes, useBatchCalendar, type BulkPlan, type Placement } from "@/components/schedule/useBatchCalendar";
import { BatchBoard, type BoardCard, type Timing } from "@/components/schedule/BatchBoard";
import { rhythmLabel, unitTimes, type PlaceTime } from "@/lib/schedule/preview-core";
import type { AccountView, PostView } from "./types";

export type BulkKind = "photo" | "text";

interface Row {
  key: string;
  /** Photos only: the picked file, until it is stored. */
  file: File | null;
  title: string;
  caption: string;
  state: "waiting" | "uploading" | "ready" | "failed";
  error?: string;
  media?: { id: string };
  preview?: string;
  at: string | null;
  /** The creator picked this time themselves, so a new plan leaves it alone. */
  pinned: boolean;
  /** R1601: with "Own time per place", a place's own time (a place not listed goes at `at`). */
  times?: Partial<Record<Platform, string>>;
}
type Plan = BulkPlan;
type Done = { posts: PostView[]; failed: { index: number; postId: string; message: string }[]; warnings?: { index: number; message: string }[] };
/** What was sent when the answer couldn't be trusted either way. */
type Unsure = { message: string; sent: { title: string; at: string }[] };

const CONCURRENT = 2;
let seq = 0;
const WORD: Record<BulkKind, { one: string; many: string }> = { photo: { one: "photo", many: "photos" }, text: { one: "post", many: "posts" } };

/**
 * Bulk photo and text posts: one kind per batch, the same places for all, each its own time. Booking goes through
 * /api/posts/bulk with its format, so every server check (role, accounts, plan, platform rules, caps) applies.
 */
export function BulkPostsPlanner({ kind, accounts, tz, noX }: { kind: BulkKind; accounts: AccountView[]; tz: string; noX: string | null }) {
  const toast = useToast();
  const word = WORD[kind];
  const live = useMemo(() => accounts.filter((a) => a.status === "connected" && supportsFormat(a.platform, kind) && !(noX && a.platform === "x")), [accounts, kind, noX]);
  const connected = useMemo(() => PLATFORMS.filter((p) => live.some((a) => a.platform === p)), [live]);
  // Connected places this kind of post can't go to, named so nobody wonders where they went.
  const elsewhere = useMemo(() => PLATFORMS.filter((p) => !supportsFormat(p, kind) && accounts.some((a) => a.platform === p && a.status === "connected")), [accounts, kind]);
  const xOff = !!noX && accounts.some((a) => a.platform === "x" && a.status === "connected");
  const multi = useMemo(() => connected.some((p) => live.filter((a) => a.platform === p).length > 1), [connected, live]);
  const [chosen, setChosen] = useState<Platform[]>(() => connected);
  const [acctIds, setAcctIds] = useState<string[]>(() => connected.map((p) => live.find((a) => a.platform === p)!.id));
  const platforms = multi ? PLATFORMS.filter((p) => acctIds.some((id) => live.find((a) => a.id === id)?.platform === p)) : chosen;
  // Always the exact accounts on screen, so the server never picks a default account the creator didn't see.
  const sendIds = multi ? acctIds : live.filter((a) => chosen.includes(a.platform)).map((a) => a.id);
  const rounds = multi ? accountRounds(live.filter((a) => acctIds.includes(a.id))).length : 1;

  const [rows, setRows] = useState<Row[]>([]);
  const [hashtags, setHashtags] = useState("");
  const [paste, setPaste] = useState("");
  // R1558: every post from this planner session shares one batch id, so the Calendar and Content can filter by it.
  const [batchId] = useState(newBatchId);
  const pasted = useMemo(() => splitTextPosts(paste), [paste]);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [bookError, setBookError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [unsure, setUnsure] = useState<Unsure | null>(null);
  const inFlight = useRef(false);
  const lastKey = useRef<{ fingerprint: string; key: string } | null>(null);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const aborts = useRef(new Map<string, AbortController>());
  const patch = useCallback((key: string, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r))), []);

  /* ---------- adding ---------- */
  const addPhotos = (files: FileList | File[]) => {
    const have = new Set(rows.flatMap((r) => (r.file ? [fileKey(r.file)] : [])));
    const all = Array.from(files);
    const photos: File[] = [];
    for (const f of all) {
      if (!looksLikePhoto(f) || have.has(fileKey(f))) continue;
      have.add(fileKey(f));
      photos.push(f);
    }
    if (photos.length < all.length) toast("Some files were left out: they weren't photos, or were already in this batch.", "info");
    const room = BULK_MAX - rows.length;
    if (room <= 0) return toast(`That's ${BULK_MAX} already. Book these first, then start another batch.`, "info");
    if (photos.length > room) toast(`Added the first ${room}. A batch holds up to ${BULK_MAX} photos.`, "info");
    const fresh = photos.slice(0, room).map((file): Row => ({ key: `p${++seq}`, file, title: titleFromFilename(file.name), caption: "", state: "waiting", at: null, pinned: false }));
    setRows((rs) => [...rs, ...fresh]);
  };
  const addTexts = (texts: string[]) => {
    const room = BULK_MAX - rows.length;
    if (room <= 0) return toast(`That's ${BULK_MAX} already. Book these first, then start another batch.`, "info");
    if (texts.length > room) toast(`Added the first ${room}. A batch holds up to ${BULK_MAX} posts.`, "info");
    setRows((rs) => [...rs, ...texts.slice(0, room).map((caption): Row => ({ key: `t${++seq}`, file: null, title: "", caption, state: "ready", at: null, pinned: false }))]);
  };

  /* ---------- photo uploads, two at a time (converted to JPEG and fitted to the feed, as Create does) ---------- */
  useEffect(() => {
    if (kind !== "photo") return;
    const running = rows.filter((r) => r.state === "uploading").length;
    for (const r of rows.filter((x) => x.state === "waiting" && x.file).slice(0, Math.max(0, CONCURRENT - running))) {
      patch(r.key, { state: "uploading", error: undefined });
      const ctrl = new AbortController();
      aborts.current.set(r.key, ctrl);
      uploadPhoto(r.file!, "feed", ctrl.signal)
        .then(({ media, preview }) => !ctrl.signal.aborted && patch(r.key, { state: "ready", media: { id: media.id }, preview }))
        .catch((e) => !ctrl.signal.aborted && patch(r.key, { state: "failed", error: e instanceof ApiError ? e.message : "Something got in the way." }))
        .finally(() => aborts.current.delete(r.key));
    }
  }, [rows, patch, kind]);
  useEffect(() => () => aborts.current.forEach((c) => c.abort()), []);

  /* ---------- suggested times, R1589: found on the whole calendar at the batch's rhythm ---------- */
  const rowTitle = (i: number) => {
    const r = rows[i];
    if (!r) return `${word.one[0].toUpperCase() + word.one.slice(1)} ${i + 1}`;
    return (kind === "text" ? titleFromText(r.caption) : r.title.trim()) || `${word.one[0].toUpperCase() + word.one.slice(1)} ${i + 1}`;
  };
  const respace = () => setRows((rs) => rs.map((r) => ({ ...r, pinned: false })));
  const [timing, setTiming] = useState<Timing>("same");
  const partsOf = (r: Row): PlaceTime[] | null => (timing === "separate" && r.at ? platforms.map((p) => ({ platform: p, at: r.times?.[p] ?? r.at! })) : null);
  const cal = useBatchCalendar({ platforms, accountIds: sendIds, items: rows.map((r, i) => ({ title: rowTitle(i), at: r.at, pinned: r.pinned, parts: partsOf(r) })), format: kind, onReplan: respace, timing, nameOf: (p) => PLATFORM_META[p as Platform]?.name ?? p });
  const plan: Plan | null = cal.plan;
  const placesText = multi ? `${acctIds.length} account${acctIds.length === 1 ? "" : "s"}` : joinAnd(platforms.map((p) => PLATFORM_META[p].name));
  useEffect(() => {
    if (!plan) return;
    setRows((rs) => {
      const pinned = new Set(rs.filter((r) => r.pinned && r.at).map((r) => r.at));
      const free = suggestedTimes(plan).filter((s) => !pinned.has(s));
      let i = 0;
      return rs.map((r) => (r.pinned ? r : { ...r, at: free[i++] ?? r.at }));
    });
  }, [plan]);

  /* ---------- checks, the same rules the server applies ---------- */
  const tags = kind === "photo" ? hashtags : "";
  const issues = useMemo(() => new Map(rows.map((r) => [r.key, platforms.length ? bulkCopyIssues({ caption: r.caption, hashtags: tags }, platforms, kind) : []])), [rows, platforms, tags, kind]);
  const firstBad = rows.findIndex((r) => issues.get(r.key)?.length);
  const sameWords = kind === "text" ? rows.findIndex((r, i) => r.caption.trim() && rows.findIndex((x) => x.caption.trim() === r.caption.trim()) !== i) : -1;
  const uploading = rows.some((r) => r.state === "uploading" || r.state === "waiting");
  const failedUploads = rows.filter((r) => r.state === "failed").length;
  const total = rows.length * rounds;
  const overPlan = plan?.left != null && total > plan.left;
  const missingTime = rows.some((r) => !r.at);
  const why = !rows.length
    ? null
    : !platforms.length
      ? "Pick at least one place to send them."
      : uploading
        ? "Waiting for uploads to finish."
        : failedUploads
          ? "Retry or remove the photos that didn't upload."
          : firstBad >= 0
            ? `${word.one[0].toUpperCase() + word.one.slice(1)} ${firstBad + 1} needs a change first.`
            : sameWords >= 0
              ? `Post ${sameWords + 1} has the same words as another one in this batch.`
              : overPlan
                ? `${plan!.planName} has ${plan!.left} post${plan!.left === 1 ? "" : "s"} left ${plan!.period === "week" ? "this week" : "this month"} and this batch is ${total}. Remove some or upgrade in Billing.`
                : missingTime
                  ? "Finding times…"
                  : null;
  const canBook = rows.length > 0 && !why && !busy;

  /** `placed`: the conflict dialog's choice (how, the days confirmed, the held days, the times it settled on). */
  const book = async (placed?: Placement) => {
    if (inFlight.current) return;
    const back = placed?.times ? unitTimes(cal.units, placed.times, rows.length) : null;
    const atOf = (i: number) => back?.[i]?.at ?? rows[i]!.at;
    const partsAt = (i: number) => (back?.[i] ? back[i]!.parts : partsOf(rows[i]!));
    // R1589: a batch never lands on a busy calendar silently. Conflicts open the one dialog first.
    if (cal.needsChoice(placed)) return;
    const late = firstTooSoon(rows.map((_, i) => atOf(i)), Date.now());
    if (late >= 0) return toast(`The time for ${word.one} ${late + 1} has passed or is under a minute away. Pick a new time for it, then book.`, "error");
    inFlight.current = true;
    // R1503: a batch booked in full turns to its summary behind the Sweep (Liquid Glass only). What was pressed is
    // taken here, before the focus moves to the status line.
    const turn = beginTurn();
    // The form goes inert and the button disabled while booking: focus moves to the status line instead of the body.
    document.getElementById("bulk-status")?.focus();
    setBusy(true);
    setBookError(null);
    const items = rows.map((x, i) => ({ ...(kind === "photo" ? { mediaId: x.media!.id } : {}), title: kind === "text" ? titleFromText(x.caption) : x.title, caption: x.caption, hashtags: tags || null, scheduledAt: atOf(i)!, ...(partsAt(i)?.length ? { times: partsAt(i)!.map((t) => ({ platform: t.platform, scheduledAt: t.at })) } : {}) }));
    const n = items.length;
    const batch = { id: batchId, name: `Batch · ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" })} · ${n} ${kind === "photo" ? "photo" : "text post"}${n === 1 ? "" : "s"}` };
    // R1589: how it was placed goes with it, so the server checks the calendar the same way inside its lock.
    const payload = { format: kind, platforms, accountIds: sendIds, items, batch, schedule: cal.placement(placed) };
    const idem = (lastKey.current = keyForPayload(lastKey.current, JSON.stringify(payload), newIdempotencyKey));
    try {
      const r = await api<unknown>("/api/posts/bulk", { method: "POST", json: payload, headers: { "idempotency-key": idem.key } });
      if (!isBookingAnswer(r)) throw new Error("unreadable answer");
      const booked = r as Done;
      if (!r.failed.length) await turn(() => setDone(booked));
      else setDone(booked);
      if (!r.failed.length) toast(`${r.posts.length} post${r.posts.length === 1 ? "" : "s"} booked.`);
    } catch (e) {
      // The calendar changed since the preview, or a day wasn't confirmed: nothing was written. That is the one
      // conflict dialog again, with the fresh free days, and a new key for whatever is sent next.
      if (await cal.refused(e, Object.fromEntries(cal.units.map((u) => [u.id, placed?.times?.[u.id] ?? u.at ?? ""])))) {
        lastKey.current = null;
        return;
      }
      // A refusal from the server's checks comes before anything is written. Anything else may not have: never
      // say nothing was booked, and never send the batch again from here.
      if (bookingFailure(e) === "refused") setBookError((e as ApiError).message);
      else setUnsure({ message: e instanceof ApiError && e.status >= 500 && e.message !== "Something got in the way." ? e.message : "We lost touch with Outlly before it answered.", sent: items.map((x) => ({ title: x.title || "Untitled", at: x.scheduledAt })) });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const remove = (key: string) => {
    aborts.current.get(key)?.abort();
    setRows((rs) => rs.filter((r) => r.key !== key));
    if (editing === key) setEditing(null);
  };
  const toggleAcct = (id: string) => setAcctIds((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : xs.length >= BULK_ACCOUNTS_MAX ? xs : live.filter((a) => a.id === id || xs.includes(a.id)).map((a) => a.id)));
  const toggle = (p: Platform) => setChosen((ps) => (ps.includes(p) ? ps.filter((x) => x !== p) : PLATFORMS.filter((x) => x === p || ps.includes(x))));
  const when = (iso: string) => fmt(iso, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  // Leaving with a batch in progress, or while it is being booked, asks first.
  const guard = rows.length > 0 && !done && !unsure;
  useEffect(() => {
    if (!guard && !busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [guard, busy]);

  if (done) return <Booked done={done} word={word} when={when} />;
  if (unsure) return <NotConfirmed unsure={unsure} when={when} />;

  return (
    <div className="page-frame max-w-4xl pb-28 pt-8 lg:pt-14">
      <Link href="/create" onClick={(e) => (busy || (rows.length > 0 && !window.confirm(`Leave this batch? The ${rows.length === 1 ? "item" : `${rows.length} items`} in it won't be kept.`))) && e.preventDefault()} aria-disabled={busy || undefined} className={cn("inline-flex min-h-[44px] items-center gap-1 text-sm text-muted-foreground hover:text-foreground", busy && "pointer-events-none opacity-60")}>
        <ChevronLeft className="h-4 w-4" /> One post instead
      </Link>
      <BulkKindTabs current={kind} count={rows.length} locked={busy} />
      <p className="eyebrow mb-3 mt-4">Plan a batch · {tzShort(tz)}</p>
      <h1 className="display st-title">{rows.length ? `${rows.length} ${rows.length === 1 ? word.one : word.many}, one go.` : kind === "photo" ? "A week of photos, one go." : "A week of text posts, one go."}</h1>
      <p className="mt-4 max-w-lg text-muted-foreground">
        {kind === "photo"
          ? `Up to ${BULK_MAX} photos, one photo per post. Each is saved as a JPEG and cropped to fit a feed (4:5 to 1.91:1), as in Create.`
          : `Up to ${BULK_MAX} text posts, words only.`}{" "}
        We space them over the days ahead at your best times, and you can change any time before booking.
      </p>

      {connected.length === 0 ? (
        <div className="mt-10 rounded-[24px] p-6 hairline">
          <p className="font-semibold">Connect a place that takes {word.many} first.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {kind === "text" ? "Text posts go to X, Threads, Facebook, LinkedIn, Bluesky and Telegram." : "Photos go to Instagram, Threads, Facebook, LinkedIn, X, Bluesky and Telegram."}
          </p>
          <Button asChild variant="lime" className="mt-4">
            <Link href="/accounts">Connect an account</Link>
          </Button>
        </div>
      ) : (
        <>
          {/* Locked while booking: what is sent is what is on screen. */}
          <div inert={busy || undefined}>
            <section aria-labelledby="bulk-where" className="mt-10">
              <h2 id="bulk-where" className="text-sm font-semibold">Send them to</h2>
              {multi && <p className="mt-1 text-sm text-muted-foreground">Pick accounts. Each {word.one} becomes one post per account, all at the same time.</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                {multi
                  ? live.map((a) => {
                      const on = acctIds.includes(a.id);
                      return (
                        <button key={a.id} type="button" aria-pressed={on} onClick={() => toggleAcct(a.id)} title={fmtHandle(a.username)} className={cn("inline-flex min-h-[44px] min-w-0 max-w-full items-center gap-2 rounded-full py-1.5 pl-1.5 pr-4 text-sm font-medium transition hairline", on ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}>
                          <PlatformOrb platform={a.platform} size={30} surface={on ? "inverse" : undefined} />
                          <span className="min-w-0 truncate">{fmtHandle(a.username)}</span>
                          <span className="sr-only"> on {PLATFORM_META[a.platform].name}</span>
                          {on && <Check className="h-4 w-4 shrink-0" aria-hidden />}
                        </button>
                      );
                    })
                  : connected.map((p) => {
                      const on = platforms.includes(p);
                      return (
                        <button key={p} type="button" aria-pressed={on} onClick={() => toggle(p)} className={cn("inline-flex min-h-[44px] items-center gap-2 rounded-full py-1.5 pl-1.5 pr-4 text-sm font-medium transition hairline", on ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}>
                          <PlatformOrb platform={p} size={30} surface={on ? "inverse" : undefined} />
                          {PLATFORM_META[p].name}
                          {on && <Check className="h-4 w-4" aria-hidden />}
                        </button>
                      );
                    })}
              </div>
              {(elsewhere.length > 0 || xOff) && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {elsewhere.length > 0 && `${joinAnd(elsewhere.map((p) => PLATFORM_META[p].name))} ${kind === "text" ? "need a photo or video" : "take videos only"}, so ${elsewhere.length === 1 ? "it isn't" : "they aren't"} here. `}
                  {xOff && `X isn't on ${noX}.`}
                </p>
              )}
              <AccountSchedule className="mt-3" availability={cal.availability} tz={tz} inline={rows.length === 0} />
            </section>

            {kind === "photo" ? (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(true);
                }}
                onDragLeave={() => setOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(false);
                  if (e.dataTransfer.files.length) addPhotos(e.dataTransfer.files);
                }}
                className={cn("mt-8 flex flex-col items-center justify-center gap-3 rounded-[28px] border-2 border-dashed p-8 text-center transition", over ? "border-[hsl(var(--lime))] bg-[hsl(var(--lime)/0.08)]" : "border-border")}
              >
                <UploadCloud className="h-8 w-8 text-muted-foreground" aria-hidden />
                <p className="text-sm text-muted-foreground">{rows.length >= BULK_MAX ? `That's the ${BULK_MAX}-photo limit for one batch.` : "Drag photos here, or"}</p>
                <Button variant="subtle" onClick={() => picker.current?.click()} disabled={rows.length >= BULK_MAX}>
                  <ImagePlus className="h-4 w-4" aria-hidden /> Choose photos
                </Button>
                <p className="text-xs text-muted-foreground">JPEG, PNG or WebP · {BULK_MAX - rows.length} more fit in this batch</p>
                <input
                  ref={picker}
                  type="file"
                  multiple
                  accept={PHOTO_ACCEPT}
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={(e) => {
                    if (e.target.files?.length) addPhotos(e.target.files);
                    e.target.value = "";
                  }}
                />
              </div>
            ) : (
              <section aria-labelledby="bulk-paste" className="mt-8 rounded-[24px] p-4 hairline sm:p-5">
                <Label htmlFor="bulk-paste-box" id="bulk-paste">Paste your posts</Label>
                <p id="bulk-paste-hint" className="mt-1 text-xs text-muted-foreground">Leave a blank line between posts.</p>
                <Textarea id="bulk-paste-box" aria-describedby="bulk-paste-hint" className="mt-2" rows={5} value={paste} maxLength={50_000} onChange={(e) => setPaste(e.target.value)} />
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    variant="subtle"
                    disabled={!pasted.length || rows.length >= BULK_MAX}
                    onClick={() => {
                      addTexts(pasted);
                      setPaste("");
                    }}
                  >
                    <Plus className="h-4 w-4" aria-hidden /> {pasted.length ? `Add ${pasted.length} ${pasted.length === 1 ? "post" : "posts"}` : "Add posts"}
                  </Button>
                  <Button variant="ghost" onClick={() => addTexts([""])} disabled={rows.length >= BULK_MAX}>
                    Add a blank post
                  </Button>
                </div>
              </section>
            )}

            {plan && rows.length > 0 && (
              <p className="mt-6 flex items-start gap-2 text-sm text-muted-foreground" aria-live="polite">
                <CalendarClock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <span>
                  Spaced over the days ahead at {rhythmLabel(cal.freq, word.one).toLowerCase()}, from your first day. A day that already has posts asks you first. {plan.reason}
                </span>
              </p>
            )}

            <ol className="mt-6 space-y-3" aria-label={`${word.many[0].toUpperCase() + word.many.slice(1)} in this batch`}>
              {rows.map((r, i) => {
                const problems = issues.get(r.key) ?? [];
                const label = `${word.one} ${i + 1}`;
                return (
                  <li key={r.key} className="rounded-[24px] p-3 hairline sm:p-4">
                    <div className="flex gap-3 sm:gap-4">
                      {kind === "photo" && (
                        <div className="relative h-24 w-20 shrink-0 overflow-hidden rounded-2xl bg-secondary hairline">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {r.preview && <img src={r.preview} alt="" decoding="async" className="h-full w-full object-cover" />}
                          <span className="tabular absolute left-1.5 top-1.5 rounded-full bg-black/60 px-1.5 text-xs font-semibold text-white">{i + 1}</span>
                          {r.state !== "ready" && (
                            <div className="absolute inset-0 grid place-items-center bg-black/45 text-white">
                              {r.state === "failed" ? <AlertTriangle className="h-5 w-5" aria-hidden /> : r.state === "uploading" ? <Loader2 className="h-5 w-5 animate-spin" aria-label="Uploading" /> : <span className="text-xs font-semibold">Queued</span>}
                            </div>
                          )}
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            {kind === "photo" ? (
                              <>
                                <Label htmlFor={`t-${r.key}`} className="sr-only">Title for {label}</Label>
                                <Input id={`t-${r.key}`} value={r.title} maxLength={200} onChange={(e) => patch(r.key, { title: e.target.value })} placeholder="Title (only you see it)" />
                              </>
                            ) : (
                              <p className="text-xs font-semibold tabular-nums text-muted-foreground">Post {i + 1}</p>
                            )}
                          </div>
                          <Button variant="ghost" size="icon" onClick={() => remove(r.key)} aria-label={`Remove ${label}`}>
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                        <Label htmlFor={`c-${r.key}`} className="sr-only">{kind === "photo" ? `Caption for ${label}` : `Words for ${label}`}</Label>
                        <Textarea id={`c-${r.key}`} rows={kind === "text" ? 4 : 2} value={r.caption} maxLength={5000} onChange={(e) => patch(r.key, { caption: e.target.value })} placeholder={kind === "photo" ? "Caption (optional)" : "What do you want to say?"} aria-invalid={problems.length > 0 || undefined} aria-describedby={problems.length ? `e-${r.key}` : undefined} />
                        {problems.length > 0 && (
                          <ul id={`e-${r.key}`} className="space-y-1 text-xs text-[hsl(0_72%_38%)] dark:text-destructive">
                            {problems.map((m) => (
                              <li key={m} className="flex items-start gap-1.5">
                                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                                {m}
                              </li>
                            ))}
                          </ul>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          <Button variant={editing === r.key ? "primary" : "subtle"} size="sm" className="min-h-11" onClick={() => setEditing(editing === r.key ? null : r.key)} aria-expanded={editing === r.key} disabled={!r.at}>
                            <CalendarClock className="h-4 w-4" /> {r.at ? when(r.at) : "Finding a time…"}
                          </Button>
                          {r.pinned && (
                            <button type="button" className="min-h-[44px] px-1 text-xs text-muted-foreground underline-offset-4 hover:underline" onClick={() => patch(r.key, { pinned: false })}>
                              Use the suggestion
                            </button>
                          )}
                          {r.state === "failed" && (
                            <Button variant="danger" size="sm" className="min-h-11" onClick={() => patch(r.key, { state: "waiting" })}>
                              <RotateCcw className="h-4 w-4" /> Try again
                            </Button>
                          )}
                        </div>
                        {r.state === "failed" && <p className="text-xs text-[hsl(0_72%_38%)] dark:text-destructive">This one didn&apos;t upload. {r.error}</p>}
                      </div>
                    </div>
                    {editing === r.key && r.at && (
                      <div className="mt-4 border-t border-border pt-4">
                        <DateTimePicker value={new Date(r.at)} tz={tz} peakHours={plan?.peakHours} onChange={(d) => patch(r.key, { at: d.toISOString(), pinned: true })} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>

            {/* R1601: the batch as cards to reorder or move before booking */}
            {rows.length > 1 && (
              <BatchBoard
                cards={rows.map((r, i): BoardCard => ({
                  id: itemId(i),
                  title: rowTitle(i),
                  thumb: r.preview ?? null,
                  places: platforms,
                  placesLabel: placesText,
                  at: r.at,
                  pinned: r.pinned,
                  caption: r.caption.trim() ? "ready" : "missing",
                  times: r.times,
                }))}
                tz={tz}
                noun={word.one}
                conflicts={cal.view?.conflicts.items ?? []}
                preview={(at) => cal.previewAsk({ policy: "custom", at })}
                onApply={(next) => setRows((rs) => next.order.map((id) => ({ ...rs[Number(id) - 1]!, at: next.at[id] ?? null, pinned: !!next.pinned[id] })))}
                timing={timing}
                onTiming={platforms.length > 1 ? setTiming : undefined}
                onPlaceTime={(id, p, iso) => setRows((rs) => rs.map((r, i) => (itemId(i) === id ? { ...r, times: { ...r.times, [p]: iso }, pinned: true } : r)))}
                peakHours={plan?.peakHours}
                disabled={busy}
              />
            )}

            {/* R1589: the batch on the calendar, before anything is booked */}
            {rows.length > 0 && (
              <BatchPreview
                className="mt-6"
                view={cal.view}
                loading={cal.checking}
                tz={tz}
                noun={word.one}
                freq={cal.freq}
                onFreq={cal.setFreq}
                time={cal.clock}
                onTime={cal.setClock}
                start={cal.start}
                onStart={cal.setStart}
                places={placesText}
                titleOf={(id) => rowTitle(Number(id) - 1)}
                atOf={(id) => rows[Number(id) - 1]?.at ?? null}
                pinned={cal.pinned}
                onRespace={respace}
                disabled={busy}
                availability={cal.availability}
                proposals={cal.proposals}
                onMove={(id, iso) => setRows((rs) => moveRowTo(rs, id, iso))}
                timing={platforms.length > 1 ? timing : undefined}
              />
            )}

            {kind === "photo" && rows.length > 0 && (
              <div className="mt-6">
                <Label htmlFor="bulk-tags">Hashtags for every photo</Label>
                <Input id="bulk-tags" className="mt-2" value={hashtags} maxLength={1000} onChange={(e) => setHashtags(e.target.value)} placeholder="#travel #weekend" />
              </div>
            )}
          </div>

          {bookError && (
            <p role="alert" className="mt-6 flex items-start gap-1.5 text-sm text-[hsl(0_72%_38%)] dark:text-destructive">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>Nothing was booked. {bookError}</span>
            </p>
          )}

          {rows.length > 0 && (
            <div className={cn("sticky bottom-[calc(var(--sa-b)+80px)] z-10 mt-8 lg:bottom-4 flex flex-wrap items-center justify-between gap-3 rounded-[24px] p-3 pl-5 glass hairline", DOCK_BAR_LIFT)}>
              <p id="bulk-status" tabIndex={-1} className="text-sm text-muted-foreground outline-none" aria-live="polite">
                {busy ? `Booking ${total} post${total === 1 ? "" : "s"}…` : why ?? `${total} post${total === 1 ? "" : "s"} to ${joinAnd(platforms.map((p) => PLATFORM_META[p].name))}.`}
              </p>
              <Button variant="lime" onClick={() => void book()} disabled={!canBook} aria-busy={busy || undefined}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CalendarCheck2 className="h-4 w-4" aria-hidden />}
                {busy ? "Booking…" : `Schedule all ${rows.length}`}
              </Button>
            </div>
          )}
          <ScheduleConflictDialog
            open={!!cal.clash}
            onClose={cal.closeClash}
            tz={tz}
            noun={word.one}
            items={cal.units.map((u) => ({ id: u.id, title: u.title }))}
            times={Object.fromEntries(cal.units.map((u) => [u.id, u.at ?? ""]))}
            current={cal.clash?.current ?? null}
            changed={cal.clash?.changed ?? null}
            preview={cal.previewAsk}
            busy={busy}
            onConfirm={(c: ConflictChoice) => {
              const back = unitTimes(cal.units, c.times, rows.length);
              setRows((rs) => rs.map((r, i) => (back[i]?.at ? { ...r, at: back[i]!.at!, times: back[i]!.parts ? Object.fromEntries(back[i]!.parts!.map((t) => [t.platform, t.at])) : r.times, pinned: c.policy !== "find" || r.pinned } : r)));
              cal.closeClash();
              void book({ policy: c.policy, confirmedDays: c.confirmedDays, holdId: c.holdId, times: c.times });
            }}
          />
        </>
      )}
    </div>
  );
}

function NotConfirmed({ unsure, when }: { unsure: Unsure; when: (iso: string) => string }) {
  return (
    <div className="page-frame max-w-2xl pb-20 pt-10 lg:pt-16">
      <p className="eyebrow mb-3">Booking not confirmed</p>
      <h1 className="display st-title">We couldn&apos;t confirm this batch.</h1>
      <p role="alert" className="mt-4 max-w-lg text-muted-foreground">
        {unsure.message} Some or all of these may already be booked. Check the Calendar before booking any of them again.
      </p>
      <ul className="mt-8 space-y-2" aria-label="What was sent">
        {unsure.sent.map((s, i) => (
          <li key={i} className="flex items-center gap-3 rounded-2xl p-3 hairline">
            <AlertTriangle className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{s.title}</p>
              <p className="text-xs text-muted-foreground">{when(s.at)}</p>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-8 flex flex-wrap gap-2">
        <Button asChild variant="lime">
          <Link href="/calendar">Check the Calendar</Link>
        </Button>
        <Button asChild variant="ghost">
          <Link href="/content">Open Content</Link>
        </Button>
      </div>
    </div>
  );
}

function Booked({ done, word, when }: { done: Done; word: { one: string; many: string }; when: (iso: string) => string }) {
  const ok = done.posts.filter((p) => p.status === "scheduled" && !done.failed.some((f) => f.postId === p.id));
  const notes = done.warnings ?? [];
  return (
    <div className="page-frame max-w-2xl pb-20 pt-10 lg:pt-16">
      <p className="eyebrow mb-3">Batch booked</p>
      <h1 className="display st-title">{ok.length === done.posts.length ? `All ${ok.length} are booked.` : `${ok.length} of ${done.posts.length} booked.`}</h1>
      <ul className="mt-8 space-y-2">
        {done.posts.map((p) => {
          const fail = done.failed.find((f) => f.postId === p.id);
          return (
            <li key={p.id} className="flex items-center gap-3 rounded-2xl p-3 hairline">
              <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-full", fail ? "bg-destructive/15" : "lime-bg")}>{fail ? <AlertTriangle className="h-4 w-4" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{p.title ?? "Untitled"}</p>
                <p className="text-xs text-muted-foreground">{fail ? `Saved as a draft. ${fail.message}` : p.scheduledAt ? when(p.scheduledAt) : ""}</p>
              </div>
              {fail && (
                <Link href={`/create?post=${p.id}`} className="min-h-[44px] content-center text-sm font-medium underline-offset-4 hover:underline">
                  Open
                </Link>
              )}
            </li>
          );
        })}
      </ul>
      {notes.length > 0 && (
        <ul className="mt-4 space-y-1 text-sm text-muted-foreground" aria-label="Worth a look">
          {notes.map((n) => (
            <li key={`${n.index}-${n.message}`}>
              {word.one[0].toUpperCase() + word.one.slice(1)} {n.index + 1}: {n.message}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-8 flex flex-wrap gap-2">
        <Button asChild variant="lime">
          <Link href="/calendar">See them on the Calendar</Link>
        </Button>
        <Button asChild variant="ghost">
          <a href={`/create/bulk?kind=${word.one === "photo" ? "photo" : "text"}`}>Plan another batch</a>
        </Button>
      </div>
    </div>
  );
}
