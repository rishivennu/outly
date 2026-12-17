"use client";
import { fmtHandle } from "@/lib/handle";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CalendarCheck2, CalendarClock, Check, ChevronLeft, Download, Film, FileSpreadsheet, Loader2, RotateCcw, UploadCloud, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/field";
import { DateTimePicker } from "@/components/shared/DateTimePicker";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { beginTurn } from "@/components/glass/turn";
import { fmt, tzShort } from "@/components/shell/UserContext";
import { api, ApiError } from "@/lib/client/api";
import { uploadVideo } from "@/lib/client/upload";
import { takeBatch, validateVideoFile } from "@/lib/client/handoff";
import { fileKey } from "./UploadCard";
import { BulkKindTabs } from "./BulkKindTabs";
import { PLATFORM_META, PLATFORMS, type Platform } from "@/lib/domain";
import { BULK_ACCOUNTS_MAX, BULK_MAX, accountRounds, titleFromFilename, tooLongFor } from "@/lib/posts/bulk";
import { CSV_MAX_BYTES, bookingGroups, bookingOutcome, bookingSummary, claimFiles, csvTemplate, decodeCsv, firstTooSoon, importCsv, joinAnd, matchRows, sameFile, splitMatches, type CsvMatch, type CsvRow, type GroupAnswer } from "@/lib/posts/csv";
import { MEDIA_Q_MAX, type LibraryFile, type LibraryView } from "@/lib/media/library-core";
import { cn } from "@/lib/utils";
import { DOCK_BAR_LIFT } from "@/lib/nav-config";
import { readVideo } from "./frame";
import type { AccountView, PostView } from "./types";

interface Row {
  key: string;
  /** null for a finished file from the media library (R1422): nothing to upload. */
  file: File | null;
  name: string;
  title: string;
  caption: string;
  state: "waiting" | "uploading" | "ready" | "failed";
  progress: number;
  error?: string;
  media?: { id: string };
  poster?: string;
  duration?: number;
  at: string | null;
  /** The creator picked this time themselves, so a new plan leaves it alone. */
  pinned: boolean;
  /** R1422: the CSV line this video came from; its own places and hashtags when the file gave them. */
  line?: number;
  platforms?: Platform[];
  hashtags?: string;
}
type LibraryPick = Pick<LibraryFile, "id" | "name" | "duration" | "thumbnailUrl">;
interface Sheet {
  name: string;
  text: string;
  library: LibraryPick[];
  looking: boolean;
  /** When "already passed" was judged; checked again on Add. */
  now: number;
}
interface Plan {
  slots: string[];
  peakHours: number[];
  source: "yours" | "none";
  reason: string;
  left: number | null;
  planName: string;
  period?: "week" | "month";
}
type Done = { posts: PostView[]; failed: { index: number; postId?: string; message: string }[]; skipped?: { title: string; message: string }[] };

const CONCURRENT = 2;
let seq = 0;

/** What a CSV row sets on a video. No time in the file leaves the video's suggested time alone. */
function fromCsv(r: CsvRow): Partial<Row> {
  return { title: r.title, caption: r.caption, line: r.line, platforms: r.platforms ?? undefined, hashtags: r.hashtags || undefined, ...(r.at ? { at: r.at, pinned: true } : {}) };
}

export function BulkPlanner({ accounts, tz, noX }: { accounts: AccountView[]; tz: string; noX: string | null }) {
  const toast = useToast();
  const connected = useMemo(() => PLATFORMS.filter((p) => accounts.some((a) => a.platform === p && a.status === "connected")), [accounts]);
  const [chosen, setPlatforms] = useState<Platform[]>(() => connected.filter((p) => p === "instagram" || p === "youtube").length ? connected.filter((p) => p === "instagram" || p === "youtube") : connected.slice(0, 1));
  // 1037: with more than one account on a platform the picker lists accounts, and each extra account on a
  // platform means one more post per video (a post goes to each platform once).
  const live = useMemo(() => accounts.filter((a) => a.status === "connected"), [accounts]);
  const multi = useMemo(() => connected.some((p) => live.filter((a) => a.platform === p).length > 1), [connected, live]);
  const [acctIds, setAcctIds] = useState<string[]>(() => chosen.map((p) => live.find((a) => a.platform === p)?.id).filter((x): x is string => !!x));
  const platforms = multi ? PLATFORMS.filter((p) => acctIds.some((id) => live.find((a) => a.id === id)?.platform === p)) : chosen;
  const acctsFor = (ps: readonly Platform[]) => acctIds.map((id) => live.find((a) => a.id === id)).filter((a): a is AccountView => !!a && ps.includes(a.platform));
  const destOf = (r: Row) => r.platforms ?? platforms;
  const roundsOf = (r: Row) => (multi ? accountRounds(acctsFor(destOf(r))).length : 1);
  const [rows, setRows] = useState<Row[]>([]);
  const [hashtags, setHashtags] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const aborts = useRef(new Map<string, AbortController>());
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [missing, setMissing] = useState<CsvRow[]>([]);
  const [tplHref, setTplHref] = useState<string>();

  const patch = useCallback((key: string, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r))), []);

  /* ---------- adding files ---------- */
  const add = useCallback(
    (files: FileList | File[]) => {
      // 1170: the same video twice (name, size, modified time) is added once, and never twice to one batch.
      const have = new Set(rows.flatMap((r) => (r.file ? [fileKey(r.file)] : [])));
      const all = Array.from(files);
      const list = all.filter((f) => {
        const k = fileKey(f);
        if (have.has(k)) return false;
        have.add(k);
        return true;
      });
      if (list.length < all.length) toast(all.length - list.length === 1 ? "That video is already in this batch, so it's in once." : `${all.length - list.length} videos were already in this batch, so each is in once.`, "info");
      if (!list.length) return;
      const room = BULK_MAX - rows.length;
      if (room <= 0) return toast(`That's ${BULK_MAX} already. Book these first, then start another batch.`, "info");
      const bad = list.map((f) => validateVideoFile(f)).find(Boolean);
      // R1422: files a CSV row is waiting for go first, so they get a place in a nearly full batch.
      const wanted = (f: File) => missing.some((m) => sameFile(m.file, f.name));
      const good = list.filter((f) => !validateVideoFile(f)).sort((a, b) => Number(wanted(b)) - Number(wanted(a)));
      if (bad) toast(good.length ? `Skipped one or more files. ${bad}` : bad, "error");
      if (good.length > room) toast(`Added the first ${room}. A batch holds up to ${BULK_MAX} videos.`, "info");
      const taking = good.slice(0, room);
      const claims = claimFiles(missing, taking.map((f) => f.name));
      const fresh: Row[] = taking.map((file, i) => {
        const want = claims[i];
        return { key: `r${++seq}`, file, name: file.name, title: titleFromFilename(file.name), caption: "", state: "waiting", progress: 0, at: null, pinned: false, ...(want ? fromCsv(want) : {}) };
      });
      setRows((rs) => [...rs, ...fresh]);
      if (claims.some(Boolean)) setMissing((ms) => ms.filter((m) => !claims.includes(m)));
      for (const r of fresh) {
        const url = URL.createObjectURL(r.file!);
        readVideo(url)
          .then((m) => patch(r.key, { duration: m.duration || undefined, poster: m.poster ? URL.createObjectURL(m.poster) : undefined }))
          .catch(() => {})
          .finally(() => URL.revokeObjectURL(url));
      }
    },
    [rows, toast, patch, missing],
  );

  // 1170: videos dropped together on Create's first step arrive here, once.
  useEffect(() => {
    const b = takeBatch();
    if (b.length) add(b);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- uploads, two at a time ---------- */
  useEffect(() => {
    const running = rows.filter((r) => r.state === "uploading").length;
    const next = rows.filter((r) => r.state === "waiting").slice(0, Math.max(0, CONCURRENT - running));
    for (const r of next) {
      const file = r.file;
      if (!file) continue;
      patch(r.key, { state: "uploading", progress: 0, error: undefined });
      const ctrl = new AbortController();
      aborts.current.set(r.key, ctrl);
      uploadVideo<{ id: string }>(file, (p) => patch(r.key, { progress: p }), ctrl.signal)
        .then(({ media }) => {
          if (ctrl.signal.aborted) return;
          patch(r.key, { state: "ready", progress: 1, media });
        })
        .catch((e) => {
          if (ctrl.signal.aborted) return;
          patch(r.key, { state: "failed", error: e instanceof ApiError ? e.message : "Something got in the way." });
        })
        .finally(() => aborts.current.delete(r.key));
    }
  }, [rows, patch]);

  // Duration and poster go up once both the upload and the read have finished (same as single Create).
  const synced = useRef(new Set<string>());
  useEffect(() => {
    for (const r of rows) {
      if (!r.media || !r.duration || synced.current.has(r.media.id)) continue;
      synced.current.add(r.media.id);
      const id = r.media.id;
      (async () => {
        try {
          await api(`/api/media/${id}`, { method: "PATCH", json: { duration: r.duration } });
          if (r.poster) {
            const blob = await fetch(r.poster).then((x) => x.blob());
            await api(`/api/media/${id}/thumbnail`, { method: "PUT", body: blob, headers: { "content-type": "image/jpeg" } });
          }
        } catch {
          /* a nicety: the calendar falls back to a plain tile */
        }
      })();
    }
  }, [rows]);

  useEffect(() => () => aborts.current.forEach((c) => c.abort()), []);

  /* ---------- R1422: CSV import ---------- */
  const destKey = platforms.join(",");
  const csvCtx = useCallback((now: number) => ({ tz, now, connected, defaults: destKey ? (destKey.split(",") as Platform[]) : [], noX }), [tz, connected, noX, destKey]);
  const inBatch = useMemo(() => rows.map((r) => ({ key: r.key, name: r.name, mediaId: r.media?.id ?? null })), [rows]);
  const parsed = useMemo(() => (sheet ? importCsv(sheet.text, csvCtx(sheet.now)) : null), [sheet, csvCtx]);
  const matches = useMemo(() => (parsed && sheet ? matchRows(parsed.rows, inBatch, sheet.library) : null), [parsed, sheet, inBatch]);
  const templateHref = useCallback(() => `data:text/csv;charset=utf-8,${encodeURIComponent(csvTemplate(tz))}`, [tz]);
  useEffect(() => setTplHref(templateHref()), [templateHref]);

  const readSheet = async (f: File) => {
    setSheetError(null);
    if (f.size > CSV_MAX_BYTES) return setSheetError(`That file is over ${CSV_MAX_BYTES / 1024} KB. A batch is up to ${BULK_MAX} rows, so check it's the right file.`);
    let text: string;
    try {
      text = decodeCsv(new Uint8Array(await f.arrayBuffer()));
    } catch {
      return setSheetError("We couldn't read that file. Save it as CSV UTF-8 and try again.");
    }
    const now = Date.now();
    const first = importCsv(text, csvCtx(now));
    if (first.error) {
      setSheet(null);
      return setSheetError(first.error);
    }
    setSheet({ name: f.name, text, library: [], looking: true, now });
    // A finished file already in the library counts too. The library lists only what this person may reach,
    // and booking checks every file again on the server.
    const names = [...new Set(first.rows.filter((r) => !r.errors.length && !rows.some((x) => sameFile(r.file, x.name))).map((r) => r.file))];
    // A library file already in the batch is never offered again; matchRows then tells that row so.
    const have = new Set(rows.map((r) => r.media?.id).filter(Boolean));
    const found: LibraryPick[] = [];
    for (const name of names) {
      try {
        const v = await api<LibraryView>(`/api/library?kind=video&q=${encodeURIComponent(name.slice(0, MEDIA_Q_MAX))}`);
        for (const hit of v.files)
          if (hit.kind === "video" && sameFile(name, hit.name) && !have.has(hit.id) && !found.some((x) => x.id === hit.id))
            found.push({ id: hit.id, name: hit.name, duration: hit.duration, thumbnailUrl: hit.thumbnailUrl });
      } catch {
        break; // no library on this plan for a team member, or offline: those rows ask for the file instead
      }
    }
    setSheet((s) => (s && s.text === text ? { ...s, library: found, looking: false } : s));
  };

  // R1422: the preview goes away when it is added or cancelled, so focus goes back to Import CSV (its label shows
  // the ring) instead of falling to the page body, where a keyboard would start again from the top.
  const backToImport = () => requestAnimationFrame(() => document.getElementById("bulk-csv")?.focus());

  const applySheet = () => {
    if (!sheet || !matches) return;
    const now = Date.now();
    const fresh = matchRows(importCsv(sheet.text, csvCtx(now)).rows, inBatch, sheet.library);
    const ready = (ms: CsvMatch<LibraryPick>[]) => ms.filter((m) => !m.row.errors.length).length;
    if (ready(fresh) < ready(matches)) {
      // A time passed while the preview was open: show which rows now need fixing instead of adding fewer quietly.
      setSheet({ ...sheet, now });
      return toast("A time in your file has passed since you opened it. Check the rows marked below.", "error");
    }
    const split = splitMatches(fresh);
    const byKey = split.planner;
    const want = split.missing;
    const fromLibrary: Row[] = split.library.map(({ row, file }) => {
      synced.current.add(file.id);
      return { key: `r${++seq}`, file: null, name: file.name, title: row.title, caption: "", state: "ready", progress: 1, media: { id: file.id }, poster: file.thumbnailUrl ?? undefined, duration: file.duration ?? undefined, at: null, pinned: false, ...fromCsv(row) };
    });
    setRows((rs) => [...rs.map((r) => (byKey.has(r.key) ? { ...r, ...fromCsv(byKey.get(r.key)!) } : r)), ...fromLibrary]);
    setMissing(want);
    setSheet(null);
    backToImport();
    const n = byKey.size + fromLibrary.length;
    toast(want.length ? `${n} in the batch. Add the ${want.length === 1 ? "video" : `${want.length} videos`} still listed to finish.` : `${n} row${n === 1 ? "" : "s"} imported.`, "info");
  };

  /* ---------- suggested times ---------- */
  const count = rows.length;
  const platformKey = platforms.join(",");
  useEffect(() => {
    if (!count) return setPlan(null);
    let alive = true;
    const t = setTimeout(() => {
      api<Plan>(`/api/posts/bulk?platforms=${platformKey}&count=${count}`)
        .then((p) => alive && setPlan(p))
        .catch(() => alive && setPlan(null));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [count, platformKey]);

  // Unpinned rows take the suggested slots in order; pinned ones keep the creator's pick.
  useEffect(() => {
    if (!plan) return;
    setRows((rs) => {
      const pinned = new Set(rs.filter((r) => r.pinned && r.at).map((r) => r.at));
      const free = plan.slots.filter((s) => !pinned.has(s));
      let i = 0;
      return rs.map((r) => (r.pinned ? r : { ...r, at: free[i++] ?? r.at }));
    });
  }, [plan]);

  /* ---------- booking ---------- */
  const uploading = rows.some((r) => r.state === "uploading" || r.state === "waiting");
  const failedUploads = rows.filter((r) => r.state === "failed").length;
  const missingTime = rows.some((r) => !r.at);
  const total = rows.reduce((n, r) => n + Math.max(1, roundsOf(r)), 0);
  const nowhere = rows.some((r) => !destOf(r).length);
  // A row that names its own places needs an account picked on each of them.
  const gap = multi ? rows.map((r) => ({ r, off: (r.platforms ?? []).filter((p) => !acctsFor([p]).length) })).find((x) => x.off.length) : undefined;
  const overPlan = plan?.left != null && total > plan.left;
  const canBook = rows.length > 0 && !nowhere && !gap && !sheet && !missing.length && !uploading && !failedUploads && !missingTime && !overPlan && !busy;
  const why = !rows.length
    ? "Add some videos first."
    : sheet
      ? "Finish the import first: add the rows or cancel."
    : missing.length
      ? `Add ${missing[0]!.file}${missing.length > 1 ? ` and ${missing.length - 1} more` : ""} from your file, or take ${missing.length > 1 ? "them" : "it"} off the list.`
    : nowhere
      ? "Pick at least one place to send them."
    : gap
      ? `The video from line ${gap.r.line} goes to ${joinAnd(gap.off.map((p) => PLATFORM_META[p].name))}. Pick an account there.`
      : uploading
        ? "Waiting for uploads to finish."
        : failedUploads
          ? "Retry or remove the videos that didn't upload."
          : overPlan
            ? `${plan!.planName} has ${plan!.left} post${plan!.left === 1 ? "" : "s"} left ${plan!.period === "week" ? "this week" : "this month"} and this batch is ${total}. Remove some or upgrade in Billing.`
            : missingTime
              ? "Finding times…"
              : null;

  const book = async () => {
    const late = firstTooSoon(rows.map((r) => r.at), Date.now());
    if (late >= 0) return toast(`The time for video ${late + 1} has passed or is under a minute away. Pick a new time for it, then book.`, "error");
    // R1503: a batch booked in full turns to its summary behind the Sweep (Liquid Glass only).
    const turn = beginTurn();
    setBusy(true);
    // R1422: rows from a CSV may each name their own places. Each set of places is one ordinary bulk booking,
    // so every server check applies; a batch without CSV places is one booking, as before.
    const groups = bookingGroups(rows, destOf);
    const answers: GroupAnswer<PostView>[] = [];
    try {
      for (const g of groups) {
        const list = g.indexes.map((i) => rows[i]!);
        try {
          answers.push(
            await api<Done>("/api/posts/bulk", {
              method: "POST",
              json: { platforms: g.platforms, ...(multi ? { accountIds: acctsFor(g.platforms).map((a) => a.id) } : {}), items: list.map((x) => ({ mediaId: x.media!.id, title: x.title, caption: x.caption, hashtags: x.hashtags || hashtags, scheduledAt: x.at })) },
            }),
          );
        } catch (e) {
          answers.push({ error: e instanceof ApiError ? e.message : "Couldn't book the batch. Check your connection and try again." });
        }
      }
      const out = bookingOutcome(groups, answers, (i) => rows[i]!.title || rows[i]!.name);
      if (out.error) return toast(out.error, "error");
      const all = !out.failed.length && !out.skipped.length;
      if (all) await turn(() => setDone(out));
      else setDone(out);
      if (all) toast(`${out.posts.length} post${out.posts.length === 1 ? "" : "s"} booked.`);
    } finally {
      setBusy(false);
    }
  };

  const remove = (key: string) => {
    aborts.current.get(key)?.abort();
    setRows((rs) => rs.filter((r) => r.key !== key));
    if (editing === key) setEditing(null);
  };
  const toggleAcct = (id: string) => setAcctIds((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : xs.length >= BULK_ACCOUNTS_MAX ? xs : live.filter((a) => a.id === id || xs.includes(a.id)).map((a) => a.id)));
  const toggle = (p: Platform) => setPlatforms((ps) => (ps.includes(p) ? ps.filter((x) => x !== p) : PLATFORMS.filter((x) => x === p || ps.includes(x))));
  const when = (iso: string) => fmt(iso, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  if (done) return <Booked done={done} rows={rows} when={when} />;

  return (
    <div className="page-frame max-w-4xl pb-28 pt-8 lg:pt-14">
      <Link href="/create" className="inline-flex min-h-[44px] items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft className="h-4 w-4" /> One video instead
      </Link>
      <BulkKindTabs current="video" count={rows.length + missing.length} locked={busy} />
      <p className="eyebrow mb-3 mt-4">Plan a batch · {tzShort(tz)}</p>
      <h1 className="display st-title">{rows.length ? `${rows.length} video${rows.length === 1 ? "" : "s"}, one go.` : "A week of posts, one go."}</h1>
      <p className="mt-4 max-w-lg text-muted-foreground">Drop up to {BULK_MAX} videos. We space them over the days ahead at your best times, and you can change any time before booking, or drag them on the Calendar later.</p>

      {connected.length === 0 ? (
        <div className="mt-10 rounded-[24px] p-6 hairline">
          <p className="font-semibold">Connect an account first.</p>
          <p className="mt-1 text-sm text-muted-foreground">A batch goes to the places you have connected.</p>
          <Button asChild variant="lime" className="mt-4">
            <Link href="/accounts">Connect an account</Link>
          </Button>
        </div>
      ) : (
        <>
          {/* Where */}
          <section aria-labelledby="bulk-where" className="mt-10">
            <h2 id="bulk-where" className="text-sm font-semibold">Send them to</h2>
            {multi && (
              <p className="mt-1 text-sm text-muted-foreground">Pick accounts. Each video becomes one post per account, all at the same time.</p>
            )}
            {multi ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {live.map((a) => {
                  const on = acctIds.includes(a.id);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleAcct(a.id)}
                      title={fmtHandle(a.username)}
                      className={cn("inline-flex min-h-[44px] min-w-0 max-w-full items-center gap-2 rounded-full py-1.5 pl-1.5 pr-4 text-sm font-medium transition hairline", on ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
                    >
                      <PlatformOrb platform={a.platform} size={30} surface={on ? "inverse" : undefined} />
                      <span className="min-w-0 truncate">{fmtHandle(a.username)}</span>
                      <span className="sr-only"> on {PLATFORM_META[a.platform].name}</span>
                      {on && <Check className="h-4 w-4 shrink-0" aria-hidden />}
                    </button>
                  );
                })}
              </div>
            ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              {connected.map((p) => {
                const on = platforms.includes(p);
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(p)}
                    className={cn("inline-flex min-h-[44px] items-center gap-2 rounded-full py-1.5 pl-1.5 pr-4 text-sm font-medium transition hairline", on ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
                  >
                    <PlatformOrb platform={p} size={30} surface={on ? "inverse" : undefined} />
                    {PLATFORM_META[p].name}
                    {on && <Check className="h-4 w-4" aria-hidden />}
                  </button>
                );
              })}
            </div>
            )}
          </section>

          {/* Drop */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              if (e.dataTransfer.files.length) add(e.dataTransfer.files);
            }}
            className={cn("mt-8 flex flex-col items-center justify-center gap-3 rounded-[28px] border-2 border-dashed p-8 text-center transition", over ? "border-[hsl(var(--lime))] bg-[hsl(var(--lime)/0.08)]" : "border-border")}
          >
            <UploadCloud className="h-8 w-8 text-muted-foreground" aria-hidden />
            <p className="text-sm text-muted-foreground">{rows.length >= BULK_MAX ? `That's the ${BULK_MAX}-video limit for one batch.` : "Drag videos here, or"}</p>
            <Button variant="subtle" onClick={() => picker.current?.click()} disabled={rows.length >= BULK_MAX}>
              <Film className="h-4 w-4" /> Choose videos
            </Button>
            <p className="text-xs text-muted-foreground">MP4 or MOV · {BULK_MAX - rows.length} more fit in this batch</p>
            <input
              ref={picker}
              type="file"
              multiple
              accept="video/mp4,video/quicktime,.mp4,.mov"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                if (e.target.files?.length) add(e.target.files);
                e.target.value = "";
              }}
            />
          </div>

          {/* R1422: CSV import */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <input
              id="bulk-csv"
              type="file"
              accept=".csv,text/csv"
              className="peer sr-only"
              aria-describedby={sheetError ? "bulk-csv-error" : undefined}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void readSheet(f);
              }}
            />
            <Button asChild variant="outline" className="cursor-pointer peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[hsl(var(--ring))]">
              <label htmlFor="bulk-csv">
                <FileSpreadsheet className="h-4 w-4" aria-hidden /> Import CSV
              </label>
            </Button>
            <a
              href={tplHref}
              download="outlly-batch.csv"
              onClick={(e) => {
                e.currentTarget.href = templateHref();
              }}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3 text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              <Download className="h-4 w-4" aria-hidden /> Download template
            </a>
          </div>
          {sheetError && (
            <p id="bulk-csv-error" role="alert" className="mt-2 flex items-start gap-1.5 text-sm text-[hsl(0_72%_38%)] dark:text-destructive">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              {sheetError}
            </p>
          )}
          {sheet && parsed && matches && <ImportPreview sheet={sheet} notes={parsed.notes} matches={matches} defaults={platforms} when={when} onApply={applySheet} onCancel={() => (setSheet(null), backToImport())} />}
          {missing.length > 0 && (
            <section aria-labelledby="bulk-missing" className="mt-6">
              <h2 id="bulk-missing" className="text-sm font-semibold">Still to add from your file</h2>
              <ul className="mt-2 space-y-2">
                {missing.map((m) => (
                  <li key={m.line} className="flex flex-wrap items-center gap-2 rounded-2xl p-2 pl-4 hairline">
                    <span className="text-xs tabular-nums text-muted-foreground">Line {m.line}</span>
                    <span className="min-w-0 flex-1 text-sm text-muted-foreground">{m.at ? when(m.at) : "Suggested time"}</span>
                    <Button variant="subtle" size="sm" className="min-h-11 max-w-full" onClick={() => picker.current?.click()} disabled={rows.length >= BULK_MAX}>
                      <Film className="h-4 w-4" aria-hidden /> <span className="min-w-0 truncate">Add {m.file}</span>
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => setMissing((ms) => ms.filter((x) => x !== m))} aria-label={`Take line ${m.line} off the list`}>
                      <X className="h-4 w-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Plan */}
          {plan && rows.length > 0 && (
            <p className="mt-6 flex items-start gap-2 text-sm text-muted-foreground" aria-live="polite">
              <CalendarClock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>
Spaced over the days ahead, one a day where they fit. {plan.reason}
              </span>
            </p>
          )}

          {rows.length > 1 && <BatchProgress rows={rows} />}

          <ol className="mt-6 space-y-3" aria-label="Videos in this batch">
            <AnimatePresence initial={false}>
              {rows.map((r, i) => {
                const long = tooLongFor(r.duration, destOf(r));
                return (
                  <motion.li key={r.key} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }} className="rounded-[24px] p-3 hairline sm:p-4">
                    <div className="flex gap-3 sm:gap-4">
                      <div className="relative h-28 w-20 shrink-0 overflow-hidden rounded-2xl bg-secondary hairline">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {r.poster && <img src={r.poster} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />}
                        <span className="tabular absolute left-1.5 top-1.5 rounded-full bg-black/60 px-1.5 text-xs font-semibold text-white">{i + 1}</span>
                        {r.state !== "ready" && (
                          <div className="absolute inset-0 grid place-items-center bg-black/45 text-white">
                            {r.state === "failed" ? <AlertTriangle className="h-5 w-5" aria-hidden /> : <span className="tabular text-xs font-semibold">{r.state === "waiting" ? "Queued" : `${Math.round(r.progress * 100)}%`}</span>}
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <Label htmlFor={`t-${r.key}`} className="sr-only">Title for video {i + 1}</Label>
                            <Input id={`t-${r.key}`} value={r.title} maxLength={200} onChange={(e) => patch(r.key, { title: e.target.value })} placeholder="Title" />
                          </div>
                          <Button variant="ghost" size="icon" onClick={() => remove(r.key)} aria-label={`Remove video ${i + 1}`}>
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                        <Label htmlFor={`c-${r.key}`} className="sr-only">Caption for video {i + 1}</Label>
                        <Textarea id={`c-${r.key}`} rows={2} value={r.caption} maxLength={5000} onChange={(e) => patch(r.key, { caption: e.target.value })} placeholder="Caption (optional)" />
                        {r.line !== undefined && (
                          <p className="text-xs text-muted-foreground">
                            Line {r.line} of your file{r.platforms ? ` · To ${r.platforms.map((p) => PLATFORM_META[p].name).join(", ")}` : ""}
                            {r.hashtags ? ` · ${r.hashtags}` : ""}
                          </p>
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
                          {r.state === "uploading" && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Uploading" />}
                          {r.state === "failed" && (
                            <Button variant="danger" size="sm" className="min-h-11" onClick={() => patch(r.key, { state: "waiting" })}>
                              <RotateCcw className="h-4 w-4" /> Try again
                            </Button>
                          )}
                        </div>
                        {r.state === "failed" && <p className="text-xs text-[hsl(0_72%_38%)] dark:text-destructive">This one didn&apos;t upload. {r.error}</p>}
                        {long.length > 0 && (
                          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                            Longer than {long.map((p) => `${PLATFORM_META[p].name} allows (${PLATFORM_META[p].maxDurationSec} s)`).join(" and ")}. It may be turned down there.
                          </p>
                        )}
                      </div>
                    </div>
                    {editing === r.key && r.at && (
                      <div className="mt-4 border-t border-border pt-4">
                        <DateTimePicker value={new Date(r.at)} tz={tz} peakHours={plan?.peakHours} onChange={(d) => patch(r.key, { at: d.toISOString(), pinned: true })} />
                      </div>
                    )}
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ol>

          {rows.length > 0 && (
            <div className="mt-6">
              <Label htmlFor="bulk-tags">Hashtags for every video</Label>
              <p id="bulk-tags-hint" className="mt-1 text-xs text-muted-foreground">Optional. Left off X when they don&apos;t fit in 280 characters.</p>
              <Input id="bulk-tags" aria-describedby="bulk-tags-hint" className="mt-2" value={hashtags} maxLength={1000} onChange={(e) => setHashtags(e.target.value)} placeholder="#travel #weekend" />
            </div>
          )}

          {/* Book */}
          {rows.length > 0 && (
            <div className={cn("sticky bottom-[calc(var(--sa-b)+80px)] z-10 mt-8 lg:bottom-4 flex flex-wrap items-center justify-between gap-3 rounded-[24px] p-3 pl-5 glass hairline", DOCK_BAR_LIFT)}>
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {why ?? (multi ? `${total} post${total === 1 ? "" : "s"} across ${acctIds.length} account${acctIds.length === 1 ? "" : "s"}.` : bookingSummary(bookingGroups(rows, destOf), (p) => PLATFORM_META[p].name))}
              </p>
              <Button variant="lime" onClick={book} disabled={!canBook}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CalendarCheck2 className="h-4 w-4" aria-hidden />}
                {busy ? "Booking…" : `Schedule all ${rows.length}`}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Booked({ done, rows, when }: { done: Done; rows: Row[]; when: (iso: string) => string }) {
  const ok = done.posts.filter((p) => p.status === "scheduled");
  const skipped = done.skipped ?? [];
  const all = done.posts.length + skipped.length;
  return (
    <div className="page-frame max-w-2xl pb-20 pt-10 lg:pt-16">
      <p className="eyebrow mb-3">Batch booked</p>
      <h1 className="display st-title">{ok.length === all ? `All ${ok.length} are booked.` : `${ok.length} of ${all} booked.`}</h1>
      <ul className="mt-8 space-y-2">
        {done.posts.map((p, i) => {
          const fail = done.failed.find((f) => (f.postId ? f.postId === p.id : f.index === i));
          return (
            <li key={p.id} className="flex items-center gap-3 rounded-2xl p-3 hairline">
              <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-full", fail ? "bg-destructive/15" : "lime-bg")}>{fail ? <AlertTriangle className="h-4 w-4" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{p.title ?? rows[i]?.title ?? "Untitled"}</p>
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
        {skipped.map((s, i) => (
          <li key={`s${i}`} className="flex items-center gap-3 rounded-2xl p-3 hairline">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-destructive/15">
              <AlertTriangle className="h-4 w-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{s.title}</p>
              <p className="text-xs text-muted-foreground">Not booked. {s.message}</p>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-8 flex flex-wrap gap-2">
        <Button asChild variant="lime">
          <Link href="/calendar">See them on the Calendar</Link>
        </Button>
        <Button asChild variant="ghost">
          <a href="/create/bulk">Plan another batch</a>
        </Button>
      </div>
    </div>
  );
}

function ImportPreview({ sheet, notes, matches, defaults, when, onApply, onCancel }: { sheet: Sheet; notes: string[]; matches: CsvMatch<LibraryPick>[]; defaults: Platform[]; when: (iso: string) => string; onApply: () => void; onCancel: () => void }) {
  const good = matches.filter((m) => !m.row.errors.length).length;
  const bad = matches.filter((m) => m.row.errors.length).map((m) => m.row.line);
  const summary = sheet.looking
    ? "Looking for these files in your library…"
    : `${good} of ${matches.length} row${matches.length === 1 ? " is" : "s are"} ready.${bad.length ? ` ${bad.length === 1 ? `Line ${bad[0]} needs` : `Lines ${joinAnd(bad)} need`} fixing in the file and ${bad.length === 1 ? "is" : "are"} left out.` : ""}`;
  return (
    <section aria-labelledby="bulk-import" className="mt-6 rounded-[24px] p-4 hairline sm:p-5">
      <h2 id="bulk-import" className="truncate text-sm font-semibold">From {sheet.name}</h2>
      <p role="status" aria-live="polite" className="mt-1 text-sm text-muted-foreground">{summary}</p>
      {notes.map((n) => (
        <p key={n} className="mt-1 text-xs text-muted-foreground">{n}</p>
      ))}
      <ol className="mt-4 space-y-2" aria-label={`Rows in ${sheet.name}`}>
        {matches.map(({ row, to }) => (
          <li key={row.line} className="rounded-2xl p-3 hairline">
            <p className="flex min-w-0 items-baseline gap-2">
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">Line {row.line}</span>
              <span className="min-w-0 truncate text-sm font-semibold">{row.file || "No file name"}</span>
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {row.at ? when(row.at) : "Suggested time"} · {(row.platforms ?? defaults).map((p) => PLATFORM_META[p].name).join(", ") || "No places picked yet"}
            </p>
            {row.errors.length ? (
              <ul className="mt-2 space-y-1 text-xs text-[hsl(0_72%_38%)] dark:text-destructive" aria-label={`Problems on line ${row.line}`}>
                {row.errors.map((e) => (
                  <li key={e} className="flex items-start gap-1.5">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                    {e}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 flex items-start gap-1.5 text-xs">
                {to.kind === "missing" ? <Film className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> : <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />}
                {to.kind === "planner" ? "Matches a video in this batch." : to.kind === "library" ? "Found in your library." : sheet.looking ? "Looking…" : `Add ${row.file} next.`}
              </p>
            )}
          </li>
        ))}
      </ol>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="lime" onClick={onApply} disabled={sheet.looking || !good}>
          {sheet.looking ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
          {good ? `Add ${good} row${good === 1 ? "" : "s"}` : "Nothing to add"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

/** 1170: the whole batch at a glance: how many are in, and the share of all the bytes sent so far. */
export function batchProgress(rows: Pick<Row, "state" | "progress" | "file">[]) {
  const total = rows.reduce((n, r) => n + (r.file?.size || 1), 0) || 1;
  const sent = rows.reduce((n, r) => n + (r.file?.size || 1) * (r.state === "ready" ? 1 : r.state === "uploading" ? Math.max(0, Math.min(1, r.progress)) : 0), 0);
  return { ready: rows.filter((r) => r.state === "ready").length, failed: rows.filter((r) => r.state === "failed").length, total: rows.length, pct: Math.round((sent / total) * 100) };
}

function BatchProgress({ rows }: { rows: Row[] }) {
  const b = batchProgress(rows);
  const all = b.ready === b.total;
  return (
    <div className="mt-6" data-testid="batch-progress">
      <div className="flex items-center justify-between gap-3 text-sm">
        <p className="font-medium tabular-nums" aria-live="polite">
          {all ? `All ${b.total} videos are in` : `${b.ready} of ${b.total} uploaded`}
          {b.failed > 0 && <span className="text-muted-foreground">, {b.failed} need{b.failed === 1 ? "s" : ""} another try</span>}
        </p>
        <span className="text-xs tabular-nums text-muted-foreground">{b.pct}%</span>
      </div>
      <span className="mt-2 block h-1.5 w-full overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label="Batch upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={b.pct}>
        <span className="block h-full rounded-full bg-lime transition-[width] duration-300 ease-out motion-reduce:transition-none" style={{ width: `${Math.max(b.pct, 2)}%` }} />
      </span>
    </div>
  );
}
