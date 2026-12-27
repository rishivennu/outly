"use client";
import { fmtHandle } from "@/lib/handle";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { AlertCircle, CalendarClock, CalendarDays, Check, ChevronLeft, ChevronRight, FileText, Film, GalleryHorizontalEnd, ImageIcon, ImagePlus, Lock, RefreshCw, Rocket, Send, Smartphone, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Sheet } from "@/components/shared/Sheet";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { DateTimePicker, defaultSchedule } from "@/components/shared/DateTimePicker";
import { openingMode } from "@/lib/calendar/booking";
import { NextSlotButton, pickedFromQueue, queueMovedLine } from "@/components/shared/NextSlotButton";
import type { QueueBooking } from "@/lib/slots-server";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { beginTurn } from "@/components/glass/turn";
import { fmt, tzShort } from "@/components/shell/UserContext";
import { RoomConflictDialog } from "@/components/schedule/RoomConflict";
import { roomConflictOf, type RoomConflict } from "@/lib/schedule/preview-core";
import { api, ApiError, uploadWithProgress } from "@/lib/client/api";
import { fileSize, pagesLine } from "@/lib/media/library-core";
import { track } from "@/lib/analytics/track";
import { uploadVideo, uploads } from "@/lib/client/upload-manager";
import { validateVideoFile } from "@/lib/client/handoff";
import { looksLikePhoto, MAX_SOURCE_BYTES, PHOTO_ACCEPT, uploadPhoto } from "@/lib/client/image";
import { carouselMaxFor, carouselTakesVideo, DOC_MIME, FEED_MAX_RATIO, FEED_MIN_RATIO, FORMAT_LABEL, isPdfFile, MAX_DOC_BYTES, MAX_SLIDES, platformsFor, SLIDE_FORMATS, takesCaption, type PostFormat, type SlideFormat } from "@/lib/formats";
import { FIRST_COMMENT_LIMIT, firstCommentIsReply, isPlatform, PLATFORM_META, PLATFORMS, platformLength, type Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";
import { CloudButtons } from "@/components/cloud/CloudButtons";
import { T } from "@/lib/motion/tokens";
import { createFont } from "./font";
import { focusOptionProblem, TargetOptions } from "./TargetOptions";
import { optionProblems } from "@/lib/target-options";
import { readVideo } from "./frame";
import { primeGroove } from "./Groove";
import { PublishingView } from "./PublishingView";
import { ScheduledView } from "./LaunchPanel";
import { SaveDraft } from "./SaveDraft";
import { PostKindSwitch, plainClick, type PostKind } from "./PostKindSwitch";
import { useLivePlatforms } from "@/components/shell/LivePlatforms";
import { useFeatures } from "@/components/shell/Features";
import { ThreadParts } from "./ThreadParts";
import { countLine, countSummary, formatGate, hashtagCount, IG_CAPTION_MAX, leaveSaveRequest, shapeOk, slideCopy, TEXT_PLACES_LINE, textCounts, textDraftBody, tightestCount, xLocked } from "./format-gate";
import type { AccountView, MediaView, PostView } from "./types";

/**
 * 1131: the composer for Stories, photo posts and carousels. Separate from the video journey on
 * purpose: no story, hooks or per-platform copy, just the files, the caption (not for a Story) and when.
 * Photos become Instagram-ready JPEGs in the browser; videos use the same upload as the video composer.
 * R1408: a photo or carousel can go to Instagram, Threads, Facebook, LinkedIn and X at once; a Story stays Instagram's.
 * R1425: "text" is the same composer with no file: the words, the four places that take them, a counter per place.
 */
export type { SlideFormat };
type ComposerFormat = Exclude<PostFormat, "video">;

/** R1445: the picks in the "What are you posting?" row; "document" shows while LinkedIn document posts are open. */
type PickFormat = SlideFormat | "document";

interface Slide {
  key: string;
  kind: "image" | "video" | "document";
  name: string;
  preview: string | null;
  poster: string | null;
  media: MediaView | null;
  status: "working" | "done" | "failed";
  progress: number;
  error?: string;
  altText: string;
  mimeType: string;
  size: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  /** R1445: pages in a PDF, once the server has counted them. */
  pages?: number | null;
  file?: File;
  /** How the photo was cropped: for the feed (4:5 to 1.91:1) or as a Story (9:16). */
  fit?: "feed" | "story";
}

/** Arrow keys move through a radio group, which is a single tab stop (the WAI-ARIA radio pattern). */
/** 1133: what actually stopped an upload, so "Try again" isn't a guess. */
function uploadError(e: unknown) {
  if (e instanceof ApiError) return e.message === "Something got in the way." ? `Outlly couldn't save this one (error ${e.status}). Tap Try again.` : e.message;
  console.error("[upload]", e);
  const msg = e instanceof Error ? e.message : "";
  if (/fetch|network|load failed/i.test(msg)) return "Couldn't reach Outlly. Check your connection, then tap Try again.";
  const name = e instanceof Error && e.name && e.name !== "Error" ? ` (${e.name})` : "";
  return `This browser couldn't prepare this file${name}. Tap Try again, or save it as a JPEG first.`;
}

const handle = (u: string) => fmtHandle(u);

function radioKeys<V>(values: readonly V[], current: V, set: (v: V) => void) {
  return (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    set(values[(values.indexOf(current) + step + values.length) % values.length]);
    const group = e.currentTarget;
    requestAnimationFrame(() => group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
  };
}

interface Props {
  accounts: AccountView[];
  /** 1133: every Instagram account this person can post to, so one with two connected can pick. */
  choices?: AccountView[];
  initialPost: PostView | null;
  initialFormat: ComposerFormat;
  tz: string;
  connected: string | null;
  /** R1373: a file picked from the media library to start a new post from (already uploaded). */
  initialMedia?: MediaView | null;
  /** The plan's name when it has no X (Free): X shows locked, as on Billing, and is never sent. */
  noX?: string | null;
}

const LIVE = ["publishing", "published", "partial", "failed"];
const VIDEO_ACCEPT = "video/mp4,video/quicktime,.mp4,.mov";
const DOC_ACCEPT = "application/pdf,.pdf";
const docName = (n: string) => n.replace(/\.pdf$/i, "");
let seq = 0;
const newKey = () => `s${Date.now().toString(36)}${(seq++).toString(36)}`;

const ABOUT: Record<PickFormat, { icon: typeof Smartphone; line: string }> = {
  story: { icon: Smartphone, line: "One photo or video, full screen, for 24 hours" },
  photo: { icon: ImageIcon, line: "One picture in your feed" },
  carousel: { icon: GalleryHorizontalEnd, line: `2 to ${MAX_SLIDES} photos and videos to swipe` },
  document: { icon: FileText, line: "A PDF for LinkedIn, up to 300 pages" },
};

function fromMedia(m: MediaView, altText?: string | null): Slide {
  return {
    key: newKey(), kind: m.kind, name: m.filename ?? "file", preview: m.url, poster: m.thumbnailUrl, media: m, status: "done", progress: 1,
    altText: altText ?? "", mimeType: m.mimeType, size: m.size, width: m.width, height: m.height, duration: m.duration, pages: m.pages,
  };
}

export function FormatComposer({ accounts, choices, initialPost, initialFormat, tz, connected, initialMedia, noX = null }: Props) {
  const toast = useToast();
  // The page hands over the account this post goes out on (pinned, else the picked profile). With two or more
  // Instagram accounts connected, the creator picks one here and the post is pinned to it when saved.
  const first = accounts.find((a) => a.platform === "instagram") ?? null;
  const own = (choices ?? []).filter((a) => a.platform === "instagram");
  const options = own.length ? own : first ? [first] : [];
  const many = options.length > 1;
  const [igId, setIgId] = useState<string | null>(first?.id ?? options[0]?.id ?? null);
  const ig = options.find((a) => a.id === igId) ?? first;
  // X keeps the hashtags inside its text (it has no hashtags field), so its saved copy is read last.
  const target = initialPost?.targets.find((t) => t.platform === "instagram") ?? initialPost?.targets.find((t) => t.platform !== "x") ?? initialPost?.targets[0];

  const [format, setFormat] = useState<ComposerFormat>(() => (initialPost && initialPost.format !== "video" ? (initialPost.format as ComposerFormat) : initialFormat));
  const isText = format === "text";
  const lockedX = (p: Platform) => xLocked(p, noX);
  // R1408: where it goes. A saved post keeps its places; a new one starts on Instagram when it is connected, else
  // the first connected account that takes the format. Coming back from connecting an account switches it on.
  const live = useLivePlatforms();
  const accountFor = (p: Platform) => (p === "instagram" ? ig : (accounts.find((a) => a.platform === p) ?? null));
  const [dest, setDest] = useState<Platform[]>(() => {
    const back = connected && isPlatform(connected) ? [connected] : [];
    if (initialPost?.targets.length) return PLATFORMS.filter((p) => initialPost.targets.some((t) => t.platform === p) || back.includes(p));
    const ready = (p: Platform) => (p === "instagram" ? options.some((a) => a.status === "connected") : accounts.some((a) => a.platform === p && a.status === "connected"));
    const open = platformsFor(format, live).filter((p) => !lockedX(p));
    const start = format === "text" || format === "document" ? (open.find(ready) ?? open[0] ?? (format === "text" ? "threads" : "linkedin")) : ready("instagram") ? "instagram" : (open.find(ready) ?? "instagram");
    return PLATFORMS.filter((p) => p === start || back.includes(p));
  });
  // Only places the studio offers right now (an admin can switch a platform off); a saved post keeps its own.
  const places = platformsFor(format, PLATFORMS).filter((p) => live.includes(p) || !!initialPost?.targets.some((t) => t.platform === p));
  // A Story is Instagram's and a document LinkedIn's: the one place that takes it.
  const on = format === "story" ? (["instagram"] as Platform[]) : format === "document" ? places.filter((p) => !lockedX(p)) : dest.filter((p) => places.includes(p) && !lockedX(p));
  const toggle = (p: Platform) => setDest((d) => (d.includes(p) ? d.filter((x) => x !== p) : PLATFORMS.filter((x) => x === p || d.includes(x))));
  const igOn = on.includes("instagram");
  const [slides, setSlides] = useState<Slide[]>(() => (initialPost?.items?.length ? initialPost.items.map((i) => fromMedia(i, i.altText)) : initialPost?.media && initialPost.media.kind !== "none" ? [fromMedia(initialPost.media)] : initialMedia ? [fromMedia(initialMedia)] : []));
  // R1373: the library's ?media= is used once; a reload should not add the file to a post that has moved on.
  useEffect(() => {
    if (initialMedia && !initialPost) window.history.replaceState(null, "", `/create?format=${encodeURIComponent(initialFormat)}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [picked, setPicked] = useState(0);
  const [caption, setCaption] = useState(target?.caption ?? "");
  const [hashtags, setHashtags] = useState(target?.hashtags ?? "");
  // R1445: the title LinkedIn shows on a document (empty = the file's name).
  const [docTitle, setDocTitle] = useState(initialPost?.format === "document" ? (initialPost.targets.find((t) => t.platform === "linkedin")?.title ?? "") : "");
  // R1425/R1434: X and Threads take a first reply on a text post, as they do on a video.
  const [firstComment, setFirstComment] = useState(initialPost?.targets.find((t) => firstCommentIsReply(t.platform) && t.firstComment)?.firstComment ?? "");
  // R1438: a text post's Threads topic and link card.
  const [threadsOpts, setThreadsOpts] = useState<Record<string, unknown> | undefined>(initialPost?.targets.find((t) => t.platform === "threads")?.options ?? undefined);
  // R1446: a text post's Threads thread after the first reply (unset until there is one, so a save keeps the stored one).
  const [thread, setThread] = useState<string[] | undefined>(() => {
    const t = initialPost?.targets.find((x) => x.platform === "threads")?.thread;
    return t?.length ? t : undefined;
  });
  const { threadChains, linkedinPdf } = useFeatures();
  const aborts = useRef(new Map<string, AbortController>());
  const jobs = useRef(new Map<string, string>());
  // Local previews (object URLs), let go of when the page closes.
  const urls = useRef(new Set<string>());
  const keep = useCallback((u: string) => (urls.current.add(u), u), []);
  // Slides counted as they are added, so two drops in one moment can't go past 20 between renders.
  const count = useRef(slides.length);
  count.current = slides.length;
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const postIdRef = useRef<string | null>(initialPost?.id ?? null);
  const [saved, setSaved] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  // R1425: one key for a new text draft, sent with every save until the server gives it an id.
  const draftKey = useRef(`k_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`);

  // R1499: a draft with a saved time ahead opens on Schedule at that time (lib/calendar/booking.ts).
  const [mode, setMode] = useState<"now" | "schedule">(() => openingMode(initialPost));
  const [when, setWhen] = useState<Date>(() => (initialPost?.scheduledAt ? new Date(initialPost.scheduledAt) : defaultSchedule(tz)));
  // R1431: the time Next queue slot handed over; while `when` still matches it, the launch asks the server to queue it.
  const [queuePick, setQueuePick] = useState<number | null>(null);
  const pickQueue = useCallback((d: Date) => {
    setWhen(d);
    setQueuePick(d.getTime());
  }, []);
  const [picking, setPicking] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [phase, setPhase] = useState<"edit" | "publishing" | "scheduled">(initialPost && LIVE.includes(initialPost.status) ? "publishing" : "edit");
  const [livePost, setLivePost] = useState<PostView | null>(initialPost && LIVE.includes(initialPost.status) ? initialPost : null);
  const [scheduledFor, setScheduledFor] = useState<string | null>(null);
  const [scheduledPost, setScheduledPost] = useState<PostView | null>(null);

  useEffect(() => {
    if (connected && isPlatform(connected)) toast(`${PLATFORM_META[connected].name} is connected.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving the page stops any upload still going and frees the previews.
  useEffect(() => {
    const running = aborts.current;
    const made = urls.current;
    return () => {
      for (const c of running.values()) c.abort();
      for (const u of made) URL.revokeObjectURL(u);
    };
  }, []);

  // R1596: a removed or replaced file is dropped for good; leaving the page above only pauses its upload.
  const drop = useCallback((key: string) => {
    const id = jobs.current.get(key);
    if (id) void uploads().cancel(id);
    jobs.current.delete(key);
    aborts.current.get(key)?.abort();
    aborts.current.delete(key);
  }, []);
  const dropAll = useCallback(() => {
    for (const key of [...aborts.current.keys()]) drop(key);
  }, [drop]);

  const patch = useCallback((key: string, p: Partial<Slide>) => setSlides((xs) => xs.map((s) => (s.key === key ? { ...s, ...p } : s))), []);

  /* ================= files ================= */
  const run = useCallback(
    async (s: Slide, file: File, fit: "feed" | "story") => {
      const ctrl = new AbortController();
      aborts.current.set(s.key, ctrl);
      patch(s.key, { status: "working", progress: 0, error: undefined, file });
      try {
        if (s.kind === "document") {
          const pdf = new File([file], file.name, { type: DOC_MIME });
          const r = await uploadWithProgress<{ media: MediaView }>(`/api/media?name=${encodeURIComponent(file.name)}`, pdf, (p) => patch(s.key, { progress: p }), ctrl.signal);
          if (ctrl.signal.aborted) return;
          patch(s.key, { media: r.media, status: "done", progress: 1, mimeType: r.media.mimeType, size: r.media.size, pages: r.media.pages });
        } else if (s.kind === "image") {
          const r = await uploadPhoto(file, fit, ctrl.signal);
          if (ctrl.signal.aborted) return;
          keep(r.preview);
          patch(s.key, { media: r.media, status: "done", progress: 1, preview: r.preview, poster: r.preview, mimeType: "image/jpeg", size: r.media.size, width: r.width, height: r.height, fit });
        } else {
          const r = await uploadVideo<MediaView>(file, (p) => patch(s.key, { progress: p }), ctrl.signal, { source: "format", onJob: (id) => jobs.current.set(s.key, id) });
          if (ctrl.signal.aborted) return;
          let m = r.media;
          // The browser measured it while it uploaded: store the size and length, and a poster frame.
          const local = await readVideo(s.preview!).catch(() => null);
          if (local) {
            m = (await api<{ media: MediaView }>(`/api/media/${m.id}`, { method: "PATCH", json: { duration: local.duration || undefined, width: local.width || undefined, height: local.height || undefined } }).catch(() => ({ media: m }))).media;
            if (local.poster) m = (await api<{ media: MediaView }>(`/api/media/${m.id}/thumbnail`, { method: "PUT", body: local.poster, headers: { "content-type": "image/jpeg" } }).catch(() => ({ media: m }))).media;
          }
          patch(s.key, { media: m, status: "done", progress: 1, size: m.size, width: m.width ?? local?.width ?? null, height: m.height ?? local?.height ?? null, duration: m.duration ?? local?.duration ?? null, ...(m.thumbnailUrl ? { poster: m.thumbnailUrl } : {}) });
        }
      } catch (e) {
        if (ctrl.signal.aborted) return;
        patch(s.key, { status: "failed", error: uploadError(e) });
      } finally {
        if (aborts.current.get(s.key) === ctrl) {
          aborts.current.delete(s.key);
          jobs.current.delete(s.key);
        }
      }
    },
    [patch, keep],
  );

  const add = useCallback(
    (list: FileList | File[]) => {
      let files = Array.from(list);
      if (!files.length) return;
      // R1445: a document is one PDF; a new pick replaces it.
      if (format === "document") {
        const f = files[0];
        if (!isPdfFile(f)) return void toast("PDF only for now.", "error");
        if (f.size > MAX_DOC_BYTES) return void toast("Outlly takes PDFs up to 40 MB for now.", "error");
        dropAll();
        const s: Slide = { key: newKey(), kind: "document", name: f.name, preview: null, poster: null, media: null, status: "working", progress: 0, altText: "", mimeType: DOC_MIME, size: f.size, width: null, height: null, duration: null, pages: null, file: f };
        count.current = 1;
        setSlides([s]);
        setPicked(0);
        void run(s, f, "feed");
        return;
      }
      const bad: string[] = [];
      files = files.filter((f) => {
        if (looksLikePhoto(f)) return true;
        if (format === "photo") return void bad.push("A photo post is one picture. Pick Story or Carousel for a video.");
        const why = validateVideoFile(f);
        if (why) return void bad.push(why);
        return true;
      });
      if (bad.length) toast(bad[0], "error");
      if (!files.length) return;
      const fit = format === "story" ? "story" : "feed";
      const room = format === "carousel" ? MAX_SLIDES - count.current : 1;
      if (format === "carousel" && files.length > room) toast(room > 0 ? `A carousel takes up to ${MAX_SLIDES}. Added the first ${room}.` : `A carousel takes up to ${MAX_SLIDES} slides.`, "info");
      files = files.slice(0, Math.max(0, room));
      if (!files.length) return;
      count.current = format === "carousel" ? count.current + files.length : files.length;
      const fresh: Slide[] = files.map((f) => {
        const image = looksLikePhoto(f);
        const preview = image ? null : keep(URL.createObjectURL(f));
        return { key: newKey(), kind: image ? "image" : "video", name: f.name, preview, poster: null, media: null, status: "working", progress: 0, altText: "", mimeType: image ? "image/jpeg" : f.type || "video/mp4", size: f.size, width: null, height: null, duration: null, file: f };
      });
      if (format === "carousel") setSlides((xs) => [...xs, ...fresh]);
      else {
        // One-file posts: a new pick replaces the old one.
        dropAll();
        setSlides(fresh);
        setPicked(0);
      }
      for (const s of fresh) {
        if (s.kind === "video" && s.preview)
          void readVideo(s.preview).then((m) => patch(s.key, { width: m.width, height: m.height, duration: m.duration, poster: m.poster ? keep(URL.createObjectURL(m.poster)) : null })).catch(() => {});
      }
      // One at a time: phones stay responsive and the plan's storage check sees each file in turn.
      void fresh.reduce((p, s) => p.then(() => run(s, s.file!, fit)), Promise.resolve());
    },
    [format, toast, run, patch, keep, dropAll],
  );

  /** Photos are cropped for where they go, so moving between Story and the feed redoes the ones we still have the file for. */
  const switchFormat = (f: ComposerFormat) => {
    if (f === format) return;
    setFormat(f);
    // R1445: a PDF is only a document, and a document only a PDF, so moving in or out of it starts the files again.
    if ((f === "document") !== (format === "document")) {
      dropAll();
      setSlides([]);
      setPicked(0);
      return;
    }
    const fit = f === "story" ? "story" : "feed";
    const redo = slides.filter((s) => s.kind === "image" && s.file && s.fit && s.fit !== fit && s.status !== "working");
    void redo.reduce((p, s) => p.then(() => run(s, s.file!, fit)), Promise.resolve());
  };

  const retry = (s: Slide) => s.file && void run(s, s.file, format === "story" ? "story" : "feed");
  const remove = (key: string) => {
    drop(key);
    setSlides((xs) => xs.filter((s) => s.key !== key));
    setPicked((i) => Math.max(0, Math.min(i, slides.length - 2)));
  };
  const move = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= slides.length) return;
    setSlides((xs) => {
      const next = [...xs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
    setPicked(j);
  };

  const uploading = slides.some((s) => s.status === "working");
  useEffect(() => {
    if (!uploading) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);

  /* ================= checks ================= */
  const readyKey = on.map((p) => `${p}:${accountFor(p)?.status === "connected" ? 1 : 0}`).join(",");
  const gate = useMemo(
    () => formatGate(format, slides, { caption, hashtags, firstComment, threads: threadsOpts, thread }, readyKey ? readyKey.split(",").map((x) => ({ platform: x.split(":")[0] as Platform, connected: x.endsWith(":1") })) : []),
    [format, slides, caption, hashtags, firstComment, threadsOpts, thread, readyKey],
  );
  const done = useMemo(() => slides.filter((s) => s.media && s.status === "done"), [slides]);
  const savable = isText ? !!caption.trim() : shapeOk(format, done.length) && done.length === slides.length;
  // What is on screen, to save as you go once the files are up and the post has its shape (a text post: its words).
  const fingerprint = JSON.stringify([format, done.map((s) => [s.media!.id, s.altText]), caption, hashtags, isText ? firstComment : null, isText ? threadsOpts ?? null : null, isText ? thread ?? null : null, many ? ig?.id : null, on, format === "document" ? docTitle : null]);
  // The last copy autosave tried, and the last one the server really has (R1425: a failed save is not "saved").
  const lastSaved = useRef<string | null>(initialPost ? fingerprint : null);
  const stored = useRef<string | null>(initialPost ? fingerprint : null);

  /* ================= saving ================= */
  const save = useCallback(
    (opts?: { force?: boolean; strict?: boolean }) => {
      const go = async () => {
        if (!savable) {
          if (!opts?.force) return postIdRef.current;
          const why = uploading ? "Still uploading. Save again in a moment." : (gate.errors[0] ?? (isText ? "Write your post first." : "Add your photos or videos first."));
          if (opts.strict) throw new ApiError(400, why);
          toast(why, "error");
          return postIdRef.current;
        }
        // R1425: a text draft saves only to places the creator can see ticked.
        if (isText && !on.length) {
          const why = "Pick at least one place to post this.";
          if (opts?.strict) throw new ApiError(400, why);
          if (opts?.force) toast(why, "error");
          return postIdRef.current;
        }
        setSaved("saving");
        try {
          const items = done.map((s) => ({ mediaId: s.media!.id, altText: s.kind === "image" ? s.altText.trim() || null : null }));
          const words = takesCaption(format) ? caption.trim() : "";
          const tags = takesCaption(format) ? hashtags.trim() : "";
          // A place with no account yet is left off the saved post (a workspace member can't save one); it is
          // added once its account is connected. With none at all, the post is still saved as before.
          const withAccount = on.filter((p) => accountFor(p));
          const to = withAccount.length ? withAccount : on.length ? on : (["instagram"] as Platform[]);
          const r = await api<{ post: PostView }>("/api/posts", {
            method: "POST",
            json: isText ? textDraftBody(postIdRef.current, draftKey.current, { caption, hashtags, firstComment, threads: threadsOpts, thread }, to) : {
              postId: postIdRef.current ?? undefined,
              mediaId: items[0].mediaId,
              title: (words.split("\n")[0] || (to.length === 1 ? `${PLATFORM_META[to[0]].name} ${FORMAT_LABEL[format].toLowerCase()}` : `${FORMAT_LABEL[format]} post`)).slice(0, 120),
              format,
              items,
              targets: to.map((p) => ({
                platform: p,
                ...(p === "instagram" && many && ig ? { accountId: ig.id } : {}),
                caption: (p === "x" ? slideCopy({ caption: words, hashtags: tags }) : words) || null,
                hashtags: p === "x" ? null : tags || null,
                ...(format === "document" ? { title: docTitle.trim() || null } : {}),
              })),
            },
          });
          if (!postIdRef.current) {
            postIdRef.current = r.post.id;
            window.history.replaceState(null, "", `/create?post=${r.post.id}`);
          }
          stored.current = fingerprint;
          setSaved("saved");
          setSavedAt(new Date().toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }));
          return r.post.id;
        } catch (e) {
          // Not saved: autosave may try this copy again (on the next keystroke, or when the connection is back).
          if (lastSaved.current === fingerprint) lastSaved.current = null;
          setSaved("error");
          if (opts?.strict) throw e;
          if (opts?.force) toast(e instanceof ApiError ? `Couldn't save the draft. ${e.message}` : "Couldn't save the draft. Check your connection and try again.", "error");
          return postIdRef.current;
        }
      };
      const next = chain.current.then(go, go);
      chain.current = next;
      return next as Promise<string | null>;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [savable, uploading, gate.errors, done, format, caption, hashtags, docTitle, firstComment, threadsOpts, thread, toast, many, ig, on.join(","), places.join(","), fingerprint],
  );

  // R1425: a text post's words live only in this tab until the server has them. A failed save tries again when the
  // connection comes back, and leaving the page warns while the words on screen are not saved.
  const [netBack, setNetBack] = useState(0);
  useEffect(() => {
    if (!isText) return;
    const back = () => setNetBack((n) => n + 1);
    window.addEventListener("online", back);
    return () => window.removeEventListener("online", back);
  }, [isText]);
  const unsaved = isText && !!caption.trim() && stored.current !== fingerprint;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);
  // An in-app link unmounts the composer without beforeunload: the words not saved yet go out with keepalive, after
  // any save still running (so it never lands under an older copy). No state and no toast: the page is gone.
  const leaveSave = useRef<(() => void) | null>(null);
  leaveSave.current = (() => {
    if (!isText || phase !== "edit") return null;
    const withAccount = on.filter((p) => accountFor(p));
    const to = withAccount.length ? withAccount : on;
    const copy = { caption, hashtags, firstComment, threads: threadsOpts, thread };
    const shown = fingerprint;
    return () => {
      const send = () => {
        const r = leaveSaveRequest({ postId: postIdRef.current, clientKey: draftKey.current, copy, to, dirty: stored.current !== shown });
        if (r) void fetch(r.url, r.init).catch(() => {});
      };
      void chain.current.then(send, send);
    };
  })();
  useEffect(() => () => leaveSave.current?.(), []);

  useEffect(() => {
    if (phase !== "edit" || !savable || (isText && !on.length) || lastSaved.current === fingerprint) return;
    const t = setTimeout(() => {
      lastSaved.current = fingerprint;
      void save();
    }, 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fingerprint, savable, phase, save, netBack]);

  // R1425: Photo and Video have no first reply, so leaving a text post that has one asks first, and so does leaving
  // words that cannot be saved (no place ticked). Words not saved yet are saved before the page changes.
  const router = useRouter();
  const [leaving, setLeaving] = useState<{ kind: PostKind; href: string } | null>(null);
  const leaveTo = async (href: string) => {
    if (unsaved && on.length) {
      await save({ force: true });
      if (stored.current !== fingerprint) return setLeaving(null);
    }
    router.push(href);
  };
  const pickKind = (kind: PostKind, href: string) => {
    if (!isText || kind === "text") return true;
    if (firstComment.trim() || thread?.some((x) => x.trim()) || (unsaved && !on.length)) {
      setLeaving({ kind, href });
      return false;
    }
    if (!unsaved) return true;
    void leaveTo(href);
    return false;
  };

  /* ================= assistant ================= */
  // 1133: once the photos are up, the Outlly assistant looks at them (and reads any words in them) and writes the
  // caption, hashtags and a description for each photo. On its own it only fills what is still empty;
  // "Write again" replaces the caption and hashtags, and any description it wrote before.
  const [ai, setAi] = useState<"idle" | "reading" | "done">("idle");
  const aiSeen = useRef(new Set<string>(slides.map((s) => s.media?.id).filter((x): x is string => !!x)));
  const aiAlt = useRef(new Map<string, string>());
  const aiCtrl = useRef<AbortController | null>(null);
  useEffect(() => () => aiCtrl.current?.abort(), []);
  const photoIds = done.filter((s) => s.kind === "image").map((s) => s.media!.id);
  const photoKey = photoIds.join(",");
  const canWrite = takesCaption(format) && photoIds.length > 0;

  // R1408: the assistant writes to the tightest caption limit of the places it goes (X 280, hashtags included).
  const aiMax = on.length ? Math.min(...on.map(limitOf)) : IG_CAPTION_MAX;
  const writeWithAi = useCallback(
    async (auto: boolean) => {
      const ids = photoKey ? photoKey.split(",") : [];
      if (!ids.length || (format !== "photo" && format !== "carousel")) return;
      aiCtrl.current?.abort();
      const ctrl = new AbortController();
      aiCtrl.current = ctrl;
      for (const id of ids) aiSeen.current.add(id);
      setAi("reading");
      try {
        const r = await api<{ caption?: string; hashtags?: string; slides?: { mediaId: string; altText: string }[]; skipped?: string }>("/api/ai/photo-caption", {
          method: "POST",
          json: { mediaIds: ids, format, auto, maxChars: aiMax },
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        if (r.skipped || !r.caption) return setAi("idle");
        setCaption((c) => (auto && c.trim() ? c : r.caption!));
        setHashtags((h) => (auto && h.trim() ? h : r.hashtags ?? h));
        const alts = new Map((r.slides ?? []).filter((x) => x.altText).map((x) => [x.mediaId, x.altText]));
        setSlides((xs) =>
          xs.map((s) => {
            const id = s.media?.id;
            const alt = id ? alts.get(id) : undefined;
            if (!id || !alt || s.kind !== "image") return s;
            const mine = s.altText.trim() && s.altText !== aiAlt.current.get(id);
            if (mine) return s;
            aiAlt.current.set(id, alt);
            return { ...s, altText: alt };
          }),
        );
        setAi("done");
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setAi("idle");
        if (!auto) toast(e instanceof ApiError ? e.message : "The assistant couldn't reach your photos. Try again.", "error");
      } finally {
        if (aiCtrl.current === ctrl) aiCtrl.current = null;
      }
    },
    [photoKey, format, aiMax, toast],
  );

  /* R1425: the assistant on a text post works from the creator's words only: tighten them, or rewrite them, to fit
     every place it goes. The words are read-only while it works, so nothing typed is overwritten. Undo puts their
     own words back, and goes away as soon as they edit, so it can never wipe a later edit. */
  const [textAi, setTextAi] = useState<"idle" | "tighten" | "rewrite">("idle");
  const [undoText, setUndoText] = useState<string | null>(null);
  const [aiNote, setAiNote] = useState("");
  const undoRef = useRef<HTMLButtonElement>(null);
  const wordsRef = useRef<HTMLTextAreaElement>(null);
  const textAiOff = !caption.trim() || !on.length || textAi !== "idle";
  const rewriteText = async (mode: "tighten" | "rewrite") => {
    if (textAiOff) return;
    aiCtrl.current?.abort();
    const ctrl = new AbortController();
    aiCtrl.current = ctrl;
    const before = caption;
    setTextAi(mode);
    setAiNote("");
    try {
      const r = await api<{ text: string }>("/api/ai/text-rewrite", { method: "POST", json: { text: before, hashtags, platforms: on, mode }, signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      setUndoText(before);
      setCaption(r.text);
      setAiNote(mode === "tighten" ? "Tightened. Undo is available." : "Rewritten. Undo is available.");
      requestAnimationFrame(() => undoRef.current?.focus());
    } catch (e) {
      if (ctrl.signal.aborted) return;
      setAiNote(e instanceof ApiError ? e.message : "The assistant couldn't be reached. Check your connection and try again.");
    } finally {
      if (aiCtrl.current === ctrl) aiCtrl.current = null;
      setTextAi("idle");
    }
  };
  const editWords = (v: string) => {
    setCaption(v);
    if (undoText !== null) setUndoText(null);
    if (aiNote) setAiNote("");
  };
  const undoRewrite = () => {
    if (undoText === null) return;
    setCaption(undoText);
    setUndoText(null);
    setAiNote("");
    requestAnimationFrame(() => wordsRef.current?.focus());
  };

  // R1425: the counter, per place, counted the way each place counts. A screen reader hears the tightest one
  // once typing pauses, not on every key.
  const counts = useMemo(() => (isText ? textCounts({ caption, hashtags }, on) : []), [isText, caption, hashtags, on.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const tight = tightestCount(counts);
  const spokenNow = tight ? countSummary(tight) : "";
  const [spoken, setSpoken] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setSpoken(spokenNow), 900);
    return () => clearTimeout(t);
  }, [spokenNow]);

  // On its own once uploads settle, for photos it hasn't seen yet.
  useEffect(() => {
    if (phase !== "edit" || uploading || !canWrite) return;
    if (!photoKey.split(",").some((id) => !aiSeen.current.has(id))) return;
    const t = setTimeout(() => void writeWithAi(true), 500);
    return () => clearTimeout(t);
  }, [photoKey, uploading, phase, canWrite, writeWithAi]);

  const connect = async (p: Platform) => {
    const id = savable ? await save({ force: true }) : postIdRef.current;
    // The way back carries no "connected": the callback adds it once the account is really saved. Sent here as
    // well it arrived twice, read as a list, and the place just connected came back switched off.
    window.location.href = `/api/accounts/${p}/connect?returnTo=${encodeURIComponent(id ? `/create?post=${id}` : `/create?format=${format}`)}`;
  };

  /** R1589: Schedule met the creator's posting limit on that day: the next free day, or that day anyway. */
  const [dayFull, setDayFull] = useState<RoomConflict | null>(null);
  const launch = async (o: { allowConflicts?: boolean } = {}) => {
    if (mode === "now") primeGroove();
    // R1503: a launch that goes through turns to its next screen behind the Sweep (Liquid Glass only).
    const turn = beginTurn();
    setLaunching(true);
    setLaunchError(null);
    try {
      if (isText && on.includes("threads") && optionProblems("threads", threadsOpts).length) {
        focusOptionProblem("threads");
        throw new ApiError(400, optionProblems("threads", threadsOpts)[0]);
      }
      const id = await save({ force: true, strict: true });
      if (!id) throw new ApiError(400, isText ? "Write your post first." : "Add your photos or videos first.");
      const queue = mode === "schedule" && pickedFromQueue(queuePick, when);
      const r = await api<{ post: PostView; queue?: QueueBooking }>(`/api/posts/${id}/launch`, { method: "POST", json: { mode, scheduledAt: mode === "schedule" ? when.toISOString() : undefined, confirmed: true, ...(queue ? { queue: true } : {}), ...(o.allowConflicts ? { allowConflicts: true } : {}) } });
      track(mode === "schedule" ? "post_scheduled" : "post_published", { kind: "format" });
      if (r.queue?.moved) toast(queueMovedLine(r.queue), "info");
      await turn(() => {
        if (mode === "now") {
          setLivePost(r.post);
          setPhase("publishing");
        } else {
          setScheduledFor(r.post.scheduledAt ?? when.toISOString());
          setScheduledPost(r.post);
          setPhase("scheduled");
        }
        window.scrollTo({ top: 0 });
      });
    } catch (e) {
      const full = mode === "schedule" ? roomConflictOf(e) : null;
      if (full) return setDayFull(full);
      setLaunchError(e instanceof ApiError ? e.message : "Something got in the way. Let's try again.");
    } finally {
      setLaunching(false);
    }
  };

  const another = () => window.location.assign(`/create?format=${format}`);
  const cover = slides[0]?.poster ?? slides[0]?.preview ?? null;

  if (phase !== "edit") {
    return (
      <div className="relative overflow-hidden px-[var(--frame-gutter)] py-12 lg:min-h-dvh">
        <div className="page-frame relative px-0">
          {phase === "publishing" && livePost ? <PublishingView initial={livePost} onAnother={another} /> : <ScheduledView post={scheduledPost} when={scheduledFor ?? when.toISOString()} tz={tz} poster={cover} onAnother={another} />}
        </div>
      </div>
    );
  }

  const accept = format === "document" ? DOC_ACCEPT : format === "photo" ? PHOTO_ACCEPT : `${PHOTO_ACCEPT},${VIDEO_ACCEPT}`;
  // R1445: "Document" joins the row while LinkedIn document posts are open and LinkedIn is offered (or this is one).
  const picks: readonly PickFormat[] = linkedinPdf && (live.includes("linkedin") || format === "document") ? [...SLIDE_FORMATS, "document"] : SLIDE_FORMATS;
  const selIndex = Math.min(picked, slides.length - 1);
  const sel = slides[selIndex];
  // Instagram crops every carousel slide to the first one's shape: the strip shows that crop.
  const r0 = slides[0]?.width && slides[0]?.height ? slides[0].width / slides[0].height : 4 / 5;
  const stripRatio = Math.min(FEED_MAX_RATIO, Math.max(FEED_MIN_RATIO, r0));
  const label = isText ? "text post" : FORMAT_LABEL[format].toLowerCase();
  const full = slides.length >= MAX_SLIDES;
  const pick = () => fileInput.current?.click();
  const text = slideCopy({ caption, hashtags });
  // The place with the least room left (X 280, Threads 500 with emoji counted as bytes, Instagram 2200...).
  const room = (p: Platform) => limitOf(p) - platformLength(p, text);
  const capBy = on.reduce<Platform | null>((a, p) => (a && room(a) <= room(p) ? a : p), null);
  const capMax = capBy ? limitOf(capBy) : IG_CAPTION_MAX;
  const total = capBy ? platformLength(capBy, text) : text.length;
  const slideMax = on.length ? Math.min(...on.map(carouselMaxFor)) : MAX_SLIDES;
  const photosOnly = format === "carousel" && on.some((p) => !carouselTakesVideo(p));
  const where = on.length === 1 ? PLATFORM_META[on[0]].name : on.length ? "your accounts" : "";
  const replyOn = on.filter(firstCommentIsReply);
  const replyRoom = (p: Platform) => (FIRST_COMMENT_LIMIT[p] ?? 0) - platformLength(p, firstComment.trim());
  const replyBy = replyOn.reduce<Platform | null>((a, p) => (a && replyRoom(a) <= replyRoom(p) ? a : p), null);

  return (
    <div className="relative px-4 pb-16 pt-6 sm:px-8 lg:pt-10">
      <div className={cn("mx-auto w-full max-w-3xl", createFont.variable)}>
        {!initialPost && <PostKindSwitch value={isText ? "text" : "photo"} className="mb-7" onPick={pickKind} />}
        <p className="step-pill mx-auto mb-5 w-fit">
          {on.map((p) => <PlatformOrb key={p} platform={p} size={18} />)}
          {on.length === 1 ? PLATFORM_META[on[0]].name : on.length ? `${on.length} places` : "Pick where it goes"}
        </p>
        <h1 className="create-title st-title font-create text-balance text-center">
          {isText ? "Write a" : "Post a"}{" "}
          <span className="create-title-accent">
            <span className="accent-serif energy-text">{label}</span>
          </span>
        </h1>

        {isText ? (
          <p className="mt-3 text-center text-sm text-muted-foreground">{TEXT_PLACES_LINE}</p>
        ) : (
        <>
        <div role="radiogroup" aria-label="What are you posting?" onKeyDown={radioKeys(picks, format as PickFormat, switchFormat)} className={cn("mx-auto mt-8 grid max-w-xl gap-2 rounded-[22px] bg-secondary/60 p-1.5 hairline", picks.length > 3 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3")}>
          {picks.map((f) => {
            const Icon = ABOUT[f].icon;
            const on = format === f;
            return (
              <button key={f} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} onClick={() => switchFormat(f)}
                className={cn("relative flex min-h-[52px] items-center justify-center rounded-[18px] px-2 text-sm font-semibold transition", on ? "text-background" : "text-muted-foreground hover:text-foreground")}>
                {on && <motion.span layoutId="format-pick" className="absolute inset-0 rounded-[18px] bg-foreground" transition={T.glide} />}
                <span className="relative inline-flex items-center gap-1.5"><Icon className="h-4 w-4" aria-hidden="true" />{FORMAT_LABEL[f]}</span>
              </button>
            );
          })}
        </div>
        <p className="mt-3 text-center text-sm text-muted-foreground">{ABOUT[format as PickFormat].line}</p>

        <input ref={fileInput} type="file" className="sr-only" tabIndex={-1} aria-hidden="true" accept={accept} multiple={format === "carousel"}
          onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ""; }} />

        <section aria-label="Your files" className="mt-8">
          {slides.length === 0 ? (
            <>
            <button type="button" onClick={pick}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); setDragging(false); add(e.dataTransfer.files); }}
              className={cn("glass flex w-full flex-col items-center justify-center gap-3 rounded-[28px] px-6 py-14 text-center transition hairline", dragging && "ring-2 ring-lime")}>
              <span className="grid h-14 w-14 place-items-center rounded-2xl bg-secondary">{format === "document" ? <FileText className="h-6 w-6" aria-hidden="true" /> : <ImagePlus className="h-6 w-6" aria-hidden="true" />}</span>
              <span className="text-lg font-semibold">{format === "document" ? "Pick a PDF" : format === "photo" ? "Pick a photo" : format === "story" ? "Pick a photo or video" : "Pick your photos and videos"}</span>
              <span className="max-w-sm text-sm text-muted-foreground">
                {format === "document"
                  ? "Up to 40 MB and 300 pages. LinkedIn shows it as pages to swipe through."
                  : format === "photo"
                  ? "JPEG, PNG or WebP. We crop it to between 4:5 tall and 1.91:1 wide, so it shows in full in the feed."
                  : format === "story"
                    ? "Tall 9:16 looks best. Videos up to 60 seconds."
                    : `Up to ${slideMax}${slideMax < MAX_SLIDES ? ` with ${PLATFORM_META[on.find((p) => carouselMaxFor(p) === slideMax)!].name} on` : ""}.${photosOnly ? " Photos only for " + on.filter((p) => !carouselTakesVideo(p)).map((p) => PLATFORM_META[p].name).join(", ") + "." : igOn ? " Every slide takes the shape of the first one." : ""}`}
              </span>
            </button>
            {/* R1461: or from Google Drive or Dropbox (only when their keys are set); lands in add() like a file from here. */}
            <CloudButtons className="mt-4" kinds={format === "document" ? ["pdf"] : format === "photo" || photosOnly ? ["image"] : ["image", "video"]} multiple={format === "carousel"} room={format === "carousel" ? MAX_SLIDES - slides.length : 1} caps={{ pdf: MAX_DOC_BYTES, image: MAX_SOURCE_BYTES, video: null }} onFiles={add} />
            </>
          ) : format === "document" ? (
            <div className="flex flex-col items-center">
              <div className="relative min-h-[148px] w-full max-w-md overflow-hidden rounded-[28px] bg-secondary/60 p-5 hairline">
                <div className="flex items-center gap-4">
                  <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-background/70"><FileText className="h-6 w-6" aria-hidden="true" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold" title={slides[0].name}>{slides[0].name}</span>
                    <span className="block text-sm tabular text-muted-foreground">{[pagesLine(slides[0].pages), fileSize(slides[0].size)].filter(Boolean).join(" \u00b7 ")}</span>
                  </span>
                </div>
                <SlideState s={slides[0]} onRetry={() => retry(slides[0])} />
              </div>
              <div className="mt-3 flex gap-2">
                <Button variant="subtle" onClick={pick}><RefreshCw className="h-4 w-4" aria-hidden="true" /> Replace</Button>
                <Button variant="ghost" onClick={() => remove(slides[0].key)}><X className="h-4 w-4" aria-hidden="true" /> Remove</Button>
              </div>
              <div className="mt-4 w-full max-w-md">
                <label htmlFor="doc-title" className="block text-sm font-medium">
                  Document title <span className="font-normal text-muted-foreground">(optional)</span>
                </label>
                <Input id="doc-title" value={docTitle} maxLength={200} onChange={(e) => setDocTitle(e.target.value)} placeholder={docName(slides[0].name)} className="mt-1.5" />
              </div>
            </div>
          ) : format === "carousel" ? (
            <div>
              <ol className="flex snap-x gap-3 overflow-x-auto pb-3" aria-label="Slides, in order">
                {slides.map((s, i) => (
                  <li key={s.key} className="shrink-0 snap-start">
                    <div className={cn("relative w-36 overflow-hidden rounded-2xl bg-secondary hairline sm:w-44", selIndex === i && "ring-2 ring-foreground")} style={{ aspectRatio: String(stripRatio) }}>
                      <button type="button" className="absolute inset-0" onClick={() => setPicked(i)} aria-pressed={selIndex === i} aria-label={`Slide ${i + 1}: ${s.name}`}>
                        <SlideArt s={s} />
                      </button>
                      <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-xs font-semibold tabular text-white">{i + 1}</span>
                      <SlideState s={s} onRetry={() => retry(s)} />
                    </div>
                    <div className="mt-1.5 flex items-center justify-between">
                      <Button variant="ghost" size="icon" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move slide ${i + 1} earlier`}><ChevronLeft className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" onClick={() => remove(s.key)} aria-label={`Take out slide ${i + 1}`}><X className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" onClick={() => move(i, 1)} disabled={i === slides.length - 1} aria-label={`Move slide ${i + 1} later`}><ChevronRight className="h-4 w-4" /></Button>
                    </div>
                  </li>
                ))}
                {!full && (
                  <li className="shrink-0 snap-start">
                    <button type="button" onClick={pick} className="grid w-36 place-items-center rounded-2xl border-2 border-dashed border-border text-sm font-medium text-muted-foreground transition hover:text-foreground sm:w-44" style={{ aspectRatio: String(stripRatio) }}>
                      <span className="flex flex-col items-center gap-2"><ImagePlus className="h-5 w-5" aria-hidden="true" />Add slides</span>
                    </button>
                  </li>
                )}
              </ol>
              <p className="text-sm text-muted-foreground">{slides.length} of {slideMax} slides{igOn ? ", shown the way Instagram will crop them" : ""}.</p>
              {sel?.kind === "image" && <AltText key={sel.key} value={sel.altText} onChange={(v) => patch(sel.key, { altText: v })} label={`Describe slide ${selIndex + 1} for people who can't see it`} />}
            </div>
          ) : (
            <div className="flex flex-col items-center">
              <div className={cn("relative w-full overflow-hidden rounded-[28px] bg-black hairline", format === "story" ? "max-w-[300px]" : "max-w-md")}
                style={{ aspectRatio: format === "story" ? "9 / 16" : String(slides[0].width && slides[0].height ? slides[0].width / slides[0].height : 4 / 5) }}>
                <SlideArt s={slides[0]} contain={format === "story"} play />
                <SlideState s={slides[0]} onRetry={() => retry(slides[0])} />
              </div>
              <div className="mt-3 flex gap-2">
                <Button variant="subtle" onClick={pick}><RefreshCw className="h-4 w-4" aria-hidden="true" /> Replace</Button>
                <Button variant="ghost" onClick={() => remove(slides[0].key)}><X className="h-4 w-4" aria-hidden="true" /> Remove</Button>
              </div>
              {slides.length > 1 && (
                <p className="mt-2 text-center text-sm text-muted-foreground">
                  A {label} is one file, and this has {slides.length}.{" "}
                  <button type="button" className="inline-flex min-h-[44px] items-center font-medium text-foreground underline underline-offset-4" onClick={() => setSlides((xs) => xs.slice(0, 1))}>Keep only the first</button>
                </p>
              )}
              {format === "photo" && slides[0].kind === "image" && <AltText key={slides[0].key} value={slides[0].altText} onChange={(v) => patch(slides[0].key, { altText: v })} label="Describe the photo for people who can't see it" />}
            </div>
          )}
        </section>
        </>
        )}

        {isText ? (
          <section aria-labelledby="text-title" className="glass mt-8 rounded-[28px] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="text-title" className="text-base font-semibold">
                <label htmlFor="text-words">Your post</label>
              </h2>
              <div className="flex flex-wrap gap-2">
                {/* aria-disabled, not disabled: the pressed button keeps focus while it works. */}
                <Button type="button" variant="subtle" size="md" aria-disabled={textAiOff || undefined} onClick={() => void rewriteText("tighten")} className="aria-disabled:cursor-not-allowed aria-disabled:text-muted-foreground">
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  {textAi === "tighten" ? "Tightening…" : "Tighten"}
                </Button>
                <Button type="button" variant="subtle" size="md" aria-disabled={textAiOff || undefined} onClick={() => void rewriteText("rewrite")} className="aria-disabled:cursor-not-allowed aria-disabled:text-muted-foreground">
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  {textAi === "rewrite" ? "Rewriting…" : "Rewrite"}
                </Button>
              </div>
            </div>
            <p aria-live="polite" className="mt-1 text-xs text-muted-foreground">
              {textAi !== "idle" ? (
                `The Outlly assistant is ${textAi === "tighten" ? "tightening" : "rewriting"} your words. You can read them, and change them again once it's done.`
              ) : undoText !== null ? (
                <>
                  {aiNote}{" "}
                  <button ref={undoRef} type="button" onClick={undoRewrite} className="inline-flex min-h-[44px] items-center font-medium text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    Undo
                  </button>
                </>
              ) : (
                aiNote || null
              )}
            </p>
            <textarea ref={wordsRef} id="text-words" value={caption} onChange={(e) => editWords(e.target.value)} readOnly={textAi !== "idle"} aria-busy={textAi !== "idle"} rows={6} aria-describedby="text-count" aria-invalid={!!tight && tight.left < 0}
              className="mt-3 w-full resize-y rounded-2xl bg-background/60 p-3 text-base leading-relaxed hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            <div id="text-count" className="mt-2">
              {tight && (
                <p className={cn("flex items-center gap-1.5 text-sm font-semibold tabular", tight.left < 0 ? "text-destructive" : "text-foreground")}>
                  {tight.left < 0 && <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />}
                  {PLATFORM_META[tight.platform].name}: {tight.used} / {tight.limit} <span className="font-normal">({countLine(tight)})</span>
                </p>
              )}
              {counts.length > 1 && (
                <ul aria-label="Other places" className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular text-muted-foreground">
                  {counts.filter((c) => c !== tight).map((c) => (
                    <li key={c.platform} className={cn(c.left < 0 && "font-semibold text-destructive")}>
                      {PLATFORM_META[c.platform].name}: {c.used} / {c.limit}{c.left < 0 ? ` (${countLine(c)})` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <p className="sr-only" aria-live="polite">{spoken}</p>
            <label htmlFor="text-tags" className="mt-3 block text-sm font-medium">Hashtags</label>
            <input id="text-tags" value={hashtags} onChange={(e) => setHashtags(e.target.value)} placeholder="#travel #food"
              className="mt-1.5 h-11 w-full rounded-2xl bg-background/60 px-3 text-base hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            {replyBy && (
              <>
                <label htmlFor="text-reply" className="mt-3 block text-sm font-medium">
                  First reply on {replyOn.map((p) => PLATFORM_META[p].name).join(" and ")} <span className="font-normal text-muted-foreground">(optional)</span>
                </label>
                <textarea id="text-reply" value={firstComment} onChange={(e) => setFirstComment(e.target.value)} rows={2} aria-describedby="text-reply-count"
                  className="mt-1.5 w-full resize-y rounded-2xl bg-background/60 p-3 text-base leading-relaxed hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                <p id="text-reply-count" className={cn("mt-1 text-xs tabular", replyRoom(replyBy) < 0 ? "font-semibold text-destructive" : "text-muted-foreground")}>
                  {replyOn.length > 1 ? `${PLATFORM_META[replyBy].name}: ` : ""}{platformLength(replyBy, firstComment.trim())} / {FIRST_COMMENT_LIMIT[replyBy]}. Posted as a reply a few seconds after it goes live.
                </p>
              </>
            )}
            {threadChains && on.includes("threads") && <div className="mt-3"><ThreadParts platform="threads" parts={thread ?? []} firstReply={firstComment} onChange={setThread} /></div>}
            {on.includes("threads") && <div className="mt-3"><TargetOptions platform="threads" options={threadsOpts} onChange={setThreadsOpts} text /></div>}
          </section>
        ) : takesCaption(format) ? (
          <section aria-labelledby="cap-title" className="glass mt-8 rounded-[28px] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="cap-title" className="text-base font-semibold">
                <label htmlFor="ig-caption">Caption</label>
              </h2>
              {format !== "document" && <Button type="button" variant="subtle" size="md" disabled={!canWrite || ai === "reading"} onClick={() => void writeWithAi(false)}>
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                {ai === "reading" ? "Reading your photos…" : ai === "done" ? "Write again" : "Write with assistant"}
              </Button>}
            </div>
            {format !== "document" && <p aria-live="polite" className="mt-1 text-xs text-muted-foreground">
              {ai === "reading"
                ? "The Outlly assistant is looking at your photos and reading any words in them."
                : ai === "done"
                  ? "Written by the Outlly assistant from your photos, with a description for each one. Change anything you like."
                  : canWrite
                    ? "The assistant can write this from your photos."
                    : "Add photos and the assistant writes the caption for you."}
            </p>}
            <textarea id="ig-caption" value={caption} onChange={(e) => setCaption(e.target.value)} rows={5} placeholder="Say what this is about. The first line shows before 'more'."
              className="mt-3 w-full resize-y rounded-2xl bg-background/60 p-3 text-base leading-relaxed hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            <label htmlFor="ig-tags" className="mt-3 block text-sm font-medium">Hashtags</label>
            <input id="ig-tags" value={hashtags} onChange={(e) => setHashtags(e.target.value)} placeholder="#travel #food"
              className="mt-1.5 h-11 w-full rounded-2xl bg-background/60 px-3 text-base hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            <p className={cn("mt-2 text-xs tabular", total > capMax ? "text-destructive" : "text-muted-foreground")}>
              {total} / {capMax} characters{capBy && on.length > 1 ? ` (${PLATFORM_META[capBy].name}'s limit)` : ""}
              {igOn ? ` · ${hashtagCount(`${caption} ${hashtags}`)} / 30 hashtags` : ""}
            </p>
          </section>
        ) : (
          <p className="mt-8 rounded-[22px] p-4 text-sm leading-relaxed text-muted-foreground hairline">
            Stories go up without a caption, and Instagram doesn&apos;t let apps add stickers or links to them. Put any words on the photo or video itself.
          </p>
        )}

        <section aria-labelledby="where-title" className="glass mt-6 rounded-[28px] p-5">
          <h2 id="where-title" className="sr-only">Where and when</h2>
          <ul className="space-y-2" aria-label="Where it goes">
            {places.map((p) => {
              if (lockedX(p))
                return (
                  <li key={p} className="flex min-h-[56px] items-center gap-3 rounded-[18px] px-3 hairline">
                    <PlatformOrb platform={p} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{PLATFORM_META[p].name}</span>
                      <span className="flex items-center gap-1.5 text-sm text-muted-foreground"><Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />Not on {noX}</span>
                    </span>
                    <Button asChild variant="subtle"><Link href="/billing">Upgrade</Link></Button>
                  </li>
                );
              const a = accountFor(p);
              const ready = a?.status === "connected";
              const checked = on.includes(p);
              const name = PLATFORM_META[p].name;
              const info = (
                <>
                  <PlatformOrb platform={p} size={32} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{a ? (p === "instagram" && many ? `Posting to ${handle(a.username)}` : a.username) : name}</span>
                    <span className="block text-sm text-muted-foreground">{ready ? (a?.mock ? `Practice account: nothing reaches ${name}` : goesUpAs(p, format)) : a ? "Needs you to reconnect" : "Not connected yet"}</span>
                  </span>
                </>
              );
              return (
                <li key={p} className="flex items-center gap-2">
                  {places.length > 1 ? (
                    <button type="button" role="checkbox" aria-checked={checked} onClick={() => toggle(p)} aria-label={`Post to ${name}`}
                      className={cn("flex min-h-[56px] min-w-0 flex-1 items-center gap-3 rounded-[18px] px-3 text-left transition hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", checked ? "bg-secondary/70" : "opacity-70 hover:opacity-100")}>
                      <span aria-hidden="true" className={cn("grid h-5 w-5 shrink-0 place-items-center rounded-md transition", checked ? "bg-foreground text-background" : "hairline")}>{checked && <Check className="h-3.5 w-3.5" />}</span>
                      {info}
                    </button>
                  ) : (
                    <div className="flex min-h-[56px] min-w-0 flex-1 items-center gap-3 px-1">{info}</div>
                  )}
                  {!ready && (checked || places.length === 1) && <Button variant="primary" onClick={() => void connect(p)}>{a ? "Reconnect" : "Connect"}</Button>}
                </li>
              );
            })}
          </ul>
          {igOn && many && ig && (
            <div role="radiogroup" aria-label="Which Instagram account should this go to?" onKeyDown={radioKeys(options.map((a) => a.id), ig.id, setIgId)} className="mt-4 grid gap-2 sm:grid-cols-2">
              {options.map((a) => {
                const on = a.id === ig.id;
                return (
                  <button key={a.id} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} onClick={() => setIgId(a.id)}
                    className={cn("flex min-h-[52px] items-center gap-3 rounded-[18px] px-3 text-left transition hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", on ? "bg-foreground text-background" : "hover:bg-secondary/60")}>
                    <PlatformOrb platform="instagram" size={28} surface={on ? "inverse" : undefined} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{handle(a.username)}</span>
                      <span className={cn("block text-xs", on ? "text-background/70" : "text-muted-foreground")}>{a.status === "connected" ? (a.mock ? "Practice account" : "Ready to post") : "Needs reconnecting"}</span>
                    </span>
                    {on && <Check className="h-4 w-4 shrink-0" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          )}

          <div role="radiogroup" aria-label="When should this go live?" onKeyDown={radioKeys(["now", "schedule"] as const, mode, setMode)} className="gseg mt-5 grid grid-cols-2 gap-2 rounded-full bg-secondary/60 p-1.5 hairline">
            {(["now", "schedule"] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} tabIndex={mode === m ? 0 : -1} onClick={() => setMode(m)} className={cn("relative h-12 rounded-full text-sm font-semibold transition", mode === m ? "text-background max-lg:text-foreground" : "text-muted-foreground hover:text-foreground")}>
                {mode === m && <motion.span layoutId="fmt-launch-mode" className="gseg-pane absolute inset-0 rounded-full bg-foreground" transition={T.glide} />}
                <span className="relative inline-flex items-center gap-2">{m === "now" ? <Send className="h-4 w-4" aria-hidden="true" /> : <CalendarClock className="h-4 w-4" aria-hidden="true" />}{m === "now" ? "Post it now" : "Schedule it"}</span>
              </button>
            ))}
          </div>
          {mode === "schedule" && (
            <>
            <button type="button" onClick={() => setPicking(true)} className="mt-3 flex min-h-[56px] w-full items-center gap-3 rounded-[20px] p-3 text-left transition hairline hover:bg-secondary/60">
              <CalendarDays className="h-5 w-5 text-warning" aria-hidden="true" />
              <span className="flex-1 font-semibold">
                {fmt(when, tz, { weekday: "long", month: "short", day: "numeric" })} · {fmt(when, tz, { hour: "numeric", minute: "2-digit" })}{" "}
                <span className="text-sm font-normal text-muted-foreground">{tzShort(tz)}</span>
              </span>
              <span className="text-sm text-muted-foreground">Change</span>
            </button>
            {/* R1421: the earliest free weekly slot, same as the video composer. */}
            <NextSlotButton onPick={pickQueue} value={when} exclude={initialPost?.id ?? null} className="mt-3" />
            </>
          )}
        </section>

        {(isText ? !!caption.trim() : slides.length > 0) && (gate.errors.length > 0 || gate.warnings.length > 0) && (
          <ul className="mt-5 space-y-1.5 text-sm" aria-live="polite">
            {gate.errors.map((m) => (
              <li key={m} className="flex gap-2 text-destructive"><span aria-hidden="true">•</span>
                {/* R1438: a Threads setting that blocks the post takes the creator straight to its field. */}
                {isText && optionProblems("threads", threadsOpts).includes(m) ? (
                  <button type="button" onClick={() => focusOptionProblem("threads")} className="text-left underline underline-offset-4 touch:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{m}</button>
                ) : <span>{m}</span>}
              </li>
            ))}
            {gate.warnings.map((m) => (
              <li key={m} className="flex gap-2 text-muted-foreground"><span aria-hidden="true">•</span><span><span className="font-medium text-foreground">Heads up: </span>{m}</span></li>
            ))}
          </ul>
        )}

        <div className="mt-8 flex flex-col items-center gap-3">
          <Button variant="lime" size="xl" className="w-full sm:w-auto sm:min-w-[320px]" disabled={launching || !gate.ready} onClick={() => void launch()}>
            {mode === "now" ? (
              <><Rocket className="h-5 w-5" aria-hidden="true" /> {launching ? `Sending it to ${where || "Instagram"}…` : format === "story" ? "Share the Story" : isText ? "Post it" : `Post the ${label}`}</>
            ) : (
              <><CalendarClock className="h-5 w-5" aria-hidden="true" /> {launching ? "Putting it on the calendar…" : "Schedule it"}</>
            )}
          </Button>
          {launchError && <p role="alert" className="text-center text-sm text-destructive">{launchError}</p>}
        </div>
        <RoomConflictDialog
          room={dayFull}
          tz={tz}
          busy={launching}
          onClose={() => setDayFull(null)}
          onNext={(d) => {
            setWhen(d);
            setDayFull(null);
            toast(`Moved to ${fmt(d, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}. Press Schedule to book it.`, "info");
          }}
          onAnyway={() => {
            setDayFull(null);
            void launch({ allowConflicts: true });
          }}
        />

        {(isText ? !!caption.trim() : slides.length > 0) && <SaveDraft state={saved} at={savedAt} onSave={() => void save({ force: true }).then((id) => id && toast("Saved to Drafts. Find it under Content."))} busy={saved === "saving"} />}
        <p className="mt-8 text-center text-sm text-muted-foreground">
          Posting a video to Reels, Shorts and more?{" "}
          <Link href="/create" onClick={(e) => { if (plainClick(e) && !pickKind("video", "/create")) e.preventDefault(); }} className="inline-flex min-h-[44px] items-center font-medium text-foreground underline underline-offset-4">Use the video composer</Link>
        </p>
      </div>

      <ConfirmDialog
        open={!!leaving}
        onOpenChange={(o) => !o && setLeaving(null)}
        title={`Switch to a ${leaving?.kind ?? "photo"} post?`}
        body={unsaved && !on.length ? "Your words aren't saved, because no place is ticked. Switch anyway?" : "Your first reply stays with the text post. Switch anyway?"}
        confirmLabel="Switch"
        cancelLabel="Stay here"
        tone="primary"
        busy={saved === "saving"}
        onConfirm={() => leaving && void leaveTo(leaving.href)}
      />
      <Sheet open={picking} onOpenChange={setPicking} title="When should this go live?" description={`Times are in ${tzShort(tz)}.`} side="center">
        <DateTimePicker value={when} onChange={setWhen} tz={tz} />
        <Button variant="primary" size="lg" className="mt-6 w-full" onClick={() => setPicking(false)}>That works</Button>
      </Sheet>
    </div>
  );
}

/** R1408: the caption limit the composer counts against for one place (Instagram's own 2200, else the platform's). */
const limitOf = (p: Platform) => (p === "instagram" ? IG_CAPTION_MAX : PLATFORM_META[p].captionLimit);

/** R1408: what the post becomes on each place, in the row's second line. */
function goesUpAs(p: Platform, format: ComposerFormat) {
  if (format === "text") return "Goes up as a text post";
  if (format === "document") return "Goes up as a document";
  if (format !== "carousel") return `Goes up as a ${FORMAT_LABEL[format].toLowerCase()}`;
  if (p === "instagram" || p === "threads") return "Goes up as a carousel to swipe";
  return p === "x" ? "Up to 4 photos in one post" : "Goes up as one post with every photo";
}

function SlideArt({ s, contain, play }: { s: Slide; contain?: boolean; play?: boolean }) {
  const fit = contain ? "object-contain" : "object-cover";
  if (s.kind === "video" && s.preview && play)
    return <video src={s.preview} poster={s.poster ?? undefined} className={cn("h-full w-full", fit)} controls playsInline muted preload="metadata" aria-label={s.name} />;
  const src = s.kind === "image" ? s.preview : s.poster;
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {src ? <img src={src} alt="" decoding="async" className={cn("h-full w-full", fit)} /> : (
        <span className="grid h-full w-full place-items-center text-muted-foreground">
          {s.kind === "video" ? <Film className="h-6 w-6" aria-hidden="true" /> : <ImageIcon className="h-6 w-6" aria-hidden="true" />}
        </span>
      )}
      {s.kind === "video" && (
        <span className="pointer-events-none absolute bottom-2 right-2 rounded-full bg-black/60 p-1 text-white">
          <Film className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sr-only">Video</span>
        </span>
      )}
    </>
  );
}

function SlideState({ s, onRetry }: { s: Slide; onRetry: () => void }) {
  if (s.status === "done") return null;
  if (s.status === "working") {
    const pct = Math.round(s.progress * 100);
    return (
      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/60 p-2 text-xs font-medium text-white" role="status">
        {s.kind === "image" ? "Preparing the photo…" : `Uploading ${pct}%`}
        <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/25">
          <div className="h-full bg-white transition-[width] motion-reduce:transition-none" style={{ width: `${Math.max(6, s.kind === "image" ? 60 : pct)}%` }} />
        </div>
      </div>
    );
  }
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/75 p-3 text-center text-xs text-white" role="alert">
      <span>{s.error ?? "Didn't upload."}</span>
      {s.file && <button type="button" onClick={onRetry} className="gbtn gbtn-lime ripple-host min-h-[44px] rounded-full bg-white px-4 font-semibold text-black">Try again</button>}
    </div>
  );
}

function AltText({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="mt-4 w-full max-w-md self-center">
      <label htmlFor="alt-text" className="block text-sm font-medium">
        {label} <span className="font-normal text-muted-foreground">(optional)</span>
      </label>
      <input id="alt-text" value={value} maxLength={1000} onChange={(e) => onChange(e.target.value)} placeholder="A golden retriever catching a frisbee on the beach"
        className="mt-1.5 h-11 w-full rounded-2xl bg-background/60 px-3 text-base hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
    </div>
  );
}
