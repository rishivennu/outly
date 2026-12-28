"use client";
import { fmtHandle } from "@/lib/handle";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CalendarCheck2, CalendarClock, Check, ChevronLeft, Download, Film, FileSpreadsheet, Loader2, RotateCcw, Sparkles, UploadCloud, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/field";
import { DateTimePicker } from "@/components/shared/DateTimePicker";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { beginTurn } from "@/components/glass/turn";
import { fmt, tzShort } from "@/components/shell/UserContext";
import { api, ApiError, offerUpgrade } from "@/lib/client/api";
import { uploads } from "@/lib/client/upload-manager";
import { takeBatch, validateVideoFile } from "@/lib/client/handoff";
import { fileKey } from "./UploadCard";
import { BulkKindTabs } from "./BulkKindTabs";
import { PLATFORM_META, PLATFORMS, platformLength, type Platform } from "@/lib/domain";
import { BULK_ACCOUNTS_MAX, BULK_MAX, accountRounds, newBatchId, titleFromFilename, titleFromText, tooLongFor } from "@/lib/posts/bulk";
import { GEN_CONCURRENT, captionProgress, copyPayload, genErrorText, hasWords, missingCopy, stopsTheBatch, titleFromCopy, writeVideoCopy, type CopyMap, type EditCopy, type GenAsk, type GenDeps, type GenState } from "@/lib/client/bulk-captions";
import { batchStoryMeta, heardLanguage } from "@/lib/client/batch-language";
import { DEFAULT_PLAN, type CaptionPlan, type MultiMeta } from "@/lib/captions/multilingual-core";
import { isLongForm } from "@/lib/ai/adapt-core";
import { CSV_MAX_BYTES, bookingGroups, bookingOutcome, bookingSummary, claimFiles, csvTemplate, decodeCsv, firstTooSoon, importCsv, joinAnd, matchRows, sameFile, splitMatches, type CsvMatch, type CsvRow, type GroupAnswer } from "@/lib/posts/csv";
import { MEDIA_Q_MAX, type LibraryFile, type LibraryView } from "@/lib/media/library-core";
import { cn } from "@/lib/utils";
import { DOCK_BAR_LIFT } from "@/lib/nav-config";
import { readFrames, readVideo } from "./frame";
import { createLimiter, withBackoff } from "@/lib/media/thumb-retry";
import type { AccountView, PostView } from "./types";
import { SmartActionButton } from "@/components/shared/validation/SmartActionButton";
import { BatchErrorResolver, type BatchAction } from "@/components/shared/validation/BatchErrorResolver";
import { InlineScheduleEditor } from "@/components/shared/validation/InlineScheduleEditor";
import { barView, type Issue, type IssueGroup } from "@/lib/client/validation-core";
import { BatchPreview } from "@/components/schedule/BatchPreview";
import { AccountSchedule } from "@/components/schedule/AccountSchedule";
import { moveRowTo } from "@/lib/schedule/availability-core";
import { ScheduleConflictDialog, type ConflictChoice } from "@/components/schedule/ScheduleConflictDialog";
import { itemId, suggestedTimes, useBatchCalendar, type BulkPlan, type Placement } from "@/components/schedule/useBatchCalendar";
import { BatchBoard, type BoardCard, type Timing } from "@/components/schedule/BatchBoard";
import { rhythmLabel, unitTimes, type PlaceTime } from "@/lib/schedule/preview-core";
import { keyForPayload, newIdempotencyKey } from "@/lib/posts/bulk-submit";
import { bulkChecking, bulkIssues, type BulkRowView } from "./bulk-validation";
// R1607 (L3): the row's spoken language, with a per-row override.
import { RowLanguage } from "./captions/RowLanguage";

/** R1558: videos read in the browser (length, size, poster) three at a time. Thirty dropped together used to start
 * thirty decoders at once, and the browser gave up on some, leaving those rows without a poster. */
const readOne = createLimiter(3);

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
  /** R1601: with "Own time per place", a place's own time (a place not listed goes at `at`). */
  times?: Partial<Record<Platform, string>>;
  /** R1422: the CSV line this video came from; its own places and hashtags when the file gave them. */
  line?: number;
  platforms?: Platform[];
  hashtags?: string;
  /** R1557: this video's captions, written by the assistant the moment it is added (never its file name). */
  gen: GenState;
  /** What the next run does (see GenAsk). */
  genAsk?: GenAsk;
  /** The next run writes from the creator's own caption instead of watching the video. */
  genWords?: boolean;
  genError?: string;
  /** The words for each place, as written and then reviewed. */
  copy?: CopyMap;
  /** What the assistant understood the video to be about, and where that came from. */
  story?: string;
  seen?: string;
  storyFrom?: "video" | "words";
  /** The creator typed this title (or the CSV named one), so written captions leave it alone. */
  titleOwn?: boolean;
  width?: number;
  height?: number;
  /** The place whose words are open in the editor. */
  open?: Platform;
  /** R1602: the caption in this video's languages (its own detection, the creator's plan, each place's choice), saved with the post. */
  ml?: MultiMeta;
  /** R1602: the creator changed these words by hand, so the post is booked as their own ("Write my own"): a later caption run keeps them unless asked to replace. */
  handEdited?: boolean;
}
const NO_COPY: EditCopy = { title: "", caption: "", hashtags: "" };
type LibraryPick = Pick<LibraryFile, "id" | "name" | "duration" | "thumbnailUrl">;
interface Sheet {
  name: string;
  text: string;
  library: LibraryPick[];
  looking: boolean;
  /** When "already passed" was judged; checked again on Add. */
  now: number;
}
type Plan = BulkPlan;
type Done = { posts: PostView[]; failed: { index: number; postId?: string; message: string }[]; skipped?: { title: string; message: string }[] };

const CONCURRENT = 2;
let seq = 0;

/**
 * What a CSV row sets on a video. No time in the file leaves the video's suggested time alone. R1557: a title the
 * file only made from the file name is not kept (the written captions bring one), and a caption in the file is the
 * creator's own words, so nothing is written over it.
 */
function fromCsv(r: CsvRow): Partial<Row> {
  const named = !!r.title.trim() && r.title !== titleFromFilename(r.file) && !sameFile(r.title, r.file);
  return { title: named ? r.title : "", titleOwn: named, caption: r.caption, line: r.line, platforms: r.platforms ?? undefined, hashtags: r.hashtags || undefined, ...(r.at ? { at: r.at, pinned: true } : {}), ...(r.caption.trim() ? { gen: "idle" as const } : {}) };
}

/** R1558: the name a batch gets when the user leaves it blank, e.g. "Batch · Dec 21 · 10 videos". */
export function defaultBatchName(n: number, now = new Date()): string {
  return `Batch · ${now.toLocaleDateString("en-US", { month: "short", day: "numeric" })} · ${n} video${n === 1 ? "" : "s"}`;
}

/** A CSV row laid over a video already in the batch: its own caption replaces any written ones, a title it names wins. */
function withCsv(r: Row, c: CsvRow): Row {
  const next = fromCsv(c);
  const own = !!c.caption.trim();
  return { ...r, ...next, caption: own ? c.caption : r.caption, title: next.titleOwn ? next.title! : r.title, titleOwn: next.titleOwn || r.titleOwn, ...(own ? { gen: "idle", genAsk: undefined, genError: undefined, copy: undefined } : { gen: r.gen }) };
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
  // R1602: the latest rows, for work that outlives the render it started in (a language lookup once the upload has an id).
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const [hashtags, setHashtags] = useState("");
  // R1558: one batch id per planner session, so every post booked from here (each place group too) shares it and
  // the Calendar and Content can filter by it. The name is the user's; a blank one falls back to the date + count.
  const [batchId] = useState(newBatchId);
  const [batchName, setBatchName] = useState("");
  // R1589: one key per group's exact request (a retry after a lost answer gets the first booking back).
  const bookKeys = useRef(new Map<number, { fingerprint: string; key: string }>());
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const aborts = useRef(new Map<string, AbortController>());
  /** R1596: each row's upload-manager job, so removing a row cancels its upload there too. */
  const jobIds = useRef(new Map<string, string>());
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [missing, setMissing] = useState<CsvRow[]>([]);
  const [tplHref, setTplHref] = useState<string>();
  // R1571: the batch's fix popup, and the clock its "time has passed" check reads (moved on every 30 s).
  const [fixOpen, setFixOpen] = useState(false);
  const [fixOpened, setFixOpened] = useState<Issue[]>([]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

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
        return { key: `r${++seq}`, file, name: file.name, title: "", caption: "", state: "waiting", progress: 0, at: null, pinned: false, gen: "queued", ...(want ? fromCsv(want) : {}) };
      });
      setRows((rs) => [...rs, ...fresh]);
      if (claims.some(Boolean)) setMissing((ms) => ms.filter((m) => !claims.includes(m)));
      for (const r of fresh) {
        const url = URL.createObjectURL(r.file!);
        readOne(() => readVideo(url))
          .then((m) => patch(r.key, { duration: m.duration || undefined, width: m.width || undefined, height: m.height || undefined, poster: m.poster ? URL.createObjectURL(m.poster) : undefined }))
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
      uploads()
        .upload<{ id: string }>(file, (p) => patch(r.key, { progress: p }), ctrl.signal, { source: "bulk", onJob: (id) => jobIds.current.set(r.key, id) })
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
  // R1558: each is sent up to 3 times with a growing wait, and the poster goes up even when the browser could not
  // tell the length. A poster that still fails is made on the server (VIDEO_THUMBNAIL) or recovered by the card.
  const synced = useRef(new Set<string>());
  useEffect(() => {
    for (const r of rows) {
      if (!r.media || (!r.duration && !r.poster) || synced.current.has(r.media.id)) continue;
      synced.current.add(r.media.id);
      const id = r.media.id;
      const { duration, poster } = r;
      if (duration) void withBackoff(() => api(`/api/media/${id}`, { method: "PATCH", json: { duration } })).catch(() => {});
      if (poster)
        void (async () => {
          const blob = await fetch(poster).then((x) => x.blob());
          await withBackoff(() => api(`/api/media/${id}/thumbnail`, { method: "PUT", body: blob, headers: { "content-type": "image/jpeg" } }));
        })().catch((e) => console.warn("[bulk] poster not sent", (e as Error)?.message ?? e));
    }
  }, [rows]);

  useEffect(() => () => aborts.current.forEach((c) => c.abort()), []);

  /* ---------- R1557: captions written for every video, three at a time ---------- */
  const genAborts = useRef(new Map<string, AbortController>());
  const [aiStop, setAiStop] = useState<string | null>(null);
  const upsold = useRef(false);
  const placesRef = useRef(destOf);
  placesRef.current = destOf;

  // R1602: the creator's caption plan (bilingual by default), applied to every video on its own language.
  const planRef = useRef<CaptionPlan>(DEFAULT_PLAN);
  useEffect(() => {
    api<{ plan: CaptionPlan }>("/api/captions/prefs", { upsell: false })
      .then((p) => (planRef.current = p.plan ?? DEFAULT_PLAN))
      .catch(() => {});
  }, []);

  const startGen = useCallback(
    (r: Row, places: Platform[]) => {
      const ask: GenAsk = r.genAsk ?? "all";
      genAborts.current.get(r.key)?.abort();
      const ctrl = new AbortController();
      genAborts.current.set(r.key, ctrl);
      const asked = ask === "missing" ? missingCopy(r.copy, places) : places;
      if (ask === "missing" && !asked.length) {
        genAborts.current.delete(r.key);
        patch(r.key, { gen: "ready", genAsk: undefined });
        return;
      }
      const words = ask === "missing" ? null : r.genWords ? r.caption : r.storyFrom === "words" ? r.story : null;
      patch(r.key, { gen: "working", genError: undefined });
      const deps: GenDeps = {
        frames: async (signal) => {
          if (r.file) {
            const url = URL.createObjectURL(r.file);
            try {
              return await readFrames(url, 4, signal);
            } finally {
              URL.revokeObjectURL(url);
            }
          }
          return r.media ? readFrames(`/api/media/${r.media.id}/preview`, 4, signal) : { frames: [], duration: 0 };
        },
        post: (url, body, signal) => api(url, { method: "POST", json: body, signal, upsell: false }),
        // R1602: each video's own language: the file's cache once it is uploaded, else a short probe of this file.
        language: (signal) => heardLanguage({ mediaId: rowsRef.current.find((x) => x.key === r.key)?.media?.id ?? r.media?.id ?? null, file: r.file }, signal),
      };
      writeVideoCopy({ ask, platforms: asked, story: r.story, seen: r.seen, words, duration: r.duration, longForm: isLongForm({ duration: r.duration, width: r.width, height: r.height }), plan: ask === "missing" ? null : planRef.current }, deps, ctrl.signal)
        .then((out) => {
          if (ctrl.signal.aborted) return;
          setRows((rs) =>
            rs.map((x) => {
              if (x.key !== r.key) return x;
              const copy = ask === "missing" ? { ...x.copy, ...out.copy } : out.copy;
              const now = placesRef.current(x);
              const gap = now.filter((p) => asked.includes(p) && !copy[p]);
              const title = x.titleOwn && x.title.trim() ? x.title : titleFromCopy(copy, out.core) || x.title;
              return {
                ...x,
                gen: gap.length ? "failed" : "ready",
                genAsk: undefined,
                genWords: undefined,
                genError: gap.length ? `Couldn't write for ${joinAnd(gap.map((p) => PLATFORM_META[p].name))}. Try again, or write ${gap.length === 1 ? "it" : "them"} yourself.` : undefined,
                copy,
                story: out.story,
                seen: out.seen,
                storyFrom: out.from,
                ml: out.ml ?? (ask === "missing" ? x.ml : undefined),
                handEdited: ask === "missing" ? x.handEdited : false,
                title,
                open: x.open && now.includes(x.open) ? x.open : now[0],
              };
            }),
          );
        })
        .catch((e) => {
          if (ctrl.signal.aborted) return;
          // A plan or allowance stop would stop every other video too: the rest wait, and the creator is told once.
          if (stopsTheBatch(e)) {
            setAiStop(genErrorText(e));
            if (e instanceof ApiError && e.status === 402 && !upsold.current) {
              upsold.current = true;
              offerUpgrade(e.message, typeof e.data?.feature === "string" ? e.data.feature : undefined);
            }
          }
          patch(r.key, { gen: "failed", genAsk: undefined, genWords: undefined, genError: genErrorText(e) });
        })
        .finally(() => {
          if (genAborts.current.get(r.key) === ctrl) genAborts.current.delete(r.key);
        });
    },
    [patch],
  );

  useEffect(() => {
    if (aiStop) {
      // Nothing more is asked while stopped; queued videos say why, and Try again starts them.
      if (rows.some((r) => r.gen === "queued")) setRows((rs) => rs.map((r) => (r.gen === "queued" ? { ...r, gen: "failed", genError: aiStop } : r)));
      return;
    }
    const running = rows.filter((r) => r.gen === "working").length;
    const next = rows.filter((r) => r.gen === "queued" && destOf(r).length && (r.file || r.media)).slice(0, Math.max(0, GEN_CONCURRENT - running));
    for (const r of next) startGen(r, destOf(r));
    // A place switched on after the words were written gets its own, from the same understanding (no new watch).
    const stale = rows.filter((r) => r.gen === "ready" && r.copy && r.story && destOf(r).some((p) => !r.copy![p]));
    if (stale.length) setRows((rs) => rs.map((r) => (stale.some((s) => s.key === r.key) ? { ...r, gen: "queued", genAsk: "missing" } : r)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, aiStop, startGen, platforms.join(",")]);

  useEffect(() => () => genAborts.current.forEach((c) => c.abort()), []);

  /** Ask again: the places still missing when some were written, else the whole video. */
  const retryGen = (keys: string[]) => {
    setAiStop(null);
    setRows((rs) => rs.map((r) => (keys.includes(r.key) && r.gen !== "working" ? { ...r, gen: "queued", genError: undefined, genAsk: r.copy && r.story && missingCopy(r.copy, destOf(r)).length ? "missing" : "all" } : r)));
  };
  /** A different take: watched again with the last one passed along, so the new words really differ. */
  const redoGen = (keys: string[]) => {
    setAiStop(null);
    setRows((rs) => rs.map((r) => (keys.includes(r.key) && r.gen !== "working" && r.gen !== "queued" ? { ...r, gen: "queued", genError: undefined, genAsk: r.story ? "redo" : "all" } : r)));
  };
  const editCopy = (key: string, p: Platform, c: Partial<EditCopy>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, handEdited: true, copy: { ...r.copy, [p]: { ...(r.copy?.[p] ?? NO_COPY), ...c } } } : r)));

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
      return { key: `r${++seq}`, file: null, name: file.name, title: "", caption: "", state: "ready", progress: 1, media: { id: file.id }, poster: file.thumbnailUrl ?? undefined, duration: file.duration ?? undefined, at: null, pinned: false, gen: "queued", ...fromCsv(row) };
    });
    for (const [k, c] of byKey) if (c.caption.trim()) genAborts.current.get(k)?.abort(); // the file's own caption stands
    setRows((rs) => [...rs.map((r) => (byKey.has(r.key) ? withCsv(r, byKey.get(r.key)!) : r)), ...fromLibrary]);
    setMissing(want);
    setSheet(null);
    backToImport();
    const n = byKey.size + fromLibrary.length;
    toast(want.length ? `${n} in the batch. Add the ${want.length === 1 ? "video" : `${want.length} videos`} still listed to finish.` : `${n} row${n === 1 ? "" : "s"} imported.`, "info");
  };

  /* ---------- suggested times ---------- */
  const count = rows.length;
  // R1589: the shared calendar (lib/schedule): times found on the whole calendar at the batch's rhythm, hand-picked
  // times checked as they are, and the one conflict dialog. A new rhythm, time or first day re-spaces every video.
  const [timing, setTiming] = useState<Timing>("same");
  const partsOf = (r: Row): PlaceTime[] | null => (timing === "separate" && r.at ? destOf(r).map((p) => ({ platform: p, at: r.times?.[p] ?? r.at! })) : null);
  const cal = useBatchCalendar({
    platforms,
    accountIds: multi ? acctIds : null,
    items: rows.map((r) => ({ title: r.title, at: r.at, pinned: r.pinned, parts: partsOf(r) })),
    format: "video",
    timing,
    nameOf: (p) => PLATFORM_META[p as Platform]?.name ?? p,
    onReplan: () => setRows((rs) => rs.map((r) => ({ ...r, pinned: false }))),
  });
  const plan: Plan | null = cal.plan;

  // Unpinned rows take the batch's own rhythm in order (R1601: busy days are the dialog's, never a silent move);
  // pinned ones keep the creator's pick.
  useEffect(() => {
    if (!plan) return;
    setRows((rs) => {
      const pinned = new Set(rs.filter((r) => r.pinned && r.at).map((r) => r.at));
      const free = suggestedTimes(plan).filter((s) => !pinned.has(s));
      let i = 0;
      return rs.map((r) => (r.pinned ? r : { ...r, at: free[i++] ?? r.at }));
    });
  }, [plan]);

  const rowTitle = (i: number) => {
    const t = rows[i]?.title.trim();
    return t ? `Video ${i + 1} · ${t.slice(0, 40)}` : `Video ${i + 1}`;
  };
  const placesText = multi ? `${acctIds.length} account${acctIds.length === 1 ? "" : "s"}` : joinAnd(platforms.map((p) => PLATFORM_META[p].name));
  const respace = () => setRows((rs) => rs.map((r) => ({ ...r, pinned: false })));

  /* ---------- booking ---------- */
  const uploading = rows.some((r) => r.state === "uploading" || r.state === "waiting");
  const failedUploads = rows.filter((r) => r.state === "failed").length;
  const missingTime = rows.some((r) => !r.at);
  const total = rows.reduce((n, r) => n + Math.max(1, roundsOf(r)), 0);
  const nowhere = rows.some((r) => !destOf(r).length);
  // A row that names its own places needs an account picked on each of them.
  const gap = multi ? rows.map((r) => ({ r, off: (r.platforms ?? []).filter((p) => !acctsFor([p]).length) })).find((x) => x.off.length) : undefined;
  const overPlan = plan?.left != null && total > plan.left;
  // R1557: never booked with words still being written, or with none (a file name is not a caption).
  const writing = rows.filter((r) => r.gen === "queued" || r.gen === "working").length;
  const wordless = rows.findIndex((r) => !hasWords(r, destOf(r)));
  const canBook = rows.length > 0 && !nowhere && !gap && !sheet && !missing.length && !uploading && !failedUploads && !writing && wordless < 0 && !missingTime && !overPlan && !busy;
  const gapLine = gap ? `The video from line ${gap.r.line} goes to ${joinAnd(gap.off.map((p) => PLATFORM_META[p].name))}. Pick an account there.` : null;
  const overLine = overPlan ? `${plan!.planName} has ${plan!.left} post${plan!.left === 1 ? "" : "s"} left ${plan!.period === "week" ? "this week" : "this month"} and this batch is ${total}. Remove some or upgrade in Billing.` : null;
  const why = !rows.length
    ? "Add some videos first."
    : sheet
      ? "Finish the import first: add the rows or cancel."
    : missing.length
      ? `Add ${missing[0]!.file}${missing.length > 1 ? ` and ${missing.length - 1} more` : ""} from your file, or take ${missing.length > 1 ? "them" : "it"} off the list.`
    : nowhere
      ? "Pick at least one place to send them."
    : gap
      ? gapLine
      : uploading
        ? "Waiting for uploads to finish."
        : failedUploads
          ? "Retry or remove the videos that didn't upload."
          : writing
            ? `Writing captions: ${rows.length - writing} of ${rows.length} done.`
          : wordless >= 0
            ? `Video ${wordless + 1} has no caption yet. Try again, or write one.`
          : overPlan
            ? overLine
            : missingTime
              ? "Finding times…"
              : null;

  /* R1571: the batch's checks as issues, one per video and problem, so Schedule says "Fix 3 issues" and opens them
     grouped ("2 posts missing captions"). What no popup can fix (an import still open, files still to add) keeps the
     button neutral with its reason; a plan limit is a lock that opens the plans. */
  const rowViews: BulkRowView[] = rows.map((r, n) => ({ key: r.key, label: r.title.trim() ? `Video ${n + 1} (${r.title.trim().slice(0, 40)})` : `Video ${n + 1}`, state: r.state, gen: r.gen, words: hasWords(r, destOf(r)), genError: r.genError, at: r.at }));
  const issuesAt = (t: number) => bulkIssues({ rows: rowViews, now: t, nowhere, gap: gapLine });
  const batchIssues = issuesAt(now);
  const hardBook = !rows.length || sheet || missing.length ? why : null;
  const bookView = barView({ disabled: !canBook, hint: why }, batchIssues, { busy, locked: overLine, hard: hardBook });
  const openBatchFix = (list: readonly Issue[] = batchIssues) => {
    const open = list.filter((i) => i.severity === "blocking");
    if (!open.length) return false;
    setFixOpened(open);
    setFixOpen(true);
    return true;
  };
  const toWhere = () => {
    setFixOpen(false);
    const el = document.getElementById("bulk-where");
    el?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    (el?.parentElement?.querySelector<HTMLElement>("button[aria-pressed]") ?? null)?.focus({ preventScroll: true });
  };
  /** One press per group, and only for the videos still in it: a caption that checks out is never written again. */
  const batchActions = (g: IssueGroup, open: Issue[]): BatchAction[] => {
    const keys = open.map((i) => i.postId!).filter(Boolean);
    if (g.kind === "caption_missing") return [{ label: keys.length === 1 ? "Write the missing caption" : `Write the ${keys.length} missing captions`, primary: true, icon: Sparkles, onRun: () => retryGen(keys) }];
    if (g.kind === "upload_failed") return [{ label: keys.length === 1 ? "Retry the upload" : `Retry ${keys.length} uploads`, primary: true, icon: RotateCcw, onRun: () => keys.forEach((k) => patch(k, { state: "waiting" })) }];
    if (g.kind === "no_destinations" || g.kind === "account_missing") return [{ label: "Pick where they go", primary: true, onRun: toWhere }];
    return [];
  };
  /** A fix for one video in its line: a new time it is checked against, or its own caption to write. */
  const batchItemFix = (i: Issue) => {
    const r = rows.find((x) => x.key === i.postId);
    if (!r) return null;
    if (i.kind === "schedule_past" && r.at)
      return (
        <div className="mt-2">
          <InlineScheduleEditor value={new Date(r.at)} tz={tz} problem={null} onSave={(d) => patch(r.key, { at: d.toISOString(), pinned: true })} destination={joinAnd(destOf(r).map((p) => PLATFORM_META[p].name))} check={(d) => (d.getTime() < Date.now() + 60_000 ? "Pick a time in the future." : null)} />
        </div>
      );
    if (i.kind === "caption_missing")
      return (
        <Button variant="ghost" size="sm" className="mt-1 min-h-11" onClick={() => (setFixOpen(false), setEditing(r.key), requestAnimationFrame(() => document.getElementById(`bulk-row-${r.key}`)?.scrollIntoView({ block: "center" })))} disabled={!r.at}>
          Write it myself
        </Button>
      );
    return null;
  };

  /** One video as booked: each place's reviewed words (the batch's hashtags added), the title, and what was seen. */
  const bookItem = (x: Row, places: Platform[], at: string | null = x.at, parts: PlaceTime[] | null = null) => {
    const tags = x.hashtags || hashtags;
    const copy = copyPayload(x.copy, places, tags);
    const title = x.title.trim() || titleFromText(copy?.[0]?.caption || x.caption || "");
    const own = parts?.filter((t) => places.includes(t.platform as Platform)) ?? [];
    return { mediaId: x.media!.id, title, caption: x.caption, hashtags: tags, scheduledAt: at, ...(own.length ? { times: own.map((t) => ({ platform: t.platform, scheduledAt: t.at })) } : {}), ...(copy ? { copy } : {}), ...(x.story && x.storyFrom === "video" ? { story: x.story.slice(0, 4000) } : {}), ...(x.ml ? { storyMeta: batchStoryMeta(x.ml, x.story ?? "", x.seen ?? "", !!x.handEdited) } : {}) };
  };

  /** `placed`: the conflict dialog's choice (how, the days confirmed, the held days, the times it settled on). */
  const book = async (placed?: Placement) => {
    const back = placed?.times ? unitTimes(cal.units, placed.times, rows.length) : null;
    const atOf = (i: number) => back?.[i]?.at ?? rows[i]!.at;
    const placeTimes = (i: number) => (back?.[i] ? back[i]!.parts : partsOf(rows[i]!));
    // R1589: a batch never lands on a busy calendar silently. Conflicts open the one dialog first.
    if (cal.needsChoice(placed)) return;
    const late = firstTooSoon(rows.map((_, i) => atOf(i)), Date.now());
    // R1571: a time that ran out since the list was checked opens its fix, with every other one still open.
    if (late >= 0) {
      setNow(Date.now());
      if (openBatchFix(issuesAt(Date.now()))) return;
      return toast(`The time for video ${late + 1} has passed or is under a minute away. Pick a new time for it, then book.`, "error");
    }
    // R1503: a batch booked in full turns to its summary behind the Sweep (Liquid Glass only).
    const turn = beginTurn();
    setBusy(true);
    // R1422: rows from a CSV may each name their own places. Each set of places is one ordinary bulk booking,
    // so every server check applies; a batch without CSV places is one booking, as before.
    const groups = bookingGroups(rows, destOf);
    const answers: GroupAnswer<PostView>[] = [];
    // R1589: how it was placed goes with it, so the server checks the calendar the same way inside its lock.
    const schedule = cal.placement(placed);
    try {
      for (const [gi, g] of groups.entries()) {
        const json = { platforms: g.platforms, ...(multi ? { accountIds: acctsFor(g.platforms).map((a) => a.id) } : {}), items: g.indexes.map((i) => bookItem(rows[i]!, g.platforms, atOf(i), placeTimes(i))), batch: { id: batchId, name: batchName.trim().slice(0, 80) || defaultBatchName(rows.length) }, schedule };
        // One key per exact request: a retry after a lost answer gets the first booking back, never a second one.
        const key = keyForPayload(bookKeys.current.get(gi) ?? null, JSON.stringify(json), newIdempotencyKey);
        bookKeys.current.set(gi, key);
        try {
          answers.push(await api<Done>("/api/posts/bulk", { method: "POST", json, headers: { "idempotency-key": key.key } }));
          bookKeys.current.delete(gi);
        } catch (e) {
          // The calendar changed since the preview, or a day wasn't confirmed: nothing of this group was written.
          // Before anything is booked, that is the dialog again with the fresh free days; later, a skipped group.
          if (!answers.length && (await cal.refused(e, Object.fromEntries(cal.units.map((u) => [u.id, placed?.times?.[u.id] ?? u.at ?? ""]))))) {
            bookKeys.current.delete(gi);
            return;
          }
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
    const job = jobIds.current.get(key);
    if (job && !rows.some((r) => r.key !== key && jobIds.current.get(r.key) === job)) void uploads().cancel(job);
    jobIds.current.delete(key);
    genAborts.current.get(key)?.abort();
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
            <AccountSchedule className="mt-3" availability={cal.availability} tz={tz} inline={rows.length === 0} />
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
                Spaced over the days ahead at {rhythmLabel(cal.freq, "video").toLowerCase()}, from your first day. A day that already has posts asks you first. {plan.reason}
              </span>
            </p>
          )}

          {rows.length > 1 && <BatchProgress rows={rows} />}
          {rows.length > 1 && <CaptionProgress rows={rows} placesOf={(i) => destOf(rows[i]!)} stop={aiStop} busy={busy} onRetry={() => retryGen(rows.filter((r) => r.gen === "failed").map((r) => r.key))} onRedoAll={() => redoGen(rows.filter((r) => r.copy || r.gen === "failed" || !r.caption.trim()).map((r) => r.key))} />}

          <ol className="mt-6 space-y-3" aria-label="Videos in this batch">
            <AnimatePresence initial={false}>
              {rows.map((r, i) => {
                const long = tooLongFor(r.duration, destOf(r));
                return (
                  <motion.li key={r.key} id={`bulk-row-${r.key}`} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }} className="rounded-[24px] p-3 hairline sm:p-4">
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
                            <Input id={`t-${r.key}`} value={r.title} maxLength={200} onChange={(e) => patch(r.key, { title: e.target.value, titleOwn: !!e.target.value.trim() })} placeholder={!r.title && (r.gen === "queued" || r.gen === "working") ? "Writing a title…" : "Title"} />
                          </div>
                          <Button variant="ghost" size="icon" onClick={() => remove(r.key)} aria-label={`Remove video ${i + 1}`}>
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                        <RowWords
                          r={r}
                          n={i + 1}
                          places={destOf(r)}
                          onCaption={(v) => patch(r.key, { caption: v, handEdited: true })}
                          onCopy={(p, c) => editCopy(r.key, p, c)}
                          onOpen={(p) => patch(r.key, { open: p })}
                          onRetry={() => retryGen([r.key])}
                          onRedo={() => redoGen([r.key])}
                          onWrite={() => (setAiStop(null), patch(r.key, { gen: "queued", genAsk: "all", genWords: !!r.caption.trim(), genError: undefined }))}
                        />
                        {/* R1607 (L3) */}
                        <RowLanguage n={i + 1} ml={r.ml} plan={planRef.current} story={r.story ?? ""} seen={r.seen} places={destOf(r)} copy={r.copy} busy={r.gen === "queued" || r.gen === "working"} keepCopy={!!r.handEdited} onChange={(ml, copy) => patch(r.key, { ml, copy })} />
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

          {/* R1601: the batch as cards to reorder or move before booking */}
          {rows.length > 1 && (
            <BatchBoard
              cards={rows.map((r, i): BoardCard => ({
                id: itemId(i),
                title: rowTitle(i),
                thumb: r.poster ?? null,
                places: destOf(r),
                placesLabel: multi ? placesText : joinAnd(destOf(r).map((p) => PLATFORM_META[p].name)),
                at: r.at,
                pinned: r.pinned,
                caption: r.gen === "queued" || r.gen === "working" ? "writing" : r.caption.trim() || r.copy ? "ready" : "missing",
                times: r.times,
              }))}
              tz={tz}
              noun="video"
              conflicts={cal.view?.conflicts.items ?? []}
              preview={(at) => cal.previewAsk({ policy: "custom", at })}
              onApply={(next) => setRows((rs) => next.order.map((id) => ({ ...rs[Number(id) - 1]!, at: next.at[id] ?? null, pinned: !!next.pinned[id] })))}
              timing={timing}
              onTiming={platforms.length > 1 || rows.some((r) => destOf(r).length > 1) ? setTiming : undefined}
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
              noun="video"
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

          {rows.length > 0 && (
            <div className="mt-6">
              <Label htmlFor="bulk-name">Batch name</Label>
              <p id="bulk-name-hint" className="mt-1 text-xs text-muted-foreground">Find these posts by it on the Calendar and in Content.</p>
              <Input id="bulk-name" aria-describedby="bulk-name-hint" className="mt-2" value={batchName} maxLength={80} onChange={(e) => setBatchName(e.target.value)} placeholder={defaultBatchName(rows.length)} />
            </div>
          )}

          {rows.length > 0 && (
            <div className="mt-6">
              <Label htmlFor="bulk-tags">Hashtags for every video</Label>
              <p id="bulk-tags-hint" className="mt-1 text-xs text-muted-foreground">Optional. Added to each video&apos;s own hashtags. Left off X when they don&apos;t fit in 280 characters.</p>
              <Input id="bulk-tags" aria-describedby="bulk-tags-hint" className="mt-2" value={hashtags} maxLength={1000} onChange={(e) => setHashtags(e.target.value)} placeholder="#travel #weekend" />
            </div>
          )}

          {/* Book */}
          {rows.length > 0 && (
            <div className={cn("sticky bottom-[calc(var(--sa-b)+80px)] z-10 mt-8 lg:bottom-4 flex flex-wrap items-center justify-between gap-3 rounded-[24px] p-3 pl-5 glass hairline", DOCK_BAR_LIFT)}>
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {why ?? (multi ? `${total} post${total === 1 ? "" : "s"} across ${acctIds.length} account${acctIds.length === 1 ? "" : "s"}.` : bookingSummary(bookingGroups(rows, destOf), (p) => PLATFORM_META[p].name))}
              </p>
              <SmartActionButton
                view={bookView}
                labels={{ ready: `Schedule all ${rows.length}`, processing: "Booking…", done: "Booked", locked: "See plans" }}
                onRun={() => void book()}
                onResolve={() => openBatchFix()}
                onLocked={() => overLine && offerUpgrade(overLine, "posts")}
                icon={CalendarCheck2}
                className="min-h-11 sm:min-w-44"
              />
            </div>
          )}
          <ScheduleConflictDialog
            open={!!cal.clash}
            onClose={cal.closeClash}
            tz={tz}
            noun="video"
            items={cal.units.map((u) => ({ id: u.id, title: u.platforms ? `${rowTitle(u.index)} · ${u.platforms.map((p) => PLATFORM_META[p as Platform]?.name ?? p).join(", ")}` : rowTitle(u.index) }))}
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
          <BatchErrorResolver
            open={fixOpen}
            onClose={() => setFixOpen(false)}
            opened={fixOpened}
            live={batchIssues}
            checking={bulkChecking(rowViews)}
            scope={`${rows.length} video${rows.length === 1 ? "" : "s"} in this batch. Nothing is booked until you press Schedule.`}
            actionsFor={batchActions}
            itemFix={batchItemFix}
          />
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

/** R1557: the alert for a video whose captions could not be written, with its own Try again. */
function GenFailed({ r, n, onRetry }: { r: Row; n: number; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 rounded-2xl bg-destructive/10 p-2 pl-3 text-xs text-[hsl(0_72%_38%)] dark:text-destructive">
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">{r.genError ?? "We couldn't write captions for this video."}</p>
      <Button variant="danger" size="sm" className="min-h-11" onClick={onRetry} aria-label={`Try again: write captions for video ${n}`}>
        <RotateCcw className="h-4 w-4" aria-hidden /> Try again
      </Button>
    </div>
  );
}

/**
 * R1557: one video's words. While they are written it says so; once written, each place has its own tab to read,
 * edit or regenerate; a failure says why with Try again, and the creator can always write the caption themselves.
 */
function RowWords({ r, n, places, onCaption, onCopy, onOpen, onRetry, onRedo, onWrite }: { r: Row; n: number; places: Platform[]; onCaption: (v: string) => void; onCopy: (p: Platform, c: Partial<EditCopy>) => void; onOpen: (p: Platform) => void; onRetry: () => void; onRedo: () => void; onWrite: () => void }) {
  const writing = r.gen === "queued" || r.gen === "working";
  const status = r.gen === "queued" ? "Waiting its turn to be written…" : r.copy ? "Writing new captions…" : r.genWords ? "Writing for each place from your words…" : "Watching the video and writing captions…";
  if (!r.copy) {
    return (
      <div className="space-y-2">
        {writing && (
          <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            {status}
          </p>
        )}
        {r.gen === "failed" && <GenFailed r={r} n={n} onRetry={onRetry} />}
        {!writing && (
          <>
            <Label htmlFor={`c-${r.key}`} className="sr-only">Caption for video {n}</Label>
            <Textarea id={`c-${r.key}`} rows={2} value={r.caption} maxLength={5000} onChange={(e) => onCaption(e.target.value)} placeholder={r.gen === "failed" ? "Or write the caption yourself" : "Caption"} />
            {(r.gen === "idle" || r.caption.trim()) && places.length > 0 && (
              <Button variant="subtle" size="sm" className="min-h-11" onClick={onWrite}>
                <Sparkles className="h-4 w-4" aria-hidden /> {r.caption.trim() ? "Write for each place from this" : "Write captions"}
              </Button>
            )}
          </>
        )}
      </div>
    );
  }
  const open = r.open && places.includes(r.open) ? r.open : places[0];
  const c = (open && r.copy[open]) || NO_COPY;
  const meta = open ? PLATFORM_META[open] : null;
  const id = `w-${r.key}-${open}`;
  const used = open ? platformLength(open, c.caption) : 0;
  return (
    <div className="space-y-2 rounded-2xl p-2 hairline sm:p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <div role="group" aria-label={`Captions for video ${n}`} className="flex min-w-0 flex-1 flex-wrap gap-1.5">
          {places.map((p) => {
            const on = p === open;
            const empty = !r.copy?.[p]?.caption.trim();
            return (
              <button
                key={p}
                type="button"
                aria-pressed={on}
                onClick={() => onOpen(p)}
                className={cn("inline-flex min-h-[44px] items-center gap-1.5 rounded-full py-1 pl-1 pr-3 text-xs font-medium transition hairline", on ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
              >
                <PlatformOrb platform={p} size={24} surface={on ? "inverse" : undefined} />
                {PLATFORM_META[p].name}
                {empty && !writing && <AlertTriangle className="h-3.5 w-3.5" aria-label="No caption yet" />}
              </button>
            );
          })}
        </div>
        <Button variant="ghost" size="sm" className="min-h-11" onClick={onRedo} disabled={writing} aria-label={`Regenerate the captions for video ${n}`}>
          {writing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RotateCcw className="h-4 w-4" aria-hidden />}
          {writing ? "Writing…" : "Regenerate"}
        </Button>
      </div>
      {writing && (
        <p role="status" className="sr-only">
          {status}
        </p>
      )}
      {open && meta && (
        <div className={cn("space-y-2", writing && "opacity-60")}>
          {meta.titleLimit ? (
            <div>
              <Label htmlFor={`${id}-t`} className="text-xs">{meta.name} title</Label>
              <Input id={`${id}-t`} className="mt-1" value={c.title} maxLength={meta.titleLimit} disabled={writing} onChange={(e) => onCopy(open, { title: e.target.value })} placeholder="Uses the video's title" />
            </div>
          ) : null}
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <Label htmlFor={`${id}-c`} className="text-xs">{open === "youtube" ? "YouTube description" : `${meta.name} caption`}</Label>
              <span id={`${id}-n`} className={cn("text-xs tabular-nums", used > meta.captionLimit ? "font-semibold text-[hsl(0_72%_38%)] dark:text-destructive" : "text-muted-foreground")}>
                {used}/{meta.captionLimit}
              </span>
            </div>
            <Textarea id={`${id}-c`} aria-describedby={`${id}-n`} className="mt-1" rows={4} value={c.caption} maxLength={5000} disabled={writing} onChange={(e) => onCopy(open, { caption: e.target.value })} placeholder={`Write the ${meta.name} caption`} />
            {used > meta.captionLimit && <p className="mt-1 text-xs text-[hsl(0_72%_38%)] dark:text-destructive">Over {meta.name}&apos;s limit, so it will be shortened to fit.</p>}
          </div>
          {meta.hashtagStyle !== "none" && (
            <div>
              <Label htmlFor={`${id}-h`} className="text-xs">{meta.name} hashtags</Label>
              <Input id={`${id}-h`} className="mt-1" value={c.hashtags} maxLength={1000} disabled={writing} onChange={(e) => onCopy(open, { hashtags: e.target.value })} placeholder="#hashtags" />
            </div>
          )}
        </div>
      )}
      {r.gen === "failed" && <GenFailed r={r} n={n} onRetry={onRetry} />}
      {!writing && r.gen !== "failed" && !hasWords(r, places) && (
        <Button variant="subtle" size="sm" className="min-h-11" onClick={onRetry} aria-label={`Write the missing captions for video ${n}`}>
          <Sparkles className="h-4 w-4" aria-hidden /> Write the missing ones
        </Button>
      )}
    </div>
  );
}

/** R1557: the batch's captions at a glance, with Try again for the ones that failed and Regenerate all. */
function CaptionProgress({ rows, placesOf, stop, busy, onRetry, onRedoAll }: { rows: Row[]; placesOf: (i: number) => Platform[]; stop: string | null; busy: boolean; onRetry: () => void; onRedoAll: () => void }) {
  const c = captionProgress(rows, placesOf);
  return (
    <div className="mt-4" data-testid="caption-progress">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="font-medium tabular-nums" aria-live="polite">
          {c.working ? `Writing captions: ${c.ready} of ${c.total} ready` : c.ready === c.total ? `Captions ready for all ${c.total}` : `Captions ready for ${c.ready} of ${c.total}`}
          {c.failed > 0 && <span className="text-muted-foreground">, {c.failed} need{c.failed === 1 ? "s" : ""} another try</span>}
        </p>
        <div className="flex flex-wrap gap-2">
          {c.failed > 0 && (
            <Button variant="subtle" size="sm" className="min-h-11" onClick={onRetry} disabled={busy}>
              <RotateCcw className="h-4 w-4" aria-hidden /> Try {c.failed === 1 ? "it" : `all ${c.failed}`} again
            </Button>
          )}
          {!c.working && (
            <Button variant="ghost" size="sm" className="min-h-11" onClick={onRedoAll} disabled={busy}>
              <Sparkles className="h-4 w-4" aria-hidden /> Regenerate all
            </Button>
          )}
        </div>
      </div>
      {c.working > 0 && (
        <span className="mt-2 block h-1.5 w-full overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label="Caption writing progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={c.pct}>
          <span className="block h-full rounded-full bg-lime transition-[width] duration-300 ease-out motion-reduce:transition-none" style={{ width: `${Math.max(c.pct, 2)}%` }} />
        </span>
      )}
      {stop && (
        <p role="alert" className="mt-2 flex items-start gap-1.5 text-sm text-[hsl(0_72%_38%)] dark:text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {stop}
        </p>
      )}
    </div>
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
