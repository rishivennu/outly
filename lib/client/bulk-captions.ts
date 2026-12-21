import { ApiError } from "./api";
import { PLATFORM_META, platformLength, type Platform } from "../domain";
import type { BulkPlatformCopy } from "../posts/bulk";

/**
 * R1557: captions for a video batch, written the way Create writes one post's: the assistant watches each video
 * (frames read in this browser), then writes the words for every place it goes. Pure and DOM-free apart from the
 * calls handed in, so the planner and the tests share it.
 */

/** Videos written for at once. Each is two calls (watch, write); the routes allow 20 and 30 a minute. */
export const GEN_CONCURRENT = 3;
/** Tries per call for a passing problem (a busy assistant, a dropped connection), with these waits between. */
export const GEN_TRIES = 3;
export const GEN_BACKOFF_MS = [3_000, 8_000] as const;
/** R1558: the wait after "too many asks" (429): the AI routes count per minute. */
export const RATE_WAIT_MS = 25_000;
/** One call that says nothing for this long is given up and tried again. */
export const GEN_CALL_MS = 60_000;

export type GenState = "idle" | "queued" | "working" | "ready" | "failed";
/** What a run does: write everything (watch first), watch again for a different take, or only the places still missing. */
export type GenAsk = "all" | "redo" | "missing";

/** One place's words as the creator reviews them. YouTube's caption is its description. */
export interface EditCopy {
  title: string;
  caption: string;
  hashtags: string;
}
export type CopyMap = Partial<Record<Platform, EditCopy>>;

/** What /api/ai/adapt hands back for one place (lib/ai/creative PlatformCopy, the fields used here). */
export interface AdaptItem {
  platform: Platform;
  title?: string;
  caption: string;
  description?: string;
  hashtags?: string;
}

/** The assistant had nothing to give this time (busy, or only the offline template came back). Worth another try. */
export class BusyError extends Error {
  constructor(message = "The assistant is busy right now.") {
    super(message);
    this.name = "BusyError";
  }
}
/** The browser could not read any frame of the video, so there is nothing to watch. Not worth trying again on its own. */
export class NoFramesError extends Error {
  constructor() {
    super("We couldn't read this video to write about it.");
    this.name = "NoFramesError";
  }
}

/** A failure that is worth another try on its own: busy, rate limited, the server briefly down, or the connection. */
export function transientError(e: unknown) {
  if (e instanceof BusyError) return true;
  if (e instanceof ApiError) return e.status === 0 || e.status === 408 || e.status === 425 || e.status === 429 || e.status >= 500;
  return e instanceof TypeError; // fetch's own network failure
}

const aborted = () => new DOMException("Aborted", "AbortError");

export function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((ok, no) => {
    if (signal?.aborted) return no(aborted());
    const t = setTimeout(() => (signal?.removeEventListener("abort", stop), ok()), ms);
    const stop = () => (clearTimeout(t), no(aborted()));
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** Runs `run` up to `tries` times while it fails with a passing problem, waiting between tries. Stops at once on `signal`. */
export async function withRetries<T>(
  run: (attempt: number) => Promise<T>,
  { tries = GEN_TRIES, backoff = GEN_BACKOFF_MS, signal, wait = sleep }: { tries?: number; backoff?: readonly number[]; signal?: AbortSignal; wait?: (ms: number, signal?: AbortSignal) => Promise<void> } = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run(attempt);
    } catch (e) {
      if (signal?.aborted || attempt >= tries - 1 || !transientError(e)) throw e;
      // R1558: a batch of 30 can outrun the AI routes' per-minute limit; a 429 waits for most of that minute.
      const ms = backoff[Math.min(attempt, backoff.length - 1)] ?? 0;
      await wait(e instanceof ApiError && e.status === 429 ? Math.max(ms, RATE_WAIT_MS) : ms, signal);
    }
  }
}

/**
 * One call with its own time limit, tied to the run's `signal`. A call that goes quiet is a passing problem
 * (ApiError 0), so withRetries asks again; the creator stopping it stays an abort.
 */
export async function timedCall<T>(call: (signal: AbortSignal) => Promise<T>, signal: AbortSignal | undefined, ms = GEN_CALL_MS): Promise<T> {
  const ctrl = new AbortController();
  let late = false;
  const stop = () => ctrl.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const t = setTimeout(() => ((late = true), ctrl.abort()), ms);
  try {
    return await call(ctrl.signal);
  } catch (e) {
    if (late && !signal?.aborted) throw new ApiError(0, "That took longer than it should.");
    throw e;
  } finally {
    clearTimeout(t);
    signal?.removeEventListener("abort", stop);
  }
}

/** What the creator is told when a video's captions could not be written. Never the raw error. */
export function genErrorText(e: unknown) {
  if (e instanceof NoFramesError) return "We couldn't read this video to write about it. Try again, or write the caption yourself.";
  if (e instanceof BusyError || (e instanceof ApiError && e.status === 503)) return "The assistant is busy right now. Try again in a moment.";
  if (e instanceof ApiError && e.status === 429) return "That's a lot of asks at once. Try again in a minute.";
  if ((e instanceof ApiError && e.status === 0) || e instanceof TypeError) return "We lost the connection. Check it, then try again.";
  if (e instanceof ApiError && e.message) return e.message;
  return "Something got in the way. Try again.";
}

/** A plan or allowance stop: every other video would hit it too, so the batch stops asking. */
export const stopsTheBatch = (e: unknown) => e instanceof ApiError && (e.status === 402 || e.status === 403);

/** The writer's answer as editable words per place, for the places asked for. YouTube's description is its caption. */
export function editCopyOf(items: readonly AdaptItem[], platforms: readonly Platform[]): CopyMap {
  const out: CopyMap = {};
  for (const p of platforms) {
    const it = items.find((x) => x.platform === p);
    const caption = (p === "youtube" ? it?.description?.trim() || it?.caption?.trim() : it?.caption?.trim()) ?? "";
    if (!it || !caption) continue;
    out[p] = { title: PLATFORM_META[p].titleLimit ? it.title?.trim() ?? "" : "", caption, hashtags: it.hashtags?.trim() ?? "" };
  }
  return out;
}

/** Places that still have no words of their own. */
export const missingCopy = (copy: CopyMap | undefined, platforms: readonly Platform[]) => platforms.filter((p) => !copy?.[p]?.caption.trim());

/** The post's working title from the written words: a place's own title first (YouTube, then LinkedIn), else the first line. */
export function titleFromCopy(copy: CopyMap, core?: string | null) {
  const own = copy.youtube?.title.trim() || copy.linkedin?.title.trim() || Object.values(copy).find((c) => c?.title.trim())?.title.trim();
  const line = (own || core?.trim() || Object.values(copy).find((c) => c?.caption.trim())?.caption.trim() || "").split("\n")[0]!.trim();
  return line.length <= 100 ? line : `${line.slice(0, 99).trimEnd()}…`;
}

/** Hashtags from both, once each (case aside), in the order given. */
export function mergeTags(...lists: (string | null | undefined)[]) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists)
    for (const raw of (list ?? "").split(/[\s,]+/)) {
      const t = raw.trim();
      if (!t) continue;
      const tag = t.startsWith("#") ? t : `#${t}`;
      if (seen.has(tag.toLowerCase())) continue;
      seen.add(tag.toLowerCase());
      out.push(tag);
    }
  return out.join(" ");
}

/** The reviewed words for the server: one entry per place in this booking, with the batch's hashtags added. */
export function copyPayload(copy: CopyMap | undefined, platforms: readonly Platform[], extraTags?: string | null): BulkPlatformCopy[] | undefined {
  if (!copy) return undefined;
  const out = platforms.flatMap((platform) => {
    const c = copy[platform];
    if (!c?.caption.trim()) return [];
    return [{ platform, title: c.title.trim() || null, caption: c.caption.trim(), hashtags: mergeTags(c.hashtags, extraTags) || null }];
  });
  return out.length ? out : undefined;
}

/** Over a place's own limit, said the way the editor shows it (null when it fits). X counts as X does. */
export function overLimit(platform: Platform, caption: string) {
  const n = platformLength(platform, caption);
  const max = PLATFORM_META[platform].captionLimit;
  return n > max ? { n, max } : null;
}

export interface GenInput {
  ask: GenAsk;
  platforms: Platform[];
  /** The understanding already written for this video (a "missing" run writes from it without watching again). */
  story?: string | null;
  seen?: string | null;
  /** The creator's own words: written from as they are, never watched over. */
  words?: string | null;
  duration?: number | null;
  longForm?: boolean;
}
export interface GenDeps {
  /** Frames of the video, read in this browser. */
  frames: (signal: AbortSignal) => Promise<{ frames: string[]; duration: number }>;
  /** A POST to an Outlly route; rejects with ApiError like api(). */
  post: <T>(url: string, body: unknown, signal: AbortSignal) => Promise<T>;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  callMs?: number;
}
export interface GenResult {
  story: string;
  seen?: string;
  /** Where the story came from: the video, or the creator's own words. */
  from: "video" | "words";
  copy: CopyMap;
  core?: string;
}

/**
 * Writes one video's captions: watch (unless there is already a story or the creator's own words), then write for
 * each place. Passing problems are tried again on their own; the offline template is never taken as an answer.
 */
export async function writeVideoCopy(input: GenInput, deps: GenDeps, signal: AbortSignal): Promise<GenResult> {
  const retry = { signal, ...(deps.wait ? { wait: deps.wait } : {}) };
  const words = input.words?.trim();
  let story = input.ask === "missing" ? input.story?.trim() : undefined;
  let seen = input.ask === "missing" ? input.seen?.trim() || undefined : undefined;
  let from: GenResult["from"] = "video";
  let duration = input.duration ?? undefined;
  if (!story && words) {
    story = words;
    from = "words";
  }
  if (!story) {
    const read = await deps.frames(signal);
    if (!read.frames.length) throw new NoFramesError();
    if (read.duration > 0) duration = read.duration;
    const redo = input.ask === "redo" && input.story?.trim() ? { previous: input.story.trim().slice(0, 2000) } : undefined;
    const r = await withRetries(
      () =>
        timedCall(
          (s) =>
            deps.post<{ story?: string; seen?: string; skipped?: string }>("/api/ai/video-caption", { frames: read.frames, ...(duration ? { duration } : {}), ...(redo ? { redo } : {}) }, s).then((x) => {
              if (!x.story?.trim()) throw new BusyError();
              return x;
            }),
          signal,
          deps.callMs,
        ),
      retry,
    );
    story = r.story!.trim();
    seen = r.seen?.trim() || undefined;
  }
  const places = input.platforms;
  const fresh = input.ask !== "all";
  const a = await withRetries(
    () =>
      timedCall(
        (s) =>
          deps
            .post<{ core?: string; items?: AdaptItem[]; source?: string; clarify?: string }>(
              "/api/ai/adapt",
              { text: story!.slice(0, 4000), platforms: places, ...(input.longForm ? { longForm: true } : {}), ...(duration ? { duration } : {}), ...(seen ? { seen: seen.slice(0, 1500) } : {}), noClarify: true, ...(fresh ? { fresh: true } : {}) },
              s,
            )
            .then((x) => {
              // R1557: the template written when no model answered is a stand-in, never a batch's captions.
              if (x.source !== "ai" || !x.items?.length) throw new BusyError();
              return x;
            }),
        signal,
        deps.callMs,
      ),
    retry,
  );
  return { story: story!, ...(seen ? { seen } : {}), from, copy: editCopyOf(a.items!, places), ...(a.core?.trim() ? { core: a.core.trim() } : {}) };
}

/** Where the batch's captions stand, for the progress line. */
export function captionProgress(rows: readonly { gen: GenState; copy?: CopyMap; caption: string }[], placesOf: (i: number) => readonly Platform[]) {
  let ready = 0;
  let working = 0;
  let failed = 0;
  rows.forEach((r, i) => {
    if (r.gen === "queued" || r.gen === "working") working++;
    else if (r.gen === "failed") failed++;
    if (r.gen !== "queued" && r.gen !== "working" && hasWords(r, placesOf(i))) ready++;
  });
  return { ready, working, failed, total: rows.length, pct: rows.length ? Math.round((ready / rows.length) * 100) : 0 };
}

/** A video has words for every place it goes: its own written captions, or a caption the creator wrote for all. */
export const hasWords = (r: { copy?: CopyMap; caption: string }, places: readonly Platform[]) => !!r.caption.trim() || (!!places.length && !missingCopy(r.copy, places).length);
